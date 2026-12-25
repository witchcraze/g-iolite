import { describe, expect, it } from "vitest";
import {
  CommandType,
  NodeName,
  JobTier,
  RUN_TICKS,
  EV_ADV_HIT,
  EV_ENEMY_HIT,
  createViewBuffer,
  newSim,
  validateSetup,
  type Setup,
  type Sim,
  type Vec,
} from "../src/index.js";
import { stage4JobSetup, stage5AbilitySetup } from "../src/meta/index.js";
import {
  emptyComposition,
  pickKind,
  writeComposition,
  type CompositionPhase,
  type EnemyKindAmounts,
} from "../src/composition.js";
import { ENEMY_RANGED, ENEMY_NORMAL, ENEMY_STRONG, ENEMY_FAST } from "../src/params.js";
import type { Rng } from "../src/num.js";

const base: Setup = {
  ...stage4JobSetup(JobTier.Bronze),
  nest_composition: true,
  enemy_kinds: ["normal", "strong", "fast", "ranged"],
};
const early: Setup = { ...base, ranged_standoff_trial: "early" };
const candidate: Setup = { ...base, ranged_standoff_trial: "standoff" };
interface Entity {
  id: number;
  kind: number;
  nest: number;
  owner: number;
  pos: Vec;
  hp: number;
  home: Vec;
  leash: number;
}
interface Spawn {
  tick: number;
  nest: number;
  kinds: number[];
  swarm: boolean;
  detour: number;
  position: Vec;
  weight: number;
  kindCounts: EnemyKindAmounts;
  rangedPhase?: CompositionPhase;
}
interface Boundary {
  tickNum: number;
  depth: number;
  destroyed: number;
  apexKills: number;
  nextWindow: number;
  compositionPhase: CompositionPhase;
  exposedRangedPhase: CompositionPhase;
  earlyRangedActive: boolean;
  pending: Spawn[];
  enemies: Entity[];
  rngMix: Rng;
  rngSpawn: Rng;
  guild: Vec;
  advs: { id: number; pos: Vec; stage: number }[];
  st: { tauntR: number }[];
  movesX: number[];
  movesY: number[];
  computeStats(): void;
  buildAliveCache(): void;
  targetFor(px: number, py: number, r: number, hx: number, hy: number, leash: number): number;
  enemyStepInto(e: Entity, slot: number): void;
  loot: number;
  decideWindow(): void;
  addEnemy(kind: number, stage: number, p: Vec): number;
  command(index: number, cmd: { tick: number; type: string; squad: number; node: string }): void;
}
const boundary = (s: Sim) => s as unknown as Boundary;
const decide = (s: Boundary, depth: number) => {
  s.depth = depth;
  s.tickNum = s.nextWindow - 50;
  s.decideWindow();
};

