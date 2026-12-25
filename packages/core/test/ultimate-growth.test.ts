import { describe, expect, it } from "vitest";
import { ULTIMATE_CD_TICKS, ultimateForJob } from "../src/ultimate.js";
import { resolveUltimateGrowth } from "../src/ultimateGrowth.js";

const jobs = [
  "knight",
  "ranger",
  "sorcerer",
  "bishop",
  "paladin",
  "bowmaster",
  "archmage",
  "saint",
] as const;

describe("individual technique growth resolver (#466)", () => {
  it.each(jobs)("%s scales the base effect once without changing targeting", (job) => {
    const base = ultimateForJob(job)!;
    const expected = [100, 110, 120, 130];
    for (const [level, multiplier] of expected.entries()) {
      const first = resolveUltimateGrowth({ [job]: level }, jobs, jobs);
      const second = resolveUltimateGrowth({ [job]: level }, jobs, jobs);
      expect(first.errors).toEqual([]);
      expect(first).toEqual(second);
      expect(first.definitions.get(job)).toEqual({
        ...base,
        pct: Math.trunc((base.pct * multiplier) / 100),
      });
      if (level === 0) expect(first.definitions.get(job)).toBe(base);
      for (const other of jobs) {
        if (job !== other) expect(first.definitions.get(other)).toBe(ultimateForJob(other));
      }
      expect(ultimateForJob(job)).toBe(base);
      expect(ULTIMATE_CD_TICKS).toBe(600);
    }
  });

  it("shares unchanged base definitions for absent or explicit zero growth", () => {
    const omitted = resolveUltimateGrowth(undefined, jobs, jobs);
    const zero = resolveUltimateGrowth({ knight: 0, saint: 0 }, jobs, jobs);
    expect(omitted).toEqual(zero);
    for (const job of jobs) expect(zero.definitions.get(job)).toBe(ultimateForJob(job));
    expect(resolveUltimateGrowth({}, jobs, []).definitions.size).toBe(0);
  });

  it("does not cross-upgrade same-family gold or silver techniques", () => {
    const result = resolveUltimateGrowth({ ranger: 3, paladin: 2 }, jobs, jobs);
    expect(result.errors).toEqual([]);
    expect(result.definitions.get("bowmaster")).toBe(ultimateForJob("bowmaster"));
    expect(result.definitions.get("knight")).toBe(ultimateForJob("knight"));
  });

  it.each([undefined, null, NaN, Infinity, -1, 1.5, 4, Number.MAX_SAFE_INTEGER + 1, "2", true])(
    "rejects invalid level %s",
    (level) => {
      expect(resolveUltimateGrowth({ knight: level }, jobs, jobs).errors).toHaveLength(1);
    },
  );

  it.each([null, [], 1, true, "2", new Map(), new Date(0)])(
    "rejects a malformed growth payload",
    (payload) => {
      expect(resolveUltimateGrowth(payload, jobs, jobs).errors).toHaveLength(1);
    },
  );

  it("rejects bronze, unknown, locked, disabled and prototype-name keys, even at zero", () => {
    for (const job of ["warrior", "unknown", "__proto__", "constructor", "ranger", "saint"]) {
      const growth = JSON.parse(JSON.stringify({ [job]: 0 })) as unknown;
      const result = resolveUltimateGrowth(growth, ["knight", "saint", "warrior"], ["knight"]);
      expect(result.errors).toHaveLength(1);
      expect([...result.definitions.keys()]).toEqual(["knight"]);
    }
  });

  it("uses canonical ordering independent of input order and rejects bad records atomically", () => {
    const first = resolveUltimateGrowth({ knight: 2, ranger: 1 }, jobs, jobs);
    const second = resolveUltimateGrowth(
      { ranger: 1, knight: 2 },
      [...jobs].reverse(),
      [...jobs].reverse(),
    );
    expect([...first.definitions]).toEqual([...second.definitions]);
    const invalid = resolveUltimateGrowth({ knight: 3, warrior: 1 }, jobs, jobs);
    expect(invalid.errors).toHaveLength(1);
    expect(invalid.definitions.get("knight")).toBe(ultimateForJob("knight"));
  });
});
