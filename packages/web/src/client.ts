import type { Result, Setup, TerrainView, View } from "@g-iolite/core";
import {
  DEFAULT_ADJUTANT_KIND,
  PROFILED_GODDESS_KIND,
  MAX_SQUADS,
  NORMAL_MAX_SQUADS,
  type AdjutantConfig,
  type CommandInput,
  type ExternalCommandSource,
  type GoddessTraceEntry,
  type GoddessId,
  type SessionConfig,
  type SessionEvent,
  type SessionRejection,
  type SessionReplay,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { generateRunSeed } from "./url.js";

/** Minimal structural port contract satisfied by browser Worker and in-memory test ports. */
export interface ClientMessagePort {
  postMessage(message: WorkerRequest): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  terminate?(): void;
}

export type RunStatus = "idle" | "running" | "ended" | "error";

export type AdjutantSquadFlags = readonly boolean[];

/** The four default UI placeholders, not the technical squad limit. */
export const SQUAD_SLOTS = NORMAL_MAX_SQUADS;

/**
 * squadCountOf is the number of squads in the current run (#121): the View's
 * squads once the run has one, else the setup's, else the legacy placeholder count.
 */
export function squadCountOf(state: RunClientState): number {
  return Math.min(
    MAX_SQUADS,
    state.view?.squads.length ?? state.setup?.squad_jobs.length ?? SQUAD_SLOTS,
  );
}

/** Legacy/debug runs can toggle every seat. In ordinary play null means no
 * assignment, distinct from an assigned goddess that is currently OFF. */
export function hasGoddessAssignment(state: RunClientState, squad: number): boolean {
  return (
    squad >= 1 &&
    squad <= squadCountOf(state) &&
    (state.assignedGoddessIds === undefined || state.assignedGoddessIds[squad - 1] != null)
  );
}

export function hasAnyGoddessAssignment(state: RunClientState): boolean {
  return Array.from({ length: squadCountOf(state) }, (_, i) => i + 1).some((q) =>
    hasGoddessAssignment(state, q),
  );
}

/** Whether every assigned seat is ON (at least one assignment). */
export function allAdjutantsOn(state: RunClientState): boolean {
  let assigned = false;
  for (let q = 1; q <= squadCountOf(state); q++) {
    if (!hasGoddessAssignment(state, q)) continue;
    assigned = true;
    if (!state.adjutantSquads[q - 1]) return false;
  }
  return assigned;
}

function toAdjutantFlags(flags: readonly boolean[], count: number): AdjutantSquadFlags {
  return Array.from(
    { length: Math.min(MAX_SQUADS, Math.max(SQUAD_SLOTS, count)) },
    (_, i) => i < count && Boolean(flags[i]),
  );
}

const EMPTY_ADJUTANT_SQUADS = toAdjutantFlags([], SQUAD_SLOTS);

export interface RunClientState {
  readonly status: RunStatus;
  readonly seed: number;
  readonly setup: Setup | null;
  readonly tick: number;
  readonly view: View | null;
  /** The guild's durability at the start of the run, which it never exceeds. */
  readonly guildMax: number;
  readonly adjutantSquads: AdjutantSquadFlags;
  /** Immutable normal launch seat identity; absent for debug/legacy modes. */
  readonly assignedGoddessIds?: readonly (GoddessId | null)[];
  /** Set only after the normal Worker has accepted the canonical growth origin. */
  readonly normalGrowthEntitled?: true;
  readonly result: Result | null;
  readonly replay: SessionReplay | null;
  readonly error: string | null;
}

/** The current start has supplied its first authoritative View. start() clears
 * that View, and handleMessage discards responses from superseded starts. */
export function isRunCommandReady(
  state: RunClientState,
): state is RunClientState & { readonly view: View } {
  return state.status === "running" && state.view !== null;
}

export interface RunClientCallbacks {
  /** The run's terrain, once per run before its first snapshot; it never changes during the run. */
  readonly onTerrain?: (terrain: TerrainView) => void;
  readonly onSnapshot?: (
    view: View,
    events: readonly SessionEvent[],
    ticksAdvanced: number,
  ) => void;
  readonly onGoddessDecisions?: (decisions: readonly GoddessTraceEntry[]) => void;
  readonly onRejections?: (rejections: readonly SessionRejection[], tick: number) => void;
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
    case "adjutant_state":
    case "ended":
    case "error":
      return true;
    default:
      return false;
  }
}

