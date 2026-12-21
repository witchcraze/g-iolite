import { describe, expect, it } from "vitest";
import {
  DEFAULT_TUNING,
  MAX_DEPTH,
  RUN_TICKS,
  apexDrain,
  apexOverflowing,
  atTier,
  defaultContent,
  defaultSetup,
  depthTables,
  newSim,
  runSim,
  shareOfNeed,
  type Setup,
  type TuningOverrides,
} from "../src/index.js";

function setupWith(tuning: TuningOverrides, extra: Partial<Setup> = {}): Setup {
  return { ...defaultSetup(), ...extra, tuning };
}

describe("depth gauge and Hikui rules (#99)", () => {
  it("grows the need per depth and the Hikui multiplier per tier, then eases after the soft tier", () => {
    const t = DEFAULT_TUNING;
    const tab = depthTables(t);
    expect(tab.need[1]).toBe(t.depth_need);
    expect(tab.need[2]).toBe(Math.trunc((t.depth_need * (100 + t.depth_need_step_percent)) / 100));
    expect(tab.apexMult[1]).toBe(1000);
    expect(tab.apexMult[2]).toBe(Math.trunc((1000 * (100 + t.apex_hp_step_percent)) / 100));
    const soft = t.apex_hp_soft_tier;
    expect(tab.apexMult[soft + 1]).toBe(
      Math.min(
        Math.trunc((tab.apexMult[soft]! * (100 + t.apex_hp_late_step_percent)) / 100),
        1_000_000_000_000,
      ),
    );
    for (let d = 2; d <= MAX_DEPTH; d++) {
      expect(tab.need[d]!).toBeGreaterThanOrEqual(tab.need[d - 1]!);
      expect(tab.apexMult[d]!).toBeGreaterThanOrEqual(tab.apexMult[d - 1]!);
    }
  });

  it("keeps every Hikui HP, loot, and score a safe integer up to the deepest tier", () => {
    const tab = depthTables(DEFAULT_TUNING);
    const rows = defaultContent().enemies;
    for (const tier of [1, 20, 100, MAX_DEPTH, MAX_DEPTH + 50]) {
      for (const row of rows) {
        expect(Number.isSafeInteger(atTier(tab, tier, row.hp))).toBe(true);
      }
      expect(Number.isSafeInteger(atTier(tab, tier, DEFAULT_TUNING.apex_loot * 100))).toBe(true);
      expect(Number.isSafeInteger(atTier(tab, tier, DEFAULT_TUNING.apex_score) * 1000)).toBe(true);
    }
  });

  it("stops the gauge while the map holds apex_overflow Hikui and drains harder then", () => {
    const t = DEFAULT_TUNING;
    expect(apexOverflowing(t.apex_overflow - 1, 0, t)).toBe(false);
    expect(apexOverflowing(t.apex_overflow - 1, 1, t)).toBe(true);
    expect(apexDrain(2, false, t)).toBe(2 * t.apex_drain_per_second);
    expect(apexDrain(3, true, t)).toBe(3 * t.apex_drain_per_second * t.apex_overflow_drain_mult);
    const tab = depthTables(t);
    expect(shareOfNeed(tab, 1, 1000)).toBe(tab.need[1]);
    expect(shareOfNeed(tab, 1, 500)).toBe(Math.trunc(tab.need[1]! / 2));
  });

  it("raises the depth, announces one Hikui per rise, and stops rising at the overflow", () => {
    // Fill a depth every second so the rise and the overflow show in a few seconds.
    const sim = newSim({
      seed: 7,
      setup: setupWith({ depth_per_second: DEFAULT_TUNING.depth_need * 100, apex_overflow: 2 }),
    });
    for (let i = 0; i < 100; i++) sim.step();
    const v = sim.view();
    expect(v.depth).toBe(3);
    expect(v.apexes.length).toBe(2);
    expect(v.apexes.map((a) => a.tier)).toEqual([2, 3]);
    expect(v.depth_stopped).toBe(true);
    expect(v.stage).toBe(v.depth - 1);
    expect(v.boss?.max_hp).toBe(v.apexes[1]!.max_hp);
  });

  it("announces no Hikui with no_boss but still raises the depth", () => {
    const sim = newSim({
      seed: 7,
      setup: setupWith({ depth_per_second: DEFAULT_TUNING.depth_need * 100 }, { no_boss: true }),
    });
    for (let i = 0; i < 60; i++) sim.step();
    const v = sim.view();
    expect(v.depth).toBeGreaterThan(3);
    expect(v.apexes.length).toBe(0);
    expect(v.depth_stopped).toBe(false);
  });

  it("keeps the run going to 15:00 and counts standing guild as the win", () => {
    const res = runSim({ seed: 3, setup: setupWith({ guild_durability: 100_000_000 }) });
    expect(res.won).toBe(true);
    expect(res.fell_tick).toBe(-1);
    expect(res.end_tick).toBe(RUN_TICKS);
    expect(res.depth).toBe(res.record.depth_ticks.length + 1);
    expect(res.score).toBe(res.score_kills + res.score_nests + res.score_apex);
  });

  it("is deterministic for the same seed and setup", () => {
    const setup = setupWith({ apex_start_count: 2 });
    expect(runSim({ seed: 11, setup })).toEqual(runSim({ seed: 11, setup }));
  });
});
