import { defaultChart, firstProfile, runFromProfile, type SavedProfile } from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import { CHART_NAMES, chartRows, chartStateText } from "../src/chartRows.js";

const texts = (profile: Partial<SavedProfile>) =>
  chartRows({ ...firstProfile(), ...profile }).map(chartStateText);

describe("the unlock chart on the screen (#168)", () => {
  it("shows only items of the chart, after the items they need", () => {
    const chart = defaultChart();
    const shown = Object.keys(CHART_NAMES);
    for (const [i, id] of shown.entries()) {
      const item = chart.find((it) => it.id === id);
      expect(item, id).toBeDefined();
      for (const need of item!.requires) {
        expect(shown.slice(0, i), id).toContain(need);
      }
    }
  });

  it("offers nothing beyond step 2 yet", () => {
    const steps = chartRows(firstProfile()).map(
      (row) => defaultChart().find((it) => it.id === row.id)!.stage,
    );
    expect(new Set(steps)).toEqual(new Set([2]));
  });

  it("tells what else an item changes, with the values of the runs it gives", () => {
    const rows = chartRows(firstProfile());
    const tuning = (opened: string[]) =>
      runFromProfile({ ...firstProfile(), opened }).setup.tuning!;
    const before = tuning([]);
    const after = tuning(["squads_2"]);
    expect(rows[0]!.changes).toEqual([
      `最初のともしび ${before.start_loot}→${after.start_loot}`,
      `闇だまりを1つ壊すごとに、撃破のともしび +65%→+${after.nest_loot_bonus}%`,
    ]);
    // The third and the fourth squad bring nothing else.
    expect(rows.slice(1).map((row) => row.changes)).toEqual([[], []]);
  });

  it("has words for every value that a shown item changes", () => {
    for (const row of chartRows(firstProfile())) {
      for (const change of row.changes) {
        expect(change, row.id).not.toMatch(/[a-z]_[a-z]/);
      }
    }
  });

  it("says where each item stands", () => {
    expect(texts({ stars: 19 })).toEqual([
      "星章 20・星章が足りない",
      "星章 80・先に「部隊の数：2つ」が要る",
      "星章 170・先に「部隊の数：3つ」が要る",
    ]);
    expect(texts({ stars: 80, opened: ["squads_2"] })).toEqual([
      "開いている",
      "星章 80 で開けられる",
      "星章 170・先に「部隊の数：3つ」が要る",
    ]);
  });
});
