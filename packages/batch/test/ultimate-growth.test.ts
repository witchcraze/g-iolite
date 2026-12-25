import { describe, expect, it } from "vitest";
import { defaultSetup, type Setup } from "@g-iolite/core";
import { checkSetup } from "../src/batch.js";
import { conditionDiff } from "../src/search.js";

const base: Setup = {
  ...defaultSetup(),
  unlocked: { jobs: ["knight", "paladin"], abilities: [] },
  squad_jobs: ["knight", "paladin"],
  start: [{ squad: 1, job: "knight" }],
  abilities: [],
  ultimate_jobs: ["knight", "paladin"],
};
describe("technique growth batch input (#466)", () => {
  it("validates raw technique levels and keeps the zero identity", () => {
    expect(() => checkSetup({ ...base, ultimate_levels: { knight: 2 } }, "trial")).not.toThrow();
    expect(() => checkSetup({ ...base, ultimate_levels: { knight: 4 } }, "trial")).toThrow(
      /ultimate_levels/,
    );
    expect(() =>
      checkSetup({ ...base, ultimate_jobs: ["knight"], ultimate_levels: { paladin: 1 } }, "trial"),
    ).toThrow(/ultimate_levels/);
    expect(conditionDiff(base, { ...base, ultimate_levels: { knight: 0 } })).toEqual([]);
    expect(
      conditionDiff(
        { ...base, ultimate_levels: { knight: 2, paladin: 1 } },
        { ...base, ultimate_levels: { paladin: 1, knight: 2 } },
      ),
    ).toEqual([]);
    expect(conditionDiff(base, { ...base, ultimate_levels: { knight: 2 } })).toEqual([
      "ultimate_levels",
    ]);
  });
});
