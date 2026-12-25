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

  it("keeps the two measured ranged comparison IDs named and separate from the accelerated gate", () => {
    const group = setupLaunchGroups().find((g) => g.label === "敵・闇だまり・攻略報酬")!;
    expect(group.options.filter((o) => o.value.startsWith("ranged_"))).toEqual([
      { value: "ranged_enemy_trial", label: "進行早送り・新種確認（試遊）" },
      { value: "ranged_early_trial", label: "遠撃ち5%早期露出・索敵の対照（段4銅・試遊）" },
      {
        value: "ranged_standoff_trial",
        label: "遠撃ち5%早期露出・射程内索敵の候補（段4銅・試遊）",
      },
    ]);
    expect(parseRunUrl("?mode=debug&ranged_standoff_trial=standoff")).toMatchObject({
      autoStart: false,
      setupPreset: "default",
    });
    expect(parseRunUrl("?mode=debug&seed=1&ranged_standoff_trial=standoff")).toMatchObject({
      setupPreset: "default",
    });
    expect(
      parseRunUrl("?mode=debug&setup=ranged_early_trial&ranged_standoff_trial=standoff"),
    ).toMatchObject({ setupPreset: "ranged_early_trial" });
    expect(parseRunUrl("?mode=normal&setup=ranged_standoff_trial&seed=1")).toMatchObject({
      mode: "normal",
      setupPreset: "default",
      ignoredDebugParams: true,
    });
  });

  it("lists only named cancelled-wave payout candidates in the enemy/reward group", () => {
    const group = setupLaunchGroups().find((g) => g.label === "敵・闇だまり・攻略報酬")!;
    expect(
      group.options.filter((x) => x.value.endsWith("_cancelled_wave_payout")).map((x) => x.value),
    ).toEqual(["stage4_bronze_cancelled_wave_payout", "stage5_slots_1_cancelled_wave_payout"]);
    expect(parseRunUrl("?mode=debug&seed=1&cancelled_wave_payout_trial=true")).toMatchObject({
      setupPreset: "default",
    });
    expect(
      parseRunUrl("?mode=normal&setup=stage4_bronze_cancelled_wave_payout&seed=1"),
    ).toMatchObject({
      mode: "normal",
      setupPreset: "default",
      ignoredDebugParams: true,
    });
    expect(
      parseRunUrl("?mode=debug&setup=stage4_bronze&cancelled_wave_payout_trial=true"),
    ).toMatchObject({ setupPreset: "stage4_bronze" });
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
      const setup =
        goddess === "shared_local_intercept" ? "ranged_standoff_trial" : "ability_tp_trial";
      expect(parseRunUrl(debugRunSearch(setup, "7", false, goddess))).toMatchObject({
        goddessTrial: goddess,
        explicitSeed: 7,
      });
    }
    expect(
      parseRunUrl("?mode=debug&setup=default&goddess=shared_ability_tp").goddessTrialWasInvalid,
    ).toBe(true);
    expect(
      parseRunUrl("?mode=debug&setup=ranged_early_trial&goddess=shared_local_intercept")
        .goddessTrialWasInvalid,
    ).toBe(true);
    expect(
      parseRunUrl(
        "?mode=debug&setup=stage4_bronze_cancelled_wave_payout&goddess=shared_local_intercept",
      ).goddessTrialWasInvalid,
    ).toBe(true);
    expect(
      parseRunUrl("?mode=normal&setup=ranged_standoff_trial&goddess=shared_local_intercept"),
    ).toMatchObject({ mode: "normal", ignoredDebugParams: true, setupPreset: "default" });
    for (const entry of goddessRoster()) {
      const selection = { id: entry.id, growth: { capacity: 2, reaction: 1 } };
      expect(parseRunUrl(debugRunSearch("default", "7", true, selection))).toMatchObject({
        rosterTrial: selection,
        explicitSeed: 7,
      });
    }
  });
});
