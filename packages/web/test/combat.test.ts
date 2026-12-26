import {
  EV_ADV_HIT,
  EV_ARRIVE,
  EV_GUILD_HIT,
  EV_SITE_STRIKE,
  EV_ADV_HIT_NEST,
  EV_DOWN,
  EV_ENEMY_HIT,
  EV_KILL,
  EV_NEST_DESTROY,
  EV_ULTIMATE,
  EV_ULTIMATE_HIT,
  EV_ULTIMATE_HIT_NEST,
  EV_ULTIMATE_HEAL,
  type AdventurerView,
  type EnemyView,
  type View,
} from "@g-iolite/core";
import { Session, resolveSetupPreset, type SessionEvent } from "@g-iolite/session";
import { describe, expect, it, vi } from "vitest";
import {
  ATTACK_MS,
  EV_ADV_HIT_KIND,
  EV_GUILD_HIT_KIND,
  EV_ADV_HIT_NEST_KIND,
  EV_DOWN_KIND,
  EV_ENEMY_HIT_KIND,
  EV_KILL_KIND,
  EV_NEST_DESTROY_KIND,
  EV_ULTIMATE_KIND,
  EV_ULTIMATE_HIT_KIND,
  EV_ULTIMATE_HIT_NEST_KIND,
  EV_ULTIMATE_HEAL_KIND,
  MAX_ULTIMATE_EFFECTS,
  ULTIMATE_MS,
  FALL_MS,
  FLASH_MS,
  MAX_ATTACKS,
  MAX_FALLS,
  MAX_NUMBERS,
  NUMBER_MS,
  attackStyle,
} from "../src/combat.js";
import { Crowd } from "../src/crowd.js";
import { SnapshotInterpolator } from "../src/interpolator.js";

const base = new Session({ seed: 1, setup: resolveSetupPreset("default") }).view();

function adventurer(id: number, job = "warrior", squad = 1): AdventurerView {
  return { ...base.adventurers[0]!, id, job, squad, pos: { x: 10 * id, y: 0 } };
}

function enemy(id: number, hp: number, kind = "normal"): EnemyView {
  return { id, kind, stage: 1, pos: { x: 1000 + id, y: 0 }, hp, max_hp: 200 };
}

function viewOf(tick: number, adventurers: AdventurerView[], enemies: EnemyView[]): View {
  return { ...base, tick, adventurers, enemies };
}

const event = (kind: SessionEvent["kind"], v1: number, v2 = 0, v3 = 0): SessionEvent => ({
  tick: 1,
  kind,
  v1,
  v2,
  v3,
});

/** An interpolator that has seen `before` and then, at 1000 ms, `after` with the events. */
function afterTick(before: View, after: View, events: SessionEvent[]) {
  const interp = new SnapshotInterpolator();
  interp.pushSnapshot(before, [], 900, 0);
  interp.pushSnapshot(after, events, 1000, 1);
  return interp.combat;
}

describe("guild trial combat effects (#463)", () => {
  it("contact alone is not an attack or fall; a later effective strike shows a guild attack, no double counting", () => {
    expect(EV_GUILD_HIT_KIND).toBe(EV_GUILD_HIT);
    const before = { ...viewOf(0, [], [enemy(1, 200, "fast")]), guild_durability: 100 };
    const after = { ...before, tick: 1 };
    const contact = afterTick(before, after, [event(EV_ARRIVE, 1, 100)]);
    expect(contact.attacks).toEqual([]);
    expect(contact.falls).toEqual([]);
    expect(contact.numbers).toEqual([]);
    const strike = afterTick(after, { ...after, tick: 2, guild_durability: 68 }, [
      event(EV_GUILD_HIT, 1, 30, 30),
    ]);
    expect(strike.attacks).toMatchObject([
      { attacker: 1, targetSide: "guild", target: 0, from: after.enemies[0]!.pos, to: after.guild },
    ]);
    expect(strike.falls).toEqual([]);
    // 30 actual strike + 2 standing pressure from the View, not 62.
    expect(strike.numbers.map((n) => [n.side, n.amount])).toEqual([["guild", 32]]);
    expect(strike.isHit("guild", 0)).toBe(true);
    const lethal = afterTick(before, { ...after, guild_durability: -50 }, [
      event(EV_GUILD_HIT, 1, 150, 100),
      event(EV_GUILD_HIT, 1, 150, 0),
    ]);
    expect(lethal.attacks).toHaveLength(1);
    expect(lethal.numbers.map((n) => [n.side, n.amount])).toEqual([["guild", 100]]);
  });
});

