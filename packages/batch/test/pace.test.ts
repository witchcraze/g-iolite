import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateSetup } from "@g-iolite/core";
import {
  legacyChartV5 as defaultChart,
  firstFormation,
  isAvailable,
  openItem as oldOpenItem,
  openRange as oldOpenRange,
  planRun,
  setupUpTo,
  type ChartItem,
  type Profile,
} from "@g-iolite/core/meta";
const openRange = (p: Parameters<typeof oldOpenRange>[0]) => oldOpenRange(p, defaultChart());
const openItem = (p: Parameters<typeof oldOpenItem>[0], id: string) =>
  oldOpenItem(p, id, defaultChart());
import {
  chartStates,
  drawPace,
  formatPace,
  parsePaceConfig,
  runCli,
  runPace,
} from "../src/index.js";
import type { RunStats } from "../src/diversityRun.js";

const small = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    styles: [{ name: "skilled", bot: "skilled_mix", one_squad_bot: "raid_once" }],
    until: "squads_2",
    bot_seed: 1,
    seed_sets: [
      { seed_start: 1, seed_count: 2 },
      { seed_start: 101, seed_count: 2 },
    ],
    draws: 20,
    draw_seed: 1,
    length_at_runs: [1, 3],
    ...over,
  });

const run = (stars: number, length: number): RunStats =>
  ({ score: stars * 10 + 9, score_nests: 0, score_apex: 0, length }) as RunStats;
const items = [
  { id: "squads_2", price: 3 },
  { id: "squads_3", price: 150 },
].map(({ id, price }): ChartItem => {
  const it = defaultChart().find((c) => c.id === id)!;
  expect(it.price).toBe(price);
  return it;
});

