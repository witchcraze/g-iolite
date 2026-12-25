import { describe, expect, it } from "vitest";
import {
  createViewBuffer,
  defaultSetup,
  EV_NEST_DESTROY,
  EV_NEST_RENEWAL_NOTICE,
  EV_NEST_RETIRE,
  newSim,
  runSim,
  TICKS_PER_MINUTE,
  validateSetup,
  type NestRenewalRecord,
  type Setup,
  type Sim,
  type Vec,
} from "../src/index.js";
import { DEFAULT_TUNING } from "../src/tuning.js";

interface Nest {
  id: number;
  small: boolean;
  ring: number;
  pos: Vec;
  open: boolean;
  destroyed: boolean;
  hp: number;
  renewal?: NestRenewalRecord;
}
interface Spawn {
  tick: number;
  nest: number;
  kinds: number[];
  weight: number;
  detour: number;
}
interface Boundary {
  depth: number;
  gauge: number;
  loot: number;
  tickNum: number;
  frontRenewalStep: number;
  renewingNest?: Nest;
  nests: Nest[];
  pending: Spawn[];
  enemies: { nest: number; weight: number; detour: boolean }[];
  nextWindow: number;
  carry: number;
  compositionPhase: number;
  updateNests(): void;
  decideWindow(): void;
  spawnDue(): void;
  destroyNest(n: Nest): void;
  newSpawn(
    n: Nest,
    tick: number,
    swarm: boolean,
    size: number,
    detour: number,
    weight: number,
  ): Spawn;
}
const base: Setup = {
  ...defaultSetup(),
  abilities: [],
  no_boss: true,
  nest_composition: true,
  guild_attack_trial: true,
  tuning: { terrain_land_count: 0, strong_max_percent: 0, spawn_per_window: 5000 },
};
const trial: Setup = { ...base, front_renewal_trial: true };
const boundary = (sim: Sim) => sim as unknown as Boundary;
function fixed(seed: number, tuning: Setup["tuning"] = {}) {
  const events: number[][] = [];
  const sim = newSim({ seed, setup: { ...trial, tuning: { ...base.tuning, ...tuning } } }, (...e) =>
    events.push(e),
  );
  return { sim, b: boundary(sim), events };
}
function decide(b: Boundary) {
  b.nextWindow = b.tickNum + DEFAULT_TUNING.window_decide_ahead;
  b.decideWindow();
}
const live = (b: Boundary) => b.nests.filter((n) => !n.destroyed);
const heads = (sp: Spawn[]) => sp.reduce((n, p) => n + p.kinds.length, 0);

