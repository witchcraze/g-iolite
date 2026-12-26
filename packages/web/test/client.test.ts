import {
  Session,
  SessionWorkerHost,
  firstProfile,
  normalOriginFromProfile,
  openForNextRun,
  runFromProfile,
  withAssignedGoddess,
  withGoddess,
  type SessionReplay,
  type GoddessTraceEntry,
  type WorkerClock,
  type WorkerMessagePort,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import { RunClient, allAdjutantsOn, type ClientMessagePort } from "../src/client.js";
import { SPEEDS } from "../src/controls.js";

const TEST_SEED = 1;

/**
 * In-memory bidirectional port pair that uses structuredClone on every message,
 * mirroring the browser Web Worker postMessage boundary.
 */
function createStructuredClonePortPair(): {
  clientPort: ClientMessagePort;
  workerPort: WorkerMessagePort;
  terminated: () => boolean;
} {
  const clientListeners = new Set<(event: { readonly data: unknown }) => void>();
  const workerListeners = new Set<(event: { readonly data: unknown }) => void>();
  let isTerminated = false;

  const clientPort: ClientMessagePort = {
    postMessage(message: WorkerRequest) {
      if (isTerminated) {
        return;
      }
      const cloned = structuredClone(message);
      for (const listener of workerListeners) {
        listener({ data: cloned });
      }
    },
    addEventListener(_type, listener) {
      clientListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      clientListeners.delete(listener);
    },
    terminate() {
      isTerminated = true;
      clientListeners.clear();
      workerListeners.clear();
    },
  };

  const workerPort: WorkerMessagePort = {
    postMessage(message: WorkerResponse) {
      if (isTerminated) {
        return;
      }
      const cloned = structuredClone(message);
      for (const listener of clientListeners) {
        listener({ data: cloned });
      }
    },
    addEventListener(_type, listener) {
      workerListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      workerListeners.delete(listener);
    },
  };

  return { clientPort, workerPort, terminated: () => isTerminated };
}

class FakeWorkerClock implements WorkerClock {
  private nowMs = 0;
  private nextId = 1;
  private readonly intervals = new Map<number, { cb: () => void; ms: number }>();
  private readonly timeouts = new Map<number, () => void>();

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

  setTimeout(cb: () => void): number {
    const id = this.nextId++;
    this.timeouts.set(id, cb);
    return id;
  }

  clearTimeout(id: unknown): void {
    this.timeouts.delete(id as number);
  }

  step(deltaMs: number): void {
    this.nowMs += deltaMs;
    for (const entry of [...this.intervals.values()]) {
      entry.cb();
    }
    while (this.timeouts.size > 0) {
      const pending = [...this.timeouts.entries()];
      this.timeouts.clear();
      for (const [, cb] of pending) {
        cb();
      }
    }
  }
}

describe("RunClient <-> SessionWorkerHost integration", () => {
  it("produces identical result hash across two default-seed runs and matches direct Session", () => {
    const { clientPort, workerPort, terminated } = createStructuredClonePortPair();
    const clock = new FakeWorkerClock();
    const host = new SessionWorkerHost(workerPort, clock);

    let snapshots = 0;
    const client = new RunClient(clientPort, {
      onSnapshot: () => {
        snapshots++;
      },
    });

    // Run 1 via Worker bridge
    client.start({ seed: TEST_SEED });
    expect(client.getState().status).toBe("running");

    // Advance in 100ms (1-tick) steps until the run ends (max 9000 ticks = 15 min)
    for (let i = 0; i < 9100 && client.getState().status === "running"; i++) {
      clock.step(100);
    }

    const first = client.getState();
    expect(first.status).toBe("ended");
    expect(first.result).not.toBeNull();
    expect(first.replay).not.toBeNull();
    const damage = first.view!.guild_damage!;
    expect(damage.apex_loss + damage.intrusion_loss).toBe(
      first.guildMax - Math.max(0, first.view!.guild_durability),
    );
    expect(snapshots).toBeGreaterThan(100);

    // Run 2 via restart() with the exact same seed & default setup
    client.restart();
    expect(client.getState().status).toBe("running");
    expect(client.getState().view!.guild_damage).toEqual({
      apex_pressure_per_second: 0,
      apex_loss: 0,
      intrusion_loss: 0,
      last_intrusion_tick: -1,
    });
    client.setSpeed(4);
    for (let i = 0; i < 9100 && client.getState().status === "running"; i++) {
      clock.step(100);
    }

    const second = client.getState();
    expect(second.status).toBe("ended");
    expect(second.result).not.toBeNull();
    expect(second.result!.hash).toBe(first.result!.hash);
    expect(second.result!.score).toBe(first.result!.score);
    expect(second.result!.end_tick).toBe(first.result!.end_tick);
    expect(second.result!.won).toBe(first.result!.won);
    expect(second.replay!.checkpoints).toEqual(first.replay!.checkpoints);
    expect(second.view!.guild_damage).toEqual(damage);

    // Direct packages/session run must match bit-for-bit
    const direct = new Session({ seed: TEST_SEED });
    while (!direct.over()) {
      direct.stepOnce();
    }
    const directResult = direct.result();
    expect(first.result!.hash).toBe(directResult.hash);
    expect(first.result!.score).toBe(directResult.score);
    expect(first.result!.end_tick).toBe(directResult.end_tick);
    expect(first.result!.won).toBe(directResult.won);
    expect(first.view!.guild_damage).toEqual(direct.view().guild_damage);

    client.dispose();
    host.dispose();
    expect(terminated()).toBe(true);
  });

  it("does not send view-dependent commands until the active start is acknowledged (#556)", () => {
    const sent: WorkerRequest[] = [];
    let listener: ((event: { readonly data: unknown }) => void) | undefined;
    const client = new RunClient({
      postMessage: (message) => sent.push(message),
      addEventListener: (_type, receive) => {
        listener = receive;
      },
      removeEventListener: () => {
        listener = undefined;
      },
    });
    const session = new Session({ seed: TEST_SEED });
    const view = session.view();
    const started: WorkerResponse = {
      type: "started",
      tick: 0,
      setup: session.getSetup(),
      view,
      terrain: session.terrainView(),
      events: [],
      adjutantSquads: [true, false, false, false],
    };
    const move = { type: "move", squad: 1, point: view.guild } as const;
    const checkWaiting = (): void => {
      const count = sent.length;
      expect(client.getState().status).toBe("running");
      expect(client.getState().view).toBeNull();
      expect(client.sendCommand(move)).toBe(false);
      expect(client.setSquadAdjutant(1, true)).toBe(false);
      expect(client.setAllAdjutants(true)).toBe(false);
      expect(sent).toHaveLength(count);
    };

    client.start({ seed: TEST_SEED });
    checkWaiting();
    client.setSpeed(2);
    expect(sent.map((r) => r.type)).toEqual(["start", "set_speed"]);
    client.restart();
    checkWaiting();
    listener!({ data: started }); // superseded start
    listener!({ data: { type: "tick", tick: 1, view, events: [], ticksAdvanced: 1 } });
    checkWaiting();
    listener!({ data: started }); // active restart
    expect(client.getState().view).toEqual(view);
    expect(client.getState().adjutantSquads[0]).toBe(true);
    expect(client.setSquadAdjutant(1, false)).toBe(true);
    expect(sent.at(-1)).toEqual({ type: "set_squad_adjutant", squad: 1, adjutant: null });
    expect(client.sendCommand(move)).toBe(true);
    expect(sent.at(-1)).toEqual({ type: "command", command: move, source: "player", requestId: 1 });
    expect(sent.map((r) => r.type)).toEqual([
      "start",
      "set_speed",
      "start",
      "set_squad_adjutant",
      "command",
    ]);
    client.restart();
    checkWaiting(); // acknowledged old View was cleared, not reused
    client.dispose();
  });

  it("ignores stale tick/ended messages queued after restart() or stop() and computes catch-up ticksAdvanced on ended", () => {
    const listeners = new Set<(event: { readonly data: unknown }) => void>();
    const sent: WorkerRequest[] = [];
    const mockPort: ClientMessagePort = {
      postMessage(msg) {
        sent.push(msg);
      },
      addEventListener(_type, listener) {
        listeners.add(listener);
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener);
      },
    };
    const emit = (msg: WorkerResponse): void => {
      for (const listener of listeners) {
        listener({ data: msg });
      }
    };

    const session = new Session({ seed: TEST_SEED });
    const v0 = session.view();
    session.stepOnce();
    const v1 = session.view();
    while (!session.over()) {
      session.stepOnce();
    }
    const vEnd = session.view();
    const resEnd = session.result();
    const replayEnd = session.replay();

    const snapshotTicksAdvanced: number[] = [];
    const client = new RunClient(mockPort, {
      onSnapshot: (_view, _events, ticksAdvanced) => {
        snapshotTicksAdvanced.push(ticksAdvanced);
      },
    });

    // Double start (rapid restart): stale tick/ended and first started must be ignored
    client.start({ seed: TEST_SEED });
    client.restart();
    emit({ type: "tick", ticksAdvanced: 1, tick: 1, remainingTicks: 0, view: v1, events: [] });
    emit({
      type: "ended",
      tick: vEnd.tick,
      view: vEnd,
      events: [],
      result: resEnd,
      replay: replayEnd,
    });
    expect(client.getState().status).toBe("running");
    expect(client.getState().result).toBeNull();
    expect(snapshotTicksAdvanced).toEqual([]);

    // First "started" belongs to the superseded start() -> ignored
    emit({
      type: "started",
      tick: 0,
      setup: session.getSetup(),
      view: v0,
      terrain: session.terrainView(),
      events: [],
      adjutantSquads: [false, false, false, false],
    });
    expect(snapshotTicksAdvanced).toEqual([]);

    // Second "started" belongs to the active restart() -> accepted
    emit({
      type: "started",
      tick: 0,
      setup: session.getSetup(),
      view: v0,
      terrain: session.terrainView(),
      events: [],
      adjutantSquads: [false, false, false, false],
    });
    expect(snapshotTicksAdvanced).toEqual([0]);

    // Multi-tick catch-up ending: ended passes actual tick delta (> 1), not hardcoded 1
    emit({
      type: "ended",
      tick: vEnd.tick,
      view: vEnd,
      events: [],
      result: resEnd,
      replay: replayEnd,
    });
    expect(client.getState().status).toBe("ended");
    expect(snapshotTicksAdvanced).toEqual([0, vEnd.tick]);

    // After stop(), stale messages are ignored
    client.stop();
    emit({ type: "tick", ticksAdvanced: 1, tick: 2, remainingTicks: 0, view: v1, events: [] });
    expect(client.getState().status).toBe("idle");
    expect(sent.map((m) => m.type)).toEqual(["start", "start", "stop"]);
  });

  it("gives the same result when the speed changes during a run with the same orders (#132)", () => {
    const play = (speedAt: (tick: number) => number): SessionReplay => {
      const { clientPort, workerPort } = createStructuredClonePortPair();
      const clock = new FakeWorkerClock();
      const host = new SessionWorkerHost(workerPort, clock);
      const client = new RunClient(clientPort);
      client.start({ seed: TEST_SEED });
      while (client.getState().status === "running") {
        const { tick, view } = client.getState();
        const speed = speedAt(tick);
        if (tick % 100 === 0) {
          client.setSpeed(speed);
        }
        if (tick === 150) {
          client.sendCommand({ type: "move", squad: 1, point: view!.nests[0]!.pos });
        } else if (tick === 450) {
          client.setSquadAdjutant(1, true);
        } else if (tick === 1250) {
          client.setSquadAdjutant(1, false);
          client.sendCommand({ type: "run", squad: 1, point: view!.guild });
        }
        clock.step(100 / speed);
        if (client.getState().status === "running") {
          expect(client.getState().tick).toBe(tick + 1);
        }
      }
      host.dispose();
      return client.getState().replay!;
    };
    const normal = play(() => 1);
    expect(normal.command_sources).toContain("player");
    expect(normal.command_sources).toContain("adjutant");
    expect(play((tick) => SPEEDS[Math.floor(tick / 100) % SPEEDS.length]!)).toEqual(normal);
  });

  it("starts the next run at the speed set last (#132)", () => {
    const { clientPort } = createStructuredClonePortPair();
    const sent: WorkerRequest[] = [];
    const client = new RunClient({ ...clientPort, postMessage: (m) => void sent.push(m) });
    // There is no run to speed up yet.
    client.setSpeed(2);
    client.start({ seed: TEST_SEED });
    client.setSpeed(4);
    client.start({ seed: TEST_SEED });
    expect(sent).toEqual([
      { type: "start", config: { seed: TEST_SEED, speed: 2 } },
      { type: "set_speed", speed: 4 },
      { type: "start", config: { seed: TEST_SEED, speed: 4 } },
    ]);
  });
});

