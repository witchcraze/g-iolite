import { EV_NEST_DESTROY, RULES_VERSION, type Setup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  adjutantKindForPreset,
  deriveAdjutantSeed,
  firstProfile,
  normalOriginFromProfile,
  replaySession,
  resolveSetupPreset,
  runFromProfile,
} from "../src/index.js";

describe("nest reward timing trial session (#495)", () => {
  const control = resolveSetupPreset("jobs_gold");
  const trial = resolveSetupPreset("nest_reward_trial");

  it("is identical to the existing Gold preparation except for its explicit flag, and shares its bot seed", () => {
    expect(trial).toEqual({ ...control, nest_reward_trial: true });
    expect(adjutantKindForPreset("nest_reward_trial")).toBe(adjutantKindForPreset("jobs_gold"));
    for (let q = 1; q <= trial.squad_jobs.length; q++) {
      expect(deriveAdjutantSeed(trial, q)).toBe(deriveAdjutantSeed(control, q));
    }
    const mutable = { ...trial };
    const session = new Session({ seed: 1, setup: mutable, playMode: "debug" });
    mutable.nest_reward_trial = false;
    expect(session.getSetup()).toEqual(trial);
    expect(session.replay().setup).toEqual(trial);
    for (const flag of [true, false]) {
      const setup = { ...control, nest_reward_trial: flag };
      expect(() => new Session({ seed: 1, setup })).toThrow(
        /nest_reward_trial requires debug play mode/,
      );
      expect(() => new Session({ seed: 1, setup, playMode: "normal" })).toThrow(
        /nest_reward_trial requires debug play mode/,
      );
    }
    expect(
      () =>
        new Session({
          seed: 1,
          setup: { ...trial, nest_reward_trial: "true" } as unknown as Setup,
          playMode: "debug",
        }),
    ).toThrow(/nest_reward_trial/);
    const profile = firstProfile();
    const normal = runFromProfile(profile);
    expect(normal.setup.nest_reward_trial).toBeUndefined();
    expect(
      () =>
        new Session({
          seed: 1,
          setup: { ...normal.setup, nest_reward_trial: true },
          playMode: "normal",
          normalOrigin: normalOriginFromProfile(profile),
        }),
    ).toThrow(/normal plan/);
  });

  it("delivers reward events and a separate receipt through real debug replay; rejects changed origin or rule version", () => {
    const s = new Session({ seed: 1, setup: trial, playMode: "debug" });
    s.setAllSquadAdjutants({ kind: adjutantKindForPreset("nest_reward_trial") });
    const events = [];
    while (!s.over()) {
      events.push(...s.advanceBy(60_000).events.filter((e) => e.kind === EV_NEST_DESTROY));
    }
    const replay = s.replay(),
      result = s.result();
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.v3 === 8000)).toBe(true);
    expect(events.length).toBe(result.nests_destroyed);
    expect(result.record.loot_nests_centi).toBe(events.length * 8000);
    expect(replay.play_mode).toBe("debug");
    expect(replay.setup).toEqual(trial);
    expect(replaySession(replay)).toEqual({ result, replay });
    expect(() => replaySession({ ...replay, play_mode: "normal" })).toThrow(/debug play mode/);
    const unmarked = { ...replay };
    delete unmarked.play_mode;
    expect(() => replaySession(unmarked)).toThrow(/debug play mode/);
    expect(() => replaySession({ ...replay, rules_version: RULES_VERSION - 1 })).toThrow(
      /rules version/,
    );
  });
});
