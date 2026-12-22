import { readFileSync } from "node:fs";
import os from "node:os";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import v8 from "node:v8";
import {
  CommandType,
  NodeName,
  createViewBuffer,
  defaultSetup,
  dist2,
  newSim,
  runSim,
  type Command,
  type Config,
  type Result,
  type View,
} from "@g-iolite/core";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFORMANCE_DIR = resolve(HERE, "../../../testdata/conformance");

interface CoreConformanceCase {
  name: string;
  seed: number;
  config: Config;
  inputs: Command[];
  expected: Result;
}

interface CoreConformanceFile {
  format_version: number;
  rules_version: number;
  cases: CoreConformanceCase[];
}

interface BenchStats {
  name: string;
  runs: number;
  ticks: number;
  p50_ms: number;
  avg_ms: number;
  min_ms: number;
  max_ms: number;
  alloc_mb_p50: number;
  alloc_mb_avg: number;
  result_hash: string;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function mean(values: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i]!;
  }
  return sum / values.length;
}

/**
 * Lightweight, deterministic core-only policy that reads every section of the
 * View on every tick and emits simple buy/move commands so view() vs viewInto()
 * can be compared under realistic per-tick View access without depending on
 * @g-iolite/bots (docs/architecture/0002 §2).
 */
function runPolicy(cfg: Config, reuseView: boolean): Result {
  const sim = newSim(cfg);
  const buf = reuseView ? createViewBuffer() : undefined;
  let lastOrderTick = -100;
  let sink = 0;

  while (!sim.over()) {
    const v: View = buf !== undefined ? sim.viewInto(buf) : sim.view();
    const cmds: Command[] = [];

    // Inspect all View arrays each tick to reflect realistic bot/UI reads.
    let nearestEnemyX = v.guild.x;
    let nearestEnemyY = v.guild.y;
    let nearestEnemyD2 = Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < v.enemies.length; i++) {
      const e = v.enemies[i]!;
      const d2 = dist2(e.pos, v.guild);
      if (d2 < nearestEnemyD2) {
        nearestEnemyD2 = d2;
        nearestEnemyX = e.pos.x;
        nearestEnemyY = e.pos.y;
      }
      sink += e.hp;
    }

    let openNestX = 0;
    let openNestY = 0;
    let hasOpenNest = false;
    for (let i = 0; i < v.nests.length; i++) {
      const n = v.nests[i]!;
      if (n.open && !hasOpenNest) {
        hasOpenNest = true;
        openNestX = n.pos.x;
        openNestY = n.pos.y;
      }
      sink += n.hp;
    }

    for (let i = 0; i < v.markers.length; i++) {
      sink += v.markers[i]!.count;
    }
    for (let i = 0; i < v.adventurers.length; i++) {
      sink += v.adventurers[i]!.hp;
    }
    for (let i = 0; i < v.apexes.length; i++) {
      sink += v.apexes[i]!.hp;
    }

    if (v.commands_used < v.command_cap) {
      if (v.recruit_cost > 0 && v.loot >= v.recruit_cost) {
        cmds.push({ tick: v.tick, type: CommandType.Buy, squad: 1, node: NodeName.Recruit });
      } else if (v.squads[0]!.upgrade_cost > 0 && v.loot >= v.squads[0]!.upgrade_cost) {
        cmds.push({ tick: v.tick, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade });
      } else if (v.tick - lastOrderTick >= 30) {
        const target =
          nearestEnemyD2 < Number.MAX_SAFE_INTEGER
            ? { x: nearestEnemyX, y: nearestEnemyY }
            : hasOpenNest
              ? { x: openNestX, y: openNestY }
              : { x: v.guild.x, y: v.guild.y };
        cmds.push({
          tick: v.tick,
          type: CommandType.Move,
          squad: 1,
          point: target,
        });
        lastOrderTick = v.tick;
      }
    }

    sim.step(cmds);
  }

  // Prevent dead-code elimination of the view-inspection accumulator.
  if (sink === -1) {
    throw new Error("unreachable");
  }
  return sim.result();
}

function measure(
  name: string,
  warmupRuns: number,
  measuredRuns: number,
  fn: () => Result,
): BenchStats {
  let expectedHash = "";
  let ticks = 0;

  for (let i = 0; i < warmupRuns; i++) {
    const res = fn();
    if (i === 0) {
      expectedHash = res.hash;
      ticks = res.end_tick;
    }
  }

  const timesMs: number[] = [];
  const allocMBs: number[] = [];

  for (let i = 0; i < measuredRuns; i++) {
    const allocBefore = v8.getHeapStatistics().total_allocated_bytes;
    const t0 = performance.now();
    const res = fn();
    const elapsedMs = performance.now() - t0;
    const allocAfter = v8.getHeapStatistics().total_allocated_bytes;

    if (expectedHash === "") {
      expectedHash = res.hash;
    } else if (res.hash !== expectedHash) {
      throw new Error(`${name}: non-deterministic hash ${res.hash} !== ${expectedHash}`);
    }
    ticks = res.end_tick;
    timesMs.push(elapsedMs);
    allocMBs.push((allocAfter - allocBefore) / (1024 * 1024));
  }

  return {
    name,
    runs: measuredRuns,
    ticks,
    p50_ms: median(timesMs),
    avg_ms: mean(timesMs),
    min_ms: Math.min(...timesMs),
    max_ms: Math.max(...timesMs),
    alloc_mb_p50: median(allocMBs),
    alloc_mb_avg: mean(allocMBs),
    result_hash: expectedHash,
  };
}

