import { isDeepStrictEqual } from "node:util";
import { FORMAT_VERSION, RUN_TICKS, TICKS_PER_MINUTE } from "@g-iolite/core";
import type { BotKindValue } from "@g-iolite/bots";
import { botSeedStr, parseConfigJson, type Header, type Run } from "./batch.js";
import { clock, distOf, formatColumns, summarize, type Dist } from "./summary.js";

/** A complete cohort of ordinary batch -runs output, not an experiment's private event log. */
export interface BalanceInput {
  header: Header;
  runs: Run[];
}

function fail(message: string): never {
  throw new Error(`balance: ${message}`);
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("expected an object");
  }
  return value as Record<string, unknown>;
}

function integer(value: unknown, min = 0): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}

function numbers(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((v) => integer(v));
}

/** Validate the fields used by this report, the complete seed × bot grid, and terminal semantics.
 * This is not a replay verifier or a proof that a user-supplied code_version is genuine.
 */
export function parseBalanceRuns(raw: string): BalanceInput {
  const lines = raw.trim().split(/\r?\n/);
  const first = object(JSON.parse(lines[0]!));
  const h = object(first.header);
  if (
    first.type !== "header" ||
    typeof h.code_version !== "string" ||
    !/^[a-f0-9]{40}$/.test(h.code_version)
  ) {
    fail("expected batch header with full commit SHA (-code-version)");
  }
  const config = parseConfigJson(JSON.stringify(h.config));
  const header: Header = { config, code_version: h.code_version };
  if (lines.length !== 1 + config.seed_count * config.bots.length) {
    fail("incomplete or extra batch rows");
  }
  const indexed = new Map<string, Run>();
  const contentBySetup = new Map<"setup" | "fixed_setup", string | null>();
  for (const [index, line] of lines.slice(1).entries()) {
    const row = object(JSON.parse(line));
    const r = object(row.result);
    const invalid = (): never => fail(`invalid run on line ${index + 2}`);
    const bot = row.bot as BotKindValue;
    if (
      row.type !== "run" ||
      !config.bots.includes(bot) ||
      !integer(row.seed, config.seed_start) ||
      row.seed >= config.seed_start + config.seed_count ||
      r.seed !== row.seed ||
      r.format_version !== FORMAT_VERSION ||
      typeof r.won !== "boolean" ||
      !integer(r.end_tick) ||
      r.end_tick > RUN_TICKS ||
      (r.won ? r.end_tick !== RUN_TICKS || r.fell_tick !== -1 : r.fell_tick !== r.end_tick) ||
      typeof r.hash !== "string" ||
      !/^[a-f0-9]{16}$/.test(r.hash) ||
      (r.content_hash !== undefined &&
        (typeof r.content_hash !== "string" || !/^[a-f0-9]{16}$/.test(r.content_hash)))
    ) {
      invalid();
    }
    const expectedSeed =
      bot === "fixed" && (config.fixed_setup !== undefined || config.fixed_script !== undefined)
        ? "0"
        : botSeedStr(config.bot_seed, bot);
    if (
      row.bot_seed !== expectedSeed ||
      !integer(r.score) ||
      !integer(r.depth, 1) ||
      !integer(r.apex_kills) ||
      !integer(r.nests_destroyed) ||
      !integer(r.adventurers) ||
      !numbers(row.commands_per_minute) ||
      !integer(row.max_commands_per_minute) ||
      !integer(row.cap_rejections) ||
      !integer(row.attack_per_second_at_12, -1) ||
      !integer(row.downs_first_3min) ||
      !numbers(row.enemies_per_minute) ||
      !numbers(row.attack_per_minute) ||
      !numbers(row.purchase_ticks) ||
      !integer(row.longest_quiet) ||
      !integer(row.longest_milestone_gap)
    ) {
      invalid();
    }
    const run = row as unknown as Run;
    const end = run.result.end_tick;
    if (
      // A loss at the exact minute has a View before the lethal step; the
      // time-limit win instead stops before stepping at RUN_TICKS.
      run.attack_per_minute.length !==
        Math.trunc((end - (run.result.won ? 1 : 0)) / TICKS_PER_MINUTE) + 1 ||
      run.enemies_per_minute.length !== run.attack_per_minute.length - 1 ||
      run.commands_per_minute.length !== run.attack_per_minute.length ||
      run.max_commands_per_minute !==
        run.commands_per_minute.reduce((max, n) => Math.max(max, n), 0) ||
      run.longest_quiet > end ||
      run.longest_milestone_gap > end ||
      run.longest_quiet > run.longest_milestone_gap ||
      run.purchase_ticks.some((t, i) => t > end || (i > 0 && t < run.purchase_ticks[i - 1]!))
    ) {
      invalid();
    }
    // The ordinary bots share runSetup(config); only an explicitly different
    // fixed_setup may have a separate content hash. The optional hash may be
    // absent throughout an old cohort, but cannot be mixed with present hashes.
    // This detects mixed rows, not a wholly mislabeled file or forged hash.
    const group = bot === "fixed" && config.fixed_setup !== undefined ? "fixed_setup" : "setup";
    const content = run.result.content_hash ?? null;
    if (contentBySetup.has(group) && contentBySetup.get(group) !== content) {
      fail(`mixed content hash in ${group} on line ${index + 2}`);
    }
    contentBySetup.set(group, content);
    const key = `${row.seed}:${bot}`;
    if (indexed.has(key)) {
      fail(`duplicate run ${key}`);
    }
    indexed.set(key, run);
  }
  // Canonical order even when the raw file was reordered.
  const runs: Run[] = [];
  for (let i = 0; i < config.seed_count; i++) {
    for (const bot of config.bots) {
      const key = `${config.seed_start + i}:${bot}`;
      const run = indexed.get(key) ?? fail(`missing run ${key}`);
      runs.push(run);
    }
  }
  return { header, runs };
}

