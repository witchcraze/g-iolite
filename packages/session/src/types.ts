import type { BotKindValue, GoddessPhase, GoddessPurpose } from "@g-iolite/bots";
import type { Formation } from "@g-iolite/core/meta";
import type {
  Command,
  CommandTypeValue,
  EventKindValue,
  RejectReasonValue,
  Replay,
  Result,
  Setup,
  Vec,
  View,
} from "@g-iolite/core";

/**
 * Who issued a recorded command (docs/architecture/0002 §8).
 * Stored in outer replay metadata; @g-iolite/core does not read this field.
 */
export type CommandSource = "player" | "agent" | "adjutant";

/**
 * External command sources that arrive asynchronously between ticks.
 */
export type ExternalCommandSource = "player" | "agent";

/**
 * Session-level rejection reason when a player command targets a squad currently owned by a goddess (#66, #92).
 * Rejected before entering @g-iolite/core so it does not consume the command cap or change simulation state.
 */
export const SESSION_REJECT_ADJUTANT_ACTIVE = "adjutant_active" as const;

/** A goddess cannot deploy a slot other than its assigned squad (#373). */
export const SESSION_REJECT_ADJUTANT_DEPLOY_SCOPE = "adjutant_deploy_scope" as const;

/** A goddess can only cast the ultimate of her assigned squad (#156). */
export const SESSION_REJECT_ADJUTANT_ULTIMATE_SCOPE = "adjutant_ultimate_scope" as const;

/** TP ability purchases must target the assigned squad, just like its techniques. */
export const SESSION_REJECT_ADJUTANT_ABILITY_SCOPE = "adjutant_ability_scope" as const;

export type SessionRejectReason =
  | RejectReasonValue
  | typeof SESSION_REJECT_ADJUTANT_ACTIVE
  | typeof SESSION_REJECT_ADJUTANT_DEPLOY_SCOPE
  | typeof SESSION_REJECT_ADJUTANT_ULTIMATE_SCOPE
  | typeof SESSION_REJECT_ADJUTANT_ABILITY_SCOPE;

/**
 * Command rejection surfaced by a Session step (either from @g-iolite/core or from session ownership rules).
 */
export interface SessionRejection {
  readonly tick: number;
  readonly index?: number;
  readonly type: CommandTypeValue;
  readonly squad?: number;
  readonly node?: string;
  readonly reason: SessionRejectReason;
}

/**
 * Command payload submitted by a player or external agent.
 * The session assigns the simulation tick when the command enters a tick.
 */
export interface CommandInput {
  readonly type: CommandTypeValue;
  readonly squad: number;
  readonly point?: Vec;
  readonly node?: string;
}

/**
 * Result of enqueuing a command for the next simulation tick.
 */
export interface EnqueueReceipt {
  readonly queued: boolean;
  readonly scheduledTick: number;
  readonly rejectedReason?: SessionRejectReason;
}

/**
 * Presentation or simulation event emitted during a tick via core's EventSink.
 */
export interface SessionEvent {
  readonly tick: number;
  readonly kind: EventKindValue;
  readonly v1: number;
  readonly v2: number;
  readonly v3: number;
}

/**
 * Serializable per-squad adjutant (goddess) configuration.
 * bot_seed is the adjutant's own seed; when omitted it is deterministically derived from setup and squad.
 * The run seed is never passed to a bot (rule 02 §1).
 */
export interface AdjutantConfig {
  readonly kind: BotKindValue;
  readonly bot_seed?: number;
  /** Profile identity and registry version: debug trial or exact normal-origin entitlement. */
  readonly goddess_id?: string;
  readonly profile_version?: number;
  /** Roster trial levels in debug; in normal mode derived from acquired MP chart IDs. */
  readonly capacity_level?: number;
  readonly reaction_level?: number;
}

/**
 * Outer replay entry recording when a squad's adjutant was enabled, switched, or disabled (0002 §4.1, #66).
 */
export interface AdjutantToggle {
  readonly tick: number;
  readonly squad: number;
  readonly enabled: boolean;
  readonly kind?: BotKindValue;
  readonly bot_seed?: number;
  readonly goddess_id?: string;
  readonly profile_version?: number;
  /** Roster trial levels in debug; in normal mode derived from acquired MP chart IDs. */
  readonly capacity_level?: number;
  readonly reaction_level?: number;
}

/** Browser launch mode; descriptive outer metadata, never proof of eligibility. */
export type PlayMode = "normal" | "debug";

