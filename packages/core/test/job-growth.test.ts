import { describe, expect, it } from "vitest";
import { defaultContent, type Job } from "../src/content/index.js";
import { resolveJobGrowth } from "../src/job-growth.js";
import { JOB_BRANCHES } from "../src/meta/chart.js";

const jobs = defaultContent().jobs;
const all = jobs.map((job) => job.name);

function resolved(raw: unknown, unlocked: readonly string[] = all) {
  const r = resolveJobGrowth(jobs, unlocked, raw);
  if (!r.ok) throw new Error(r.errors.join(", "));
  return r;
}

function indexOf(name: string): number {
  return all.indexOf(name);
}

describe("trial job growth (#175)", () => {
  it("normalizes omitted and zero levels to identical unmodified bases", () => {
    const omitted = resolved(undefined);
    expect(resolved({})).toEqual(omitted);
    expect(resolved(Object.fromEntries(all.map((name) => [name, 0])))).toEqual(omitted);
    expect(omitted.levels).toEqual(all.map(() => 0));
    expect(omitted.lineageLevels).toEqual(all.map(() => 0));
    expect(omitted.baseStats).toEqual(jobs.map(({ hp, attack }) => ({ hp, attack })));
  });

  it.each(JOB_BRANCHES)("shares individual rank purchases in the $job lineage only", (branch) => {
    const family = [branch.job, ...branch.upper];
    const tags = family.map((name) => jobs[indexOf(name)]!.tag);
    expect(new Set(tags).size).toBe(1);
    for (const name of family) {
      const r = resolved({ [name]: 2 });
      expect(r.levels[indexOf(name)]).toBe(2);
      for (const [i, job] of jobs.entries()) {
        const levels = family.includes(job.name) ? 2 : 0;
        expect(r.lineageLevels[i]).toBe(levels);
        expect(r.baseStats[i]).toEqual({
          hp: Math.trunc((job.hp * (100 + levels * 5)) / 100),
          attack: Math.trunc((job.attack * (100 + levels * 5)) / 100),
        });
      }
    }
  });

  it("sums absolute purchases once and resolves in stable content order", () => {
    const expected = resolved({ warrior: 3, knight: 2, paladin: 1 });
    expect(resolved({ paladin: 1, warrior: 3, knight: 2 })).toEqual(expected);
    expect(expected.baseStats[indexOf("warrior")]).toEqual({ hp: 1170, attack: 117 });
    expect(expected.baseStats[indexOf("knight")]).toEqual({ hp: 1560, attack: 143 });
    expect(expected.baseStats[indexOf("paladin")]).toEqual({ hp: 2015, attack: 175 });
    expect(resolved({ warrior: 3, knight: 3, paladin: 3 }).lineageLevels[indexOf("warrior")]).toBe(
      9,
    );
    // Repeated resolution uses pristine content, never the previous result.
    expect(resolved({ warrior: 3, knight: 2, paladin: 1 })).toEqual(expected);
    expect(resolved(undefined).baseStats[indexOf("warrior")]).toEqual({ hp: 900, attack: 90 });
  });

  it("does not require an unpurchased rank to share a lower rank's improvement", () => {
    const r = resolved({ warrior: 1 }, ["warrior"]);
    expect(r.lineageLevels[indexOf("paladin")]).toBe(1);
    expect(resolved({ warrior: 1 }).baseStats).toEqual(r.baseStats);
    expect(resolveJobGrowth(jobs, ["warrior"], { paladin: 1 })).toEqual({
      ok: false,
      errors: ['job_levels: job "paladin" is not unlocked'],
    });
  });

  it("rejects non-record input", () => {
    for (const raw of [null, [], 1, "warrior", Object.create({ warrior: 1 })]) {
      expect(resolveJobGrowth(jobs, all, raw)).toEqual({
        ok: false,
        errors: ["job_levels must be an object"],
      });
    }
  });

  it.each([-1, 4, 1.5, "2", true, NaN, Infinity, null])("rejects invalid level %s", (level) => {
    expect(resolveJobGrowth(jobs, all, { warrior: level })).toMatchObject({ ok: false });
  });

  it("rejects unknown IDs and reports errors in deterministic order", () => {
    expect(resolveJobGrowth(jobs, all, { z: 2, a: 1 })).toEqual(
      resolveJobGrowth(jobs, all, { a: 1, z: 2 }),
    );
    expect(resolveJobGrowth(jobs, all, JSON.parse('{"__proto__":1}'))).toMatchObject({
      ok: false,
    });
  });

  it("does not silently assign multiple or unsupported lineage tags", () => {
    const job: Job = { ...jobs[0]!, tag: jobs[0]!.tag | jobs[1]!.tag };
    expect(resolveJobGrowth([job], [job.name], { [job.name]: 1 })).toMatchObject({ ok: false });
    expect(resolveJobGrowth([job], [job.name], undefined)).toMatchObject({
      ok: true,
      baseStats: [{ hp: job.hp, attack: job.attack }],
    });
  });
});
