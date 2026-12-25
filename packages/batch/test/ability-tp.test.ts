import { describe, expect, it } from "vitest";
import { defaultSetup } from "@g-iolite/core";
import { checkSetup } from "../src/batch.js";
import { conditionDiff } from "../src/search.js";

describe("TP ability trial setup boundary (#477)", () => {
  it("permits only the explicit positive MP trial and preserves omitted/false comparison", () => {
    const base = defaultSetup();
    expect(() => checkSetup({ ...base, ability_tp_trial: true }, "trial")).toThrow(
      /positive ability_levels/,
    );
    expect(() => checkSetup({ ...base, ability_tp_trial: 1 }, "trial")).toThrow(/ability_tp_trial/);
    const mp = { ...base, ability_levels: { snipe: 1 } };
    const trial = { ...mp, ability_tp_trial: true };
    expect(() => checkSetup(trial, "trial")).not.toThrow();
    expect(conditionDiff(mp, { ...mp, ability_tp_trial: false })).toEqual([]);
    expect(conditionDiff(mp, trial)).toEqual(["ability_tp_trial"]);
  });
});
