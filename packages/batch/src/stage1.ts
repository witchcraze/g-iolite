import { RUN_TICKS, type Result } from "@g-iolite/core";
import { BotKind, type BotKindValue } from "@g-iolite/bots";
import type { BatchConfig, Run } from "./batch.js";
import {
  CMD_PER_MINUTE_MAX,
  DEFEND_FALL_MAX,
  DEFEND_FALL_MIN,
  DEFEND_LONG_PCT,
  DEFEND_LONG_TICK,
  GAP_RATIO_PCT,
  passFail,
} from "./judge.js";
import type { MemorizationResult, SearchResult } from "./search.js";
import { clock, distOf, formatColumns, percent, ratio, type Dist } from "./summary.js";

const NEST_VALUE_MAX_PCT = 85;
const HUMAN_AGENT_MAX_PCT = 20;

export interface BotRoleMetrics {
  bot: BotKindValue;
  runs: number;
  won: number;
  boss_kill_tick: Dist;
  guild_fell_tick: Dist;
  guild_arrivals: Dist;
  nests_destroyed: Dist;
  score: Dist;
}

export interface Stage1Judgment {
  seeds: number;

  gather_score: Dist;
  fixed_score: Dist;
  reactive_score: Dist;
  spread_gather: number;
  spread_fixed: number;
  gap_gather_ratio: boolean;
  gap_gather_spread: boolean;
  gap_fixed_ratio: boolean;
  gap_fixed_spread: boolean;

  gather_fell: Dist;
  gather_long: number;
  gather_wins: number;
  defend_gather_median: boolean;
  defend_gather_long: boolean;
  defend_gather_no_win: boolean;

  gather_mix_fell: Dist;
  gather_mix_long: number;
  gather_mix_wins: number;
  defend_mix_median: boolean;
  defend_mix_long: boolean;
  defend_mix_no_win: boolean;

  no_nest_score: Dist;
  nest_value_pass: boolean;

  memorization: MemorizationResult;
  memo_pass: boolean;

  no_job_change_score: Dist;
  job_change_pass: boolean;

  full_reactive_score: Dist;
  human_agent_pass: boolean;

  reactive_commands: Dist;
  commands_pass: boolean;

  bot_metrics: BotRoleMetrics[];
  search?: SearchResult;
}

export function stage1Pass(j: Stage1Judgment): boolean {
  return (
    j.gap_gather_ratio &&
    j.gap_gather_spread &&
    j.gap_fixed_ratio &&
    j.gap_fixed_spread &&
    j.defend_gather_median &&
    j.defend_gather_long &&
    j.defend_gather_no_win &&
    j.defend_mix_median &&
    j.defend_mix_long &&
    j.defend_mix_no_win &&
    j.nest_value_pass &&
    j.memo_pass &&
    j.job_change_pass &&
    j.human_agent_pass &&
    j.commands_pass
  );
}

function fallTickForJudge(res: Result): number {
  if (res.won || res.fell_tick < 0) {
    return RUN_TICKS;
  }
  return res.fell_tick;
}

const REQUIRED_BOTS: readonly BotKindValue[] = [
  BotKind.Gather,
  BotKind.GatherMix,
  BotKind.Fixed,
  BotKind.Reactive,
  BotKind.ReactiveFull,
  BotKind.ReactiveNoNest,
  BotKind.ReactiveNoJobChange,
];

