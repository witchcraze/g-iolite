import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FORMAT_VERSION,
  RUN_TICKS,
  TICKS_PER_MINUTE,
  firstStateSetup,
  moreSquadsSetup,
} from "@g-iolite/core";
import { BotKind, type BotKindValue } from "@g-iolite/bots";
import {
  botSeedStr,
  executeSync,
  formatRunsJsonl,
  runCli,
  type BatchConfig,
  type Header,
  type Run,
} from "../src/index.js";
import { buildBalanceReport, formatBalanceReport, parseBalanceRuns } from "../src/balance.js";

const code = "a".repeat(40);
const config: BatchConfig = {
  bots: [BotKind.Gather, BotKind.Reactive],
  seed_start: 1,
  seed_count: 3,
  bot_seed: 1,
  setup: firstStateSetup(),
};
const header: Header = { code_version: code, config };

function row(seed: number, bot: BotKindValue, score: number, end: number, won = false): Run {
  const minutes = Math.trunc((end - (won ? 1 : 0)) / TICKS_PER_MINUTE);
  return {
    bot,
    seed,
    bot_seed: botSeedStr(config.bot_seed, bot),
    commands_per_minute: [1, ...Array<number>(minutes).fill(0)],
    max_commands_per_minute: 1,
    cap_rejections: 0,
    attack_per_second_at_12: won ? 100 : -1,
    downs_first_3min: 0,
    enemies_per_minute: Array<number>(minutes).fill(10),
    attack_per_minute: Array<number>(minutes + 1).fill(score + 100),
    purchase_ticks: won ? [] : [end],
    longest_quiet: 10,
    longest_milestone_gap: 20,
    result: {
      seed,
      format_version: FORMAT_VERSION,
      score,
      score_kills: score,
      score_nests: 0,
      score_apex: 0,
      won,
      end_tick: end,
      fell_tick: won ? -1 : end,
      depth: 2,
      apex_kills: 0,
      kills: 1,
      nests_destroyed: 0,
      adventurers: 1,
      loot: 0,
      hash: String(seed).padStart(16, "0"),
      content_hash: "1".repeat(16),
      record: {
        loot_start_centi: 0,
        loot_time_centi: 0,
        loot_kills_centi: 0,
        loot_spent: [],
        nests_destroyed: [],
        guild_fell_tick: won ? -1 : end,
        end_tick: end,
        depth_ticks: [],
        apexes: [],
        commands_accepted: 0,
        rejected: [],
        spawned: 0,
        spawn_decided: 0,
        spawn_windows_without_nest: 0,
        arrivals: 0,
        downs: 0,
      },
    },
  };
}

// Deliberately not sorted: the identical seed pair, not file ordering or a
// difference between independently computed medians, determines each delta.
const runs = [
  row(3, BotKind.Reactive, 10, 100),
  row(1, BotKind.Gather, 10, 100),
  row(2, BotKind.Reactive, 100, RUN_TICKS, true),
  row(3, BotKind.Gather, 100, RUN_TICKS, true),
  row(2, BotKind.Gather, 10, TICKS_PER_MINUTE),
  row(1, BotKind.Reactive, 20, TICKS_PER_MINUTE),
];
const input = () => parseBalanceRuns(formatRunsJsonl(header, runs));

