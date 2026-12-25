import { GODDESS_TRIAL_NAMES, SETUP_PRESET_NAMES, goddessRoster } from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import { goddessLaunchGroups, setupLaunchGroups } from "../src/debugLaunch.js";
import { debugRunSearch, parseRunUrl } from "../src/url.js";

describe("native grouped debug choices", () => {
  it("lists each current setup exactly once, with legacy default first", () => {
    const groups = setupLaunchGroups();
    expect(groups.every((group) => group.options.length > 0)).toBe(true);
    const values = groups.flatMap((group) => group.options.map((option) => option.value));
    expect(values[0]).toBe("default");
    expect(values.slice().sort()).toEqual([...SETUP_PRESET_NAMES].sort());
    for (const value of SETUP_PRESET_NAMES) {
      expect(parseRunUrl(debugRunSearch(value, "7", true))).toMatchObject({
        mode: "debug",
        setupPreset: value,
        explicitSeed: 7,
        debug: true,
      });
    }
  });

  it("retains exactly every goddess trial and roster ID and the unselected default", () => {
    const groups = goddessLaunchGroups();
    const values = groups.flatMap((group) => group.options.map((option) => option.value));
    expect(groups.every((group) => group.options.length > 0)).toBe(true);
    expect(values[0]).toBe("");
    expect(values.slice().sort()).toEqual(
      ["", ...GODDESS_TRIAL_NAMES, ...goddessRoster().map((r) => r.id)].sort(),
    );
    for (const goddess of GODDESS_TRIAL_NAMES) {
      expect(parseRunUrl(debugRunSearch("ability_tp_trial", "7", false, goddess))).toMatchObject({
        goddessTrial: goddess,
        explicitSeed: 7,
      });
    }
    expect(
      parseRunUrl("?mode=debug&setup=default&goddess=shared_ability_tp").goddessTrialWasInvalid,
    ).toBe(true);
    for (const entry of goddessRoster()) {
      const selection = { id: entry.id, growth: { capacity: 2, reaction: 1 } };
      expect(parseRunUrl(debugRunSearch("default", "7", true, selection))).toMatchObject({
        rosterTrial: selection,
        explicitSeed: 7,
      });
    }
  });
});
