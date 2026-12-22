import {
  NodeKind,
  defaultContent,
  enemyIndex,
  nodeOfKind,
  type UpgradeNode,
} from "./content/index.js";
import { compound } from "./num.js";
import {
  DEFAULT_TUNING,
  MAP_HALF_SIZE,
  MAX_DEPTH,
  MAX_REVIVE_PRICES,
  MAX_STAGE,
  RUN_TICKS,
  MAX_SQUADS,
  type Tuning,
  TICKS_PER_MINUTE,
  TICKS_PER_SECOND,
} from "./tuning.js";

export {
  MAP_HALF_SIZE,
  MAX_DEPTH,
  MAX_REVIVE_PRICES,
  MAX_STAGE,
  RUN_TICKS,
  MAX_SQUADS,
  TICKS_PER_MINUTE,
  TICKS_PER_SECOND,
};

// Re-export commonly referenced default constants backed by DEFAULT_TUNING.
export const COMMANDS_PER_MIN = DEFAULT_TUNING.commands_per_min;

export const tables = defaultContent();

function mustIndex(i: number): number {
  if (i < 0) {
    throw new Error("core: the content tables lack a row the core needs");
  }
  return i;
}

export const ENEMY_NORMAL = mustIndex(enemyIndex(tables, "normal"));
export const ENEMY_STRONG = mustIndex(enemyIndex(tables, "strong"));
export const ENEMY_FORTRESS = mustIndex(enemyIndex(tables, "fortress"));
export const ENEMY_HEAVY = mustIndex(enemyIndex(tables, "heavy"));
export const ENEMY_BOSS = mustIndex(enemyIndex(tables, "boss"));

/** Enemy rows a Hikui (灯喰い, #99) can take; each is one fixed behavior. */
export const APEX_KINDS: readonly number[] = [ENEMY_FORTRESS, ENEMY_HEAVY, ENEMY_BOSS];

export const NODE_RECRUIT_IDX = mustIndex(nodeOfKind(tables, NodeKind.Recruit));
export const NODE_UPGRADE_IDX = mustIndex(nodeOfKind(tables, NodeKind.Upgrade));
export const NODE_REVIVE_IDX = mustIndex(nodeOfKind(tables, NodeKind.Revive));

export function recruitNode(): UpgradeNode {
  return tables.nodes[NODE_RECRUIT_IDX]!;
}

export const Escalation = {
  Count: 0,
  Interval: 1,
  Strong: 2,
} as const;

export type EscalationValue = (typeof Escalation)[keyof typeof Escalation];
export type EscalationName = "count" | "interval" | "strong";

export function escalationName(e: EscalationValue): EscalationName {
  switch (e) {
    case Escalation.Count:
      return "count";
    case Escalation.Interval:
      return "interval";
    case Escalation.Strong:
      return "strong";
  }
}

export function jobName(jobId: number): string {
  return tables.jobs[jobId]?.name ?? "unknown";
}

export function enemyKindName(kind: number): string {
  return tables.enemies[kind]?.name ?? "unknown";
}

// Enemy strength follows the depth (夜の深さ, #99): stage = depth - 1.
export const STAT_MULT = compound(DEFAULT_TUNING.stat_step_percent, MAX_DEPTH);
export const SPAWN_MULT = compound(DEFAULT_TUNING.spawn_growth_percent, MAX_STAGE);
export const RECRUIT_MULT = compound(recruitNode().growth, recruitNode().limit);
export const REVIVE_MULT = compound(tables.nodes[NODE_REVIVE_IDX]!.growth, MAX_REVIVE_PRICES);

export function minuteAt(tick: number): number {
  const s = Math.trunc(tick / TICKS_PER_MINUTE);
  return s > MAX_STAGE ? MAX_STAGE : s;
}

export function openNestTarget(
  tick: number,
  startOpenNests: number = DEFAULT_TUNING.start_open_nests,
): number {
  if (tick >= 10 * TICKS_PER_MINUTE) {
    return Math.max(startOpenNests, 6);
  }
  if (tick >= 5 * TICKS_PER_MINUTE) {
    return Math.max(startOpenNests, 5);
  }
  return startOpenNests;
}

export function bandPercent(tick: number, early: number, middle: number, late: number): number {
  if (tick >= 10 * TICKS_PER_MINUTE) {
    return late;
  }
  if (tick >= 5 * TICKS_PER_MINUTE) {
    return middle;
  }
  return early;
}

// Upgrades that multiply (upgrade_growth_percent, upgrade_cost_growth_percent):
// the multiplier stops at a million times, so stats and prices stay safe
// integers whatever the other tuning values are.
const GROWTH_STEPS = 60;
const GROWTH_CAP = 1_000_000_000;

/** Per-mille multipliers of upgrade stage 1, 2, ...; read them with growthAt. */
export function growthTable(percent: number): number[] {
  return compound(percent, GROWTH_STEPS, GROWTH_CAP);
}

export function growthAt(table: readonly number[], stage: number): number {
  return table[Math.min(stage, table.length) - 1]!;
}

/**
 * The stats of an adventurer at an upgrade stage: the steps of
 * upgrade_step_percent add up, and growth (a growthTable) multiplies the sum.
 */
export function adventurerStats(
  jobId: number,
  stage: number,
  t: Tuning,
  growth: readonly number[],
): { hp: number; attack: number } {
  const d = tables.jobs[jobId]!;
  const f = 100 + t.upgrade_step_percent * (stage - 1);
  const g = growthAt(growth, stage);
  const at = (base: number): number => Math.trunc((Math.trunc((base * f) / 100) * g) / 1000);
  return {
    hp: at(Math.trunc((d.hp * t.adventurer_hp_percent) / 100)),
    attack: at(d.attack),
  };
}

export function recruitCost(
  n: number,
  recruitBaseCount: number = DEFAULT_TUNING.recruit_base_count,
): number {
  let k = n - recruitBaseCount;
  if (k < 0) {
    k = 0;
  }
  if (k >= RECRUIT_MULT.length) {
    k = RECRUIT_MULT.length - 1;
  }
  return Math.trunc((recruitNode().cost * RECRUIT_MULT[k]!) / 1000);
}

export function reviveCost(
  n: number,
  uses: number,
  recruitBaseCount: number = DEFAULT_TUNING.recruit_base_count,
): number {
  const k = Math.min(uses, REVIVE_MULT.length - 1);
  return Math.trunc(
    (Math.trunc((recruitCost(n, recruitBaseCount) * tables.nodes[NODE_REVIVE_IDX]!.cost) / 100) *
      REVIVE_MULT[k]!) /
      1000,
  );
}
