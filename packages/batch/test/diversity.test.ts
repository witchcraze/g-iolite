import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  EffectKind,
  defaultContent,
  defaultSetup,
  firstStateSetup,
  moreSquadsSetup,
  validateSetup,
  type Ability,
} from "@g-iolite/core";
import { legacyChartV5 as defaultChart, setupUpTo } from "@g-iolite/core/meta";
import { BotKind } from "@g-iolite/bots";
import {
  checkAddition,
  comparePairs,
  compareReports,
  formatAddition,
  formatComparison,
  formatDiversity,
  formatRecord,
  groupOptions,
  isFielded,
  makeCandidates,
  parseDiversityConfig,
  parseRecord,
  replaceElement,
  replayRecord,
  runCli,
  runDiversity,
  selectTop,
  type DiversityConfig,
  type DiversityReport,
  type LoadoutStats,
  type TopEntry,
} from "../src/index.js";
import {
  checkBudget,
  checkEffects,
  countOptions,
  plannedRuns,
  stageCandidates,
  stageSetup,
  withLoadout,
} from "../src/diversity.js";
import { sameButNoEffect } from "../src/diversityReport.js";
import { runBlock, sumUp } from "../src/diversityRun.js";

const CONFIG_PATH = "packages/batch/configs/diversity.json";
const readConfig = (name = "diversity.json"): string =>
  readFileSync(new URL(`../configs/${name}`, import.meta.url), "utf8");

function smallConfig(over: Record<string, unknown> = {}): DiversityConfig {
  return parseDiversityConfig(
    JSON.stringify({
      stages: [
        {
          name: "first",
          unlocked: { jobs: ["warrior", "archer"], abilities: [] },
          squads: 1,
          squad_limit: 1,
          start: [{ squad: 1 }],
        },
        {
          name: "more",
          unlocked: { jobs: ["warrior", "archer"], abilities: ["brace", "snipe"] },
          tuning: { start_loot: 600 },
        },
      ],
      bots: [BotKind.Reactive, BotKind.GatherMixGoddess],
      candidates: 4,
      top: 2,
      select: { seed_start: 100001, seed_count: 1 },
      confirm: [
        { seed_start: 1, seed_count: 2 },
        { seed_start: 101, seed_count: 2 },
      ],
      ...over,
    }),
  );
}

// The full small check is played once and shared by the tests that read it.
let shared: Promise<DiversityReport> | undefined;
const smallReport = (): Promise<DiversityReport> =>
  (shared ??= runDiversity(smallConfig(), "v1", 1));