export function judgeStage1(
  cfg: BatchConfig,
  runs: readonly Run[],
  memo: MemorizationResult,
  search?: SearchResult,
): Stage1Judgment {
  const byBot = new Map<BotKindValue, Map<number, Run>>();
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    let m = byBot.get(r.bot);
    if (m === undefined) {
      m = new Map<number, Run>();
      byBot.set(r.bot, m);
    }
    m.set(r.seed, r);
  }
  for (const k of REQUIRED_BOTS) {
    const m = byBot.get(k);
    if (m === undefined || m.size === 0) {
      throw new Error(`batch: stage1: missing runs for bot "${k}"`);
    }
  }
  if (memo.replay_pairs === 0) {
    throw new Error("batch: stage1: memorization result has no replay pairs");
  }

  const gatherFellVals: number[] = [];
  const mixFellVals: number[] = [];
  const gs: number[] = [];
  const fs: number[] = [];
  const rs: number[] = [];
  const fulls: number[] = [];
  const noNests: number[] = [];
  const noJobs: number[] = [];
  const cmds: number[] = [];
  let gatherLong = 0;
  let gatherWins = 0;
  let gatherMixLong = 0;
  let gatherMixWins = 0;

  for (let i = 0; i < cfg.seed_count; i++) {
    const seed = cfg.seed_start + i;
    const g = byBot.get(BotKind.Gather)!.get(seed);
    const gm = byBot.get(BotKind.GatherMix)!.get(seed);
    const fx = byBot.get(BotKind.Fixed)!.get(seed);
    const r = byBot.get(BotKind.Reactive)!.get(seed);
    const rf = byBot.get(BotKind.ReactiveFull)!.get(seed);
    const rnn = byBot.get(BotKind.ReactiveNoNest)!.get(seed);
    const rnj = byBot.get(BotKind.ReactiveNoJobChange)!.get(seed);
    if (!g || !gm || !fx || !r || !rf || !rnn || !rnj) {
      throw new Error(`batch: stage1: seed ${seed} is missing one or more bot runs`);
    }

    const gFell = fallTickForJudge(g.result);
    gatherFellVals.push(gFell);
    if (gFell > DEFEND_LONG_TICK) {
      gatherLong++;
    }
    if (g.result.won) {
      gatherWins++;
    }

    const mFell = fallTickForJudge(gm.result);
    mixFellVals.push(mFell);
    if (mFell > DEFEND_LONG_TICK) {
      gatherMixLong++;
    }
    if (gm.result.won) {
      gatherMixWins++;
    }

    gs.push(g.result.score);
    fs.push(fx.result.score);
    rs.push(r.result.score);
    fulls.push(rf.result.score);
    noNests.push(rnn.result.score);
    noJobs.push(rnj.result.score);
    cmds.push(r.max_commands_per_minute);
  }

  const gatherFell = distOf(gatherFellVals);
  const gatherMixFell = distOf(mixFellVals);
  const gatherScore = distOf(gs);
  const fixedScore = distOf(fs);
  const reactiveScore = distOf(rs);
  const fullReactiveScore = distOf(fulls);
  const noNestScore = distOf(noNests);
  const noJobChangeScore = distOf(noJobs);
  const reactiveCommands = distOf(cmds);

  const spreadGather = Math.max(
    gatherScore.p75 - gatherScore.p25,
    reactiveScore.p75 - reactiveScore.p25,
  );
  const spreadFixed = Math.max(
    fixedScore.p75 - fixedScore.p25,
    reactiveScore.p75 - reactiveScore.p25,
  );

  const diff = Math.abs(fullReactiveScore.p50 - reactiveScore.p50);

  const botMetrics: BotRoleMetrics[] = [];
  for (const k of REQUIRED_BOTS) {
    const score: number[] = [];
    const fell: number[] = [];
    const kill: number[] = [];
    const arrivals: number[] = [];
    const nests: number[] = [];
    let won = 0;
    const botMap = byBot.get(k)!;
    for (let i = 0; i < cfg.seed_count; i++) {
      const r = botMap.get(cfg.seed_start + i)!;
      score.push(r.result.score);
      if (r.result.won) {
        won++;
        kill.push(r.result.boss_kill_tick);
      } else {
        fell.push(fallTickForJudge(r.result));
      }
      arrivals.push(r.result.record.arrivals);
      nests.push(r.result.nests_destroyed);
    }
    botMetrics.push({
      bot: k,
      runs: cfg.seed_count,
      won,
      boss_kill_tick: distOf(kill),
      guild_fell_tick: distOf(fell),
      guild_arrivals: distOf(arrivals),
      nests_destroyed: distOf(nests),
      score: distOf(score),
    });
  }

  const out: Stage1Judgment = {
    seeds: cfg.seed_count,
    gather_score: gatherScore,
    fixed_score: fixedScore,
    reactive_score: reactiveScore,
    spread_gather: spreadGather,
    spread_fixed: spreadFixed,
    gap_gather_ratio: reactiveScore.p50 * 100 >= GAP_RATIO_PCT * gatherScore.p50,
    gap_gather_spread: reactiveScore.p50 - gatherScore.p50 > spreadGather,
    gap_fixed_ratio: reactiveScore.p50 * 100 >= GAP_RATIO_PCT * fixedScore.p50,
    gap_fixed_spread: reactiveScore.p50 - fixedScore.p50 > spreadFixed,
    gather_fell: gatherFell,
    gather_long: gatherLong,
    gather_wins: gatherWins,
    defend_gather_median: gatherFell.p50 >= DEFEND_FALL_MIN && gatherFell.p50 <= DEFEND_FALL_MAX,
    defend_gather_long: gatherLong * 100 < DEFEND_LONG_PCT * cfg.seed_count,
    defend_gather_no_win: gatherWins === 0,
    gather_mix_fell: gatherMixFell,
    gather_mix_long: gatherMixLong,
    gather_mix_wins: gatherMixWins,
    defend_mix_median: gatherMixFell.p50 >= DEFEND_FALL_MIN && gatherMixFell.p50 <= DEFEND_FALL_MAX,
    defend_mix_long: gatherMixLong * 100 < DEFEND_LONG_PCT * cfg.seed_count,
    defend_mix_no_win: gatherMixWins === 0,
    no_nest_score: noNestScore,
    nest_value_pass:
      reactiveScore.p50 > 0 && noNestScore.p50 * 100 <= NEST_VALUE_MAX_PCT * reactiveScore.p50,
    memorization: memo,
    memo_pass: memo.pass,
    no_job_change_score: noJobChangeScore,
    job_change_pass: noJobChangeScore.p50 < reactiveScore.p50,
    full_reactive_score: fullReactiveScore,
    human_agent_pass:
      reactiveScore.p50 > 0 && diff * 100 <= HUMAN_AGENT_MAX_PCT * reactiveScore.p50,
    reactive_commands: reactiveCommands,
    commands_pass: reactiveCommands.p90 <= CMD_PER_MINUTE_MAX,
    bot_metrics: botMetrics,
  };
  if (search !== undefined) {
    out.search = search;
  }
  return out;
}