/**
 * Main-thread bridge that drives a @g-iolite/session Web Worker using structured-clone postMessage.
 * Contains no simulation logic; it only forwards commands and exposes View/Result snapshots.
 */
export class RunClient {
  private readonly port: ClientMessagePort;
  private readonly callbacks: RunClientCallbacks;
  private readonly adjutantKind: AdjutantConfig["kind"];
  private speed = 1;
  private readonly onMessage: (event: { readonly data: unknown }) => void;
  private lastConfig: SessionConfig | null = null;
  private pendingStarts = 0;
  private pendingAdjutantUpdates = 0;
  private nextRequestId = 1;
  private state: RunClientState = {
    status: "idle",
    seed: 0,
    setup: null,
    tick: 0,
    view: null,
    guildMax: 0,
    adjutantSquads: EMPTY_ADJUTANT_SQUADS,
    result: null,
    replay: null,
    error: null,
  };
  private disposed = false;

  /**
   * adjutantKind is the goddess switched on for a squad; the page passes the
   * one its setup preset uses (adjutantKindForPreset, #153).
   */
  constructor(
    port: ClientMessagePort,
    callbacks: RunClientCallbacks = {},
    adjutantKind: AdjutantConfig["kind"] = DEFAULT_ADJUTANT_KIND,
  ) {
    this.port = port;
    this.callbacks = callbacks;
    this.adjutantKind = adjutantKind;
    this.onMessage = (event) => {
      this.handleMessage(event.data);
    };
    this.port.addEventListener("message", this.onMessage);
  }

  getState(): RunClientState {
    return this.state;
  }

  /**
   * Starts a new run. When `config.seed` is omitted, generates a fresh seed on the web side
   * (0002 §3.1: never use a fixed default seed for player runs, and never generate randomness in core).
   * A run goes at the speed set last, unless the config has its own.
   */
  start(config?: Partial<SessionConfig>): void {
    if (this.disposed) {
      return;
    }
    const resolved: SessionConfig = {
      speed: this.speed,
      ...config,
      seed: config?.seed ?? generateRunSeed(),
    };
    this.lastConfig = resolved;
    const assignedGoddessIds =
      resolved.playMode === "normal" ? resolved.normalOrigin?.formation.goddess_ids : undefined;
    this.pendingStarts++;
    this.pendingAdjutantUpdates = 0;
    this.setState({
      status: "running",
      seed: resolved.seed,
      setup: resolved.setup ?? null,
      tick: 0,
      view: null,
      guildMax: 0,
      adjutantSquads: toAdjutantFlags([], resolved.setup?.squad_jobs.length ?? SQUAD_SLOTS),
      ...(assignedGoddessIds !== undefined ? { assignedGoddessIds: [...assignedGoddessIds] } : {}),
      result: null,
      replay: null,
      error: null,
    });
    this.port.postMessage({ type: "start", config: resolved });
  }

  /** Replays the exact previous SessionConfig (including seed, primarily for tests). */
  restart(): void {
    this.start(this.lastConfig ?? undefined);
  }

  /**
   * Sends a player (or agent) command to the active session Worker.
   * Returns false if disposed or the current run has no authoritative View.
   */
  sendCommand(command: CommandInput, source: ExternalCommandSource = "player"): boolean {
    if (this.disposed || !isRunCommandReady(this.state)) {
      return false;
    }
    if (this.state.view.economy_rules === "none" && command.type === "buy") return false;
    const requestId = this.nextRequestId++;
    this.port.postMessage({
      type: "command",
      command,
      source,
      requestId,
    });
    return true;
  }