function parseArgs(argv: readonly string[]): { runs: number; warmup: number; json: boolean } {
  let runs = 10;
  let warmup = 2;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--runs") {
      const val = argv[++i];
      if (val === undefined) {
        throw new Error("--runs requires a positive integer value");
      }
      runs = Number.parseInt(val, 10);
    } else if (arg === "--warmup") {
      const val = argv[++i];
      if (val === undefined) {
        throw new Error("--warmup requires a non-negative integer value");
      }
      warmup = Number.parseInt(val, 10);
    } else if (arg === "--json") {
      json = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error(`--runs must be a positive integer, got ${runs}`);
  }
  if (!Number.isInteger(warmup) || warmup < 0) {
    throw new Error(`--warmup must be a non-negative integer, got ${warmup}`);
  }
  return { runs, warmup, json };
}

function main(): void {
  const { runs, warmup, json } = parseArgs(process.argv.slice(2));

  const runsData = JSON.parse(
    readFileSync(resolve(CONFORMANCE_DIR, "core-runs.json"), "utf-8"),
  ) as CoreConformanceFile;

  const replayCase = runsData.cases.find((c) => c.name === "gather" && c.seed === 1);
  if (replayCase === undefined) {
    throw new Error(
      'Expected conformance case "gather" seed=1 in testdata/conformance/core-runs.json',
    );
  }

  const emptyCfg: Config = { seed: 1, setup: defaultSetup() };
  const policyCfg: Config = { seed: 1, setup: defaultSetup() };

  const results: BenchStats[] = [
    measure("empty_run", warmup, runs, () => runSim(emptyCfg, [])),
    measure(`replay_log (${replayCase.name} seed=${replayCase.seed})`, warmup, runs, () =>
      runSim(replayCase.config, replayCase.inputs),
    ),
    measure("policy_view_fresh (view)", warmup, runs, () => runPolicy(policyCfg, false)),
    measure("policy_view_reused (viewInto)", warmup, runs, () => runPolicy(policyCfg, true)),
  ];

  const fresh = results[2]!;
  const reused = results[3]!;
  if (fresh.result_hash !== reused.result_hash) {
    throw new Error(
      `policy hash mismatch: view()=${fresh.result_hash} vs viewInto()=${reused.result_hash}`,
    );
  }

  const cpus = os.cpus();
  const machine = {
    node: process.version,
    v8: process.versions.v8,
    platform: `${os.platform()} ${os.release()} (${os.arch()})`,
    cpu: cpus[0]?.model ?? "unknown",
    logical_cpus: cpus.length,
    total_mem_gb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
  };

  const allocSavingsPct = ((fresh.alloc_mb_avg - reused.alloc_mb_avg) / fresh.alloc_mb_avg) * 100;
  const timeSavingsPct = ((fresh.p50_ms - reused.p50_ms) / fresh.p50_ms) * 100;

  if (json) {
    console.log(
      JSON.stringify(
        {
          machine,
          warmup,
          runs,
          benchmarks: results,
          view_reuse_delta: {
            alloc_saved_mb_per_run: Number((fresh.alloc_mb_avg - reused.alloc_mb_avg).toFixed(2)),
            alloc_saved_pct: Number(allocSavingsPct.toFixed(1)),
            time_saved_ms_p50: Number((fresh.p50_ms - reused.p50_ms).toFixed(2)),
            time_saved_pct: Number(timeSavingsPct.toFixed(1)),
            hashes_match: true,
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log("=== @g-iolite/core Run Benchmarks (#30) ===");
  console.log(
    `Machine: ${machine.cpu} (${machine.logical_cpus} logical CPUs, ${machine.total_mem_gb} GB RAM)`,
  );
  console.log(`Runtime: Node ${machine.node} (V8 ${machine.v8}) on ${machine.platform}`);
  console.log(`Config:  warmup=${warmup}, measured=${runs} runs/case\n`);

  const header = [
    "Benchmark".padEnd(36),
    "Ticks".padStart(6),
    "p50 ms".padStart(9),
    "avg ms".padStart(9),
    "alloc p50".padStart(12),
    "alloc avg".padStart(12),
  ].join("  ");
  console.log(header);
  console.log("-".repeat(header.length));

  for (const r of results) {
    console.log(
      [
        r.name.padEnd(36),
        String(r.ticks).padStart(6),
        r.p50_ms.toFixed(2).padStart(9),
        r.avg_ms.toFixed(2).padStart(9),
        `${r.alloc_mb_p50.toFixed(2)} MB`.padStart(12),
        `${r.alloc_mb_avg.toFixed(2)} MB`.padStart(12),
      ].join("  "),
    );
  }

  console.log(
    `\nView reuse (viewInto vs view): ` +
      `alloc ${(fresh.alloc_mb_avg - reused.alloc_mb_avg).toFixed(2)} MB/run saved (${allocSavingsPct.toFixed(1)}%), ` +
      `p50 time ${(fresh.p50_ms - reused.p50_ms).toFixed(2)} ms saved (${timeSavingsPct.toFixed(1)}%), ` +
      `hash=${reused.result_hash} (match)`,
  );
}

main();