const METRICS = {
  score: (r: Run) => r.result.score,
  length_tick: (r: Run) => r.result.end_tick,
  depth: (r: Run) => r.result.depth,
  hikui_kills: (r: Run) => r.result.apex_kills,
  quiet_tick: (r: Run) => r.longest_quiet,
  max_commands_per_minute: (r: Run) => r.max_commands_per_minute,
} as const;

type Metric = keyof typeof METRICS;
const metricNames = Object.keys(METRICS) as Metric[];
type MetricDistributions = Record<Metric, Dist>;

function metricDistributions(runs: readonly Run[]): MetricDistributions {
  return Object.fromEntries(
    metricNames.map((m) => [m, distOf(runs.map(METRICS[m]))]),
  ) as MetricDistributions;
}

function example(run: Run) {
  return {
    seed: run.seed,
    bot_seed: run.bot_seed,
    score: run.result.score,
    end_tick: run.result.end_tick,
    won: run.result.won,
    depth: run.result.depth,
    hash: run.result.hash,
  };
}

/** Actual nearest-rank score example, not a synthetic run with independently selected medians. */
function scoreExamples(runs: readonly Run[]) {
  const sorted = [...runs].sort((a, b) => a.result.score - b.result.score || a.seed - b.seed);
  return {
    low: example(sorted[0]!),
    median: example(sorted[Math.ceil(sorted.length / 2) - 1]!),
    high: example(sorted[sorted.length - 1]!),
  };
}

function comparePair(left: readonly Run[], right: readonly Run[]) {
  const pairs = left.map((a, i) => {
    const b = right[i]!;
    if (a.seed !== b.seed) {
      fail("internal pairing mismatch");
    }
    return { a, b };
  });
  const differences = Object.fromEntries(
    metricNames.map((m) => {
      const values = pairs.map(({ a, b }) => METRICS[m](b) - METRICS[m](a));
      const up = values.filter((v) => v > 0).length;
      const down = values.filter((v) => v < 0).length;
      return [m, { delta: distOf(values), up, equal: values.length - up - down, down }];
    }),
  ) as Record<Metric, { delta: Dist; up: number; equal: number; down: number }>;
  const sorted = [...pairs].sort(
    (x, y) =>
      x.b.result.score - x.a.result.score - (y.b.result.score - y.a.result.score) ||
      x.a.seed - y.a.seed,
  );
  const sample = ({ a, b }: (typeof pairs)[number]) => ({ left: example(a), right: example(b) });
  return {
    left_bot: left[0]!.bot,
    right_bot: right[0]!.bot,
    pairs: pairs.length,
    differences,
    score_delta_examples: {
      lowest_delta: sample(sorted[0]!),
      highest_delta: sample(sorted[sorted.length - 1]!),
    },
  };
}

