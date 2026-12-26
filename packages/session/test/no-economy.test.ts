import { describe, expect, it } from "vitest";
import type { Setup } from "@g-iolite/core";
import {
  Session,
  firstProfile,
  isCurrentNormalReplay,
  normalOriginFromProfile,
  runFromProfile,
  replaySession,
} from "../src/index.js";

describe("canonical economy-free mode remains disconnected until normal switch (#595)", () => {
  it("rejects raw/debug canonical and a supplied normal setup that differs from its exact origin", () => {
    const profile = firstProfile(),
      base = runFromProfile(profile).setup,
      origin = normalOriginFromProfile(profile);
    const setup: Setup = { ...base, economy_rules: "none" };
    expect(() => new Session({ seed: 1, setup })).toThrow(
      /economy_rules requires an exact normal origin/,
    );
    expect(() => new Session({ seed: 1, setup, playMode: "debug" })).toThrow(
      /economy_rules requires an exact normal origin/,
    );
    expect(() => new Session({ seed: 1, setup, playMode: "normal" })).toThrow(
      /economy_rules requires an exact normal origin/,
    );
    expect(() => new Session({ seed: 1, setup, playMode: "normal", normalOrigin: origin })).toThrow(
      /normal plan/,
    );
    const normal = new Session({ seed: 1, playMode: "normal", normalOrigin: origin });
    expect(normal.getSetup().economy_rules).toBeUndefined();
    expect(normal.view().economy_rules).toBeUndefined();
    expect(normal.view().loot).toBeGreaterThan(0);
    expect(isCurrentNormalReplay(normal.replay())).toBe(true);
    const replay = { ...normal.replay(), setup };
    expect(isCurrentNormalReplay(replay)).toBe(false);
    expect(() => replaySession(replay)).toThrow(/normal plan/);
  });
});
