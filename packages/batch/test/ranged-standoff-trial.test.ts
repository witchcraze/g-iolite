import { describe, expect, it } from "vitest";
import { defaultSetup, newSim, type Setup } from "@g-iolite/core";
import { checkSetup } from "../src/batch.js";
import { verifyReplay } from "../src/replay.js";
import { conditionDiff } from "../src/search.js";

describe("#547 closed comparison setup through Batch/Search", () => {
  it("validates the enum and replay, compares both arms", () => {
    const setup: Setup = {
      ...defaultSetup(),
      nest_composition: true,
      enemy_kinds: ["normal", "strong", "fast", "ranged"],
      ranged_standoff_trial: "early",
    };
    const trial: Setup = { ...setup, ranged_standoff_trial: "standoff" };
    expect(() => checkSetup(setup, "early")).not.toThrow();
    expect(() => checkSetup(trial, "standoff")).not.toThrow();
    expect(() => checkSetup({ ...setup, ranged_standoff_trial: "invalid" }, "trial")).toThrow(
      /ranged_standoff_trial/,
    );
    expect(conditionDiff(setup, trial)).toEqual(["ranged_standoff_trial"]);
    const sim = newSim({ seed: 1, setup: trial });
    while (!sim.over()) sim.step();
    expect(verifyReplay(sim.replay()).report).toMatchObject({
      status: "match",
      result: sim.result(),
    });
  });
});
