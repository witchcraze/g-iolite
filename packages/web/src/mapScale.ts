import type { TuningOverrides } from "@g-iolite/core";
import { apexWalk, defaultContent, nestRing, resolveTuning } from "@g-iolite/session";

/** Room beyond the farthest place in the view, for its marks. */
export const VIEW_ROOM = 600;

/** The lengths of a run, in world units, that decide how large the map draws things. */
export interface MapScale {
  /** The room around the guild that shows every 闇だまり. */
  readonly nestView: number;
  /** The same with every 灯喰い, which can stand farther out. */
  readonly apexView: number;
  /** The shortest attack range of either side: whoever comes this close is in a fight. */
  readonly closeRange: number;
}

/** Reads the lengths from the values the run is played with; without any, from the defaults. */
export function mapScale(overrides?: TuningOverrides): MapScale {
  const { tuning } = resolveTuning(overrides);
  const { jobs, enemies } = defaultContent();
  const ranges = [...jobs, ...enemies].filter((one) => one.attack > 0).map((one) => one.range);
  // The widest the ring gets, from the start of the run (#300 is to follow the ring).
  const ring = nestRing(tuning.nest_ring_steps, tuning);
  const nests = Math.max(ring, tuning.small_nest_radius);
  return {
    nestView: nests + VIEW_ROOM,
    apexView: Math.max(nests, apexWalk(ring, tuning)) + VIEW_ROOM,
    closeRange: (Math.min(...ranges) * tuning.range_percent) / 100,
  };
}
