import { describe, expect, it } from "vitest";
import { defaultContent, validateSetup } from "../src/index.js";
import { resolveJobGrowth } from "../src/job-growth.js";
import { resolveAbilityGrowth } from "../src/ability-growth.js";
import { resolveUltimateGrowth } from "../src/ultimateGrowth.js";
import {
  defaultChart,
  GROWTH_GATE_REQUIRES,
  growthChartItems,
  MetaReason,
  openItem,
  openRange,
  planNormalRun,
  legacyChartV5,
  readProfile,
  writeProfile,
  PROFILE_SCHEMA_VERSION,
  type MetaResult,
  type Profile,
  type Formation,
} from "../src/meta/index.js";

function value<T>(result: MetaResult<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.value;
}

function acquired(...ids: string[]): Profile {
  return acquiredFrom(defaultChart(), ids);
}
function acquiredFrom(chart: ReturnType<typeof defaultChart>, ids: string[]): Profile {
  const required = new Set(ids);
  for (const id of required) {
    chart.find((it) => it.id === id)!.requires.forEach((req) => required.add(req));
  }
  return { stars: 100_000, opened: chart.filter((it) => required.has(it.id)).map((it) => it.id) };
}

function buy(profile: Profile, id: string): Profile {
  return value(openItem(profile, id));
}

function refusal(profile: Profile, id: string): string | undefined {
  const r = openItem(profile, id);
  return r.ok ? undefined : r.errors[0]?.reason;
}

const gate = acquired(...GROWTH_GATE_REQUIRES);
const formation: Formation = {
  squad_jobs: ["warrior"],
  abilities: [],
  goddess_squads: [],
  goddess_ids: ["iolite"],
};

