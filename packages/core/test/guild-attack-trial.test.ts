import { planNormalRun, firstFormation, openRange, newProfile } from "../src/meta/index.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_TUNING } from "../src/tuning.js";
import {
  createViewBuffer,
  defaultSetup,
  EV_ARRIVE,
  EV_ENEMY_HIT,
  EV_GUILD_HIT,
  EV_KILL,
  newSim,
  validateSetup,
  type Setup,
  runSim,
  type Vec,
} from "../src/index.js";
import {
  ENEMY_FAST,
  ENEMY_NORMAL,
  ENEMY_STRONG,
  ENEMY_RANGED,
  APEX_KINDS,
  tables,
} from "../src/params.js";

interface Enemy {
  id: number;
  kind: number;
  nest: number;
  pos: Vec;
  hp: number;
  attack: number;
  cooldown: number;
  owner: number;
  stride: number;
  guildContact: boolean;
}
interface Nest {
  id: number;
  open: boolean;
  destroyed: boolean;
  profile?: string;
}
interface Spawn {
  nest: number;
  kinds: number[];
  weight: number;
}
interface Inside {
  advs: {
    pos: Vec;
    hp: number;
    maxHP: number;
    attack: number;
    downed: boolean;
    reviveAt: number;
  }[];
  squads: { point: Vec }[];
  enemies: Enemy[];
  nests: Nest[];
  pending: Spawn[];
  tickNum: number;
  nextWindow: number;
  apexStanding: number;
  announceApex(tier: number, ahead: number): void;
  appearApexes(): void;
  addEnemy(kind: number, stage: number, pos: Vec, weight: number): number;
  takeArrivals(): void;
  kill(e: Enemy): void;
  decideWindow(): void;
  newSpawn(
    n: Nest,
    at: number,
    swarm: boolean,
    size: number,
    detour: number,
    weight: number,
  ): Spawn;
  destroyNest(n: Nest): void;
  normalEnemiesStandingOrDue(): number;
}
const base: Setup = {
  ...defaultSetup(),
  start: [{ squad: 1, job: "warrior" }],
  abilities: [],
  no_boss: true,
  nest_composition: true,
  enemy_kinds: ["normal", "strong", "fast", "ranged"],
  tuning: { terrain_land_count: 0, spawn_per_window: 0, guild_durability: 10000 },
};
const trial = { ...base, guild_attack_trial: true };
function fixed(
  seed: number,
  on: boolean | "normal" = true,
  taunt = false,
  tuning: Setup["tuning"] = {},
) {
  const profile = newProfile();
  const range = openRange(profile);
  if (!range.ok) throw new Error("initial range");
  const plan = planNormalRun(profile, firstFormation(range.value));
  if (!plan.ok) throw new Error("initial plan");
  const candidate = on === "normal" ? plan.value.setup : on ? trial : base;
  const events: number[][] = [];
  const sim = newSim(
    {
      seed,
      setup: {
        ...candidate,
        ...(on === "normal" && taunt
          ? {
              unlocked: {
                ...candidate.unlocked,
                jobs: ["warrior", "knight"],
                abilities: ["taunt"],
              },
              squad_jobs: ["knight"],
              start: [{ squad: 1, job: "knight" }],
            }
          : {}),
        abilities: taunt ? [{ job: on === "normal" ? "knight" : "warrior", ability: "taunt" }] : [],
        tuning: {
          ...candidate.tuning,
          ...base.tuning,
          ...(on === "normal" ? { guild_damage_ratio: 1 } : {}),
          ...tuning,
        },
      },
    },
    (...event) => events.push(event),
  );
  const c = sim as unknown as Inside;
  const g = sim.view().guild;
  const at = (x: number, y = 0) => ({ x: g.x + x, y: g.y + y });
  const adv = (x: number, y = 0) => {
    const a = c.advs[0]!;
    a.pos = at(x, y);
    c.squads[0]!.point = at(x, y);
    a.attack = 0;
    a.hp = a.maxHP = 100000;
    return a;
  };
  const down = () => {
    const a = adv(0);
    a.downed = true;
    a.hp = 0;
    a.reviveAt = 1000;
  };
  const spawn = (kind: number, x = 0, y = 0, nest = 1, weight = 1000, stage = 0) => {
    const e = c.enemies[c.addEnemy(kind, stage, at(x, y), weight)]!;
    e.nest = nest;
    return e;
  };
  const run = (ticks: number) => {
    for (let i = 0; i < ticks && !sim.over(); i++) sim.step();
  };
  return { sim, c, events, g, at, adv, down, spawn, run };
}
const ticks = (events: number[][], kind: number, id: number) =>
  events.filter((e) => e[1] === kind && e[2] === id).map((e) => e[0]);

