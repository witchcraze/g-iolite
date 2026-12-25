#!/usr/bin/env node
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve as resolvePath } from "node:path";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { defaultSetup, runSim, type Command } from "@g-iolite/core";
import { BOT_KINDS, type BotKindValue } from "@g-iolite/bots";
import {
  execute,
  fixedRunSetup,
  formatRunsJsonl,
  marshalRun,
  parseConfigJson,
  play,
  runSetup,
  validateBatchConfig,
  type BatchConfig,
  type Header,
} from "./batch.js";
import { breakdownFromResult, buildBreakdown, formatBreakdown } from "./breakdown.js";
import { buildBalanceReport, formatBalanceReport, parseBalanceRuns } from "./balance.js";
import {
  parseDiversityConfig,
  runDiversity,
  type DiversityReport,
  type Estimate,
} from "./diversity.js";
import {
  checkAddition,
  compareReports,
  formatRecord,
  parseRecord,
  replayRecord,
} from "./diversityRecord.js";
import { formatAddition, formatComparison, formatDiversity } from "./diversityReport.js";
import { formatJudgment, judge } from "./judge.js";
import { formatPace, parsePaceConfig, runPace } from "./pace.js";
import { conditionDiff, runMemorization, searchFixed, type SearchResult } from "./search.js";
import { formatStage1Judgment, judgeStage1 } from "./stage1.js";
import { formatSummaryJson, formatTable, summarize } from "./summary.js";
import { verifyReplay } from "./replay.js";

interface ParsedFlags {
  values: Map<string, string>;
  booleans: Set<string>;
  positional: string[];
}

function parseFlags(args: readonly string[], boolFlags: ReadonlySet<string>): ParsedFlags {
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      positional.push(arg);
      continue;
    }
    const stripped = arg.startsWith("--") ? arg.slice(2) : arg.slice(1);
    const eq = stripped.indexOf("=");
    if (eq >= 0) {
      const name = stripped.slice(0, eq);
      const val = stripped.slice(eq + 1);
      if (boolFlags.has(name)) {
        if (val === "true" || val === "1") {
          booleans.add(name);
        } else if (val === "false" || val === "0") {
          booleans.delete(name);
        } else {
          throw new Error(`invalid boolean value for -${name}: ${val}`);
        }
      } else {
        values.set(name, val);
      }
      continue;
    }
    if (boolFlags.has(stripped)) {
      booleans.add(stripped);
      continue;
    }
    if (i + 1 >= args.length) {
      throw new Error(`flag needs an argument: -${stripped}`);
    }
    values.set(stripped, args[++i]!);
  }
  return { values, booleans, positional };
}

function parseIntFlag(flags: ParsedFlags, name: string, def: number): number {
  const raw = flags.values.get(name);
  if (raw === undefined) {
    return def;
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`invalid integer for -${name}: ${raw}`);
  }
  return n;
}

function defaultWorkers(): number {
  return Math.max(1, availableParallelism());
}