describe("balance review", () => {
  it("uses all run lengths, separately counts survivors, preserves minute support, and pairs by seed", () => {
    const report = buildBalanceReport(input(), BotKind.Gather);
    const gather = report.baseline.bots[0]!;
    expect(gather.metrics.score).toMatchObject({ n: 3, p10: 10, p50: 10, p90: 100 });
    expect(gather.metrics.length_tick).toMatchObject({
      n: 3,
      p10: 100,
      p50: TICKS_PER_MINUTE,
      p90: RUN_TICKS,
    });
    expect([gather.won, gather.fell]).toEqual([1, 2]);
    // The run falling at 1:00 has a pre-lethal View; there is no 15:00 View.
    expect(gather.attack_per_minute.n.slice(0, 3)).toEqual([3, 2, 1]);
    expect(gather.attack_per_minute.n).toHaveLength(15);
    const comparison = report.baseline.strategy_pairs[0]!;
    const delta = comparison.differences.score;
    expect(delta).toMatchObject({
      delta: { n: 3, p10: -90, p50: 10, p90: 90 },
      up: 2,
      equal: 0,
      down: 1,
    });
    expect(comparison.score_delta_examples.lowest_delta.left.seed).toBe(3);
    expect(comparison.score_delta_examples.highest_delta.right.seed).toBe(2);
    expect(gather.score_examples.low.seed).toBe(1);
    expect(gather.score_examples.median.seed).toBe(2);
    const reversed = parseBalanceRuns(formatRunsJsonl(header, [...runs].reverse()));
    expect(buildBalanceReport(reversed, BotKind.Gather)).toEqual(report);
    expect(formatBalanceReport(report)).toContain("descriptive; no automatic acceptance");
    expect(formatBalanceReport(report)).toContain("1/3");
  });

  it("reports candidate conditions and same-bot paired differences independent of bot order", () => {
    const otherConfig = {
      ...config,
      bots: [...config.bots].reverse(),
      setup: {
        ...config.setup!,
        tuning: { ...config.setup!.tuning, start_loot: 20 },
      },
    };
    const candidate = parseBalanceRuns(
      formatRunsJsonl(
        { code_version: "b".repeat(40), config: otherConfig },
        runs.map((r) => ({ ...r, result: { ...r.result, score: r.result.score + r.seed } })),
      ),
    );
    const report = buildBalanceReport(input(), BotKind.Reactive, candidate);
    expect(report.changed_conditions).toEqual([
      "header.code_version",
      "header.config.bots",
      "header.config.setup.tuning.start_loot",
    ]);
    for (const pair of report.candidate_pairs!) {
      expect(pair.left_bot).toBe(pair.right_bot);
      expect(pair.differences.score.delta).toMatchObject({ n: 3, p10: 1, p50: 2, p90: 3 });
    }
    expect(formatBalanceReport(report)).toContain("Same bot across cases");
  });

  it("rejects missing, duplicated, foreign, mislabeled and unfinished rows, instead of comparing unequal cohorts", () => {
    expect(() => parseBalanceRuns(formatRunsJsonl(header, runs.slice(1)))).toThrow(/incomplete/);
    expect(() => parseBalanceRuns(formatRunsJsonl(header, [...runs.slice(1), runs[1]!]))).toThrow(
      /duplicate/,
    );
    const first = runs[0]!;
    const rest = runs.slice(1);
    for (const bad of [
      { ...first, seed: 4 },
      { ...first, bot_seed: "0" },
      { ...first, result: { ...first.result, seed: 1 } },
      { ...first, result: { ...first.result, end_tick: -1 } },
      { ...first, result: { ...first.result, won: true } },
      { ...first, attack_per_minute: [] },
      { ...first, max_commands_per_minute: 3 },
      { ...first, longest_quiet: Number.NaN },
    ]) {
      expect(() => parseBalanceRuns(formatRunsJsonl(header, [bad, ...rest]))).toThrow(
        /invalid run/,
      );
    }
    expect(() => parseBalanceRuns(formatRunsJsonl({ ...header, code_version: "" }, runs))).toThrow(
      /commit SHA/,
    );
    expect(() => buildBalanceReport(input(), BotKind.SkilledMix)).toThrow(/reference bot/);
    const other = input();
    for (const mismatched of [
      { ...config, seed_start: 101 },
      { ...config, seed_count: 2 },
      { ...config, bot_seed: 2 },
      { ...config, bots: [BotKind.Gather] },
    ]) {
      expect(() =>
        buildBalanceReport(input(), BotKind.Gather, {
          ...other,
          header: { ...other.header, config: mismatched },
        }),
      ).toThrow(/identical seed range/);
    }
  });

  it("rejects real rows mixed from different preparations even when seed and bot match", () => {
    const selected = {
      ...config,
      seed_start: 84,
      seed_count: 2,
      bots: [BotKind.Gather, BotKind.ApprenticeAll],
    };
    const original = executeSync(selected);
    const foreign = executeSync({ ...selected, setup: moreSquadsSetup(2) });
    const h = { code_version: code, config: selected };
    expect(original[1]!.result.content_hash).toBeDefined();
    expect(original[1]!.result.content_hash).not.toBe(foreign[1]!.result.content_hash);
    expect(original[1]!.result.score).not.toBe(foreign[1]!.result.score);
    expect(parseBalanceRuns(formatRunsJsonl(h, original)).runs).toHaveLength(4);
    // One wrong row, and all rows of one bot, are both invalid in a shared setup.
    expect(() =>
      parseBalanceRuns(
        formatRunsJsonl(
          h,
          original.map((r, i) => (i === 1 ? foreign[i]! : r)),
        ),
      ),
    ).toThrow(/mixed content hash/);
    expect(() =>
      parseBalanceRuns(
        formatRunsJsonl(
          h,
          original.map((r, i) => (r.bot === BotKind.ApprenticeAll ? foreign[i]! : r)),
        ),
      ),
    ).toThrow(/mixed content hash/);
    const withoutHash = { ...original[1]!.result };
    delete withoutHash.content_hash;
    expect(() =>
      parseBalanceRuns(
        formatRunsJsonl(
          h,
          original.map((r, i) => (i === 1 ? { ...r, result: withoutHash } : r)),
        ),
      ),
    ).toThrow(/mixed content hash/);
    // Legacy rows may all lack the optional hash; do not synthesize one.
    const legacy = original.map((r) => {
      const result = { ...r.result };
      delete result.content_hash;
      return { ...r, result };
    });
    expect(
      buildBalanceReport(parseBalanceRuns(formatRunsJsonl(h, legacy)), BotKind.Gather).baseline
        .content_hashes,
    ).toEqual([null]);
  });

  it("permits an explicit fixed setup as a separate content group, but not mixed hashes within it", () => {
    const selected = {
      ...config,
      seed_count: 2,
      bots: [BotKind.Gather, BotKind.Fixed],
      fixed_setup: moreSquadsSetup(2),
    };
    const h = { code_version: code, config: selected };
    const real = executeSync(selected);
    expect(real[0]!.result.content_hash).toBeDefined();
    expect(real[1]!.result.content_hash).toBeDefined();
    expect(real[0]!.result.content_hash).not.toBe(real[1]!.result.content_hash);
    expect(parseBalanceRuns(formatRunsJsonl(h, real)).runs).toHaveLength(4);
    const mixed = real.map((r, i) =>
      i === 3 ? { ...r, result: { ...r.result, content_hash: real[0]!.result.content_hash } } : r,
    );
    expect(() => parseBalanceRuns(formatRunsJsonl(h, mixed))).toThrow(/mixed content hash/);
  });

  it("runs through the ordinary batch and balance CLI, replays a real representative, and does not overwrite raw data", async () => {
    const dir = mkdtempSync(join(tmpdir(), "iolite-balance-"));
    const cfgPath = join(dir, "config.json");
    const rawPath = join(dir, "runs.jsonl");
    const outPath = join(dir, "report.json");
    const selected = { ...config, seed_count: 2 };
    let stdout = "";
    let stderr = "";
    const io = {
      stdout: (s: string) => {
        stdout += s;
      },
      stderr: (s: string) => {
        stderr += s;
      },
    };
    try {
      writeFileSync(cfgPath, JSON.stringify(selected));
      expect(
        await runCli(
          ["batch", "-config", cfgPath, "-runs", rawPath, "-code-version", code, "-workers", "1"],
          io,
        ),
      ).toBe(0);
      const raw = readFileSync(rawPath, "utf8");
      const args = ["balance", "-runs", rawPath, "-reference", "gather", "-out", outPath];
      expect(await runCli(args, io)).toBe(0);
      const first = readFileSync(outPath, "utf8");
      expect(await runCli(args, io)).toBe(0);
      expect(readFileSync(outPath, "utf8")).toBe(first);
      const result = buildBalanceReport(parseBalanceRuns(raw), BotKind.Gather);
      expect(JSON.parse(first)).toEqual(result);
      const example = result.baseline.bots[0]!.score_examples.high;
      writeFileSync(
        cfgPath,
        JSON.stringify({ ...selected, seed_start: example.seed, seed_count: 1 }),
      );
      const replayPath = join(dir, "replay.jsonl");
      expect(
        await runCli(
          [
            "batch",
            "-config",
            cfgPath,
            "-runs",
            replayPath,
            "-code-version",
            code,
            "-workers",
            "1",
          ],
          io,
        ),
      ).toBe(0);
      const replay = parseBalanceRuns(readFileSync(replayPath, "utf8")).runs[0]!;
      expect(replay.result.hash).toBe(example.hash);
      expect(replay.result.end_tick).toBe(example.end_tick);
      expect(replay.result.score).toBe(example.score);
      expect(stdout).toContain("score examples");
      expect(
        await runCli(["balance", "-runs", rawPath, "-reference", "gather", "-out", rawPath], io),
      ).toBe(2);
      expect(readFileSync(rawPath, "utf8")).toBe(raw);
      expect(stderr).toContain("-out must not be a raw input file");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
