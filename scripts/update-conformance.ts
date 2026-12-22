import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  FORMAT_VERSION,
  RULES_VERSION,
  defaultSetup,
  firstPlaySetup,
  newSim,
  runSim,
  type Command,
  type Config,
  type Result,
  type Setup,
  type View,
} from "@g-iolite/core";
import type { BotKindValue } from "@g-iolite/bots";
import {
  botSeedStr,
  executeSync,
  summarize,
  type BatchConfig,
  type Summary,
} from "@g-iolite/batch";

export interface CoreConformanceCase {
  name: string;
  seed: number;
  config: Config;
  inputs: Command[];
  expected?: Result;
}

export interface CoreConformanceFile {
  format_version: number;
  rules_version: number;
  cases: CoreConformanceCase[];
}

export interface TickCheckpoint {
  tick: number;
  hash: string;
}

export interface RawView extends Omit<View, "markers" | "nests" | "enemies" | "adventurers"> {
  markers: View["markers"] | null;
  nests: View["nests"] | null;
  enemies: View["enemies"] | null;
  adventurers: View["adventurers"] | null;
}

export interface CoreSamplesFile {
  format_version: number;
  rules_version: number;
  default_setup: Setup;
  first_play_setup: Setup;
  config: Config;
  commands: Command[];
  views: RawView[];
  checkpoints: TickCheckpoint[];
  result: Result;
}

export interface BatchConformanceRun {
  bot: BotKindValue;
  seed: number;
  bot_seed_str: string;
  commands_per_minute: number[];
  max_commands_per_minute: number;
  cap_rejections: number;
  result: Result;
}

export interface BatchConformanceFile {
  format_version: number;
  rules_version: number;
  config: BatchConfig;
  bot_seeds: {
    bot: BotKindValue;
    bot_seed_base: number;
    bot_seed_str: string;
  }[];
  runs: BatchConformanceRun[];
  // Written before the growth section (#122); only `bots` is compared.
  summary: Omit<Summary, "growth">;
}

function normalizeView(v: RawView): View {
  return {
    ...v,
    nests: v.nests ?? [],
    markers: v.markers ?? [],
    enemies: v.enemies ?? [],
    adventurers: v.adventurers ?? [],
  };
}

function assertValidVersionTransition(
  fileName: string,
  recordedVersion: number,
  currentVersion: number,
): void {
  if (!Number.isInteger(recordedVersion) || recordedVersion < 1) {
    throw new Error(
      `${fileName}: invalid recorded rules_version (${String(recordedVersion)}); expected a positive integer`,
    );
  }
  if (currentVersion < recordedVersion) {
    throw new Error(
      `${fileName}: cannot downgrade rules_version from ${recordedVersion} to ${currentVersion}; RULES_VERSION must be >= ${recordedVersion}`,
    );
  }
}

export function buildCoreRunsData(
  existing: CoreConformanceFile,
  currentRulesVersion: number = RULES_VERSION,
): CoreConformanceFile {
  assertValidVersionTransition("core-runs.json", existing.rules_version, currentRulesVersion);
  const sameVersion = currentRulesVersion === existing.rules_version;

  const updatedCases: CoreConformanceCase[] = existing.cases.map((c) => {
    const got = runSim(c.config, c.inputs);
    if (sameVersion && c.expected !== undefined && !isDeepStrictEqual(got, c.expected)) {
      throw new Error(
        `core-runs.json: case "${c.name}" seed=${c.seed} changed at rules_version=${currentRulesVersion}; bump RULES_VERSION in packages/core/src/result.ts before regenerating`,
      );
    }
    return {
      name: c.name,
      seed: c.seed,
      config: c.config,
      inputs: c.inputs,
      expected: got,
    };
  });

  return {
    format_version: FORMAT_VERSION,
    rules_version: currentRulesVersion,
    cases: updatedCases,
  };
}

export function buildSamplesData(
  existing: CoreSamplesFile,
  coreRuns: CoreConformanceFile,
  currentRulesVersion: number = RULES_VERSION,
): CoreSamplesFile {
  assertValidVersionTransition("samples.json", existing.rules_version, currentRulesVersion);
  const sameVersion = currentRulesVersion === existing.rules_version;

  const gatherSeed1 = coreRuns.cases.find((c) => c.name === "gather" && c.seed === 1);
  if (!gatherSeed1) {
    throw new Error('samples.json: missing "gather" seed=1 case in core-runs.json');
  }
  const inputs = gatherSeed1.inputs;

  const sim = newSim(existing.config);
  const views: View[] = [];
  const checkpoints: TickCheckpoint[] = [];
  let recordedForecast = false;
  let recordedBoss = false;
  let idx = 0;

  while (!sim.over()) {
    const v = sim.view();
    if (v.tick === 0 || v.tick === 3600) {
      views.push(v);
    } else if (!recordedForecast && v.boss !== undefined && !v.boss.present) {
      views.push(v);
      recordedForecast = true;
    } else if (!recordedBoss && v.boss !== undefined && v.boss.present) {
      views.push(v);
      recordedBoss = true;
    }
    if (v.tick % 600 === 0) {
      checkpoints.push({ tick: v.tick, hash: sim.stateHashHex() });
    }
    const start = idx;
    while (idx < inputs.length && inputs[idx]!.tick === v.tick) {
      idx++;
    }
    sim.step(start === idx ? [] : inputs.slice(start, idx));
  }

  const res = sim.result();
  checkpoints.push({ tick: res.end_tick, hash: res.hash });

  const gotDefaultSetup = defaultSetup();
  const gotFirstPlaySetup = firstPlaySetup();

  if (sameVersion) {
    const existingViews = existing.views.map(normalizeView);
    const unchanged =
      isDeepStrictEqual(gotDefaultSetup, existing.default_setup) &&
      isDeepStrictEqual(gotFirstPlaySetup, existing.first_play_setup) &&
      isDeepStrictEqual(checkpoints, existing.checkpoints) &&
      isDeepStrictEqual(views, existingViews) &&
      isDeepStrictEqual(res, existing.result);
    if (!unchanged) {
      throw new Error(
        `samples.json: recorded samples changed at rules_version=${currentRulesVersion}; bump RULES_VERSION in packages/core/src/result.ts before regenerating`,
      );
    }
    return existing;
  }

  return {
    format_version: FORMAT_VERSION,
    rules_version: currentRulesVersion,
    default_setup: gotDefaultSetup,
    first_play_setup: gotFirstPlaySetup,
    config: existing.config,
    commands: existing.commands,
    views,
    checkpoints,
    result: res,
  };
}

