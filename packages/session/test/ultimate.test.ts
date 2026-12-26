import { BotKind } from "@g-iolite/bots";
import {
  CommandType,
  EV_ULTIMATE,
  NodeName,
  RejectReason,
  runSim,
  type Setup,
} from "@g-iolite/core";
import { beforeAll, describe, expect, it } from "vitest";
import {
  SESSION_REJECT_ADJUTANT_ACTIVE,
  SESSION_REJECT_ADJUTANT_ULTIMATE_SCOPE,
  Session,
  adjutantKindForPreset,
  deriveAdjutantSeed,
  replaySession,
  resolveSetupPreset,
  firstProfile,
  normalOriginFromProfile,
  openForNextRun,
  withSquadJob,
  withGoddess,
  runFromProfile,
  type SessionReplay,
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

describe("normal profile techniques (#450)", () => {
  const paid = () => {
    let p = { ...firstProfile(), stars: 100_000 };
    for (const id of [
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "squad_limit_up_2",
      "start_loot_up_1",
      "income_up_1",
      "job_knight",
      "job_paladin",
      "job_archer",
      "job_ranger",
    ])
      p = openForNextRun(p, id);
    return withSquadJob(withSquadJob(p, 1, "paladin"), 2, "ranger");
  };
  const config = () => {
    const p = paid();
    return {
      seed: 1,
      playMode: "normal" as const,
      setup: runFromProfile(p).setup,
      normalOrigin: normalOriginFromProfile(p),
    };
  };

  it("derives a normal Setup, rejects raw or mismatching technique and debug settings", () => {
    const cfg = config();
    expect(cfg.setup.ultimate_jobs).toEqual(["ranger", "paladin"]);
    expect(new Session(cfg).getSetup()).toEqual(cfg.setup);
    expect(new Session({ ...cfg, setup: undefined }).getSetup()).toEqual(cfg.setup);
    expect(() => new Session({ ...cfg, normalOrigin: undefined })).toThrow(/normal origin/);
    expect(() => new Session({ ...cfg, playMode: "debug" })).toThrow(/normal play mode/);
    for (const patch of [
      { ultimate_jobs: ["knight", "ranger", "paladin"] }, // purchased but unselected
      { ultimate_jobs: ["ranger"] },
      { ultimate_jobs: ["warrior", "ranger", "paladin"] },
      { tuning: { ...cfg.setup.tuning, start_loot: 999999 } },
      { ability_slots: { paladin: 3 } },
      { nest_composition: true },
      { enemy_kinds: ["normal", "ranged"] },
    ])
      expect(() => new Session({ ...cfg, setup: { ...cfg.setup, ...patch } })).toThrow(
        /normal plan/,
      );
    expect(
      () =>
        new Session({
          ...cfg,
          normalOrigin: { ...cfg.normalOrigin, opened: [] },
        }),
    ).toThrow(/invalid normal origin/);
    expect(
      () =>
        new Session({
          ...cfg,
          normalOrigin: {
            ...cfg.normalOrigin,
            formation: {
              ...cfg.normalOrigin.formation,
              squad_jobs: ["saint"],
            },
          },
        }),
    ).toThrow(/invalid normal origin/);
    const session = new Session(cfg);
    expect(() => session.setSquadAdjutant(1, { kind: BotKind.UltimateGoddess })).toThrow(
      /normal profile/,
    );
    expect(() => session.setSquadAdjutant(1, { kind: BotKind.Goddess })).toThrow(/normal profile/);
    expect(() =>
      session.setSquadAdjutant(1, {
        ...runFromProfile(paid()).assignedAdjutants![1]!,
        bot_seed: 0,
      }),
    ).toThrow(/derived goddess seed/);
    expect(() => session.setCustomSquadAdjutant(1, { act: () => [] })).toThrow(/custom adjutants/);
    session.enqueue(cast(1));
    session.enqueue(cast(2));
    session.enqueue({ type: CommandType.Buy, squad: 2, node: NodeName.Deploy });
    session.enqueue({ type: CommandType.Buy, squad: 3, node: NodeName.Deploy });
    session.enqueue(cast(3));
    const step = session.stepOnce();
    expect(step.rejections.map((r) => r.reason)).toEqual([
      RejectReason.UltimateCooldown,
      RejectReason.UltimateCooldown,
      RejectReason.EconomyDisabled,
      RejectReason.EconomyDisabled,
      RejectReason.UltimateLocked,
    ]);
    expect(step.view.commands_used).toBe(0);
  });

  describe("ordinary goddess technique replay", () => {
    const completeRun = () => {
      let p = paid();
      for (let q = 1; q <= 4; q++) p = withGoddess(p, q, true);
      const run = runFromProfile(p);
      const session = new Session({
        ...config(),
        setup: run.setup,
        adjutants: run.adjutants,
      });
      const receipt = session.enqueue(cast(1));
      while (!session.over()) session.advanceBy(60_000);
      return {
        receipt,
        origin: normalOriginFromProfile(p),
        result: session.result(),
        replayJson: JSON.stringify(session.replay()),
      } as const;
    };

    // The initial normal run, Session reconstruction and core replay each run
    // once, with separate test cases instead of all three full simulations in
    // one 5s test. Each consumer parses its own copy of the recorded input.
    let fixture: ReturnType<typeof completeRun>;
    beforeAll(() => {
      fixture = completeRun();
    });
    const recordedReplay = (): SessionReplay => JSON.parse(fixture.replayJson);

    it("preserves normal origin, goddess ownership and successful technique records", () => {
      const replay = recordedReplay();
      expect(fixture.receipt).toMatchObject({
        queued: false,
        rejectedReason: SESSION_REJECT_ADJUTANT_ACTIVE,
      });
      expect(replay.normal_origin).toEqual(fixture.origin);
      expect(replay.normal_origin).not.toHaveProperty("stars");
      const casts = fixture.result.record.ultimates ?? [];
      expect(casts.length).toBeGreaterThan(0);
      expect(casts.every((c) => c.squad === 1 || c.squad === 2)).toBe(true);
      expect(replay.commands.filter((c) => c.type === "ultimate")).toHaveLength(casts.length);
      expect(replay.adjutant_log.map((e) => e.kind)).toEqual(Array(4).fill("profiled_goddess"));
      expect(replay.adjutant_log.map((e) => e.goddess_id)).toEqual(Array(4).fill("iolite"));
    });

    it("reconstructs ordinary goddess technique decisions through Session replay", () => {
      const replay = recordedReplay();
      expect(replaySession(replay)).toEqual({ replay: recordedReplay(), result: fixture.result });
    });

    it("matches the ordinary goddess technique result through core replay", () => {
      const replay = recordedReplay();
      expect(runSim({ seed: replay.seed, setup: replay.setup }, replay.commands)).toEqual(
        fixture.result,
      );
    });

    it("rejects a missing normal origin, wrong mode or mismatching setup in replay", () => {
      const replay = recordedReplay();
      expect(() => replaySession({ ...replay, normal_origin: undefined })).toThrow(/normal origin/);
      expect(() => replaySession({ ...replay, play_mode: "debug" })).toThrow(/normal play mode/);
      expect(() =>
        replaySession({
          ...replay,
          setup: { ...replay.setup, tuning: { ...replay.setup.tuning, start_loot: 99999 } },
        }),
      ).toThrow(/normal plan/);
    });
  });
});
