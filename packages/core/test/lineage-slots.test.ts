import { describe, expect, it } from "vitest";
import {
  JOB_BRANCHES,
  legacyChartV5 as defaultChart,
  jobAbilitySlotCapacity as historicalSlotCapacity,
} from "../src/meta/chart.js";
import { MetaReason, openItem as historicalOpenItem, type Profile } from "../src/meta/profile.js";

import {
  checkChart as historicalCheckChart,
  planRun,
  stage5AbilitySetup,
  type Formation,
} from "../src/meta/index.js";
import { runSim, validateSetup } from "../src/index.js";

const checkChart = (chart: Parameters<typeof historicalCheckChart>[0]) =>
  historicalCheckChart(chart, true);
const openItem = (
  profile: Parameters<typeof historicalOpenItem>[0],
  id: string,
  chart = defaultChart(),
) => historicalOpenItem(profile, id, chart);

const chart = defaultChart();
const jobAbilitySlotCapacity = (job: string, opened: readonly string[]) =>
  historicalSlotCapacity(job, opened, chart);

function withRequirements(ids: readonly string[]): Profile {
  const opened = new Set<string>();
  function include(id: string): void {
    const item = chart.find((row) => row.id === id)!;
    for (const need of item.requires) include(need);
    opened.add(item.id);
  }
  for (const id of ids) include(id);
  return { stars: 100_000, opened: [...opened] };
}

