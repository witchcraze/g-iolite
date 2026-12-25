import { describe, expect, it } from "vitest";
import { defaultSetup, newSim, type Setup } from "@g-iolite/core";
import { checkSetup } from "../src/batch.js";
import { breakdownFromResult, formatBreakdown } from "../src/breakdown.js";
import { verifyReplay } from "../src/replay.js";

describe("nest reward trial batch accounting (#495)", () => {
  it("validates the explicit trial, replays it and keeps direct receipts separate from kills", () => {
    const setup: Setup = {
      ...defaultSetup(),
      nest_reward_trial: true,
      tuning: { terrain_land_count: 0, small_nest_hp: 1, spawn_per_window: 0 },
    };
    expect(() => checkSetup(setup, "trial")).not.toThrow();
    expect(() => checkSetup({ ...setup, nest_reward_trial: "true" }, "trial")).toThrow(
      /nest_reward_trial/,
    );
    const sim = newSim({ seed: 1, setup });
    sim.step([{ tick: 0, type: "run", squad: 1, point: sim.view().nests[0]!.pos }]);
    while (!sim.over()) sim.step();
    const result = sim.result(),
      receipt = result.record.loot_nests_centi!;
    expect(receipt).toBeGreaterThan(0);
    expect(receipt).toBe(result.nests_destroyed * 8000);
    expect(verifyReplay(sim.replay()).report).toMatchObject({ status: "match", result });
    const b = breakdownFromResult(result, sim.inputs()),
      r = result.record;
    expect(b.loot.earned_nests_centi).toBe(receipt);
    expect(b.loot.earned_total_centi).toBe(r.loot_time_centi + r.loot_kills_centi + receipt);
    expect(b.loot.remaining_whole).toBe(result.loot);
    expect(formatBreakdown(b)).toContain("earned (nest destruction)");
  });
});