  /**
   * Toggles a single squad's goddess (adjutant) on or off during a run (#66).
   * Never sends the run seed; Session deterministically derives bot_seed from setup and squad.
   */
  setSquadAdjutant(squad: number, enabled: boolean): boolean {
    if (
      this.disposed ||
      !isRunCommandReady(this.state) ||
      !Number.isSafeInteger(squad) ||
      squad < 1 ||
      squad > squadCountOf(this.state) ||
      !hasGoddessAssignment(this.state, squad)
    ) {
      return false;
    }
    this.pendingAdjutantUpdates++;
    const next = [...this.state.adjutantSquads];
    next[squad - 1] = enabled;
    this.setState({
      ...this.state,
      adjutantSquads: next,
    });
    if (this.lastConfig?.playMode === "normal") {
      this.port.postMessage({ type: "set_assigned_goddesses", squad, enabled });
      return true;
    }
    const trial =
      this.lastConfig?.playMode === "debug" ? this.lastConfig.adjutants?.[squad] : undefined;
    this.port.postMessage({
      type: "set_squad_adjutant",
      squad,
      adjutant: enabled
        ? trial?.kind === PROFILED_GODDESS_KIND
          ? trial
          : { kind: this.adjutantKind }
        : null,
    });
    return true;
  }

  /**
   * Switches all squads' goddesses (adjutants) on or off together (#66).
   */
  setAllAdjutants(enabled: boolean): boolean {
    if (this.disposed || !isRunCommandReady(this.state) || !hasAnyGoddessAssignment(this.state)) {
      return false;
    }
    this.pendingAdjutantUpdates++;
    this.setState({
      ...this.state,
      adjutantSquads: toAdjutantFlags(
        Array.from(
          { length: squadCountOf(this.state) },
          (_, i) => enabled && hasGoddessAssignment(this.state, i + 1),
        ),
        squadCountOf(this.state),
      ),
    });
    if (this.lastConfig?.playMode === "normal") {
      this.port.postMessage({ type: "set_assigned_goddesses", enabled });
      return true;
    }
    const assignments =
      this.lastConfig?.playMode === "debug" ? this.lastConfig.adjutants : undefined;
    if (
      enabled &&
      assignments !== undefined &&
      Object.keys(assignments).length === squadCountOf(this.state) &&
      Object.values(assignments).every((c) => c?.kind === PROFILED_GODDESS_KIND)
    ) {
      this.port.postMessage({
        type: "set_profiled_adjutants",
        adjutants: assignments as Readonly<Record<number, AdjutantConfig>>,
      });
    } else {
      this.port.postMessage({
        type: "set_all_adjutants",
        adjutant: enabled ? { kind: this.adjutantKind } : null,
      });
    }
    return true;
  }

  /** Sets how many times as fast as normal this run and the next ones go; results stay the same. */
  setSpeed(speed: number): void {
    this.speed = speed;
    if (!this.disposed && this.state.status === "running") {
      this.port.postMessage({ type: "set_speed", speed });
    }
  }

  stop(): void {
    if (this.disposed) {
      return;
    }
    this.pendingStarts = 0;
    this.pendingAdjutantUpdates = 0;
    this.port.postMessage({ type: "stop" });
    this.setState({
      ...this.state,
      status: "idle",
      adjutantSquads: EMPTY_ADJUTANT_SQUADS,
    });
  }

