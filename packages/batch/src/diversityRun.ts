import type { Command, Rejection, Setup, View } from "@g-iolite/core";
import {
  APPRENTICE_GODDESS,
  BotKind,
  DEFAULT_GODDESS,
  ultimateTrial,
  type BotKindValue,
} from "@g-iolite/bots";
import { botSeed, play } from "./batch.js";
import { runInWorkerPool } from "./pool.js";
import type { Loadout } from "./search.js";
import { distOf } from "./summary.js";

/** RunBlock is one bot playing one setup over a range of seeds. */
export interface RunBlock {
  bot: BotKindValue;
  setup: Setup;
  bot_seed: number;
  seed_start: number;
  seed_count: number;
}

/** RunStats is what the diversity check (#117) keeps of one run. */
export interface RunStats {
  score: number;
  score_kills: number;
  score_nests: number;
  score_apex: number;
  kills: number;
  spawned: number;
  won: boolean;
  depth: number;
  /** Most adventurers each squad had at once. */
  squad_max: number[];
  /** Jobs of the adventurers each squad had at any time, sorted. */
  squad_jobs_seen: string[][];
  goddess_moves: number;
  goddess_buys: number;
  /** Ticks from the start to the end of the run. */
  length: number;
}

const cmpString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Whether a goddess is switched on for the squad in this kind of run (createRunBot). */
function goddessOwns(kind: BotKindValue, squad: number): boolean {
  switch (ultimateTrial(kind)?.base ?? kind) {
    case BotKind.GoddessAll:
    case BotKind.ApprenticeAll:
      return true;
    case BotKind.GatherMixGoddess:
      return squad === 1;
    case BotKind.Goddess:
    case BotKind.CompositionGoddess:
      return squad === DEFAULT_GODDESS.squad;
    case BotKind.ApprenticeGoddess:
      return squad === APPRENTICE_GODDESS.squad;
    default:
      return false;
  }
}

/** Counts the goddess's accepted commands. A rejection names a command by tick and index in it. */
function goddessCommands(
  kind: BotKindValue,
  inputs: readonly Command[],
  rejected: readonly Rejection[],
): { moves: number; buys: number } {
  const refused = new Set(rejected.map((r) => `${r.tick}:${r.index}`));
  let moves = 0;
  let buys = 0;
  let index = 0;
  for (let i = 0; i < inputs.length; i++) {
    const c = inputs[i]!;
    index = i > 0 && inputs[i - 1]!.tick === c.tick ? index + 1 : 0;
    if (!goddessOwns(kind, c.squad) || refused.has(`${c.tick}:${index}`)) {
      continue;
    }
    if (c.type === "buy") {
      buys++;
    } else if (c.type === "move" || c.type === "run") {
      moves++;
    }
  }
  return { moves, buys };
}

function runStats(b: RunBlock, seed: number): RunStats {
  const squadMax: number[] = b.setup.squad_jobs.map(() => 0);
  const seen = b.setup.squad_jobs.map(() => new Set<string>());
  const observe = (v: View): void => {
    for (let q = 0; q < squadMax.length; q++) {
      squadMax[q] = Math.max(squadMax[q]!, v.squads[q]!.members);
    }
    for (let i = 0; i < v.adventurers.length; i++) {
      const a = v.adventurers[i]!;
      seen[a.squad - 1]!.add(a.job);
    }
  };
  const { run, inputs } = play(b.bot, b.setup, seed, botSeed(b.bot_seed, b.bot), observe);
  const r = run.result;
  const goddess = goddessCommands(b.bot, inputs, r.record.rejected);
  return {
    score: r.score,
    score_kills: r.score_kills,
    score_nests: r.score_nests,
    score_apex: r.score_apex,
    kills: r.kills,
    spawned: r.record.spawned,
    won: r.won,
    depth: r.depth,
    squad_max: squadMax,
    squad_jobs_seen: seen.map((s) => [...s].sort(cmpString)),
    goddess_moves: goddess.moves,
    goddess_buys: goddess.buys,
    length: r.end_tick,
  };
}

export function runBlock(b: RunBlock): RunStats[] {
  const out: RunStats[] = [];
  for (let i = 0; i < b.seed_count; i++) {
    out.push(runStats(b, b.seed_start + i));
  }
  return out;
}

const BLOCK_SEEDS = 25;