describe("lineage ability slot purchases (#174)", () => {
  it.each(JOB_BRANCHES)("has independent rank-capped purchases for $job", (branch) => {
    const [silver, gold] = branch.upper;
    const second = `ability_slots_${branch.job}_2`;
    const third = `ability_slots_${branch.job}_3`;
    const base = withRequirements([`job_${gold}`]);
    expect(jobAbilitySlotCapacity(branch.job, base.opened)).toBe(1);
    expect(jobAbilitySlotCapacity(silver, base.opened)).toBe(1);
    expect(jobAbilitySlotCapacity(gold, base.opened)).toBe(1);
    expect(openItem(base, third)).toMatchObject({
      ok: false,
      errors: [{ reason: MetaReason.MissingRequirement }],
    });
    const step2 = openItem(base, second);
    expect(step2).toMatchObject({ ok: true, value: { stars: base.stars - 6000 } });
    if (!step2.ok) throw new Error("cannot open second slot");
    expect(jobAbilitySlotCapacity(branch.job, step2.value.opened)).toBe(1);
    expect(jobAbilitySlotCapacity(silver, step2.value.opened)).toBe(2);
    expect(jobAbilitySlotCapacity(gold, step2.value.opened)).toBe(2);
    const step3 = openItem(step2.value, third);
    expect(step3).toMatchObject({ ok: true, value: { stars: base.stars - 6000 - 9000 } });
    if (!step3.ok) throw new Error("cannot open third slot");
    expect(jobAbilitySlotCapacity(silver, step3.value.opened)).toBe(2);
    expect(jobAbilitySlotCapacity(gold, step3.value.opened)).toBe(3);
    expect(jobAbilitySlotCapacity(branch.job, step3.value.opened)).toBe(1);
    for (const other of JOB_BRANCHES.filter((b) => b.job !== branch.job)) {
      for (const name of [other.job, ...other.upper]) {
        expect(jobAbilitySlotCapacity(name, step3.value.opened)).toBe(1);
      }
    }
    const silverOnly = withRequirements([`job_${silver}`]);
    const silverSlots = openItem(silverOnly, second);
    if (!silverSlots.ok) throw new Error("cannot open Silver's second slot");
    expect(openItem(silverSlots.value, third)).toMatchObject({
      ok: false,
      errors: [{ reason: MetaReason.MissingRequirement }],
    });
    expect(openItem({ stars: 100_000, opened: [] }, second)).toMatchObject({
      ok: false,
      errors: [{ reason: MetaReason.MissingRequirement }],
    });
    expect(openItem({ ...silverOnly, stars: 5999 }, second)).toMatchObject({
      ok: false,
      errors: [{ reason: MetaReason.NotEnoughStars }],
    });
  });

  it("keeps the legacy global item unavailable", () => {
    const legacy = chart.find((row) => row.id === "ability_slots_2")!;
    const profile = withRequirements(legacy.requires);
    expect(openItem(profile, legacy.id)).toMatchObject({
      ok: false,
      errors: [{ reason: MetaReason.NotAvailable }],
    });
  });

  it("rejects cross-lineage and reversed rank dependencies in malformed chart rows", () => {
    const third = "ability_slots_warrior_3";
    const changed = chart.map((it) =>
      it.id === third ? { ...it, requires: ["job_paladin", "ability_slots_archer_2"] } : it,
    );
    expect(checkChart(changed).join("\n")).toMatch(/ability_slots_warrior_3.*requires only/);
  });

  it("plan accepts only purchased capacity, distinct unlocked picks and canonical order", () => {
    const profile = withRequirements([
      "job_paladin",
      "ability_slots_warrior_2",
      "ability_brace",
      "ability_charge",
      "job_archer",
      "job_ranger",
      "ability_snipe",
    ]);
    const formation: Formation = {
      squad_jobs: ["paladin", "ranger", "knight", "warrior"],
      abilities: [
        { job: "paladin", ability: "snipe" },
        { job: "paladin", ability: "brace" },
      ],
      goddess_squads: [2, 1],
    };
    const plan = planRun(profile, formation);
    if (!plan.ok) throw new Error("valid cross-job loadout rejected");
    expect(plan.value.setup.ability_slots).toEqual({ knight: 2, paladin: 2 });
    expect(plan.value.setup.abilities).toEqual([
      { job: "paladin", ability: "brace" },
      { job: "paladin", ability: "snipe" },
    ]);
    expect(
      planRun(
        { ...profile, opened: [...profile.opened].reverse() },
        { ...formation, abilities: [...formation.abilities].reverse() },
      ),
    ).toEqual(plan);
    const add = (job: string, ability: string) =>
      planRun(profile, { ...formation, abilities: [...formation.abilities, { job, ability }] });
    expect(add("paladin", "snipe")).toMatchObject({
      ok: false,
      errors: [{ reason: MetaReason.AbilitySlots }],
    });
    expect(add("paladin", "charge")).toMatchObject({
      ok: false,
      errors: [{ reason: MetaReason.AbilitySlots }],
    });
    expect(add("knight", "heal")).toMatchObject({
      ok: false,
      errors: [{ reason: MetaReason.LockedAbility }],
    });
    for (const job of ["warrior", "ranger"]) {
      expect(
        planRun(profile, {
          ...formation,
          abilities: [
            { job, ability: "snipe" },
            { job, ability: "brace" },
          ],
        }),
      ).toMatchObject({ ok: false, errors: [{ reason: MetaReason.AbilitySlots }] });
    }
    const raised = openItem(profile, "ability_slots_warrior_3");
    if (!raised.ok) throw new Error("could not open third slot");
    expect(
      planRun(raised.value, {
        ...formation,
        abilities: [...formation.abilities, { job: "paladin", ability: "charge" }],
      }),
    ).toMatchObject({ ok: true, value: { setup: { ability_slots: { knight: 2, paladin: 3 } } } });
  });

  it.each([1, 2, 3] as const)(
    "builds stage-5 slot %i comparison without changing historical rules",
    (cap) => {
      const setup = stage5AbilitySetup(cap);
      expect(validateSetup(setup)).toEqual([]);
      expect(setup.squad_jobs).toEqual(["paladin", "bowmaster", "archmage", "saint"]);
      expect(setup.ultimate_jobs).toEqual(setup.squad_jobs);
      expect(setup.tuning?.start_loot).toBe(600);
      expect(setup.tuning?.loot_per_tick).toBe(50);
      expect(setup.abilities).toHaveLength(4 * cap);
      for (const job of setup.squad_jobs) {
        expect(setup.ability_slots?.[job] ?? 1).toBe(cap);
      }
      expect(runSim({ seed: 11, setup })).toEqual(runSim({ seed: 11, setup }));
    },
  );
});
