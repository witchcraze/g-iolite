import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  EffectKind,
  defaultContent,
  defaultSetup,
  firstStateSetup,
  validateSetup,
  type Ability,
} from "@g-iolite/core";
import { BotKind } from "@g-iolite/bots";
import {
  checkAddition,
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
} from "../src/index.js";
import { stageCandidates, stageSetup, withLoadout } from "../src/diversity.js";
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
    ).rejects.toThrow(/not started: 44 runs .* about 44000 minutes, over the budget of 60/);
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
    const tried = a.replacements.reduce((n, r) => n + r.pairs + r.unused, 0);
    expect(tried).toBeGreaterThan(0);
    const held = record.stages[0]!.bots[0]!.top.map(
      (e) => new Set(e.abilities.map((x) => x.ability)).size,
    );
    expect(tried).toBe(held.reduce((x, y) => x + y, 0));
    for (const r of a.replacements) {
      expect(r.better + r.equal + r.worse).toBe(r.pairs);
      expect(r.never_worse).toBe(r.pairs > 0 && r.worse === 0);
    }
    // New candidates, their confirm runs, the recorded loadouts once, and the swaps.
    expect(runs).toBe(stage.candidates + 2 * Math.min(2, stage.candidates) + held.length + tried);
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
