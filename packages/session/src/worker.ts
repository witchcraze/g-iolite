import { MAX_SQUADS, type Result, type Setup, type TerrainView, type View } from "@g-iolite/core";
import { MS_PER_TICK, Session } from "./session.js";
import type {
  AdjutantConfig,
  CommandInput,
  ExternalCommandSource,
  GoddessTraceEntry,
  SessionConfig,
  SessionEvent,
  SessionRejectReason,
  SessionRejection,
  SessionReplay,
} from "./types.js";

/** Messages sent from the main thread to the session Web Worker. */
export type WorkerRequest =
  | {
      readonly type: "start";
      readonly config: SessionConfig;
      /** Optional initial timestamp; must share the same monotonic timebase as WorkerClock.now(). */
      readonly nowMs?: number;
    }
  | {
      readonly type: "command";
      readonly command: CommandInput;
      readonly source?: ExternalCommandSource;
      readonly requestId?: number;
    }
  | {
      readonly type: "set_squad_adjutant";
      readonly squad: number;
      readonly adjutant: AdjutantConfig | null;
    }
  | {
      readonly type: "set_all_adjutants";
      readonly adjutant: AdjutantConfig | null;
    }
  | {
      readonly type: "set_profiled_adjutants";
      readonly adjutants: Readonly<Record<number, AdjutantConfig>>;
    }
  | {
      readonly type: "set_assigned_goddesses";
      readonly enabled: boolean;
      /** Omit for all assigned seats. */
      readonly squad?: number;
    }
  | { readonly type: "set_speed"; readonly speed: number }
  | { readonly type: "stop" };

/** Inputs that change an active run, ordered by their receipt on the Worker clock. */
type TimedRequest = Exclude<WorkerRequest, { type: "start" } | { type: "stop" }>;
interface PendingRequest {
  readonly request: TimedRequest;
  readonly receivedAt: number;
}

/** Messages posted from the session Web Worker back to the main thread. */
export type WorkerResponse =
  | {
      readonly type: "started";
      readonly tick: number;
      readonly setup: Setup;
      readonly view: View;
      /** The run's terrain (prototype-spec §3.5); it never changes during the run. */
      readonly terrain: TerrainView;
      readonly events: readonly SessionEvent[];
      readonly adjutantSquads: readonly boolean[];
    }
  | {
      readonly type: "tick";
      readonly ticksAdvanced: number;
      readonly tick: number;
      /** Whole accounted ticks left; with a queued input this stops at its receipt boundary. */
      readonly remainingTicks: number;
      readonly view: View;
      readonly events: readonly SessionEvent[];
      readonly rejections?: readonly SessionRejection[];
      readonly goddessDecisions?: readonly GoddessTraceEntry[];
    }
  | {
      readonly type: "command_ack";
      readonly requestId?: number;
      readonly queued: boolean;
      readonly scheduledTick: number;
      readonly rejectedReason?: SessionRejectReason;
    }
  | {
      readonly type: "adjutant_state";
      readonly adjutantSquads: readonly boolean[];
    }
  | {
      readonly type: "ended";
      readonly tick: number;
      readonly view: View;
      readonly events: readonly SessionEvent[];
      readonly rejections?: readonly SessionRejection[];
      readonly goddessDecisions?: readonly GoddessTraceEntry[];
      readonly result: Result;
      readonly replay: SessionReplay;
    }
  | { readonly type: "error"; readonly message: string };

/** Minimal structural message-port contract satisfied by DedicatedWorkerGlobalScope and MessagePort. */
export interface WorkerMessagePort {
  postMessage(message: WorkerResponse): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
}