describe("ranged standoff comparison #547", () => {
  it("rejects arbitrary values, missing composition/ranged and conflicting experiments", () => {
    expect(validateSetup(early)).toEqual([]);
    expect(validateSetup(candidate)).toEqual([]);
    expect(
      validateSetup({ ...base, ranged_standoff_trial: "arbitrary" } as unknown as Setup),
    ).toContain('core: setup: ranged_standoff_trial must be "early" or "standoff"');
    expect(validateSetup({ ...early, enemy_kinds: ["normal"] })).toContain(
      "core: setup: ranged_standoff_trial requires nest_composition and ranged enemy kind",
    );
    expect(validateSetup({ ...early, nest_composition: false })).toContain(
      "core: setup: ranged_standoff_trial requires nest_composition and ranged enemy kind",
    );
    expect(validateSetup({ ...early, guild_attack_trial: true })).toContain(
      "core: setup: ranged_standoff_trial is a separate playtest",
    );
    expect(validateSetup({ ...early, nest_reward_trial: true })).toContain(
      "core: setup: ranged_standoff_trial is a separate playtest",
    );
    expect(newSim({ seed: 1, setup: early }).stateHashHex()).not.toBe(
      newSim({ seed: 1, setup: candidate }).stateHashHex(),
    );
  });
  it("changes only five normal percent before phase4; exactly one draw and legacy phases unaffected", () => {
    for (const profile of ["group", "strong", "fast"] as const)
      for (const phase of [0, 1, 2, 3, 4, 5, 6] as const)
        for (const strong of [false, true])
          for (const fast of [false, true]) {
            const a = emptyComposition(),
              b = emptyComposition();
            writeComposition(a, profile, phase, strong, fast, true);
            writeComposition(b, profile, phase, strong, fast, true, true);
            if (phase < 4)
              expect(b.kind_percent).toEqual({
                ...a.kind_percent,
                normal: a.kind_percent.normal - 5,
                ranged: 5,
              });
            else expect(b).toEqual(a);
            let changed = 0;
            for (let draw = 0; draw < 100; draw++) {
              let count = 0;
              const rng = {
                intn: (n: number) => {
                  expect(n).toBe(100);
                  count++;
                  return draw;
                },
              } as unknown as Rng;
              const before = pickKind(rng, profile, phase, strong, fast, true);
              const after = pickKind(rng, profile, phase, strong, fast, true, true);
              expect(count).toBe(2);
              if (before !== after) {
                expect(before).toBe(ENEMY_NORMAL);
                expect(after).toBe(ENEMY_RANGED);
                changed++;
              }
            }
            expect(changed).toBe(phase < 4 ? 5 : 0);
          }
  });
  for (const seed of [1, 101])
    it(`seed ${seed}: next-wave-only latch and marker counts, phase and RNG unchanged`, () => {
      const build = (setup: Setup) =>
        newSim({
          seed,
          setup: { ...setup, tuning: { ...setup.tuning, spawn_per_window: 100000 } },
        });
      const sims = [build(base), build(early), build(candidate)];
      const bs = sims.map(boundary);
      for (const x of bs) decide(x, 3);
      expect(bs[1]!.pending).toEqual(bs[0]!.pending);
      expect(bs[2]!.pending).toEqual(bs[1]!.pending);
      const old = JSON.parse(JSON.stringify(bs[0]!.pending)) as Spawn[];
      for (const x of bs) decide(x, 4);
      expect(bs.map((x) => x.earlyRangedActive)).toEqual([false, true, true]);
      expect(bs.map((x) => x.compositionPhase)).toEqual([0, 0, 0]);
      expect(bs.map((x) => x.exposedRangedPhase)).toEqual([0, 0, 0]);
      expect(bs[1]!.pending.slice(0, old.length)).toEqual(old);
      expect(bs[2]!.pending).toEqual(bs[1]!.pending);
      expect(JSON.stringify(bs[0]!.rngMix)).toBe(JSON.stringify(bs[1]!.rngMix));
      expect(JSON.stringify(bs[0]!.rngSpawn)).toBe(JSON.stringify(bs[1]!.rngSpawn));
      const schedule = (b: Boundary) =>
        b.pending.map((p) => ({
          tick: p.tick,
          nest: p.nest,
          swarm: p.swarm,
          detour: p.detour,
          position: p.position,
          weight: p.weight,
          length: p.kinds.length,
        }));
      expect(schedule(bs[1]!)).toEqual(schedule(bs[0]!));
      expect(bs[1]!.pending.slice(old.length).flatMap((p) => p.kinds)).toContain(ENEMY_RANGED);
      const v = sims[1]!.view();
      expect(v.nests.every((n) => n.composition?.kind_percent.ranged === 5)).toBe(true);
      expect(JSON.parse(JSON.stringify(sims[1]!.viewInto(createViewBuffer())))).toEqual(v);
      for (const m of v.markers)
        expect(Object.values(m.kind_counts!).reduce((a, b) => a + b, 0)).toBe(m.count);
      const cap = boundary(
        newSim({ seed, setup: { ...early, tuning: { ...early.tuning, max_enemies: 1 } } }),
      );
      cap.addEnemy(ENEMY_NORMAL, 0, cap.guild);
      decide(cap, 4);
      expect(cap.earlyRangedActive).toBe(false);
      expect(cap.pending).toHaveLength(0);
      // Early exposure is not a substitute for the old phase4/5 spawn exposure.
      for (const b of bs) {
        b.pending = [];
        b.compositionPhase = 4;
        b.destroyed = 5;
        decide(b, 16);
        expect(b.compositionPhase).toBe(4);
      }
    });
});

