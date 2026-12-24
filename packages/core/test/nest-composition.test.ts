import { describe, expect, it } from "vitest";
import {
  createViewBuffer,
  defaultSetup,
  newSim,
  runSim,
  validateSetup,
  type EnemyKindAmounts,
  type NestProfile,
  type Setup,
  type Sim,
  type Vec,
} from "../src/index.js";
import {
  advancePhase,
  emptyComposition,
  pickKind,
  writeComposition,
  type CompositionPhase,
} from "../src/composition.js";
import { ENEMY_FAST, ENEMY_NORMAL, ENEMY_STRONG } from "../src/params.js";
import type { Rng } from "../src/num.js";

/** Controlled window-boundary fixtures; the full-run test below uses only
 * public inputs. No production defaults are changed to force a gate.
 */
interface NestState {
  id: number;
  profile?: NestProfile;
  destroyed: boolean;
}
interface Planned {
  tick: number;
  nest: number;
  swarm: boolean;
  detour: number;
  position: Vec;
  kinds: number[];
  kindCounts: EnemyKindAmounts;
  weight: number;
}
interface Boundary {
  tickNum: number;
  depth: number;
  destroyed: number;
  apexKills: number;
  compositionPhase: CompositionPhase;
  nextWindow: number;
  windowLen: number;
  pending: Planned[];
  nests: NestState[];
  enemies: { kind: number; stage: number; weight: number; nest: number }[];
  decideWindow(): void;
  destroyNest(n: NestState): void;
  updateNests(): void;
  spawnDue(): void;
  credit(id: number): void;
}
const boundary = (sim: Sim): Boundary => sim as unknown as Boundary;
const BASE: Setup = { ...defaultSetup(), no_boss: true, abilities: [] };
const TRIAL: Setup = {
  ...BASE,
  nest_composition: true,
  tuning: { strong_max_percent: 0, spawn_per_window: 60_000 },
};

function decide(b: Boundary): void {
  b.tickNum = b.nextWindow - 50; // unchanged default window_decide_ahead
  b.decideWindow();
}

