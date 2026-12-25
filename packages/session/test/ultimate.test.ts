import { BotKind } from "@g-iolite/bots";
import {
  CommandType,
  EV_ULTIMATE,
  NodeName,
  RejectReason,
  runSim,
  type Setup,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  SESSION_REJECT_ADJUTANT_ACTIVE,
  SESSION_REJECT_ADJUTANT_ULTIMATE_SCOPE,
  Session,
  adjutantKindForPreset,
  deriveAdjutantSeed,
  replaySession,
  resolveSetupPreset,
  firstProfile,
  runFromProfile,
} from "../src/index.js";

const cast = (squad: number) => ({ type: CommandType.Ultimate, squad });

describe("ultimate trial Session boundary (#156)", () => {
  it.each([
    ["jobs_silver", "jobs_silver_ultimate"],
    ["jobs_gold", "jobs_gold_ultimate"],
  ] as const)("adds only allowed jobs to %s, in %s", (baseName, trialName) => {
    const base = resolveSetupPreset(baseName);
    const trial = resolveSetupPreset(trialName);
    expect(trial).toEqual({ ...base, ultimate_jobs: base.squad_jobs });
    expect(adjutantKindForPreset(trialName)).toBe(adjutantKindForPreset(baseName));
    // Compare the same goddess decisions until a subsequent issue adds ultimate judgment.
    expect(deriveAdjutantSeed(trial, 1)).toBe(deriveAdjutantSeed(base, 1));

    expect(() => new Session({ seed: 1, setup: trial })).toThrow(/debug play mode/);
    expect(() => new Session({ seed: 1, setup: trial, playMode: "normal" })).toThrow(
      /debug play mode/,
    );
    expect(() => new Session({ seed: 1, setup: { ...base, ultimate_jobs: [] } })).toThrow(
      /debug play mode/,
    );
    expect(() => new Session({ seed: 1, setup: base })).not.toThrow();
    expect(runFromProfile(firstProfile()).setup.ultimate_jobs).toBeUndefined();

    const allowed = [...trial.ultimate_jobs!];
    const session = new Session({
      seed: 1,
      setup: { ...trial, ultimate_jobs: allowed },
      playMode: "debug",
    });
    allowed.length = 0;
    (session.getSetup().ultimate_jobs as string[]).length = 0;
    expect(session.getSetup().ultimate_jobs).toEqual(trial.ultimate_jobs);
    expect(session.replay().setup.ultimate_jobs).toEqual(trial.ultimate_jobs);
    expect(session.view().squads[0]!.ultimate).toMatchObject({
      job: base.squad_jobs[0],
      remaining_ticks: 600,
      ready: false,
      reason: RejectReason.UltimateCooldown,
    });
    expect(session.view().squads[1]!.ultimate).toMatchObject({
      remaining_ticks: 600,
      ready: false,
      reason: RejectReason.Undeployed,
    });
  });

  it("does not let malformed commands bypass validation when queued or replayed", () => {
    const session = new Session({
      seed: 1,
      setup: resolveSetupPreset("jobs_silver_ultimate"),
      playMode: "debug",
    });
    session.enqueue({ ...cast(1), node: "" });
    session.enqueue({ ...cast(1), point: { x: 0, y: 0 } });
    session.enqueue(cast(1));
    // Preserve the pre-existing empty node normalization for ordinary commands.
    session.enqueue({ type: CommandType.Move, squad: 1, point: session.view().guild, node: "" });
    const step = session.stepOnce();
    expect(step.rejections.map((r) => r.reason)).toEqual([
      RejectReason.UltimateInvalidPayload,
      RejectReason.UltimateInvalidPayload,
      RejectReason.UltimateCooldown,
    ]);
    expect(step.view.commands_used).toBe(1);
    expect(step.events.some((e) => e.kind === EV_ULTIMATE)).toBe(false);
    const commands = session.replay().commands;
    expect(commands[0]).toEqual({ tick: 0, ...cast(1), node: "" });
    expect(commands[1]).toEqual({ tick: 0, ...cast(1), point: { x: 0, y: 0 } });
    expect(commands[3]).not.toHaveProperty("node");

    while (!session.over()) session.advanceBy(60_000);
    const replay = session.replay();
    expect(replaySession(JSON.parse(JSON.stringify(replay)))).toEqual({
      result: session.result(),
      replay,
    });
    expect(runSim({ seed: replay.seed, setup: replay.setup }, replay.commands)).toEqual(
      session.result(),
    );
    expect(() => replaySession({ ...replay, play_mode: "normal" })).toThrow(/debug play mode/);
    const { play_mode: mode, ...unclassified } = replay;
    expect(mode).toBe("debug");
    expect(() => replaySession(unclassified)).toThrow(/debug play mode/);
  });

  it("honors current ownership at receipt/application and rejects a goddess's unassigned ultimate", () => {
    const session = new Session({
      seed: 1,
      setup: resolveSetupPreset("jobs_gold_ultimate"),
      playMode: "debug",
    });
    session.setCustomSquadAdjutant(1, { act: () => [] });
    expect(session.enqueue(cast(1))).toMatchObject({
      queued: false,
      rejectedReason: SESSION_REJECT_ADJUTANT_ACTIVE,
    });
    expect(session.stepOnce().rejections).toMatchObject([
      { reason: SESSION_REJECT_ADJUTANT_ACTIVE },
    ]);
    session.setSquadAdjutant(1, null);
    expect(session.enqueue(cast(1)).queued).toBe(true);
    session.setCustomSquadAdjutant(1, {
      act: (v) => [
        { tick: v.tick, ...cast(2) },
        { tick: v.tick, ...cast(1), node: "" },
      ],
    });
    const step = session.stepOnce();
    expect(step.rejections.map((r) => r.reason)).toEqual([
      SESSION_REJECT_ADJUTANT_ACTIVE,
      SESSION_REJECT_ADJUTANT_ULTIMATE_SCOPE,
      RejectReason.UltimateInvalidPayload,
    ]);
    expect(step.view.commands_used).toBe(0);
    expect(session.replay().commands).toEqual([{ tick: 1, ...cast(1), node: "" }]);
    expect(session.replay().command_sources).toEqual(["adjutant"]);
    expect(step.events.some((e) => e.kind === EV_ULTIMATE)).toBe(false);
  });

  it("replays a successful player ultimate through the same command route", () => {
    const preset = resolveSetupPreset("jobs_silver_ultimate");
    // Fixed integration fixture: keep the run alive and widen the range so an
    // actual target appears, without editing any private Sim state.
    const setup: Setup = {
      ...preset,
      tuning: {
        ...preset.tuning,
        range_percent: 2000,
        guild_durability: 100_000,
        adventurer_hp_percent: 1000,
        nest_base_hp: 100_000,
        small_nest_hp: 100_000,
        terrain_land_count: 0,
        terrain_ridge_count: 0,
      },
    };
    const session = new Session({
      seed: 1,
      setup,
      playMode: "debug",
      adjutants: { 1: { kind: BotKind.Goddess } },
    });
    session.enqueue({ type: CommandType.Buy, squad: 2, node: NodeName.Deploy });
    expect(session.stepOnce().rejections).toEqual([]);
    // Use only the public view to find the first valid cast.
    for (
      let i = 0;
      i < 1800 && !session.view().squads[1]!.ultimate?.ready && !session.over();
      i++
    ) {
      session.stepOnce();
    }
    expect(session.over()).toBe(false);
    expect(session.view().squads[1]!.ultimate?.ready).toBe(true);
    const tick = session.tick();
    expect(session.enqueue(cast(2)).queued).toBe(true);
    const step = session.stepOnce();
    expect(step.rejections).toEqual([]);
    expect(step.events.filter((e) => e.kind === EV_ULTIMATE)).toMatchObject([
      { tick, v1: 2, v3: 1 },
    ]);
    expect(session.result().record.ultimates).toMatchObject([
      { tick, squad: 2, job: "ranger", target_count: 1 },
    ]);
    while (!session.over()) session.advanceBy(60_000);
    const replay = session.replay();
    expect(replay.command_sources).toContain("adjutant");
    expect(replaySession(replay)).toEqual({ result: session.result(), replay });
  }, 20_000);
});
