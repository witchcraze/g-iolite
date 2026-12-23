import { DEFAULT_TUNING, firstStateSetup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import { mapScale } from "../src/mapScale.js";

describe("mapScale", () => {
  it("takes the first and the last ring from the values the run is played with", () => {
    const usual = mapScale();
    expect(usual.firstRing).toBe(DEFAULT_TUNING.nest_ring_start);
    expect(usual.lastRing).toBe(5000);
    const tuning = { nest_ring_start: 1000, nest_ring_step: 200, nest_ring_steps: 3 };
    expect(mapScale(tuning)).toMatchObject({ firstRing: 1000, lastRing: 1600 });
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