describe("nest composition trial (#413)", () => {
  it("validates explicit opt-in without changing the old result, view or hash when false", () => {
    const input = { ...BASE, nest_composition: "true" as unknown as boolean };
    expect(validateSetup(input)).toContain("core: setup: nest_composition must be true or false");
    expect(() => newSim({ seed: 1, setup: input })).toThrow(/nest_composition/);
    const old = newSim({ seed: 1, setup: BASE });
    const off = newSim({ seed: 1, setup: { ...BASE, nest_composition: false } });
    expect(off.view()).toStrictEqual(old.view());
    expect(off.stateHashHex()).toBe(old.stateHashHex());
    expect(runSim({ seed: 1, setup: BASE })).toEqual(
      runSim({ seed: 1, setup: { ...BASE, nest_composition: false } }),
    );
  });

  it("announces a fixed initial permutation and uses permitted profiles on later forecasts", () => {
    for (const kinds of [
      ["normal", "strong", "fast"],
      ["normal", "strong"],
      ["normal", "fast"],
      ["normal"],
    ]) {
      for (const seed of [1, 101]) {
        const sim = newSim({ seed, setup: { ...TRIAL, enemy_kinds: kinds } });
        const b = boundary(sim);
        const initial = sim.view().nests;
        expect(initial[0]!.composition?.profile).toBe("group");
        expect(
          initial
            .slice(1)
            .map((n) => n.composition?.profile)
            .sort(),
        ).toEqual(
          (kinds.length === 3
            ? ["fast", "strong"]
            : kinds.length === 2
              ? ["group", kinds[1]!]
              : ["group", "group"]
          ).sort(),
        );
        const before = initial[1]!.composition!.profile;
        b.destroyNest(b.nests[0]!);
        b.updateNests();
        const after = sim.view().nests;
        expect(after.find((n) => n.id === initial[1]!.id)!.composition!.profile).toBe(before);
        const added = after.find((n) => !initial.some((n0) => n.id === n0.id))!;
        expect(added.open).toBe(false);
        const profile = added.composition!.profile;
        expect(["group", ...kinds.slice(1)]).toContain(profile);
        expect(added.composition!.kind_percent.strong === 0 || kinds.includes("strong")).toBe(true);
        expect(added.composition!.kind_percent.fast === 0 || kinds.includes("fast")).toBe(true);
        // Later phase forecasts preserve the newly selected profile before opening.
        b.depth = 20;
        b.apexKills = 5;
        decide(b);
        expect(sim.view().nests.find((n) => n.id === added.id)!.composition!.profile).toBe(profile);
        expect(b.pending.flatMap((p) => p.kinds)).not.toContain(
          kinds.includes("strong") ? -1 : ENEMY_STRONG,
        );
        expect(b.pending.flatMap((p) => p.kinds)).not.toContain(
          kinds.includes("fast") ? -1 : ENEMY_FAST,
        );
      }
    }
  });

  it("has the specified candidate rates, one draw per enemy, and returns forbidden weight to normal", () => {
    const rows = {
      group: [
        2,
        60,
        [
          [90, 0, 10],
          [85, 5, 10],
          [80, 10, 10],
          [75, 15, 10],
        ],
      ],
      strong: [
        1,
        20,
        [
          [90, 10, 0],
          [75, 20, 5],
          [60, 35, 5],
          [45, 50, 5],
        ],
      ],
      fast: [
        1,
        20,
        [
          [70, 0, 30],
          [65, 5, 30],
          [55, 10, 35],
          [45, 15, 40],
        ],
      ],
    } as const;
    for (const profile of ["group", "strong", "fast"] as const) {
      const [weight, swarm, rates] = rows[profile];
      for (const phase of [0, 1, 2, 3] as const) {
        for (const strongAllowed of [true, false]) {
          for (const fastAllowed of [true, false]) {
            const [, s, f] = rates[phase];
            const strong = strongAllowed ? s : 0;
            const fast = fastAllowed ? f : 0;
            const normal = 100 - strong - fast;
            const c = emptyComposition();
            writeComposition(c, profile, phase, strongAllowed, fastAllowed);
            expect(c).toEqual({
              profile,
              phase,
              allocation_weight: weight,
              swarm_percent: swarm,
              kind_percent: { normal, strong, fast },
            });
            let draws = 0;
            const rng = {
              intn: (limit: number) => {
                expect(limit).toBe(100);
                return draws++;
              },
            } as unknown as Rng;
            const results = Array.from({ length: 100 }, () =>
              pickKind(rng, profile, phase, strongAllowed, fastAllowed),
            );
            expect(draws).toBe(100);
            expect(results.filter((k) => k === ENEMY_NORMAL)).toHaveLength(normal);
            expect(results.filter((k) => k === ENEMY_STRONG)).toHaveLength(strong);
            expect(results.filter((k) => k === ENEMY_FAST)).toHaveLength(fast);
          }
        }
      }
    }
    for (const [phase, depth, objectives, reached] of [
      [0, 3, 1, 0],
      [0, 4, 0, 0],
      [0, 4, 1, 1],
      [0, 100, 100, 1],
      [1, 6, 2, 1],
      [1, 7, 1, 1],
      [1, 7, 2, 2],
      [2, 9, 3, 2],
      [2, 10, 2, 2],
      [2, 10, 3, 3],
      [3, 100, 100, 3],
    ] as const) {
      expect(advancePhase(phase, depth, objectives)).toBe(reached);
    }
  });

  it("advances only once per feasible decision, preserves the frozen plans, casts actual spawn stage and cancels destroyed nests", () => {
    const s = newSim({ seed: 101, setup: TRIAL });
    const b = boundary(s);
    b.depth = 10;
    b.destroyed = 0;
    b.apexKills = 0;
    decide(b);
    expect(b.compositionPhase).toBe(0);
    const initial = structuredClone(b.pending);
    expect(initial.length).toBeGreaterThan(0);
    b.apexKills = 3;
    decide(b);
    expect(b.compositionPhase).toBe(1);
    expect(b.pending.slice(0, initial.length)).toStrictEqual(initial);
    const second = structuredClone(b.pending);
    decide(b);
    expect(b.compositionPhase).toBe(2);
    expect(b.pending.slice(0, second.length)).toStrictEqual(second);
    decide(b);
    expect(b.compositionPhase).toBe(3);
    expect(b.pending.slice(0, initial.length)).toStrictEqual(initial);
    expect(s.view().nests.every((n) => n.composition?.phase === 3)).toBe(true);

    const first = b.pending[0]!;
    b.tickNum = first.tick;
    const plannedNow = b.pending.filter((p) => p.tick === first.tick);
    b.depth = 12;
    b.spawnDue();
    expect(b.enemies.map((e) => e.kind)).toEqual(plannedNow.flatMap((p) => p.kinds));
    expect(b.enemies.every((e) => e.stage === 11)).toBe(true);
    const target = b.pending[0]!.nest;
    const survivors = structuredClone(b.pending.filter((p) => p.nest !== target));
    b.destroyNest(b.nests.find((n) => n.id === target)!);
    expect(b.pending).toStrictEqual(survivors);
    expect(s.view().markers.every((m) => m.nest !== target)).toBe(true);
  });

  it("hashes a frozen future decision and trial phase before those enemies appear", () => {
    const s = newSim({ seed: 1, setup: TRIAL });
    const b = boundary(s);
    decide(b);
    const hash = s.stateHashHex();
    const sp = b.pending[0]!;
    const old = sp.kinds[0]!;
    sp.kinds[0] = old === ENEMY_NORMAL ? ENEMY_STRONG : ENEMY_NORMAL;
    expect(s.stateHashHex()).not.toBe(hash);
    sp.kinds[0] = old;
    expect(s.stateHashHex()).toBe(hash);
    const phase = b.compositionPhase;
    b.compositionPhase = 1;
    expect(s.stateHashHex()).not.toBe(hash);
    b.compositionPhase = phase;
    expect(s.stateHashHex()).toBe(hash);
  });

  it("obeys the existing cap and weight with exactly the same total as the disabled trial; blocked windows cannot advance", () => {
    const setup = { ...TRIAL, tuning: { ...TRIAL.tuning, max_enemies: 12 } };
    const trial = newSim({ seed: 1, setup });
    const control = newSim({ seed: 1, setup: { ...setup, nest_composition: false } });
    for (const sim of [trial, control]) {
      const b = boundary(sim);
      b.depth = 20;
      b.destroyed = 3;
      decide(b);
      expect(b.pending.flatMap((p) => p.kinds)).toHaveLength(12);
      expect(b.pending.every((p) => p.weight > 1000)).toBe(true);
    }
    const b = boundary(trial);
    expect(b.compositionPhase).toBe(1);
    expect(b.pending[0]!.weight).toBe(boundary(control).pending[0]!.weight);
    expect(trial.result().record.spawn_decided).toBe(control.result().record.spawn_decided);
    expect(trial.result().record.spawn_capped).toBe(control.result().record.spawn_capped);
    const frozen = structuredClone(b.pending);
    decide(b);
    expect(b.compositionPhase).toBe(1);
    expect(b.pending).toStrictEqual(frozen);
    // No open nest is another reason not to change the composition phase.
    b.pending = [];
    for (const n of b.nests) n.destroyed = true;
    decide(b);
    expect(b.compositionPhase).toBe(1);
  });

  it("changes the actual allocation and swarm pattern without changing the same-depth total", () => {
    const profile = { group: 0, strong: 0, fast: 0 };
    const swarm = { group: 0, strong: 0, fast: 0 };
    const kinds = {
      group: { normal: 0, strong: 0, fast: 0 },
      strong: { normal: 0, strong: 0, fast: 0 },
      fast: { normal: 0, strong: 0, fast: 0 },
    };
    let controlTotal = 0;
    for (const seed of [1, 2, 3, 4, 5, 101, 102, 103, 104, 105]) {
      const setup = { ...TRIAL, tuning: { ...TRIAL.tuning, spawn_per_window: 200_000 } };
      const trial = boundary(newSim({ seed, setup }));
      const control = boundary(newSim({ seed, setup: { ...setup, nest_composition: false } }));
      decide(trial);
      decide(control);
      controlTotal += control.pending.reduce((total, p) => total + p.kinds.length, 0);
      for (const spawn of trial.pending) {
        const key = trial.nests.find((n) => n.id === spawn.nest)!.profile!;
        profile[key] += spawn.kinds.length;
        if (spawn.swarm) swarm[key] += spawn.kinds.length;
        for (const kind of ["normal", "strong", "fast"] as const)
          kinds[key][kind] += spawn.kindCounts[kind];
      }
    }
    expect(Object.values(profile).reduce((a, b) => a + b, 0)).toBe(controlTotal);
    expect(profile.group).toBeGreaterThan(profile.strong * 1.5);
    expect(profile.group).toBeGreaterThan(profile.fast * 1.5);
    expect(swarm.group / profile.group).toBeGreaterThan(swarm.strong / profile.strong);
    expect(swarm.group / profile.group).toBeGreaterThan(swarm.fast / profile.fast);
    expect(kinds.strong.strong).toBeGreaterThan(0);
    expect(kinds.group.strong + kinds.fast.strong).toBe(0);
    expect(kinds.fast.fast / profile.fast).toBeGreaterThan(kinds.group.fast / profile.group);
    expect(kinds.strong.fast).toBe(0);
  });

  it("keeps trial credit identical to the old no-Strong control, even when tuning allows Strong", () => {
    const trial = newSim({ seed: 1, setup: { ...TRIAL, tuning: { strong_max_percent: 50 } } });
    const control = newSim({ seed: 1, setup: { ...BASE, tuning: { strong_max_percent: 0 } } });
    for (const sim of [trial, control]) {
      const b = boundary(sim);
      b.tickNum = 3000;
      for (let id = 1; id <= 8; id++) b.credit(id);
    }
    expect(trial.result().record.nests_destroyed).toEqual(control.result().record.nests_destroyed);
    expect(trial.result().record.nests_destroyed.every((n) => n.escalation !== "strong")).toBe(
      true,
    );
    expect(boundary(trial).windowLen).toBe(boundary(control).windowLen);
  });

  it("publishes only visible scheduled counts with equivalent pooled views, and leaves no trial fields on a reused legacy buffer", () => {
    const s = newSim({ seed: 101, setup: TRIAL });
    const old = newSim({ seed: 101, setup: { ...TRIAL, nest_composition: false } });
    const buf = createViewBuffer();
    for (let tick = 0; tick < 155; tick++) {
      const view = s.view();
      // The old pool permits undefined optional fields; JSON is its wire form.
      expect(JSON.parse(JSON.stringify(s.viewInto(buf)))).toEqual(view);
      const b = boundary(s);
      for (const m of view.markers) {
        expect(m.tick - view.tick).toBeLessThanOrEqual(50);
        const sp = b.pending.find(
          (p) =>
            p.tick === m.tick &&
            p.nest === m.nest &&
            p.kinds.length === m.count &&
            p.swarm === m.swarm &&
            JSON.stringify(p.kindCounts) === JSON.stringify(m.kind_counts),
        );
        expect(sp).toBeDefined();
        expect(Object.values(m.kind_counts!).reduce((a, b) => a + b, 0)).toBe(m.count);
        expect(m.weight).toBe(sp!.weight);
      }
      s.step();
      old.step();
    }
    expect(old.view().nests.every((n) => !Object.hasOwn(n, "composition"))).toBe(true);
    expect(JSON.parse(JSON.stringify(old.viewInto(buf)))).toEqual(old.view());
    expect(old.viewInto(buf).nests.every((n) => !Object.hasOwn(n, "composition"))).toBe(true);
    expect(
      old
        .viewInto(buf)
        .markers.every((m) => !Object.hasOwn(m, "kind_counts") && !Object.hasOwn(m, "weight")),
    ).toBe(true);
  });

  it("replays a full ordinary run with same setup, inputs, checkpoints and end hash", () => {
    const cfg = { seed: 2, setup: { ...BASE, nest_composition: true } };
    const s = newSim(cfg);
    const t = newSim(cfg);
    while (!s.over()) {
      s.step();
      t.step();
      if (s.tick() % 600 === 0) {
        expect(s.stateHashHex()).toBe(t.stateHashHex());
        expect(s.view()).toEqual(t.view());
      }
    }
    expect(t.result()).toEqual(s.result());
    expect(t.replay()).toEqual(s.replay());
    expect(runSim(cfg, s.replay().commands)).toEqual(s.result());
    expect(s.replay().setup.nest_composition).toBe(true);
  });
});
