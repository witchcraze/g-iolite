import { runSim } from "@g-iolite/core";
import {
  Session,
  SessionWorkerHost,
  resolveSetupPreset,
  type WorkerClock,
  type WorkerMessagePort,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import { RunClient, type ClientMessagePort } from "../src/client.js";
import { DEFAULT_CONTROL_BINDINGS, resolveKeyAction } from "../src/controls.js";
import { extractForecasts } from "../src/forecasts.js";
import { formatCentiLoot, formatGameTime, rejectReasonInfo } from "../src/labels.js";
import { NoticeLog } from "../src/log.js";
import { generateRunSeed, parseRunUrl } from "../src/url.js";

function createStructuredClonePortPair(): {
  clientPort: ClientMessagePort;
  workerPort: WorkerMessagePort;
} {
  const clientListeners = new Set<(event: { readonly data: unknown }) => void>();
  const workerListeners = new Set<(event: { readonly data: unknown }) => void>();

  const clientPort: ClientMessagePort = {
    postMessage(message: WorkerRequest) {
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
  };

  const workerPort: WorkerMessagePort = {
    postMessage(message: WorkerResponse) {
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

  return { clientPort, workerPort };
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

describe("URL parsing and run seed generation", () => {
  it("omits explicit seed by default and parses test ?seed= and ?setup= parameters", () => {
    expect(parseRunUrl("")).toEqual({
      explicitSeed: null,
      setupPreset: "default",
      seedWasInvalid: false,
      setupWasInvalid: false,
    });

    expect(parseRunUrl("?seed=42&setup=first_play")).toEqual({
      explicitSeed: 42,
      setupPreset: "first_play",
      seedWasInvalid: false,
      setupWasInvalid: false,
    });

    expect(parseRunUrl("?seed=abc&setup=unknown")).toEqual({
      explicitSeed: null,
      setupPreset: "default",
      seedWasInvalid: true,
      setupWasInvalid: true,
    });

    const generated = generateRunSeed();
    expect(Number.isSafeInteger(generated)).toBe(true);
    expect(generated).toBeGreaterThan(0);
  });
});

describe("configurable keyboard controls and leveled notice log", () => {
  it("resolves default and customized key bindings", () => {
    expect(resolveKeyAction("1")).toEqual({ kind: "select_squad", squad: 1 });
    expect(resolveKeyAction("4")).toEqual({ kind: "select_squad", squad: 4 });
    expect(resolveKeyAction("M")).toEqual({ kind: "set_order_mode", mode: "move" });
    expect(resolveKeyAction("r")).toEqual({ kind: "set_order_mode", mode: "run" });
    expect(resolveKeyAction("u")).toEqual({ kind: "toggle_upgrade" });
    expect(resolveKeyAction("g")).toEqual({ kind: "gather_guild" });
    expect(resolveKeyAction("z")).toBeNull();

    const custom = { ...DEFAULT_CONTROL_BINDINGS, runModeKey: "x" };
    expect(resolveKeyAction("x", custom)).toEqual({ kind: "set_order_mode", mode: "run" });
  });

  it("filters entries by log level and preserves newest-first order", () => {
    const log = new NoticeLog(10);
    log.push("info", 10, "移動指示");
    log.push("warn", 20, "ともしびが足りません");
    log.push("error", 30, "手数の上限に達しました");

    expect(log.visibleEntries().map((e) => e.level)).toEqual(["error", "warn", "info"]);

    log.setLevelVisible("info", false);
    expect(log.visibleEntries().map((e) => e.level)).toEqual(["error", "warn"]);

    log.toggleLevel("warn");
    expect(log.visibleEntries().map((e) => e.level)).toEqual(["error"]);
    expect(log.allEntries()).toHaveLength(3);
  });
});

describe("RunClient playable commands, rejections, forecasts, and replay determinism", () => {
  it("records move, run, and buy commands from the same ?seed= URL and reproduces identical hashes on replay", () => {
    const parsed = parseRunUrl("?seed=42&setup=default");
    expect(parsed.explicitSeed).toBe(42);
    const setup = resolveSetupPreset(parsed.setupPreset);

    const runWithScript = () => {
      const { clientPort, workerPort } = createStructuredClonePortPair();
      const clock = new FakeWorkerClock();
      const host = new SessionWorkerHost(workerPort, clock);
      const client = new RunClient(clientPort);

      client.start({ seed: parsed.explicitSeed!, setup });
      expect(client.getState().setup).not.toBeNull();

      // Tick 0: combat move (戦闘あり移動) toward small nest
      const v0 = client.getState().view!;
      const smallNest = v0.nests.find((n) => n.small) ?? v0.nests[0]!;
      expect(client.sendCommand({ type: "move", squad: 1, point: smallNest.pos })).toBe(true);
      clock.step(100);

      // Tick 1: non-combat move (戦闘なし移動) back toward guild
      expect(client.sendCommand({ type: "run", squad: 1, point: v0.guild })).toBe(true);
      clock.step(100);

      // Wait until enough loot accumulates for recruit + upgrade, then buy from upgrade tree
      for (let i = 0; i < 400 && client.getState().status === "running"; i++) {
        clock.step(100);
      }
      expect(client.sendCommand({ type: "buy", squad: 1, node: "recruit" })).toBe(true);
      clock.step(100);
      expect(client.sendCommand({ type: "buy", squad: 1, node: "upgrade" })).toBe(true);
      clock.step(100);

      // Advance to run end
      for (let i = 0; i < 9100 && client.getState().status === "running"; i++) {
        clock.step(100);
      }

      const finalState = client.getState();
      client.dispose();
      host.dispose();
      return finalState;
    };

    const run1 = runWithScript();
    const run2 = runWithScript();

    expect(run1.status).toBe("ended");
    expect(run1.result).not.toBeNull();
    expect(run1.replay).not.toBeNull();
    expect(run1.replay!.commands.map((c) => c.type)).toEqual(["move", "run", "buy", "buy"]);
    expect(run1.replay!.command_sources).toEqual(["player", "player", "player", "player"]);

    // Identical URL + identical commands => identical result hash
    expect(run2.result!.hash).toBe(run1.result!.hash);
    expect(run2.result!.score).toBe(run1.result!.score);
    expect(run2.replay!.commands).toEqual(run1.replay!.commands);

    // Direct @g-iolite/core replay verification matches bit-for-bit
    const replayed = runSim(
      { seed: run1.replay!.seed, setup: run1.replay!.setup },
      run1.replay!.commands,
    );
    expect(replayed.hash).toBe(run1.result!.hash);
    expect(replayed.score).toBe(run1.result!.score);
  });

  it("surfaces core command_cap rejection reason via onRejections without client-side rule math", () => {
    const { clientPort, workerPort } = createStructuredClonePortPair();
    const clock = new FakeWorkerClock();
    const host = new SessionWorkerHost(workerPort, clock);
    const seenReasons: string[] = [];

    const client = new RunClient(clientPort, {
      onRejections: (rejections) => {
        for (const r of rejections) {
          seenReasons.push(r.reason);
        }
      },
    });

    client.start({ seed: 7 });
    const guild = client.getState().view!.guild;

    // Issue 32 valid move commands in the same minute (cap is 30/min)
    for (let i = 0; i < 32; i++) {
      client.sendCommand({ type: "move", squad: 1, point: { x: guild.x + i, y: guild.y } });
    }
    clock.step(100);

    expect(seenReasons).toEqual(["command_cap", "command_cap"]);
    expect(rejectReasonInfo("command_cap").level).toBe("error");
    expect(client.getState().view!.commands_used).toBe(client.getState().view!.command_cap);

    client.dispose();
    host.dispose();
  });

  it("extracts enemy spawn, nest, and Hikui forecasts strictly before they appear", () => {
    const session = new Session({ seed: 1 });
    let sawSpawnForecast = false;
    let sawNestForecast = false;
    let sawApexForecast = false;

    for (let t = 0; t < 4000 && !session.over(); t++) {
      const report = session.stepOnce();
      const forecasts = extractForecasts(report.view);
      for (const f of forecasts) {
        if (f.kind === "spawn" && f.remainingTicks > 0) {
          sawSpawnForecast = true;
        }
        if (f.kind === "nest" && f.remainingTicks > 0) {
          sawNestForecast = true;
        }
        if (f.kind === "apex" && f.remainingTicks > 0) {
          sawApexForecast = true;
        }
      }
      if (sawSpawnForecast && sawNestForecast && sawApexForecast) {
        break;
      }
    }

    expect(sawSpawnForecast).toBe(true);
    expect(sawNestForecast).toBe(true);
    expect(sawApexForecast).toBe(true);
    expect(formatGameTime(9000)).toBe("15:00.0");
    expect(formatCentiLoot(12345)).toBe("123");
  });
});
