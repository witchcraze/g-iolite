import { describe, expect, it } from "vitest";
import {
  CommandType,
  apexWalk,
  defaultSetup,
  firstStateSetup,
  newSim,
  nestRing,
  type Command,
  type Setup,
  type Sim,
  type View,
} from "../src/index.js";
import { openNests, ringSteps } from "../src/depth.js";
import type { Terrain } from "../src/terrain.js";
import { DEFAULT_TUNING as T, resolveTuning } from "../src/tuning.js";

// Nests come closer first and farther as the night deepens (prototype-spec §3.6, #312).

/** How far a walk may be from the length asked for: 1.5 seconds. */
const OFF = 150;

/**
 * A guild that holds, and a night that deepens by time alone however many Hikui
 * stand, so a run goes through every ring with nobody fighting.
 */
const LASTING: Setup = {
  ...defaultSetup(),
  tuning: {
    guild_durability: 100_000_000,
    apex_overflow: 12,
    depth_need: 1200,
    depth_need_step_percent: 0,
    depth_per_kill: 0,
    depth_nest_permille: 0,
  },
};

function walkOf(s: Sim, p: { x: number; y: number }): number {
  return (s as unknown as { terrain: Terrain }).terrain.costToGuild(s.view().guild, p);
}

/** Runs squad 1 at the first open nest, so that nests break and others come. */
function raid(v: View): Command[] {
  const n = v.nests.find((o) => o.open);
  if (v.tick % 50 !== 0 || n === undefined) return [];
  return [{ tick: v.tick, type: CommandType.Run, squad: 1, point: { ...n.pos } }];
}

describe("the widening ring (#312)", () => {
  it("goes from 21 to 50 seconds of walking, a step every two depths, with a nest more each", () => {
    const depths = [1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 40];
    const steps = depths.map((d) => ringSteps(d, T));
    expect(steps).toEqual([0, 0, 1, 1, 2, 3, 4, 4, 5, 5, 5]);
    const each = [0, 1, 2, 3, 4, 5];
    const rings = each.map((k) => nestRing(k, T));
    expect(rings).toEqual([2100, 2680, 3260, 3840, 4420, 5000]);
    expect(rings.map((r) => apexWalk(r, T))).toEqual([3150, 4020, 4890, 5760, 6630, 7500]);
    expect(each.map((k) => openNests(k, T))).toEqual([3, 4, 5, 6, 6, 6]);
  });

  it("refuses a ring, Hikui, or detour wider than the play area", () => {
    for (const over of [
      { nest_ring_step: 2000 },
      { apex_ring_percent: 200 },
      { detour_ring_percent: 200 },
      { apex_min_radius: 9500 },
    ]) {
      expect(resolveTuning(over).errors.join(), JSON.stringify(over)).toMatch(/play_half_width/);
    }
  });

  it.each([
    ["with nobody fighting", LASTING, (): Command[] => []],
    ["while nests break", LASTING, raid],
  ])(
    "announces each nest and Hikui at the walk of the ring then, %s",
    (_, setup, act) => {
      for (let seed = 1; seed <= 6; seed++) {
        const s = newSim({ seed, setup });
        const seen = new Map<number, string>();
        const apexes = new Set<string>();
        let ring = 0;
        let broken = 0;
        let settled = true;
        while (s.tick() < 6000 && !s.over()) {
          const v = s.view();
          const at = `seed ${seed} tick ${v.tick}`;
          expect(v.nest_ring, at).toBe(nestRing(ringSteps(v.depth, T), T));
          expect(v.nest_ring, at).toBeGreaterThanOrEqual(ring);
          ring = v.nest_ring;
          // A nest that broke, or that a wider ring adds, is announced a tick later.
          const target = openNests(ringSteps(v.depth, T), T);
          if (settled) expect(v.nests.length, at).toBe(target);
          else expect(v.nests.length, at).toBeLessThanOrEqual(target);
          for (const n of v.nests) {
            const place = `${n.pos.x},${n.pos.y}`;
            const before = seen.get(n.id);
            if (before !== undefined) {
              // An open nest stays where it is, however wide the ring is by now.
              expect(place, at).toBe(before);
              continue;
            }
            seen.set(n.id, place);
            const walk = n.small ? T.small_nest_radius : v.nest_ring;
            expect(Math.abs(walkOf(s, n.pos) - walk), at).toBeLessThanOrEqual(OFF);
          }
          for (const a of v.apexes) {
            const place = `${a.pos.x},${a.pos.y}`;
            if (apexes.has(place) || a.present) continue;
            apexes.add(place);
            const off = Math.abs(walkOf(s, a.pos) - apexWalk(v.nest_ring, T));
            expect(off, at).toBeLessThanOrEqual(OFF);
          }
          s.step(act(v));
          // Only breaking a nest takes it away.
          const left = new Set(s.view().nests.map((n) => n.id));
          const gone = v.nests.filter((n) => !left.has(n.id)).length;
          broken += gone;
          settled = gone === 0 && s.view().depth === v.depth;
          expect(s.result().nests_destroyed, at).toBe(broken);
        }
        expect(ring).toBe(nestRing(T.nest_ring_steps, T));
        expect(broken > 0).toBe(act === raid);
        expect(apexes.size).toBeGreaterThan(0);
      }
    },
    30_000,
  );
});

