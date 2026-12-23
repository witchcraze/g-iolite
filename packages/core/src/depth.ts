import { COMPOUND_CAP, compound } from "./num.js";
import { MAX_DEPTH, type Tuning } from "./tuning.js";

/**
 * Depth (夜の深さ) and Hikui (灯喰い) rules, #99. Pure functions of the tuning values
 * so they can be tested and read on their own.
 *
 * - The depth gauge fills with time, ordinary kills, destroyed nests, and Hikui kills.
 *   Amounts are in 1/100 points.
 * - When the gauge reaches the need of the current depth, the depth rises by one
 *   and one Hikui of the new depth is announced.
 * - While `apex_overflow` Hikui stand or wait on the map, the gauge stops: no time,
 *   kill, or nest points are added, the depth does not rise, and no new Hikui come.
 * - Every standing Hikui drains the guild each second, more while the map overflows.
 *
 * All tables are indexed by depth or tier (1-based); index 0 is unused and equals index 1.
 */
export interface DepthTables {
  /** Gauge points (1/100) needed to leave each depth. */
  readonly need: readonly number[];
  /** Per-mille multiplier of a Hikui's HP, loot, and score by tier. */
  readonly apexMult: readonly number[];
}

export function depthTables(t: Tuning): DepthTables {
  const needMult = compound(t.depth_need_step_percent, MAX_DEPTH);
  const need = new Array<number>(MAX_DEPTH + 1);
  for (let d = 1; d <= MAX_DEPTH; d++) {
    need[d] = Math.max(1, Math.trunc((t.depth_need * needMult[d - 1]!) / 1000));
  }
  need[0] = need[1]!;

  const apexMult = new Array<number>(MAX_DEPTH + 1);
  apexMult[1] = 1000;
  for (let tier = 2; tier <= MAX_DEPTH; tier++) {
    const step = tier <= t.apex_hp_soft_tier ? t.apex_hp_step_percent : t.apex_hp_late_step_percent;
    apexMult[tier] = Math.min(Math.trunc((apexMult[tier - 1]! * (100 + step)) / 100), COMPOUND_CAP);
  }
  apexMult[0] = apexMult[1]!;
  return { need, apexMult };
}

export function tableIndex(depth: number): number {
  return depth > MAX_DEPTH ? MAX_DEPTH : depth < 1 ? 1 : depth;
}

/** Whether the map holds as many Hikui (standing or announced) as stops the gauge. */
export function apexOverflowing(standing: number, announced: number, t: Tuning): boolean {
  return standing + announced >= t.apex_overflow;
}

/** Gauge points one Hikui kill or one destroyed nest adds at the given depth. */
export function shareOfNeed(tables: DepthTables, depth: number, permille: number): number {
  return Math.trunc((tables.need[tableIndex(depth)]! * permille) / 1000);
}

/** Guild durability lost per second to the standing Hikui. */
export function apexDrain(standing: number, overflowing: boolean, t: Tuning): number {
  const d = standing * t.apex_drain_per_second;
  return overflowing ? d * t.apex_overflow_drain_mult : d;
}

/** Scales a per-tier-1 amount (HP, loot, score) to the given tier. */
export function atTier(tables: DepthTables, tier: number, base: number): number {
  return Math.trunc((base * tables.apexMult[tableIndex(tier)]!) / 1000);
}

/** How many times the ring of nests has widened at a depth (prototype-spec §3.6, #312). */
export function ringSteps(depth: number, t: Tuning): number {
  return Math.min(t.nest_ring_steps, Math.trunc((depth - 1) / t.nest_ring_depths));
}

/** The walk to the guild from a nest announced after `steps` widenings, in map units. */
export function nestRing(steps: number, t: Tuning): number {
  return t.nest_ring_start + steps * t.nest_ring_step;
}

/** The walk to the guild from a Hikui announced while the ring is this wide. */
export function apexWalk(ring: number, t: Tuning): number {
  return Math.max(t.apex_min_radius, Math.trunc((ring * t.apex_ring_percent) / 100));
}

/** How many nests are open or announced at once, the small one included. */
export function openNests(steps: number, t: Tuning): number {
  return Math.min(t.max_open_nests, t.start_open_nests + steps);
}