export function buildBatchRunsData(
  existing: BatchConformanceFile,
  currentRulesVersion: number = RULES_VERSION,
): BatchConformanceFile {
  assertValidVersionTransition("batch-runs.json", existing.rules_version, currentRulesVersion);
  const sameVersion = currentRulesVersion === existing.rules_version;

  const botSeeds = existing.config.bots.map((bot) => ({
    bot,
    bot_seed_base: existing.config.bot_seed,
    bot_seed_str: botSeedStr(existing.config.bot_seed, bot),
  }));

  const gotRuns = executeSync(existing.config);
  const serializedRuns: BatchConformanceRun[] = gotRuns.map((r) => ({
    bot: r.bot,
    seed: r.seed,
    bot_seed_str: r.bot_seed,
    commands_per_minute: r.commands_per_minute,
    max_commands_per_minute: r.max_commands_per_minute,
    cap_rejections: r.cap_rejections,
    result: r.result,
  }));

  const gotSummary = summarize({ config: existing.config, code_version: "conformance" }, gotRuns);

  if (sameVersion) {
    const gotByKey = new Map<string, BatchConformanceRun>();
    for (const run of serializedRuns) {
      gotByKey.set(`${run.bot}#${run.seed}`, run);
    }
    for (const prev of existing.runs) {
      const key = `${prev.bot}#${prev.seed}`;
      const next = gotByKey.get(key);
      if (!next) {
        throw new Error(
          `batch-runs.json: existing run ${prev.bot} seed=${prev.seed} was removed at rules_version=${currentRulesVersion}; bump RULES_VERSION in packages/core/src/result.ts before regenerating`,
        );
      }
      if (!isDeepStrictEqual(next, prev)) {
        throw new Error(
          `batch-runs.json: run ${prev.bot} seed=${prev.seed} changed at rules_version=${currentRulesVersion}; bump RULES_VERSION in packages/core/src/result.ts before regenerating`,
        );
      }
    }
    if (
      serializedRuns.length === existing.runs.length &&
      !isDeepStrictEqual(gotSummary.bots, existing.summary.bots)
    ) {
      throw new Error(
        `batch-runs.json: summary changed at rules_version=${currentRulesVersion}; bump RULES_VERSION in packages/core/src/result.ts before regenerating`,
      );
    }
  }

  return {
    format_version: FORMAT_VERSION,
    rules_version: currentRulesVersion,
    config: existing.config,
    bot_seeds: botSeeds,
    runs: serializedRuns,
    summary: {
      ...existing.summary,
      bots: gotSummary.bots,
    },
  };
}

export interface UpdateConformanceOptions {
  currentRulesVersion?: number;
  includeBatch?: boolean;
}

export function updateConformanceDir(
  conformanceDir: string,
  opts: UpdateConformanceOptions = {},
): void {
  const currentVersion = opts.currentRulesVersion ?? RULES_VERSION;
  const includeBatch = opts.includeBatch ?? true;

  const corePath = resolve(conformanceDir, "core-runs.json");
  const samplesPath = resolve(conformanceDir, "samples.json");
  const batchPath = resolve(conformanceDir, "batch-runs.json");

  const existingCore = JSON.parse(readFileSync(corePath, "utf8")) as CoreConformanceFile;
  const existingSamples = JSON.parse(readFileSync(samplesPath, "utf8")) as CoreSamplesFile;
  const existingBatch = includeBatch
    ? (JSON.parse(readFileSync(batchPath, "utf8")) as BatchConformanceFile)
    : undefined;

  // Validate and compute all files before writing any of them.
  const nextCore = buildCoreRunsData(existingCore, currentVersion);
  const nextSamples = buildSamplesData(existingSamples, nextCore, currentVersion);
  const nextBatch = existingBatch ? buildBatchRunsData(existingBatch, currentVersion) : undefined;

  writeFileSync(corePath, `${JSON.stringify(nextCore, null, 2)}\n`, "utf8");
  writeFileSync(samplesPath, `${JSON.stringify(nextSamples, null, 2)}\n`, "utf8");
  if (nextBatch) {
    writeFileSync(batchPath, `${JSON.stringify(nextBatch, null, 2)}\n`, "utf8");
  }
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const conformanceDir = resolve(here, "../testdata/conformance");
  const skipBatch = process.argv.includes("--core-only");
  updateConformanceDir(conformanceDir, {
    currentRulesVersion: RULES_VERSION,
    includeBatch: !skipBatch,
  });
  console.log(
    `Updated conformance fixtures in ${conformanceDir} (rules_version=${RULES_VERSION}).`,
  );
}