describe("guild attack trial (#463)", () => {
  it("requires explicit boolean opt-in, validates composition and preserves disabled results", () => {
    expect(validateSetup({ ...base, guild_attack_trial: "true" as unknown as boolean })).toContain(
      "core: setup: guild_attack_trial must be true or false",
    );
    expect(validateSetup({ ...trial, nest_composition: false })).toContain(
      "core: setup: guild_attack_trial requires nest_composition trial",
    );
    const a = newSim({ seed: 1, setup: base });
    const b = newSim({ seed: 1, setup: { ...base, guild_attack_trial: false } });
    const c = newSim({ seed: 1, setup: trial });
    expect(c.stateHashHex()).not.toBe(a.stateHashHex());
    expect(c.replay().setup.guild_attack_trial).toBe(true);
    for (let t = 0; t < 800; t++) {
      a.step();
      b.step();
    }
    expect(b.view()).toEqual(a.view());
    expect(b.stateHashHex()).toBe(a.stateHashHex());
  });

  it("public trial run reproduces complete events, replay result and checkpoints", () => {
    const setup = { ...trial, tuning: { ...base.tuning, spawn_per_window: 24000 } };
    const run = () => {
      const events: number[][] = [];
      const sim = newSim({ seed: 1, setup }, (...e) => events.push(e));
      while (!sim.over()) sim.step();
      return { result: sim.result(), replay: sim.replay(), events };
    };
    const a = run();
    expect(a.events.some((e) => e[1] === EV_GUILD_HIT)).toBe(true);
    expect(run()).toEqual(a);
    expect(runSim({ seed: a.replay.seed, setup: a.replay.setup }, a.replay.commands)).toEqual(
      a.result,
    );
  });

  it("distinguishes actual standing Hikui pressure from contact and recurring guild strikes", () => {
    const f = fixed(1);
    f.down();
    // Use the actual forecast/appearance path at a controlled instant, not a
    // manually assigned tier or standing counter. no_boss prevents extra
    // natural announcements in this short fixture.
    f.c.announceApex(1, 0);
    f.c.appearApexes();
    expect(f.c.apexStanding).toBe(1);
    expect(f.sim.view().apexes.filter((a) => a.present)).toHaveLength(1);
    const e = f.spawn(ENEMY_FAST);
    const before = f.sim.view().guild_durability;
    f.run(21);
    const hits = f.events.filter((x) => x[1] === EV_GUILD_HIT);
    const damage = e.attack * DEFAULT_TUNING.guild_damage_ratio;
    const pressure = DEFAULT_TUNING.apex_drain_per_second;
    expect(hits.map((x) => [x[0], x[2], x[3], x[4]])).toEqual(
      [0, 10, 20].map((t) => [t, e.id, damage, damage]),
    );
    const contacts = f.events.filter((x) => x[1] === EV_ARRIVE);
    // At tick 0 pressure happens before first contact, contact itself is not a hit.
    expect(contacts).toEqual([[0, EV_ARRIVE, e.id, before - pressure, 0]]);
    expect(before - f.sim.view().guild_durability).toBe(3 * damage + 3 * pressure);
    expect(f.sim.view().guild_damage).toEqual({
      apex_pressure_per_second: pressure,
      apex_loss: 3 * pressure,
      intrusion_loss: 3 * damage,
      last_intrusion_tick: 20,
    });
    expect(f.c.apexStanding).toBe(1);
  });

  it("clamps effective damage to remaining HP and then zero on a lethal shared tick", () => {
    const f = fixed(1, true, false, { guild_durability: 50 });
    f.down();
    const first = f.spawn(ENEMY_FAST);
    const second = f.spawn(ENEMY_FAST);
    f.run(1);
    const raw = first.attack * DEFAULT_TUNING.guild_damage_ratio;
    expect(raw).toBeGreaterThan(50);
    expect(f.events.filter((x) => x[1] === EV_GUILD_HIT)).toEqual([
      [0, EV_GUILD_HIT, first.id, raw, 50],
      [0, EV_GUILD_HIT, second.id, raw, 0],
    ]);
    expect(f.events.filter((x) => x[1] === EV_ARRIVE)).toEqual([
      [0, EV_ARRIVE, first.id, 50, 0],
      [0, EV_ARRIVE, second.id, 50 - raw, 0],
    ]);
    expect(f.sim.over()).toBe(true);
    expect(f.sim.result().record.arrivals).toBe(2);
    expect(f.sim.view().guild_durability).toBe(50 - 2 * raw);
    expect(f.sim.view().guild_damage).toEqual({
      apex_pressure_per_second: 0,
      apex_loss: 0,
      intrusion_loss: 50,
      last_intrusion_tick: 0,
    });
  });

  it.each([false, true])(
    "accounts effective mixed damage before lethal arrivals (trial %s) (#528)",
    (trial) => {
      for (const hp of [2, 5]) {
        const f = fixed(1, trial, false, { guild_durability: hp, apex_drain_per_second: 4 });
        f.down();
        f.c.announceApex(1, 0);
        f.c.appearApexes();
        const first = f.spawn(ENEMY_FAST);
        const second = f.spawn(ENEMY_FAST);
        const raw = first.attack * DEFAULT_TUNING.guild_damage_ratio;
        expect(raw).toBeGreaterThan(hp);
        f.run(1);
        expect(f.sim.view().guild_durability).toBe(hp - 4 - 2 * raw);
        expect(f.sim.view().guild_damage).toEqual({
          apex_pressure_per_second: 4,
          apex_loss: Math.min(4, hp),
          intrusion_loss: Math.max(0, hp - 4),
          last_intrusion_tick: hp > 4 ? 0 : -1,
        });
        expect(f.sim.result().record.arrivals).toBe(2);
        expect(f.c.enemies.includes(first)).toBe(trial);
        expect(f.c.enemies.includes(second)).toBe(trial);
      }
    },
  );

  it.each([false, true])(
    "zero-damage contacts are not intrusion damage (trial %s) (#528)",
    (trial) => {
      const f = fixed(1, trial, false, { guild_damage_ratio: 0, apex_drain_per_second: 0 });
      f.down();
      f.c.announceApex(1, 0);
      f.c.appearApexes();
      f.spawn(ENEMY_FAST);
      f.run(1);
      expect(f.sim.result().record.arrivals).toBe(1);
      expect(f.sim.view().guild_durability).toBe(10000);
      expect(f.sim.view().guild_damage).toEqual({
        apex_pressure_per_second: 0,
        apex_loss: 0,
        intrusion_loss: 0,
        last_intrusion_tick: -1,
      });
    },
  );

  it("distinguishes trial contact during cooldown, then actual HP loss (#528)", () => {
    const f = fixed(1);
    f.down();
    const enemy = f.spawn(ENEMY_FAST);
    enemy.cooldown = 5;
    f.run(1);
    expect(f.sim.result().record.arrivals).toBe(1);
    expect(f.events.filter((x) => x[1] === EV_GUILD_HIT)).toHaveLength(0);
    expect(f.sim.view().guild_damage?.last_intrusion_tick).toBe(-1);
    expect(f.sim.view().guild_damage?.intrusion_loss).toBe(0);
    f.run(4);
    expect(f.events.filter((x) => x[1] === EV_GUILD_HIT)).toHaveLength(1);
    expect(f.sim.view().guild_damage?.last_intrusion_tick).toBe(4);
    expect(f.sim.view().guild_damage?.intrusion_loss).toBe(
      enemy.attack * DEFAULT_TUNING.guild_damage_ratio,
    );
  });

  it("reads forecast-only overflow, conditional pressure, and pooled/reset values (#528)", () => {
    const f = fixed(1, true, false, {
      apex_overflow: 3,
      apex_drain_per_second: 7,
      apex_overflow_drain_mult: 2,
    });
    f.down();
    const buf = createViewBuffer();
    const initial = f.sim.view();
    for (const tier of [1, 2, 3]) f.c.announceApex(tier, tier === 1 ? 1 : 100);
    expect(f.sim.view().depth_stopped).toBe(true);
    expect(f.sim.view().guild_damage?.apex_pressure_per_second).toBe(0);
    f.run(2); // appearance at tick 1, not yet a pressure tick
    expect(f.sim.view().guild_damage).toEqual({
      apex_pressure_per_second: 14,
      apex_loss: 0,
      intrusion_loss: 0,
      last_intrusion_tick: -1,
    });
    expect(f.sim.viewInto(buf)).toEqual(f.sim.view());
    const pooled = buf.view.guild_damage;
    f.run(9); // through tick 10
    expect(f.sim.viewInto(buf).guild_damage).toBe(pooled);
    expect(f.sim.viewInto(buf)).toEqual(f.sim.view());
    expect(pooled?.apex_loss).toBe(14);
    // Isolate the existing kill accounting and removal before the other two forecasts appear.
    const apex = f.sim.view().apexes.find((a) => a.present)!;
    const index = f.c.enemies.findIndex((enemy) => enemy.id === apex.id);
    f.c.kill(f.c.enemies[index]!);
    f.c.enemies.splice(index, 1);
    expect(f.sim.view().apexes.filter((a) => a.present)).toHaveLength(0);
    expect(f.sim.view().depth_stopped).toBe(false);
    expect(f.sim.view().guild_damage?.apex_pressure_per_second).toBe(0);
    expect(f.sim.view().guild_damage?.apex_loss).toBe(14);
    const other = fixed(1, true, false, {
      apex_overflow: 3,
      apex_drain_per_second: 7,
      apex_overflow_drain_mult: 2,
    });
    expect(other.sim.viewInto(buf)).toEqual(other.sim.view());
    expect(other.sim.view().guild_damage).toEqual(initial.guild_damage);
    expect(pooled?.apex_loss).toBe(0);
  });

  for (const seed of [1, 101]) {
    it(`seed ${seed}: only fast prioritizes guild unless taunted; finite stride near reach`, () => {
      for (const kind of [ENEMY_NORMAL, ENEMY_STRONG, ENEMY_FAST, ENEMY_RANGED])
        for (const taunt of [false, true]) {
          const f = fixed(seed, true, taunt);
          f.adv(100, 100);
          const e = f.spawn(kind, 100, 0);
          f.run(1);
          const want =
            kind === ENEMY_FAST && !taunt
              ? f.at(82)
              : kind === ENEMY_RANGED
                ? f.at(100)
                : f.at(100, tables.enemies[kind]!.speed);
          expect(e.pos).toEqual(want);
        }
      const f = fixed(seed);
      f.down();
      const e = f.spawn(ENEMY_FAST, 2000);
      let coarse = false;
      for (let t = 0; t < 200; t++) {
        f.run(1);
        if (e.stride > 0) coarse = true;
        if (e.guildContact) {
          expect(e.stride).toBe(0);
          break;
        }
      }
      expect(coarse).toBe(true);
      expect(e.guildContact).toBe(true);
      expect(ticks(f.events, EV_ARRIVE, e.id)).toHaveLength(1);
      expect(ticks(f.events, EV_GUILD_HIT, e.id)).toHaveLength(1);
    });

    it(`seed ${seed}: one contact, shared cooldown, taunt, kill before strike, weighted damage`, () => {
      for (const [kind, defender, taunt, cd, weight] of [
        [ENEMY_NORMAL, false, false, 0, 1000],
        [ENEMY_FAST, false, false, 5, 1000],
        [ENEMY_FAST, true, false, 0, 1000],
        [ENEMY_FAST, true, true, 0, 1000],
        [ENEMY_NORMAL, true, false, 0, 1000],
        [ENEMY_STRONG, false, false, 0, 2500],
        [ENEMY_RANGED, false, false, 0, 1000],
      ] as const) {
        const f = fixed(seed, true, taunt);
        if (defender) f.adv(20);
        else f.down();
        const e = f.spawn(kind, 0, 0, 1, weight);
        e.cooldown = cd;
        f.run(21);
        expect(f.c.enemies).toContain(e);
        expect(ticks(f.events, EV_ARRIVE, e.id)).toEqual([0]);
        const guildFirst = !defender || (kind === ENEMY_FAST && !taunt);
        const expected = [];
        for (let t = Math.max(0, cd - 1); t < 21; t += tables.enemies[kind]!.interval)
          expected.push(t);
        expect(ticks(f.events, EV_GUILD_HIT, e.id)).toEqual(guildFirst ? expected : []);
        expect(ticks(f.events, EV_ENEMY_HIT, e.id)).toEqual(
          defender && !guildFirst ? expected : [],
        );
        const hits = f.events.filter((x) => x[1] === EV_GUILD_HIT && x[2] === e.id);
        expect(
          hits.every((x) => x[3] === e.attack * DEFAULT_TUNING.guild_damage_ratio && x[4] === x[3]),
        ).toBe(true);
      }
      const f = fixed(seed);
      f.adv(20).attack = 100000;
      const e = f.spawn(ENEMY_FAST);
      f.run(1);
      expect(ticks(f.events, EV_KILL, e.id)).toEqual([0]);
      expect(ticks(f.events, EV_ARRIVE, e.id)).toEqual([]);
      expect(ticks(f.events, EV_GUILD_HIT, e.id)).toEqual([]);
      expect(f.c.enemies).not.toContain(e);
      const after = fixed(seed);
      after.adv(20);
      const retained = after.spawn(ENEMY_FAST);
      after.run(1);
      expect(retained.guildContact).toBe(true);
      after.adv(20).attack = 100000;
      after.run(tables.jobs[0]!.interval + 1);
      expect(after.c.enemies).not.toContain(retained);
      expect(ticks(after.events, EV_KILL, retained.id)).toHaveLength(1);
      expect(
        after.events.find((e) => e[1] === EV_KILL && e[2] === retained.id)![3],
      ).toBeGreaterThan(0);
      const old = fixed(seed, false);
      old.down();
      const removed = old.spawn(ENEMY_FAST);
      old.run(1);
      expect(old.c.enemies).not.toContain(removed);
      expect(ticks(old.events, EV_ARRIVE, removed.id)).toEqual([0]);
      expect(ticks(old.events, EV_GUILD_HIT, removed.id)).toEqual([]);
    });

    it(`seed ${seed}: contact boundary, non-nest enemies, revisit and residual occupancy`, () => {
      const f = fixed(seed);
      const inside = f.spawn(ENEMY_NORMAL, 30),
        outside = f.spawn(ENEMY_NORMAL, 31);
      const escort = f.spawn(ENEMY_FAST, 0, 0, 0);
      escort.owner = 1;
      for (const kind of APEX_KINDS) f.spawn(kind, 0, 0, 0);
      f.c.takeArrivals();
      expect(f.events.filter((x) => x[1] === EV_GUILD_HIT).map((x) => x[2])).toEqual([inside.id]);
      expect(f.c.enemies).toContain(outside);
      inside.pos = f.at(31);
      f.c.takeArrivals();
      inside.pos = f.at(30);
      inside.cooldown = 0;
      f.c.tickNum = tables.enemies[inside.kind]!.interval;
      f.c.takeArrivals();
      expect(ticks(f.events, EV_ARRIVE, inside.id)).toEqual([0]);
      expect(ticks(f.events, EV_GUILD_HIT, inside.id)).toEqual([
        0,
        tables.enemies[inside.kind]!.interval,
      ]);
      for (const on of [false, true]) {
        const w = fixed(seed, on, false, {
          spawn_per_window: 24000,
          max_enemies: 18,
          guild_durability: 1000000,
        });
        const group = w.c.nests.find((n) => n.profile === "group")!;
        const specialist = w.c.nests.find((n) => n.profile !== "group")!;
        for (let i = 0; i < 6; i++) w.spawn(ENEMY_NORMAL, 0, 0, group.id);
        w.c.takeArrivals();
        for (const n of [group, specialist])
          w.c.pending.push(w.c.newSpawn(n, w.c.nextWindow - 1, true, 2, 0, 1000));
        const room = 18 - w.c.normalEnemiesStandingOrDue();
        expect(room).toBe(on ? 8 : 14);
        const previous = w.c.pending.slice();
        w.c.tickNum = w.c.nextWindow - 50;
        w.c.decideWindow();
        const planned = w.c.pending.filter((p) => !previous.includes(p));
        expect(planned.reduce((n, p) => n + p.kinds.length, 0)).toBe(room);
        expect(planned.every((p) => p.weight === (on ? 3000 : 1714))).toBe(true);
        const standing = w.c.enemies.filter((e) => e.nest === group.id);
        w.c.destroyNest(group);
        expect(w.c.pending.every((p) => p.nest !== group.id)).toBe(true);
        expect(w.c.enemies.filter((e) => e.nest === group.id)).toEqual(standing);
      }
    });
  }
});