describe("pace of the unlocks (#135)", () => {
  it("opens the chart from the first state to the end of step 3, in the order of the prices", () => {
    const cfg = parsePaceConfig(
      readFileSync(new URL("../configs/pace.json", import.meta.url), "utf8"),
    );
    const states = chartStates(cfg.until);
    const step3 = defaultChart().filter((it) => it.stage <= 3);
    expect(states.map((s) => s.item?.id)).toEqual([undefined, ...step3.map((it) => it.id)]);
    let profile: Profile = { stars: 100_000, opened: [] };
    for (const s of states.slice(1)) {
      expect(s.item!.requires.every((id) => profile.opened.includes(id))).toBe(true);
      const purchased = openItem(profile, s.item!.id);
      expect(purchased.ok).toBe(true);
      if (!purchased.ok) throw new Error("pace purchase rejected");
      profile = purchased.value;
      const range = openRange(profile);
      if (!range.ok) throw new Error("pace ownership rejected");
      expect(planRun(profile, firstFormation(range.value))).toMatchObject({
        ok: true,
        value: { setup: s.setup },
      });
      expect(s.setup).toEqual(setupUpTo(s.item!.id));
      expect(validateSetup(s.setup)).toEqual([]);
    }
  });

  it("counts the runs and the time until the 星章 pay for each item, and keeps the change", () => {
    const played = [[run(100, 600)], [run(26, 1200)], [run(0, 3000)]];
    const r = drawPace(items, played, { draws: 5, draw_seed: 1, length_at_runs: [1, 2, 4] });
    // 100 - 3 = 97 are left after run 1, and runs 2, 3, and 4 bring 26 each.
    expect(r.openings).toEqual([
      { item: "squads_2", price: 3, runs_p50: 1, ticks_p50: 600 },
      { item: "squads_3", price: 150, runs_p50: 4, ticks_p50: 4200 },
    ]);
    expect(r.lengths).toEqual([
      { run: 1, length_p50: 600 },
      { run: 2, length_p50: 1200 },
      { run: 4, length_p50: 1200 },
    ]);
  });

  it("opens everything one run pays for, and ends when a state earns nothing", () => {
    const rich = drawPace(items, [[run(153, 600)], [run(0, 1)], [run(0, 2)]], {
      draws: 1,
      draw_seed: 1,
      length_at_runs: [2],
    });
    expect(rich.openings.map((o) => o.runs_p50)).toEqual([1, 1]);
    expect(rich.lengths).toEqual([{ run: 2, length_p50: 2 }]);
    const stuck = drawPace(items, [[run(3, 600)], [run(0, 1)], [run(0, 2)]], {
      draws: 2,
      draw_seed: 1,
      length_at_runs: [2],
    });
    expect(stuck.openings.map((o) => o.runs_p50)).toEqual([1, null]);
    expect(stuck.openings[1]!.ticks_p50).toBeNull();
  });

  it("gives the same report for the same config, whatever the number of workers", async () => {
    const cfg = parsePaceConfig(small());
    const a = await runPace(cfg, "v1", 1);
    expect(await runPace(cfg, "v1", 2)).toEqual(a);
    const sets = a.styles[0]!.sets;
    expect(sets.map((s) => s.seeds.seed_start)).toEqual([1, 101]);
    // The other bot plays while one squad is open.
    expect(sets[0]!.setups.map((s) => [s.item, s.bot])).toEqual([
      ["", "raid_once"],
      ["squads_2", "skilled_mix"],
    ]);
    for (const s of sets.flatMap((x) => x.setups)) {
      expect(s.length_p50).toBeGreaterThan(0);
      expect(s.stars_per_minute_x10).toBeGreaterThan(0);
    }
    const text = formatPace(a);
    expect(text).toContain("== skilled, seeds 101..102");
    expect(text).toMatch(/squads_2 +3 +1 /);
    expect(text).toMatch(/length of run 1: \d+:\d\d\.\d, 3: /);
  }, 60_000);

  it("rejects every optional stage-6 growth path, not its now-legal ownership (#486)", () => {
    const chart = defaultChart();
    const growth = chart.filter((item) => item.stage === 6 && isAvailable(item));
    expect(growth).toHaveLength(96);
    expect(new Set(growth.map((item) => item.effect.kind))).toEqual(
      new Set(["job_level", "ability_level", "ultimate_level"]),
    );
    for (const row of growth) {
      expect(() => parsePaceConfig(small({ until: row.id }))).toThrow(
        /not a fixed-formation trunk purchase/,
      );
    }
    // An acquired warrior level really changes even the default warrior
    // formation. Pace must not pretend it is unavailable or automatically
    // include it in the common trunk.
    const row = chart.find((item) => item.id === "job_level_warrior_1")!;
    const ids = new Set(row.requires);
    for (const id of ids)
      chart.find((item) => item.id === id)!.requires.forEach((need) => ids.add(need));
    const profile: Profile = {
      stars: row.price,
      opened: chart.filter((item) => ids.has(item.id)).map((item) => item.id),
    };
    const bought = openItem(profile, row.id);
    if (!bought.ok) throw new Error(JSON.stringify(bought.errors));
    const range = openRange(bought.value);
    if (!range.ok) throw new Error(JSON.stringify(range.errors));
    expect(planRun(bought.value, firstFormation(range.value))).toMatchObject({
      ok: true,
      value: { setup: { job_levels: { warrior: 1 } } },
    });
    expect(
      chartStates("income_up_2").every(
        (state) =>
          state.setup.job_levels === undefined &&
          state.setup.ability_levels === undefined &&
          state.setup.ultimate_levels === undefined,
      ),
    ).toBe(true);
    expect(() => chartStates("ability_slots_2")).toThrow(/not an item that can be opened/);
  });

  it("uses explicit purchases and legal ordinary formation, slots, and growth (#439)", () => {
    const slotCfg = parsePaceConfig(
      readFileSync(new URL("../configs/pace-slots.json", import.meta.url), "utf8"),
    );
    const growthCfg = parsePaceConfig(
      readFileSync(new URL("../configs/pace-growth.json", import.meta.url), "utf8"),
    );
    const slots = chartStates(slotCfg.until, slotCfg.path);
    const growth = chartStates(growthCfg.until, growthCfg.path);
    expect(slots.slice(0, 9)).toEqual(growth.slice(0, 9));
    expect(slots.find((row) => row.item?.id === "job_knight")!.setup).toMatchObject({
      squad_jobs: ["knight", "warrior", "warrior", "warrior"],
      start: [{ squad: 1, job: "knight" }],
      ultimate_jobs: ["knight"],
    });
    expect(slots.find((row) => row.item?.id === "ability_taunt")!.setup.abilities).toEqual([
      { job: "knight", ability: "brace" },
    ]); // no slot acquired yet, previous picks persist
    expect(slots.at(-1)!.setup).toMatchObject({
      ability_slots: { knight: 2 },
      abilities: [
        { job: "knight", ability: "taunt" },
        { job: "knight", ability: "brace" },
      ],
      ultimate_levels: { knight: 1 },
    });
    expect(growth.at(-1)!.setup).toMatchObject({
      start: [{ squad: 1, job: "archer" }],
      abilities: [{ job: "archer", ability: "snipe" }],
      ability_levels: { snipe: 1 },
      ability_tp_trial: true,
      job_levels: { archer: 1 },
    });
    for (const row of [...slots, ...growth]) expect(validateSetup(row.setup)).toEqual([]);
    const cfg = parsePaceConfig(small());
    expect(cfg.path).toBeUndefined();
    expect(chartStates(cfg.until)).toEqual(chartStates(cfg.until, [{ item: "squads_2" }]));
  });

  it("rejects illegal explicit paths and picks before running a pool", () => {
    const reject =
      (path: unknown, until = "squads_2") =>
      () =>
        parsePaceConfig(small({ path, until }));
    const formation = (jobs: string[], abilities: { job: string; ability: string }[] = []) => ({
      squad_jobs: jobs,
      abilities,
    });
    expect(reject(null)).toThrow(/path/);
    expect(reject([])).toThrow(/path/);
    expect(reject([{ item: "squads_3" }], "squads_3")).toThrow(/needs squads_2/);
    expect(reject([{ item: "squads_2" }, { item: "squads_2" }])).toThrow(/already open/);
    expect(reject([{ item: "unknown" }])).toThrow(/unknown item/);
    expect(reject([{ item: "squads_2", price: 0 }])).toThrow(/unknown field/);
    expect(reject([{ item: "squads_2" }], "squads_3")).toThrow(/last path item/);
    expect(reject([{ item: "goddess_rank_2" }], "goddess_rank_2")).toThrow(/not modeled/);
    expect(reject([{ item: "squads_2", formation: formation(["archer"]) }])).toThrow(
      /job "archer" is not open/,
    );
    expect(
      reject([{ item: "squads_2", formation: formation(["warrior", "warrior", "warrior"]) }]),
    ).toThrow(/squads, 2/);
    expect(
      reject([
        {
          item: "squads_2",
          formation: formation(["warrior"], [{ job: "warrior", ability: "brace" }]),
        },
      ]),
    ).toThrow(/ability "brace" is not open/);
    const cfg = parsePaceConfig(
      readFileSync(new URL("../configs/pace-slots.json", import.meta.url), "utf8"),
    );
    const beforeSlot = cfg.path!.slice(
      0,
      cfg.path!.findIndex((step) => step.item === "ability_slots_warrior_2"),
    );
    const last = beforeSlot.at(-1)!;
    const picks = formation(
      ["knight"],
      [
        { job: "knight", ability: "brace" },
        { job: "knight", ability: "taunt" },
      ],
    );
    expect(reject([...beforeSlot.slice(0, -1), { ...last, formation: picks }], last.item)).toThrow(
      /1 ability slot/,
    );
    expect(
      reject(
        [
          ...beforeSlot,
          {
            item: "ability_slots_warrior_2",
            formation: formation(
              ["knight"],
              [
                { job: "knight", ability: "brace" },
                { job: "knight", ability: "brace" },
              ],
            ),
          },
        ],
        "ability_slots_warrior_2",
      ),
    ).toThrow(/twice/);
  });

  it("tracks MP and runs with no opening, including multi-buy and capped draws, only on explicit paths", () => {
    const cfg = {
      draws: 1,
      draw_seed: 1,
      length_at_runs: [1, 2, 4, 6],
      path: [{ item: "squads_2" }, { item: "squads_3" }],
    };
    const r = drawPace(items, [[run(100, 600)], [run(26, 1200)], [run(999, 3000)]], cfg);
    expect(r.investment).toEqual({
      reached_draws: 1,
      no_open_runs_p50: 2,
      longest_no_open_streak_p50: 2,
      mp_spent_p50: 153,
      mp_saved_p50: 25,
      state_runs: [1, 3, 2],
    });
    expect(r.openings.map((o) => o.mp_after_purchase_p50)).toEqual([97, 25]);
    const rich = drawPace(items, [[run(153, 600)], [run(0, 1)], [run(0, 2)]], cfg);
    expect(rich.investment).toMatchObject({
      no_open_runs_p50: 0,
      longest_no_open_streak_p50: 0,
      mp_spent_p50: 153,
      mp_saved_p50: 0,
      state_runs: [1, 0, 5],
    });
    const stuck = drawPace(items, [[run(3, 600)], [run(0, 1)], [run(0, 2)]], cfg);
    expect(stuck.investment).toMatchObject({
      reached_draws: 0,
      no_open_runs_p50: 999,
      longest_no_open_streak_p50: 999,
      mp_spent_p50: 3,
      mp_saved_p50: 0,
      state_runs: [1, 999, 0],
    });
    expect(stuck.openings[1]!.mp_after_purchase_p50).toBeNull();
  });

  it("keeps the same common-prefix draws even when the explicit suffix draws more runs", () => {
    const first = [
      [run(2, 120), run(3, 130)],
      [run(30, 700), run(60, 800)],
    ];
    const second = [...first, [run(1, 30), run(2, 40)]];
    const config = { draws: 20, draw_seed: 1, length_at_runs: [1] };
    const a = drawPace(items.slice(0, 1), first, { ...config, path: [{ item: "squads_2" }] });
    const b = drawPace(items, second, {
      ...config,
      path: [{ item: "squads_2" }, { item: "squads_3" }],
    });
    expect(a.openings[0]).toEqual(b.openings[0]);
    expect(a.lengths).toEqual(b.lengths);
  });

  it("keeps a real explicit-path pool/replay summary deterministic and records jobs seen", async () => {
    const cfg = parsePaceConfig(
      small({
        path: [
          { item: "squads_2", formation: { squad_jobs: ["warrior", "warrior"], abilities: [] } },
        ],
      }),
    );
    const a = await runPace(cfg, "path", 1);
    expect(await runPace(cfg, "path", 2)).toEqual(a);
    const first = a.styles[0]!.sets[0]!;
    expect(first.setups[1]).toMatchObject({
      played_setup: { squad_jobs: ["warrior", "warrior"] },
      squad_jobs_seen: [["warrior"], ["warrior"]],
    });
    expect(first.investment?.state_runs[0]).toBe(20);
    expect(first.investment?.reached_draws).toBe(20);
    expect(formatPace(a)).toContain("equipped does not imply activation");
  }, 60_000);

  it("rejects bad configs and flags", async () => {
    const bad = (over: Record<string, unknown>) => () => parsePaceConfig(small(over));
    expect(bad({ until: "nope" })).toThrow(/not an item that can be opened/);
    expect(bad({ until: "ability_slots_2" })).toThrow(/not an item that can be opened/);
    for (const id of [
      "goddess_rank_2",
      "goddess_pyrite",
      "goddess_level_iolite_capacity_1",
      "ability_slots_warrior_2",
    ]) {
      expect(isAvailable(defaultChart().find((item) => item.id === id)!)).toBe(true);
      expect(bad({ until: id })).toThrow(/not a fixed-formation trunk purchase/);
    }
    expect(parsePaceConfig(small({ until: "income_up_2" })).until).toBe("income_up_2");
    expect(bad({ until: "job_archer" })).toThrow(/not a fixed-formation trunk purchase/);
    expect(bad({ styles: [] })).toThrow(/styles/);
    expect(bad({ styles: [{ name: "a", bot: "nope" }] })).toThrow(/nope/);
    expect(bad({ draws: 0 })).toThrow(/draws/);
    expect(bad({ length_at_runs: [0] })).toThrow(/length_at_runs/);
    expect(bad({ extra: 1 })).toThrow(/unknown field "extra"/);
    expect(() => parsePaceConfig("null")).toThrow(/JSON object/);
    let err = "";
    const io = { stdout: () => {}, stderr: (s: string) => (err += s) };
    expect(await runCli(["pace", "-nope", "1"], io)).toBe(2);
    expect(await runCli(["pace", "-config", "no/such.json"], io)).toBe(1);
    expect(err).toContain("no/such.json");
  });
});