describe("ultimate target effects (#157)", () => {
  it("matches the four event constants and all eight job presentations", () => {
    expect([
      EV_ULTIMATE_KIND,
      EV_ULTIMATE_HIT_KIND,
      EV_ULTIMATE_HIT_NEST_KIND,
      EV_ULTIMATE_HEAL_KIND,
    ]).toEqual([EV_ULTIMATE, EV_ULTIMATE_HIT, EV_ULTIMATE_HIT_NEST, EV_ULTIMATE_HEAL]);
    for (const [preset, rank] of [
      ["jobs_silver_ultimate", 1],
      ["jobs_gold_ultimate", 2],
    ] as const) {
      const trial = new Session({
        seed: 1,
        setup: resolveSetupPreset(preset),
        playMode: "debug",
      }).view();
      const separate = {
        ...trial,
        adventurers: [adventurer(1)],
        enemies: [enemy(10, 20)],
        tick: 0,
      };
      const nest = trial.nests[0]!;
      const combat = afterTick(separate, { ...separate, tick: 1, enemies: [] }, [
        event(EV_ULTIMATE_HIT, 1, 10, 20),
        event(EV_KILL, 10),
        event(EV_ULTIMATE_HIT_NEST, 2, nest.id, 30),
        event(EV_ULTIMATE_HIT_NEST, 3, nest.id, 40),
        event(EV_ULTIMATE_HEAL, 4, 1, 50),
      ]);
      expect(combat.ultimates.map((e) => [e.family, e.rank, e.side, e.id])).toEqual([
        ["warrior", rank, "enemy", 10],
        ["archer", rank, "nest", nest.id],
        ["mage", rank, "nest", nest.id],
        ["priest", rank, "adventurer", 1],
      ]);
      expect(combat.numbers.map((n) => [n.side, n.id, n.amount])).toEqual([
        ["enemy", 10, 20],
        ["nest", nest.id, 70],
      ]);
      expect(combat.isHit("adventurer", 1)).toBe(false);
      expect(combat.attacks).toHaveLength(0);
      expect(combat.ultimates[0]!.pos).toEqual(separate.enemies[0]!.pos);
      combat.prune(1000 + ULTIMATE_MS);
      expect(combat.ultimates).toHaveLength(0);
    }
  });
  it("never renders unlimited effects and clears on hide/catch-up/restart", () => {
    const trial = new Session({
      seed: 1,
      setup: resolveSetupPreset("jobs_gold_ultimate"),
      playMode: "debug",
    }).view();
    const interp = new SnapshotInterpolator();
    const events = Array.from({ length: MAX_ULTIMATE_EFFECTS + 10 }, () =>
      event(EV_ULTIMATE_HIT_NEST, 1, trial.nests[0]!.id, 1),
    );
    interp.pushSnapshot(trial, [], 900, 0);
    interp.pushSnapshot({ ...trial, tick: 1 }, events, 1000, 1);
    expect(interp.combat.ultimates).toHaveLength(MAX_ULTIMATE_EFFECTS);
    interp.setVisible(false);
    expect(interp.combat.ultimates).toHaveLength(0);
    interp.setVisible(true);
    interp.pushSnapshot({ ...trial, tick: 3 }, events, 1100, 2);
    expect(interp.combat.ultimates).toHaveLength(0);
    interp.pushSnapshot({ ...trial, tick: 4 }, events, 1200, 1);
    expect(interp.combat.ultimates).toHaveLength(MAX_ULTIMATE_EFFECTS);
    interp.combat.clear();
    expect(interp.combat.ultimates).toHaveLength(0);
  });
});

