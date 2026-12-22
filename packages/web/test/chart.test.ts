import { defaultChart, firstProfile, type SavedProfile } from "@g-iolite/session";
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

  it("says where each item stands", () => {
    expect(texts({ stars: 9 })).toEqual([
      "星章 10・星章が足りない",
      "星章 10・先に「部隊の数：2つ」が要る",
      "星章 10・先に「部隊の数：3つ」が要る",
    ]);
    expect(texts({ stars: 10, opened: ["squads_2"] })).toEqual([
      "開いている",
      "星章 10 で開けられる",
      "星章 10・先に「部隊の数：3つ」が要る",
    ]);
  });
});
