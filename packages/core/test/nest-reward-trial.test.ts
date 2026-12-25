import { describe, expect, it } from "vitest";
import {
  defaultSetup,
  EV_NEST_DESTROY,
  newSim,
  runSim,
  validateSetup,
  type Setup,
  type Vec,
} from "../src/index.js";
import { ENEMY_NORMAL, tables } from "../src/params.js";
import { resolveSetup } from "../src/setup.js";
import { resolveTuning } from "../src/tuning.js";

interface Nest {
  id: number;
  pos: Vec;
  hp: number;
  destroyed: boolean;
}
interface Enemy {
  nest: number;
  kind: number;
  tier: number;
}
interface Spawn {
  nest: number;
  kinds: number[];
}
interface Inside {
  advs: { pos: Vec; attack: number }[];
  squads: { point: Vec }[];
  nests: Nest[];
  enemies: Enemy[];
  pending: Spawn[];
  loot: number;
  destroyNest(n: Nest): void;
  kill(e: Enemy): void;
  addEnemy(kind: number, stage: number, pos: Vec, weight: number): number;
  newSpawn(
    n: Nest,
    tick: number,
    swarm: boolean,
    size: number,
    detour: number,
    weight: number,
  ): Spawn;
  announceApex(tier: number, ahead: number): void;
  appearApexes(): void;
}

const base: Setup = {
  ...defaultSetup(),
  start: [
    { squad: 1, job: "warrior" },
    { squad: 2, job: "archer" },
  ],
  abilities: [],
  tuning: {
    terrain_land_count: 0,
    spawn_per_window: 0,
    small_nest_hp: 1,
    nest_base_hp: 1,
    start_loot: 600,
    loot_per_tick: 0,
  },
};
const trial: Setup = { ...base, nest_reward_trial: true };

function fixture(seed: number, setup: Setup) {
  const events: number[][] = [];
  const sim = newSim({ seed, setup }, (...event) => events.push(event));
  const c = sim as unknown as Inside;
  const [first, second, third] = c.nests;
  // The actual attack pass destroys two different nests on the same tick.
  // A third nest's pending wave and an already-spawned enemy from the first
  // nest must survive their origin's cancellation.
  for (const [i, nest] of [first!, second!].entries()) {
    c.advs[i]!.pos = { ...nest.pos };
    c.squads[i]!.point = { ...nest.pos };
  }
  for (const n of [first!, second!, third!]) c.pending.push(c.newSpawn(n, 100, true, 2, 0, 1000));
  const enemy = c.enemies[c.addEnemy(ENEMY_NORMAL, 0, third!.pos, 1000)]!;
  enemy.nest = first!.id;
  sim.step();
  return { sim, c, events, enemy, first: first!, second: second!, third: third! };
}

