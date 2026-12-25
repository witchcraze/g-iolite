import { describe, expect, it } from "vitest";
import { type Setup } from "@g-iolite/core";
import {
  createSession,
  deriveAdjutantSeed,
  firstProfile,
  normalOriginFromProfile,
  replaySession,
  resolveSetupPreset,
  type SessionReplay,
} from "../src/index.js";

describe("debug-only individual technique growth (#466)", () => {
  it("rejects raw normal/headless or malformed trial fields before cloning", () => {
    const setup = resolveSetupPreset("ultimate_growth_trial");
    expect(() => createSession({ seed: 1, setup })).toThrow(/ultimate_levels requires debug/);
    expect(() => createSession({ seed: 1, setup, playMode: "normal" })).toThrow(
      /ultimate_levels requires debug/,
    );
    expect(() =>
      createSession({
        seed: 1,
        setup,
        playMode: "normal",
        normalOrigin: normalOriginFromProfile(firstProfile()),
      }),
    ).toThrow(/ultimate_levels requires debug/);
    expect(() => createSession({ seed: 1, setup: { ...setup, ultimate_levels: {} } })).toThrow(
      /ultimate_levels requires debug/,
    );
    const malformed = { ...setup, ultimate_levels: new Date() } as unknown as Setup;
    expect(() => createSession({ seed: 1, setup: malformed, playMode: "debug" })).toThrow(
      /ultimate_levels/,
    );
  });

  it("rejects even zero or empty raw levels with a new roster normal origin", () => {
    const normalOrigin = normalOriginFromProfile(firstProfile());
    const normal = createSession({ seed: 1, playMode: "normal", normalOrigin });
    const setup = normal.getSetup();
    expect(setup.ultimate_levels).toBeUndefined();
    expect(normal.replay().normal_origin?.goddess_schema_version).toBe(1);
    const rawLevels: readonly Readonly<Record<string, number>>[] = [{}, { paladin: 0 }];
    for (const ultimate_levels of rawLevels) {
      expect(() =>
        createSession({
          seed: 1,
          setup: { ...setup, ultimate_levels },
          playMode: "normal",
          normalOrigin,
        }),
      ).toThrow(/ultimate_levels requires debug/);
    }
  });

  it("retains the old seed, normalizes zeros and reconstructs the debug run", () => {
    const growth = resolveSetupPreset("ultimate_growth_trial");
    const base = resolveSetupPreset("jobs_gold_ultimate");
    expect(deriveAdjutantSeed(growth, 1)).toBe(deriveAdjutantSeed(base, 1));
    expect(
      createSession({
        seed: 1,
        setup: { ...base, ultimate_levels: { paladin: 0 } },
        playMode: "debug",
      }).getSetup(),
    ).toEqual(base);
    const session = createSession({ seed: 3, setup: growth, playMode: "debug" });
    expect(session.getSetup()).toEqual(growth);
    while (!session.over()) session.advanceBy(60_000);
    const replay = session.replay();
    expect(replay.play_mode).toBe("debug");
    expect(replay.setup.ultimate_levels).toEqual(growth.ultimate_levels);
    expect(replay).not.toHaveProperty("normal_origin");
    expect(replaySession(JSON.parse(JSON.stringify(replay)) as SessionReplay)).toEqual({
      replay,
      result: session.result(),
    });
  });
});
