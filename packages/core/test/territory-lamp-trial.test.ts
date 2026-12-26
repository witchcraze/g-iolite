import { describe, expect, it } from "vitest";
import {
  createViewBuffer,
  defaultSetup,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_ENEMY_HIT,
  newSim,
  runSim,
  validateSetup,
  type Setup,
  type Vec,
} from "../src/index.js";
import { ENEMY_NORMAL } from "../src/params.js";
import {
  territoryPower,
  territoryScale,
  territoryRadius,
  TERRITORY_HP,
  type TerritoryLamp,
} from "../src/territory.js";

const base: Setup = {
  ...defaultSetup(),
  unlocked: { jobs: ["warrior", "bishop", "paladin"], abilities: [] },
  squad_jobs: ["warrior", "bishop", "paladin"],
  start: [
    { squad: 1, job: "warrior" },
    { squad: 2, job: "bishop" },
    { squad: 3, job: "paladin" },
  ],
  abilities: [],
  ultimate_jobs: ["paladin", "bishop"],
  no_boss: true,
  tuning: {
    terrain_land_count: 0,
    spawn_per_window: 0,
    small_nest_hp: 10000,
    nest_base_hp: 10000,
    start_loot: 600,
    loot_per_tick: 0,
  },
};
const trial: Setup = { ...base, territory_lamp_trial: true };
type Actor = {
  id: number;
  pos: Vec;
  hp: number;
  maxHP: number;
  attack: number;
  cooldown: number;
  healCD: number;
  arrived: boolean;
  downed: boolean;
};
type Nest = { id: number; pos: Vec; hp: number; maxHP: number; open: boolean; destroyed: boolean };
type Inside = {
  tickNum: number;
  territoryLamps: TerritoryLamp[];
  nests: Nest[];
  advs: Actor[];
  enemies: { hp: number; maxHP: number; pos: Vec }[];
  squads: { point: Vec }[];
  ultimateReadyAt: number[];
  destroyNest(n: Nest): void;
  addEnemy(kind: number, stage: number, pos: Vec): number;
};
function fixture(count: number, setup: Setup = trial, enemy = true) {
  const events: number[][] = [];
  const sim = newSim({ seed: 1, setup }, (...event) => events.push(event));
  const c = sim as unknown as Inside;
  const g = sim.view().guild;
  for (const nest of c.nests) nest.pos = { x: g.x + 5000, y: g.y + 3000 };
  for (let k = 0; k < count; k++)
    c.territoryLamps.push({
      id: 100 + k,
      pos: { ...g },
      hp: TERRITORY_HP,
      maxHP: TERRITORY_HP,
      activeAt: 0,
    });
  for (const [i, a] of c.advs.entries()) {
    a.pos = { ...g };
    c.squads[i]!.point = { ...g };
    a.arrived = true;
  }
  // Only the warrior has a deficit and only the bishop heals; both start in range.
  c.advs[0]!.hp = Math.trunc(c.advs[0]!.maxHP / 2);
  const hp = c.advs[0]!.hp;
  if (enemy) {
    const e = c.enemies[c.addEnemy(ENEMY_NORMAL, 0, g)]!;
    e.hp = e.maxHP = 100000;
  }
  return { sim, c, events, g, hp };
}

