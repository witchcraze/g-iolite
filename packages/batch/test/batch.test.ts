import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TICKS_PER_MINUTE, defaultSetup, firstStateSetup, moreSquadsSetup } from "@g-iolite/core";
import { BOT_KINDS, BotKind } from "@g-iolite/bots";
import {
  buildBreakdown,
  execute,
  executeSync,
  formatBreakdown,
  formatJudgment,
  formatStage1Judgment,
  judge,
  judgeStage1,
  longestGap,
  parseConfigJson,
  play,
  purchaseTicks,
  runCli,
  summarize,
  formatTable,
  runMemorization,
  searchFixed,
  type BatchConfig,
} from "../src/index.js";

describe("@g-iolite/batch", () => {
  it("keeps the unlock step configs equal to the built-in setups (#143)", () => {
    const setupOf = (name: string): unknown =>
      parseConfigJson(readFileSync(new URL(`../configs/${name}`, import.meta.url), "utf8")).setup;
    expect(setupOf("first-state.json")).toEqual(firstStateSetup());
    for (const n of [2, 3, 4]) {
      expect(setupOf(`squads-${n}.json`)).toEqual(moreSquadsSetup(n));
    }
  });

  it("counts early falls and enemies at each minute, and sums them apart from the bot summary (#122)", () => {
    const { run } = play(BotKind.ApprenticeAll, firstStateSetup(), 3, 1);
    expect(run.downs_first_3min).toBeGreaterThan(0);
    expect(run.downs_first_3min).toBeLessThanOrEqual(run.result.record.downs);
    expect(run.enemies_per_minute.length).toBe(
      Math.trunc((run.result.end_tick - 1) / TICKS_PER_MINUTE),
    );
    expect(run.enemies_per_minute.every((n) => n > 0)).toBe(true);
    const cfg: BatchConfig = {
      bots: [BotKind.ApprenticeAll],
      seed_start: 3,
      seed_count: 1,
      bot_seed: 1,
    };
    const sum = summarize({ config: cfg, code_version: "" }, [run]);
    expect(Object.keys(sum.bots[0]!)).not.toContain("downs_first_3min");
    expect(sum.growth[0]!.downs_first_3min.p50).toBe(run.downs_first_3min);
    expect(sum.growth[0]!.enemies_per_minute.p50).toEqual(run.enemies_per_minute);
    expect(sum.growth[0]!.enemies_per_minute.n.every((n) => n === 1)).toBe(true);
    const table = formatTable(sum);
    expect(table).toMatch(/downs <3:00/);
    expect(table).toContain(`enemies at 1:00..${run.enemies_per_minute.length}:00 median`);
  });

  it("counts no falls after 3:00 as early falls (#122)", () => {
    // Nobody falls before the first enemies arrive, so with enemies that only
    // start after 3:00 every fall is late.
    const setup = {
      ...firstStateSetup(),
      tuning: { ...firstStateSetup().tuning, first_window_start: 4 * TICKS_PER_MINUTE },
    };
    const { run } = play(BotKind.ApprenticeAll, setup, 3, 1);
    expect(run.result.record.downs).toBeGreaterThan(0);
    expect(run.downs_first_3min).toBe(0);
  });

  it("finds the longest stretch without a reward (#133)", () => {
    expect(longestGap([], 50)).toBe(50);
    expect(longestGap([30, 10], 35)).toBe(20);
    expect(longestGap([10], 50)).toBe(40);

    const { run } = play(BotKind.RaidOnce, firstStateSetup(), 1, 1);
    const rec = run.result.record;
    expect(run.purchase_ticks.length).toBe(rec.loot_spent.reduce((n, s) => n + s.count, 0));
    expect(run.attack_per_minute.length).toBe(
      Math.trunc((run.result.end_tick - 1) / TICKS_PER_MINUTE) + 1,
    );
    expect(run.longest_quiet).toBeLessThanOrEqual(run.longest_milestone_gap);
    const marks = [rec.nests_destroyed[0]!.tick, ...rec.depth_ticks];
    expect(run.longest_milestone_gap).toBe(longestGap(marks, run.result.end_tick));

    // A refused purchase is not a reward. index counts within one tick.
    const cmds = [
      { tick: 5, type: "move", squad: 1, point: { x: 0, y: 0 } },
      { tick: 5, type: "buy", squad: 1, node: "upgrade" },
      { tick: 5, type: "buy", squad: 2, node: "upgrade" },
      { tick: 9, type: "buy", squad: 1, node: "upgrade" },
      { tick: 9, type: "buy", squad: 1, node: "upgrade" },
    ] as const;
    const refusing = (rejected: { tick: number; index: number }[]) =>
      purchaseTicks(cmds, { ...run.result, record: { ...rec, rejected } } as never);
    expect(refusing([])).toEqual([5, 5, 9, 9]);
    expect(refusing([{ tick: 5, index: 1 }])).toEqual([5, 9, 9]);
    expect(
      refusing([
        { tick: 5, index: 1 },
        { tick: 5, index: 2 },
        { tick: 9, index: 1 },
      ]),
    ).toEqual([9]);

    const cfg: BatchConfig = {
      bots: [BotKind.RaidOnce],
      seed_start: 1,
      seed_count: 1,
      bot_seed: 1,
    };
    const sum = summarize({ config: cfg, code_version: "" }, [run]);
    expect(Object.keys(sum.bots[0]!)).not.toContain("longest_quiet");
    expect(sum.growth[0]!.longest_quiet.p50).toBe(run.longest_quiet);
    expect(sum.growth[0]!.attack_per_minute.p50).toEqual(run.attack_per_minute);
    expect(sum.growth[0]!.purchase_interval.n).toBe(
      Math.max(0, run.purchase_ticks.filter((t) => t >= TICKS_PER_MINUTE).length - 1),
    );
    expect(formatTable(sum)).toMatch(/longest quiet/);
  });

  it("rejects unknown fields in config JSON", () => {
    expect(() =>
      parseConfigJson(
        JSON.stringify({
          bots: ["gather"],
          seed_start: 1,
          seed_count: 1,
          bot_seed: 1,
          extra: true,
        }),
      ),
    ).toThrow(/unknown field/);
  });

  it("produces identical runs with workers=1 and workers=2 (worker_threads)", async () => {
    const cfg: BatchConfig = {
      bots: [BotKind.Gather, BotKind.Reactive],
      seed_start: 1,
      seed_count: 4,
      bot_seed: 1,
    };
    const serial = executeSync(cfg);
    const parallel = await execute(cfg, 2);
    expect(parallel).toEqual(serial);
  }, 60_000);

  it("searchFixed is deterministic across worker counts", async () => {
    const cfg = {
      unlocked: defaultSetup().unlocked,
      train_seed_start: 100001,
      train_seed_count: 2,
      search_seed: 1,
      budget: 6,
    };
    const r1 = await searchFixed(cfg, 1);
    const r2 = await searchFixed(cfg, 2);
    expect(r2).toEqual(r1);
    expect(r1.evaluated).toBe(6);
  }, 60_000);

  it("computes breakdown, two-bot judge, memorization, and stage1 judgment", async () => {
    const cfg: BatchConfig = {
      bots: [...BOT_KINDS],
      seed_start: 1,
      seed_count: 2,
      bot_seed: 1,
    };
    const runs = await execute(cfg, 2);
    const j2 = judge(cfg, runs);
    expect(formatJudgment(j2)).toContain("judgment (#20 and #21");

    const memo = await runMemorization(
      {
        source_seed_start: 200001,
        source_seed_count: 2,
        bot_seed: 1,
        search_seed: 1,
        per_seed_budget: 0,
      },
      2,
    );
    expect(memo.replay_pairs).toBe(2);

    const s1 = judgeStage1(cfg, runs, memo);
    expect(s1.bot_metrics.length).toBe(7);
    expect(formatStage1Judgment(s1)).toContain("stage 1 judgment (#22):");

    const { run } = play(BotKind.Reactive, defaultSetup(), 1, 1);
    const bd = buildBreakdown(run);
    expect(bd.score.total).toBe(run.result.score);
    expect(formatBreakdown(bd)).toContain("commands per minute");
  }, 60_000);

  it("CLI runs single run with --breakdown and batch with -workers", async () => {
    let out = "";
    let err = "";
    const code1 = await runCli(["-seed", "1", "-bot", "gather", "-breakdown"], {
      stdout: (s) => {
        out += s;
      },
      stderr: (s) => {
        err += s;
      },
    });
    expect(code1).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("run: bot=gather seed=1");

    let out2 = "";
    let err2 = "";
    const code2 = await runCli(
      [
        "batch",
        "--bots",
        "gather,reactive",
        "--seed-start",
        "1",
        "--seeds",
        "2",
        "--workers",
        "2",
        "--judge",
      ],
      {
        stdout: (s) => {
          out2 += s;
        },
        stderr: (s) => {
          err2 += s;
        },
      },
    );
    expect(code2).toBe(0);
    expect(err2).toBe("");
    expect(out2).toContain("judgment (#20 and #21");
  }, 60_000);

  it("CLI rejects conflicting/unknown flags and handles -- end-of-flags with exit code 2", async () => {
    const run = async (args: string[]) => {
      let err = "";
      const code = await runCli(args, {
        stdout: () => {},
        stderr: (s) => {
          err += s;
        },
      });
      return { code, err };
    };

    expect((await run(["batch", "-config", "a.json", "-bots", "gather"])).code).toBe(2);
    expect((await run(["-bot", "gather", "-inputs", "x.json"])).code).toBe(2);
    expect((await run(["--unknown-flag", "1"])).code).toBe(2);
    expect((await run(["-seed", "not-an-int"])).code).toBe(2);
    expect((await run(["--", "extra-arg"])).code).toBe(2);
  });
});
