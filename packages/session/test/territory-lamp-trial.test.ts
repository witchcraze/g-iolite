import { describe, expect, it } from "vitest";
import { Session, resolveSetupPreset, replaySession, deriveAdjutantSeed } from "../src/index.js";

describe("named territory lamp trial (#582)", () => {
  it("changes only the explicit debug flag and rejects its presence in normal/headless", () => {
    const setup = resolveSetupPreset("territory_lamp_trial"),
      control = resolveSetupPreset("stage4_bronze");
    expect(setup).toEqual({ ...control, territory_lamp_trial: true });
    expect(deriveAdjutantSeed(setup, 1)).toBe(deriveAdjutantSeed(control, 1));
    for (const flag of [true, false]) {
      const wrong = { ...control, territory_lamp_trial: flag };
      expect(() => new Session({ seed: 1, setup: wrong })).toThrow(/debug play mode/);
      expect(() => new Session({ seed: 1, setup: wrong, playMode: "normal" })).toThrow(
        /debug play mode/,
      );
    }
    const s = new Session({ seed: 1, setup, playMode: "debug" });
    expect(s.view().territory_lamps).toEqual([]);
    expect(s.getSetup()).toEqual(setup);
    while (!s.over()) s.stepOnce();
    expect(replaySession(s.replay()).result).toEqual(s.result());
  });
});
