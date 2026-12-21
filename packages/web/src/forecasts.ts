import type { Vec, View } from "@g-iolite/core";
import { apexKindLabel, compassDirection, formatRemainingSeconds } from "./labels.js";

export type ForecastKind = "apex" | "nest" | "spawn";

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
      detail: `${direction}・#${nest.id}`,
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
      detail: `${direction}・${marker.count}体`,
    });
  }

  const kindPriority: Readonly<Record<ForecastKind, number>> = {
    apex: 0,
    nest: 1,
    spawn: 2,
  };
  items.sort((a, b) => {
    if (a.remainingTicks !== b.remainingTicks) {
      return a.remainingTicks - b.remainingTicks;
    }
    return kindPriority[a.kind] - kindPriority[b.kind];
  });

  return items;
}