/** Minimal ordinary launch inputs. The Session derives the Setup itself; no
 * trial tuning, skill flags, wallet balance or account identity comes from here.
 * Local profile-derived metadata, not authenticated proof of purchases. The
 * goddess ON/OFF state stays in the separately recorded adjutant_log. */
export interface NormalRunOrigin {
  /** Omitted only in historic replay metadata before acquisition schema 3. */
  readonly ability_schema_version?: 3;
  /** Absent only in records before ordinary roster assignments. */
  readonly goddess_schema_version?: 1;
  readonly goddess_profile_version?: 1;
  /** Absent only in records from before normal stage-6 MP growth. */
  readonly growth_schema_version?: 1;
  readonly economy_schema_version?: 1;
  readonly legacy_abilities?: readonly string[];
  readonly opened: readonly string[];
  readonly formation: Pick<Formation, "squad_jobs" | "abilities" | "goddess_ids">;
}

/**
 * Session-level replay extending core's Replay with outer metadata fields (0002 §4.1 & §8).
 * Core ignores outer fields, so a SessionReplay can be passed directly to core replay verification.
 */
export interface SessionReplay extends Replay {
  readonly command_sources: CommandSource[];
  readonly adjutant_log: AdjutantToggle[];
  /** Omitted by legacy/headless sessions: unclassified, not implicitly normal. */
  readonly play_mode?: PlayMode;
  /** Schema-3 normal records always carry their origin, including one-slot/basic-only runs. */
  readonly normal_ability_schema_version?: 3;
  readonly normal_goddess_schema_version?: 1;
  /** Current normal growth entitlement schema, including runs at MP level zero. */
  readonly normal_growth_schema_version?: 1;
  readonly normal_economy_schema_version?: 1;
  /** Required in new ordinary replays; older recordings may omit this. */
  readonly normal_origin?: NormalRunOrigin;
}

/** Bounded, debug-only selected decisions and wait-state transitions. */
export interface GoddessTraceEntry {
  readonly tick: number;
  readonly seat: number;
  readonly kind: string;
  readonly phase: GoddessPhase;
  readonly purpose: GoddessPurpose;
  readonly decidedTick?: number;
  readonly target?: { readonly nest: number; readonly enemy: number };
  readonly command?: Command;
  /** Tick-local final core input index, absent for anything never submitted. */
  readonly index?: number;
  readonly outcome:
    | "waiting"
    | "accepted"
    | "rejected"
    | "scope_rejected"
    | "bot_arbitration"
    | "session_arbitration"
    | "unknown";
  readonly rejection?: SessionRejectReason;
}

/**
 * Configuration for starting a real-time or clock-driven run session.
 */
export interface SessionConfig {
  readonly seed: number;
  readonly setup?: Setup;
  /** Optional launch provenance. Not an input to the simulation or its state hash. */
  readonly playMode?: PlayMode;
  /** Only true in explicit debug play enables the optional diagnostics. */
  readonly traceGoddessDecisions?: boolean;
  /** Ordinary launch inputs; when present, Setup must match a fresh validated normal plan. */
  readonly normalOrigin?: NormalRunOrigin;
  /** Real-time speed multiplier (1 = 10 ticks/s). Must be finite and > 0. Defaults to 1. */
  readonly speed?: number;
  /**
   * Maximum ticks executed in a single advance call when catching up after lag or backgrounding.
   * Excess elapsed time is carried over to subsequent advance calls (never dropped).
   * Must be a positive safe integer. Defaults to 600 (1 minute of game time).
   */
  readonly maxCatchUpTicks?: number;
  /** Optional per-squad adjutants enabled from tick 0 (keyed by squad number 1..the setup's squad count). */
  readonly adjutants?: Readonly<Partial<Record<number, AdjutantConfig>>>;
}

/**
 * Snapshot returned after advancing the session.
 * When multiple ticks are executed in a single catch-up step, view holds the latest tick's View
 * while events contains all events emitted across every tick executed in that step.
 */
export interface SessionStepReport {
  readonly ticksAdvanced: number;
  readonly tick: number;
  readonly over: boolean;
  readonly remainingTicks: number;
  readonly view: View;
  readonly events: readonly SessionEvent[];
  /** Command rejections recorded by core or session ownership checks during this step. */
  readonly rejections: readonly SessionRejection[];
  readonly goddessDecisions?: readonly GoddessTraceEntry[];
  readonly result?: Result;
  readonly replay?: SessionReplay;
}