describe("diversity candidates (#117)", () => {
  it("puts every unlocked job and ability in at least one candidate of every stage", () => {
    const cfg = parseDiversityConfig(readConfig());
    for (const s of cfg.stages) {
      const all = defaultSetup().unlocked;
      const u = { ...all, ...s.unlocked };
      const squads = s.squads ?? 4;
      const cands = makeCandidates(u, squads, cfg.candidates, cfg.candidate_seed);
      // Without abilities there are only jobs^squads loadouts.
      expect(cands.length).toBe(u.abilities.length === 0 ? u.jobs.length ** squads : 200);
      expect(cands.every((c) => c.squad_jobs.length === squads)).toBe(true);
      expect(new Set(cands.map((c) => JSON.stringify(c))).size).toBe(cands.length);
      for (const j of u.jobs) {
        // In squad 1 and in squad 2, the only ones the reactive bot fills.
        expect(cands.some((c) => c.squad_jobs[0] === j)).toBe(true);
        expect(squads < 2 || cands.some((c) => c.squad_jobs[1] === j)).toBe(true);
      }
      for (const a of u.abilities) {
        expect(cands.some((c) => c.abilities.some((x) => x.ability === a))).toBe(true);
      }
      expect(makeCandidates(u, squads, cfg.candidates, cfg.candidate_seed)).toEqual(cands);
    }
  });

  it("includes everything even when only the smallest allowed number is made", () => {
    const u = defaultSetup().unlocked;
    const cands = makeCandidates(u, 4, u.abilities.length, 1);
    const used = new Set(cands.flatMap((c) => c.abilities.map((a) => a.ability)));
    expect([...used].sort()).toEqual([...u.abilities].sort());
  });

  it("starts the first stage as the first state people play (prototype-spec §4.4)", () => {
    const first = parseDiversityConfig(readConfig()).stages[0]!;
    expect(stageSetup(first)).toEqual(firstStateSetup());
  });

  it("checks unlock step 1 on its own with the setup people play (#133)", () => {
    const cfg = parseDiversityConfig(readConfig("diversity-step-1.json"));
    expect(cfg.stages.map(stageSetup)).toEqual([firstStateSetup()]);
    expect(stageCandidates(cfg, cfg.stages[0]!)).toHaveLength(1);
  });

  it("checks unlock step 2 next to the first state with the setups people play (#134)", () => {
    const cfg = parseDiversityConfig(readConfig("diversity-step-2.json"));
    expect(cfg.stages.map(stageSetup)).toEqual([
      firstStateSetup(),
      ...[2, 3, 4].map((n) => moreSquadsSetup(n)),
    ]);
    for (const stage of cfg.stages) {
      expect(stageCandidates(cfg, stage), stage.name).toHaveLength(1);
    }
  });

  it("checks unlock step 3 item by item, next to the last setup of step 2 (#135)", () => {
    const cfg = parseDiversityConfig(readConfig("diversity-step-3.json"));
    const items = defaultChart().filter((it) => it.stage === 3);
    expect(cfg.stages.map((s) => s.name)).toEqual(["squads_4", ...items.map((it) => it.id)]);
    for (const stage of cfg.stages) {
      expect(stageSetup(stage), stage.name).toEqual(setupUpTo(stage.name));
      expect(stageCandidates(cfg, stage), stage.name).toHaveLength(1);
    }
  });

  it("gives a starting member without a job the job of its squad (#121)", () => {
    const setup = stageSetup({
      name: "one",
      unlocked: { jobs: ["warrior", "archer"], abilities: [] },
      squads: 1,
      squad_limit: 1,
      start: [{ squad: 1 }],
    });
    const played = withLoadout(setup, { squad_jobs: ["archer"], abilities: [] });
    expect(played.start).toEqual([{ squad: 1, job: "archer" }]);
    expect(played.squad_limit).toBe(1);
    expect(validateSetup(played)).toEqual([]);
  });

  it("rejects bad configs", () => {
    expect(() => smallConfig({ extra: 1 })).toThrow(/unknown field/);
    expect(() => smallConfig({ candidates: 1 })).toThrow(/too few candidates/);
    expect(() => smallConfig({ select: { seed_start: 2, seed_count: 1 } })).toThrow(/overlap/);
    expect(() => smallConfig({ stages: [{ name: "x", tuning: { nope: 1 } }] })).toThrow(/nope/);
    expect(() => smallConfig({ stages: [{ name: "x", squads: 1, squad_limit: 1 }] })).toThrow(
      /over squad_limit/,
    );
    expect(() => smallConfig({ bots: ["nobody"] })).toThrow(/unknown bot kind/);
  });
});

describe("what was used in a run (#117)", () => {
  it("does not count jobs and abilities of squads the reactive bot leaves empty", () => {
    const loadout = {
      squad_jobs: ["warrior", "archer", "priest", "mage"] as const,
      abilities: [
        { job: "warrior", ability: "brace" },
        { job: "priest", ability: "heal" },
      ],
    };
    const setup = { ...defaultSetup(), ...loadout };
    const s = sumUp(
      runBlock({ bot: BotKind.Reactive, setup, bot_seed: 1, seed_start: 1, seed_count: 1 }),
    );
    expect(s.squad_max[0]).toBeGreaterThan(0);
    expect(s.squad_max[1]).toBeGreaterThan(0);
    expect(s.squad_max.slice(2)).toEqual([0, 0]);
    expect(isFielded(loadout, s, "job", "warrior")).toBe(true);
    expect(isFielded(loadout, s, "job", "archer")).toBe(true);
    expect(isFielded(loadout, s, "job", "priest")).toBe(false);
    expect(isFielded(loadout, s, "job", "mage")).toBe(false);
    expect(isFielded(loadout, s, "ability", "brace")).toBe(true);
    expect(isFielded(loadout, s, "ability", "heal")).toBe(false);
    expect(s.goddess_moves_p50 + s.goddess_buys_p50).toBe(0);

    const g = sumUp(
      runBlock({ bot: BotKind.GatherMixGoddess, setup, bot_seed: 1, seed_start: 1, seed_count: 1 }),
    );
    expect(isFielded(loadout, g, "ability", "heal")).toBe(true);
    expect(g.goddess_buys_p50).toBeGreaterThan(0);
  }, 60_000);

  it("takes loadouts that differ only in unused parts once", () => {
    const stat = (score: number): LoadoutStats =>
      ({
        score_p50: score,
        score_p10: score,
        squad_jobs_seen: [["warrior"], ["archer"], [], []],
      }) as unknown as LoadoutStats;
    const cand = (candidate: number, jobs: string[]) => ({
      candidate,
      loadout: { squad_jobs: jobs, abilities: [] },
    });
    const top = selectTop(
      [
        cand(0, ["warrior", "archer", "warrior", "warrior"]),
        cand(1, ["warrior", "archer", "archer", "warrior"]),
        cand(2, ["warrior", "warrior", "archer", "warrior"]),
      ],
      [stat(5), stat(5), stat(3)],
      2,
    );
    expect(top.map((t) => t.candidate)).toEqual([0, 2]);
  });

  it("separates options by the seed ranges they made the top in", () => {
    const opt = (name: string, a: number, b: number) => ({
      kind: "job" as const,
      name,
      counts: [a, b] as [number, number],
    });
    expect(
      groupOptions([opt("n", 0, 0), opt("a", 1, 0), opt("b", 0, 2), opt("e", 3, 3)], 3),
    ).toEqual({ neither: ["job n"], only_a: ["job a"], only_b: ["job b"], every: ["job e"] });
  });
});

