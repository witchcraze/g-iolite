import { TICKS_PER_MINUTE, TICKS_PER_SECOND } from "@g-iolite/core";
import type { BotKindValue } from "@g-iolite/bots";
import type { Header, Run } from "./batch.js";

export interface Dist {
  n: number;
  min: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  max: number;
}

export function distOf(vals: readonly number[]): Dist {
  if (vals.length === 0) {
    return { n: 0, min: 0, p10: 0, p25: 0, p50: 0, p75: 0, p90: 0, max: 0 };
  }
  const s = vals.slice().sort((a, b) => a - b);
  const rank = (p: number): number => {
    const k = Math.trunc((p * s.length + 99) / 100);
    return s[Math.max(k, 1) - 1]!;
  };
  return {
    n: s.length,
    min: s[0]!,
    p10: rank(10),
    p25: rank(25),
    p50: rank(50),
    p75: rank(75),
    p90: rank(90),
    max: s[s.length - 1]!,
  };
}

export interface BotSummary {
  bot: BotKindValue;
  runs: number;
  won: number;
  score: Dist;
  fell_tick: Dist;
  nests_destroyed: Dist;
  adventurers: Dist;
  max_commands_per_minute: Dist;
  cap_rejections: number;
  depth: Dist;
  apex_kills: Dist;
  attack_per_second_at_12: Dist;
}

/**
 * GrowthSummary is how hard the early run is and how enemies pile up (#122).
 * It is kept apart from BotSummary so the conformance summary stays the same.
 */
export interface GrowthSummary {
  bot: BotKindValue;
  /** Adventurers that fell before 3:00. */
  downs_first_3min: Dist;
  /**
   * Enemies on the map at each minute from 1:00: the median and p90 over the
   * runs still going then, and how many runs those are. Entry m-1 is m:00.
   */
  enemies_per_minute: { n: number[]; p50: number[]; p90: number[] };
  /** attack_per_minute over the runs still going, from 0:00 (#133). Entry m is m:00. */
  attack_per_minute: { n: number[]; p50: number[] };
  purchases: Dist;
  /** Ticks between two purchases in a row, both after 1:00, over all runs. */
  purchase_interval: Dist;
  longest_quiet: Dist;
  longest_milestone_gap: Dist;
}

export interface Summary {
  header: Header;
  bots: BotSummary[];
  growth: GrowthSummary[];
}

export function summarize(h: Header, runs: readonly Run[]): Summary {
  const bots: BotSummary[] = [];
  const growth: GrowthSummary[] = [];
  for (const k of h.config.bots) {
    let runCount = 0;
    let won = 0;
    let capRejections = 0;
    const score: number[] = [];
    const fell: number[] = [];
    const nests: number[] = [];
    const advs: number[] = [];
    const cmds: number[] = [];
    const depth: number[] = [];
    const apexKills: number[] = [];
    const aps: number[] = [];
    const downs: number[] = [];
    const enemies: number[][] = [];
    const attack: number[][] = [];
    const purchases: number[] = [];
    const intervals: number[] = [];
    const quiet: number[] = [];
    const milestoneGap: number[] = [];

    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]!;
      if (r.bot !== k) {
        continue;
      }
      runCount++;
      if (r.result.won) {
        won++;
      }
      depth.push(r.result.depth);
      apexKills.push(r.result.apex_kills);
      if (r.attack_per_second_at_12 >= 0) {
        aps.push(r.attack_per_second_at_12);
      }
      score.push(r.result.score);
      if (r.result.fell_tick >= 0 && !r.result.won) {
        fell.push(r.result.fell_tick);
      }
      nests.push(r.result.nests_destroyed);
      advs.push(r.result.adventurers);
      cmds.push(r.max_commands_per_minute);
      capRejections += r.cap_rejections;
      downs.push(r.downs_first_3min);
      for (let m = 0; m < r.enemies_per_minute.length; m++) {
        (enemies[m] ??= []).push(r.enemies_per_minute[m]!);
      }
      for (let m = 0; m < r.attack_per_minute.length; m++) {
        (attack[m] ??= []).push(r.attack_per_minute[m]!);
      }
      purchases.push(r.purchase_ticks.length);
      for (let b = 1; b < r.purchase_ticks.length; b++) {
        if (r.purchase_ticks[b - 1]! >= TICKS_PER_MINUTE) {
          intervals.push(r.purchase_ticks[b]! - r.purchase_ticks[b - 1]!);
        }
      }
      quiet.push(r.longest_quiet);
      milestoneGap.push(r.longest_milestone_gap);
    }

    bots.push({
      bot: k,
      runs: runCount,
      won,
      score: distOf(score),
      fell_tick: distOf(fell),
      nests_destroyed: distOf(nests),
      adventurers: distOf(advs),
      max_commands_per_minute: distOf(cmds),
      cap_rejections: capRejections,
      depth: distOf(depth),
      apex_kills: distOf(apexKills),
      attack_per_second_at_12: distOf(aps),
    });
    growth.push({
      bot: k,
      downs_first_3min: distOf(downs),
      enemies_per_minute: {
        n: enemies.map((vals) => vals.length),
        p50: enemies.map((vals) => distOf(vals).p50),
        p90: enemies.map((vals) => distOf(vals).p90),
      },
      attack_per_minute: {
        n: attack.map((vals) => vals.length),
        p50: attack.map((vals) => distOf(vals).p50),
      },
      purchases: distOf(purchases),
      purchase_interval: distOf(intervals),
      longest_quiet: distOf(quiet),
      longest_milestone_gap: distOf(milestoneGap),
    });
  }
  return { header: h, bots, growth };
}