/** Injectable clock and timer primitives so Worker logic can be tested deterministically. */
export interface WorkerClock {
  now(): number;
  setInterval(cb: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

function defaultWorkerClock(): WorkerClock {
  const g = globalThis as unknown as {
    performance?: { now(): number };
    setInterval(cb: () => void, ms: number): unknown;
    clearInterval(id: unknown): void;
    setTimeout(cb: () => void, ms: number): unknown;
    clearTimeout(id: unknown): void;
  };
  return {
    now: () => (g.performance !== undefined ? g.performance.now() : Date.now()),
    setInterval: (cb, ms) => g.setInterval(cb, ms),
    clearInterval: (id) => g.clearInterval(id),
    setTimeout: (cb, ms) => g.setTimeout(cb, ms),
    clearTimeout: (id) => g.clearTimeout(id),
  };
}

function intervalForSpeed(speed: number): number {
  return Math.max(10, Math.min(MS_PER_TICK, Math.floor(MS_PER_TICK / speed)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isWorkerRequest(data: unknown): data is WorkerRequest {
  if (!isRecord(data)) {
    return false;
  }
  switch (data.type) {
    case "start":
      return isRecord(data.config) && (data.nowMs === undefined || typeof data.nowMs === "number");
    case "command":
      return (
        isRecord(data.command) &&
        (data.source === undefined || data.source === "player" || data.source === "agent") &&
        (data.requestId === undefined || typeof data.requestId === "number")
      );
    case "set_squad_adjutant":
      return (
        typeof data.squad === "number" &&
        Number.isSafeInteger(data.squad) &&
        data.squad >= 1 &&
        data.squad <= MAX_SQUADS &&
        (data.adjutant === null ||
          (isRecord(data.adjutant) && typeof data.adjutant.kind === "string"))
      );
    case "set_all_adjutants":
      return (
        data.adjutant === null ||
        (isRecord(data.adjutant) && typeof data.adjutant.kind === "string")
      );
    case "set_profiled_adjutants":
      return (
        isRecord(data.adjutants) &&
        !Array.isArray(data.adjutants) &&
        Object.values(data.adjutants).every((cfg) => isRecord(cfg) && typeof cfg.kind === "string")
      );
    case "set_assigned_goddesses":
      return (
        typeof data.enabled === "boolean" &&
        (data.squad === undefined ||
          (typeof data.squad === "number" &&
            Number.isSafeInteger(data.squad) &&
            data.squad >= 1 &&
            data.squad <= MAX_SQUADS))
      );
    case "set_speed":
      return typeof data.speed === "number";
    case "stop":
      return true;
    default:
      return false;
  }
}

/**
 * Host controller that binds a Session to a Web Worker message port and wall-clock timers.
 * Contains no Node.js built-ins or DOM globals so it runs directly inside a browser Web Worker.
 */
export class SessionWorkerHost {
  private readonly port: WorkerMessagePort;
  private readonly clock: WorkerClock;
  private session: Session | null = null;
  private intervalId: unknown = null;
  private catchUpTimeoutId: unknown = null;
  private readonly pendingRequests: PendingRequest[] = [];
  private readonly onMessage: (event: { readonly data: unknown }) => void;

  constructor(port: WorkerMessagePort, clock: WorkerClock = defaultWorkerClock()) {
    this.port = port;
    this.clock = clock;
    this.onMessage = (event) => {
      this.handleRawMessage(event.data);
    };
    this.port.addEventListener("message", this.onMessage);
  }

  /** Detaches listeners and clears any active timers and session. */
  dispose(): void {
    this.stopSession();
    this.port.removeEventListener("message", this.onMessage);
  }

  private handleRawMessage(data: unknown): void {
    if (!isWorkerRequest(data)) {
      this.postError("session worker: invalid request message");
      return;
    }
    try {
      this.handleRequest(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.postError(message);
    }
  }

  private handleRequest(req: WorkerRequest): void {
    switch (req.type) {
      case "start": {
        if (req.config.playMode === "normal" && req.config.normalOrigin === undefined) {
          throw new RangeError("session worker: normal play requires a normal origin");
        }
        const session = new Session(req.config);
        session.syncClock(req.nowMs ?? this.clock.now());
        this.stopSession();
        this.session = session;
        this.port.postMessage({
          type: "started",
          tick: session.tick(),
          setup: session.getSetup(),
          view: session.view(),
          terrain: session.terrainView(),
          events: session.drainEvents(),
          adjutantSquads: session.getAdjutantSquads(),
        });
        this.startTimer();
        break;
      }
      case "stop": {
        this.stopSession();
        break;
      }
      default: {
        if (this.session === null) {
          this.postError("session worker: no active session");
          return;
        }
        const receivedAt = this.clock.now();
        if (!Number.isFinite(receivedAt)) {
          throw new RangeError(`session: nowMs must be finite (got ${receivedAt})`);
        }
        this.pendingRequests.push({ request: req, receivedAt });
        this.poll();
        break;
      }
    }
  }

  /** Applied only after the fixed ticks due at this request's receipt time have run. */
  private applyRequest(session: Session, req: TimedRequest): void {
    // Deferred requests can fail while a continuation timer is running, not just
    // in handleRawMessage(). Keep the same error response without losing later requests.
    try {
      switch (req.type) {
        case "command": {
          const receipt = session.enqueue(req.command, req.source ?? "player");
          this.port.postMessage({
            type: "command_ack",
            ...(req.requestId !== undefined ? { requestId: req.requestId } : {}),
            queued: receipt.queued,
            scheduledTick: receipt.scheduledTick,
            ...(receipt.rejectedReason !== undefined
              ? { rejectedReason: receipt.rejectedReason }
              : {}),
          });
          break;
        }
        case "set_squad_adjutant": {
          session.setSquadAdjutant(req.squad, req.adjutant);
          this.port.postMessage({
            type: "adjutant_state",
            adjutantSquads: session.getAdjutantSquads(),
          });
          break;
        }
        case "set_all_adjutants": {
          session.setAllSquadAdjutants(req.adjutant);
          this.port.postMessage({
            type: "adjutant_state",
            adjutantSquads: session.getAdjutantSquads(),
          });
          break;
        }
        case "set_profiled_adjutants": {
          session.setProfiledSquadAdjutants(req.adjutants);
          this.port.postMessage({
            type: "adjutant_state",
            adjutantSquads: session.getAdjutantSquads(),
          });
          break;
        }
        case "set_assigned_goddesses": {
          session.setAssignedGoddesses(req.enabled, req.squad);
          this.port.postMessage({
            type: "adjutant_state",
            adjutantSquads: session.getAdjutantSquads(),
          });
          break;
        }
        case "set_speed": {
          session.setSpeed(req.speed);
          if (!session.over()) {
            this.restartTimer();
          }
          break;
        }
      }
    } catch (err) {
      this.postError(err instanceof Error ? err.message : String(err));
    }
  }

  private startTimer(): void {
    if (this.session === null || this.session.over()) {
      return;
    }
    const ms = intervalForSpeed(this.session.getSpeed());
    this.intervalId = this.clock.setInterval(() => {
      this.poll();
    }, ms);
  }

  private restartTimer(): void {
    if (this.intervalId !== null) {
      this.clock.clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.startTimer();
  }

  private clearTimers(): void {
    if (this.intervalId !== null) {
      this.clock.clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.catchUpTimeoutId !== null) {
      this.clock.clearTimeout(this.catchUpTimeoutId);
      this.catchUpTimeoutId = null;
    }
  }

  private stopSession(): void {
    this.clearTimers();
    this.pendingRequests.length = 0;
    this.session = null;
  }

  private scheduleCatchUp(): void {
    if (this.catchUpTimeoutId !== null || this.session === null) {
      return;
    }
    this.catchUpTimeoutId = this.clock.setTimeout(() => {
      this.catchUpTimeoutId = null;
      this.poll();
    }, 0);
  }

  private poll(): void {
    const session = this.session;
    if (session === null) {
      return;
    }
    const pending = this.pendingRequests[0];
    if (!session.over()) {
      // Do not count any time past the oldest queued input using the old speed,
      // or run a tick past its boundary before applying the input.
      session.accrueTo(pending?.receivedAt ?? this.clock.now());
      if (session.pendingCatchUpTicks() > 0) {
        // At most one chunk per callback. Accruing time separately also leaves
        // buffered rejections/events intact if there is no whole tick to run.
        const report = session.advanceBy(0);
        if (report.over) {
          this.clearTimers();
          this.port.postMessage({
            type: "ended",
            tick: report.tick,
            view: report.view,
            events: report.events,
            ...(report.rejections.length > 0 ? { rejections: report.rejections } : {}),
            ...(report.goddessDecisions?.length
              ? { goddessDecisions: report.goddessDecisions }
              : {}),
            result: report.result!,
            replay: report.replay!,
          });
        } else {
          this.port.postMessage({
            type: "tick",
            ticksAdvanced: report.ticksAdvanced,
            tick: report.tick,
            remainingTicks: report.remainingTicks,
            view: report.view,
            events: report.events,
            ...(report.rejections.length > 0 ? { rejections: report.rejections } : {}),
            ...(report.goddessDecisions?.length
              ? { goddessDecisions: report.goddessDecisions }
              : {}),
          });
          if (report.remainingTicks > 0) {
            this.scheduleCatchUp();
            return;
          }
        }
      }
    }

    if (pending !== undefined) {
      this.pendingRequests.shift();
      this.applyRequest(session, pending.request);
    }

    if (session.over()) {
      // A run may end before the receipt boundary. Resolve the remaining
      // requests against that ended run (without advancing or posting ended again).
      for (const item of this.pendingRequests) {
        this.applyRequest(session, item.request);
      }
      this.pendingRequests.length = 0;
    } else if (this.pendingRequests.length > 0) {
      this.scheduleCatchUp();
    }
  }

  private postError(message: string): void {
    this.port.postMessage({ type: "error", message });
  }
}

/** Attaches a SessionWorkerHost to a Web Worker global scope or MessagePort. */
export function attachSessionWorker(
  port: WorkerMessagePort,
  clock?: WorkerClock,
): SessionWorkerHost {
  return new SessionWorkerHost(port, clock);
}