describe("options compared on the same seeds (#222)", () => {
  const u = { jobs: ["warrior", "archer"], abilities: ["brace", "snipe"] };
  /** An entry whose first two squads were used, with the same use in both seed ranges. */
  const entry = (jobs: string[], abilities: Record<string, string> = {}): TopEntry => {
    const seen = { squad_jobs_seen: [...jobs.map((j) => [j]), []] } as unknown as LoadoutStats;
    return {
      candidate: 0,
      select_p50: 0,
      select_p10: 0,
      squad_jobs: [...jobs, "warrior"],
      abilities: Object.entries(abilities).map(([job, ability]) => ({ job, ability })),
      sets: [seen, seen],
    };
  };

  it("suspects an option only when it is at least as good on every seed of both ranges", () => {
    const top = [entry(["warrior", "archer"]), entry(["archer", "archer"])];
    const better = comparePairs(u, top, [
      [
        [5, 5, 9],
        [7, 7],
      ],
      [
        [5, 4, 3],
        [6, 7],
      ],
    ]);
    expect(better).toEqual([
      {
        kind: "job",
        first: "warrior",
        second: "archer",
        loadouts: 1,
        sets: [
          { higher: 2, equal: 1, lower: 0 },
          { higher: 1, equal: 1, lower: 0 },
        ],
        never_worse: ["warrior"],
      },
    ]);
    // One lower seed, in the second range only, is enough to clear it.
    const once = comparePairs(u, top, [
      [
        [5, 5, 9],
        [7, 7],
      ],
      [
        [5, 4, 3],
        [6, 8],
      ],
    ])[0]!;
    expect(once.sets[1]).toEqual({ higher: 1, equal: 0, lower: 1 });
    expect(once.never_worse).toEqual([]);
    // The order of the entries does not matter, only the order of the options.
    const swapped = comparePairs(u, [...top].reverse(), [
      [[4], [6]],
      [[5], [7]],
    ])[0]!;
    expect(swapped.sets[0]).toEqual({ higher: 1, equal: 0, lower: 0 });
    expect(swapped.never_worse).toEqual(["warrior"]);
  });

  it("compares only entries that differ in one used option", () => {
    const pairs = (a: TopEntry, b: TopEntry): string[] =>
      comparePairs(
        u,
        [a, b],
        [
          [[1], [1]],
          [[1], [1]],
        ],
      ).map((p) => `${p.kind} ${p.first} ${p.second}`);
    const brace = { warrior: "brace" };
    const snipe = { warrior: "snipe" };
    expect(pairs(entry(["warrior", "warrior"]), entry(["archer", "archer"]))).toEqual([]);
    expect(
      pairs(entry(["warrior", "warrior"], brace), entry(["archer", "warrior"], snipe)),
    ).toEqual([]);
    expect(pairs(entry(["warrior", "archer"], brace), entry(["warrior", "archer"], snipe))).toEqual(
      ["ability brace snipe"],
    );
    // An ability against none is not a pair of options.
    expect(pairs(entry(["warrior", "archer"], brace), entry(["warrior", "archer"]))).toEqual([]);
    // Nobody in the first loadout was an archer, so the archer's ability is not a difference.
    expect(
      pairs(
        entry(["warrior", "warrior"], brace),
        entry(["warrior", "archer"], { ...brace, archer: "snipe" }),
      ),
    ).toEqual(["job warrior archer"]);
  });

  it("does not compare two abilities that both had no effect (#223)", () => {
    const pairs = (a: TopEntry, b: TopEntry): string[] =>
      comparePairs(
        u,
        [a, b],
        [
          [[1], [1]],
          [[1], [1]],
        ],
      ).map((p) => `${p.kind} ${p.first} ${p.second}`);
    const idle = (e: TopEntry): TopEntry => ({ ...e, no_effect: e.abilities });
    const jobs = ["warrior", "archer"];
    const brace = entry(jobs, { warrior: "brace" });
    const snipe = entry(jobs, { warrior: "snipe" });
    expect(pairs(brace, snipe)).toEqual(["ability brace snipe"]);
    expect(pairs(idle(brace), idle(snipe))).toEqual([]);
    // Against one that did nothing, a lower seed still shows that the other can be worse.
    expect(pairs(idle(brace), snipe)).toEqual(["ability brace snipe"]);
    // Abilities without effect do not hide that only a job differs.
    const other = entry(["warrior", "warrior"], { warrior: "snipe" });
    expect(pairs(brace, other)).toEqual([]);
    expect(pairs(idle(brace), idle(other))).toEqual(["job warrior archer"]);
    // The same ability is no difference, even if it worked in one of the two only.
    expect(pairs(idle(snipe), other)).toEqual(["job warrior archer"]);
  });

  it("tells a tie on every seed from an option that is better", async () => {
    const r = structuredClone(await smallReport());
    const pair = r.stages[0]!.bots[0]!.pairs![0]!;
    const show = (never_worse: string[]): string => {
      pair.never_worse = never_worse;
      return formatDiversity(r);
    };
    expect(show(["warrior"])).toContain("warrior NEVER WORSE: suspected strict upgrade");
    const tie = show(["warrior", "archer"]);
    expect(tie).toContain("warrior and archer NEVER WORSE: SAME SCORE ON EVERY SEED");
    // Two equal scores mark both.
    const top = [entry(["warrior", "archer"]), entry(["archer", "archer"])];
    const equal = comparePairs(u, top, [
      [[5], [7]],
      [[5], [7]],
    ])[0]!;
    expect(equal.never_worse).toEqual(["warrior", "archer"]);
  }, 120_000);

  it("gives the pairs of a stage whose loadouts are all in the top, and only there", async () => {
    const r = await smallReport();
    const [first, more] = r.stages;
    for (const b of first!.bots) {
      const seeds = (jobs: string[], start: number): number[] => {
        const setup = withLoadout(first!.setup, { squad_jobs: jobs, abilities: [] });
        return runBlock({ bot: b.bot, setup, bot_seed: 1, seed_start: start, seed_count: 2 }).map(
          (x) => x.score,
        );
      };
      const count = (start: number) => {
        const w = seeds(["warrior"], start);
        const a = seeds(["archer"], start);
        const n = (f: (d: number) => boolean): number => w.filter((x, i) => f(x - a[i]!)).length;
        return { higher: n((d) => d > 0), equal: n((d) => d === 0), lower: n((d) => d < 0) };
      };
      expect(b.pairs).toHaveLength(1);
      expect(b.pairs![0]).toMatchObject({ kind: "job", first: "warrior", second: "archer" });
      expect(b.pairs![0]!.loadouts).toBe(1);
      expect(b.pairs![0]!.sets).toEqual([count(1), count(101)]);
    }
    // Some of the four candidates stayed out of the top two.
    expect(more!.bots.map((b) => b.pairs)).toEqual([null, null]);
    const text = formatDiversity(r);
    expect(text.match(/options compared on the same seeds/g)).toHaveLength(2);
    expect(text).toMatch(/A higher +equal +lower +B higher +equal +lower/);
    expect(text).toMatch(/job warrior +archer +\d/);
  }, 120_000);

  it("goes by what was used, not by the number of candidates", async () => {
    // 16 candidates, but the reactive bot fills squads 1 and 2 only.
    const r = await runDiversity(
      smallConfig({
        stages: [{ name: "all", unlocked: { jobs: ["warrior", "archer"], abilities: [] } }],
        bots: [BotKind.Reactive],
        candidates: 16,
        top: 10,
        confirm: [
          { seed_start: 1, seed_count: 1 },
          { seed_start: 101, seed_count: 1 },
        ],
      }),
      "",
      1,
    );
    expect(r.stages[0]!.candidates).toBe(16);
    const { top, pairs } = r.stages[0]!.bots[0]!;
    expect(top).toHaveLength(4);
    // Squad 1 with either job in squad 2, and squad 2 with either job in squad 1.
    expect(pairs).toHaveLength(1);
    expect(pairs![0]!.loadouts).toBe(4);
    for (const s of pairs![0]!.sets) {
      expect(s.higher + s.equal + s.lower).toBe(4);
    }
  }, 60_000);

  it("shows a change of the pairs against the record, and reads records without them", async () => {
    const record = structuredClone(await smallReport());
    const now = structuredClone(record);
    const pair = record.stages[0]!.bots[0]!.pairs![0]!;
    pair.sets[1].higher -= 1;
    pair.sets[1].lower += 1;
    pair.never_worse = ["archer"];
    const diff = compareReports(record, now);
    expect(diff.stages[0]!.bots[0]!.pairs![0]).toMatchObject({
      sets: [
        { higher: 0, equal: 0, lower: 0 },
        { higher: 1, equal: 0, lower: -1 },
      ],
      never_worse: { record: ["archer"], now: now.stages[0]!.bots[0]!.pairs![0]!.never_worse },
    });
    expect(diff.stages[1]!.bots[0]!.pairs).toBeNull();
    expect(formatComparison(diff)).toMatch(/job warrior +archer +0 +0 +0 +\+1 +0 +-1 +archer/);

    // Records made before the pairs hold none.
    const old = parseRecord(
      JSON.stringify({ ...structuredClone(now), format: 1 }, (key, v: unknown) =>
        key === "pairs" ? undefined : v,
      ),
    );
    expect(old.stages[0]!.bots[0]).not.toHaveProperty("pairs");
    const same = compareReports(old, old);
    expect(same.stages[0]!.bots[0]).not.toHaveProperty("pairs");
    expect(formatComparison(same)).toContain("not in this record");
  }, 120_000);
});