describe("front renewal trial (#500, core-only prototype)", () => {
  it("rejects malformed flags and requires the actual guild-attack control; absent/false remain equal", () => {
    expect(validateSetup({ ...base, front_renewal_trial: "true" as unknown as boolean })).toContain(
      "core: setup: front_renewal_trial must be true or false",
    );
    expect(validateSetup({ ...trial, guild_attack_trial: false })).toContain(
      "core: setup: front_renewal_trial requires guild_attack_trial",
    );
    const a = newSim({ seed: 1, setup: base });
    const b = newSim({ seed: 1, setup: { ...base, front_renewal_trial: false } });
    expect(a.stateHashHex()).toBe(b.stateHashHex());
    expect(a.view()).toEqual(b.view());
    expect(runSim({ seed: 1, setup: base })).toEqual(
      runSim({ seed: 1, setup: { ...base, front_renewal_trial: false } }),
    );
    expect(a.result().record).not.toHaveProperty("nest_renewals");
  });

  for (const seed of [1, 101]) {
    it(`seed ${seed}: multi-step widening coalesces; expires only after the last due wave; retains enemy and caps`, () => {
      const { sim, b, events } = fixed(seed);
      b.depth = 7;
      b.frontRenewalStep = 3;
      b.updateNests();
      expect(live(b)).toHaveLength(6);
      b.depth = 11;
      b.tickNum = 10;
      b.updateNests();
      const n = b.renewingNest!;
      const deadline = 10 + TICKS_PER_MINUTE;
      expect(n.id).toBe(1);
      expect(n.small).toBe(true);
      expect(sim.view().nests.find((x) => x.id === n.id)?.stop_reservations_at).toBe(deadline);
      expect(events.filter((x) => x[1] === EV_NEST_RENEWAL_NOTICE)).toEqual([
        [10, EV_NEST_RENEWAL_NOTICE, n.id, deadline, 0],
      ]);
      // Further growth while waiting must not start a second notice.
      b.depth = 15;
      b.tickNum = 11;
      b.updateNests();
      expect(sim.result().record.nest_renewals).toHaveLength(1);
      const booked = b.newSpawn(n, deadline, false, 1, 0, 1500);
      b.pending.push(booked);
      const before = sim.result();
      const gauge = b.gauge;
      const loot = b.loot;
      b.tickNum = deadline;
      b.updateNests();
      expect(n.destroyed).toBe(false);
      // Last reservation may execute at the exact cutoff. No new reservation
      // goes to that origin; other open origins receive the allocated heads.
      decide(b);
      expect(b.pending.filter((p) => p.nest === n.id)).toEqual([booked]);
      expect(heads(b.pending)).toBeGreaterThan(1);
      b.spawnDue();
      expect(b.enemies.some((e) => e.nest === n.id && e.weight === 1500)).toBe(true);
      expect(n.destroyed).toBe(false);
      b.tickNum++;
      b.updateNests();
      expect(n.destroyed).toBe(true);
      expect(b.enemies.some((e) => e.nest === n.id && e.weight === 1500)).toBe(true);
      expect(live(b)).toHaveLength(6);
      expect(b.nests.at(-1)?.ring).toBe(sim.view().nest_ring);
      expect(sim.view().nests.some((x) => x.id === n.id)).toBe(false);
      expect(sim.result().nests_destroyed).toBe(before.nests_destroyed);
      expect(sim.result().score).toBe(before.score);
      expect(b.gauge).toBe(gauge);
      expect(b.loot).toBe(loot);
      expect(sim.result().record.nest_renewals).toEqual([
        {
          nest: n.id,
          notice_tick: 10,
          stop_reservations_at: deadline,
          end_tick: deadline + 1,
          end_kind: "natural",
        },
      ]);
      expect(events.filter((x) => x[1] === EV_NEST_RETIRE)).toEqual([
        [deadline + 1, EV_NEST_RETIRE, n.id, 0, 0],
      ]);
      expect(events.filter((x) => x[1] === EV_NEST_DESTROY)).toHaveLength(0);
      expect(sim.result().record.spawn_renewal_dropped).toBe(0);
    });

    it(`seed ${seed}: active destruction before expiry wins, cancels exactly its own pending waves`, () => {
      const { sim, b, events } = fixed(seed);
      b.depth = 3;
      b.tickNum = 10;
      b.updateNests();
      const n = b.renewingNest!;
      const other = live(b).find((x) => x !== n)!;
      const survivor = b.newSpawn(other, 12, false, 1, 0, 1000);
      b.pending.push(b.newSpawn(n, 12, false, 1, 0, 1500), survivor);
      b.tickNum = n.renewal!.stop_reservations_at;
      const before = sim.result();
      b.destroyNest(n);
      b.destroyNest(n); // guard the trial against double credit.
      expect(b.pending).toEqual([survivor]);
      expect(sim.result().nests_destroyed).toBe(before.nests_destroyed + 1);
      expect(sim.result().score_nests).toBe(before.score_nests + DEFAULT_TUNING.nest_score);
      expect(sim.result().record.nest_renewals?.[0]?.end_kind).toBe("destroyed");
      expect(sim.result().record.nest_renewals?.[0]?.end_tick).toBe(b.tickNum);
      expect(events.filter((x) => x[1] === EV_NEST_DESTROY)).toHaveLength(1);
      b.updateNests();
      expect(events.filter((x) => x[1] === EV_NEST_RETIRE)).toHaveLength(0);
    });

    it(`seed ${seed}: global cap/weight and the all-draining exception do not defer a burst`, () => {
      const { sim, b } = fixed(seed, { start_open_nests: 1, max_open_nests: 1, max_enemies: 2 });
      b.depth = 3;
      b.tickNum = 10;
      b.updateNests();
      const n = b.renewingNest!;
      const deadline = n.renewal!.stop_reservations_at;
      const booked = b.newSpawn(n, deadline + 1, false, 1, 0, 1000);
      b.pending.push(booked);
      b.tickNum = deadline;
      b.updateNests();
      const phase = b.compositionPhase;
      decide(b);
      expect(b.pending).toEqual([booked]);
      expect(sim.result().record.spawn_decided).toBe(0);
      expect(sim.result().record.spawn_renewal_dropped).toBe(1);
      expect(sim.result().record.spawn_capped).toBeGreaterThan(0);
      expect(b.carry).toBeLessThan(1000);
      expect(b.compositionPhase).toBe(phase);
      b.tickNum++;
      b.spawnDue();
      b.tickNum++;
      b.updateNests();
      expect(live(b)).toHaveLength(1);
      expect(b.enemies.some((x) => x.nest === n.id)).toBe(true);
      expect(b.nests.at(-1)?.ring).toBe(sim.view().nest_ring);
    });
  }

  it("preserves old weighted reservation counts when an alternative origin is open", () => {
    const { sim, b } = fixed(1, { max_enemies: 2 });
    b.depth = 3;
    b.tickNum = 10;
    b.updateNests();
    const n = b.renewingNest!;
    const deadline = n.renewal!.stop_reservations_at;
    const booked = b.newSpawn(n, deadline + 20, false, 1, 0, 1600);
    b.pending.push(booked);
    b.tickNum = deadline;
    b.updateNests();
    decide(b);
    const added = b.pending.filter((p) => p !== booked);
    expect(heads(added)).toBe(1);
    expect(added[0]?.nest).not.toBe(n.id);
    expect(added[0]?.weight).toBe(DEFAULT_TUNING.max_enemy_weight_percent * 10);
    expect(booked.weight).toBe(1600);
    expect(sim.result().record.spawn_renewal_dropped).toBe(0);
  });

  it("pooled View removes stale notices, result copies records, and pending end stays pending", () => {
    const { sim, b } = fixed(1);
    const buf = createViewBuffer();
    b.depth = 3;
    b.tickNum = 10;
    b.updateNests();
    const first = b.renewingNest!;
    expect(sim.viewInto(buf)).toEqual(sim.view());
    const snapshot = sim.result();
    expect(snapshot.record.nest_renewals?.[0]).not.toHaveProperty("end_tick");
    b.tickNum += TICKS_PER_MINUTE;
    b.updateNests();
    expect(sim.viewInto(buf)).toEqual(sim.view());
    expect(sim.viewInto(buf).nests.every((n) => !Object.hasOwn(n, "stop_reservations_at"))).toBe(
      true,
    );
    expect(first.destroyed).toBe(true);
    expect(snapshot.record.nest_renewals?.[0]).not.toHaveProperty("end_tick");
    const off = newSim({ seed: 1, setup: base });
    expect(off.viewInto(buf)).toEqual(off.view());
  });

  it("actual step at cutoff: ultimate command wins before retirement; ordinary attack comes afterward", () => {
    const setup: Setup = {
      ...trial,
      unlocked: { ...trial.unlocked, jobs: [...trial.unlocked.jobs, "bowmaster"] },
      squad_jobs: ["bowmaster"],
      start: [{ squad: 1, job: "bowmaster" }],
      ultimate_jobs: ["bowmaster"],
      tuning: { ...trial.tuning, spawn_per_window: 0, terrain_land_count: 0 },
    };
    for (const active of [false, true]) {
      const events: number[][] = [];
      const sim = newSim({ seed: 1, setup }, (...e) => events.push(e));
      const b = boundary(sim) as Boundary & {
        advs: { pos: Vec; attack: number; cooldown: number }[];
        squads: { point: Vec }[];
      };
      b.depth = 3;
      b.tickNum = 10;
      b.updateNests();
      const n = b.renewingNest!;
      n.hp = 1;
      b.advs[0]!.pos = { ...n.pos };
      b.squads[0]!.point = { ...n.pos };
      b.advs[0]!.cooldown = 0;
      const tick = n.renewal!.stop_reservations_at;
      b.tickNum = tick;
      sim.step(active ? [{ tick, type: "ultimate", squad: 1 }] : []);
      expect(n.destroyed).toBe(true);
      expect(sim.result().record.nest_renewals?.[0]?.end_kind).toBe(
        active ? "destroyed" : "natural",
      );
      expect(sim.result().nests_destroyed).toBe(active ? 1 : 0);
      expect(events.filter((e) => e[1] === EV_NEST_RETIRE)).toHaveLength(active ? 0 : 1);
      expect(events.filter((e) => e[1] === EV_NEST_DESTROY)).toHaveLength(active ? 1 : 0);
    }
  });

  it("whole public runs reproduce events/result/replay (including natural retirement)", () => {
    const setup: Setup = {
      ...trial,
      tuning: {
        ...trial.tuning,
        spawn_per_window: 0,
        depth_per_second: 1000,
        guild_durability: 10000,
      },
    };
    const run = () => {
      const events: number[][] = [];
      const sim = newSim({ seed: 1, setup }, (...e) => events.push(e));
      while (!sim.over()) sim.step();
      return { result: sim.result(), replay: sim.replay(), events };
    };
    const a = run();
    expect(a.events.some((x) => x[1] === EV_NEST_RETIRE)).toBe(true);
    expect(run()).toEqual(a);
    expect(runSim({ seed: a.replay.seed, setup: a.replay.setup }, a.replay.commands)).toEqual(
      a.result,
    );
  });
});