function encounter(
  seed: number,
  job: string,
  mode: "early" | "standoff",
  gap: number,
  advance: boolean,
  kind = ENEMY_RANGED,
  owner = 0,
) {
  const tier = job === "bowmaster" ? JobTier.Gold : JobTier.Bronze;
  const prep = tier === JobTier.Gold ? stage5AbilitySetup(1) : stage4JobSetup(tier);
  const setup: Setup = {
    ...prep,
    squad_jobs: [job],
    squad_limit: 2,
    start: [
      { squad: 1, job },
      { squad: 1, job },
    ],
    abilities: prep.abilities.filter((a) => a.job === job),
    ...(prep.ultimate_jobs ? { ultimate_jobs: prep.ultimate_jobs.filter((j) => j === job) } : {}),
    no_boss: true,
    nest_composition: true,
    enemy_kinds: ["normal", "strong", "ranged"],
    ranged_standoff_trial: mode,
    tuning: {
      ...prep.tuning,
      terrain_land_count: 0,
      first_window_start: RUN_TICKS,
      small_nest_radius: 2500,
      small_nest_hp: 1_000_000,
      nest_base_hp: 1_000_000,
      start_open_nests: 1,
      max_open_nests: 1,
      depth_per_second: 0,
      depth_per_kill: 0,
      depth_nest_permille: 0,
    },
  };
  let enemyHits = 0,
    allyHits = 0;
  const sim = newSim({ seed, setup }, (_t, k) => {
    if (k === EV_ENEMY_HIT) enemyHits++;
    if (k === EV_ADV_HIT) allyHits++;
  });
  const b = boundary(sim);
  b.loot = 1e9;
  b.depth = 7;
  for (let i = 0; i < 9; i++)
    b.command(0, { tick: 0, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade });
  expect(b.advs.every((a) => a.stage === 10)).toBe(true);
  const point = (n: number) => ({
    x: b.guild.x + (seed === 1 ? 0 : -n),
    y: b.guild.y + (seed === 1 ? n : 0),
  });
  const order = (p: Vec) => [{ tick: b.tickNum, type: CommandType.Move, squad: 1, point: p }];
  for (let t = 0; t < 80; t++) sim.step(t === 0 ? order(point(450)) : []);
  expect(b.advs.every((a) => a.pos.x === point(450).x && a.pos.y === point(450).y)).toBe(true);
  const e = b.enemies[b.addEnemy(kind, 6, point(450 + gap))]!;
  e.nest = 1;
  if (owner !== 0) {
    e.owner = owner;
    e.home = { ...e.pos };
    e.leash = 900;
  }
  const origin = { ...e.pos };
  let moving = 0;
  for (let t = 0; t < 400 && !sim.over(); t++) {
    const p = { ...e.pos };
    sim.step(t === 15 && advance && b.enemies.includes(e) ? order({ ...e.pos }) : []);
    if (t < 15 && (p.x !== e.pos.x || p.y !== e.pos.y)) moving++;
    if (!b.enemies.includes(e)) break;
  }
  return {
    moving,
    enemyHits,
    allyHits,
    kills: sim.result().kills,
    downs: sim.result().record.downs,
    origin,
  };
}
for (const seed of [1, 101])
  for (const gap of [650, 680])
    it(`seed ${seed}, ${gap}: bronze waiting is vulnerable, forward wins; gold range already reaches`, () => {
      const old = encounter(seed, "archer", "early", gap, false);
      const modern = encounter(seed, "archer", "standoff", gap, false);
      expect(old.kills).toBe(1);
      expect(old.moving).toBeGreaterThan(0);
      expect(modern.moving).toBe(0);
      expect(modern.enemyHits).toBeGreaterThan(old.enemyHits);
      expect(modern.allyHits).toBe(0);
      expect(modern.kills).toBe(0);
      const forward = encounter(seed, "archer", "standoff", gap, true);
      expect(forward.kills).toBe(1);
      expect(forward.downs).toBe(0);
      const goldOld = encounter(seed, "bowmaster", "early", gap, false);
      const goldNew = encounter(seed, "bowmaster", "standoff", gap, false);
      for (const gold of [goldOld, goldNew]) {
        expect(gold.kills).toBe(1);
        expect(gold.downs).toBe(0);
        expect(gold.allyHits).toBe(1);
      }
      expect(goldNew.enemyHits).toBe(goldOld.enemyHits);
      expect(goldNew.moving).toBe(0);
      for (const mode of ["early", "standoff"] as const) {
        expect(encounter(seed, "warrior", mode, gap, false).kills).toBe(0);
        expect(encounter(seed, "warrior", mode, gap, true).kills).toBe(1);
      }
      for (const kind of [ENEMY_NORMAL, ENEMY_STRONG, ENEMY_FAST]) {
        // Fast not on this fixture's spawn list, but its actual movement is unchanged.
        expect(encounter(seed, "archer", "standoff", gap, false, kind)).toEqual(
          encounter(seed, "archer", "early", gap, false, kind),
        );
      }
      expect(encounter(seed, "archer", "standoff", gap, false, ENEMY_RANGED, 99)).toEqual(
        encounter(seed, "archer", "early", gap, false, ENEMY_RANGED, 99),
      );
    });

