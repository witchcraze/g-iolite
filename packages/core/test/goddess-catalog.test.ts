import { describe, expect, it } from "vitest";
import { defaultChart, isAvailable } from "../src/meta/chart.js";
import {
  GODDESS_GROWTH_AXES,
  INITIAL_GODDESS_ID,
  MAX_GODDESS_GROWTH_LEVEL,
  goddessIdentities,
} from "../src/meta/goddessCatalog.js";
import { goddessChartCandidate } from "../src/meta/goddessChart.js";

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
    const candidates = goddessChartCandidate();
    expect(candidates.filter((row) => row.effect.kind === "goddess")).toHaveLength(8);
    expect(candidates.some((row) => row.id === `goddess_${INITIAL_GODDESS_ID}`)).toBe(false);
  });

  it("uses a common trunk and tier gates, never all goddesses or job branches", () => {
    const candidates = goddessChartCandidate();
    const current = defaultChart();
    const legacyGate = current.find((row) => row.id === "goddess_rank_2")!;
    expect(isAvailable(legacyGate)).toBe(false);
    const combined = [...current.filter((row) => row !== legacyGate), ...candidates];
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
    const candidates = goddessChartCandidate();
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

  it("does not expose candidate entitlements in the production purchase chart", () => {
    const active = defaultChart();
    for (const row of goddessChartCandidate()) {
      const existing = active.find((it) => it.id === row.id);
      expect(existing === undefined || !isAvailable(existing)).toBe(true);
    }
  });
});
