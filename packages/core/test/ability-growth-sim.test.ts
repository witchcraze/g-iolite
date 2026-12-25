import { describe, expect, it } from "vitest";
import {
  CommandType,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  NodeName,
  defaultSetup,
  newSim,
  validateSetup,
  type Setup,
  type Sim,
  type Vec,
} from "../src/index.js";
import { resolveSetup } from "../src/setup.js";
import { tables } from "../src/params.js";
import type { AdvStats } from "../src/effects.js";

interface FixtureCore {
  advs: { pos: Vec; stage: number; arrived: boolean }[];
  addEnemy(kind: number, stage: number, pos: Vec): number;
  enemies: { id: number; hp: number; slowPct: number; nextEscort: number }[];
  nests: { pos: Vec; hp: number }[];
  st: AdvStats[];
  takenPM: number[];
  computeStats(): void;
  nearRange: number;
  topAdvSpeed: number;
}
const inner = (s: Sim) => s as unknown as FixtureCore;

const prep = (extra: Partial<Setup> = {}): Setup => ({
  unlocked: {
    jobs: ["archer", "saint", "warrior", "priest"],
    abilities: [
      "snipe",
      "pin",
      "high_ground",
      "quick_cast",
      "heal",
      "blessing",
      "charge",
      "retreat",
      "fireball",
    ],
  },
  squad_jobs: ["archer"],
  start: [{ squad: 1, job: "archer" }],
  abilities: [{ job: "archer", ability: "snipe" }],
  no_boss: true,
  tuning: { spawn_per_window: 0, start_loot: 10000, range_percent: 100 },
  ...extra,
});

function fixed(ability: string, target: string, level: number, distance = 120) {
  const hits: number[] = [];
  const setup = prep({
    abilities: [{ job: "archer", ability }],
    ability_levels: { [ability]: level },
  });
  const sim = newSim({ seed: 1, setup }, (_tick, kind, _a, _target, damage) => {
    if (kind === EV_ADV_HIT_NEST || kind === EV_ADV_HIT) hits.push(damage);
  });
  const c = inner(sim);
  const g = sim.view().guild;
  const pos = { x: g.x + distance, y: g.y };
  if (target === "nest") {
    const nest = c.nests[0]!;
    nest.pos = pos;
    const before = nest.hp;
    sim.step();
    return { hits, damage: before - nest.hp, slow: 0 };
  }
  const index = tables.enemies.findIndex((e) => e.name === target);
  const enemy = c.enemies[c.addEnemy(index, 0, pos)]!;
  enemy.nextEscort = 1;
  const before = enemy.hp;
  sim.step();
  return { hits, damage: before - enemy.hp, slow: enemy.slowPct };
}

