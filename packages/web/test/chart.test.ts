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

  it("offers steps 2 and 3, and nothing beyond them yet", () => {
    const steps = chartRows(firstProfile()).map(
      (row) => defaultChart().find((it) => it.id === row.id)!.stage,
    );
    expect(new Set(steps)).toEqual(new Set([2, 3]));
  });

  it("tells what else an item changes, with the values of the runs it gives", () => {
    const rows = chartRows(firstProfile());
    const tuning = (opened: string[]) =>
      runFromProfile({ ...firstProfile(), opened }).setup.tuning!;
    const before = tuning([]);
    const after = tuning(["squads_2"]);
    expect(rows[0]!.changes).toEqual([
      `最初のともしび ${before.start_loot}→${after.start_loot}`,
      "敵の数 1.2倍",
    ]);
    // The third and the fourth squad slow the rise of upgrade prices (#135).
    const growth = [
      ["squads_2"],
      ["squads_2", "squads_3"],
      ["squads_2", "squads_3", "squads_4"],
    ].map((opened) => tuning(opened).upgrade_cost_growth_percent);
    expect(rows.slice(1, 3).map((row) => row.changes)).toEqual([
      [`強化の値上がり ${growth[0]}%→${growth[1]}%`],
      [`強化の値上がり ${growth[1]}%→${growth[2]}%`],
    ]);
  });

  it("tells the starting ともしび and the income of step 3 (#145)", () => {
    const changes = (id: string) => chartRows(firstProfile()).find((r) => r.id === id)!.changes;
    expect(changes("start_loot_up_1")).toEqual(["最初のともしび 300→600"]);
    expect(changes("start_loot_up_2")).toEqual(["最初のともしび 600→1000"]);
    expect(changes("income_up_1")).toEqual(["毎秒の収入 0→5"]);
    expect(changes("income_up_2")).toEqual(["毎秒の収入 5→10"]);
  });

  it("has words for every value that a shown item changes", () => {
    for (const row of chartRows(firstProfile())) {
      for (const change of row.changes) {
        expect(change, row.id).not.toMatch(/[a-z]_[a-z]/);
      }
    }
  });

  it("says where each item stands", () => {
    expect(texts({ stars: 2 }).slice(0, 3)).toEqual([
      "星章 3・星章が足りない",
      "星章 150・先に「部隊の数：2つ」が要る",
      "星章 300・先に「部隊の数：3つ」が要る",
    ]);
    expect(texts({ stars: 150, opened: ["squads_2"] }).slice(0, 3)).toEqual([
      "開いている",
      "星章 150 で開けられる",
      "星章 300・先に「部隊の数：3つ」が要る",
    ]);
  });
});
