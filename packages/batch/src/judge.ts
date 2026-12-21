import { COMMANDS_PER_MIN, RUN_TICKS, TICKS_PER_SECOND } from "@g-iolite/core";
import { BotKind } from "@g-iolite/bots";
import type { BatchConfig, Run } from "./batch.js";
import { clock, distOf, formatColumns, percent, ratio, type Dist } from "./summary.js";

export const DEFEND_FALL_MIN = 11 * 60 * TICKS_PER_SECOND;
export const DEFEND_FALL_MAX = 13 * 60 * TICKS_PER_SECOND;
export const DEFEND_LONG_TICK = 14 * 60 * TICKS_PER_SECOND;
export const DEFEND_LONG_PCT = 10;
export const GAP_RATIO_PCT = 115;
export const CMD_PER_MINUTE_MAX = Math.trunc(COMMANDS_PER_MIN / 2);

export interface Judgment {
  seeds: number;
  gather_fell: Dist;
  gather_long: number;
  defend_median: boolean;
  defend_long: boolean;
  gather_score: Dist;
  reactive_score: Dist;
  spread: number;
  paired: Dist;
  reactive_ahead: number;
  gap_ratio: boolean;
  gap_spread: boolean;
  reactive_commands: Dist;
  gather_apex_seeds: number;
  reactive_wins: number;
  reactive_depth: Dist;
  reactive_apex_kills: Dist;
}

export function judgmentPass(j: Judgment): boolean {
  return (
    j.defend_median && j.defend_long && j.gap_ratio && j.gap_spread && j.gather_apex_seeds === 0
  );
}

export function judge(cfg: BatchConfig, runs: readonly Run[]): Judgment {
  const gather = new Map<number, Run>();
  const reactive = new Map<number, Run>();
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.bot === BotKind.Gather) {
      gather.set(r.seed, r);
    } else if (r.bot === BotKind.Reactive) {
      reactive.set(r.seed, r);
    }
  }
  if (gather.size === 0 || reactive.size === 0) {
    throw new Error("batch: judge: the batch must play both the gather and the reactive bot");
  }

  const fell: number[] = [];
  const gs: number[] = [];
  const rs: number[] = [];
  const diff: number[] = [];
  const cmds: number[] = [];
  const depth: number[] = [];
  const apexKills: number[] = [];
  let gatherLong = 0;
  let reactiveAhead = 0;
  let gatherApex = 0;
  let reactiveWins = 0;

  for (let i = 0; i < cfg.seed_count; i++) {
    const seed = cfg.seed_start + i;
    const g = gather.get(seed);
    const r = reactive.get(seed);
    if (g === undefined || r === undefined) {
      throw new Error(`batch: judge: seed ${seed} is missing a run`);
    }
    const gFell = g.result.won ? RUN_TICKS : g.result.fell_tick;
    fell.push(gFell);
    if (gFell > DEFEND_LONG_TICK) {
      gatherLong++;
    }
    gs.push(g.result.score);
    rs.push(r.result.score);
    diff.push(r.result.score - g.result.score);
    if (r.result.score > g.result.score) {
      reactiveAhead++;
    }
    cmds.push(r.max_commands_per_minute);
    if (g.result.apex_kills > 0) {
      gatherApex++;
    }
    if (r.result.won) {
      reactiveWins++;
    }
    depth.push(r.result.depth);
    apexKills.push(r.result.apex_kills);
  }

  const gatherFell = distOf(fell);
  const gatherScore = distOf(gs);
  const reactiveScore = distOf(rs);
  const paired = distOf(diff);
  const reactiveCommands = distOf(cmds);
  const spread = Math.max(gatherScore.p75 - gatherScore.p25, reactiveScore.p75 - reactiveScore.p25);

  return {
    seeds: cfg.seed_count,
    gather_fell: gatherFell,
    gather_long: gatherLong,
    defend_median: gatherFell.p50 >= DEFEND_FALL_MIN && gatherFell.p50 <= DEFEND_FALL_MAX,
    defend_long: gatherLong * 100 < DEFEND_LONG_PCT * cfg.seed_count,
    gather_score: gatherScore,
    reactive_score: reactiveScore,
    spread,
    paired,
    reactive_ahead: reactiveAhead,
    gap_ratio: reactiveScore.p50 * 100 >= GAP_RATIO_PCT * gatherScore.p50,
    gap_spread: reactiveScore.p50 - gatherScore.p50 > spread,
    reactive_commands: reactiveCommands,
    gather_apex_seeds: gatherApex,
    reactive_wins: reactiveWins,
    reactive_depth: distOf(depth),
    reactive_apex_kills: distOf(apexKills),
  };
}

export function passFail(ok: boolean): string {
  return ok ? "pass" : "fail";
}

export function formatJudgment(j: Judgment): string {
  const rows: string[][] = [["condition", "value", "threshold", "result"]];
  const row = (name: string, value: string, threshold: string, ok: boolean): void => {
    rows.push([name, value, threshold, passFail(ok)]);
  };
  row(
    "defend alone: always-gather median fall",
    clock(j.gather_fell.p50),
    "11:00.0 to 13:00.0",
    j.defend_median,
  );
  row(
    "defend alone: seeds standing at 14:00",
    percent(j.gather_long, j.seeds),
    "under 10.0%",
    j.defend_long,
  );
  row(
    "decision gap: median score reactive/gather",
    `${j.reactive_score.p50}/${j.gather_score.p50} = ${ratio(j.reactive_score.p50, j.gather_score.p50)}`,
    "at least 1.15",
    j.gap_ratio,
  );
  row(
    "decision gap: median difference over spread",
    `${j.reactive_score.p50 - j.gather_score.p50} vs ${j.spread}`,
    "difference > larger score IQR",
    j.gap_spread,
  );
  rows.push([
    "reference: per-seed difference p10/p25/median",
    `${j.paired.p10}/${j.paired.p25}/${j.paired.p50}`,
    "-",
    "-",
  ]);
  rows.push([
    "reference: seeds where reactive scores higher",
    percent(j.reactive_ahead, j.seeds),
    "-",
    "-",
  ]);
  row(
    "hikui stay (#99): always-gather kills a hikui",
    percent(j.gather_apex_seeds, j.seeds),
    "no seed",
    j.gather_apex_seeds === 0,
  );
  rows.push([
    "reference (#22): reactive max cmd/min p90",
    String(j.reactive_commands.p90),
    `at most ${CMD_PER_MINUTE_MAX}`,
    passFail(j.reactive_commands.p90 <= CMD_PER_MINUTE_MAX),
  ]);
  rows.push([
    "reference (#99): reactive stands to 15:00, median depth, median hikui kills",
    `${percent(j.reactive_wins, j.seeds)}, ${j.reactive_depth.p50}, ${j.reactive_apex_kills.p50}`,
    "-",
    "-",
  ]);
  const verdict = judgmentPass(j) ? "PASS" : "FAIL";
  return formatColumns(rows) + `judgment (#20 and #21, provisional until #22): ${verdict}\n`;
}