describe("explicit nest reward timing trial (#495)", () => {
  it("derives the indivisible candidate without masking an invalid/competing tuning", () => {
    const old = resolveSetup(base).resolved;
    const current = resolveSetup(trial);
    expect(current.errors).toEqual([]);
    expect(current.resolved.nestRewardTrial).toBe(true);
    expect(current.resolved.tuning).toEqual({ ...old.tuning, nest_loot_bonus: 64 });
    expect(current.resolved.contentHash).toBe(
      resolveTuning({ ...base.tuning, nest_loot_bonus: 64 }).contentHash,
    );
    expect(old.tuning.nest_loot_bonus).toBe(65);
    expect(validateSetup({ ...trial, tuning: { ...base.tuning, nest_loot_bonus: 65 } })).toEqual(
      [],
    );
    for (const v of [30, 64]) {
      expect(validateSetup({ ...trial, tuning: { ...base.tuning, nest_loot_bonus: v } })).toContain(
        "core: setup: nest_reward_trial requires the control nest_loot_bonus of 65",
      );
    }
    expect(validateSetup({ ...trial, nest_reward_trial: "true" as unknown as boolean })).toContain(
      "core: setup: nest_reward_trial must be true or false",
    );
    expect(validateSetup({ ...trial, tuning: { ...base.tuning, nest_loot_bonus: -1 } })).toContain(
      "core: setup: tuning: nest_loot_bonus: must be between 0 and 1000, got -1",
    );
  });

  for (const seed of [1, 101]) {
    it(`seed ${seed}: records both same-tick destructions exactly once, separate from depth/score/kill receipts`, () => {
      const old = fixture(seed, base);
      const disabled = fixture(seed, { ...base, nest_reward_trial: false });
      const f = fixture(seed, trial);
      const a = old.sim.result(),
        b = f.sim.result();
      expect(disabled.sim.result()).toEqual(a);
      expect(disabled.events).toEqual(old.events);
      expect(a.record.loot_nests_centi).toBeUndefined();
      expect(a.nests_destroyed).toBe(2);
      expect(b.nests_destroyed).toBe(2);
      expect(b.score_nests).toBe(a.score_nests);
      expect(b.depth).toBe(a.depth);
      expect(f.sim.view().depth_gauge).toBe(old.sim.view().depth_gauge);
      expect(b.record.nests_destroyed).toEqual(a.record.nests_destroyed);
      expect(b.record.loot_kills_centi).toBe(a.record.loot_kills_centi);
      expect(b.record.loot_time_centi).toBe(a.record.loot_time_centi);
      expect(b.record.loot_nests_centi).toBe(16000);
      expect(f.c.loot - old.c.loot).toBe(16000);
      expect(b.loot - a.loot).toBe(160);
      expect(
        f.events.filter((e) => e[1] === EV_NEST_DESTROY).map((e) => [e[0], e[2], e[4]]),
      ).toEqual([
        [0, f.first.id, 8000],
        [0, f.second.id, 8000],
      ]);
      expect(old.events.filter((e) => e[1] === EV_NEST_DESTROY).map((e) => e[4])).toEqual([0, 0]);
      expect(f.c.pending.map((p) => [p.nest, p.kinds.length])).toEqual([[f.third.id, 2]]);
      expect(f.c.enemies).toContain(f.enemy);
      expect(b.hash).not.toBe(a.hash);
      f.c.destroyNest(f.first);
      expect(f.sim.result()).toEqual(b);

      // Isolate the genuine ordinary/lighting-apex kill reward paths, using
      // synthetic direct calls separate from the real nest attack above.
      const ordinary = (x: typeof f) => {
        const prior = x.c.loot;
        x.c.kill(x.c.enemies[x.c.addEnemy(ENEMY_NORMAL, 0, x.third.pos, 1000)]!);
        return x.c.loot - prior;
      };
      const ordinaryBase = ordinary(old),
        ordinaryTrial = ordinary(f);
      const loot = tables.enemies[ENEMY_NORMAL]!.loot!;
      expect(ordinaryBase).toBe(loot * 230);
      expect(ordinaryTrial).toBe(loot * 228);
      const lamp = (x: typeof f) => {
        const prior = x.c.loot;
        x.c.announceApex(1, 0);
        x.c.appearApexes();
        x.c.kill(x.c.enemies.find((e) => e.tier > 0)!);
        return x.c.loot - prior;
      };
      expect(lamp(f)).toBe(lamp(old));
      expect(f.sim.result().record.loot_nests_centi).toBe(16000);
      const res = f.sim.result(),
        record = res.record;
      expect(
        record.loot_start_centi +
          record.loot_time_centi +
          record.loot_kills_centi +
          record.loot_nests_centi! -
          record.loot_spent.reduce((s, p) => s + p.loot_centi, 0),
      ).toBe(f.c.loot);
    });
  }

  it("has distinct trial identity with zero receipts, preserves raw setup, and replays the live command log", () => {
    const a = newSim({ seed: 1, setup: base });
    const t = newSim({ seed: 1, setup: trial });
    expect(a.stateHashHex()).not.toBe(t.stateHashHex());
    expect(t.result().record.loot_nests_centi).toBe(0);
    expect(t.replay().setup).toEqual(trial);
    const point = t.view().nests[0]!.pos;
    t.step([{ type: "run", squad: 1, tick: 0, point }]);
    while (!t.over()) t.step();
    expect(t.result().nests_destroyed).toBeGreaterThan(0);
    expect(t.result().record.loot_nests_centi).toBe(t.result().nests_destroyed * 8000);
    expect(runSim({ seed: 1, setup: trial }, t.inputs())).toEqual(t.result());
  });
});

