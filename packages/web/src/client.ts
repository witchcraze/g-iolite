import type { Result, View } from "@g-iolite/core";
import type {
  SessionConfig,
  SessionEvent,
  SessionReplay,
  WorkerRequest,
  WorkerResponse,
} from "@g-iolite/session";

/** Default run seed used when opening the minimal browser client. */
export const DEFAULT_SEED = 1;

/** Minimal structural port contract satisfied by browser Worker and in-memory test ports. */
export interface ClientMessagePort {
  postMessage(message: WorkerRequest): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  terminate?(): void;
}

export type RunStatus = "idle" | "running" | "ended" | "error";

export interface RunClientState {
  readonly status: RunStatus;
  readonly seed: number;
  readonly tick: number;
  readonly view: View | null;
  readonly result: Result | null;
  readonly replay: SessionReplay | null;
  readonly error: string | null;
}

export interface RunClientCallbacks {
  readonly onSnapshot?: (
    view: View,
    events: readonly SessionEvent[],
    ticksAdvanced: number,
  ) => void;
  readonly onEnded?: (result: Result, replay: SessionReplay, view: View) => void;
  readonly onError?: (message: string) => void;
  readonly onStateChange?: (state: RunClientState) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isWorkerResponse(data: unknown): data is WorkerResponse {
  if (!isRecord(data) || typeof data.type !== "string") {
    return false;
  }
  switch (data.type) {
    case "started":
    case "tick":
    case "command_ack":
    case "ended":
    case "error":
      return true;
    default:
      return false;
  }
}

/**
 * Main-thread bridge that drives a @g-iolite/session Web Worker using structured-clone postMessage.
 * Contains no simulation logic; it only forwards lifecycle commands and exposes View/Result snapshots.
 */
export class RunClient {
  private readonly port: ClientMessagePort;
  private readonly callbacks: RunClientCallbacks;
  private readonly onMessage: (event: { readonly data: unknown }) => void;
  private lastConfig: SessionConfig = { seed: DEFAULT_SEED };
  private state: RunClientState = {
    status: "idle",
    seed: DEFAULT_SEED,
    tick: 0,
    view: null,
    result: null,
    replay: null,
    error: null,
  };
  private disposed = false;

  constructor(port: ClientMessagePort, callbacks: RunClientCallbacks = {}) {
    this.port = port;
    this.callbacks = callbacks;
    this.onMessage = (event) => {
      this.handleMessage(event.data);
    };
    this.port.addEventListener("message", this.onMessage);
  }

  getState(): RunClientState {
    return this.state;
  }

  start(config?: Partial<SessionConfig>): void {
    if (this.disposed) {
      return;
    }
    const resolved: SessionConfig = {
      ...config,
      seed: config?.seed ?? DEFAULT_SEED,
    };
    this.lastConfig = resolved;
    this.setState({
      status: "running",
      seed: resolved.seed,
      tick: 0,
      view: null,
      result: null,
      replay: null,
      error: null,
    });
    this.port.postMessage({ type: "start", config: resolved });
  }

  restart(): void {
    this.start(this.lastConfig);
  }

  stop(): void {
    if (this.disposed) {
      return;
    }
    this.port.postMessage({ type: "stop" });
    this.setState({
      ...this.state,
      status: "idle",
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.port.postMessage({ type: "stop" });
    this.port.removeEventListener("message", this.onMessage);
    this.port.terminate?.();
  }

  private handleMessage(raw: unknown): void {
    if (!isWorkerResponse(raw)) {
      return;
    }
    switch (raw.type) {
      case "started": {
        this.setState({
          status: "running",
          seed: this.lastConfig.seed,
          tick: raw.tick,
          view: raw.view,
          result: null,
          replay: null,
          error: null,
        });
        this.callbacks.onSnapshot?.(raw.view, raw.events, 0);
        break;
      }
      case "tick": {
        this.setState({
          ...this.state,
          status: "running",
          tick: raw.tick,
          view: raw.view,
        });
        this.callbacks.onSnapshot?.(raw.view, raw.events, raw.ticksAdvanced);
        break;
      }
      case "ended": {
        this.setState({
          status: "ended",
          seed: this.lastConfig.seed,
          tick: raw.tick,
          view: raw.view,
          result: raw.result,
          replay: raw.replay,
          error: null,
        });
        this.callbacks.onSnapshot?.(raw.view, raw.events, 1);
        this.callbacks.onEnded?.(raw.result, raw.replay, raw.view);
        break;
      }
      case "error": {
        this.setState({
          ...this.state,
          status: "error",
          error: raw.message,
        });
        this.callbacks.onError?.(raw.message);
        break;
      }
      case "command_ack": {
        break;
      }
    }
  }

  private setState(next: RunClientState): void {
    this.state = next;
    this.callbacks.onStateChange?.(next);
  }
}
