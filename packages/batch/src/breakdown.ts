import type { ApexRecord, Command, NodeSpend, Result } from "@g-iolite/core";
import type { BotKindValue } from "@g-iolite/bots";
import { commandsPerMinute, type Run } from "./batch.js";
import { clock, formatColumns } from "./summary.js";

export interface ScoreBreakdown {
  kills: number;
  nests: number;
  apex: number;
  total: number;
}

export interface NestBreakdown {
  id: number;
  tick: number;
  time: string;
  escalation: string;
}

export interface LootBreakdown {
  start_centi: number;
  earned_time_centi: number;
  earned_kills_centi: number;
  earned_nests_centi?: number;
  earned_total_centi: number;
  spent: NodeSpend[];
  spent_total_centi: number;
  remaining_centi: number;
  remaining_whole: number;
}

export interface CommandsBreakdown {
  per_minute: number[];
  total_accepted: number;
  max_per_minute: number;
  cap_rejections: number;
}

export interface Breakdown {
  bot?: BotKindValue;
  seed: number;
  won: boolean;
  end_tick: number;
  end_time: string;
  score: ScoreBreakdown;
  depth: number;
  depth_ticks: number[];
  apexes: ApexRecord[];
  nests: NestBreakdown[];
  loot: LootBreakdown;
  commands: CommandsBreakdown;
}

export function buildBreakdown(r: Run): Breakdown {
  const res = r.result;
  const rec = res.record;
  const score: ScoreBreakdown = {
    kills: res.score_kills,
    nests: res.score_nests,
    apex: res.score_apex,
    total: res.score_kills + res.score_nests + res.score_apex,
  };
  const nests: NestBreakdown[] = rec.nests_destroyed.map((n) => ({
    id: n.nest,
    tick: n.tick,
    time: clock(n.tick),
    escalation: n.escalation,
  }));
  const earnedTotal = rec.loot_time_centi + rec.loot_kills_centi + (rec.loot_nests_centi ?? 0);
  const spent = rec.loot_spent.map((s) => ({ ...s }));
  let spentTotal = 0;
  for (const s of spent) {
    spentTotal += s.loot_centi;
  }
  const remainingCenti = rec.loot_start_centi + earnedTotal - spentTotal;
  const perMin = r.commands_per_minute.slice();
  let totalCmds = 0;
  for (const c of perMin) {
    totalCmds += c;
  }
  const out: Breakdown = {
    seed: res.seed,
    won: res.won,
    end_tick: res.end_tick,
    end_time: clock(res.end_tick),
    score,
    depth: res.depth,
    depth_ticks: rec.depth_ticks.slice(),
    apexes: rec.apexes.map((a) => ({ ...a })),
    nests,
    loot: {
      start_centi: rec.loot_start_centi,
      earned_time_centi: rec.loot_time_centi,
      earned_kills_centi: rec.loot_kills_centi,
      ...(rec.loot_nests_centi !== undefined ? { earned_nests_centi: rec.loot_nests_centi } : {}),
      earned_total_centi: earnedTotal,
      spent,
      spent_total_centi: spentTotal,
      remaining_centi: remainingCenti,
      remaining_whole: Math.trunc(remainingCenti / 100),
    },
    commands: {
      per_minute: perMin,
      total_accepted: totalCmds,
      max_per_minute: r.max_commands_per_minute,
      cap_rejections: r.cap_rejections,
    },
  };
  if (r.bot) {
    out.bot = r.bot;
  }
  return out;
}

export function breakdownFromResult(res: Result, inputs: readonly Command[]): Breakdown {
  const { perMinute, capRejections } = commandsPerMinute(inputs, res);
  let maxPer = 0;
  for (const n of perMinute) {
    if (n > maxPer) {
      maxPer = n;
    }
  }
  const b = buildBreakdown({
    bot: "" as BotKindValue,
    seed: res.seed,
    bot_seed: "0",
    commands_per_minute: perMinute,
    max_commands_per_minute: maxPer,
    cap_rejections: capRejections,
    attack_per_second_at_12: -1,
    downs_first_3min: 0,
    enemies_per_minute: [],
    attack_per_minute: [],
    purchase_ticks: [],
    longest_quiet: 0,
    longest_milestone_gap: 0,
    result: res,
  });
  delete b.bot;
  return b;
}

