import { firstStateSetup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import { mapScale } from "../src/mapScale.js";

describe("mapScale", () => {
  it("holds everything on the rings of the values the run is played with", () => {
    const tuning = {
      nest_ring_start: 1000,
      nest_ring_step: 200,
      small_nest_radius: 2600,
      apex_min_radius: 5000,
    };
    const near = mapScale(tuning);
    expect(near.nestView).toBeGreaterThan(2600);
    expect(near.apexView).toBeGreaterThan(5000);
    expect(near.nestView).toBeLessThan(near.apexView);

    const usual = mapScale();
    expect(usual.nestView).toBeGreaterThan(5000);
    expect(usual.apexView).toBeGreaterThan(7500);
    // 灯喰い that stand among the 闇だまり never narrow the view.
    expect(mapScale({ apex_ring_percent: 50, apex_min_radius: 1000 }).apexView).toBe(
      usual.nestView,
    );
  });

  it("takes the closest fight from the attack ranges, larger or smaller with them", () => {
    const usual = mapScale().closeRange;
    expect(usual).toBeGreaterThan(0);
    expect(mapScale({ range_percent: 300 }).closeRange).toBe(usual * 3);
    // The warrior of the first runs strikes from there.
    const first = firstStateSetup();
    expect(mapScale(first.tuning).closeRange).toBe(200);
  });
});
