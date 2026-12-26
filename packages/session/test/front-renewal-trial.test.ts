import { EV_NEST_RENEWAL_NOTICE, EV_NEST_RETIRE, RULES_VERSION, type Setup } from "@g-iolite/core";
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

describe("front renewal trial Session (#500)", () => {
  const control = resolveSetupPreset("guild_attack_trial");
  const trial = resolveSetupPreset("front_renewal_trial");
  it("keeps its control setup and derived bot seeds; validates raw debug gate and normal origin", () => {
    expect(trial).toEqual({ ...control, front_renewal_trial: true });
    expect(adjutantKindForPreset("front_renewal_trial")).toBe(
      adjutantKindForPreset("guild_attack_trial"),
    );
    for (let q = 1; q <= trial.squad_jobs.length; q++) {
      expect(deriveAdjutantSeed(trial, q)).toBe(deriveAdjutantSeed(control, q));
    }
    const raw = { ...trial };
    const s = new Session({ seed: 1, setup: raw, playMode: "debug" });
    raw.front_renewal_trial = false;
    expect(s.getSetup()).toEqual(trial);
    expect(s.replay().setup).toEqual(trial);
    // No other debug flag is needed to prove the raw false flag is gated.
    const normal = runFromProfile(firstProfile());
    const { territory_rules, ..._legacy } = normal.setup;
    void _legacy;
    const legacy = resolveSetupPreset("first_state");
    expect(territory_rules).toBe("normalized");
    for (const flag of [true, false]) {
      const setup = { ...legacy, front_renewal_trial: flag };
      expect(() => new Session({ seed: 1, setup })).toThrow(/front_renewal_trial requires debug/);
      expect(() => new Session({ seed: 1, setup, playMode: "normal" })).toThrow(
        /front_renewal_trial requires debug/,
      );
    }
    expect(normal.setup.front_renewal_trial).toBeUndefined();
    expect(
      () =>
        new Session({
          seed: 1,
          setup: { ...normal.setup, front_renewal_trial: true },
          playMode: "normal",
          normalOrigin: normalOriginFromProfile(firstProfile()),
        }),
    ).toThrow(/normal plan/);
    expect(
      () =>
        new Session({
          seed: 1,
          setup: { ...trial, front_renewal_trial: "true" } as unknown as Setup,
          playMode: "debug",
        }),
    ).toThrow(/front_renewal_trial/);
    expect(
      () =>
        new Session({ seed: 1, setup: { ...trial, nest_reward_trial: true }, playMode: "debug" }),
    ).toThrow(/separate playtests/);
  });

  it("publishes notices and natural endings separately, then replays an actual debug session", () => {
    const setup: Setup = {
      ...trial,
      no_boss: true,
      tuning: { ...trial.tuning, spawn_per_window: 0, depth_per_second: 1000 },
    };
    const s = new Session({ seed: 1, setup, playMode: "debug" });
    const events = [];
    while (!s.over())
      events.push(
        ...s
          .advanceBy(60_000)
          .events.filter((e) => e.kind === EV_NEST_RENEWAL_NOTICE || e.kind === EV_NEST_RETIRE),
      );
    const result = s.result(),
      replay = s.replay();
    const notices = events.filter((e) => e.kind === EV_NEST_RENEWAL_NOTICE);
    const natural = events.filter((e) => e.kind === EV_NEST_RETIRE);
    expect(notices.length).toBeGreaterThan(0);
    expect(natural.length).toBeGreaterThan(0);
    expect(result.record.nest_renewals).toHaveLength(notices.length);
    expect(result.record.nest_renewals?.filter((r) => r.end_kind === "natural")).toHaveLength(
      natural.length,
    );
    expect(result.nests_destroyed).toBe(0);
    expect(result.record.loot_nests_centi).toBeUndefined();
    expect(replay.play_mode).toBe("debug");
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