export function formatStage1Judgment(j: Stage1Judgment): string {
  const rows: string[][] = [["condition", "value", "threshold", "result"]];
  const row = (name: string, value: string, threshold: string, ok: boolean): void => {
    rows.push([name, value, threshold, passFail(ok)]);
  };

  row(
    "1a. decision gap: median score reactive/gather",
    `${j.reactive_score.p50}/${j.gather_score.p50} = ${ratio(j.reactive_score.p50, j.gather_score.p50)}`,
    "at least 1.15",
    j.gap_gather_ratio,
  );
  row(
    "1b. decision gap: reactive-gather over spread",
    `${j.reactive_score.p50 - j.gather_score.p50} vs ${j.spread_gather}`,
    "diff > larger IQR",
    j.gap_gather_spread,
  );
  row(
    "1c. decision gap: median score reactive/fixed",
    `${j.reactive_score.p50}/${j.fixed_score.p50} = ${ratio(j.reactive_score.p50, j.fixed_score.p50)}`,
    "at least 1.15",
    j.gap_fixed_ratio,
  );
  row(
    "1d. decision gap: reactive-fixed over spread",
    `${j.reactive_score.p50 - j.fixed_score.p50} vs ${j.spread_fixed}`,
    "diff > larger IQR",
    j.gap_fixed_spread,
  );

  row(
    "2a. defend alone (gather): median fall",
    clock(j.gather_fell.p50),
    "11:00.0 to 13:00.0",
    j.defend_gather_median,
  );
  row(
    "2b. defend alone (gather): standing at 14:00",
    percent(j.gather_long, j.seeds),
    "under 10.0%",
    j.defend_gather_long,
  );
  row(
    "2c. defend alone (gather): wins",
    percent(j.gather_wins, j.seeds),
    "no seed",
    j.defend_gather_no_win,
  );
  row(
    "2d. defend alone (gather_mix): median fall",
    clock(j.gather_mix_fell.p50),
    "11:00.0 to 13:00.0",
    j.defend_mix_median,
  );
  row(
    "2e. defend alone (gather_mix): standing at 14:00",
    percent(j.gather_mix_long, j.seeds),
    "under 10.0%",
    j.defend_mix_long,
  );
  row(
    "2f. defend alone (gather_mix): wins",
    percent(j.gather_mix_wins, j.seeds),
    "no seed",
    j.defend_mix_no_win,
  );

  row(
    "3. nest value: no-nest/reactive median",
    `${j.no_nest_score.p50}/${j.reactive_score.p50} = ${ratio(j.no_nest_score.p50, j.reactive_score.p50)}`,
    "at most 0.85 (>=15% lower)",
    j.nest_value_pass,
  );

  const dropP50 = j.memorization.drop_pct_x10.p50;
  row(
    "4. memorization: replay/source median",
    `${j.memorization.replay_score.p50}/${j.memorization.orig_score.p50} = ${ratio(j.memorization.replay_score.p50, j.memorization.orig_score.p50)} (drop p50 ${Math.trunc(dropP50 / 10)}.${Math.abs(dropP50) % 10}%, ${j.memorization.replay_pairs} pairs)`,
    "at most 0.80 (>=20% lower)",
    j.memo_pass,
  );

  row(
    "5. job change alive: no-job-change vs reactive",
    `${j.no_job_change_score.p50} vs ${j.reactive_score.p50}`,
    "no-job-change < reactive",
    j.job_change_pass,
  );

  const diff = Math.abs(j.full_reactive_score.p50 - j.reactive_score.p50);
  row(
    "6. human vs agent: full vs reactive median",
    `${j.full_reactive_score.p50} vs ${j.reactive_score.p50} (diff ${percent(diff, j.reactive_score.p50)})`,
    "within 20.0%",
    j.human_agent_pass,
  );

  row(
    "7. command count: reactive max cmd/min p90",
    String(j.reactive_commands.p90),
    `at most ${CMD_PER_MINUTE_MAX}`,
    j.commands_pass,
  );

  let out = formatColumns(rows);

  if (j.search !== undefined) {
    const s = j.search;
    const sign = s.last_200_gain >= 0 ? "+" : "";
    out += `\nfixed-script search (§6.3): train seeds ${s.config.train_seed_start}..${s.config.train_seed_start + s.config.train_seed_count - 1} (${s.config.train_seed_count}), search_seed=${s.config.search_seed}, budget=${s.evaluated}, best_train_median=${s.best_median_score}, last_200_gain=${sign}${s.last_200_gain}\n`;
  }

  out += "\nattack & defend metrics per bot (reference, no pass/fail):\n";
  const mRows: string[][] = [
    [
      "bot",
      "score_p50",
      "score_iqr",
      "nests_p50",
      "won%",
      "boss_fell_p50",
      "guild_fell_p50",
      "arrivals_p50",
    ],
  ];
  for (const m of j.bot_metrics) {
    const boss = m.boss_kill_tick.n > 0 ? clock(m.boss_kill_tick.p50) : "-";
    const fell = m.guild_fell_tick.n > 0 ? clock(m.guild_fell_tick.p50) : "-";
    mRows.push([
      m.bot,
      String(m.score.p50),
      String(m.score.p75 - m.score.p25),
      String(m.nests_destroyed.p50),
      percent(m.won, m.runs),
      boss,
      fell,
      String(m.guild_arrivals.p50),
    ]);
  }
  out += formatColumns(mRows, true);
  out += `\nstage 1 judgment (#22): ${stage1Pass(j) ? "PASS" : "FAIL"}\n`;
  return out;
}
