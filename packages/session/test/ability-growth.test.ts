import { describe, expect, it } from "vitest";
import { defaultSetup, type Setup } from "@g-iolite/core";
import {
  createSession,
  abilityGrowthPreview,
  deriveAdjutantSeed,
  firstProfile,
  normalOriginFromProfile,
  replaySession,
  resolveSetupPreset,
  type SessionReplay,
} from "../src/index.js";

describe("debug-only ability growth (#467)", () => {
  const base = defaultSetup();
  const setup = { ...base, ability_levels: { snipe: 3 } };
  it("rejects raw headless, normal, normal origin and even raw empty levels", () => {
    expect(() => createSession({ seed: 1, setup })).toThrow(/ability_levels requires debug/);
    expect(() => createSession({ seed: 1, setup, playMode: "normal" })).toThrow(
      /ability_levels requires debug/,
    );
    expect(() =>
      createSession({
        seed: 1,
        setup,
        playMode: "normal",
        normalOrigin: normalOriginFromProfile(firstProfile()),
      }),
    ).toThrow(/ability_levels requires debug/);
    expect(() => createSession({ seed: 1, setup: { ...setup, ability_levels: {} } })).toThrow(
      /ability_levels requires debug/,
    );
  });
  it("rejects invalid raw shape before clone and preserves baseline for zero", () => {
    const invalid = { ...base, ability_levels: new Date(0) } as unknown as Setup;
    expect(() => createSession({ seed: 1, setup: invalid, playMode: "debug" })).toThrow(
      /ability_levels/,
    );
    expect(deriveAdjutantSeed(setup, 1)).toBe(deriveAdjutantSeed(base, 1));
    expect(
      createSession({
        seed: 1,
        setup: { ...base, ability_levels: { snipe: 0 } },
        playMode: "debug",
      }).getSetup(),
    ).toEqual(base);
  });
  it("provides only the grown ability IDs and resolver-derived caps to the debug chooser", () => {
    expect(abilityGrowthPreview(resolveSetupPreset("ability_slots_trial"))).toEqual([]);
    expect(abilityGrowthPreview(resolveSetupPreset("ability_growth_trial"))).toEqual([
      { ability: "snipe", level: 3, tpCap: 4 },
      { ability: "pin", level: 2, tpCap: 3 },
      { ability: "fireball", level: 1, tpCap: 2 },
      { ability: "quick_cast", level: 3, tpCap: 4 },
      { ability: "heal", level: 3, tpCap: 4 },
      { ability: "blessing", level: 3, tpCap: 4 },
    ]);
    expect(() => abilityGrowthPreview({ ...setup, ability_levels: { snipe: 4 } })).toThrow(
      /ability_levels/,
    );
  });

  it("preserves named trial and reconstructs actual debug replay", () => {
    const preset = resolveSetupPreset("ability_growth_trial");
    expect(preset.ability_levels?.snipe).toBe(3);
    const session = createSession({ seed: 1, setup: preset, playMode: "debug" });
    while (!session.over()) session.advanceBy(60_000);
    const replay = session.replay();
    expect(replay.play_mode).toBe("debug");
    expect(replay.setup.ability_levels).toEqual(preset.ability_levels);
    expect(replay).not.toHaveProperty("normal_origin");
    expect(replaySession(JSON.parse(JSON.stringify(replay)) as SessionReplay)).toEqual({
      replay,
      result: session.result(),
    });
  });
});
