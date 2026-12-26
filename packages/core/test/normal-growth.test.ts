import { describe, expect, it } from "vitest";
import { defaultContent, newSim, validateSetup } from "../src/index.js";
import { resolveJobGrowth } from "../src/job-growth.js";
import { resolveAbilityGrowth } from "../src/ability-growth.js";
import { resolveUltimateGrowth } from "../src/ultimateGrowth.js";
import {
  defaultChart,
  growthPreview,
  growthChoices,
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
    expect(growthChartItems()).toHaveLength(180);
    expect(growthChartItems(true)).toHaveLength(96);
    const ready = acquired(...GROWTH_GATE_REQUIRES, "job_knight", "ability_brace");
    for (const [prefix, cap] of [
      ["job_level_knight", 8],
      ["ability_level_brace", 3],
      ["ultimate_level_knight", 6],
    ] as const) {
      expect(refusal(ready, prefix + "_2")).toBe(MetaReason.MissingRequirement);
      expect(refusal({ ...ready, stars: 0 }, prefix + "_1")).toBe(MetaReason.NotEnoughStars);
      let p = ready;
      for (let level = 1; level <= cap; level++) {
        const id = prefix + "_" + level;
        const price = defaultChart().find((r) => r.id === id)!.price;
        const next = buy(p, id);
        expect(next.stars).toBe(p.stars - price);
        expect(p.opened).not.toContain(id);
        expect(refusal(next, id)).toBe(MetaReason.AlreadyOpen);
        p = next;
      }
      expect(refusal(p, prefix + "_" + (cap + 1))).toBe(MetaReason.UnknownItem);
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
    const jobGrowth = resolveJobGrowth(jobs, selected.unlocked.jobs, selected.job_levels, "normal");
    if (!jobGrowth.ok) throw new Error(JSON.stringify(jobGrowth.errors));
    for (const name of ["warrior", "knight", "paladin"]) {
      expect(jobGrowth.lineageLevels[jobs.findIndex((j) => j.name === name)]).toBe(3);
    }
    expect(jobGrowth.lineageLevels[jobs.findIndex((j) => j.name === "archer")]).toBe(0);
    const abilityGrowth = resolveAbilityGrowth(
      abilities,
      selected.unlocked.abilities,
      selected.ability_levels,
      "normal",
    );
    if (!abilityGrowth.ok) throw new Error(JSON.stringify(abilityGrowth.errors));
    expect(abilityGrowth.abilities[abilities.findIndex((a) => a.name === "brace")]!.tpCap).toBe(0);
    const technique = resolveUltimateGrowth(
      selected.ultimate_levels,
      selected.unlocked.jobs,
      selected.ultimate_jobs ?? [],
      "normal",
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
    for (const row of growthChartItems(true)) {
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
    for (const id of ["job_level_warrior_4", "ultimate_level_knight_4"]) {
      const grown = acquired(id);
      for (const schema_version of [4, 5]) {
        expect(readProfile(JSON.stringify({ schema_version, ...grown, formation: null })).ok).toBe(
          false,
        );
      }
      expect(readProfile(JSON.stringify({ schema_version: 6, ...grown, formation: null })).ok).toBe(
        true,
      );
    }
    const p = acquired("ability_level_brace_1");
    const edited = { schema_version: 6, ...p, formation: null, ability_levels: { brace: 3 } };
    const result = value(readProfile(JSON.stringify(edited)));
    expect(result).not.toHaveProperty("ability_levels");
    expect(value(openRange(result)).abilityLevels).toEqual({ brace: 1 });
    expect(value(readProfile(writeProfile(result)))).toEqual(result);
  });
});