describe("territory lamp trial (#582)", () => {
  it("requires boolean and rejects combinations with existing experiments; false equals absent", () => {
    expect(
      validateSetup({ ...trial, territory_lamp_trial: "true" as unknown as boolean }),
    ).toContain("core: setup: territory_lamp_trial must be true or false");
    for (const flag of [
      "nest_composition",
      "guild_attack_trial",
      "nest_reward_trial",
      "cancelled_wave_payout_trial",
      "front_renewal_trial",
      "ability_tp_trial",
    ] as const)
      expect(validateSetup({ ...trial, [flag]: true })).toContain(
        "core: setup: territory_lamp_trial is a separate playtest",
      );
    expect(validateSetup({ ...trial, ranged_standoff_trial: "early" })).toContain(
      "core: setup: territory_lamp_trial is a separate playtest",
    );
    const a = newSim({ seed: 1, setup: base }),
      b = newSim({ seed: 1, setup: { ...base, territory_lamp_trial: false } });
    expect(a.view()).toEqual(b.view());
    expect(a.stateHashHex()).toBe(b.stateHashHex());
  });

  it("keeps conquered lights authoritative from next tick, no duplicate light, buffers and state hash reflect it", () => {
    const { sim, c, g } = fixture(0, trial, false);
    const nest = c.nests[0]!;
    nest.pos = g;
    const hash = sim.stateHashHex();
    c.destroyNest(nest);
    c.destroyNest(nest);
    expect(sim.view().territory_lamps).toEqual([
      { id: nest.id, pos: g, hp: 400, max_hp: 400, radius: 0 },
    ]);
    expect(sim.view().adventurers[0]!.territory_power_halves).toBe(2);
    expect(sim.stateHashHex()).not.toBe(hash);
    sim.step();
    const v = sim.view();
    expect(v.territory_lamps?.[0]?.radius).toBe(1600);
    expect(v.adventurers[0]?.territory_power_halves).toBe(3);
    const buf = createViewBuffer();
    expect(sim.viewInto(buf).territory_lamps).toEqual(v.territory_lamps);
    expect(sim.viewInto(buf).adventurers[0]?.territory_power_halves).toBe(3);
    expect(newSim({ seed: 1, setup: base }).viewInto(buf).territory_lamps).toBeUndefined();
    expect(
      newSim({ seed: 1, setup: base }).viewInto(buf).adventurers[0]?.territory_power_halves,
    ).toBeUndefined();
  });

  it("uses integer boundaries, damaged radii, gone lights, capped overlap and safe scaling", () => {
    const pos = { x: 0, y: 0 };
    const lamp = { id: 1, pos, hp: 400, maxHP: 400, activeAt: 10 };
    expect(territoryPower([lamp], pos, 9)).toBe(2);
    expect(territoryPower([lamp], { x: 1600, y: 0 }, 10)).toBe(3);
    expect(territoryPower([lamp], { x: 1601, y: 0 }, 10)).toBe(2);
    expect(territoryPower([lamp, lamp], pos, 10)).toBe(4);
    expect(territoryPower([lamp, lamp, lamp, lamp], pos, 10)).toBe(5);
    lamp.hp = 200;
    expect(territoryRadius(lamp)).toBe(800);
    expect(territoryPower([lamp], { x: 801, y: 0 }, 10)).toBe(2);
    lamp.hp = 0;
    expect(territoryPower([lamp], pos, 10)).toBe(2);
    expect(territoryScale(100, 2, 3)).toBe(66);
    expect(territoryScale(Number.MAX_SAFE_INTEGER, 5, 2)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each([1, 2, 3, 4])(
    "actual ordinary attacks, received hits and heals count %i lights once",
    (count) => {
      const baseCase = fixture(0);
      baseCase.sim.step();
      const f = fixture(count);
      f.sim.step();
      const power = Math.min(count, 3) + 2;
      const hits = (xs: number[][], kind: number) =>
        xs.filter((e) => e[1] === kind).map((e) => e[4]!);
      expect(hits(baseCase.events, EV_ADV_HIT).length).toBeGreaterThan(0);
      expect(hits(f.events, EV_ADV_HIT)).toEqual(
        hits(baseCase.events, EV_ADV_HIT).map((x) => territoryScale(x, power, 2)),
      );
      expect(hits(baseCase.events, EV_ENEMY_HIT).length).toBeGreaterThan(0);
      expect(hits(f.events, EV_ENEMY_HIT)).toEqual(
        hits(baseCase.events, EV_ENEMY_HIT).map((x) => territoryScale(x, 2, power)),
      );
      const received = (x: ReturnType<typeof fixture>) =>
        x.events
          .filter((e) => e[1] === EV_ENEMY_HIT && e[3] === x.c.advs[0]!.id)
          .reduce((sum, e) => sum + e[4]!, 0);
      const restored = (x: ReturnType<typeof fixture>) => x.c.advs[0]!.hp - x.hp + received(x);
      expect(restored(baseCase)).toBeGreaterThan(0);
      expect(restored(f)).toBe(territoryScale(restored(baseCase), power, 2));
    },
  );

  it("applies ordinary nest attack and technique effects through actual offers/commands", () => {
    const a = fixture(0, trial, false),
      b = fixture(1, trial, false);
    for (const f of [a, b]) {
      f.c.nests[0]!.pos = f.g;
      f.c.nests[0]!.open = true;
      f.c.ultimateReadyAt[1] = 0;
      f.sim.step();
    }
    const hits = (f: typeof a) =>
      f.events.filter((e) => e[1] === EV_ADV_HIT_NEST).map((e) => e[4]!);
    expect(hits(a).length).toBeGreaterThan(0);
    expect(hits(b)).toEqual(hits(a).map((x) => territoryScale(x, 3, 2)));
    // Test the offensive technique against a high-HP enemy at same position.
    const x = fixture(0),
      y = fixture(1);
    for (const f of [x, y]) f.c.ultimateReadyAt[2] = 0;
    const offer = (f: typeof x) => f.sim.view().squads[2]!.ultimate!.effective_total;
    expect(offer(x)).toBeGreaterThan(0);
    const expected = territoryScale(y.c.advs[2]!.attack, 3, 2) * 4;
    expect(offer(y)).toBe(expected);
    for (const f of [x, y]) f.sim.step([{ tick: 0, type: "ultimate", squad: 3 }]);
    expect(y.sim.result().record.ultimates?.[0]?.effective_total).toBe(expected);
  });

  it("real healing technique uses the empowered caster once, capped at missing HP", () => {
    const f = fixture(2, trial, false);
    f.c.advs[0]!.hp = 1;
    f.c.advs[0]!.maxHP = 100000;
    f.c.ultimateReadyAt[1] = 0;
    const expected = territoryScale(f.c.advs[1]!.attack, 4, 2) * 4;
    expect(f.sim.view().squads[1]!.ultimate!.effective_total).toBe(expected);
    f.sim.step([{ tick: 0, type: "ultimate", squad: 2 }]);
    expect(f.sim.result().record.ultimates?.[0]?.effective_total).toBe(expected);
  });

  it.each([0, 2])("does not multiply carry, splash or kill-burst twice (%i lamps)", (count) => {
    const events: number[][] = [];
    const sim = newSim(
      {
        seed: 1,
        setup: {
          ...trial,
          unlocked: { jobs: ["mage"], abilities: ["burst"] },
          squad_jobs: ["mage"],
          start: [{ job: "mage", squad: 1 }],
          abilities: [{ job: "mage", ability: "burst" }],
          ultimate_jobs: [],
          tuning: { ...trial.tuning, range_percent: 100, carry_max_targets: 1 },
        },
      },
      (...event) => events.push(event),
    );
    const c = sim as unknown as Inside,
      g = sim.view().guild;
    c.advs[0]!.attack = 100;
    for (const nest of c.nests) nest.pos = { x: g.x + 5000, y: g.y + 3000 };
    for (let k = 0; k < count; k++)
      c.territoryLamps.push({ id: 100 + k, pos: g, hp: 400, maxHP: 400, activeAt: 0 });
    const primary = c.enemies[c.addEnemy(ENEMY_NORMAL, 0, g)]!;
    primary.hp = primary.maxHP = 50;
    const next = c.enemies[c.addEnemy(ENEMY_NORMAL, 0, { x: g.x + 20, y: g.y })]!;
    next.hp = next.maxHP = 1000;
    sim.step();
    const base = 100,
      powered = territoryScale(base, count + 2, 2),
      carry = powered - 50;
    expect(events.filter((e) => e[1] === EV_ADV_HIT).map((e) => e[4])).toEqual([powered, carry]);
    expect(sim.result().kills).toBe(1);
    expect(next.hp).toBe(
      1000 -
        carry -
        Math.trunc((powered * 40) / 100) -
        (Math.trunc((base * 30) / 100) * (count + 2)) / 2,
    );
  });

  it("replays deterministic configured runs", () => {
    const a = runSim({ seed: 101, setup: trial });
    expect(runSim({ seed: 101, setup: trial })).toEqual(a);
  });
});