it("reads the records in the repository", () => {
  for (const name of [
    "diversity.json",
    "diversity-step-1.json",
    "diversity-step-2.json",
    "diversity-step-3.json",
  ]) {
    const raw = readFileSync(new URL(`../records/${name}`, import.meta.url), "utf8");
    expect(parseRecord(raw).config, name).toEqual(parseDiversityConfig(readConfig(name)));
  }
});

describe("abilities without effect (#223)", () => {
  it("finds charge without effect in the squad that stays home and with effect in the other", async () => {
    const all = parseDiversityConfig(readConfig());
    const cfg = { ...all, select: { seed_start: 100001, seed_count: 4 } };
    const setup = stageSetup(cfg.stages.find((s) => s.name === "all_loot2400")!);
    const charge = { job: "warrior", ability: "charge" };
    const entries = [
      ["warrior", "archer", "archer", "archer"],
      ["archer", "warrior", "archer", "archer"],
    ].map((squad_jobs): TopEntry => {
      const l = { squad_jobs, abilities: [charge] };
      const s = sumUp(
        runBlock({
          bot: BotKind.Reactive,
          setup: withLoadout(setup, l),
          bot_seed: 1,
          seed_start: 1,
          seed_count: 1,
        }),
      );
      return { ...l, candidate: 0, select_p50: 0, select_p10: 0, sets: [s, s] };
    });
    const [checked] = await checkEffects(cfg, [{ bot: BotKind.Reactive, setup, entries }], 1);
    expect(checked!.map((e) => e.no_effect)).toEqual([[charge], []]);
  }, 60_000);

  /** Warriors and archers were in every run; `no_effect` names the jobs whose ability did nothing. */
  const entry = (warrior: string, archer: string, no_effect: string[]): TopEntry => {
    const abilities = [
      { job: "warrior", ability: warrior },
      { job: "archer", ability: archer },
    ];
    const seen = { squad_jobs_seen: [["warrior"], ["archer"]] } as unknown as LoadoutStats;
    return {
      candidate: 0,
      select_p50: 0,
      select_p10: 0,
      squad_jobs: ["warrior", "archer"],
      abilities,
      sets: [seen, seen],
      no_effect: abilities.filter((a) => no_effect.includes(a.job)),
    };
  };

  it("leaves them out of the counts and lists them on their own", () => {
    const u = { jobs: ["warrior", "archer"], abilities: ["charge", "snipe", "brace"] };
    const top = [
      entry("charge", "snipe", ["warrior"]),
      entry("charge", "charge", ["warrior"]),
      entry("snipe", "snipe", ["warrior", "archer"]),
    ];
    expect(countOptions(u, top)).toEqual([
      { kind: "job", name: "warrior", counts: [3, 3] },
      { kind: "job", name: "archer", counts: [3, 3] },
      // In the second entry the archer's charge worked, so the entry counts.
      { kind: "ability", name: "charge", counts: [1, 1], no_effect: [1, 1] },
      { kind: "ability", name: "snipe", counts: [1, 1], no_effect: [1, 1] },
      { kind: "ability", name: "brace", counts: [0, 0], no_effect: [0, 0] },
    ]);
  });

  it("shows entries that differ only in abilities without effect", async () => {
    const both = ["warrior", "archer"];
    const top = [
      entry("snipe", "quick_cast", both),
      entry("brace", "quick_cast", ["archer"]),
      entry("charge", "charge", both),
    ];
    expect(sameButNoEffect(top)).toEqual([[1, 3]]);

    const r = structuredClone(await smallReport());
    const b = r.stages[1]!.bots[0]!;
    const sets = b.top[0]!.sets;
    b.top = top.map((e) => ({
      ...e,
      squad_jobs: ["warrior", "archer", "warrior", "warrior"],
      sets: sets.map((s) => ({
        ...s,
        squad_jobs_seen: [["warrior"], ["archer"], [], []],
      })) as TopEntry["sets"],
    }));
    const text = formatDiversity(r);
    expect(text).toContain("entries that differ only in abilities without effect: #1 = #3");
    expect(text).toContain("[warrior:snipe] [archer:quick_cast]");
    expect(text).toContain("warrior:brace [archer:quick_cast]");
  }, 120_000);

  it("changes neither the runs nor the output of a stage without abilities", async () => {
    const cfg = parseDiversityConfig(readConfig());
    const only = (name: string) =>
      plannedRuns({ ...cfg, stages: cfg.stages.filter((s) => s.name === name) });
    // Two bots: candidates x 20 selection seeds and up to 10 entries x 200 confirm seeds.
    expect(only("first_state")).toBe(2 * (1 * 20 + 1 * 200));
    expect(only("first_play")).toBe(2 * (16 * 20 + 10 * 200));

    const r = structuredClone(await smallReport());
    r.stages.pop();
    for (const o of r.stages[0]!.bots[0]!.options) {
      expect(Object.keys(o)).toEqual(["kind", "name", "counts"]);
    }
    expect(formatDiversity(r)).not.toContain("effect");
  }, 120_000);

  it("keeps the repository's config within its budget on 4 workers", () => {
    const cfg = parseDiversityConfig(readConfig());
    // At most 10 entries x 4 abilities x 20 seeds more for each bot of the 3 stages with abilities.
    expect(plannedRuns(cfg)).toBe(41_080 + 6 * 800);
    expect(checkBudget(cfg, plannedRuns(cfg), 4).minutes).toBeLessThanOrEqual(60);
  });

  it("compares a record made before the effect check in the way it was counted", async () => {
    const old = structuredClone(await smallReport());
    old.format = 1;
    for (const b of old.stages.flatMap((s) => s.bots)) {
      b.top.forEach((e) => delete e.no_effect);
      b.options = countOptions(
        { jobs: ["warrior", "archer"], abilities: ["brace", "snipe"] },
        b.top,
      );
    }
    old.stages[0]!.bots.forEach((b) => (b.options = b.options.slice(0, 2)));
    const back = parseRecord(formatRecord(old));
    let runs = 0;
    const now = await replayRecord(back, "v1", 2, (e) => (runs = e.runs));
    expect(runs).toBe(old.stages.flatMap((s) => s.bots.flatMap((b) => b.top)).length * 4);
    expect(now).toEqual(old);
    expect(formatComparison(compareReports(back, now))).toContain("before the effect check");
    expect(() => parseRecord(JSON.stringify({ ...old, format: 3 }))).toThrow(/not a record/);
  }, 120_000);
});

