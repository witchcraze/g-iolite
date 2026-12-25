import { describe, expect, it } from "vitest";
import { defaultChart, isAvailable } from "../src/meta/chart.js";
import { checkChart } from "../src/meta/check.js";
import { openRange, planRun, type Formation } from "../src/meta/plan.js";
import { openItem, type Profile, type MetaResult } from "../src/meta/profile.js";
import { readProfile, writeProfile } from "../src/meta/save.js";
import {
  GODDESS_GROWTH_AXES,
  INITIAL_GODDESS_ID,
  MAX_GODDESS_GROWTH_LEVEL,
  goddessIdentities,
} from "../src/content/goddessCatalog.js";
import { goddessChartItems } from "../src/meta/goddessChart.js";

describe("goddess identity and acquisition candidate (#319)", () => {
  it("keeps the three tiers extensible and the initial identity free", () => {
    const catalog = goddessIdentities();
    expect(new Set(catalog.map((g) => g.id)).size).toBe(catalog.length);
    expect(catalog.filter((g) => g.id === INITIAL_GODDESS_ID)).toEqual([
      { id: "iolite", tier: "apprentice" },
    ]);
    expect(catalog.filter((g) => g.tier === "apprentice")).toHaveLength(3);
    expect(catalog.filter((g) => g.tier === "upper")).toHaveLength(3);
    expect(catalog.filter((g) => g.tier === "supreme")).toHaveLength(3);
    const candidates = goddessChartItems();
    expect(candidates.filter((row) => row.effect.kind === "goddess")).toHaveLength(8);
    expect(candidates.some((row) => row.id === `goddess_${INITIAL_GODDESS_ID}`)).toBe(false);
  });

  it("uses a common trunk and tier gates, never all goddesses or job branches", () => {
    const candidates = goddessChartItems();
    const combined = defaultChart();
    expect(checkChart(combined)).toEqual([]);
    const seen = new Map<string, number>();
    for (const row of combined) {
      expect(seen.has(row.id)).toBe(false);
      for (const need of row.requires) {
        expect(seen.has(need), `${row.id}: ${need}`).toBe(true);
        expect(row.price, `${row.id}: ${need}`).toBeGreaterThan(seen.get(need)!);
      }
      seen.set(row.id, row.price);
    }
    const ancestors = (rowId: string): string[] => {
      const row = combined.find((r) => r.id === rowId)!;
      return row.requires.flatMap((id) => [id, ...ancestors(id)]);
    };
    for (const row of candidates) {
      if (row.effect.kind === "goddess_level") continue;
      expect(ancestors(row.id).some((id) => /^(job_|ability_|goddess_(?!rank_))/.test(id))).toBe(
        false,
      );
    }
    expect(ancestors("goddess_rank_3")).toContain("goddess_rank_2");
    for (const { id, tier } of goddessIdentities()) {
      if (id === INITIAL_GODDESS_ID) continue;
      const needs = ancestors(`goddess_${id}`);
      expect(needs).toContain(
        tier === "apprentice"
          ? "squad_limit_up_2"
          : tier === "upper"
            ? "goddess_rank_2"
            : "goddess_rank_3",
      );
    }
  });

  it("keeps independent capacity/reaction levels per identity, with no judgment upgrade", () => {
    const candidates = goddessChartItems();
    for (const { id } of goddessIdentities()) {
      for (const axis of GODDESS_GROWTH_AXES) {
        const levels = candidates.filter(
          (row) =>
            row.effect.kind === "goddess_level" &&
            row.effect.goddess === id &&
            row.effect.axis === axis,
        );
        expect(levels).toHaveLength(MAX_GODDESS_GROWTH_LEVEL);
        const prefix = `goddess_level_${id}_${axis}`;
        for (let index = 0; index < levels.length; index++) {
          const row = levels[index]!;
          expect(row.effect).toEqual({
            kind: "goddess_level",
            goddess: id,
            axis,
            level: index + 1,
          });
          expect(row.requires).toEqual([
            index === 0
              ? id === INITIAL_GODDESS_ID
                ? "squad_limit_up_2"
                : `goddess_${id}`
              : `${prefix}_${index}`,
          ]);
        }
      }
    }
  });

  it("opens only owned identities and derives their independent levels for every seat", () => {
    const value = <T>(r: MetaResult<T>): T => {
      if (!r.ok) throw new Error(JSON.stringify(r.errors));
      return r.value;
    };
    const trunk = [
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "squad_limit_up_2",
      "squad_limit_up_3",
      "income_up_1",
    ];
    let profile: Profile = { stars: 100_000, opened: trunk };
    expect(value(openRange(profile)).goddesses).toEqual([
      { id: "iolite", capacity: 0, reaction: 0 },
    ]);
    expect(openItem(profile, "goddess_selenite").ok).toBe(false);
    expect(openItem(profile, "goddess_level_pyrite_capacity_1").ok).toBe(false);
    profile = value(openItem(profile, "goddess_rank_2"));
    profile = value(openItem(profile, "goddess_selenite"));
    profile = value(openItem(profile, "goddess_level_selenite_capacity_1"));
    profile = value(openItem(profile, "goddess_level_selenite_capacity_2"));
    profile = value(openItem(profile, "goddess_level_selenite_reaction_1"));
    const formation: Formation = {
      squad_jobs: ["warrior", "warrior", "warrior", "warrior"],
      abilities: [],
      goddess_squads: [1, 2],
      goddess_ids: ["selenite", "selenite", null, "iolite"],
    };
    const plan = value(planRun(profile, formation));
    expect(plan.goddess.assignments).toEqual([
      { id: "selenite", capacity: 2, reaction: 1 },
      { id: "selenite", capacity: 2, reaction: 1 },
      null,
      { id: "iolite", capacity: 0, reaction: 0 },
    ]);
    expect(plan.goddess.squads).toEqual([1, 2]);
    expect(plan.setup).toEqual(
      value(
        planRun(
          { stars: 0, opened: trunk },
          {
            ...formation,
            goddess_squads: [],
            goddess_ids: ["iolite", "iolite", null, "iolite"],
          },
        ),
      ).setup,
    );
    expect(planRun(profile, { ...formation, goddess_squads: [3] })).toMatchObject({
      ok: false,
      errors: [{ reason: "locked_goddess" }],
    });
    expect(
      planRun(profile, { ...formation, goddess_ids: ["mica", "iolite", null, "iolite"] }),
    ).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ reason: "locked_goddess" })]),
    });
    expect(planRun(profile, { ...formation, goddess_ids: ["iolite"] }).ok).toBe(false);
    const saved = { schema_version: 4, ...profile, formation };
    expect(value(readProfile(writeProfile(saved)))).toEqual({ ...saved, schema_version: 5 });
    expect(
      readProfile(
        writeProfile({
          ...saved,
          formation: { ...formation, goddess_ids: ["mica", "iolite", null, "iolite"] },
        }),
      ).ok,
    ).toBe(false);
    const mixed = readProfile(
      JSON.stringify({
        ...saved,
        formation: {
          ...formation,
          squad_jobs: ["mage", "warrior", "warrior", "warrior"],
          goddess_ids: ["mica", "iolite", null, "iolite"],
        },
      }),
    );
    expect(mixed).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ reason: "locked_goddess" })]),
    });
    expect(readProfile(JSON.stringify({ ...saved, schema_version: 3 })).ok).toBe(false);
  });

  it("migrates old Iolite ON/OFF seats and refuses old ownership of newly available IDs", () => {
    const old = {
      schema_version: 3,
      stars: 12,
      opened: [
        "squads_2",
        "squads_3",
        "squads_4",
        "squad_limit_up_1",
        "squad_limit_up_2",
        "squad_limit_up_3",
        "income_up_1",
      ],
      formation: { squad_jobs: ["warrior", "warrior"], abilities: [], goddess_squads: [2] },
    };
    expect(readProfile(JSON.stringify(old))).toEqual({
      ok: true,
      value: {
        ...old,
        schema_version: 5,
        formation: { ...old.formation, goddess_ids: ["iolite", "iolite"] },
      },
    });
    expect(
      readProfile(JSON.stringify({ ...old, opened: [...old.opened, "goddess_rank_2"] })).ok,
    ).toBe(false);
    expect(
      readProfile(
        JSON.stringify({
          ...old,
          formation: { ...old.formation, goddess_ids: ["iolite", "iolite"] },
        }),
      ).ok,
    ).toBe(false);
    expect(readProfile(JSON.stringify({ ...old, schema_version: 4 })).ok).toBe(false);
    expect(
      defaultChart()
        .filter((row) => row.id.startsWith("goddess_"))
        .every(isAvailable),
    ).toBe(true);
  });
});
