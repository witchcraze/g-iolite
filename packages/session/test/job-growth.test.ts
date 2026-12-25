import { describe, expect, it } from "vitest";
import { firstStateSetup, type Setup } from "@g-iolite/core";
import {
  createSession,
  deriveAdjutantSeed,
  firstProfile,
  normalOriginFromProfile,
  replaySession,
  resolveSetupPreset,
  type SessionReplay,
} from "../src/index.js";

describe("debug-only job growth (#175)", () => {
  it("rejects raw headless, normal, and normal-origin attempts", () => {
    const setup = { ...firstStateSetup(), job_levels: { warrior: 1 } };
    expect(() => createSession({ seed: 1, setup })).toThrow(/job_levels requires debug/);
    expect(() => createSession({ seed: 1, setup, playMode: "normal" })).toThrow(
      /job_levels requires debug/,
    );
    expect(() =>
      createSession({
        seed: 1,
        setup,
        playMode: "normal",
        normalOrigin: normalOriginFromProfile(firstProfile()),
      }),
    ).toThrow(/job_levels requires debug/);
    expect(() => createSession({ seed: 1, setup: { ...setup, job_levels: {} } })).toThrow(
      /job_levels requires debug/,
    );
  });

  it("rejects invalid raw shape instead of silently spreading to an empty object", () => {
    const setup = { ...firstStateSetup(), job_levels: new Date() } as unknown as Setup;
    expect(() => createSession({ seed: 1, setup, playMode: "debug" })).toThrow(/job_levels/);
  });

  it("normalizes zero, retains legacy bot seed, and reconstructs a grown debug run", () => {
    const base = firstStateSetup();
    const setup = { ...base, job_levels: { warrior: 1 } };
    expect(deriveAdjutantSeed(setup, 1)).toBe(deriveAdjutantSeed(base, 1));
    expect(
      createSession({
        seed: 1,
        setup: { ...base, job_levels: { warrior: 0 } },
        playMode: "debug",
      }).getSetup(),
    ).toEqual(base);
    const session = createSession({ seed: 1, setup, playMode: "debug" });
    expect(session.getSetup()).toEqual(setup);
    while (!session.over()) session.advanceBy(60_000);
    const replay = session.replay();
    expect(replay.play_mode).toBe("debug");
    expect(replay.setup.job_levels).toEqual({ warrior: 1 });
    expect(replay).not.toHaveProperty("normal_origin");
    expect(replaySession(JSON.parse(JSON.stringify(replay)) as SessionReplay)).toEqual({
      replay,
      result: session.result(),
    });
    const preset = resolveSetupPreset("job_growth_trial");
    expect(Object.keys(preset.job_levels ?? {})).toHaveLength(4);
  });
});