describe("normal stage-6 MP growth (#486)", () => {
  it("keeps the common gate separate from acquired content and other optional branches", () => {
    const beforeGate = acquired("job_knight", "ability_brace");
    for (const id of ["job_level_knight_1", "ultimate_level_knight_1"]) {
      expect(refusal(beforeGate, id)).toBe(MetaReason.MissingRequirement);
    }
    expect(openItem(beforeGate, "job_level_warrior_1").ok).toBe(true);
    expect(openItem(beforeGate, "ability_level_brace_1").ok).toBe(true);
    expect(refusal(gate, "job_level_knight_1")).toBe(MetaReason.MissingRequirement);
    expect(refusal(gate, "ability_level_brace_1")).toBe(MetaReason.MissingRequirement);
    expect(refusal(gate, "ultimate_level_knight_1")).toBe(MetaReason.MissingRequirement);
    expect(refusal(gate, "ultimate_level_warrior_1")).toBe(MetaReason.UnknownItem);
    expect(value(openRange(buy(gate, "job_level_warrior_1"))).jobLevels).toEqual({ warrior: 1 });
    const ready = acquired(...GROWTH_GATE_REQUIRES, "job_knight", "ability_brace");
    for (const id of ["job_level_knight_1", "ability_level_brace_1", "ultimate_level_knight_1"]) {
      expect(openItem(ready, id).ok, id).toBe(true);
    }
    expect(ready.opened).not.toContain("job_archer");
    expect(ready.opened).not.toContain("ability_taunt");
    expect(ready.opened).not.toContain("ability_slots_warrior_2");
  });

  it("charges one line at a time and prevents skipped, repeated, unaffordable or beyond-cap purchases", () => {
    expect(growthChartItems()).toHaveLength(96);
    const ready = acquired(...GROWTH_GATE_REQUIRES, "job_knight", "ability_brace");
    for (const prefix of ["job_level_knight", "ability_level_brace", "ultimate_level_knight"]) {
      expect(refusal(ready, prefix + "_2")).toBe(MetaReason.MissingRequirement);
      expect(refusal({ ...ready, stars: 0 }, prefix + "_1")).toBe(MetaReason.NotEnoughStars);
      let p = ready;
      for (const level of [1, 2, 3]) {
        const id = prefix + "_" + level;
        const price = defaultChart().find((r) => r.id === id)!.price;
        const next = buy(p, id);
        expect(next.stars).toBe(p.stars - price);
        expect(p.opened).not.toContain(id);
        expect(refusal(next, id)).toBe(MetaReason.AlreadyOpen);
        p = next;
      }
      expect(refusal(p, prefix + "_4")).toBe(MetaReason.UnknownItem);
    }
  });

  it("derives canonical setup from purchases, shares job lineage growth, and retains unselected technique ownership", () => {
    const p = acquired(
      "job_level_warrior_2",
      "job_level_knight_1",
      "ability_level_brace_2",
      "ultimate_level_knight_2",
    );
    const r = value(openRange(p));
    expect(r.jobLevels).toEqual({ warrior: 2, knight: 1 });
    expect(r.abilityLevels).toEqual({ brace: 2 });
    expect(r.ultimateLevels).toEqual({ knight: 2 });
    const s = value(planNormalRun(p, formation)).setup;
    expect(s.job_levels).toEqual(r.jobLevels);
    expect(s.ability_levels).toEqual(r.abilityLevels);
    expect(s.ability_tp_trial).toBeUndefined();
    expect(s.ultimate_levels).toBeUndefined();
    expect(validateSetup(s)).toEqual([]);
    const selected = value(
      planNormalRun(p, {
        ...formation,
        squad_jobs: ["knight"],
        abilities: [],
      }),
    ).setup;
    expect(selected.ultimate_levels).toEqual({ knight: 2 });
    expect(validateSetup(selected)).toEqual([]);
    const reversed = value(
      planNormalRun({ ...p, opened: [...p.opened].reverse() }, formation),
    ).setup;
    expect(reversed).toEqual(s);

    const { jobs, abilities } = defaultContent();
    const jobGrowth = resolveJobGrowth(jobs, selected.unlocked.jobs, selected.job_levels);
    if (!jobGrowth.ok) throw new Error(JSON.stringify(jobGrowth.errors));
    for (const name of ["warrior", "knight", "paladin"]) {
      expect(jobGrowth.lineageLevels[jobs.findIndex((j) => j.name === name)]).toBe(3);
    }
    expect(jobGrowth.lineageLevels[jobs.findIndex((j) => j.name === "archer")]).toBe(0);
    const abilityGrowth = resolveAbilityGrowth(
      abilities,
      selected.unlocked.abilities,
      selected.ability_levels,
    );
    if (!abilityGrowth.ok) throw new Error(JSON.stringify(abilityGrowth.errors));
    expect(abilityGrowth.abilities[abilities.findIndex((a) => a.name === "brace")]!.tpCap).toBe(3);
    const technique = resolveUltimateGrowth(
      selected.ultimate_levels,
      selected.unlocked.jobs,
      selected.ultimate_jobs ?? [],
    );
    expect(technique.errors).toEqual([]);
    expect(technique.definitions.get("knight")).toBeDefined();
  });

  it("does not attach growth or TP entitlement to old profiles or MP-zero abilities", () => {
    const s = value(planNormalRun(acquired("ability_brace"), formation)).setup;
    for (const key of ["job_levels", "ability_levels", "ability_tp_trial", "ultimate_levels"]) {
      expect(s).not.toHaveProperty(key);
    }
    const p = acquired("job_level_warrior_1", "ultimate_level_knight_1", "ability_brace");
    expect(value(planNormalRun(p, formation)).setup.ability_tp_trial).toBeUndefined();
  });

  it("migrates legal V4 and rejects every unavailable stage-6 row even with legitimate prerequisites", () => {
    const old = {
      schema_version: 4,
      ...acquiredFrom(legacyChartV5(), ["ability_brace", "goddess_rank_2"]),
      formation,
    };
    const current = value(readProfile(JSON.stringify(old)));
    expect(current).toEqual({
      ...old,
      schema_version: PROFILE_SCHEMA_VERSION,
      opened: old.opened.filter((id) => id !== "income_up_1"),
      stars: old.stars + 800,
    });
    expect(current.schema_version).toBe(6);
    for (const row of growthChartItems()) {
      const p = acquiredFrom(legacyChartV5(), [row.id]);
      expect(
        readProfile(JSON.stringify({ schema_version: 4, ...p, formation: null })).ok,
        row.id,
      ).toBe(false);
      const result = value(
        readProfile(JSON.stringify({ schema_version: 5, ...p, formation: null })),
      );
      expect(result.opened).toEqual(p.opened.filter((id) => id !== "income_up_1"));
    }
    const p = acquired("ability_level_brace_1");
    const edited = { schema_version: 6, ...p, formation: null, ability_levels: { brace: 3 } };
    const result = value(readProfile(JSON.stringify(edited)));
    expect(result).not.toHaveProperty("ability_levels");
    expect(value(openRange(result)).abilityLevels).toEqual({ brace: 1 });
    expect(value(readProfile(writeProfile(result)))).toEqual(result);
  });
});