function formatCenti(c: number): string {
  const neg = c < 0 ? "-" : "";
  const abs = Math.abs(c);
  return `${neg}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function formatBreakdown(b: Breakdown): string {
  const outcome = b.won ? "win" : "loss";
  const lines: string[] = [];
  if (b.bot) {
    lines.push(
      `run: bot=${b.bot} seed=${b.seed} outcome=${outcome} end=${b.end_time} (tick ${b.end_tick})`,
    );
  } else {
    lines.push(`run: seed=${b.seed} outcome=${outcome} end=${b.end_time} (tick ${b.end_tick})`);
  }

  lines.push("\nscore:");
  lines.push(
    formatColumns([
      ["  kills", String(b.score.kills)],
      ["  nests", String(b.score.nests)],
      ["  hikui", String(b.score.apex)],
      ["  total", String(b.score.total)],
    ]).trimEnd(),
  );

  lines.push(
    `\ndepth reached: ${b.depth} (${b.depth_ticks.map((t, i) => `${i + 2}@${clock(t)}`).join(" ") || "-"})`,
  );
  lines.push(`\nhikui (${b.apexes.length}):`);
  if (b.apexes.length === 0) {
    lines.push("  (none)");
  } else {
    const apexRows: string[][] = [["  tier", "kind", "announced", "appeared", "killed"]];
    for (const a of b.apexes) {
      apexRows.push([
        `  ${a.tier}`,
        a.kind,
        clock(a.forecast_tick),
        a.appear_tick >= 0 ? clock(a.appear_tick) : "-",
        a.kill_tick >= 0 ? clock(a.kill_tick) : "-",
      ]);
    }
    lines.push(formatColumns(apexRows).trimEnd());
  }

  lines.push(`\nnests destroyed (${b.nests.length}):`);
  if (b.nests.length === 0) {
    lines.push("  (none)");
  } else {
    const nestRows: string[][] = [["  id", "time", "tick", "escalation"]];
    for (const n of b.nests) {
      nestRows.push([`  ${n.id}`, n.time, String(n.tick), n.escalation]);
    }
    lines.push(formatColumns(nestRows).trimEnd());
  }

  lines.push("\nloot (whole.centi):");
  const lootRows: string[][] = [
    ["  start", formatCenti(b.loot.start_centi)],
    ["  earned (time)", formatCenti(b.loot.earned_time_centi)],
    ["  earned (kills)", formatCenti(b.loot.earned_kills_centi)],
    ...(b.loot.earned_nests_centi !== undefined
      ? [["  earned (nest destruction)", formatCenti(b.loot.earned_nests_centi)]]
      : []),
    ["  earned total", formatCenti(b.loot.earned_total_centi)],
  ];
  for (const sp of b.loot.spent) {
    lootRows.push([`  spent (${sp.node} x${sp.count})`, formatCenti(sp.loot_centi)]);
  }
  lootRows.push(["  spent total", formatCenti(b.loot.spent_total_centi)]);
  lootRows.push([
    "  remaining",
    `${formatCenti(b.loot.remaining_centi)} (whole: ${b.loot.remaining_whole})`,
  ]);
  lines.push(formatColumns(lootRows).trimEnd());

  lines.push(
    `\ncommands per minute (total=${b.commands.total_accepted}, max=${b.commands.max_per_minute}, cap_rejections=${b.commands.cap_rejections}):`,
  );
  const cmdRows: string[][] = b.commands.per_minute.map((c, m) => [
    `  min ${String(m).padStart(2, "0")}`,
    String(c),
  ]);
  if (cmdRows.length > 0) {
    lines.push(formatColumns(cmdRows).trimEnd());
  }
  return lines.join("\n") + "\n";
}