describe("canonical ordinary persistent strikes (#606)", () => {
  it("uses a unique contact and repeated strikes, with the shared enemy interval", () => {
    const f = fixed(1, "normal");
    f.down();
    const e = f.spawn(ENEMY_FAST);
    f.run(21);
    const raw = tables.enemies[ENEMY_FAST]!.attack;
    expect(f.events.filter((x) => x[1] === EV_ARRIVE)).toHaveLength(1);
    expect(f.events.filter((x) => x[1] === EV_GUILD_HIT)).toEqual(
      [0, 10, 20].map((t) => [t, EV_GUILD_HIT, e.id, raw, raw]),
    );
    expect(f.c.enemies).toContain(e);
    expect(f.sim.view().guild_durability).toBe(10000 - 3 * raw);
  });
  it("linear late structure damage counts represented bodies rather than exponential individual attack", () => {
    const f = fixed(1, "normal", false, { guild_durability: 2228 });
    f.down();
    const a = f.spawn(ENEMY_FAST, 0, 0, 1, 1000, 28);
    const b = f.spawn(ENEMY_FAST, 0, 0, 1, 1000, 28);
    expect(a.attack).toBeGreaterThan(488);
    f.run(1);
    expect(f.events.filter((x) => x[1] === EV_GUILD_HIT)).toEqual([
      [0, EV_GUILD_HIT, a.id, 488, 488],
      [0, EV_GUILD_HIT, b.id, 488, 488],
    ]);
    expect(f.sim.view().guild_durability).toBe(1252);
    expect(f.sim.over()).toBe(false);
    const g = fixed(1, "normal", false, { guild_durability: 4000 });
    g.down();
    for (let i = 0; i < 40; i++) g.spawn(ENEMY_FAST, 0, 0, 1, 1000, 28);
    g.run(1);
    const hits = g.events.filter((x) => x[1] === EV_GUILD_HIT);
    expect(hits).toHaveLength(40);
    expect(hits.every((x) => x[3] === 488)).toBe(true);
    expect(hits.reduce((n, x) => n + x[4]!, 0)).toBe(4000);
    expect(g.sim.view().guild_durability).toBe(0);
    expect(g.sim.over()).toBe(true);
    expect(g.c.enemies.filter((e) => e.nest === 1)).toHaveLength(40);
    const w = fixed(1, "normal");
    w.down();
    const enemy = w.spawn(ENEMY_FAST, 0, 0, 1, 3000, 28);
    w.run(1);
    expect(w.events.filter((x) => x[1] === EV_GUILD_HIT)).toEqual([
      [0, EV_GUILD_HIT, enemy.id, 1464, 1464],
    ]);
  });
});

