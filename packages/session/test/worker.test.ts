import { BotKind } from "@g-iolite/bots";
import {
  CommandType,
  EV_START,
  NodeName,
  RUN_TICKS,
  defaultSetup,
  runSim,
  abilityUpgradeNode,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CATCH_UP_TICKS,
  MS_PER_TICK,
  SESSION_REJECT_ADJUTANT_ACTIVE,
  Session,
  attachSessionWorker,
  deriveAdjutantSeed,
  firstProfile,
  defaultChart,
  normalOriginFromProfile,
  runFromProfile,
  openForNextRun,
  withAssignedGoddess,
  resolveSetupPreset,
  replaySession,
  type WorkerClock,
  type WorkerMessagePort,
  type WorkerRequest,
  type WorkerResponse,
} from "../src/index.js";

class FakeWorkerPort implements WorkerMessagePort {
  readonly sent: WorkerResponse[] = [];
  private listeners = new Set<(event: { readonly data: unknown }) => void>();

  postMessage(message: WorkerResponse): void {
    this.sent.push(message);
  }

  addEventListener(_type: "message", listener: (event: { readonly data: unknown }) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(
    _type: "message",
    listener: (event: { readonly data: unknown }) => void,
  ): void {
    this.listeners.delete(listener);
  }

  receive(data: unknown): void {
    for (const listener of this.listeners) {
      listener({ data });
    }
  }
}

class FakeClock implements WorkerClock {
  nowMs = 0;
  private nextId = 1;
  readonly intervals = new Map<number, { cb: () => void; ms: number }>();
  readonly timeouts = new Map<number, { cb: () => void; ms: number }>();

  now(): number {
    return this.nowMs;
  }

  setInterval(cb: () => void, ms: number): number {
    const id = this.nextId++;
    this.intervals.set(id, { cb, ms });
    return id;
  }

  clearInterval(id: unknown): void {
    this.intervals.delete(id as number);
  }

  setTimeout(cb: () => void, ms: number): number {
    const id = this.nextId++;
    this.timeouts.set(id, { cb, ms });
    return id;
  }

  clearTimeout(id: unknown): void {
    this.timeouts.delete(id as number);
  }

  fireIntervals(): void {
    for (const entry of [...this.intervals.values()]) {
      entry.cb();
    }
  }