// #561: use the same real attack fixture as #495, with the normal reward
// multiplier unchanged. Pending waves are two ordinary heads per origin.
describe("cancelled booked-wave payout trial (#561)", () => {
  const candidate: Setup = { ...base, cancelled_wave_payout_trial: true };
  it("keeps tuning, validates isolated flags, and records only actual cancelled heads", () => {
    expect(resolveSetup(candidate).resolved.tuning).toEqual(resolveSetup(base).resolved.tuning);
    expect(validateSetup(candidate)).toEqual([]);
    expect(validateSetup({ ...candidate, nest_reward_trial: true })).toContain(
      "core: setup: cancelled_wave_payout_trial is a separate playtest",
    );
    expect(validateSetup({ ...candidate, nest_composition: true })).toContain(
      "core: setup: cancelled_wave_payout_trial is a separate playtest",
    );
    expect(
      validateSetup({ ...candidate, cancelled_wave_payout_trial: "true" as unknown as boolean }),
    ).toContain("core: setup: cancelled_wave_payout_trial must be true or false");
    const a = fixture(1, base),
      b = fixture(1, candidate);
    const payouts = b.events.filter((e) => e[1] === EV_NEST_DESTROY).map((e) => e[4]);
    // First nest precedes credit; the second uses the incremented count.
    const unit = tables.enemies[ENEMY_NORMAL]!.loot!;
    expect(payouts).toEqual([unit * 200, unit * 330]);
    expect(b.c.loot - a.c.loot).toBe(payouts[0]! + payouts[1]!);
    const res = b.sim.result();
    expect(res.record.loot_nests_centi).toBe(530 * unit);
    expect(res.record.loot_kills_centi).toBe(a.sim.result().record.loot_kills_centi);
    expect(res.record.nests_destroyed).toEqual(a.sim.result().record.nests_destroyed);
    expect(res.score).toBe(a.sim.result().score);
    expect(b.sim.view().depth_gauge).toBe(a.sim.view().depth_gauge);
    const expected = a.events.map((e) =>
      e[1] === EV_NEST_DESTROY
        ? [...e.slice(0, 4), e[2] === b.first.id ? payouts[0] : payouts[1]]
        : e,
    );
    expect(b.events).toEqual(expected);
    expect(b.c.pending).toEqual(a.c.pending);
    expect(b.c.enemies).toContain(b.enemy);
    b.c.destroyNest(b.first);
    expect(b.sim.result()).toEqual(res);
    expect(fixture(1, { ...base, cancelled_wave_payout_trial: false }).sim.result()).toEqual(
      a.sim.result(),
    );
    const zero = newSim({ seed: 1, setup: candidate });
    const z = zero as unknown as Inside;
    expect(zero.result().record.loot_nests_centi).toBe(0);
    z.destroyNest(z.nests[0]!);
    expect(zero.result().record.loot_nests_centi).toBe(0);
  });

  it("excludes a due wave already emitted on this tick, but pays another booked wave", () => {
    const s = newSim({ seed: 1, setup: candidate });
    const c = s as unknown as Inside & { tickNum: number; spawnDue(): void };
    const n = c.nests[0]!,
      other = c.nests[1]!;
    c.tickNum = 40;
    c.pending.push(c.newSpawn(n, 40, false, 1, 0, 1000));
    c.pending.push(c.newSpawn(n, 41, false, 2, 0, 1000));
    const otherWave = c.newSpawn(other, 42, false, 1, 0, 1000);
    c.pending.push(otherWave);
    c.spawnDue();
    const emitted = c.enemies.find((e) => e.nest === n.id)!;
    expect(emitted).toBeDefined();
    const before = c.loot;
    c.destroyNest(n);
    expect(c.loot - before).toBe(tables.enemies[ENEMY_NORMAL]!.loot! * 200);
    expect(c.pending).toEqual([otherWave]);
    expect(c.enemies).toContain(emitted);
  });
  it("uses the actual kill rounding before credit, across stage/count boundaries", () => {
    for (const depth of [3, 4])
      for (const destroyed of [0, 1]) {
        const setup = {
          ...candidate,
          tuning: { ...candidate.tuning, nest_loot_bonus: 30, kill_loot_percent: 1000 },
        };
        const s = newSim({ seed: 1, setup }),
          q = newSim({ seed: 1, setup });
        type Internal = Inside & { depth: number; destroyed: number; stage(): number };
        const c = s as unknown as Internal,
          d = q as unknown as Internal;
        c.depth = d.depth = depth;
        c.destroyed = d.destroyed = destroyed;
        const n = c.nests[0]!,
          weight = 1333,
          stage = c.stage();
        const wave = c.newSpawn(n, 1, false, 2, 0, weight);
        wave.kinds = [ENEMY_NORMAL, ENEMY_NORMAL];
        c.pending.push(wave);
        const initial = d.loot;
        d.kill(d.enemies[d.addEnemy(ENEMY_NORMAL, stage, d.nests[0]!.pos, weight)]!);
        const expected = (d.loot - initial) * 2,
          before = c.loot;
        c.destroyNest(n);
        expect(c.loot - before).toBe(expected);
        expect(s.result().record.loot_nests_centi).toBe(expected);
        expect(s.result().record.loot_kills_centi).toBe(0);
        expect(c.pending).toEqual([]);
      }
  });
});