it("keeps taunt and escort preference, real terrain routing and random reservations untouched", () => {
  const move = (b: Boundary, e: Entity) => {
    const slot = b.advs.length;
    const rng = JSON.stringify([b.rngMix, b.rngSpawn]),
      pending = JSON.stringify(b.pending);
    b.enemyStepInto(e, slot);
    expect(JSON.stringify([b.rngMix, b.rngSpawn])).toBe(rng);
    expect(JSON.stringify(b.pending)).toBe(pending);
    return [b.movesX[slot]! - e.pos.x, b.movesY[slot]! - e.pos.y];
  };
  for (const setup of [early, candidate]) {
    const b = boundary(
      newSim({
        seed: 42,
        setup: {
          ...setup,
          unlocked: { ...setup.unlocked, abilities: ["taunt"] },
          squad_jobs: ["warrior", "archer"],
          start: [
            { squad: 1, job: "warrior" },
            { squad: 2, job: "archer" },
          ],
          abilities: [{ job: "warrior", ability: "taunt" }],
          tuning: { ...setup.tuning, terrain_land_count: 0 },
        },
      }),
    );
    const g = b.guild;
    b.advs[0]!.pos = { ...g };
    b.advs[1]!.pos = { x: g.x + 90, y: g.y };
    const e = b.enemies[b.addEnemy(ENEMY_RANGED, 0, { x: g.x + 590, y: g.y })]!;
    e.nest = 1;
    b.computeStats();
    b.buildAliveCache();
    expect(b.st[0]!.tauntR).toBeGreaterThan(0);
    expect(
      b.targetFor(
        e.pos.x,
        e.pos.y,
        setup.ranged_standoff_trial === "standoff" ? 680 : 600,
        0,
        0,
        0,
      ),
    ).toBe(0);
    expect(move(b, e)).toEqual([0, 0]);
    const escort = b.enemies[b.addEnemy(ENEMY_RANGED, 0, { x: g.x + 740, y: g.y })]!;
    escort.owner = 123;
    escort.home = { ...escort.pos };
    escort.leash = 1000;
    expect(move(b, escort)).toEqual([0, 0]);
  }
  const steps = [early, candidate].map((setup) => {
    const sim = newSim({ seed: 42, setup }),
      b = boundary(sim),
      map = sim.terrainView(),
      g = b.guild;
    const cell = (p: Vec) =>
      Math.floor((p.x - map.origin) / map.cell) +
      map.size * Math.floor((p.y - map.origin) / map.cell);
    const p = [
      { x: g.x + 650, y: g.y },
      { x: g.x - 650, y: g.y },
      { x: g.x, y: g.y + 650 },
      { x: g.x, y: g.y - 650 },
    ].find((p) => map.route[cell(p)]! >= 0 || map.direct[cell(p)] === 1)!;
    expect(p).toBeDefined();
    const e = b.enemies[b.addEnemy(ENEMY_RANGED, 0, p)]!;
    e.nest = 1;
    b.computeStats();
    b.buildAliveCache();
    return move(b, e);
  });
  expect(steps[0]).not.toEqual([0, 0]);
  expect(steps[1]).toEqual([0, 0]);
});
