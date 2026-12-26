import { BotKind, type Bot } from "@g-iolite/bots";
import {
  CommandType,
  EV_START,
  NodeName,
  RUN_TICKS,
  defaultSetup,
  firstPlaySetup,
  firstStateSetup,
  moreMembersSetup,
  moreSquadsSetup,
  runSim,
  type Command,
  type View,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CATCH_UP_TICKS,
  MS_PER_TICK,
  SESSION_REJECT_ADJUTANT_ACTIVE,
  SETUP_PRESET_NAMES,
  Session,
  createSession,
  adjutantKindForPreset,
  deriveAdjutantSeed,
  firstProfile,
  normalOriginFromProfile,
  isSetupPresetName,
  replaySession,
  resolveSetupPreset,
  runFromProfile,
  type CommandInput,
  type PlayMode,
  type SessionReplay,
} from "../src/index.js";

describe("Session determinism and core parity", () => {
  it("keeps normal/debug provenance outside the deterministic core and preserves unclassified replay", () => {
    const profile = firstProfile();
    const setup = firstStateSetup();
    const normalOrigin = normalOriginFromProfile(profile);
    const results = ([undefined, "debug"] as const).map((playMode) => {
      const session = createSession({
        seed: 2,
        setup,
        ...(playMode ? { playMode } : {}),
      });
      expect(session.getSetup()).toEqual(setup);
      const input = { type: CommandType.Move, squad: 1, point: { x: 100, y: 0 } } as const;
      expect(session.enqueue(input, "player").queued).toBe(true);
      while (!session.over()) session.advanceBy(60_000);
      const replay = session.replay();
      expect(Object.hasOwn(replay, "play_mode")).toBe(playMode !== undefined);
      expect(replay.play_mode).toBe(playMode);
      expect(replay).not.toHaveProperty("normal_ability_schema_version");
      expect(replay).not.toHaveProperty("normal_origin");
      expect(replay.commands).toHaveLength(1);
      const rebuilt = replaySession(JSON.parse(JSON.stringify(replay)) as SessionReplay);
      expect(rebuilt.result).toEqual(session.result());
      expect(rebuilt.replay).toEqual(replay);
      return { result: session.result(), setup: replay.setup, commands: replay.commands };
    });
    expect(results[1]).toEqual(results[0]);
    const canonical = runFromProfile(profile).setup;
    const normal = createSession({ seed: 2, playMode: "normal", normalOrigin, setup: canonical });
    expect(
      normal.enqueue({ type: CommandType.Move, squad: 1, point: { x: 100, y: 0 } }).queued,
    ).toBe(true);
    while (!normal.over()) normal.advanceBy(60_000);
    const replay = normal.replay();
    expect(replay.setup).toEqual(canonical);
    expect(replay.normal_origin).toEqual(normalOrigin);
    expect(replaySession(replay)).toEqual({ replay, result: normal.result() });
    expect(runSim({ seed: 2, setup: canonical }, replay.commands)).toEqual(normal.result());
    for (const playMode of [undefined, "debug", "normal"] as const) {
      expect(() => createSession({ seed: 2, playMode, setup: canonical })).toThrow(
        /territory_rules requires an exact normal origin/,
      );
    }
    expect(() => createSession({ seed: 2, playMode: "normal", normalOrigin, setup })).toThrow(
      /normal plan/,
    );
  });

  it("preserves historic unmarked normal replay without permitting a new raw normal start", () => {
    const setup = firstStateSetup();
    expect(() => createSession({ seed: 2, setup, playMode: "normal" })).toThrow(/normal origin/);
    const session = createSession({ seed: 2, setup });
    while (!session.over()) session.advanceBy(60_000);
    const replay = { ...session.replay(), play_mode: "normal" as const };
    expect(replaySession(replay)).toEqual({ replay, result: session.result() });
  });

  it("rejects malformed replay provenance rather than treating it as normal", () => {
    expect(() =>
      createSession({ seed: 2, setup: firstStateSetup(), playMode: "invalid" as PlayMode }),
    ).toThrow();
    const session = createSession({ seed: 2, setup: firstStateSetup() });
    expect(() =>
      replaySession({ ...session.replay(), play_mode: "invalid" as PlayMode }),
    ).toThrow();
  });

  it("matches direct runSim hash for the same setup, seed, and command sequence", () => {
    const setup = defaultSetup();
    const seed = 42;
    const session = createSession({ seed, setup });

    // Drain tick-0 constructor events (EV_START, initial nests, etc.).
    const initEvents = session.drainEvents();
    expect(initEvents.some((e) => e.kind === EV_START)).toBe(true);

    // Issue player and agent commands at specific ticks.
    const schedule = new Map<number, Array<{ cmd: CommandInput; source: "player" | "agent" }>>([
      [
        0,
        [
          { cmd: { type: CommandType.Move, squad: 1, point: { x: 100, y: 0 } }, source: "player" },
          { cmd: { type: CommandType.Run, squad: 2, point: { x: -100, y: 50 } }, source: "agent" },
        ],
      ],
      [
        50,
        [{ cmd: { type: CommandType.Buy, squad: 1, node: NodeName.Recruit }, source: "player" }],
      ],
      [
        120,
        [{ cmd: { type: CommandType.Buy, squad: 2, node: NodeName.Upgrade }, source: "agent" }],
      ],
    ]);

    let finalReport = session.advanceBy(0);
    while (!session.over()) {
      const queued = schedule.get(session.tick());
      if (queued !== undefined) {
        for (const item of queued) {
          const receipt = session.enqueue(item.cmd, item.source);
          expect(receipt.queued).toBe(true);
          expect(receipt.scheduledTick).toBe(session.tick());
        }
      }
      finalReport = session.stepOnce();
    }

    expect(finalReport.over).toBe(true);
    expect(finalReport.result).toBeDefined();
    expect(finalReport.replay).toBeDefined();

    const replay = finalReport.replay!;
    const direct = runSim({ seed: replay.seed, setup: replay.setup }, replay.commands);

    expect(finalReport.result!.hash).toBe(direct.hash);
    expect(finalReport.result!.score).toBe(direct.score);
    expect(finalReport.result!.end_tick).toBe(direct.end_tick);
    expect(replay.hash).toBe(direct.hash);
    expect(replay.command_sources).toEqual(["player", "agent", "player", "agent"]);
  });

  it("reproduces identical results when replaying per-squad goddess toggles from adjutant_log (#66)", () => {
    const setup = defaultSetup();
    const seed = 7;
    const session = createSession({ seed, setup });

    // Tick 0..99: all off. Tick 100: squad 1 goddess on.
    session.advanceBy(100 * MS_PER_TICK);
    expect(session.tick()).toBe(100);
    session.setSquadAdjutant(1, { kind: BotKind.Goddess });
    expect(session.getAdjutantSquads()).toEqual([true, false, false, false]);

    // Player recruits squad 2 while squad 1 is run by its goddess.
    session.advanceBy(100 * MS_PER_TICK);
    expect(session.enqueue({ type: CommandType.Buy, squad: 2, node: NodeName.Deploy }).queued).toBe(
      true,
    );
    session.advanceBy(100 * MS_PER_TICK);

    // Tick 300: squad 2 goddess on as well.
    session.setSquadAdjutant(2, { kind: BotKind.Goddess });
    expect(session.getAdjutantSquads()).toEqual([true, true, false, false]);
    session.advanceBy(200 * MS_PER_TICK);

    // Tick 500: squad 1 goddess off.
    session.setSquadAdjutant(1, null);
    expect(session.getAdjutantSquads()).toEqual([false, true, false, false]);

    while (!session.over()) {
      session.advanceBy(DEFAULT_MAX_CATCH_UP_TICKS * MS_PER_TICK);
    }

    const replay = session.replay();
    const direct = runSim({ seed: replay.seed, setup: replay.setup }, replay.commands);
    const rebuilt = replaySession(replay);

    expect(session.result().hash).toBe(direct.hash);
    expect(replay.hash).toBe(direct.hash);
    expect(rebuilt.result.hash).toBe(replay.hash);
    expect(rebuilt.replay.commands).toEqual(replay.commands);
    expect(rebuilt.replay.command_sources).toEqual(replay.command_sources);
    expect(rebuilt.replay.adjutant_log).toEqual(replay.adjutant_log);

    expect(replay.commands.length).toBe(replay.command_sources.length);
    expect(replay.command_sources).toContain("player");
    expect(replay.command_sources).toContain("adjutant");
    expect(replay.adjutant_log).toEqual([
      {
        tick: 100,
        squad: 1,
        enabled: true,
        kind: BotKind.Goddess,
        bot_seed: deriveAdjutantSeed(setup, 1),
      },
      {
        tick: 300,
        squad: 2,
        enabled: true,
        kind: BotKind.Goddess,
        bot_seed: deriveAdjutantSeed(setup, 2),
      },
      { tick: 500, squad: 1, enabled: false },
    ]);
  });

  it("records setAllSquadAdjutants in the same per-squad adjutant_log format and replays identically", () => {
    const setup = defaultSetup();
    const session = createSession({ seed: 13, setup });

    // Turn squad 1 on first, then toggle all on -> squads 2..4 are appended without resetting squad 1.
    session.setSquadAdjutant(1, { kind: BotKind.Goddess });
    session.advanceBy(50 * MS_PER_TICK);
    session.setAllSquadAdjutants({ kind: BotKind.Goddess });
    expect(session.getAdjutantSquads()).toEqual([true, true, true, true]);

    session.advanceBy(200 * MS_PER_TICK);
    session.setAllSquadAdjutants(null);
    expect(session.getAdjutantSquads()).toEqual([false, false, false, false]);

    while (!session.over()) {
      session.advanceBy(DEFAULT_MAX_CATCH_UP_TICKS * MS_PER_TICK);
    }

    const replay = session.replay();
    expect(replay.adjutant_log).toEqual([
      {
        tick: 0,
        squad: 1,
        enabled: true,
        kind: BotKind.Goddess,
        bot_seed: deriveAdjutantSeed(setup, 1),
      },
      {
        tick: 50,
        squad: 2,
        enabled: true,
        kind: BotKind.Goddess,
        bot_seed: deriveAdjutantSeed(setup, 2),
      },
      {
        tick: 50,
        squad: 3,
        enabled: true,
        kind: BotKind.Goddess,
        bot_seed: deriveAdjutantSeed(setup, 3),
      },
      {
        tick: 50,
        squad: 4,
        enabled: true,
        kind: BotKind.Goddess,
        bot_seed: deriveAdjutantSeed(setup, 4),
      },
      { tick: 250, squad: 1, enabled: false },
      { tick: 250, squad: 2, enabled: false },
      { tick: 250, squad: 3, enabled: false },
      { tick: 250, squad: 4, enabled: false },
    ]);

    const rebuilt = replaySession(replay);
    expect(rebuilt.result.hash).toBe(replay.hash);
    expect(rebuilt.replay.commands).toEqual(replay.commands);
  });

  it("replays same-tick on/off/re-on toggles with explicit bot_seed identically", () => {
    const setup = defaultSetup();
    const session = createSession({ seed: 23, setup });

    // Same tick 0: enable squad 1, disable, then re-enable with explicit seed
    session.setSquadAdjutant(1, { kind: BotKind.Goddess, bot_seed: 100 });
    session.setSquadAdjutant(1, null);
    session.setSquadAdjutant(1, { kind: BotKind.Goddess, bot_seed: 202 });
    session.advanceBy(200 * MS_PER_TICK);
    session.setSquadAdjutant(1, null);

    while (!session.over()) {
      session.advanceBy(DEFAULT_MAX_CATCH_UP_TICKS * MS_PER_TICK);
    }

    const replay = session.replay();
    const rebuilt = replaySession(replay);
    expect(rebuilt.result.hash).toBe(replay.hash);
    expect(rebuilt.replay.commands).toEqual(replay.commands);
    expect(rebuilt.replay.adjutant_log).toEqual(replay.adjutant_log);
  });

  it("derives adjutant bot_seed solely from setup and squad, independent of run seed (rule 02 §1)", () => {
    const setupDefault = defaultSetup();
    const setupFirst = firstPlaySetup();

    const s1 = createSession({ seed: 101, setup: setupDefault });
    const s2 = createSession({ seed: 99999, setup: setupDefault });
    s1.setSquadAdjutant(1, { kind: BotKind.Goddess });
    s2.setSquadAdjutant(1, { kind: BotKind.Goddess });

    // Same setup + squad => identical bot_seed across different run seeds.
    expect(s1.replay().adjutant_log[0]!.bot_seed).toBe(s2.replay().adjutant_log[0]!.bot_seed);
    expect(s1.replay().adjutant_log[0]!.bot_seed).toBe(deriveAdjutantSeed(setupDefault, 1));

    // Different squads or setups produce distinct bot seeds.
    expect(deriveAdjutantSeed(setupDefault, 1)).not.toBe(deriveAdjutantSeed(setupDefault, 2));
    expect(deriveAdjutantSeed(setupDefault, 1)).not.toBe(deriveAdjutantSeed(setupFirst, 1));
  });
});

