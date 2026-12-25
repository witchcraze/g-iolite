import { BotKind } from "@g-iolite/bots";
import { EV_ARRIVE, EV_GUILD_HIT, EV_KILL, RULES_VERSION, type Setup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  adjutantKindForPreset,
  deriveAdjutantSeed,
  debugGoddessTrialAdjutants,
  firstProfile,
  normalOriginFromProfile,
  replaySession,
  resolveSetupPreset,
  runFromProfile,
} from "../src/index.js";

describe("guild attack trial session (#463)", () => {
  it("preserves the flag in copies and seed identity, rejects ordinary and unmarked raw input", () => {
    const control = resolveSetupPreset("nest_composition_trial");
    const trial = resolveSetupPreset("guild_attack_trial");
    expect(trial).toEqual({ ...control, guild_attack_trial: true });
    expect(adjutantKindForPreset("guild_attack_trial")).toBe(BotKind.CompositionGoddess);
    expect(deriveAdjutantSeed(trial, 1)).not.toBe(deriveAdjutantSeed(control, 1));
    expect(deriveAdjutantSeed({ ...control, guild_attack_trial: false }, 1)).toBe(
      deriveAdjutantSeed(control, 1),
    );
    const mutable = { ...trial };
    const s = new Session({ seed: 1, setup: mutable, playMode: "debug" });
    mutable.guild_attack_trial = false;
    expect(s.getSetup()).toEqual(trial);
    expect(s.replay().setup).toEqual(trial);
    expect(() => new Session({ seed: 1, setup: trial })).toThrow(/debug play mode/);
    for (const flag of [true, false]) {
      expect(
        () =>
          new Session({
            seed: 1,
            setup: { ...trial, guild_attack_trial: flag },
            playMode: "normal",
          }),
      ).toThrow(/debug play mode/);
    }
    expect(
      () =>
        new Session({
          seed: 1,
          setup: { ...trial, guild_attack_trial: "true" } as unknown as Setup,
          playMode: "debug",
        }),
    ).toThrow(/guild_attack_trial/);
    const profile = firstProfile();
    const normal = runFromProfile(profile);
    expect(normal.setup.guild_attack_trial).toBeUndefined();
    expect(
      () =>
        new Session({
          seed: 1,
          setup: { ...normal.setup, guild_attack_trial: true },
          normalOrigin: normalOriginFromProfile(profile),
          playMode: "normal",
        }),
    ).toThrow(/normal plan/);
  });

  it("keeps current normal-origin replay separate from the previous simulation rules", () => {
    const profile = firstProfile();
    const normal = runFromProfile(profile);
    const s = new Session({
      seed: 1,
      setup: normal.setup,
      normalOrigin: normalOriginFromProfile(profile),
      playMode: "normal",
    });
    while (!s.over()) s.advanceBy(60_000);
    const replay = s.replay();
    expect(replay.normal_ability_schema_version).toBe(3);
    expect(replay.setup.guild_attack_trial).toBeUndefined();
    expect(replaySession(replay)).toEqual({ result: s.result(), replay });
    // Acquisition schema migration is not a compatibility promise across
    // simulation rule versions. Preserve the original rule-24 replay record.
    expect(() => replaySession({ ...replay, rules_version: 24 })).toThrow(/rules version 24/);
  });

  it("can independently select the existing shared tactical debug goddess trial", () => {
    const setup = resolveSetupPreset("guild_attack_trial");
    const adjutants = debugGoddessTrialAdjutants("shared_tactical", setup.squad_jobs.length);
    const s = new Session({ seed: 1, setup, playMode: "debug", adjutants });
    while (!s.over()) s.advanceBy(60_000);
    const replay = s.replay();
    expect(replay.setup.guild_attack_trial).toBe(true);
    expect(
      replay.adjutant_log.filter((e) => e.enabled).map((e) => [e.goddess_id, e.profile_version]),
    ).toEqual(Array.from({ length: setup.squad_jobs.length }, () => ["trial_tactical", 1]));
    expect(replaySession(replay)).toEqual({ result: s.result(), replay });
    expect(() => replaySession({ ...replay, play_mode: "normal" })).toThrow(/debug play mode/);
  });

  it("delivers separate surviving contact, damage, and later kills; rejects altered replay mode", () => {
    const setup = resolveSetupPreset("guild_attack_trial");
    const s = new Session({ seed: 1, setup, playMode: "debug" });
    s.setAllSquadAdjutants({ kind: BotKind.CompositionGoddess });
    const contacts = new Set<number>();
    let hits = 0,
      postContactKills = 0;
    while (!s.over()) {
      for (const e of s.advanceBy(60_000).events) {
        if (e.kind === EV_ARRIVE) {
          expect(contacts.has(e.v1)).toBe(false);
          contacts.add(e.v1);
        } else if (e.kind === EV_GUILD_HIT) {
          expect(contacts.has(e.v1)).toBe(true);
          expect(e.v3).toBeGreaterThanOrEqual(0);
          expect(e.v3).toBeLessThanOrEqual(e.v2);
          hits++;
        } else if (e.kind === EV_KILL && contacts.has(e.v1)) postContactKills++;
      }
    }
    const replay = s.replay();
    expect(replay.rules_version).toBe(RULES_VERSION);
    expect(replay.setup).toEqual(setup);
    expect(replay.play_mode).toBe("debug");
    expect(contacts.size).toBe(s.result().record.arrivals);
    expect(hits).toBeGreaterThan(0);
    expect(postContactKills).toBeGreaterThan(0);
    expect(replaySession(replay)).toEqual({ result: s.result(), replay });
    expect(() => replaySession({ ...replay, play_mode: "normal" })).toThrow(/debug play mode/);
    const { play_mode: mode, ...unmarked } = replay;
    expect(mode).toBe("debug");
    expect(() => replaySession(unmarked)).toThrow(/debug play mode/);
  });
});