describe("CombatEffects (#131)", () => {
  it("shows who strikes whom and in what way, and both damages", () => {
    const advs = [adventurer(1), adventurer(2, "archer"), adventurer(3, "mage")];
    const nest = base.nests[0]!;
    const combat = afterTick(viewOf(0, advs, [enemy(10, 200)]), viewOf(1, advs, [enemy(10, 50)]), [
      event(EV_ADV_HIT, 1, 10, 70),
      event(EV_ADV_HIT, 3, 10, 80),
      event(EV_ADV_HIT_NEST, 2, nest.id, 30),
      event(EV_ENEMY_HIT, 10, 1, 25),
    ]);
    expect(
      combat.attacks.map((a) => [a.side, a.attacker, a.style, a.targetSide, a.target]),
    ).toEqual([
      ["adventurer", 1, "melee", "enemy", 10],
      ["adventurer", 3, "area", "enemy", 10],
      ["adventurer", 2, "ranged", "nest", nest.id],
      ["enemy", 10, "melee", "adventurer", 1],
    ]);
    expect(combat.numbers.map((n) => [n.side, n.id, n.amount])).toEqual([
      ["adventurer", 1, 25],
      ["enemy", 10, 150],
      ["nest", nest.id, 30],
    ]);
    expect(combat.isHit("enemy", 10)).toBe(true);
    expect(combat.isHit("adventurer", 1)).toBe(true);
    expect(combat.isHit("adventurer", 2)).toBe(false);
  });

  it("shows the guild as hit by what it lost, and not at the start of a run", () => {
    const at = (tick: number, guild_durability: number) => ({
      ...viewOf(tick, [], []),
      guild_durability,
    });
    const hit = afterTick(at(0, 4000), at(1, 3880), []);
    expect(hit.isHit("guild", 0)).toBe(true);
    expect(hit.numbers.map((n) => [n.side, n.amount])).toEqual([["guild", 120]]);
    const whole = afterTick(at(0, 4000), at(1, 4000), []);
    expect(whole.isHit("guild", 0)).toBe(false);
  });

  it("shows the others in an area attack as hit, from the hp they lost", () => {
    const advs = [adventurer(3, "mage")];
    const combat = afterTick(
      viewOf(0, advs, [enemy(10, 200), enemy(11, 200), enemy(12, 20), enemy(13, 200)]),
      viewOf(1, advs, [enemy(10, 120), enemy(11, 168), enemy(13, 200)]),
      [event(EV_ADV_HIT, 3, 10, 80), event(EV_KILL, 12, 5)],
    );
    expect(combat.numbers.map((n) => [n.id, n.amount]).sort()).toEqual([
      [10, 80],
      [11, 32],
      [12, 20],
    ]);
    expect(combat.isHit("enemy", 13)).toBe(false);
  });

  it("keeps the fallen at the place they fell, though the View no longer has them", () => {
    const nest = base.nests[0]!;
    const down = { ...adventurer(1), hp: 0, downed: true };
    const combat = afterTick(
      viewOf(0, [adventurer(1), adventurer(2)], [enemy(10, 50, "strong")]),
      { ...viewOf(1, [down, adventurer(2)], []), nests: base.nests.slice(1) },
      [
        event(EV_ADV_HIT, 2, 10, 90),
        event(EV_DOWN, 1),
        event(EV_KILL, 10, 5),
        event(EV_NEST_DESTROY, nest.id),
      ],
    );
    expect(combat.falls.map((f) => [f.side, f.id, f.figure, f.pos])).toEqual([
      ["adventurer", 1, "warrior", { x: 10, y: 0 }],
      ["enemy", 10, "strong", { x: 1010, y: 0 }],
      ["nest", nest.id, "", nest.pos],
    ]);
    // The blow that killed it shows too.
    expect(combat.attacks).toHaveLength(1);
    expect(combat.numbers.map((n) => [n.id, n.amount])).toEqual([[10, 90]]);
  });

  it("ends each effect after its time", () => {
    const advs = [adventurer(1)];
    const combat = afterTick(viewOf(0, advs, [enemy(10, 50)]), viewOf(1, advs, []), [
      event(EV_ADV_HIT, 1, 10, 90),
      event(EV_KILL, 10, 5),
    ]);
    const counts = () => [combat.attacks.length, combat.falls.length, combat.numbers.length];
    combat.prune(1000 + FLASH_MS - 1);
    expect(combat.isHit("enemy", 10)).toBe(true);
    combat.prune(1000 + FLASH_MS);
    expect(combat.isHit("enemy", 10)).toBe(false);
    expect(counts()).toEqual([1, 1, 1]);
    combat.prune(1000 + ATTACK_MS);
    expect(counts()).toEqual([0, 1, 1]);
    combat.prune(1000 + FALL_MS);
    expect(counts()).toEqual([0, 0, 1]);
    combat.prune(1000 + NUMBER_MS);
    expect(counts()).toEqual([0, 0, 0]);
  });

  it("shows no more at once than the limits, and nothing from a catch-up", () => {
    const advs = Array.from({ length: 300 }, (_, i) => adventurer(i + 1));
    const before = viewOf(
      0,
      advs,
      advs.map((a) => enemy(1000 + a.id, 50)),
    );
    const events = advs.flatMap((a) => [
      event(EV_ADV_HIT, a.id, 1000 + a.id, 90),
      event(EV_KILL, 1000 + a.id, 5),
    ]);
    const combat = afterTick(before, viewOf(1, advs, []), events);
    expect(combat.attacks).toHaveLength(MAX_ATTACKS);
    expect(combat.falls).toHaveLength(MAX_FALLS);
    expect(combat.numbers).toHaveLength(MAX_NUMBERS);

    const interp = new SnapshotInterpolator();
    interp.pushSnapshot(before, [], 900, 0);
    interp.pushSnapshot(viewOf(5, advs, []), events, 1000, 5);
    expect(interp.combat.attacks).toHaveLength(0);
  });

  it("finds everyone in the events of a real run, and leaves its Views as they are", () => {
    const session = new Session({ seed: 1, setup: resolveSetupPreset("default") });
    session.setAllSquadAdjutants({ kind: "goddess" });
    const interp = new SnapshotInterpolator();
    interp.pushSnapshot(session.view(), [], 0, 0);
    let blows = 0;
    let fallen = 0;
    for (let tick = 1; tick <= 3000 && !session.over(); tick++) {
      const { view, events } = session.stepOnce();
      const copy = structuredClone(view);
      interp.combat.clear();
      interp.pushSnapshot(copy, events, tick * 100, 1);
      const of = (...kinds: number[]) => events.filter((e) => kinds.includes(e.kind)).length;
      expect(interp.combat.attacks).toHaveLength(of(EV_ADV_HIT, EV_ADV_HIT_NEST, EV_ENEMY_HIT));
      expect(interp.combat.falls).toHaveLength(of(EV_DOWN, EV_KILL, EV_NEST_DESTROY));
      expect(copy).toEqual(view);
      blows += interp.combat.attacks.length;
      fallen += interp.combat.falls.length;
    }
    expect(blows).toBeGreaterThan(100);
    expect(fallen).toBeGreaterThan(20);
  });

  it("discards visible effects on hide and does not record any hidden single-tick combat (#351)", () => {
    const interp = new SnapshotInterpolator();
    const record = vi.spyOn(interp.combat, "record");
    const nest = base.nests[0]!;
    const adv = adventurer(1);
    const before = { ...viewOf(0, [adv], [enemy(10, 200)]), guild_durability: 4000 };
    const hit = { ...viewOf(1, [adv], [enemy(10, 100)]), guild_durability: 3900 };
    const after = {
      ...viewOf(2, [{ ...adv, pos: { x: 30, y: 0 } }], []),
      guild_durability: 3800,
      nests: base.nests.slice(1),
      nests_destroyed: 1,
    };
    interp.pushSnapshot(before, [], 900, 0);
    interp.pushSnapshot(
      hit,
      [
        event(EV_ADV_HIT, 1, 10, 100),
        event(EV_ADV_HIT_NEST, 1, nest.id, 30),
        event(EV_ENEMY_HIT, 10, 1, 25),
        event(EV_DOWN, 1),
      ],
      1000,
      1,
    );
    const combat = interp.combat;
    const hits = () => [
      combat.isHit("adventurer", 1),
      combat.isHit("enemy", 10),
      combat.isHit("nest", nest.id),
      combat.isHit("guild", 0),
    ];
    const emptyEffects = () => {
      expect(combat.attacks).toEqual([]);
      expect(combat.falls).toEqual([]);
      expect(combat.numbers).toEqual([]);
      expect(hits()).toEqual([false, false, false, false]);
    };
    expect(hits()).toEqual([true, true, true, true]);
    expect(combat.attacks).toHaveLength(3);
    expect(combat.falls).toHaveLength(1);
    expect(combat.numbers).toHaveLength(4);
    interp.setVisible(false);
    emptyEffects();
    expect(interp.alphaAt(1000)).toBe(1);
    const recorded = record.mock.calls.length;
    interp.pushSnapshot(
      after,
      [
        event(EV_ADV_HIT, 1, 10, 100),
        event(EV_KILL, 10),
        event(EV_ADV_HIT_NEST, 1, nest.id, 30),
        event(EV_NEST_DESTROY, nest.id),
      ],
      1100,
      1,
    );
    // This must not call record even if a later visibility change would clear its result.
    expect(record).toHaveBeenCalledTimes(recorded);
    emptyEffects();
    expect(interp.streetlights).toEqual([nest.pos]);
    expect(interp.getCurrentView()).toBe(after);
    interp.setVisible(true);
    expect(interp.alphaAt(1100)).toBe(1);
    const point = { x: 0, y: 0 };
    interp.adventurerPosition(after.adventurers[0]!, 0, point);
    expect(point).toEqual(after.adventurers[0]!.pos);
    emptyEffects();

    // The first visible tick takes HP differences from the latest (hidden) View.
    const next = { ...after, tick: 3, guild_durability: 3770 };
    interp.pushSnapshot(next, [], 1200, 1);
    expect(record).toHaveBeenCalledTimes(recorded + 1);
    expect(combat.numbers.map((n) => [n.side, n.amount])).toEqual([["guild", 30]]);
    expect(combat.isHit("guild", 0)).toBe(true);
    expect(interp.alphaAt(1200)).toBe(0);
    expect(interp.streetlights).toEqual([nest.pos]);
  });

  it("stays hidden across reset and a catch-up until explicitly shown (#351)", () => {
    const interp = new SnapshotInterpolator();
    const record = vi.spyOn(interp.combat, "record");
    const nest = base.nests[0]!;
    interp.setVisible(false);
    interp.reset();
    interp.pushSnapshot(base, [], 1000, 0);
    const next = { ...base, tick: 5, nests: base.nests.slice(1), nests_destroyed: 1 };
    interp.pushSnapshot(next, [event(EV_NEST_DESTROY, nest.id)], 1500, 5);
    expect(record).not.toHaveBeenCalled();
    expect(interp.streetlights).toEqual([nest.pos]);
    expect(interp.getCurrentView()).toBe(next);
    interp.setVisible(true);
    expect(interp.alphaAt(1500)).toBe(1);
    expect(interp.combat.falls).toEqual([]);
    interp.reset();
    expect(interp.streetlights).toEqual([]);
  });

  it("knows the attack of each job, and the event kinds of the core", () => {
    expect(["warrior", "priest", "archer", "mage"].map(attackStyle)).toEqual([
      "melee",
      "melee",
      "ranged",
      "area",
    ]);
    expect([EV_DOWN_KIND, EV_KILL_KIND, EV_NEST_DESTROY_KIND]).toEqual([
      EV_DOWN,
      EV_KILL,
      EV_NEST_DESTROY,
    ]);
    expect([EV_ADV_HIT_KIND, EV_ADV_HIT_NEST_KIND, EV_ENEMY_HIT_KIND]).toEqual([
      EV_ADV_HIT,
      EV_ADV_HIT_NEST,
      EV_ENEMY_HIT,
    ]);
  });
});