function byBot(input: BalanceInput, bot: BotKindValue): Run[] {
  return input.runs.filter((r) => r.bot === bot);
}

function makeCase(input: BalanceInput, reference: BotKindValue) {
  const { header } = input;
  const summary = summarize(header, input.runs);
  return {
    header,
    format_version: FORMAT_VERSION,
    // A missing content_hash is a real absence, not the current build's table hash.
    content_hashes: [...new Set(input.runs.map((r) => r.result.content_hash ?? null))],
    bots: header.config.bots.map((bot, i) => {
      const runs = byBot(input, bot);
      const { won, cap_rejections } = summary.bots[i]!;
      const growth = summary.growth[i]!;
      return {
        bot,
        bot_seed: runs[0]!.bot_seed,
        runs: runs.length,
        won,
        fell: runs.length - won,
        metrics: metricDistributions(runs),
        // Both support counts and distributions are retained; late minutes are
        // conditional on the runs which were still alive, not the full cohort.
        attack_per_minute: growth.attack_per_minute,
        cap_rejections,
        score_examples: scoreExamples(runs),
      };
    }),
    strategy_pairs: header.config.bots
      .filter((bot) => bot !== reference)
      .map((bot) => comparePair(byBot(input, reference), byBot(input, bot))),
  };
}

/** List differing condition fields without misrepresenting multiple changes as a causal test. */
function changedFields(left: unknown, right: unknown, path: string): string[] {
  if (isDeepStrictEqual(left, right)) {
    return [];
  }
  if (
    typeof left === "object" &&
    left !== null &&
    !Array.isArray(left) &&
    typeof right === "object" &&
    right !== null &&
    !Array.isArray(right)
  ) {
    const a = object(left);
    const b = object(right);
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))
      .flatMap((key) => changedFields(a[key], b[key], `${path}.${key}`));
  }
  return [path];
}

export function buildBalanceReport(
  baseline: BalanceInput,
  reference: BotKindValue,
  candidate?: BalanceInput,
) {
  const cfg = baseline.header.config;
  if (!cfg.bots.includes(reference)) {
    fail(`reference bot ${reference} not in batch`);
  }
  if (candidate !== undefined) {
    const other = candidate.header.config;
    if (
      cfg.seed_start !== other.seed_start ||
      cfg.seed_count !== other.seed_count ||
      cfg.bot_seed !== other.bot_seed ||
      cfg.bots.length !== other.bots.length ||
      !cfg.bots.every((bot) => other.bots.includes(bot))
    ) {
      fail(
        "comparison requires identical seed range, bot seed base, and bot set; report cohorts separately",
      );
    }
    for (const bot of cfg.bots) {
      if (byBot(baseline, bot)[0]!.bot_seed !== byBot(candidate, bot)[0]!.bot_seed) {
        fail(`effective bot seed differs for ${bot}`);
      }
    }
  }
  return {
    balance_format: 1,
    reference_bot: reference,
    baseline: makeCase(baseline, reference),
    ...(candidate !== undefined && {
      candidate: makeCase(candidate, reference),
      changed_conditions: changedFields(baseline.header, candidate.header, "header"),
      candidate_pairs: cfg.bots.map((bot) =>
        comparePair(byBot(baseline, bot), byBot(candidate, bot)),
      ),
    }),
    notes: [
      "Descriptive only; not a score of fun, pass/fail, causal attribution, or replay verification.",
      "All six distributions use all runs; length includes successful 15-minute right-censored runs at the time limit (not fall times).",
      "Nearest ranks match batch. Paired deltas are right minus left on each identical run seed; up/down mean numeric direction, not improvement.",
      "Attack/s is the nominal party attack from the pre-terminal minute View; n declines as runs end. It is not effective DPS.",
      "Code version is supplied by batch caller; rules version, source tree, runtime and changed inputs belong in the measurement record.",
      "Strategy examples use derived per-bot seeds. To reproduce, use the original complete config with seed_start set to the example seed and seed_count=1 at the original source.",
    ],
  };
}