it("forwards only explicit debug goddess decisions through structured clone, and not after stop or restart", () => {
  const { clientPort, workerPort } = createStructuredClonePortPair();
  const clock = new FakeWorkerClock();
  const host = new SessionWorkerHost(workerPort, clock);
  const seen: GoddessTraceEntry[] = [];
  const client = new RunClient(clientPort, {
    onGoddessDecisions: (rows) => seen.push(...rows),
  });
  client.start({ seed: 1, playMode: "debug", traceGoddessDecisions: true });
  expect(client.setSquadAdjutant(1, true)).toBe(true);
  clock.step(100);
  expect(seen.some((d) => d.seat === 1 && d.outcome === "waiting")).toBe(true);
  const count = seen.length;
  client.stop();
  clock.step(60_000);
  expect(seen).toHaveLength(count);
  client.start({ seed: 1, playMode: "debug" });
  expect(client.setSquadAdjutant(1, true)).toBe(true);
  clock.step(60_000);
  expect(seen).toHaveLength(count);
  client.start({ seed: 1, playMode: "debug", traceGoddessDecisions: true });
  expect(client.setSquadAdjutant(1, true)).toBe(true);
  clock.step(100);
  expect(seen.slice(count).every((row) => row.tick === 0)).toBe(true);
  expect(seen.length).toBeGreaterThan(count);
  clock.step(1_000_000);
  expect(client.getState().status).toBe("ended");
  expect(client.getState().replay).not.toHaveProperty("goddessDecisions");
  client.dispose();
  host.dispose();
}, 20_000);