export interface CliStreams {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const DEFAULT_STREAMS: CliStreams = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

async function runSingle(args: readonly string[], io: CliStreams): Promise<number> {
  const allowed = new Set(["seed", "inputs", "bot", "bot-seed", "breakdown"]);
  let flags: ParsedFlags;
  try {
    flags = parseFlags(args, new Set(["breakdown"]));
    for (const k of flags.values.keys()) {
      if (!allowed.has(k)) {
        throw new Error(`unknown flag: -${k}`);
      }
    }
    if (flags.positional.length > 0) {
      throw new Error(`unexpected arguments: ${flags.positional.join(" ")}`);
    }
  } catch (err) {
    io.stderr(`sim: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  let seed: number;
  try {
    seed = parseIntFlag(flags, "seed", 1);
  } catch (err) {
    io.stderr(`sim: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const inputsPath = flags.values.get("inputs") ?? "";
  const bot = flags.values.get("bot") ?? "";
  const botSeed = flags.values.get("bot-seed") ?? "0";
  const breakdown = flags.booleans.has("breakdown");

  if (bot !== "") {
    if (inputsPath !== "") {
      io.stderr("sim: -bot and -inputs cannot be used together\n");
      return 2;
    }
    try {
      const { run } = play(bot as BotKindValue, defaultSetup(), seed, botSeed);
      if (breakdown) {
        io.stdout(formatBreakdown(buildBreakdown(run)));
      } else {
        io.stdout(marshalRun(run) + "\n");
      }
      return 0;
    } catch (err) {
      io.stderr(`sim: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  let log: Command[] = [];
  if (inputsPath !== "") {
    try {
      log = JSON.parse(readFileSync(inputsPath, "utf8")) as Command[];
    } catch (err) {
      io.stderr(`sim: input log: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  try {
    const res = runSim({ seed }, log);
    if (breakdown) {
      io.stdout(formatBreakdown(breakdownFromResult(res, log)));
    } else {
      io.stdout(JSON.stringify(res) + "\n");
    }
    return 0;
  } catch (err) {
    io.stderr(`sim: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

/** Recompute the finished core run from a downloaded browser replay. */
function runReplayCli(args: readonly string[], io: CliStreams): number {
  let flags: ParsedFlags;
  try {
    flags = parseFlags(args, new Set(["breakdown"]));
    for (const key of flags.values.keys()) {
      if (key !== "input") throw new Error(`unknown flag: -${key}`);
    }
    if (!flags.values.get("input") || flags.positional.length > 0) {
      throw new Error("usage: sim replay -input <file> [-breakdown]");
    }
  } catch (err) {
    io.stderr(`sim replay: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  try {
    const { report, commands } = verifyReplay(
      JSON.parse(readFileSync(flags.values.get("input")!, "utf8")),
    );
    if (flags.booleans.has("breakdown")) {
      if (report.status === "unverified") {
        io.stdout(
          `verification: unverified (${report.reason}: recorded ${report.recorded}, expected ${report.expected})\n`,
        );
      } else {
        io.stdout(
          `verification: ${report.status} (expected ${report.expected_hash}, actual ${report.actual_hash})\n`,
        );
        for (const difference of report.differences) io.stdout(`${difference}\n`);
        io.stdout(formatBreakdown(breakdownFromResult(report.result, commands)));
      }
    } else {
      io.stdout(JSON.stringify(report) + "\n");
    }
    return report.status === "match" ? 0 : 1;
  } catch (err) {
    io.stderr(`sim replay: unverified: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

async function runBatchCli(args: readonly string[], io: CliStreams): Promise<number> {
  const allowed = new Set([
    "config",
    "bots",
    "seed-start",
    "seeds",
    "bot-seed",
    "runs",
    "summary",
    "code-version",
    "workers",
    "judge",
  ]);
  let flags: ParsedFlags;
  try {
    flags = parseFlags(args, new Set(["judge"]));
    for (const k of flags.values.keys()) {
      if (!allowed.has(k)) {
        throw new Error(`unknown flag: -${k}`);
      }
    }
    if (flags.positional.length > 0) {
      throw new Error(`unexpected arguments: ${flags.positional.join(" ")}`);
    }
  } catch (err) {
    io.stderr(`sim batch: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  const configPath = flags.values.get("config") ?? "";
  let cfg: BatchConfig;
  if (configPath !== "") {
    for (const conflict of ["bots", "seed-start", "seeds", "bot-seed"]) {
      if (flags.values.has(conflict)) {
        io.stderr(
          "sim batch: -config cannot be combined with -bots, -seed-start, -seeds, or -bot-seed\n",
        );
        return 2;
      }
    }
    try {
      cfg = parseConfigJson(readFileSync(configPath, "utf8"));
    } catch (err) {
      io.stderr(`sim batch: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  } else {
    try {
      const botListRaw = flags.values.get("bots") ?? BOT_KINDS.join(",");
      cfg = {
        bots: botListRaw.split(",").map((s) => s.trim() as BotKindValue),
        seed_start: parseIntFlag(flags, "seed-start", 1),
        seed_count: parseIntFlag(flags, "seeds", 2000),
        bot_seed: parseIntFlag(flags, "bot-seed", 1),
      };
      validateBatchConfig(cfg);
    } catch (err) {
      io.stderr(`sim batch: ${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }
  }

  let workers: number;
  try {
    workers = parseIntFlag(flags, "workers", defaultWorkers());
  } catch (err) {
    io.stderr(`sim batch: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  try {
    const runs = await execute(cfg, workers);
    const header: Header = { config: cfg, code_version: flags.values.get("code-version") ?? "" };
    const sum = summarize(header, runs);
    const runsPath = flags.values.get("runs") ?? "";
    const summaryPath = flags.values.get("summary") ?? "";
    if (runsPath !== "") {
      writeFileSync(runsPath, formatRunsJsonl(header, runs), "utf8");
    }
    if (summaryPath !== "") {
      writeFileSync(summaryPath, formatSummaryJson(sum), "utf8");
    }
    io.stdout(formatTable(sum));
    if (flags.booleans.has("judge")) {
      const j = judge(cfg, runs);
      io.stdout("\n" + formatJudgment(j));
    }
    return 0;
  } catch (err) {
    io.stderr(`sim batch: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

/** Read complete raw batch cohorts, rather than rerunning or changing the simulation. */
async function runBalanceCli(args: readonly string[], io: CliStreams): Promise<number> {
  const allowed = new Set(["runs", "against", "reference", "out"]);
  let flags: ParsedFlags;
  try {
    flags = parseFlags(args, new Set());
    for (const k of flags.values.keys()) {
      if (!allowed.has(k)) {
        throw new Error(`unknown flag: -${k}`);
      }
    }
    if (
      flags.positional.length > 0 ||
      !flags.values.has("runs") ||
      !flags.values.has("reference")
    ) {
      throw new Error(
        "give -runs <batch JSONL> and -reference <bot>, optionally -against <batch JSONL> -out <JSON>",
      );
    }
    const out = flags.values.get("out");
    if (out !== undefined) {
      // Do not overwrite either raw input, even via another relative path or symlink.
      const path = existsSync(out) ? realpathSync(out) : resolvePath(out);
      for (const flag of ["runs", "against"]) {
        const input = flags.values.get(flag);
        if (input !== undefined && existsSync(input) && realpathSync(input) === path) {
          throw new Error("-out must not be a raw input file");
        }
      }
    }
  } catch (err) {
    io.stderr(`sim balance: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  try {
    const read = (flag: string) => parseBalanceRuns(readFileSync(flags.values.get(flag)!, "utf8"));
    const report = buildBalanceReport(
      read("runs"),
      flags.values.get("reference") as BotKindValue,
      flags.values.has("against") ? read("against") : undefined,
    );
    const out = flags.values.get("out");
    if (out !== undefined) {
      writeFileSync(out, JSON.stringify(report, null, 2) + "\n", "utf8");
    }
    io.stdout(formatBalanceReport(report));
    return 0;
  } catch (err) {
    io.stderr(`sim balance: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

async function runSearchCli(args: readonly string[], io: CliStreams): Promise<number> {
  const allowed = new Set([
    "train-seed-start",
    "train-seeds",
    "search-seed",
    "budget",
    "workers",
    "out",
  ]);
  let flags: ParsedFlags;
  try {
    flags = parseFlags(args, new Set());
    for (const k of flags.values.keys()) {
      if (!allowed.has(k)) {
        throw new Error(`unknown flag: -${k}`);
      }
    }
    if (flags.positional.length > 0) {
      throw new Error(`unexpected arguments: ${flags.positional.join(" ")}`);
    }
  } catch (err) {
    io.stderr(`sim search: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  try {
    const cfg = {
      setup: defaultSetup(),
      train_seed_start: parseIntFlag(flags, "train-seed-start", 100001),
      train_seed_count: parseIntFlag(flags, "train-seeds", 10),
      search_seed: parseIntFlag(flags, "search-seed", 1),
      budget: parseIntFlag(flags, "budget", 1000),
    };
    const workers = parseIntFlag(flags, "workers", defaultWorkers());
    const res = await searchFixed(cfg, workers);
    const outPath = flags.values.get("out") ?? "";
    if (outPath !== "") {
      writeFileSync(outPath, JSON.stringify(res, null, 2) + "\n", "utf8");
    }
    const sign = res.last_200_gain >= 0 ? "+" : "";
    io.stdout(
      `fixed-script search: train seeds ${cfg.train_seed_start}..${cfg.train_seed_start + cfg.train_seed_count - 1} (${cfg.train_seed_count}), search_seed=${cfg.search_seed}, budget=${res.evaluated}, best_median=${res.best_median_score}, last_200_gain=${sign}${res.last_200_gain}\n`,
    );
    return 0;
  } catch (err) {
    io.stderr(`sim search: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

async function runStage1Cli(args: readonly string[], io: CliStreams): Promise<number> {
  const allowed = new Set([
    "config",
    "search-in",
    "search-out",
    "train-seed-start",
    "train-seeds",
    "search-seed",
    "budget",
    "memo-seed-start",
    "memo-seeds",
    "memo-budget",
    "runs",
    "summary",
    "judgment-json",
    "code-version",
    "workers",
  ]);
  let flags: ParsedFlags;
  try {
    flags = parseFlags(args, new Set());
    for (const k of flags.values.keys()) {
      if (!allowed.has(k)) {
        throw new Error(`unknown flag: -${k}`);
      }
    }
    if (flags.positional.length > 0) {
      throw new Error(`unexpected arguments: ${flags.positional.join(" ")}`);
    }
  } catch (err) {
    io.stderr(`sim stage1: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  try {
    const configPath = flags.values.get("config") ?? "packages/batch/configs/m1-stage1.json";
    const cfg = parseConfigJson(readFileSync(configPath, "utf8"));
    const workers = parseIntFlag(flags, "workers", defaultWorkers());
    const searchIn = flags.values.get("search-in") ?? "";
    const searchOut = flags.values.get("search-out") ?? "";
    const searchSeed = parseIntFlag(flags, "search-seed", 1);

    let searchRes: SearchResult | undefined;
    if (searchIn !== "") {
      searchRes = JSON.parse(readFileSync(searchIn, "utf8")) as SearchResult;
      if (!searchRes.best_setup || !searchRes.best_script) {
        throw new Error(`batch: stage1: -search-in ${searchIn} is not a search result`);
      }
    } else if (cfg.fixed_script === undefined) {
      searchRes = await searchFixed(
        {
          setup: runSetup(cfg),
          train_seed_start: parseIntFlag(flags, "train-seed-start", 100001),
          train_seed_count: parseIntFlag(flags, "train-seeds", 10),
          search_seed: searchSeed,
          budget: parseIntFlag(flags, "budget", 1000),
        },
        workers,
      );
      if (searchOut !== "") {
        writeFileSync(searchOut, JSON.stringify(searchRes, null, 2) + "\n", "utf8");
      }
    }

    if (searchRes !== undefined) {
      cfg.fixed_setup = searchRes.best_setup;
      cfg.fixed_script = searchRes.best_script;
    }
    const differs = conditionDiff(runSetup(cfg), fixedRunSetup(cfg));
    if (differs.length > 0) {
      const from = searchIn !== "" ? `-search-in ${searchIn}` : "fixed_setup";
      throw new Error(
        `batch: stage1: ${from} is for other conditions than the config's setup, so the bots cannot be compared: ${differs.join(", ")}`,
      );
    }

    const runs = await execute(cfg, workers);
    const memo = await runMemorization(
      {
        source_seed_start: parseIntFlag(flags, "memo-seed-start", 200001),
        source_seed_count: parseIntFlag(flags, "memo-seeds", 20),
        bot_seed: cfg.bot_seed,
        search_seed: searchSeed,
        per_seed_budget: parseIntFlag(flags, "memo-budget", 0),
        setup: runSetup(cfg),
      },
      workers,
    );

    const header: Header = { config: cfg, code_version: flags.values.get("code-version") ?? "" };
    const sum = summarize(header, runs);
    const runsPath = flags.values.get("runs") ?? "";
    const summaryPath = flags.values.get("summary") ?? "";
    const judgePath = flags.values.get("judgment-json") ?? "";
    if (runsPath !== "") {
      writeFileSync(runsPath, formatRunsJsonl(header, runs), "utf8");
    }
    if (summaryPath !== "") {
      writeFileSync(summaryPath, formatSummaryJson(sum), "utf8");
    }
    io.stdout(formatTable(sum));

    const j = judgeStage1(cfg, runs, memo, searchRes);
    if (judgePath !== "") {
      writeFileSync(judgePath, JSON.stringify(j, null, 2) + "\n", "utf8");
    }
    io.stdout("\n" + formatStage1Judgment(j));
    return 0;
  } catch (err) {
    io.stderr(`sim stage1: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

/** Throws when the file cannot be written. Leaves an existing file as it is, and no new one behind. */
function checkWritable(path: string): void {
  const existed = existsSync(path);
  closeSync(openSync(path, "a"));
  if (!existed) {
    rmSync(path);
  }
}

async function runDiversityCli(args: readonly string[], io: CliStreams): Promise<number> {
  const modes = ["config", "compare", "added"];
  const allowed = new Set([...modes, "record", "out", "code-version", "workers"]);
  let flags: ParsedFlags;
  let workers: number;
  try {
    flags = parseFlags(args, new Set());
    for (const k of flags.values.keys()) {
      if (!allowed.has(k)) {
        throw new Error(`unknown flag: -${k}`);
      }
    }
    if (flags.positional.length > 0) {
      throw new Error(`unexpected arguments: ${flags.positional.join(" ")}`);
    }
    if (modes.filter((m) => flags.values.has(m)).length !== 1) {
      throw new Error("give exactly one of -config, -compare, and -added");
    }
    if (flags.values.has("record") && !flags.values.has("config")) {
      throw new Error("-record goes with -config; a record is replaced only by a full check");
    }
    if (flags.values.has("out") && flags.values.has("config")) {
      throw new Error("-out goes with -compare or -added; use -record with -config");
    }
    workers = parseIntFlag(flags, "workers", defaultWorkers());
  } catch (err) {
    io.stderr(`sim diversity: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  const code = flags.values.get("code-version") ?? "";
  // On stderr: it depends on the machine, and the output must not.
  const onEstimate = (e: Estimate): void =>
    io.stderr(`sim diversity: ${e.runs} runs, about ${e.minutes} min on ${workers} workers\n`);
  const readRecord = (flag: string): DiversityReport =>
    parseRecord(readFileSync(flags.values.get(flag)!, "utf8"));
  const write = (flag: string, text: string): void => {
    const path = flags.values.get(flag) ?? "";
    if (path !== "") {
      writeFileSync(path, text, "utf8");
    }
  };
  try {
    // The runs take most of an hour, so a bad place to write is found before them.
    for (const flag of ["record", "out"]) {
      const path = flags.values.get(flag) ?? "";
      if (path !== "") {
        checkWritable(path);
      }
    }
    if (flags.values.has("config")) {
      const cfg = parseDiversityConfig(readFileSync(flags.values.get("config")!, "utf8"));
      const report = await runDiversity(cfg, code, workers, onEstimate);
      io.stdout(formatDiversity(report));
      write("record", formatRecord(report));
    } else if (flags.values.has("compare")) {
      const record = readRecord("compare");
      const diff = compareReports(record, await replayRecord(record, code, workers, onEstimate));
      io.stdout(formatComparison(diff));
      write("out", JSON.stringify(diff, null, 2) + "\n");
    } else {
      const added = await checkAddition(readRecord("added"), code, workers, onEstimate);
      io.stdout(formatAddition(added));
      write("out", JSON.stringify(added, null, 2) + "\n");
    }
    return 0;
  } catch (err) {
    io.stderr(`sim diversity: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

async function runPaceCli(args: readonly string[], io: CliStreams): Promise<number> {
  const allowed = new Set(["config", "out", "code-version", "workers"]);
  let flags: ParsedFlags;
  let workers: number;
  try {
    flags = parseFlags(args, new Set());
    for (const k of flags.values.keys()) {
      if (!allowed.has(k)) {
        throw new Error(`unknown flag: -${k}`);
      }
    }
    if (flags.positional.length > 0) {
      throw new Error(`unexpected arguments: ${flags.positional.join(" ")}`);
    }
    workers = parseIntFlag(flags, "workers", defaultWorkers());
  } catch (err) {
    io.stderr(`sim pace: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  try {
    const out = flags.values.get("out") ?? "";
    if (out !== "") {
      checkWritable(out);
    }
    const path = flags.values.get("config") ?? "packages/batch/configs/pace.json";
    const cfg = parsePaceConfig(readFileSync(path, "utf8"));
    const code = flags.values.get("code-version") ?? "";
    const report = await runPace(cfg, code, workers, (runs) =>
      io.stderr(`sim pace: ${runs} runs on ${workers} workers\n`),
    );
    io.stdout(formatPace(report));
    if (out !== "") {
      writeFileSync(out, JSON.stringify(report, null, 2) + "\n", "utf8");
    }
    return 0;
  } catch (err) {
    io.stderr(`sim pace: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

export async function runCli(
  args: readonly string[],
  io: CliStreams = DEFAULT_STREAMS,
): Promise<number> {
  if (args.length > 0) {
    switch (args[0]) {
      case "replay":
        return runReplayCli(args.slice(1), io);
      case "batch":
        return runBatchCli(args.slice(1), io);
      case "balance":
        return runBalanceCli(args.slice(1), io);
      case "search":
        return runSearchCli(args.slice(1), io);
      case "stage1":
        return runStage1Cli(args.slice(1), io);
      case "diversity":
        return runDiversityCli(args.slice(1), io);
      case "pace":
        return runPaceCli(args.slice(1), io);
    }
  }
  return runSingle(args, io);
}

function isCliEntrypoint(): boolean {
  if (process.argv[1] === undefined) {
    return false;
  }
  const selfPath = fileURLToPath(import.meta.url);
  const argPath = resolvePath(process.argv[1]);
  if (selfPath === argPath) {
    return true;
  }
  try {
    return realpathSync(selfPath) === realpathSync(argPath);
  } catch {
    return false;
  }
}

const isMain = isCliEntrypoint();

if (isMain) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
