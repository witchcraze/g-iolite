import {
  Condition,
  EffectKind,
  defaultContent,
  jobIndex,
  type NestView,
  type View,
} from "@g-iolite/core";
import { jobSpeed } from "./reactive.js";

const CONTENT = defaultContent();

interface Affinity {
  /** Relative group/single specialization, not an absolute damage estimate. */
  readonly group: number;
  readonly single: number;
  readonly fast: number;
  readonly ranged: number;
}

/**
 * Estimate from the squad's actual surviving members, not its prepared job
 * or a profile label. The trial has no equipped abilities: use always-on
 * native splash as a deliberately rough cue (#372/#390). No exact future
 * damage or stage is inferred; range is from View, speed uses the same
 * default job estimate as travel().
 */
function affinity(v: View, squad: number): Affinity | undefined {
  let power = 0;
  let group = 0;
  let fast = 0;
  let ranged = 0;
  for (const a of v.adventurers) {
    if (a.squad !== squad || a.downed) continue;
    const dps = Math.max(1, Math.trunc((a.attack * 10) / Math.max(1, a.interval)));
    const job = CONTENT.jobs[jobIndex(CONTENT, a.job)];
    let splash = 0;
    for (const e of job?.effects ?? []) {
      if (e.kind === EffectKind.Splash && e.cond === Condition.Always) splash += e.amount;
    }
    // The trial's default cap allows three additional nearby targets. Sum
    // native splash by each actual member's power before capping the squad's
    // relative affinity. Density may not last long enough to hit all three.
    group += dps * splash * 3;
    // Range gives time to intercept fast enemies; walking speed matters
    // too. The scales are the basic archer's range and the fast enemy's speed.
    fast +=
      dps *
      Math.trunc(
        (Math.min(100, Math.trunc((a.range * 100) / 150)) +
          Math.min(100, Math.trunc((jobSpeed(a.job) * 100) / 18))) /
          2,
      );
    // Longer reach reduces the time a squad spends under unanswered fire;
    // movement makes short-range members less vulnerable while closing in.
    ranged +=
      dps *
      Math.trunc(
        (3 * Math.min(100, Math.trunc((a.range * 100) / 170)) +
          Math.min(100, Math.trunc((jobSpeed(a.job) * 100) / 18))) /
          4,
      );
    power += dps;
  }
  if (power <= 0) return undefined;
  const crowd = Math.min(100, Math.trunc(group / power));
  return {
    group: crowd,
    single: 100 - crowd,
    fast: Math.trunc(fast / power),
    ranged: Math.trunc(ranged / power),
  };
}

/**
 * A mismatch penalty from 0..100 per mille of the old raid-time rank.
 * Already announced MarkerView is the actual plan, including weight and
 * swarm/sequence. If none is visible, use only the current tendency at
 * half strength: the next undecided wave can advance phase (#413/#414).
 *
 * Classifying the demand (rather than assuming exact DPS/clear time) is
 * intentional. A mage has single-target damage too; the group/single
 * affinity is a relative tie-break among otherwise viable targets.
 */
function mismatch(v: View, n: NestView, a: Affinity): number {
  const c = n.composition;
  if (c === undefined) return 0;
  let total = 0;
  let crowd = 0;
  let strong = 0;
  let fast = 0;
  let ranged = 0;
  for (const m of v.markers) {
    if (m.nest !== n.id || m.kind_counts === undefined || m.weight === undefined) continue;
    total += m.count * m.weight;
    if (m.swarm && m.count > 1) crowd += m.count * m.weight;
    strong += m.kind_counts.strong * m.weight;
    fast += m.kind_counts.fast * m.weight;
    ranged += (m.kind_counts.ranged ?? 0) * m.weight;
  }
  const observed = total > 0;
  const crowdDemand = observed ? Math.trunc((crowd * 100) / total) : c.swarm_percent;
  const strongDemand = observed ? Math.trunc((strong * 100) / total) : c.kind_percent.strong;
  const fastDemand = observed ? Math.trunc((fast * 100) / total) : c.kind_percent.fast;
  const rangedDemand = observed ? Math.trunc((ranged * 100) / total) : (c.kind_percent.ranged ?? 0);
  const risk = Math.trunc(
    (crowdDemand * (100 - a.group) +
      strongDemand * (100 - a.single) +
      fastDemand * (100 - a.fast) +
      rangedDemand * (100 - a.ranged)) /
      Math.max(100, crowdDemand + strongDemand + fastDemand + rangedDemand),
  );
  return observed ? risk : Math.trunc(risk / 2);
}

/** Only the opt-in source exposes composition. Do not allocate a scorer in old runs. */
export function compositionPenalty(
  v: View,
  squad: number,
): ((nest: NestView) => number) | undefined {
  if (!v.nests.some((n) => n.composition !== undefined)) return undefined;
  const a = affinity(v, squad);
  if (a === undefined) return undefined;
  return (n) => mismatch(v, n, a);
}