describe("Crowd (#131)", () => {
  const RADIUS = 100;
  const placed = (crowd: Crowd, adv: AdventurerView) => {
    const point = { x: 0, y: 0, radius: 0 };
    crowd.placeSquad(adv, RADIUS, point);
    crowd.placeMember(adv, RADIUS, point);
    return point;
  };

  it("leaves a lone adventurer on the spot, and spreads a squad without going far", () => {
    const crowd = new Crowd();
    const one = adventurer(1);
    crowd.update(viewOf(0, [one], []));
    expect(placed(crowd, one)).toEqual({ x: 0, y: 0, radius: RADIUS });

    const squad = Array.from({ length: 6 }, (_, i) => adventurer(i + 1));
    crowd.update(viewOf(1, squad, []));
    const points = squad.map((adv) => placed(crowd, adv));
    for (const [i, a] of points.entries()) {
      expect(Math.hypot(a.x, a.y)).toBeLessThanOrEqual(3 * RADIUS + 1);
      expect(Math.hypot(a.x, a.y) + RADIUS).toBeLessThanOrEqual(a.radius + 1);
      for (const b of points.slice(i + 1)) {
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(RADIUS);
      }
    }
  });

  it("puts the squads that guard the guild around its house, and never makes them jump (#301)", () => {
    const HOUSE = 2.2 * RADIUS;
    const crowd = new Crowd();
    crowd.setHouse({ x: 0, y: 0 }, HOUSE);
    const lone = [adventurer(1)];
    const squads = [1, 2, 3, 4].flatMap((squad) =>
      [0, 1, 2, 3, 4].map((i) => adventurer(squad * 10 + i, "warrior", squad)),
    );
    for (const guards of [lone, squads]) {
      crowd.update(viewOf(guards.length, guards, []));
      for (const adv of guards) {
        const { x, y } = placed(crowd, adv);
        expect(Math.hypot(x, y)).toBeGreaterThanOrEqual(HOUSE + RADIUS - 1e-6);
      }
    }
    const walk = (x: number) => {
      const spot = { x, y: 0, radius: 0 };
      crowd.placeSquad(squads[0]!, RADIUS, spot);
      return spot;
    };
    for (let x = -2000; x < 2000; x += 10) {
      const [a, b] = [walk(x), walk(x + 10)];
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeLessThan(20);
    }
    // Far from the house only the usual step off the other squads is left.
    const far = walk(2000);
    expect(Math.hypot(far.x - 2000, far.y)).toBeCloseTo(1.5 * RADIUS);
  });

  it("lets an enemy come no closer than touching, and never makes it jump", () => {
    const crowd = new Crowd();
    const spots = [{ x: 0, y: 0, radius: 3 * RADIUS }];
    const at = (x: number) => {
      const point = { x, y: 0 };
      // An id whose place in the crowd is the spot itself.
      crowd.placeEnemy(7, RADIUS, spots, point);
      return Math.hypot(point.x, point.y);
    };
    expect(at(0)).toBeCloseTo(4 * RADIUS);
    expect(at(2000)).toBe(2000);
    for (let x = 0; x < 1000; x += 10) {
      expect(at(x)).toBeGreaterThanOrEqual(4 * RADIUS - 1e-6);
      expect(at(x + 10)).toBeGreaterThan(at(x));
      expect(at(x + 10) - at(x)).toBeLessThan(11);
    }
  });
});