/** runBlocks returns each block's runs in seed order, whatever the number of workers. */
export async function runBlocks(
  blocks: readonly RunBlock[],
  workers: number,
): Promise<RunStats[][]> {
  if (workers <= 1) {
    return blocks.map(runBlock);
  }
  const tasks: { kind: "diversity"; block: RunBlock }[] = [];
  const owner: number[] = [];
  blocks.forEach((b, bi) => {
    for (let at = 0; at < b.seed_count; at += BLOCK_SEEDS) {
      const seed_count = Math.min(BLOCK_SEEDS, b.seed_count - at);
      tasks.push({
        kind: "diversity",
        block: { ...b, seed_start: b.seed_start + at, seed_count },
      });
      owner.push(bi);
    }
  });
  const parts = await runInWorkerPool<(typeof tasks)[number], RunStats[]>(tasks, workers);
  const out: RunStats[][] = blocks.map(() => []);
  parts.forEach((p, i) => out[owner[i]!]!.push(...p));
  return out;
}

/** LoadoutStats sums up one loadout over one range of seeds. */
export interface LoadoutStats {
  runs: number;
  score_p50: number;
  score_p10: number;
  kills_p50: number;
  nests_p50: number;
  apex_p50: number;
  /** Enemies killed / enemies that appeared, over all the runs, in 0.1%. */
  kill_rate_x10: number;
  /** Runs in which the guild stood until 15:00. */
  won: number;
  depth_p50: number;
  /** Most adventurers each squad had in a run: the median run and the highest. */
  squad_max_p50: number[];
  squad_max: number[];
  /** Jobs of the adventurers each squad had in any of the runs, sorted. */
  squad_jobs_seen: string[][];
  goddess_moves_p50: number;
  goddess_buys_p50: number;
  /** Length of the run in ticks. Absent in records made before it was kept (#135). */
  length_p50?: number;
  length_p10?: number;
}

export function sumUp(runs: readonly RunStats[]): LoadoutStats {
  const p50 = (f: (r: RunStats) => number): number => distOf(runs.map(f)).p50;
  const total = (f: (r: RunStats) => number): number => runs.reduce((sum, r) => sum + f(r), 0);
  const score = distOf(runs.map((r) => r.score));
  const length = distOf(runs.map((r) => r.length));
  const squads = runs[0]!.squad_max.map((_, q) => q);
  return {
    runs: runs.length,
    score_p50: score.p50,
    score_p10: score.p10,
    kills_p50: p50((r) => r.score_kills),
    nests_p50: p50((r) => r.score_nests),
    apex_p50: p50((r) => r.score_apex),
    kill_rate_x10: Math.trunc(
      (total((r) => r.kills) * 1000) /
        Math.max(
          1,
          total((r) => r.spawned),
        ),
    ),
    won: total((r) => (r.won ? 1 : 0)),
    depth_p50: p50((r) => r.depth),
    squad_max_p50: squads.map((q) => p50((r) => r.squad_max[q]!)),
    squad_max: squads.map((q) => Math.max(...runs.map((r) => r.squad_max[q]!))),
    squad_jobs_seen: squads.map((q) =>
      [...new Set(runs.flatMap((r) => r.squad_jobs_seen[q]!))].sort(cmpString),
    ),
    goddess_moves_p50: p50((r) => r.goddess_moves),
    goddess_buys_p50: p50((r) => r.goddess_buys),
    length_p50: length.p50,
    length_p10: length.p10,
  };
}

/**
 * Whether two lists of runs on the same seeds ended with the same numbers on
 * every seed. The length is left out: the records count abilities without
 * effect (#223) by the other numbers.
 */
export function sameRuns(a: readonly RunStats[], b: readonly RunStats[]): boolean {
  const key = (runs: readonly RunStats[]): string =>
    JSON.stringify(runs.map((r) => ({ ...r, length: 0 })));
  return key(a) === key(b);
}

export type OptionKind = "job" | "ability";

/**
 * fieldedPart drops what no adventurer used: a squad's job counts when the
 * squad had an adventurer of that job, and a job's ability when any squad had
 * an adventurer of that job (starting members included).
 * A dropped squad job is "".
 */
export function fieldedPart(
  l: Loadout,
  s: Pick<LoadoutStats, "squad_jobs_seen">,
): { squad_jobs: string[]; abilities: { job: string; ability: string }[] } {
  return {
    squad_jobs: l.squad_jobs.map((job, q) => (s.squad_jobs_seen[q]!.includes(job) ? job : "")),
    abilities: l.abilities.filter((a) => s.squad_jobs_seen.some((jobs) => jobs.includes(a.job))),
  };
}

export function isFielded(
  l: Loadout,
  s: Pick<LoadoutStats, "squad_jobs_seen">,
  kind: OptionKind,
  name: string,
): boolean {
  const f = fieldedPart(l, s);
  return kind === "job" ? f.squad_jobs.includes(name) : f.abilities.some((a) => a.ability === name);
}