describe("fast enemies (#312)", () => {
  /** Ordinary enemies that came out of nests, by how wide the ring was: [all, fast]. */
  function count(setup: Setup, seeds: number): Array<[number, number]> {
    const by = Array.from({ length: T.nest_ring_steps + 1 }, (): [number, number] => [0, 0]);
    for (let seed = 1; seed <= seeds; seed++) {
      const s = newSim({ seed, setup });
      const seen = new Set<number>();
      while (s.tick() < 6000 && !s.over()) {
        const v = s.view();
        const k = ringSteps(v.depth, T);
        for (const e of v.enemies) {
          if (seen.has(e.id)) continue;
          seen.add(e.id);
          if (e.kind !== "normal" && e.kind !== "fast") continue;
          by[k]![0]++;
          if (e.kind === "fast") by[k]![1]++;
        }
        s.step([]);
      }
    }
    return by;
  }

  it("come only once the ring widens, 8 % more of the ordinary ones each time", () => {
    const by = count(LASTING, 8);
    expect(by[0]![0]).toBeGreaterThan(100);
    expect(by[0]![1]).toBe(0);
    for (let k = 1; k <= T.nest_ring_steps; k++) {
      const [all, fast] = by[k]!;
      expect(all, `step ${k}`).toBeGreaterThan(300);
      const share = (fast * 100) / all;
      // A window is drawn when it is announced, a few seconds before it comes.
      expect(share, `step ${k}`).toBeGreaterThan(T.fast_step_percent * k - 5);
      expect(share, `step ${k}`).toBeLessThan(T.fast_step_percent * k + 4);
    }
  });

  it("stay out of a setup whose enemy_kinds leave them out", () => {
    const setup: Setup = { ...LASTING, enemy_kinds: ["normal", "strong"] };
    expect(count(setup, 2).reduce((n, [, fast]) => n + fast, 0)).toBe(0);
    const hash = (kinds: string[]): unknown =>
      newSim({ seed: 1, setup: { ...LASTING, enemy_kinds: kinds } }).result().hash;
    expect(hash(["normal", "strong"])).not.toBe(hash(["normal", "strong", "fast"]));
  });
});

describe("what does not depend on the setup (#312)", () => {
  it("uses the same rings from the first state to everything unlocked", () => {
    for (const setup of [firstStateSetup(), defaultSetup()]) {
      const v = newSim({ seed: 1, setup }).view();
      expect(v.nest_ring).toBe(2100);
      expect(v.nests.length).toBe(3);
    }
  });

  it("gives the same run for the same seed and commands through every ring", () => {
    const play = (): string => {
      const s = newSim({ seed: 9, setup: LASTING });
      while (s.tick() < 5000 && !s.over()) s.step(raid(s.view()));
      expect(ringSteps(s.view().depth, T)).toBe(T.nest_ring_steps);
      return JSON.stringify(s.result());
    };
    expect(play()).toBe(play());
  });
});