describe("diversity check (#117) and its record (#118)", () => {
  it("reports every stage and bot, the same for any number of workers", async () => {
    const r = await smallReport();
    expect(await runDiversity(smallConfig(), "v1", 2)).toEqual(r);
    const text = formatDiversity(r);
    for (const s of ["first", "more"]) {
      for (const b of [BotKind.Reactive, BotKind.GatherMixGoddess]) {
        expect(text).toContain(`-- ${s} / ${b}: top 2`);
      }
    }
    for (const g of r.growth) {
      for (const set of g.sets) {
        expect(set.map((p) => p.stage)).toEqual(["first", "more"]);
        expect(set[1]!.p50_grew).toBe(set[1]!.score_p50 > set[0]!.score_p50);
      }
    }
  }, 120_000);

  it("does not start when the estimate is over the budget", async () => {
    let started = false;
    const cfg = smallConfig({ run_ms: 60_000_000 });
    await expect(
      runDiversity(cfg, "", 1, () => {
        started = true;
      }),
    ).rejects.toThrow(/not started: 52 runs .* about 52000 minutes, over the budget of 60/);
    expect(started).toBe(false);
  });

  it("reads a written record back and compares to all zeros on the same code", async () => {
    const r = await smallReport();
    const back = parseRecord(formatRecord(r));
    expect(back).toEqual(r);

    const now = await replayRecord(back, "v2", 2);
    expect({ ...now, versions: r.versions }).toEqual(r);
    const diff = compareReports(back, now);
    const { versions, ...rest } = diff;
    const numbers = JSON.stringify(rest).match(/:-?\d+|[[,]-?\d+/g)!;
    expect(numbers.length).toBeGreaterThan(50);
    expect(numbers.every((n) => /^[:[,]0$/.test(n))).toBe(true);
    expect(versions.now.code).toBe("v2");
    expect(formatComparison(diff)).toMatch(/code +v1 +v2 +DIFFERENT/);
    // Two runs without -code-version are not known to be the same code.
    const unnamed = structuredClone(diff);
    unnamed.versions.record.code = unnamed.versions.now.code = "";
    expect(formatComparison(unnamed)).toMatch(/code +- +- +UNKNOWN/);

    // The length of the runs is in the record, in the tables, and in the growth (#135).
    const sets = r.stages[0]!.bots[0]!.top[0]!.sets;
    expect(sets.every((x) => x.length_p50! >= x.length_p10! && x.length_p10! > 0)).toBe(true);
    expect(r.growth[0]!.sets[0][0]!.length_p50).toBeGreaterThan(0);
    // A record made before it was kept is read, and shows no difference in it.
    const before = structuredClone(back);
    for (const x of before.stages.flatMap((s) =>
      s.bots.flatMap((b) => b.top.flatMap((e) => e.sets)),
    )) {
      delete x.length_p50;
      delete x.length_p10;
    }
    const noLength = compareReports(before, now);
    expect(noLength.stages[0]!.bots[0]!.top[0]!.sets[0]).not.toHaveProperty("length_p50");
    expect(formatComparison(noLength)).not.toMatch(/NaN|undefined/);

    // A changed number shows up as now - record.
    const older = structuredClone(back);
    older.stages[0]!.bots[0]!.top[0]!.sets[1].score_p50 -= 7;
    expect(compareReports(older, now).stages[0]!.bots[0]!.top[0]!.sets[1].score_p50).toBe(7);
  }, 120_000);
});

describe("elements added since the record (#118)", () => {
  const abilities = defaultContent().abilities as Ability[];
  const original = abilities.length;
  afterEach(() => {
    abilities.length = original;
  });

  it("plays only loadouts with the new ability and gives the replacement check", async () => {
    const cfg = smallConfig({
      stages: [{ name: "all", unlocked: { jobs: ["warrior", "archer"] } }],
      bots: [BotKind.Reactive],
      candidates: 14,
      confirm: [
        { seed_start: 1, seed_count: 1 },
        { seed_start: 101, seed_count: 1 },
      ],
    });
    const record = await runDiversity(cfg, "v1", 1);
    await expect(checkAddition(record, "v1", 1)).rejects.toThrow(/missing from the record/);

    // Worker threads load their own tables, so this must stay on one thread.
    abilities.push({
      name: "test_guard",
      effects: [{ kind: EffectKind.DamageTaken, cond: 0, tag: 0, amount: 90, radius: 0, ticks: 0 }],
    });
    let runs = 0;
    const a = await checkAddition(record, "v2", 1, (e) => {
      runs = e.runs;
    });
    const stage = a.stages[0]!;
    expect(stage.added).toEqual([{ kind: "ability", name: "test_guard" }]);
    expect(stage.candidates).toBeGreaterThan(0);
    expect(stage.candidates).toBeLessThan(cfg.candidates);
    for (const e of stage.bots[0]!.top) {
      expect(e.abilities.some((x) => x.ability === "test_guard")).toBe(true);
    }
    expect(stage.bots[0]!.recorded).toEqual(record.stages[0]!.bots[0]!.top);

    // One replacement row per ability the record knew, and pairs only where it was used.
    expect(a.replacements.map((r) => r.existing)).toEqual(
      defaultSetup().unlocked.abilities.slice(0, -1),
    );
    const tried = a.replacements.reduce((n, r) => n + r.pairs + r.unused + r.no_effect, 0);
    expect(tried).toBeGreaterThan(0);
    const held = record.stages[0]!.bots[0]!.top.map(
      (e) => new Set(e.abilities.map((x) => x.ability)).size,
    );
    expect(tried).toBe(held.reduce((x, y) => x + y, 0));
    for (const r of a.replacements) {
      expect(r.better + r.equal + r.worse).toBe(r.pairs);
      expect(r.never_worse).toBe(r.pairs > 0 && r.worse === 0);
    }
    // New candidates, their confirm runs and effect check (two abilities each), the
    // recorded loadouts once, and the swaps with the loadout that has neither ability.
    expect(runs).toBe(
      stage.candidates + (2 + 2) * Math.min(2, stage.candidates) + held.length + 2 * tried,
    );
    expect(a.versions.now.tables).not.toBe(a.versions.record.tables);
    expect(formatAddition(a)).toContain("added ability test_guard");
    expect(formatAddition(a)).not.toContain("not comparable");
    const older = structuredClone(a);
    older.versions.record.rules--;
    expect(formatAddition(older)).toContain("not comparable");
    const retuned = structuredClone(a);
    retuned.versions.content_changed.push("all");
    expect(formatAddition(retuned)).toContain("not comparable");
    expect(await checkAddition(record, "v2", 1)).toEqual(a);
  }, 120_000);

  it("does not compare a replacement whose ability had no effect (#223)", async () => {
    const cfg = smallConfig({
      stages: [{ name: "all", unlocked: { jobs: ["warrior", "archer"], abilities: ["charge"] } }],
      bots: [BotKind.Reactive],
      candidates: 2,
      top: 1,
      confirm: [
        { seed_start: 1, seed_count: 1 },
        { seed_start: 101, seed_count: 1 },
      ],
    });
    const record = await runDiversity(cfg, "v1", 1);
    const jobs = ["warrior", "archer"];
    record.config.stages[0]!.unlocked = { jobs, abilities: ["charge", "brace"] };
    const bot = record.stages[0]!.bots[0]!;
    const entry = bot.top[0]!;
    const replace = async (squad_jobs: string[]) => {
      const abilities = [{ job: "warrior", ability: "charge" }];
      bot.top = [{ ...entry, squad_jobs, abilities }];
      const { replacements } = await checkAddition(record, "v1", 1);
      expect(replacements).toHaveLength(1);
      return replacements[0]!;
    };
    // Squad 1 stays at the guild, where charge does nothing; squad 2 attacks.
    const home = await replace(["warrior", "archer", "archer", "archer"]);
    expect(home).toMatchObject({ added: "brace", existing: "charge" });
    expect(home).toMatchObject({ pairs: 0, unused: 0, no_effect: 1, never_worse: false });
    const away = await replace(["archer", "warrior", "archer", "archer"]);
    expect(away).toMatchObject({ pairs: 1, unused: 0, no_effect: 0 });
  }, 60_000);

  it("replaces a job in squads, start, and abilities, and leaves the old one unlocked", () => {
    const s = replaceElement(defaultSetup(), "job", "warrior", "knight");
    expect(s.squad_jobs).toEqual(["knight", "archer", "mage", "priest"]);
    expect(s.start.map((m) => m.job)).toEqual(["knight", "archer"]);
    expect(s.abilities).toContainEqual({ job: "knight", ability: "brace" });
    expect(s.unlocked.jobs).toContain("warrior");
    expect(s.unlocked.jobs).toContain("knight");
  });
});

describe("sim diversity CLI", () => {
  const run = async (args: string[]) => {
    let out = "";
    let err = "";
    const code = await runCli(["diversity", ...args], {
      stdout: (s) => (out += s),
      stderr: (s) => (err += s),
    });
    return { code, out, err };
  };

  it("wants exactly one mode and stops before running when over the budget", async () => {
    expect((await run([])).code).toBe(2);
    expect((await run(["-config", "a", "-compare", "b"])).code).toBe(2);
    expect((await run(["-compare", "a", "-record", "b"])).code).toBe(2);
    expect((await run(["-config", "a", "-nope", "b"])).code).toBe(2);
    // A place that cannot be written is found before the runs, not after them.
    // The last is a folder. One worker is over the budget, so no runs start here in any case.
    for (const path of ["no/such/dir/r.json", "README.md/r.json", "packages/batch/records"]) {
      const lost = await run(["-config", CONFIG_PATH, "-record", path, "-workers", "1"]);
      expect(lost.code).toBe(1);
      expect(lost.err).toContain(path);
      expect(lost.err).not.toMatch(/ runs/);
    }
    // A good path passes, and nothing is left there when the runs do not start.
    const good = "packages/batch/records/not-written.json";
    expect((await run(["-config", CONFIG_PATH, "-record", good, "-workers", "1"])).err).toMatch(
      /over the budget/,
    );
    expect(existsSync(good)).toBe(false);
    // One worker cannot finish the repository's config in its hour.
    const over = await run(["-config", CONFIG_PATH, "-workers", "1"]);
    expect(over.code).toBe(1);
    expect(over.out).toBe("");
    expect(over.err).toMatch(/not started: \d+ runs .* over the budget of 60/);
  });
});
