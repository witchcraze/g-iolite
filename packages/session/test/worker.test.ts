import { BotKind } from "@g-iolite/bots";
import { CommandType, EV_START, RUN_TICKS, defaultSetup, runSim } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CATCH_UP_TICKS,
  MS_PER_TICK,
  SESSION_REJECT_ADJUTANT_ACTIVE,
  attachSessionWorker,
  deriveAdjutantSeed,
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

describe("SessionWorkerHost", () => {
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