describe("normal-only longer permanent growth (#604)", () => {
  it("maintains every old row's price and unlocks 84 longer live growth steps", () => {
    const normal = defaultChart();
    expect(normal).toHaveLength(274);
    const legacy = legacyChartV5();
    expect(growthChartItems(true)).toHaveLength(96);
    expect(legacy.some((row) => row.id === "job_level_warrior_4")).toBe(false);
    expect(legacy.some((row) => row.id === "ultimate_level_knight_4")).toBe(false);
    for (const row of normal) {
      expect(Number.isSafeInteger(row.price), row.id).toBe(true);
      for (const need of row.requires) {
        expect(row.price, row.id).toBeGreaterThan(normal.find((it) => it.id === need)!.price);
      }
    }
    expect(
      normal.filter((row) => row.id.startsWith("job_level_warrior_")).map((row) => row.price),
    ).toEqual([1, 4, 12, 24, 48, 96, 180, 360]);
    expect(
      normal.filter((row) => row.id.startsWith("job_level_archer_")).map((row) => row.price),
    ).toEqual([9, 18, 36, 72, 144, 288, 576, 1152]);
    expect(
      normal.filter((row) => row.id.startsWith("ultimate_level_knight_")).map((row) => row.price),
    ).toEqual([5500, 7500, 9500, 11500, 13500, 15500]);
  });

  it("every ordinary job level changes both real initial stats, up to the shared lineage maximum", () => {
    const content = defaultContent();
    const allJobs = content.jobs.map((j) => j.name);
    for (const job of content.jobs) {
      const owned = job.name === "warrior" ? acquired() : acquired(`job_${job.name}`);
      const selected = { ...formation, squad_jobs: [job.name] };
      let prev = newSim({ seed: 1, setup: value(planNormalRun(owned, selected)).setup }).view()
        .adventurers[0]!;
      for (let level = 1; level <= 8; level++) {
        const p = acquired(`job_level_${job.name}_${level}`);
        const setup = value(planNormalRun(p, selected)).setup;
        const current = newSim({ seed: 1, setup }).view().adventurers[0]!;
        expect(current.max_hp, `${job.name} ${level}`).toBeGreaterThan(prev.max_hp);
        expect(current.attack, `${job.name} ${level}`).toBeGreaterThan(prev.attack);
        prev = current;
      }
    }
    const levels = { warrior: 8, knight: 8, paladin: 8 };
    const result = resolveJobGrowth(content.jobs, allJobs, levels, "normal");
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    for (const name of Object.keys(levels)) {
      const i = content.jobs.findIndex((j) => j.name === name);
      expect(result.lineageLevels[i]).toBe(24);
      expect(result.baseStats[i]).toEqual({
        hp: Math.trunc((content.jobs[i]!.hp * 220) / 100),
        attack: Math.trunc((content.jobs[i]!.attack * 220) / 100),
      });
    }
    expect(resolveJobGrowth(content.jobs, allJobs, { warrior: 9 }, "normal").ok).toBe(false);
    expect(resolveJobGrowth(content.jobs, allJobs, { warrior: 4 }).ok).toBe(false);
  });

  it("normal preview matches all 12 ability effects and all eight technique series, legacy unchanged", () => {
    const content = defaultContent();
    for (const ability of content.abilities) {
      const p = acquired(`ability_${ability.name}`);
      for (let level = 0; level <= 2; level++) {
        const at = level === 0 ? p : acquired(`ability_level_${ability.name}_${level}`);
        const preview = growthPreview(at, "ability_level", ability.name);
        expect(preview?.kind).toBe("ability_level");
        if (preview?.kind !== "ability_level") throw new Error("ability preview");
        expect(preview.before).not.toEqual(preview.after);
        expect(preview.tpCapAfter).toBe(0);
        const next = resolveAbilityGrowth(
          content.abilities,
          content.abilities.map((a) => a.name),
          { [ability.name]: level + 1 },
          "normal",
        );
        if (!next.ok) throw new Error(JSON.stringify(next.errors));
        const index = content.abilities.findIndex((a) => a.name === ability.name);
        expect(preview.after).toEqual(
          next.abilities[index]!.effectsByTpLevel[0]!.map(({ kind, amount, radius }) => ({
            kind,
            amount,
            radius,
          })),
        );
      }
    }
    for (const job of content.jobs.filter((j) => j.tier > 1)) {
      for (let level = 3; level < 6; level++) {
        const p = acquired(`ultimate_level_${job.name}_${level}`);
        const preview = growthPreview(p, "ultimate_level", job.name);
        expect(preview?.kind).toBe("ultimate_level");
        if (preview?.kind !== "ultimate_level") throw new Error("technique preview");
        expect(preview.after).toBeGreaterThan(preview.before);
      }
      expect(
        resolveUltimateGrowth({ [job.name]: 7 }, [job.name], [job.name], "normal").errors,
      ).toHaveLength(1);
      expect(resolveUltimateGrowth({ [job.name]: 4 }, [job.name], [job.name]).errors).toHaveLength(
        1,
      );
      const finished = acquired(`ultimate_level_${job.name}_6`);
      expect(
        growthChoices(finished).find((c) => c.kind === "ultimate_level" && c.id === job.name)?.cap,
      ).toBe(6);
      expect(growthPreview(finished, "ultimate_level", job.name)).toBeUndefined();
    }
    const all = content.abilities.map((a) => a.name);
    const old = resolveAbilityGrowth(content.abilities, all, { quick_cast: 3, pin: 3, retreat: 3 });
    if (!old.ok) throw new Error(JSON.stringify(old.errors));
    for (const [name, amount] of [
      ["quick_cast", 3],
      ["pin", 53],
      ["retreat", 57],
    ] as const) {
      const i = content.abilities.findIndex((a) => a.name === name);
      expect(old.abilities[i]!.effectsByTpLevel[0]![0]!.amount).toBe(amount);
      expect(old.abilities[i]!.tpCap).toBe(4);
    }
  });
});
