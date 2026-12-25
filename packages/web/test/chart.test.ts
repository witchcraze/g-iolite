import {
  defaultChart,
  growthChoices,
  growthPreview,
  goddessRoster,
  firstProfile,
  isAvailable,
  openForNextRun,
  runFromProfile,
  type Chart,
  type SavedProfile,
} from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import {
  availableChartItems,
  chartGroups,
  chartRows,
  chartStateText,
  chartStatusLabel,
  goddessVisibleRows,
  goddessChoiceStatus,
  goddessReadyCount,
  growthChoiceStatus,
  growthNextRow,
  readyCount,
  growthVisibleRow,
} from "../src/chartRows.js";

const texts = (profile: Partial<SavedProfile>) =>
  chartRows({ ...firstProfile(), ...profile }).map(chartStateText);

describe("the unlock chart on the screen (#168, #317)", () => {
  it("shows every playable item and leaves waiting items out", () => {
    const expected = defaultChart()
      .filter(isAvailable)
      .map((it) => it.id);
    const rows = chartRows(firstProfile());
    expect(rows.map((r) => r.id).sort()).toEqual([...expected].sort());
    expect(availableChartItems().map((it) => it.id)).toEqual(expected);
  });

  it("groups items into the trunk and branches from requirements, in opening order", () => {
    const groups = chartGroups(firstProfile());
    const trunk = groups.find((g) => g.kind === "trunk");
    const branches = groups.filter((g) => g.kind === "branch");
    expect(trunk).toBeDefined();
    expect(trunk!.rows.map((r) => r.id)).toEqual([
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "squad_limit_up_2",
      "squad_limit_up_3",
      "squad_limit_up_4",
    ]);
    // Branches fork from the trunk, and inside every group each item appears after its prerequisites.
    expect(branches.map((b) => b.rows[0]!.id)).toEqual([
      "start_loot_up_1",
      "income_up_1",
      "job_archer",
      "job_mage",
      "job_priest",
      "job_knight",
      "ability_brace",
      "ability_charge",
    ]);
    const chart = defaultChart();
    const seen = new Set<string>();
    for (const group of groups) {
      for (const row of group.rows) {
        const item = chart.find((it) => it.id === row.id)!;
        for (const need of item.requires) {
          expect(seen.has(need), `${row.id} requires ${need}`).toBe(true);
        }
        seen.add(row.id);
      }
    }
  });

  it("derives trunk and branch layout from any custom chart without hardcoding ids", () => {
    // Even if a cheaper side branch appears before the trunk continuation, trunk stays on its line.
    const custom: Chart = [
      { id: "root", stage: 2, requires: [], price: 1, effect: { kind: "squads", count: 2 } },
      {
        id: "side_a",
        stage: 4,
        requires: ["root"],
        price: 5,
        effect: { kind: "job", job: "archer" },
      },
      {
        id: "trunk_2",
        stage: 2,
        requires: ["root"],
        price: 10,
        effect: { kind: "squads", count: 3 },
      },
      {
        id: "side_a_2",
        stage: 5,
        requires: ["side_a"],
        price: 30,
        effect: { kind: "ability", ability: "snipe" },
      },
    ];
    const groups = chartGroups(firstProfile(), custom);
    expect(groups.map((g) => g.rows.map((r) => r.id))).toEqual([
      ["root", "trunk_2"],
      ["side_a", "side_a_2"],
    ]);
    expect(groups[1]!.rows.map((r) => r.depth)).toEqual([0, 1]);
  });

  it("tells what else an item changes, with the values of the runs it gives", () => {
    const rows = chartRows(firstProfile());
    const tuning = (opened: string[]) =>
      runFromProfile({ ...firstProfile(), opened }).setup.tuning!;
    const before = tuning([]);
    const after = tuning(["squads_2"]);
    expect(rows[0]!.changes).toEqual([
      "敵の数 1.2倍",
      `初期TP ${before.start_loot}→${after.start_loot}`,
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

  it("tells the starting TP and the income of step 3 (#145)", () => {
    const changes = (id: string) => chartRows(firstProfile()).find((r) => r.id === id)!.changes;
    expect(changes("start_loot_up_1")).toEqual(["初期TP 300→600"]);
    expect(changes("start_loot_up_2")).toEqual(["初期TP 600→1000"]);
    expect(changes("income_up_1")).toEqual(["毎秒のTP収入 0→5"]);
    expect(changes("income_up_2")).toEqual(["毎秒のTP収入 5→10"]);
  });

  it("has readable names and words for every value that a shown item changes", () => {
    for (const row of chartRows(firstProfile())) {
      expect(row.name, row.id).not.toMatch(/[a-z]_[a-z]/);
      for (const change of row.changes) {
        expect(change, row.id).not.toMatch(/[a-z]_[a-z]/);
      }
    }
  });

  it("distinguishes the four item states and shows job prices once 3 per squad is open", () => {
    expect(texts({ stars: 2 }).slice(0, 3)).toEqual([
      "MP 3・MPが足りない",
      "MP 150・先に「部隊の数：2つ」が要る",
      "MP 300・先に「部隊の数：3つ」が要る",
    ]);
    expect(texts({ stars: 150, opened: ["squads_2"] }).slice(0, 3)).toEqual([
      "開いている",
      "MP 150 で開けられる",
      "MP 300・先に「部隊の数：3つ」が要る",
    ]);

    const upToThree = ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"];
    const shortRows = chartRows({ ...firstProfile(), stars: 500, opened: upToThree });
    for (const jobId of ["job_archer", "job_mage", "job_priest"]) {
      const row = shortRows.find((r) => r.id === jobId)!;
      expect(row.status).toBe("short");
      expect(chartStatusLabel(row.status)).toBe("MPが足りない");
      expect(chartStateText(row)).toBe(`MP ${row.price}・MPが足りない`);
    }

    const readyRows = chartRows({ ...firstProfile(), stars: 2000, opened: upToThree });
    for (const jobId of ["job_archer", "job_mage", "job_priest"]) {
      const row = readyRows.find((r) => r.id === jobId)!;
      expect(row.status).toBe("available");
      expect(chartStatusLabel(row.status)).toBe("開けられる");
      expect(chartStateText(row)).toBe(`MP ${row.price} で開けられる`);
    }

    // Opening in order from squads_2 reaches the first new job.
    let profile: SavedProfile = { ...firstProfile(), stars: 5000 };
    for (const id of [...upToThree, "job_archer"]) {
      const row = chartRows(profile).find((r) => r.id === id)!;
      expect(row.status, id).toBe("available");
      profile = openForNextRun(profile, id);
    }
    const archer = chartRows(profile).find((r) => r.id === "job_archer")!;
    expect(archer.status).toBe("open");
    const ranger = chartRows(profile).find((r) => r.id === "job_ranger")!;
    const bowmaster = chartRows(profile).find((r) => r.id === "job_bowmaster")!;
    expect(ranger).toMatchObject({ name: "職：狩人", price: 2400, status: "short" });
    expect(ranger.changes).toContain("必殺技も開放（追加購入なし）");
    expect(archer.changes).not.toContain("必殺技も開放（追加購入なし）");
    expect(bowmaster.changes).toContain("必殺技も開放（追加購入なし）");
    expect(bowmaster).toMatchObject({
      name: "職：弓聖",
      price: 4800,
      status: "locked",
      missing: ["職：狩人"],
    });
    const snipe = chartRows(profile).find((r) => r.id === "ability_snipe")!;
    expect(snipe.status).toBe("available");
    expect(snipe.changes).toContain("闇だまり・灯喰い全型へのダメージ2倍");
  });
});

describe("ordinary lineage slot rows (#174)", () => {
  it("shows the two tier requirements and only same-lineage sharing", () => {
    const profile = {
      ...firstProfile(),
      stars: 40000,
      opened: [
        "squads_2",
        "squads_3",
        "squads_4",
        "squad_limit_up_1",
        "squad_limit_up_2",
        "job_knight",
      ],
    };
    const rows = chartRows(profile);
    expect(rows.find((r) => r.id === "ability_slots_2")).toBeUndefined();
    expect(rows.find((r) => r.id === "ability_slots_warrior_2")).toMatchObject({
      price: 6000,
      status: "available",
      changes: ["同系統のシルバー・ゴールドで共有"],
    });
    expect(rows.find((r) => r.id === "ability_slots_warrior_3")).toMatchObject({
      price: 9000,
      status: "locked",
      changes: ["同系統のゴールドのみ"],
    });
    expect(rows.find((r) => r.id === "ability_slots_archer_2")).toMatchObject({
      status: "locked",
    });
  });
});

describe("ordinary goddess chart disclosure (#319)", () => {
  const groupOf = (profile: SavedProfile) =>
    chartGroups(profile).find((g) => g.kind === "goddess")!;
  it("keeps the full chart for prerequisites but exposes only one character's next purchases", () => {
    let p = { ...firstProfile(), stars: 100000 };
    const group = groupOf(p);
    expect(group.rows.length).toBeGreaterThan(54);
    expect(goddessVisibleRows(group, "pyrite").map((r) => r.id)).toEqual([
      "goddess_rank_2",
      "goddess_rank_3",
      "goddess_pyrite",
    ]);
    expect(goddessVisibleRows(group, "iolite").map((r) => r.id)).toEqual([
      "goddess_rank_2",
      "goddess_rank_3",
      "goddess_level_iolite_capacity_1",
      "goddess_level_iolite_reaction_1",
    ]);
    for (const id of [
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "squad_limit_up_2",
      "goddess_pyrite",
    ]) {
      const next = openForNextRun(p, id);
      expect(next, id).not.toBe(p);
      p = next;
    }
    expect(goddessVisibleRows(groupOf(p), "pyrite").map((r) => r.id)).toEqual([
      "goddess_rank_2",
      "goddess_rank_3",
      "goddess_pyrite",
      "goddess_level_pyrite_capacity_1",
      "goddess_level_pyrite_reaction_1",
    ]);
    p = openForNextRun(p, "goddess_level_pyrite_capacity_1");
    const rows = goddessVisibleRows(groupOf(p), "pyrite");
    expect(rows.map((r) => r.id)).toContain("goddess_level_pyrite_capacity_2");
    expect(rows.map((r) => r.id)).not.toContain("goddess_level_pyrite_capacity_1");
    expect(rows.map((r) => r.id)).toContain("goddess_level_pyrite_reaction_1");
  });
  it("counts shared rank gates once and labels the two actual individual next axes (#570)", () => {
    let p = { ...firstProfile(), stars: 100_000 };
    for (const id of [
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "squad_limit_up_2",
      "squad_limit_up_3",
      "income_up_1",
    ]) {
      const next = openForNextRun(p, id);
      expect(next, id).not.toBe(p);
      p = next;
    }
    const ids = goddessRoster().map((entry) => entry.id);
    const before = { ...p, stars: 8000 };
    const g = groupOf(before);
    // Iolite's two axes, two other apprentice unlocks and the one rank-2
    // gate; rank-3, higher individual unlocks, and later axes are locked.
    expect(goddessReadyCount(g, ids)).toEqual({ total: 5, shared: 1 });
    expect(goddessChoiceStatus(g, "selenite", before.stars)).toBe("未開放・前提あり");
    expect(goddessChoiceStatus(g, "pyrite", before.stars)).toBe("未開放・次 MP 1200・購入可");
    expect(goddessChoiceStatus(g, "iolite", before.stars)).toBe("手数:購入可／反応:購入可");
    const bought = openForNextRun(before, "goddess_rank_2");
    expect(bought.stars).toBe(0);
    expect(goddessReadyCount(groupOf(bought), ids)).toEqual({ total: 0, shared: 0 });
    expect(goddessChoiceStatus(groupOf(bought), "selenite", bought.stars)).toBe(
      "未開放・あとMP 10000",
    );

    for (const id of [
      "goddess_level_iolite_capacity_1",
      "goddess_level_iolite_capacity_2",
      "goddess_level_iolite_capacity_3",
      "goddess_pyrite",
      "goddess_level_pyrite_capacity_1",
    ]) {
      const next = openForNextRun(p, id);
      expect(next, id).not.toBe(p);
      p = next;
    }
    const balanced = { ...p, stars: 2200 };
    expect(goddessChoiceStatus(groupOf(balanced), "iolite", 2200)).toBe("手数:上限／反応:購入可");
    expect(goddessChoiceStatus(groupOf(balanced), "pyrite", 2200)).toBe(
      "手数:あとMP 1000／反応:購入可",
    );
    const spent = openForNextRun(balanced, "goddess_level_pyrite_reaction_1");
    expect(spent.stars).toBe(0);
    expect(goddessChoiceStatus(groupOf(spent), "pyrite", 0)).toBe(
      "手数:あとMP 3200／反応:あとMP 3200",
    );
  });
});

describe("ordinary stage-6 selected growth (#486)", () => {
  const p = (ids: readonly string[]): SavedProfile => {
    const chart = defaultChart();
    const needed = new Set(ids);
    for (const id of needed)
      chart.find((row) => row.id === id)!.requires.forEach((need) => needed.add(need));
    return {
      ...firstProfile(),
      stars: 100_000,
      opened: chart.filter((row) => needed.has(row.id)).map((row) => row.id),
    };
  };
  it("lists only acquired subjects and derives a single next-level row with actual effect and cost", () => {
    const first = firstProfile();
    expect(growthChoices(first)).toEqual([{ kind: "job_level", id: "warrior", level: 0, cap: 3 }]);
    const groupOf = (profile: SavedProfile) =>
      chartGroups(profile).find((g) => g.kind === "growth")!;
    const locked = growthVisibleRow(first, groupOf(first), growthChoices(first)[0]!);
    expect(locked).toMatchObject({
      status: "locked",
      missing: ["部隊の人数：4人まで", "毎秒のTP収入：1段目"],
    });
    const acquired = p(["job_level_knight_1", "ability_brace", "ultimate_level_knight_1"]);
    const choices = growthChoices(acquired);
    expect(choices.map(({ kind, id }) => [kind, id])).toEqual([
      ["job_level", "warrior"],
      ["job_level", "knight"],
      ["ability_level", "brace"],
      ["ultimate_level", "knight"],
    ]);
    const brace = choices.find((c) => c.id === "brace")!;
    const row = growthVisibleRow(acquired, groupOf(acquired), brace);
    expect(row).toMatchObject({ id: "ability_level_brace_1", price: 3500, status: "available" });
    expect(row?.changes.join(" ")).toContain("ラン中TP強化上限 Lv0→2");
    const technique = choices.find((c) => c.kind === "ultimate_level")!;
    expect(growthVisibleRow(acquired, groupOf(acquired), technique)?.changes.join(" ")).toContain(
      "必殺技係数 330→360%",
    );
    expect(growthPreview(acquired, "ability_level", "snipe")).toBeUndefined();
    const finished = p(["ability_level_brace_3"]);
    expect(
      growthVisibleRow(
        finished,
        groupOf(finished),
        growthChoices(finished).find((c) => c.id === "brace")!,
      ),
    ).toBeUndefined();
  });
  it("exposes affordability for acquired next levels, not future levels or unowned subjects (#570)", () => {
    const g = (profile: SavedProfile) => chartGroups(profile).find((r) => r.kind === "growth")!;
    const first = firstProfile();
    const starter = growthChoices(first)[0]!;
    expect(growthChoiceStatus(g(first), starter, first.stars)).toBe("前提あり");
    expect(readyCount([growthNextRow(g(first), starter)])).toBe(0);
    const profile = { ...p(["job_level_warrior_3", "job_knight", "ability_brace"]), stars: 3500 };
    const choices = growthChoices(profile);
    expect(
      choices.map((c) => [c.kind, c.id, growthChoiceStatus(g(profile), c, profile.stars)]),
    ).toEqual([
      ["job_level", "warrior", "上限"],
      ["job_level", "knight", "あとMP 2000"],
      ["ability_level", "brace", "次 MP 3500・購入可"],
      ["ultimate_level", "knight", "あとMP 2000"],
    ]);
    expect(readyCount(choices.map((c) => growthNextRow(g(profile), c)))).toBe(1);
    const bought = openForNextRun(profile, "ability_level_brace_1");
    expect(bought.stars).toBe(0);
    const updated = growthChoices(bought);
    expect(readyCount(updated.map((c) => growthNextRow(g(bought), c)))).toBe(0);
    const brace = updated.find((c) => c.kind === "ability_level" && c.id === "brace")!;
    expect(growthNextRow(g(bought), brace)?.id).toBe("ability_level_brace_2");
    expect(growthChoiceStatus(g(bought), brace, bought.stars)).toBe("あとMP 5500");
    expect(growthVisibleRow(bought, g(bought), brace)?.changes.join(" ")).toContain(
      "ラン中TP強化上限 Lv2→3",
    );
  });
});