export type BalanceReport = ReturnType<typeof buildBalanceReport>;

function metricValue(metric: Metric, value: number): string {
  if (metric === "length_tick" || metric === "quiet_tick") {
    return value < 0 ? `-${clock(-value)}` : clock(value);
  }
  return String(value);
}

type CaseReport = BalanceReport["baseline"];
type PairReport = CaseReport["strategy_pairs"][number];

function distributionText(m: Metric, d: Dist): string {
  return [d.p10, d.p50, d.p90].map((v) => metricValue(m, v)).join("/");
}

function formatPairs(pairs: readonly PairReport[], label: string): string {
  const rows = [["pair (right - left)", "n", ...metricNames, "score +/-/=", "length +/-/="]];
  const examples: string[] = [];
  for (const pair of pairs) {
    const direction = (m: Metric): string => {
      const d = pair.differences[m];
      return `${d.up}/${d.down}/${d.equal}`;
    };
    rows.push([
      `${pair.right_bot} - ${pair.left_bot}`,
      String(pair.pairs),
      ...metricNames.map((m) => distributionText(m, pair.differences[m].delta)),
      direction("score"),
      direction("length_tick"),
    ]);
    const { lowest_delta: lo, highest_delta: hi } = pair.score_delta_examples;
    examples.push(
      `${pair.right_bot} - ${pair.left_bot}: score delta low seed ${lo.left.seed} (${lo.left.score} -> ${lo.right.score}), high seed ${hi.left.seed} (${hi.left.score} -> ${hi.right.score})`,
    );
  }
  return `\n${label} (delta p10/p50/p90; + / - / = count right higher / lower / equal)\n${formatColumns(rows)}${examples.join("\n")}\n`;
}

function formatCase(c: CaseReport, label: string): string {
  const h = c.header;
  const cfg = h.config;
  let out =
    `\n${label}: seeds ${cfg.seed_start}..${cfg.seed_start + cfg.seed_count - 1}, bot seed base ${cfg.bot_seed}, code ${h.code_version}\n` +
    `setup: ${cfg.setup === undefined ? "source default" : JSON.stringify(cfg.setup)}\n` +
    (cfg.fixed_setup !== undefined ? `fixed setup: ${JSON.stringify(cfg.fixed_setup)}\n` : "") +
    (cfg.fixed_script !== undefined ? `fixed script: ${JSON.stringify(cfg.fixed_script)}\n` : "") +
    `result format ${c.format_version}, content hashes ${JSON.stringify(c.content_hashes)}\n`;
  const rows = [["bot", "15:00 retained / n", ...metricNames]];
  for (const b of c.bots) {
    rows.push([
      b.bot,
      `${b.won}/${b.runs}`,
      ...metricNames.map((m) => distributionText(m, b.metrics[m])),
    ]);
  }
  out += "p10/p50/p90 (all n runs, times in mm:ss.t)\n" + formatColumns(rows);
  for (const b of c.bots) {
    const e = b.score_examples;
    const a = b.attack_per_minute;
    out += `${b.bot}: score examples low/median/high seed ${e.low.seed}/${e.median.seed}/${e.high.seed}; cap rejections ${b.cap_rejections}; attack/s minute 0..${a.n.length - 1} median (n) ${a.p50.map((v, i) => `${v}(${a.n[i]})`).join(" ")}\n`;
  }
  return out + formatPairs(c.strategy_pairs, "Strategies within this case");
}

export function formatBalanceReport(r: BalanceReport): string {
  let out =
    "Balance review (descriptive; no automatic acceptance)\n" + formatCase(r.baseline, "Baseline");
  if (r.candidate !== undefined) {
    out += formatCase(r.candidate, "Compared case");
    out += `\nChanged conditions: ${r.changed_conditions!.join(", ") || "none in headers"}\n`;
    out += formatPairs(r.candidate_pairs!, "Same bot across cases");
  }
  return out + "\n" + r.notes.join("\n") + "\n";
}
