import { describe, expect, it } from "vitest";
import type { Setup } from "@g-iolite/core";
import {
  Session,
  firstProfile,
  isCurrentNormalReplay,
  normalRunStars,
  applyNormalRunResult,
  starsForRun,
  resolveSetupPreset,
  normalOriginFromProfile,
  runFromProfile,
  replaySession,
} from "../src/index.js";

describe("canonical economy-free normal switch (#596)", () => {
  it("rejects raw/debug canonical and a supplied normal setup that differs from its exact origin", () => {
    const profile = firstProfile(),
      base = runFromProfile(profile).setup,
      origin = normalOriginFromProfile(profile);
    const setup: Setup = { ...base, economy_rules: "none" };
    const forged = { ...setup, economy_rules: undefined };
    expect(() => new Session({ seed: 1, setup })).toThrow(
      /ability_rules requires an exact normal origin/,
    );
    expect(() => new Session({ seed: 1, setup, playMode: "debug" })).toThrow(
      /ability_rules requires an exact normal origin/,
    );
    expect(() => new Session({ seed: 1, setup, playMode: "normal" })).toThrow(
      /ability_rules requires an exact normal origin/,
    );
    expect(
      () => new Session({ seed: 1, setup: forged, playMode: "normal", normalOrigin: origin }),
    ).toThrow(/normal plan/);
    const normal = new Session({ seed: 1, playMode: "normal", normalOrigin: origin });
    expect(normal.getSetup().economy_rules).toBe("none");
    expect(normal.view().economy_rules).toBe("none");
    expect(normal.view().loot).toBe(0);
    expect(isCurrentNormalReplay(normal.replay())).toBe(true);
    const replay = { ...normal.replay(), setup: forged };
    expect(isCurrentNormalReplay(replay)).toBe(false);
    expect(() => replaySession(replay)).toThrow(/normal plan/);
  });
  it("awards the first-squad minimum only to a completed canonical run", () => {
    const p = firstProfile();
    const s = new Session({
      seed: 1,
      playMode: "normal",
      normalOrigin: normalOriginFromProfile(p),
    });
    expect(normalRunStars(s.result(), s.replay())).toBeNull();
    expect(applyNormalRunResult(p, s.result(), s.replay())).toBe(p);
    while (!s.over()) s.stepOnce();
    const result = s.result(),
      replay = s.replay();
    expect(starsForRun(result).total).toBeLessThan(3);
    const reward = normalRunStars(result, replay);
    expect(reward).toEqual({
      ...starsForRun(result),
      total: 3,
      completion_bonus: 3 - starsForRun(result).total,
    });
    expect(applyNormalRunResult(p, result, replay).stars).toBe(3);
    expect(normalRunStars({ ...result, score: 100 }, replay)).toEqual(
      starsForRun({ ...result, score: 100 }),
    );
    expect(
      applyNormalRunResult({ ...p, stars: Number.MAX_SAFE_INTEGER }, result, replay).stars,
    ).toBe(Number.MAX_SAFE_INTEGER);
    for (const invalid of [
      { ...replay, play_mode: "debug" as const },
      { ...replay, normal_economy_schema_version: undefined },
      { ...replay, normal_origin: undefined },
      {
        ...replay,
        setup: { ...replay.setup, tuning: { ...replay.setup.tuning, start_loot: 100 } },
      },
      { ...replay, setup: { ...replay.setup, ability_rules: undefined } },
      { ...replay, rules_version: 40 },
      { ...replay, hash: "forged" },
    ])
      expect(normalRunStars(result, invalid)).toBeNull();
    const d = new Session({ seed: 1, setup: resolveSetupPreset("first_state"), playMode: "debug" });
    while (!d.over()) d.stepOnce();
    expect(normalRunStars(d.result(), d.replay())).toBeNull();
  });
});
