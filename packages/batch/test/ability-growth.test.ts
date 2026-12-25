import { describe, expect, it } from "vitest";
import { defaultSetup } from "@g-iolite/core";
import { checkSetup } from "../src/batch.js";
import { conditionDiff } from "../src/search.js";

describe("ability growth trial batch input (#467)", () => {
  it("accepts valid setup and rejects invalid levels through the core", () => {
    const base = defaultSetup();
    expect(() => checkSetup({ ...base, ability_levels: { snipe: 2 } }, "trial")).not.toThrow();
    expect(() => checkSetup({ ...base, ability_levels: { snipe: 4 } }, "trial")).toThrow(
      /ability_levels/,
    );
    expect(() => checkSetup({ ...base, ability_levels: { unknown: 1 } }, "trial")).toThrow(
      /ability_levels/,
    );
  });

  it("does not distinguish zero or reordered purchases as different search conditions", () => {
    const base = defaultSetup();
    expect(conditionDiff(base, { ...base, ability_levels: { snipe: 0 } })).toEqual([]);
    expect(
      conditionDiff(
        { ...base, ability_levels: { snipe: 2, fireball: 1 } },
        { ...base, ability_levels: { fireball: 1, snipe: 2 } },
      ),
    ).toEqual([]);
    expect(conditionDiff(base, { ...base, ability_levels: { snipe: 2 } })).toEqual([
      "ability_levels",
    ]);
  });
});