  fireTimeouts(): void {
    const entries = [...this.timeouts.entries()];
    this.timeouts.clear();
    for (const [, entry] of entries) {
      entry.cb();
    }
  }
}

function drainCatchUp(clock: FakeClock): void {
  let guard = 0;
  while (clock.timeouts.size > 0 && guard++ < RUN_TICKS + 1) {
    clock.fireTimeouts();
  }
  expect(clock.timeouts.size).toBe(0);
}

function ack(port: FakeWorkerPort, requestId: number) {
  return port.sent.find((m) => m.type === "command_ack" && m.requestId === requestId);
}

function latestTick(port: FakeWorkerPort) {
  return port.sent.findLast((m) => m.type === "tick");
}

describe("SessionWorkerHost", () => {
  it("requires a legal profile-derived origin for ordinary Worker launches (#450)", () => {
    const port = new FakeWorkerPort();
    const host = attachSessionWorker(port, new FakeClock());
    const normalOrigin = normalOriginFromProfile(firstProfile());
    const trial = resolveSetupPreset("jobs_gold_ultimate");
    port.receive({ type: "start", config: { seed: 1, playMode: "normal", setup: trial } });
    expect(port.sent.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringMatching(/normal origin/),
    });
    port.receive({
      type: "start",
      config: { seed: 1, playMode: "normal", setup: trial, normalOrigin },
    });
    expect(port.sent.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringMatching(/normal plan/),
    });
    port.receive({
      type: "start",
      config: { seed: 1, playMode: "debug", setup: trial, normalOrigin },
    });
    expect(port.sent.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringMatching(/normal play mode/),
    });
    // An old replay's unversioned normal origin is never a new Worker launch (#453).
    port.receive({
      type: "start",
      config: {
        seed: 1,
        playMode: "normal",
        normalOrigin: { ...normalOrigin, ability_schema_version: undefined },
      },
    });
    expect(port.sent.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringMatching(/normal origin.*schema 3/),
    });
    port.receive({ type: "start", config: { seed: 1, playMode: "normal", normalOrigin } });
    expect(port.sent.at(-1)).toMatchObject({
      type: "started",
      setup: runFromProfile(firstProfile()).setup,
    });
    host.dispose();
  });

  it("derives ordinary growth before Worker launch and rejects hand-edited raw fields", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);
    const chart = defaultChart();
    const ids = new Set(["ability_level_brace_1"]);
    for (const id of ids)
      chart.find((row) => row.id === id)!.requires.forEach((need) => ids.add(need));
    const profile = {
      ...firstProfile(),
      opened: chart.filter((row) => ids.has(row.id)).map((row) => row.id),
      formation: {
        squad_jobs: ["warrior"],
        abilities: [],
        goddess_ids: ["iolite"] as const,
        goddess_squads: [],
      },
    };
    const normalOrigin = normalOriginFromProfile(profile);
    port.receive({ type: "start", config: { seed: 1, playMode: "normal", normalOrigin } });
    const started = port.sent.at(-1);
    expect(started).toMatchObject({
      type: "started",
      setup: {
        ability_levels: { brace: 1 },
        economy_rules: "none",
        ability_rules: "lineage_passive",
      },
    });
    if (started?.type !== "started") throw new Error("Worker start failed");
    port.receive({
      type: "command",
      command: { type: CommandType.Buy, squad: 1, node: abilityUpgradeNode("brace") },
      requestId: 1,
    });
    expect(ack(port, 1)).toMatchObject({ queued: true });
    clock.nowMs = MS_PER_TICK;
    clock.fireIntervals();
    drainCatchUp(clock);
    expect(latestTick(port)).toMatchObject({
      view: { economy_rules: "none", loot: 0 },
      rejections: [expect.objectContaining({ reason: "economy_disabled" })],
    });
    port.receive({
      type: "start",
      config: {
        seed: 1,
        playMode: "normal",
        normalOrigin,
        setup: { ...started.setup, ability_levels: {} },
      },
    });
    expect(port.sent.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringMatching(/normal plan/),
    });
    host.dispose();
  });

  it("times assigned goddess toggles at FIFO boundaries and never enables an unassigned seat", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);
    const p = withAssignedGoddess(
      openForNextRun({ ...firstProfile(), stars: 3 }, "squads_2"),
      2,
      null,
    );
    const normalOrigin = normalOriginFromProfile(p);
    port.receive({
      type: "start",
      config: { seed: 2, playMode: "normal", normalOrigin, maxCatchUpTicks: 2 },
    });
    expect(port.sent.at(-1)).toMatchObject({ type: "started", adjutantSquads: [false, false] });
    clock.nowMs = 550;
    port.receive({ type: "set_assigned_goddesses", enabled: true });
    expect(latestTick(port)).toMatchObject({ tick: 2 });
    port.receive({
      type: "command",
      requestId: 71,
      command: { type: CommandType.Move, squad: 1, point: { x: 100, y: 0 } },
    });
    expect(ack(port, 71)).toBeUndefined();
    drainCatchUp(clock);
    expect(port.sent.findLast((m) => m.type === "adjutant_state")).toMatchObject({
      adjutantSquads: [true, false],
    });
    expect(ack(port, 71)).toMatchObject({ queued: false, scheduledTick: 5 });
    port.receive({ type: "set_assigned_goddesses", squad: 2, enabled: true });
    expect(port.sent.at(-1)).toMatchObject({
      type: "error",
      message: expect.stringMatching(/no assigned goddess/),
    });
    port.receive({ type: "set_assigned_goddesses", enabled: false });
    expect(port.sent.at(-1)).toMatchObject({
      type: "adjutant_state",
      adjutantSquads: [false, false],
    });
    port.receive({
      type: "command",
      requestId: 72,
      command: { type: CommandType.Move, squad: 1, point: { x: 100, y: 0 } },
    });
    expect(ack(port, 72)).toMatchObject({ queued: true, scheduledTick: 5 });
    host.dispose();
  });

  it("runs a full session over Web Worker messages including per-squad adjutant toggle, chunked catch-up, and matches runSim", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);

    const setup = defaultSetup();
    const seed = 19;

    port.receive({
      type: "start",
      config: { seed, setup },
    } satisfies WorkerRequest);

    expect(port.sent).toHaveLength(1);
    const started = port.sent[0]!;
    expect(started.type).toBe("started");
    if (started.type === "started") {
      expect(started.tick).toBe(0);
      expect(started.events.some((e) => e.kind === EV_START)).toBe(true);
      expect(started.adjutantSquads).toEqual([false, false, false, false]);
    }

    // Queue a player command and an agent command before tick 0 runs.
    port.receive({
      type: "command",
      requestId: 1,
      source: "player",
      command: { type: CommandType.Move, squad: 1, point: { x: 100, y: 100 } },
    } satisfies WorkerRequest);
    port.receive({
      type: "command",
      requestId: 2,
      source: "agent",
      command: { type: CommandType.Run, squad: 2, point: { x: -100, y: -100 } },
    } satisfies WorkerRequest);

    expect(port.sent[1]).toEqual({
      type: "command_ack",
      requestId: 1,
      queued: true,
      scheduledTick: 0,
    });
    expect(port.sent[2]).toEqual({
      type: "command_ack",
      requestId: 2,
      queued: true,
      scheduledTick: 0,
    });

    // Advance 1 tick normally.
    clock.nowMs += MS_PER_TICK;
    clock.fireIntervals();
    const tick1 = port.sent[3]!;
    expect(tick1.type).toBe("tick");
    if (tick1.type === "tick") {
      expect(tick1.ticksAdvanced).toBe(1);
      expect(tick1.tick).toBe(1);
      expect(tick1.remainingTicks).toBe(0);
    }

    // Enable squad 1 goddess, attempt a blocked player command on squad 1, then catch up to end.
    port.receive({
      type: "set_squad_adjutant",
      squad: 1,
      adjutant: { kind: BotKind.Goddess },
    } satisfies WorkerRequest);
    expect(port.sent[4]).toEqual({
      type: "adjutant_state",
      adjutantSquads: [true, false, false, false],
    });

    port.receive({
      type: "command",
      requestId: 3,
      source: "player",
      command: { type: CommandType.Move, squad: 1, point: { x: 0, y: 0 } },
    } satisfies WorkerRequest);
    expect(port.sent[5]).toEqual({
      type: "command_ack",
      requestId: 3,
      queued: false,
      scheduledTick: 1,
      rejectedReason: SESSION_REJECT_ADJUTANT_ACTIVE,
    });

    clock.nowMs += RUN_TICKS * MS_PER_TICK;
    clock.fireIntervals();

    // First catch-up chunk is capped at DEFAULT_MAX_CATCH_UP_TICKS and schedules a continuation timeout.
    const chunk1 = port.sent[6]!;
    expect(chunk1.type).toBe("tick");
    if (chunk1.type === "tick") {
      expect(chunk1.ticksAdvanced).toBe(DEFAULT_MAX_CATCH_UP_TICKS);
      expect(chunk1.remainingTicks).toBeGreaterThan(0);
      expect(chunk1.rejections?.some((r) => r.reason === SESSION_REJECT_ADJUTANT_ACTIVE)).toBe(
        true,
      );
    }
    expect(clock.timeouts.size).toBe(1);

    // Drain continuation timeouts until run ends.
    let guard = 0;
    while (clock.timeouts.size > 0 && guard < 30) {
      clock.fireTimeouts();
      guard++;
    }

    const ended = port.sent[port.sent.length - 1]!;
    expect(ended.type).toBe("ended");
    expect(clock.intervals.size).toBe(0);
    expect(clock.timeouts.size).toBe(0);

    if (ended.type === "ended") {
      const direct = runSim({ seed, setup }, ended.replay.commands);
      const rebuilt = replaySession(ended.replay);
      expect(ended.result.hash).toBe(direct.hash);
      expect(ended.replay.hash).toBe(direct.hash);
      expect(rebuilt.result.hash).toBe(direct.hash);
      expect(ended.replay.command_sources.slice(0, 2)).toEqual(["player", "agent"]);
      expect(ended.replay.adjutant_log).toEqual([
        {
          tick: 1,
          squad: 1,
          enabled: true,
          kind: BotKind.Goddess,
          bot_seed: deriveAdjutantSeed(setup, 1),
        },
      ]);
    }

    host.dispose();
  });

  it("supports set_all_adjutants toggle and reports synchronized adjutant_state", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);

    port.receive({ type: "start", config: { seed: 3 } } satisfies WorkerRequest);
    port.receive({
      type: "set_all_adjutants",
      adjutant: { kind: BotKind.Goddess },
    } satisfies WorkerRequest);
    expect(port.sent[1]).toEqual({
      type: "adjutant_state",
      adjutantSquads: [true, true, true, true],
    });

    port.receive({
      type: "set_all_adjutants",
      adjutant: null,
    } satisfies WorkerRequest);
    expect(port.sent[2]).toEqual({
      type: "adjutant_state",
      adjutantSquads: [false, false, false, false],
    });

    host.dispose();
  });

  it("advances exactly 1, 2, 4, then 1 tick for equal clock intervals at the UI's speeds (#132, #347)", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);
    port.receive({ type: "start", config: { seed: 1, speed: 1 } } satisfies WorkerRequest);

    let total = 0;
    for (const [index, speed] of [1, 2, 4, 1].entries()) {
      if (index !== 0) port.receive({ type: "set_speed", speed } satisfies WorkerRequest);
      expect(clock.intervals.size).toBe(1);
      expect([...clock.intervals.values()][0]!.ms).toBe(MS_PER_TICK / speed);
      clock.nowMs += MS_PER_TICK;
      clock.fireIntervals();
      total += speed;
      expect(port.sent.at(-1)).toMatchObject({
        type: "tick",
        tick: total,
        ticksAdvanced: speed,
        view: { tick: total },
      });
    }
    expect(port.sent.filter((message) => message.type === "error")).toEqual([]);
    host.dispose();
  });

  it("reports errors cleanly on invalid requests and stops timers on stop", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);

    port.receive({ type: "not_a_real_message" });
    expect(port.sent[0]).toEqual({
      type: "error",
      message: "session worker: invalid request message",
    });

    port.receive({
      type: "command",
      command: { type: CommandType.Move, squad: 1, point: { x: 0, y: 0 } },
    } satisfies WorkerRequest);
    expect(port.sent[1]).toEqual({
      type: "error",
      message: "session worker: no active session",
    });

    port.receive({ type: "start", config: { seed: 1 } } satisfies WorkerRequest);
    expect(clock.intervals.size).toBe(1);

    port.receive({ type: "set_speed", speed: 2 } satisfies WorkerRequest);
    expect(clock.intervals.size).toBe(1);
    const interval = [...clock.intervals.values()][0]!;
    expect(interval.ms).toBe(50);

    port.receive({ type: "stop" } satisfies WorkerRequest);
    expect(clock.intervals.size).toBe(0);
    expect(clock.timeouts.size).toBe(0);

    host.dispose();
  });

  it("rejects malformed payloads without tearing down an active session", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);

    port.receive({ type: "start", config: { seed: 1 } } satisfies WorkerRequest);
    expect(clock.intervals.size).toBe(1);

    // Missing config, invalid config speed, malformed adjutant requests, missing command must not kill active run.
    port.receive({ type: "start" });
    port.receive({ type: "start", config: { seed: 1, speed: 0 } });
    port.receive({ type: "set_squad_adjutant" });
    port.receive({ type: "set_all_adjutants" });
    port.receive({ type: "command" });

    expect(port.sent[1]).toEqual({
      type: "error",
      message: "session worker: invalid request message",
    });
    expect(port.sent[2]?.type).toBe("error");
    expect(port.sent[3]).toEqual({
      type: "error",
      message: "session worker: invalid request message",
    });
    expect(port.sent[4]).toEqual({
      type: "error",
      message: "session worker: invalid request message",
    });
    expect(port.sent[5]).toEqual({
      type: "error",
      message: "session worker: invalid request message",
    });

    // Active session and timer must still be alive and advancing.
    expect(clock.intervals.size).toBe(1);
    clock.nowMs += MS_PER_TICK;
    clock.fireIntervals();
    const tickMsg = port.sent[6]!;
    expect(tickMsg.type).toBe("tick");
    if (tickMsg.type === "tick") {
      expect(tickMsg.tick).toBe(1);
    }

    host.dispose();
  });

  it.each([false, true])(
    "keeps a delayed command out of previously elapsed chunks (timer already ran: %s) and carries the fractional tick (#350)",
    (timerFirst) => {
      const port = new FakeWorkerPort();
      const clock = new FakeClock();
      const host = attachSessionWorker(port, clock);
      const setup = defaultSetup();
      const initial = { type: CommandType.Move, squad: 1, point: { x: 100, y: 100 } };
      const late = { type: CommandType.Run, squad: 2, point: { x: -100, y: -100 } };
      port.receive({
        type: "start",
        config: { seed: 19, setup, maxCatchUpTicks: 2 },
      } satisfies WorkerRequest);
      port.receive({ type: "command", command: initial, requestId: 1 } satisfies WorkerRequest);
      expect(ack(port, 1)).toMatchObject({ queued: true, scheduledTick: 0 });

      // The worker has 5.5 ticks of elapsed time. Cover both a message before
      // the delayed timer and a message arriving after the timer ran one chunk.
      clock.nowMs = 5.5 * MS_PER_TICK;
      if (timerFirst) {
        clock.fireIntervals();
        expect(latestTick(port)).toMatchObject({ ticksAdvanced: 2, tick: 2, remainingTicks: 3 });
      }
      port.receive({
        type: "command",
        command: late,
        source: "agent",
        requestId: 2,
      } satisfies WorkerRequest);
      expect(ack(port, 2)).toBeUndefined();
      expect(latestTick(port)).toMatchObject({
        ticksAdvanced: 2,
        tick: timerFirst ? 4 : 2,
        remainingTicks: timerFirst ? 1 : 3,
      });
      expect(clock.timeouts.size).toBe(1);
      if (!timerFirst) {
        clock.fireTimeouts();
        expect(ack(port, 2)).toBeUndefined();
        expect(latestTick(port)).toMatchObject({ ticksAdvanced: 2, tick: 4, remainingTicks: 1 });
      }
      drainCatchUp(clock);
      expect(ack(port, 2)).toMatchObject({ queued: true, scheduledTick: 5 });

      const ref = new Session({ seed: 19, setup });
      ref.enqueue(initial);
      ref.advanceBy(5 * MS_PER_TICK);
      expect(latestTick(port)).toMatchObject({ tick: 5, view: ref.view() });
      ref.enqueue(late, "agent");
      ref.stepOnce();

      // The half tick from before receipt remains; another half tick runs tick 5.
      clock.nowMs += 0.5 * MS_PER_TICK;
      clock.fireIntervals();
      expect(latestTick(port)).toMatchObject({ ticksAdvanced: 1, tick: 6, view: ref.view() });
      expect(port.sent.filter((m) => m.type === "error")).toEqual([]);
      host.dispose();
    },
  );

  it("accounts each queued speed change at its receipt time, including fractional carry-over (#350)", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);
    port.receive({
      type: "start",
      config: { seed: 1, speed: 1, maxCatchUpTicks: 2 },
    } satisfies WorkerRequest);

    // At 550ms, 5 ticks and 50ms belong to the old 1x speed.
    clock.nowMs = 550;
    port.receive({ type: "set_speed", speed: 2 } satisfies WorkerRequest);
    expect(latestTick(port)).toMatchObject({ tick: 2, ticksAdvanced: 2, remainingTicks: 3 });
    expect([...clock.intervals.values()][0]!.ms).toBe(MS_PER_TICK);
    // Arrives while the first speed change is still waiting for its boundary.
    clock.nowMs = 625;
    port.receive({ type: "set_speed", speed: 4 } satisfies WorkerRequest);
    clock.nowMs = 650;
    port.receive({
      type: "command",
      requestId: 3,
      command: { type: CommandType.Move, squad: 1, point: { x: 100, y: 0 } },
    } satisfies WorkerRequest);
    expect(ack(port, 3)).toBeUndefined();
    // A real interval callback arrives at a later time, before the continuation.
    // It must still stop at the oldest pending receipt (625ms), not at 675ms.
    clock.nowMs = 675;
    clock.fireIntervals();
    expect(latestTick(port)).toMatchObject({ tick: 7, ticksAdvanced: 2 });
    expect(ack(port, 3)).toBeUndefined();
    drainCatchUp(clock);

    // 550*1 + 75*2 + 25*4 = 800ms of game time, not 650*4.
    expect(ack(port, 3)).toMatchObject({ queued: true, scheduledTick: 8 });
    expect(latestTick(port)).toMatchObject({ tick: 8 });
    expect(clock.intervals.size).toBe(1);
    expect([...clock.intervals.values()][0]!.ms).toBe(25);
    expect(port.sent.filter((m) => m.type === "tick").every((m) => m.ticksAdvanced <= 2)).toBe(
      true,
    );
    // The last 25ms after the command receipt belongs to the new 4x speed.
    clock.fireIntervals();
    expect(latestTick(port)).toMatchObject({ tick: 9, ticksAdvanced: 1 });
    port.receive({ type: "set_speed", speed: 1 } satisfies WorkerRequest);
    clock.nowMs += 100;
    clock.fireIntervals();
    expect(latestTick(port)).toMatchObject({ tick: 10, ticksAdvanced: 1 });
    host.dispose();
  });

  it("applies delayed squad/all adjutant changes and ownership checks in receipt order, matching a fixed-tick replay (#350)", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);
    const setup = defaultSetup();
    const config = { seed: 19, setup, adjutants: { 1: { kind: BotKind.Goddess } } };
    const playerMove = { type: CommandType.Move, squad: 1, point: { x: 100, y: 100 } };
    const blocked = { type: CommandType.Move, squad: 2, point: { x: 0, y: 0 } };
    const agentMove = { type: CommandType.Run, squad: 2, point: { x: -100, y: 50 } };
    port.receive({
      type: "start",
      config: { ...config, maxCatchUpTicks: 40 },
    } satisfies WorkerRequest);

    clock.nowMs = 100 * MS_PER_TICK;
    port.receive({ type: "set_squad_adjutant", squad: 1, adjutant: null } satisfies WorkerRequest);
    expect(latestTick(port)).toMatchObject({ tick: 40, remainingTicks: 60 });
    expect(port.sent.some((m) => m.type === "adjutant_state")).toBe(false);

    // These messages arrive in the middle of catching up to earlier boundaries.
    clock.nowMs = 110 * MS_PER_TICK;
    port.receive({ type: "command", requestId: 11, command: playerMove } satisfies WorkerRequest);
    clock.nowMs = 120 * MS_PER_TICK;
    port.receive({
      type: "set_all_adjutants",
      adjutant: { kind: BotKind.ApprenticeGoddess },
    } satisfies WorkerRequest);
    clock.nowMs = 130 * MS_PER_TICK;
    port.receive({ type: "command", requestId: 12, command: blocked } satisfies WorkerRequest);
    clock.nowMs = 140 * MS_PER_TICK;
    port.receive({ type: "set_all_adjutants", adjutant: null } satisfies WorkerRequest);
    clock.nowMs = 145 * MS_PER_TICK;
    port.receive({
      type: "command",
      requestId: 13,
      command: agentMove,
      source: "agent",
    } satisfies WorkerRequest);
    drainCatchUp(clock);
    expect(ack(port, 11)).toMatchObject({ queued: true, scheduledTick: 110 });
    expect(ack(port, 12)).toMatchObject({
      queued: false,
      scheduledTick: 130,
      rejectedReason: SESSION_REJECT_ADJUTANT_ACTIVE,
    });
    expect(ack(port, 13)).toMatchObject({ queued: true, scheduledTick: 145 });
    expect(port.sent.filter((m) => m.type === "adjutant_state")).toEqual([
      { type: "adjutant_state", adjutantSquads: [false, false, false, false] },
      { type: "adjutant_state", adjutantSquads: [true, true, true, true] },
      { type: "adjutant_state", adjutantSquads: [false, false, false, false] },
    ]);

    // Expected game state is specified independently by advancing to each fixed tick
    // and applying exactly the same operations, with no worker clock.
    const ref = new Session(config);
    ref.advanceBy(100 * MS_PER_TICK);
    ref.setSquadAdjutant(1, null);
    ref.advanceBy(10 * MS_PER_TICK);
    ref.enqueue(playerMove);
    ref.advanceBy(10 * MS_PER_TICK);
    ref.setAllSquadAdjutants({ kind: BotKind.ApprenticeGoddess });
    ref.advanceBy(10 * MS_PER_TICK);
    expect(ref.enqueue(blocked).queued).toBe(false);
    ref.advanceBy(10 * MS_PER_TICK);
    ref.setAllSquadAdjutants(null);
    ref.advanceBy(5 * MS_PER_TICK);
    ref.enqueue(agentMove, "agent");
    expect(latestTick(port)).toMatchObject({ tick: 145, view: ref.view() });

    // A catch-up to the actual end must preserve the entire replay and hash.
    clock.nowMs += RUN_TICKS * MS_PER_TICK;
    clock.fireIntervals();
    drainCatchUp(clock);
    while (!ref.over()) ref.advanceBy(DEFAULT_MAX_CATCH_UP_TICKS * MS_PER_TICK);
    const ended = port.sent.findLast((m) => m.type === "ended");
    expect(ended?.type).toBe("ended");
    if (ended?.type === "ended") {
      expect(ended.replay).toEqual(ref.replay());
      expect(ended.result.hash).toBe(ref.result().hash);
      expect(replaySession(ended.replay).result.hash).toBe(ended.result.hash);
      expect(runSim({ seed: config.seed, setup }, ended.replay.commands).hash).toBe(
        ended.result.hash,
      );
    }
    expect(clock.intervals.size).toBe(0);
    expect(port.sent.filter((m) => m.type === "ended")).toHaveLength(1);
    host.dispose();
  });

  it("rejects late commands when the elapsed time already ended the run (#350)", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);
    const setup = {
      ...defaultSetup(),
      tuning: { guild_durability: 15, apex_start_count: 1, apex_drain_per_second: 10 },
    };
    port.receive({
      type: "start",
      config: { seed: 1, setup, maxCatchUpTicks: 2 },
    } satisfies WorkerRequest);
    clock.nowMs = 100 * MS_PER_TICK;
    port.receive({
      type: "command",
      requestId: 21,
      command: { type: CommandType.Move, squad: 1, point: { x: 0, y: 0 } },
    } satisfies WorkerRequest);
    expect(ack(port, 21)).toBeUndefined();
    // The run is still catching up, so queue more requests before it falls.
    port.receive({
      type: "set_all_adjutants",
      adjutant: { kind: BotKind.Goddess },
    } satisfies WorkerRequest);
    port.receive({
      type: "command",
      source: "agent",
      requestId: 22,
      command: { type: CommandType.Run, squad: 2, point: { x: 100, y: 100 } },
    } satisfies WorkerRequest);
    expect(ack(port, 22)).toBeUndefined();
    drainCatchUp(clock);
    const ended = port.sent.findLast((m) => m.type === "ended");
    expect(ended?.type).toBe("ended");
    if (ended?.type === "ended") {
      expect(ack(port, 21)).toMatchObject({ queued: false, scheduledTick: ended.tick });
      expect(ack(port, 22)).toMatchObject({ queued: false, scheduledTick: ended.tick });
      expect(ended.replay.commands).toEqual([]);
      expect(ended.replay.adjutant_log).toEqual([]);
      expect(port.sent.findIndex((m) => m.type === "ended")).toBeLessThan(
        port.sent.indexOf(ack(port, 21)!),
      );
    }
    expect(port.sent.filter((m) => m.type === "adjutant_state")).toEqual([
      { type: "adjutant_state", adjutantSquads: [false, false, false, false] },
    ]);
    port.receive({ type: "set_speed", speed: 2 } satisfies WorkerRequest);
    port.receive({
      type: "set_all_adjutants",
      adjutant: { kind: BotKind.Goddess },
    } satisfies WorkerRequest);
    expect(port.sent.filter((m) => m.type === "ended")).toHaveLength(1);
    expect(clock.intervals.size).toBe(0);
    expect(clock.timeouts.size).toBe(0);
    host.dispose();
  });

  it("does not drain an ownership rejection when another input arrives before a whole tick (#350)", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);
    port.receive({
      type: "start",
      config: { seed: 1, adjutants: { 1: { kind: BotKind.Goddess } } },
    } satisfies WorkerRequest);
    clock.nowMs = 20;
    port.receive({
      type: "command",
      requestId: 41,
      command: { type: CommandType.Move, squad: 1, point: { x: 0, y: 0 } },
    } satisfies WorkerRequest);
    expect(ack(port, 41)).toMatchObject({
      queued: false,
      scheduledTick: 0,
      rejectedReason: SESSION_REJECT_ADJUTANT_ACTIVE,
    });
    clock.nowMs = 40;
    port.receive({
      type: "command",
      source: "agent",
      requestId: 42,
      command: { type: CommandType.Buy, squad: 2, node: NodeName.Deploy },
    } satisfies WorkerRequest);
    expect(ack(port, 42)).toMatchObject({ queued: true, scheduledTick: 0 });
    clock.fireIntervals();
    expect(latestTick(port)).toBeUndefined();
    clock.nowMs = 100;
    clock.fireIntervals();
    expect(latestTick(port)).toMatchObject({
      tick: 1,
      ticksAdvanced: 1,
      rejections: [
        { tick: 0, type: CommandType.Move, squad: 1, reason: SESSION_REJECT_ADJUTANT_ACTIVE },
      ],
    });
    host.dispose();
  });

  it("reports a deferred invalid speed and continues later timed requests at the prior speed (#350)", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);
    port.receive({
      type: "start",
      config: { seed: 1, maxCatchUpTicks: 2 },
    } satisfies WorkerRequest);
    clock.nowMs = 550;
    port.receive({ type: "set_speed", speed: 0 } satisfies WorkerRequest);
    expect(port.sent.some((m) => m.type === "error")).toBe(false);
    clock.nowMs = 600;
    port.receive({ type: "set_speed", speed: 2 } satisfies WorkerRequest);
    clock.nowMs = 650;
    port.receive({
      type: "command",
      requestId: 43,
      command: { type: CommandType.Move, squad: 1, point: { x: 0, y: 0 } },
    } satisfies WorkerRequest);
    drainCatchUp(clock);
    expect(port.sent.filter((m) => m.type === "error")).toEqual([
      { type: "error", message: "session: speed must be a finite positive number (got 0)" },
    ]);
    // 600ms at 1x + 50ms at 2x, exactly seven ticks.
    expect(ack(port, 43)).toMatchObject({ queued: true, scheduledTick: 7 });
    expect(latestTick(port)).toMatchObject({ tick: 7 });
    expect([...clock.intervals.values()][0]!.ms).toBe(50);
    host.dispose();
  });

  it("discards an old pending request on stop or replacement start (#350)", () => {
    for (const replace of [false, true]) {
      const port = new FakeWorkerPort();
      const clock = new FakeClock();
      const host = attachSessionWorker(port, clock);
      port.receive({
        type: "start",
        config: { seed: 1, maxCatchUpTicks: 2 },
      } satisfies WorkerRequest);
      clock.nowMs = 10 * MS_PER_TICK;
      port.receive({
        type: "command",
        requestId: 31,
        command: { type: CommandType.Move, squad: 1, point: { x: 0, y: 0 } },
      } satisfies WorkerRequest);
      expect(ack(port, 31)).toBeUndefined();
      expect(clock.timeouts.size).toBe(1);
      if (!replace) port.receive({ type: "stop" } satisfies WorkerRequest);
      port.receive({
        type: "start",
        config: { seed: 2, maxCatchUpTicks: 2 },
      } satisfies WorkerRequest);
      expect(clock.timeouts.size).toBe(0);
      clock.nowMs += MS_PER_TICK;
      clock.fireIntervals();
      expect(latestTick(port)).toMatchObject({ tick: 1 });
      expect(ack(port, 31)).toBeUndefined();
      host.dispose();
    }
  });

  it("does not re-arm timers or emit duplicate ended events on post-end set_speed / set_squad_adjutant", () => {
    const port = new FakeWorkerPort();
    const clock = new FakeClock();
    const host = attachSessionWorker(port, clock);

    port.receive({
      type: "start",
      config: { seed: 1, maxCatchUpTicks: RUN_TICKS + 10 },
    } satisfies WorkerRequest);

    clock.nowMs += RUN_TICKS * MS_PER_TICK;
    clock.fireIntervals();

    const endedCountBefore = port.sent.filter((m) => m.type === "ended").length;
    expect(endedCountBefore).toBe(1);
    expect(clock.intervals.size).toBe(0);

    // Post-end set_speed and set_squad_adjutant must not re-arm timers or emit another ended event.
    port.receive({ type: "set_speed", speed: 2 } satisfies WorkerRequest);
    port.receive({
      type: "set_squad_adjutant",
      squad: 1,
      adjutant: { kind: BotKind.Goddess },
    } satisfies WorkerRequest);

    expect(clock.intervals.size).toBe(0);
    expect(clock.timeouts.size).toBe(0);
    expect(port.sent.filter((m) => m.type === "ended")).toHaveLength(1);

    host.dispose();
  });
});