it("keeps the normal assigned IDs across Worker ON/OFF, result and restart without enabling null seats (#319)", () => {
  const { clientPort, workerPort } = createStructuredClonePortPair();
  const clock = new FakeWorkerClock();
  const host = new SessionWorkerHost(workerPort, clock);
  const client = new RunClient(clientPort);
  let p = { ...firstProfile(), stars: 20_000 };
  for (const id of [
    "squads_2",
    "squads_3",
    "squads_4",
    "squad_limit_up_1",
    "squad_limit_up_2",
    "goddess_pyrite",
  ])
    p = openForNextRun(p, id);
  p = withGoddess(
    withAssignedGoddess(
      withAssignedGoddess(withAssignedGoddess(p, 1, "pyrite"), 2, "pyrite"),
      3,
      null,
    ),
    1,
    true,
  );
  const run = runFromProfile(p);
  client.start({
    seed: 1,
    playMode: "normal",
    setup: run.setup,
    normalOrigin: normalOriginFromProfile(p),
    adjutants: run.adjutants,
  });
  expect(client.getState().assignedGoddessIds).toEqual(["pyrite", "pyrite", null, "iolite"]);
  expect(client.getState().adjutantSquads).toEqual([true, false, false, false]);
  expect(client.getState().view?.economy_rules).toBe("none");
  expect(client.getState().setup?.ability_rules).toBe("lineage_passive");
  expect(client.getState().view?.squads.map((s) => s.members)).toEqual([3, 3, 3, 3]);
  expect(client.getState().view?.adventurers.length).toBe(12);
  expect(client.sendCommand({ type: "buy", squad: 3, node: "upgrade" })).toBe(false);
  expect(client.sendCommand({ type: "move", squad: 3, point: client.getState().view!.guild })).toBe(
    true,
  );
  expect(client.setSquadAdjutant(3, true)).toBe(false);
  expect(client.setAllAdjutants(true)).toBe(true);
  expect(client.getState().adjutantSquads).toEqual([true, true, false, true]);
  expect(allAdjutantsOn(client.getState())).toBe(true);
  expect(client.setAllAdjutants(false)).toBe(true);
  expect(allAdjutantsOn(client.getState())).toBe(false);
  expect(client.setSquadAdjutant(2, true)).toBe(true);
  expect(client.getState().adjutantSquads).toEqual([false, true, false, false]);
  clock.step(1_000_000);
  expect(client.getState().status).toBe("ended");
  expect(client.getState().assignedGoddessIds).toEqual(["pyrite", "pyrite", null, "iolite"]);
  expect(client.getState().replay?.normal_goddess_schema_version).toBe(1);
  expect(client.getState().replay?.normal_economy_schema_version).toBe(1);
  expect(client.getState().replay?.commands.some((c) => c.type === "buy")).toBe(false);
  expect(client.getState().replay?.commands.some((c) => c.type === "move" && c.squad === 3)).toBe(
    true,
  );
  expect(
    client
      .getState()
      .replay?.adjutant_log.filter((row) => row.enabled)
      .every((row) => row.goddess_id === (row.squad === 4 ? "iolite" : "pyrite")),
  ).toBe(true);
  client.restart();
  expect(client.getState().adjutantSquads).toEqual([true, false, false, false]);
  const none = withAssignedGoddess(firstProfile(), 1, null);
  client.start({
    seed: 1,
    playMode: "normal",
    setup: runFromProfile(none).setup,
    normalOrigin: normalOriginFromProfile(none),
  });
  expect(client.getState().assignedGoddessIds).toEqual([null]);
  expect(client.setAllAdjutants(true)).toBe(false);
  expect(allAdjutantsOn(client.getState())).toBe(false);
  client.dispose();
  host.dispose();
});
