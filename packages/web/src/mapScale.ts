import type { TuningOverrides } from "@g-iolite/core";
import { defaultContent, nestRing, resolveTuning } from "@g-iolite/session";

/** Room beyond the farthest place in the view, for its marks. */
export const VIEW_ROOM = 600;

/** The lengths of a run, in world units, that decide how large the map draws things. */
export interface MapScale {
  /** The ring of the 闇だまり at the start of the run, and once it is as wide as it gets. */
  readonly firstRing: number;
  readonly lastRing: number;
  /** The shortest attack range of either side: whoever comes this close is in a fight. */
  readonly closeRange: number;
}

/** Reads the lengths from the values the run is played with; without any, from the defaults. */
export function mapScale(overrides?: TuningOverrides): MapScale {
  const { tuning } = resolveTuning(overrides);
  const { jobs, enemies } = defaultContent();
  const ranges = [...jobs, ...enemies].filter((one) => one.attack > 0).map((one) => one.range);
  return {
    firstRing: nestRing(0, tuning),
    lastRing: nestRing(tuning.nest_ring_steps, tuning),
    closeRange: (Math.min(...ranges) * tuning.range_percent) / 100,
  };
}