describe("resolved ability effects in combat and preparation (#467)", () => {
  it.each(["nest", "fortress", "heavy", "boss"])("grows tagged hit to %s once", (target) => {
    expect(fixed("snipe", target, 0).damage).toBe(150);
    expect(fixed("snipe", target, 3)).toEqual({ hits: [161], damage: 161, slow: 0 });
  });

  it("keeps distinct roles and the conditional actual range", () => {
    expect(fixed("snipe", "normal", 3).damage).toBe(75);
    expect(fixed("pin", "fast", 3).slow).toBe(53);
    expect(fixed("high_ground", "fortress", 0, 260).hits).toEqual([]);
    expect(fixed("high_ground", "fortress", 3, 260).hits).toEqual([75]);
    expect(fixed("snipe", "fortress", 3, 260).hits).toEqual([]);
  });

  it("shares the same grown ability across jobs but keeps intrinsic heal and recipient aura maxima", () => {
    const setup = prep({
      squad_jobs: ["saint", "warrior", "priest", "archer"],
      start: ["saint", "warrior", "priest", "archer"].map((job, i) => ({ squad: i + 1, job })),
      ability_slots: { saint: 3 },
      abilities: [
        { job: "saint", ability: "heal" },
        { job: "saint", ability: "blessing" },
        { job: "saint", ability: "snipe" },
        { job: "priest", ability: "heal" },
        { job: "archer", ability: "snipe" },
      ],
      ability_levels: { heal: 3, blessing: 3, snipe: 3 },
    });
    const sim = newSim({ seed: 1, setup });
    const c = inner(sim);
    const g = sim.view().guild;
    c.advs.forEach((a, i) => {
      a.pos = { x: g.x + i * 30, y: g.y };
    });
    c.computeStats();
    expect(c.st[0]!.healPct).toBe(160);
    expect(c.st[2]!.healPct).toBe(100);
    expect(c.st[0]!.vsTag0?.amount).toBe(115);
    expect(c.st[3]!.vsTag0?.amount).toBe(115);
    expect(c.takenPM).toEqual([1000, 770, 850, 850]);
  });

  it("keeps quick cast rounding and stage cap in the view and actual stat", () => {
    const setup = prep({
      abilities: [{ job: "archer", ability: "quick_cast" }],
      ability_levels: { quick_cast: 3 },
      tuning: { start_loot: 10000, quick_cast_cap: 25, spawn_per_window: 0 },
    });
    const sim = newSim({ seed: 1, setup });
    for (let i = 0; i < 10; i++) {
      sim.step([{ tick: i, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade }]);
    }
    const c = inner(sim);
    c.computeStats();
    expect(c.st[0]!.quickPct).toBe(3);
    expect(c.st[0]!.interval).toBe(7);
    expect(sim.view().adventurers[0]!.interval).toBe(7);
    expect(sim.view().adventurers[0]!.range).toBe(c.st[0]!.rng);
  });

  it.each([1, 2, 3])(
    "reserves the maximum TP effects for unequipped unlocked abilities, slots %i",
    (cap) => {
      const setup = prep({
        unlocked: { jobs: ["archer"], abilities: ["high_ground", "charge", "retreat", "fireball"] },
        ability_slots: { archer: cap },
        abilities: [],
        ability_levels: { high_ground: 3, charge: 3, retreat: 3, fireball: 3 },
      });
      const sim = newSim({ seed: 1, setup });
      const c = inner(sim);
      expect(c.nearRange).toBeGreaterThanOrEqual(150 + 195);
      if (cap > 1) expect(c.nearRange).toBeGreaterThanOrEqual(150 + 195 + 50);
      // Existing far-enemy bounds use all unlocked candidates independently.
      expect(c.topAdvSpeed).toBe(cap === 1 ? 47 : 62);
      c.computeStats();
      expect(c.st[0]!.speed).toBe(16);
      expect(c.st[0]!.rng).toBe(150);
      const resolved = resolveSetup(setup);
      expect(resolved.errors).toEqual([]);
      const idx = tables.abilities.findIndex((a) => a.name === "high_ground");
      expect(resolved.resolved.abilityGrowth[idx]!.tpCap).toBe(4);
    },
  );

  it("canonicalizes zero/omitted, detaches raw source, and hashes actual MP identity", () => {
    const base = defaultSetup();
    const a = newSim({ seed: 3, setup: base });
    const b = newSim({ seed: 3, setup: { ...base, ability_levels: { snipe: 0 } } });
    for (let i = 0; i < 100; i++) {
      a.step();
      b.step();
    }
    expect(b.view()).toEqual(a.view());
    expect(b.result()).toEqual(a.result());
    expect(b.replay()).toEqual(a.replay());
    const raw = { snipe: 3, fireball: 1 };
    const c = newSim({ seed: 3, setup: { ...base, ability_levels: raw } });
    const d = newSim({
      seed: 3,
      setup: { ...base, ability_levels: { fireball: 1, snipe: 3, pin: 0 } },
    });
    raw.snipe = 1;
    expect(c.replay()).toEqual(d.replay());
    expect(c.stateHashHex()).toBe(d.stateHashHex());
    expect(newSim({ seed: 3, setup: { ...base, ability_levels: raw } }).stateHashHex()).not.toBe(
      c.stateHashHex(),
    );
  });

  it("rejects invalid setup before cloning", () => {
    for (const ability_levels of [
      null,
      [],
      { snipe: 4 },
      { unknown: 1 },
      Object.create({ snipe: 1 }),
    ]) {
      const setup = { ...prep(), ability_levels } as Setup;
      expect(validateSetup(setup).length).toBeGreaterThan(0);
      expect(() => newSim({ seed: 2, setup })).toThrow(/ability_levels/);
    }
  });
});
