import { describe, expect, it } from "vitest";
import { houseSize } from "../src/mapArt.js";

describe("houseSize (#301)", () => {
  it("is about twice as wide as the people, however small they are drawn", () => {
    // The drawn radius of an adventurer, and the pixels a world unit takes.
    for (const [radius, scale] of [
      [200, 0.12],
      [116, 0.12],
      [10.5 / 0.05, 0.05],
      [7.875 / 0.036, 0.036],
    ] as const) {
      const ratio = houseSize(radius, scale) / radius;
      expect(ratio).toBeGreaterThanOrEqual(2);
      expect(ratio).toBeLessThanOrEqual(2.5);
      expect(houseSize(radius, scale) * 2 * scale).toBeGreaterThanOrEqual(34);
    }
  });

  it("never gets narrower than 34 px on the screen", () => {
    expect(houseSize(100, 0.01) * 2 * 0.01).toBeCloseTo(34);
  });
});