  /** Reports a transport-level Worker error (e.g. script load failure or messageerror). */
  reportError(message: string): void {
    if (this.disposed) {
      return;
    }
    this.pendingStarts = 0;
    this.pendingAdjutantUpdates = 0;
    this.setState({
      ...this.state,
      status: "error",
      error: message,
    });
    this.callbacks.onError?.(message);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.pendingStarts = 0;
    this.pendingAdjutantUpdates = 0;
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
        if (this.pendingStarts > 0) {
          this.pendingStarts--;
        }
        if (this.pendingStarts > 0 || this.state.status === "idle") {
          return;
        }
        this.setState({
          status: "running",
          seed: this.lastConfig?.seed ?? this.state.seed,
          setup: raw.setup,
          ...(this.lastConfig?.playMode === "normal" &&
          this.lastConfig.normalOrigin?.growth_schema_version === 1 &&
          raw.setup.ability_tp_trial === true
            ? { normalGrowthEntitled: true as const }
            : {}),
          tick: raw.tick,
          view: raw.view,
          guildMax: raw.view.guild_durability,
          adjutantSquads: toAdjutantFlags(raw.adjutantSquads, raw.view.squads.length),
          ...(this.state.assignedGoddessIds !== undefined
            ? { assignedGoddessIds: this.state.assignedGoddessIds }
            : {}),
          result: null,
          replay: null,
          error: null,
        });
        this.callbacks.onTerrain?.(raw.terrain);
        this.callbacks.onSnapshot?.(raw.view, raw.events, 0);
        break;
      }
      case "adjutant_state": {
        if (this.pendingStarts > 0 || this.state.status === "idle") {
          return;
        }
        if (this.pendingAdjutantUpdates > 0) {
          this.pendingAdjutantUpdates--;
        }
        if (this.pendingAdjutantUpdates > 0) {
          return;
        }
        this.setState({
          ...this.state,
          adjutantSquads: toAdjutantFlags(raw.adjutantSquads, squadCountOf(this.state)),
        });
        break;
      }
      case "tick": {
        if (this.pendingStarts > 0 || this.state.status === "idle") {
          return;
        }
        this.setState({
          ...this.state,
          status: "running",
          tick: raw.tick,
          view: raw.view,
        });
        if (raw.goddessDecisions !== undefined) this.forwardGoddessDecisions(raw.goddessDecisions);
        this.callbacks.onSnapshot?.(raw.view, raw.events, raw.ticksAdvanced);
        if (raw.rejections !== undefined && raw.rejections.length > 0) {
          this.callbacks.onRejections?.(raw.rejections, raw.tick);
        }
        break;
      }
      case "ended": {
        if (this.pendingStarts > 0 || this.state.status === "idle") {
          return;
        }
        const prevView = this.state.view;
        const prevTick = this.state.tick;
        const ticksAdvanced = prevView !== null ? Math.max(0, raw.tick - prevTick) : 0;
        this.setState({
          status: "ended",
          seed: this.lastConfig?.seed ?? this.state.seed,
          setup: this.state.setup,
          ...(this.state.normalGrowthEntitled === true
            ? { normalGrowthEntitled: true as const }
            : {}),
          tick: raw.tick,
          view: raw.view,
          guildMax: this.state.guildMax,
          adjutantSquads: this.state.adjutantSquads,
          ...(this.state.assignedGoddessIds !== undefined
            ? { assignedGoddessIds: this.state.assignedGoddessIds }
            : {}),
          result: raw.result,
          replay: raw.replay,
          error: null,
        });
        if (raw.goddessDecisions !== undefined) this.forwardGoddessDecisions(raw.goddessDecisions);
        this.callbacks.onSnapshot?.(raw.view, raw.events, ticksAdvanced);
        if (raw.rejections !== undefined && raw.rejections.length > 0) {
          this.callbacks.onRejections?.(raw.rejections, raw.tick);
        }
        this.callbacks.onEnded?.(raw.result, raw.replay, raw.view);
        break;
      }
      case "error": {
        this.pendingStarts = 0;
        this.pendingAdjutantUpdates = 0;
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

  private forwardGoddessDecisions(decisions: readonly GoddessTraceEntry[] | undefined): void {
    if (
      this.lastConfig?.playMode === "debug" &&
      this.lastConfig.traceGoddessDecisions === true &&
      decisions?.length
    ) {
      this.callbacks.onGoddessDecisions?.(decisions);
    }
  }

  private setState(next: RunClientState): void {
    this.state = next;
    this.callbacks.onStateChange?.(next);
  }
}
