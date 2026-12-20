import {
  NodeKind,
  defaultContent,
  enemyIndex,
  nodeOfKind,
  type UpgradeNode,
} from "./content/index.js";
import { compound } from "./num.js";

// The values of docs/design/prototype-spec.md §5.1, all 【仮】.
export const TICKS_PER_SECOND = 10;
export const TICKS_PER_MINUTE = 60 * TICKS_PER_SECOND;
export const RUN_TICKS = 15 * TICKS_PER_MINUTE;
export const MAX_STAGE = 14;

export const MAP_HALF_SIZE = 12000;
export const GUILD_MAX_RADIUS = 2000;
export const NEST_RING_RADIUS = 4000;
export const SMALL_NEST_RADIUS = 1200;
export const NEST_MIN_ANGLE_GAP = 30;
export const NEST_FORECAST_TICKS = 15 * TICKS_PER_SECOND;
export const START_OPEN_NESTS = 4;
export const NEST_BASE_HP = 12000;
export const SMALL_NEST_HP = 5400;

export const ENEMY_SPEED = 10;
export const ADVENTURER_SPEED = 14;
export const ATTACK_RANGE = 50;
export const NEST_ATTACK_RANGE = 100;
export const AGGRO_RANGE = 200;
export const GUILD_REACH_RANGE = 30;
export const ATTACK_INTERVAL = 10;
export const REVIVE_TICKS = 20 * TICKS_PER_SECOND;
export const GUILD_DURABILITY = 10000;
export const GUILD_DAMAGE_RATIO = 3;

export const FIRST_WINDOW_START = 5 * TICKS_PER_SECOND;
export const WINDOW_DECIDE_AHEAD = 5 * TICKS_PER_SECOND;
export const START_WINDOW_TICKS = 10 * TICKS_PER_SECOND;
export const MIN_WINDOW_TICKS = 6 * TICKS_PER_SECOND;
export const WINDOW_STEP_TICKS = 1 * TICKS_PER_SECOND;
export const SPAWN_PER_WINDOW = 3000;
export const SPAWN_GROWTH_PERCENT = 27;
export const COUNT_ESC_PERCENT = 15;
export const STRONG_ESC_POINTS = 10;
export const STRONG_MAX_PERCENT = 50;
export const SWARM_MIN = 5;
export const SWARM_MAX = 12;
export const DETOUR_RADIUS = 3000;
export const DETOUR_ANGLE = 60;

export const LOOT_PER_TICK = Math.trunc(100 / TICKS_PER_SECOND);
export const NEST_LOOT_BONUS = 65;
export const RECRUIT_BASE_COUNT = 2;
export const UPGRADE_STEP_PERCENT = 50;

export const MID_BOSS_RADIUS = 7000;
export const MID_BOSS_COUNT = 3;
export const MID_BOSS_MIN_ANGLE_GAP = 60;
export const BOSS_RADIUS = 10000;
export const BOSS_FORECAST_TICKS = 30 * TICKS_PER_SECOND;
export const BOSS_NESTS = 8;
export const BOSS_LATEST_TICK = 10 * TICKS_PER_MINUTE;
export const BOSS_SCORE_PER_SECOND = 2;

export const AT_GUILD_RADIUS = 100;
export const ORDER_START_TICKS = 5 * TICKS_PER_SECOND;
export const HEAL_INTERVAL = 2 * TICKS_PER_SECOND;
export const QUICK_CAST_CAP = 25;
export const SPLASH_MAX_TARGETS = 4;
export const BURST_MAX_TARGETS = 3;
export const MAX_REVIVE_PRICES = 60;

export const SQUAD_COUNT = 4;
export const COMMANDS_PER_MIN = 30;
export const STAT_STEP_PERCENT = 15;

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

export const NODE_RECRUIT_IDX = mustIndex(nodeOfKind(tables, NodeKind.Recruit));
export const NODE_UPGRADE_IDX = mustIndex(nodeOfKind(tables, NodeKind.Upgrade));
export const NODE_JOB_CHANGE_IDX = mustIndex(nodeOfKind(tables, NodeKind.JobChange));
export const NODE_REVIVE_IDX = mustIndex(nodeOfKind(tables, NodeKind.Revive));

export function recruitNode(): UpgradeNode {
  return tables.nodes[NODE_RECRUIT_IDX]!;
}

export const MID_BOSS_KINDS: readonly number[] = [ENEMY_FORTRESS, ENEMY_HEAVY];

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

export const STAT_MULT = compound(STAT_STEP_PERCENT, MAX_STAGE);
export const SPAWN_MULT = compound(SPAWN_GROWTH_PERCENT, MAX_STAGE);
export const RECRUIT_MULT = compound(recruitNode().growth, recruitNode().limit);
export const REVIVE_MULT = compound(tables.nodes[NODE_REVIVE_IDX]!.growth, MAX_REVIVE_PRICES);

export function stageAt(tick: number): number {
  const s = Math.trunc(tick / TICKS_PER_MINUTE);
  return s > MAX_STAGE ? MAX_STAGE : s;
}

export function openNestTarget(tick: number): number {
  if (tick >= 10 * TICKS_PER_MINUTE) {
    return 6;
  }
  if (tick >= 5 * TICKS_PER_MINUTE) {
    return 5;
  }
  return START_OPEN_NESTS;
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

export function adventurerStats(jobId: number, stage: number): { hp: number; attack: number } {
  const d = tables.jobs[jobId]!;
  const f = 100 + UPGRADE_STEP_PERCENT * (stage - 1);
  return {
    hp: Math.trunc((d.hp * f) / 100),
    attack: Math.trunc((d.attack * f) / 100),
  };
}

export function recruitCost(n: number): number {
  let k = n - RECRUIT_BASE_COUNT;
  if (k < 0) {
    k = 0;
  }
  if (k >= RECRUIT_MULT.length) {
    k = RECRUIT_MULT.length - 1;
  }
  return Math.trunc((recruitNode().cost * RECRUIT_MULT[k]!) / 1000);
}

export function reviveCost(n: number, uses: number): number {
  const k = Math.min(uses, REVIVE_MULT.length - 1);
  return Math.trunc(
    (Math.trunc((recruitCost(n) * tables.nodes[NODE_REVIVE_IDX]!.cost) / 100) * REVIVE_MULT[k]!) /
      1000,
  );
}
