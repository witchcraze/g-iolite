import type {
  EnemyKindAmounts,
  MarkerView,
  NestProfile,
  NestView,
  Vec,
  View,
} from "@g-iolite/core";
import { apexKindLabel, compassDirection, formatRemainingSeconds } from "./labels.js";

export const NEST_PROFILE_LABELS: Readonly<Record<NestProfile, string>> = {
  group: "群れ",
  strong: "強敵",
  fast: "速敵",
};

/** Always use the same kind order for current tendencies and actual scheduled counts. */
export function kindBreakdown(amounts: Readonly<EnemyKindAmounts>, suffix = ""): string {
  return `普${amounts.normal} 強${amounts.strong} 速${amounts.fast}${amounts.ranged === undefined ? "" : ` 遠${amounts.ranged}`}${suffix}`;
}

/** Marker weight is per enemy, in thousandths, not its head count or predicted HP. */
export function markerWeight(weight: number): string {
  return `×${weight / 1000}`;
}

export interface NextNestWave {
  readonly tick: number;
  readonly kinds: Readonly<EnemyKindAmounts>;
  /** A range only if the markers due at this same tick have different weights. */
  readonly weights: readonly number[];
  readonly unknownWeight: boolean;
}

/** The closest published tick per nest. Several markers may be due together at
 * exactly the same place. Never use the nest's current rates to fill in a plan. */
export function nextNestWaves(view: View): ReadonlyMap<number, NextNestWave> {
  const byNest = new Map<number, MarkerView[]>();
  for (const marker of view.markers) {
    if (marker.tick < view.tick || marker.kind_counts === undefined) continue;
    const due = byNest.get(marker.nest);
    if (due === undefined || marker.tick < due[0]!.tick) {
      byNest.set(marker.nest, [marker]);
    } else if (marker.tick === due[0]!.tick) {
      due.push(marker);
    }
  }
  const out = new Map<number, NextNestWave>();
  for (const [nest, due] of byNest) {
    const kinds: EnemyKindAmounts = { normal: 0, strong: 0, fast: 0 };
    const weights = new Set<number>();
    let unknownWeight = false;
    for (const marker of due) {
      kinds.normal += marker.kind_counts!.normal;
      kinds.strong += marker.kind_counts!.strong;
      kinds.fast += marker.kind_counts!.fast;
      if (marker.kind_counts!.ranged !== undefined)
        kinds.ranged = (kinds.ranged ?? 0) + marker.kind_counts!.ranged;
      if (marker.weight === undefined) unknownWeight = true;
      else weights.add(marker.weight);
    }
    out.set(nest, {
      tick: due[0]!.tick,
      kinds,
      weights: [...weights].sort((a, b) => a - b),
      unknownWeight,
    });
  }
  return out;
}

export function waveWeight(wave: NextNestWave): string {
  const low = wave.weights[0];
  const high = wave.weights.at(-1);
  if (wave.unknownWeight || low === undefined || high === undefined) return "不明";
  return low === high ? markerWeight(low) : `${markerWeight(low)}〜${markerWeight(high)}`;
}

/** The actual public values, not the fixed profile's initial candidate table. */
export function nestTendency(nest: NestView): string {
  const c = nest.composition;
  return c === undefined
    ? ""
    : `${NEST_PROFILE_LABELS[c.profile]}・傾向 ${kindBreakdown(c.kind_percent, "%")}・群れ率${c.swarm_percent}% 配分${c.allocation_weight}`;
}

/** The cutoff is about new reservations, not the exact disappearance time. */
export function nestRenewalLabel(nest: NestView, tick: number): string {
  const at = nest.stop_reservations_at;
  if (at === undefined) return "";
  return tick < at
    ? `更新予告・予約停止まで${formatRemainingSeconds(at, tick)}`
    : "更新待ち・残りの予約を排出";
}

export type ForecastKind = "apex" | "nest" | "spawn" | "renewal";

export interface ForecastItem {
  readonly kind: ForecastKind;
  readonly targetTick: number;
  readonly remainingTicks: number;
  readonly remainingLabel: string;
  readonly direction: string;
  readonly pos: Vec;
  readonly title: string;
  readonly detail: string;
}

/**
 * Extracts active pre-appearance forecasts (Hikui, unopened nests, and spawn markers)
 * directly from a View snapshot without recomputing any simulation rules.
 */
export function extractForecasts(view: View): ForecastItem[] {
  const items: ForecastItem[] = [];
  const gx = view.guild.x;
  const gy = view.guild.y;

  for (const apex of view.apexes) {
    if (apex.present) {
      continue;
    }
    const remainingTicks = Math.max(0, apex.appears_at - view.tick);
    const direction = compassDirection(apex.pos.x - gx, apex.pos.y - gy);
    items.push({
      kind: "apex",
      targetTick: apex.appears_at,
      remainingTicks,
      remainingLabel: formatRemainingSeconds(apex.appears_at, view.tick),
      direction,
      pos: apex.pos,
      title: `灯喰い予告（段${apex.tier}）`,
      detail: `${direction}・${apexKindLabel(apex.kind)}`,
    });
  }

  for (const nest of view.nests) {
    if (nest.stop_reservations_at !== undefined) {
      const targetTick = nest.stop_reservations_at;
      const direction = compassDirection(nest.pos.x - gx, nest.pos.y - gy);
      items.push({
        kind: "renewal",
        targetTick,
        remainingTicks: Math.max(0, targetTick - view.tick),
        remainingLabel: formatRemainingSeconds(targetTick, view.tick),
        direction,
        pos: nest.pos,
        title: "闇だまり更新",
        detail: `${direction}・#${nest.id}・${nestRenewalLabel(nest, view.tick)}`,
      });
    }
    if (nest.open) {
      continue;
    }
    const remainingTicks = Math.max(0, nest.opens_at - view.tick);
    const direction = compassDirection(nest.pos.x - gx, nest.pos.y - gy);
    items.push({
      kind: "nest",
      targetTick: nest.opens_at,
      remainingTicks,
      remainingLabel: formatRemainingSeconds(nest.opens_at, view.tick),
      direction,
      pos: nest.pos,
      title: "闇だまり出現予告",
      detail: `${direction}・#${nest.id}${nest.composition === undefined ? "" : `・${nestTendency(nest)}`}`,
    });
  }

  for (const marker of view.markers) {
    if (marker.tick < view.tick) {
      continue;
    }
    const remainingTicks = Math.max(0, marker.tick - view.tick);
    const direction = compassDirection(marker.pos.x - gx, marker.pos.y - gy);
    items.push({
      kind: "spawn",
      targetTick: marker.tick,
      remainingTicks,
      remainingLabel: formatRemainingSeconds(marker.tick, view.tick),
      direction,
      pos: marker.pos,
      title: marker.swarm ? "敵の群れ予告" : "敵の出現予告",
      detail: `${direction}・${marker.count}体${marker.kind_counts === undefined ? "" : `・#${marker.nest} 予定 ${kindBreakdown(marker.kind_counts)}${marker.weight === undefined ? "" : `・1体重み${markerWeight(marker.weight)}`}`}`,
    });
  }

  const kindPriority: Readonly<Record<ForecastKind, number>> = {
    apex: 0,
    nest: 1,
    spawn: 2,
    renewal: 3,
  };
  items.sort((a, b) => {
    if (a.remainingTicks !== b.remainingTicks) {
      return a.remainingTicks - b.remainingTicks;
    }
    return kindPriority[a.kind] - kindPriority[b.kind];
  });

  return items;
}