describe("direct Hikui site attacks (#583)", () => {
  it("shows a ranged hit to the actual extinguished lamp and the guild separately, counts effective damage once", () => {
    const lamp = { id: 4, pos: { x: 10, y: 20 }, hp: 16, max_hp: 400, radius: 64 };
    const before = {
      ...viewOf(0, [], [enemy(1, 200, "fortress")]),
      guild_durability: 100,
      territory_lamps: [lamp],
    };
    const after = {
      ...before,
      tick: 1,
      guild_durability: 80,
      territory_lamps: [{ ...lamp, hp: 0, radius: 0 }],
    };
    const effects = afterTick(before, after, [
      event(EV_SITE_STRIKE, 1, 4, 16),
      event(EV_SITE_STRIKE, 1, 0, 20),
    ]);
    expect(effects.attacks).toMatchObject([
      { attacker: 1, style: "ranged", targetSide: "lamp", target: 4, to: lamp.pos },
      { attacker: 1, style: "ranged", targetSide: "guild", target: 0, to: before.guild },
    ]);
    expect(effects.numbers.map((n) => [n.side, n.amount])).toEqual([
      ["lamp", 16],
      ["guild", 20],
    ]);
    expect(effects.isHit("lamp", 4)).toBe(true);
    expect(effects.falls).toEqual([]);
  });
});