describe("Command ordering, player blocking on goddess squads, and source attribution (0002 §8)", () => {
  it("applies player/agent commands in arrival order followed by adjutant commands in squad order on the same tick", () => {
    const observedStartTicks: number[] = [];
    const customSquad3: Bot = {
      act(v: View): Command[] {
        observedStartTicks.push(v.tick);
        if (v.tick === 0) {
          return [{ tick: v.tick, type: CommandType.Move, squad: 3, point: { x: 30, y: 30 } }];
        }
        return [];
      },
    };
    const customSquad4: Bot = {
      act(v: View): Command[] {
        if (v.tick === 0) {
          return [{ tick: v.tick, type: CommandType.Move, squad: 4, point: { x: 40, y: 40 } }];
        }
        return [];
      },
    };

    const session = createSession({ seed: 1, setup: defaultSetup() });
    // Register squad 4 before squad 3 to verify squad-ascending execution order (3 then 4).
    session.setCustomSquadAdjutant(4, customSquad4, { kind: BotKind.Goddess, bot_seed: 104 });
    session.setCustomSquadAdjutant(3, customSquad3, { kind: BotKind.Goddess, bot_seed: 103 });

    const mutablePoint = { x: 10, y: 20 };
    const r1 = session.enqueue({ type: CommandType.Move, squad: 1, point: mutablePoint }, "player");
    // Mutating caller object after enqueue must not affect queued command.
    mutablePoint.x = 9999;

    const r2 = session.enqueue(
      { type: CommandType.Run, squad: 2, point: { x: -50, y: 60 } },
      "agent",
    );
    const r3 = session.enqueue(
      { type: CommandType.Move, squad: 1, point: { x: 25, y: -25 } },
      "player",
    );

    expect(r1).toEqual({ queued: true, scheduledTick: 0 });
    expect(r2).toEqual({ queued: true, scheduledTick: 0 });
    expect(r3).toEqual({ queued: true, scheduledTick: 0 });

    session.stepOnce();

    expect(observedStartTicks).toEqual([0]);
    const replay = session.replay();
    expect(replay.commands).toEqual([
      { tick: 0, type: CommandType.Move, squad: 1, point: { x: 10, y: 20 } },
      { tick: 0, type: CommandType.Run, squad: 2, point: { x: -50, y: 60 } },
      { tick: 0, type: CommandType.Move, squad: 1, point: { x: 25, y: -25 } },
      { tick: 0, type: CommandType.Move, squad: 3, point: { x: 30, y: 30 } },
      { tick: 0, type: CommandType.Move, squad: 4, point: { x: 40, y: 40 } },
    ]);
    expect(replay.command_sources).toEqual(["player", "agent", "player", "adjutant", "adjutant"]);

    const direct = runSim({ seed: replay.seed, setup: replay.setup }, replay.commands);
    while (!session.over()) {
      session.advanceBy(DEFAULT_MAX_CATCH_UP_TICKS * MS_PER_TICK);
    }
    expect(session.result().hash).toBe(direct.hash);
  });

  it("hands the run's terrain to every adjutant it sets (#151)", () => {
    const session = createSession({ seed: 3, setup: defaultSetup() });
    const got: number[] = [];
    const bot: Bot = {
      act: () => [],
      useTerrain: (t) => {
        got.push(t.cells.length);
      },
    };
    session.setCustomSquadAdjutant(2, bot, { kind: BotKind.Goddess, bot_seed: 2 });
    expect(got).toEqual([session.terrainView().cells.length]);
  });

  it("drops player commands for goddess-owned squads without altering state or command cap, recording the reason (#66, #92)", () => {
    const setup = defaultSetup();
    const ref = createSession({ seed: 5, setup });
    const withBlocked = createSession({ seed: 5, setup });

    // Use a silent custom adjutant on squad 1 so we can isolate the blocked player command effect.
    const silentBot: Bot = { act: () => [] };
    ref.setCustomSquadAdjutant(1, silentBot, { kind: BotKind.Goddess, bot_seed: 1 });
    withBlocked.setCustomSquadAdjutant(1, silentBot, { kind: BotKind.Goddess, bot_seed: 1 });

    // Case 1: Enqueued while squad 1 goddess is already enabled -> rejected immediately and surfaced in stepOnce.
    const receipt = withBlocked.enqueue(
      { type: CommandType.Move, squad: 1, point: { x: 500, y: 500 } },
      "player",
    );
    expect(receipt).toEqual({
      queued: false,
      scheduledTick: 0,
      rejectedReason: SESSION_REJECT_ADJUTANT_ACTIVE,
    });

    const refStep = ref.stepOnce();
    const blockedStep = withBlocked.stepOnce();

    expect(blockedStep.rejections).toEqual([
      {
        tick: 0,
        type: CommandType.Move,
        squad: 1,
        reason: SESSION_REJECT_ADJUTANT_ACTIVE,
      },
    ]);
    // Core state, command cap usage, and replay commands are completely untouched.
    expect(blockedStep.view.commands_used).toBe(0);
    expect(blockedStep.view).toEqual(refStep.view);
    expect(withBlocked.replay().commands).toEqual([]);
    expect(withBlocked.result().hash).toBe(ref.result().hash);

    // Case 2: Player enqueues for squad 2 while off, then enables squad 2 goddess before tick advances -> dropped in stepOneTick.
    const r2 = withBlocked.enqueue(
      { type: CommandType.Buy, squad: 2, node: NodeName.Deploy },
      "player",
    );
    expect(r2.queued).toBe(true);
    withBlocked.setCustomSquadAdjutant(2, silentBot, { kind: BotKind.Goddess, bot_seed: 2 });

    const step2 = withBlocked.stepOnce();
    expect(step2.rejections).toEqual([
      {
        tick: 1,
        type: CommandType.Buy,
        squad: 2,
        reason: SESSION_REJECT_ADJUTANT_ACTIVE,
      },
    ]);
    expect(step2.view.commands_used).toBe(0);
    expect(withBlocked.replay().commands).toEqual([]);
  });

  it("rejects enqueuing commands after the run has ended", () => {
    const session = createSession({ seed: 3, setup: defaultSetup() });
    while (!session.over()) {
      session.advanceBy(DEFAULT_MAX_CATCH_UP_TICKS * MS_PER_TICK);
    }
    const endTick = session.tick();
    const receipt = session.enqueue(
      { type: CommandType.Move, squad: 1, point: { x: 0, y: 0 } },
      "player",
    );
    expect(receipt).toEqual({ queued: false, scheduledTick: endTick });
    expect(session.replay().commands).toHaveLength(0);
  });
});

