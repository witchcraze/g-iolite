import { describe, expect, it } from "vitest";
import { defaultSetup, newSim, type Setup } from "@g-iolite/core";
import { checkSetup } from "../src/batch.js";
import { verifyReplay } from "../src/replay.js";

describe("front renewal trial Batch (#500)", () => {
  it("accepts the explicit setup, rejects malformed flag, and replays separate natural endings", () => {
    const setup: Setup = {
      ...defaultSetup(),
      nest_composition: true,
      guild_attack_trial: true,
      front_renewal_trial: true,
      no_boss: true,
      tuning: { terrain_land_count: 0, spawn_per_window: 0, depth_per_second: 1000 },
    };
    expect(() => checkSetup(setup, "trial")).not.toThrow();
    expect(() => checkSetup({ ...setup, front_renewal_trial: "true" }, "trial")).toThrow(
      /front_renewal_trial/,
    );
    const sim = newSim({ seed: 1, setup });
    while (!sim.over()) sim.step();
    const result = sim.result();
    expect(result.record.nest_renewals?.some((r) => r.end_kind === "natural")).toBe(true);
    expect(result.nests_destroyed).toBe(0);
    expect(result.score_nests).toBe(0);
    expect(verifyReplay(sim.replay()).report).toMatchObject({ status: "match", result });
  });
});
