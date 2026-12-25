import { describe, expect, it } from "vitest";
import { defaultSetup } from "@g-iolite/core";
import { checkSetup } from "../src/batch.js";
import { conditionDiff } from "../src/search.js";

describe("job growth trial batch input (#175)", () => {
  it("accepts valid setup and rejects invalid levels through the core", () => {
    const base = defaultSetup();
    expect(() => checkSetup({ ...base, job_levels: { warrior: 2 } }, "trial")).not.toThrow();
    expect(() => checkSetup({ ...base, job_levels: { warrior: 4 } }, "trial")).toThrow(
      /job_levels/,
    );
    expect(() => checkSetup({ ...base, job_levels: { paladin: 1 } }, "trial")).toThrow(
      /job_levels/,
    );
  });

  it("does not distinguish zero or reordered purchases as different search conditions", () => {
    const base = defaultSetup();
    expect(conditionDiff(base, { ...base, job_levels: { warrior: 0 } })).toEqual([]);
    expect(
      conditionDiff(
        { ...base, job_levels: { warrior: 2, archer: 1 } },
        { ...base, job_levels: { archer: 1, warrior: 2 } },
      ),
    ).toEqual([]);
    expect(conditionDiff(base, { ...base, job_levels: { warrior: 2 } })).toEqual(["job_levels"]);
  });
});