describe("Clock stepping, chunked catch-up, and speed control", () => {
  it("pauses when clock does not advance and accumulates sub-tick elapsed time", () => {
    const session = createSession({ seed: 5, setup: defaultSetup() });
    session.drainEvents();
    session.syncClock(1000);

    // Stopped clock: 0 ticks advanced.
    let report = session.advanceTo(1000);
    expect(report.ticksAdvanced).toBe(0);
    expect(report.tick).toBe(0);

    // Backwards clock jump is clamped to 0.
    report = session.advanceTo(900);
    expect(report.ticksAdvanced).toBe(0);
    expect(report.tick).toBe(0);

    // 40ms + 60ms = 100ms -> 1 tick.
    report = session.advanceTo(1040);
    expect(report.ticksAdvanced).toBe(0);
    expect(report.tick).toBe(0);

    report = session.advanceTo(1100);
    expect(report.ticksAdvanced).toBe(1);
    expect(report.tick).toBe(1);

    // 150ms -> 1 tick with 50ms carried over.
    report = session.advanceTo(1250);
    expect(report.ticksAdvanced).toBe(1);
    expect(report.tick).toBe(2);

    // Another 50ms -> completes the next tick.
    report = session.advanceTo(1300);
    expect(report.ticksAdvanced).toBe(1);
    expect(report.tick).toBe(3);
  });

  it("caps catch-up per call, carries over excess time, and matches tick-by-tick hash", () => {
    const setup = defaultSetup();
    const seed = 11;

    // Reference: step one tick at a time.
    const ref = createSession({ seed, setup });
    while (!ref.over()) {
      ref.stepOnce();
    }
    const refHash = ref.result().hash;

    // Catch-up run: simulate a 15-minute background tab jump in one advanceBy call,
    // drained in default 600-tick chunks.
    const catchUp = createSession({ seed, setup });
    expect(catchUp.getMaxCatchUpTicks()).toBe(DEFAULT_MAX_CATCH_UP_TICKS);

    const firstChunk = catchUp.advanceBy(RUN_TICKS * MS_PER_TICK);
    expect(firstChunk.ticksAdvanced).toBe(DEFAULT_MAX_CATCH_UP_TICKS);
    expect(firstChunk.tick).toBe(DEFAULT_MAX_CATCH_UP_TICKS);
    expect(firstChunk.view.tick).toBe(DEFAULT_MAX_CATCH_UP_TICKS);
    expect(firstChunk.remainingTicks).toBe(RUN_TICKS - DEFAULT_MAX_CATCH_UP_TICKS);
    expect(firstChunk.events.length).toBeGreaterThan(0);

    // Drain carried-over ticks with 0 additional real time.
    let chunks = 1;
    let lastReport = firstChunk;
    while (!lastReport.over && lastReport.remainingTicks > 0) {
      lastReport = catchUp.advanceBy(0);
      chunks++;
    }

    expect(chunks).toBeGreaterThan(1);
    expect(lastReport.over).toBe(true);
    expect(lastReport.remainingTicks).toBe(0);
    expect(lastReport.result!.hash).toBe(refHash);
    expect(lastReport.replay!.hash).toBe(refHash);
  });

  it("scales future elapsed time by speed without retroactively scaling past time", () => {
    const session = new Session({ seed: 2, setup: defaultSetup(), speed: 1 });
    // Accumulate 50ms at 1x (0.5 tick).
    expect(session.advanceBy(50).ticksAdvanced).toBe(0);

    // Switch to 2x: another 25ms adds 50ms of game time -> reaches 100ms -> 1 tick.
    session.setSpeed(2);
    expect(session.getSpeed()).toBe(2);
    expect(session.advanceBy(25).ticksAdvanced).toBe(1);
    expect(session.tick()).toBe(1);

    // 100ms at 2x -> 2 ticks.
    expect(session.advanceBy(100).ticksAdvanced).toBe(2);
    expect(session.tick()).toBe(3);
  });

  it("accounts clock time without advancing or draining events, then executes capped chunks (#350)", () => {
    const session = new Session({ seed: 2, maxCatchUpTicks: 2 });
    session.syncClock(0);
    session.accrueTo(250);
    expect(session.tick()).toBe(0);
    expect(session.pendingCatchUpTicks()).toBe(2);
    session.setSpeed(2);
    session.accrueTo(275);
    expect(session.tick()).toBe(0);
    expect(session.pendingCatchUpTicks()).toBe(3);
    const first = session.advanceBy(0);
    expect(first).toMatchObject({ tick: 2, ticksAdvanced: 2, remainingTicks: 1 });
    // Constructor events were not drained while only accounting for time.
    expect(first.events.some((e) => e.kind === EV_START)).toBe(true);
    const second = session.advanceBy(0);
    expect(second).toMatchObject({ tick: 3, ticksAdvanced: 1, remainingTicks: 0 });
    expect(second.events.some((e) => e.kind === EV_START)).toBe(false);
  });

  it("validates invalid speed, maxCatchUpTicks, elapsedMs, squad, and bot_seed", () => {
    expect(() => createSession({ seed: 1, speed: 0 })).toThrow(RangeError);
    expect(() => createSession({ seed: 1, speed: -1 })).toThrow(RangeError);
    expect(() => createSession({ seed: 1, speed: Number.NaN })).toThrow(RangeError);
    expect(() => createSession({ seed: 1, maxCatchUpTicks: 0 })).toThrow(RangeError);
    expect(() => createSession({ seed: 1, maxCatchUpTicks: 1.5 })).toThrow(RangeError);

    const session = createSession({ seed: 1 });
    expect(() => session.advanceBy(-1)).toThrow(RangeError);
    expect(() => session.advanceTo(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => session.accrueTo(Number.NaN)).toThrow(RangeError);
    session.syncClock(-Number.MAX_VALUE);
    expect(() => session.advanceTo(Number.MAX_VALUE)).toThrow(RangeError);
    expect(() => session.setSpeed(0)).toThrow(RangeError);
    expect(() => session.setSquadAdjutant(0, { kind: BotKind.Goddess })).toThrow(RangeError);
    expect(() => session.setSquadAdjutant(5, { kind: BotKind.Goddess })).toThrow(RangeError);
    expect(() => session.setSquadAdjutant(1, { kind: BotKind.Goddess, bot_seed: 1.25 })).toThrow(
      RangeError,
    );
  });

  it("clears remainingTicks when a run ends mid-catch-up and ignores post-end adjutant changes", () => {
    const setup = defaultSetup();
    const session = createSession({ seed: 1, setup, maxCatchUpTicks: RUN_TICKS + 100 });

    // Single catch-up call that exceeds the run's actual end tick (guild falls before RUN_TICKS).
    const report = session.advanceBy((RUN_TICKS + 500) * MS_PER_TICK);
    expect(report.over).toBe(true);
    expect(report.ticksAdvanced).toBeLessThan(RUN_TICKS + 100);
    expect(report.remainingTicks).toBe(0);
    expect(session.pendingCatchUpTicks()).toBe(0);

    // Post-end setSquadAdjutant / setAllSquadAdjutants / setCustomSquadAdjutant must not mutate adjutant_log.
    const logBefore = session.replay().adjutant_log;
    session.setSquadAdjutant(1, { kind: BotKind.Goddess, bot_seed: 1 });
    session.setAllSquadAdjutants({ kind: BotKind.Goddess });
    session.setCustomSquadAdjutant(2, { act: () => [] }, { kind: BotKind.Goddess, bot_seed: 2 });
    expect(session.replay().adjutant_log).toEqual(logBefore);
  });

  it("validates bot_seed in setCustomSquadAdjutant", () => {
    const session = createSession({ seed: 1 });
    expect(() =>
      session.setCustomSquadAdjutant(
        1,
        { act: () => [] },
        { kind: BotKind.Goddess, bot_seed: 1.5 },
      ),
    ).toThrow(RangeError);
  });

  it("reports per-step core rejections without duplicating prior rejections and resolves setup presets", () => {
    expect(resolveSetupPreset("default").unlocked.jobs).toEqual([
      "warrior",
      "archer",
      "mage",
      "priest",
    ]);
    expect(resolveSetupPreset("first_play").unlocked.jobs).toEqual(["warrior", "archer"]);

    const session = createSession({ seed: 1, setup: resolveSetupPreset("default") });
    // Empty squad upgrade -> rejected with not_deployed
    session.enqueue({ type: CommandType.Buy, squad: 2, node: "upgrade" });
    const r1 = session.stepOnce();
    expect(r1.rejections).toHaveLength(1);
    expect(r1.rejections[0]!.reason).toBe("not_deployed");

    // Next tick with no rejection must not re-emit prior rejection
    const r2 = session.stepOnce();
    expect(r2.rejections).toEqual([]);

    // Multiple rejections in a single catch-up chunk are all surfaced once
    session.enqueue({ type: CommandType.Buy, squad: 2, node: "upgrade" });
    session.enqueue({ type: CommandType.Buy, squad: 1, node: "revive" });
    const r3 = session.advanceBy(3 * MS_PER_TICK);
    expect(r3.rejections.map((r) => r.reason)).toEqual(["not_deployed", "nobody_downed"]);
    expect(session.stepOnce().rejections).toEqual([]);
  });

  it("keeps what each setup name stands for, and builds it anew for each caller (#206)", () => {
    expect(resolveSetupPreset("default")).toEqual(defaultSetup());
    expect(resolveSetupPreset("first_play")).toEqual(firstPlaySetup());
    expect(resolveSetupPreset("first_state")).toEqual(firstStateSetup());
    expect(resolveSetupPreset("squads_2")).toEqual(moreSquadsSetup(2));
    expect(resolveSetupPreset("squads_3")).toEqual(moreSquadsSetup(3));
    expect(resolveSetupPreset("squads_4")).toEqual(moreSquadsSetup(4));
    expect(resolveSetupPreset("members_2")).toEqual(moreMembersSetup(2));
    expect(resolveSetupPreset("members_3")).toEqual(moreMembersSetup(3));
    expect(resolveSetupPreset("members_4")).toEqual(moreMembersSetup(4));
    expect(resolveSetupPreset("members_5")).toEqual(moreMembersSetup(5));
    for (const name of SETUP_PRESET_NAMES) {
      expect(isSetupPresetName(name), name).toBe(true);
      expect(resolveSetupPreset(name), name).not.toBe(resolveSetupPreset(name));
    }
    expect(isSetupPresetName("unknown")).toBe(false);
  });

  it("keeps the multi-slot trial loadout, adjutant seed and replay deterministic (#184)", () => {
    const setup = resolveSetupPreset("ability_slots_trial");
    expect(setup.ability_slots).toEqual({ ranger: 2, archmage: 3, saint: 3 });
    expect(
      setup.squad_jobs.map((job) => setup.abilities.filter((a) => a.job === job).length),
    ).toEqual([1, 2, 3, 3]);
    const reordered = {
      ...setup,
      abilities: [...setup.abilities].reverse(),
      ability_slots: { saint: 3, ranger: 2, archmage: 3 },
    };
    expect(deriveAdjutantSeed(setup, 2)).toBe(deriveAdjutantSeed(reordered, 2));
    expect(deriveAdjutantSeed(setup, 2)).not.toBe(
      deriveAdjutantSeed({ ...setup, ability_slots: { ranger: 3, archmage: 3, saint: 3 } }, 2),
    );
    const old = defaultSetup();
    expect(deriveAdjutantSeed(old, 1)).toBe(
      deriveAdjutantSeed({ ...old, ability_slots: { warrior: 1 } }, 1),
    );
    const sessions = [setup, reordered].map((s) => {
      const session = createSession({
        seed: 1,
        setup: s,
        playMode: "debug",
        adjutants: { 1: { kind: BotKind.ApprenticeGoddess } },
      });
      while (!session.over()) session.advanceBy(60_000);
      expect(session.replay().setup).toEqual(s);
      expect(replaySession(session.replay()).result).toEqual(session.result());
      return session;
    });
    expect(sessions[0]!.result()).toEqual(sessions[1]!.result());
    expect(sessions[0]!.replay().commands).toEqual(sessions[1]!.replay().commands);
  }, 20_000);

  it.each([
    { name: "jobs_bronze", jobs: ["warrior", "archer", "mage", "priest"] },
    { name: "jobs_silver", jobs: ["knight", "ranger", "sorcerer", "bishop"] },
    { name: "jobs_gold", jobs: ["paladin", "bowmaster", "archmage", "saint"] },
  ] as const)(
    "keeps the #390 conditions and replays $name with all prepared jobs deployed",
    ({ name, jobs }) => {
      const setup = resolveSetupPreset(name);
      const legacy = defaultSetup();
      expect(setup).toEqual({
        unlocked: {
          jobs: [...new Set([...legacy.unlocked.jobs, ...jobs])],
          abilities: legacy.unlocked.abilities,
        },
        squad_jobs: [...jobs],
        start: [
          { squad: 1, job: jobs[0] },
          { squad: 1, job: jobs[1] },
        ],
        abilities: [],
        tuning: { start_loot: 600, kill_score_depth_step_percent: 50, spawn_depth_step_percent: 5 },
      });
      const session = createSession({ seed: 1, setup });
      expect(session.view().squads.map((q) => q.members)).toEqual([2, 0, 0, 0]);
      for (let squad = 2; squad <= 4; squad++) {
        expect(
          session.enqueue({ type: CommandType.Buy, squad, node: NodeName.Deploy }).queued,
        ).toBe(true);
        const report = session.stepOnce();
        expect(report.rejections).toEqual([]);
        expect(
          session
            .view()
            .adventurers.filter((a) => a.squad === squad)
            .map((a) => a.job),
        ).toEqual([jobs[squad - 1]]);
      }
      expect(session.view().squads.map((q) => q.deployed)).toEqual([true, true, true, true]);
      while (!session.over()) session.advanceBy(60_000);
      const replay = session.replay();
      expect(replay.setup).toEqual(setup);
      expect(replaySession(replay).result).toEqual(session.result());
      expect(runSim({ seed: replay.seed, setup: replay.setup }, replay.commands)).toEqual(
        session.result(),
      );
    },
    20_000,
  );

  it("runs the first_state preset with one squad and one goddess slot (#121)", () => {
    const setup = resolveSetupPreset("first_state");
    expect(setup.squad_jobs).toEqual(["warrior"]);
    expect(setup.squad_limit).toBe(1);

    const session = createSession({ seed: 3, setup });
    expect(session.view().squads).toHaveLength(1);
    expect(session.getAdjutantSquads()).toEqual([false]);
    expect(() => session.setSquadAdjutant(2, { kind: BotKind.Goddess })).toThrow(RangeError);
    expect(() => deriveAdjutantSeed(setup, 2)).toThrow(RangeError);
    expect(session.isSquadAdjutantEnabled(2)).toBe(false);

    session.setAllSquadAdjutants({ kind: BotKind.Goddess });
    expect(session.getAdjutantSquads()).toEqual([true]);
    session.enqueue({ type: CommandType.Buy, squad: 2, node: NodeName.Deploy }, "agent");
    const r = session.stepOnce();
    expect(r.rejections.map((x) => x.reason)).toEqual(["unknown_squad"]);
    while (!session.over()) {
      session.stepOnce();
    }
    const rep = session.replay();
    expect(rep.setup.squad_limit).toBe(1);
    expect(replaySession(rep).result.hash).toBe(session.result().hash);
  });

  it("uses the apprentice goddess for the first_state preset (#153)", () => {
    expect(adjutantKindForPreset("first_state")).toBe(BotKind.ApprenticeGoddess);
    expect(adjutantKindForPreset("default")).toBe(BotKind.Goddess);
    expect(adjutantKindForPreset("first_play")).toBe(BotKind.Goddess);

    const setup = resolveSetupPreset("first_state");
    const session = createSession({
      seed: 4,
      setup,
      adjutants: { 1: { kind: adjutantKindForPreset("first_state") } },
    });
    while (!session.over()) {
      session.stepOnce();
    }
    const rep = session.replay();
    expect(rep.adjutant_log[0]!.kind).toBe(BotKind.ApprenticeGoddess);
    expect(rep.command_sources.length).toBeGreaterThan(0);
    expect(rep.command_sources.every((c) => c === "adjutant")).toBe(true);
    expect(replaySession(rep).result.hash).toBe(session.result().hash);
  });

  it("runs the unlock step 2 and 3 presets with the apprentice goddess on every squad (#143, #144, #145)", () => {
    for (const [preset, squads, limit] of [
      ["squads_2", 2, 1],
      ["squads_3", 3, 1],
      ["squads_4", 4, 1],
      ["members_2", 4, 2],
      ["members_5", 4, 5],
      ["income_up_1", 4, 3],
      ["income_up_2", 4, 5],
    ] as const) {
      const setup = resolveSetupPreset(preset);
      expect(setup.squad_jobs, preset).toEqual(new Array(squads).fill("warrior"));
      expect(setup.squad_limit, preset).toBe(limit);
      expect(adjutantKindForPreset(preset)).toBe(BotKind.ApprenticeGoddess);

      const session = createSession({ seed: 5, setup });
      session.setAllSquadAdjutants({ kind: adjutantKindForPreset(preset) });
      expect(session.getAdjutantSquads()).toEqual(new Array(squads).fill(true));
      while (!session.over()) {
        session.stepOnce();
      }
      const rep = session.replay();
      expect(rep.setup.squad_jobs).toHaveLength(squads);
      expect(rep.setup.tuning, preset).toEqual(setup.tuning);
      expect(replaySession(rep).result.hash).toBe(session.result().hash);
    }
  }, 30_000);

  it("puts squad_limit in the derived goddess seed only when the setup sets it (#121)", () => {
    const base = defaultSetup();
    expect(deriveAdjutantSeed({ ...base, squad_limit: 3 }, 1)).not.toBe(
      deriveAdjutantSeed(base, 1),
    );
  });
});