export function clock(tick: number): string {
  const mins = Math.trunc(tick / (60 * TICKS_PER_SECOND));
  const secs = Math.trunc(tick / TICKS_PER_SECOND) % 60;
  const tenths = tick % TICKS_PER_SECOND;
  return `${mins}:${String(secs).padStart(2, "0")}.${tenths}`;
}

export function percent(n: number, d: number): string {
  if (d === 0) {
    return "-";
  }
  const t = Math.trunc((n * 1000) / d);
  return `${Math.trunc(t / 10)}.${t % 10}%`;
}

export function ratio(a: number, b: number): string {
  if (b === 0) {
    return "-";
  }
  const h = Math.trunc((a * 100) / b);
  return `${Math.trunc(h / 100)}.${String(h % 100).padStart(2, "0")}`;
}

export function formatColumns(rows: readonly (readonly string[])[], alignRight = false): string {
  if (rows.length === 0) {
    return "";
  }
  const colCount = rows[0]!.length;
  const widths = new Array<number>(colCount).fill(0);
  for (const row of rows) {
    for (let c = 0; c < row.length; c++) {
      if (row[c]!.length > widths[c]!) {
        widths[c] = row[c]!.length;
      }
    }
  }
  return (
    rows
      .map((row) =>
        row
          .map((cell, c) => {
            if (alignRight) {
              return cell.padStart(widths[c]!);
            }
            return c === row.length - 1 ? cell : cell.padEnd(widths[c]!);
          })
          .join("  "),
      )
      .join("\n") + "\n"
  );
}

export function formatSummaryJson(s: Summary): string {
  return JSON.stringify(s, null, 2) + "\n";
}

export function formatTable(s: Summary): string {
  const c = s.header.config;
  const headerLine = `seeds ${c.seed_start}..${c.seed_start + c.seed_count - 1}, bot seed ${c.bot_seed}, code ${JSON.stringify(s.header.code_version)}\n`;
  const tableRows: string[][] = [
    ["bot", "runs", "won", "metric", "p10", "p25", "median", "p75", "p90"],
  ];
  for (let bi = 0; bi < s.bots.length; bi++) {
    const b = s.bots[bi]!;
    const g = s.growth[bi]!;
    const metrics: { name: string; d: Dist; f: (v: number) => string }[] = [
      { name: "score", d: b.score, f: String },
      { name: "guild fell", d: b.fell_tick, f: clock },
      { name: "nests", d: b.nests_destroyed, f: String },
      { name: "max cmd/min", d: b.max_commands_per_minute, f: String },
      { name: "depth", d: b.depth, f: String },
      { name: "hikui kills", d: b.apex_kills, f: String },
      { name: "attack/s 12:00", d: b.attack_per_second_at_12, f: String },
      { name: "downs <3:00", d: g.downs_first_3min, f: String },
      { name: "purchases", d: g.purchases, f: String },
      { name: "buy interval", d: g.purchase_interval, f: clock },
      { name: "longest quiet", d: g.longest_quiet, f: clock },
      { name: "milestone gap", d: g.longest_milestone_gap, f: clock },
    ];
    for (let i = 0; i < metrics.length; i++) {
      const m = metrics[i]!;
      const bot = i === 0 ? b.bot : "";
      const runs = i === 0 ? String(b.runs) : "";
      const won = i === 0 ? percent(b.won, b.runs) : "";
      if (m.d.n === 0) {
        tableRows.push([bot, runs, won, m.name, "-", "-", "-", "-", "-"]);
      } else {
        tableRows.push([
          bot,
          runs,
          won,
          m.name,
          m.f(m.d.p10),
          m.f(m.d.p25),
          m.f(m.d.p50),
          m.f(m.d.p75),
          m.f(m.d.p90),
        ]);
      }
    }
  }
  let enemyLines = "";
  // Only the minutes at which at least half of the runs are still going.
  for (let bi = 0; bi < s.growth.length; bi++) {
    const g = s.growth[bi]!;
    const e = g.enemies_per_minute;
    let m = 0;
    while (m < e.n.length && e.n[m]! * 2 >= s.bots[bi]!.runs) {
      m++;
    }
    if (m > 0) {
      enemyLines += `${g.bot} enemies at 1:00..${m}:00 median ${e.p50.slice(0, m).join(" ")} / p90 ${e.p90.slice(0, m).join(" ")}\n`;
    }
    const a = g.attack_per_minute;
    let am = 0;
    while (am < a.n.length && a.n[am]! * 2 >= s.bots[bi]!.runs) {
      am++;
    }
    if (am > 0) {
      enemyLines += `${g.bot} attack/s at 0:00..${am - 1}:00 median ${a.p50.slice(0, am).join(" ")}\n`;
    }
  }
  return headerLine + formatColumns(tableRows, true) + enemyLines;
}
