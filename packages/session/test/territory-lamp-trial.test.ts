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

describe("named site strike candidate (#583)", () => {
  it("adds only the new debug flag, leaves bot seed and ordinary mode untouched, replays actual hits", () => {
    const setup = resolveSetupPreset("territory_site_strike_trial"),
      control = resolveSetupPreset("territory_lamp_trial");
    expect(setup).toEqual({ ...control, territory_site_strike_trial: true });
    for (let squad = 1; squad <= 4; squad++)
      expect(deriveAdjutantSeed(setup, squad)).toBe(deriveAdjutantSeed(control, squad));
    for (const flag of [true, false]) {
      const wrong = { ...resolveSetupPreset("stage4_bronze"), territory_site_strike_trial: flag };
      expect(() => new Session({ seed: 1, setup: wrong })).toThrow();
      expect(() => new Session({ seed: 1, setup: wrong, playMode: "normal" })).toThrow();
    }
    const s = new Session({ seed: 1, setup, playMode: "debug" });
    expect(s.getSetup()).toEqual(setup);
    s.setAllSquadAdjutants({ kind: "apprentice_goddess" });
    while (!s.over()) s.stepOnce();
    expect(s.view().site_strikes!.guild_hits).toBeGreaterThan(0);
    expect(replaySession(s.replay()).result).toEqual(s.result());
  });
});

describe("named guild normalization trial (#590)", () => {
  it("same preparation and seed namespace, true/false flag prohibited outside debug, exact replay with actual hits", () => {
    const setup = resolveSetupPreset("territory_site_strike_guild_normalized"),
      control = resolveSetupPreset("territory_site_strike_trial");
    expect(setup).toEqual({ ...control, territory_site_strike_guild_normalized: true });
    for (let squad = 1; squad <= 4; squad++)
      expect(deriveAdjutantSeed(setup, squad)).toBe(deriveAdjutantSeed(control, squad));
    for (const flag of [true, false]) {
      const wrong = { ...control, territory_site_strike_guild_normalized: flag };
      expect(() => new Session({ seed: 1, setup: wrong })).toThrow(/debug play mode/);
      expect(() => new Session({ seed: 1, setup: wrong, playMode: "normal" })).toThrow(
        /debug play mode/,
      );
    }
    const falseOnly = {
      ...resolveSetupPreset("stage4_bronze"),
      territory_site_strike_guild_normalized: false,
    };
    expect(() => new Session({ seed: 1, setup: falseOnly })).toThrow(/debug play mode/);
    expect(() => new Session({ seed: 1, setup: falseOnly, playMode: "normal" })).toThrow(
      /debug play mode/,
    );
    const s = new Session({ seed: 1, setup, playMode: "debug" });
    expect(s.getSetup()).toEqual(setup);
    s.setAllSquadAdjutants({ kind: "apprentice_goddess" });
    while (!s.over()) s.stepOnce();
    expect(s.view().site_strikes!.guild_hits).toBeGreaterThan(0);
    expect(replaySession(s.replay()).result).toEqual(s.result());
  });
});