describe("ordinary contact gates and occupancy (#606)", () => {
  it("prioritizes the guild only for fast enemies without taunt, and shares defender attack cooldown", () => {
    for (const [kind, taunt] of [
      [ENEMY_FAST, false],
      [ENEMY_FAST, true],
      [ENEMY_NORMAL, false],
      [ENEMY_STRONG, false],
    ] as const) {
      const f = fixed(1, "normal", taunt);
      f.adv(20);
      const enemy = f.spawn(kind);
      f.run(21);
      const guild = kind === ENEMY_FAST && !taunt;
      expect(ticks(f.events, EV_ARRIVE, enemy.id)).toEqual([0]);
      expect(ticks(f.events, EV_GUILD_HIT, enemy.id)).toEqual(guild ? [0, 10, 20] : []);
      expect(ticks(f.events, EV_ENEMY_HIT, enemy.id)).toEqual(guild ? [] : [0, 10, 20]);
    }
    for (const taunt of [false, true]) {
      const f = fixed(1, "normal", taunt);
      f.adv(100, 100);
      const e = f.spawn(ENEMY_FAST, 100);
      f.run(1);
      // Defender is on the same x-axis column; taunt must prevent the guildward x step.
      expect(e.pos.x).toBe(taunt ? f.at(100).x : f.at(82).x);
    }
  });
  it("counts surviving enemies against the ordinary cap, with unique recontact and same-tick kill exemption", () => {
    const f = fixed(1, "normal", false, { max_enemies: 2 });
    f.down();
    const e = f.spawn(ENEMY_NORMAL),
      other = f.spawn(ENEMY_NORMAL);
    f.c.takeArrivals();
    expect(f.c.normalEnemiesStandingOrDue()).toBe(2);
    e.pos = f.at(31);
    f.c.takeArrivals();
    e.pos = f.at(30);
    e.cooldown = 0;
    f.c.tickNum = 10;
    f.c.takeArrivals();
    expect(ticks(f.events, EV_ARRIVE, e.id)).toEqual([0]);
    expect(ticks(f.events, EV_GUILD_HIT, e.id)).toEqual([0, 10]);
    f.c.kill(other);
    f.c.enemies.splice(f.c.enemies.indexOf(other), 1);
    expect(f.c.normalEnemiesStandingOrDue()).toBe(1);
    const k = fixed(1, "normal");
    k.adv(20).attack = 100000;
    const victim = k.spawn(ENEMY_FAST);
    k.run(1);
    expect(ticks(k.events, EV_KILL, victim.id)).toEqual([0]);
    expect(ticks(k.events, EV_GUILD_HIT, victim.id)).toEqual([]);
    expect(ticks(k.events, EV_ARRIVE, victim.id)).toEqual([]);
  });
});
