import { BotKind, type Bot } from "@g-iolite/bots";
import {
  CommandType,
  EV_START,
  NodeName,
  RUN_TICKS,
  defaultSetup,
  runSim,
  type Command,
  type View,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CATCH_UP_TICKS,
  MS_PER_TICK,
  Session,
  createSession,
  resolveSetupPreset,
  type CommandInput,
} from "../src/index.js";

describe("Session determinism and core parity", () => {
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

  it("matches direct runSim hash when an adjutant runs and toggles mid-run", () => {
    const setup = defaultSetup();
    const seed = 7;
    const session = createSession({ seed, setup });

    // Tick 0..99: no adjutant. Tick 100..499: reactive adjutant. Tick 500..end: off again.
    session.advanceBy(100 * MS_PER_TICK);
    expect(session.tick()).toBe(100);

    session.setAdjutant({ kind: BotKind.Reactive, bot_seed: 12345 });
    session.advanceBy(400 * MS_PER_TICK);
    expect(session.tick()).toBe(500);

    session.setAdjutant(null);
    while (!session.over()) {
      session.advanceBy(DEFAULT_MAX_CATCH_UP_TICKS * MS_PER_TICK);
    }

    const replay = session.replay();
    const direct = runSim({ seed: replay.seed, setup: replay.setup }, replay.commands);

    expect(session.result().hash).toBe(direct.hash);
    expect(replay.hash).toBe(direct.hash);
    expect(replay.commands.length).toBe(replay.command_sources.length);
    expect(replay.commands.length).toBeGreaterThan(0);
    expect(replay.command_sources.every((s) => s === "adjutant")).toBe(true);
    expect(replay.adjutant_log).toEqual([
      { tick: 100, enabled: true, kind: BotKind.Reactive, bot_seed: 12345 },
      { tick: 500, enabled: false },
    ]);
  });
});

describe("Command ordering and source attribution (0002 §8)", () => {
  it("applies player/agent commands in arrival order followed by adjutant commands on the same tick", () => {
    const observedStartTicks: number[] = [];
    const customAdjutant: Bot = {
      act(v: View): Command[] {
        observedStartTicks.push(v.tick);
        if (v.tick === 0) {
          return [
            { tick: v.tick, type: CommandType.Move, squad: 3, point: { x: 30, y: 30 } },
            { tick: v.tick, type: CommandType.Move, squad: 4, point: { x: 40, y: 40 } },
          ];
        }
        return [];
      },
    };

    const session = createSession({ seed: 1, setup: defaultSetup() });
    session.setCustomAdjutant(customAdjutant, { kind: BotKind.Gather, bot_seed: 99 });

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
    // Run session to completion and verify hash parity.
    while (!session.over()) {
      session.advanceBy(DEFAULT_MAX_CATCH_UP_TICKS * MS_PER_TICK);
    }
    expect(session.result().hash).toBe(direct.hash);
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

  it("validates invalid speed, maxCatchUpTicks, elapsedMs, and bot_seed", () => {
    expect(() => createSession({ seed: 1, speed: 0 })).toThrow(RangeError);
    expect(() => createSession({ seed: 1, speed: -1 })).toThrow(RangeError);
    expect(() => createSession({ seed: 1, speed: Number.NaN })).toThrow(RangeError);
    expect(() => createSession({ seed: 1, maxCatchUpTicks: 0 })).toThrow(RangeError);
    expect(() => createSession({ seed: 1, maxCatchUpTicks: 1.5 })).toThrow(RangeError);

    const session = createSession({ seed: 1 });
    expect(() => session.advanceBy(-1)).toThrow(RangeError);
    expect(() => session.advanceTo(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => session.setSpeed(0)).toThrow(RangeError);
    expect(() => session.setAdjutant({ kind: BotKind.Reactive, bot_seed: 1.25 })).toThrow(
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

    // Post-end setAdjutant / setCustomAdjutant must not mutate adjutant_log.
    const logBefore = session.replay().adjutant_log;
    session.setAdjutant({ kind: BotKind.Reactive, bot_seed: 1 });
    session.setCustomAdjutant({ act: () => [] }, { kind: BotKind.Gather, bot_seed: 2 });
    expect(session.replay().adjutant_log).toEqual(logBefore);
  });

  it("validates bot_seed in setCustomAdjutant", () => {
    const session = createSession({ seed: 1 });
    expect(() =>
      session.setCustomAdjutant({ act: () => [] }, { kind: BotKind.Gather, bot_seed: 1.5 }),
    ).toThrow(RangeError);
  });

  it("reports per-step core rejections without duplicating prior rejections and resolves setup presets", () => {
    expect(resolveSetupPreset("default").unlocked.jobs).toHaveLength(4);
    expect(resolveSetupPreset("first_play").unlocked.jobs).toEqual(["warrior", "archer"]);

    const session = createSession({ seed: 1, setup: resolveSetupPreset("default") });
    // Empty squad upgrade -> rejected with empty_squad
    session.enqueue({ type: CommandType.Buy, squad: 2, node: "upgrade" });
    const r1 = session.stepOnce();
    expect(r1.rejections).toHaveLength(1);
    expect(r1.rejections[0]!.reason).toBe("empty_squad");

    // Next tick with no rejection must not re-emit prior rejection
    const r2 = session.stepOnce();
    expect(r2.rejections).toEqual([]);

    // Multiple rejections in a single catch-up chunk are all surfaced once
    session.enqueue({ type: CommandType.Buy, squad: 2, node: "upgrade" });
    session.enqueue({ type: CommandType.Buy, squad: 1, node: "revive" });
    const r3 = session.advanceBy(3 * MS_PER_TICK);
    expect(r3.rejections.map((r) => r.reason)).toEqual(["empty_squad", "nobody_downed"]);
    expect(session.stepOnce().rejections).toEqual([]);
  });
});
