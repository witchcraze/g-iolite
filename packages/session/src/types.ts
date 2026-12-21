import type { BotKindValue } from "@g-iolite/bots";
import type {
  CommandTypeValue,
  EventKindValue,
  Rejection,
  Replay,
  Result,
  Setup,
  Vec,
  View,
} from "@g-iolite/core";

/**
 * Named built-in setup presets that clients can select by name without importing core runtime code.
 */
export type SetupPresetName = "default" | "first_play";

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
 * Command payload submitted by a player or external agent.
 * The session assigns the simulation tick when the command enters a tick.
 */
export interface CommandInput {
  readonly type: CommandTypeValue;
  readonly squad: number;
  readonly point?: Vec;
  readonly node?: string;
  readonly job?: string;
}

/**
 * Result of enqueuing a command for the next simulation tick.
 */
export interface EnqueueReceipt {
  readonly queued: boolean;
  readonly scheduledTick: number;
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
 * Serializable adjutant configuration.
 * bot_seed is the adjutant's own seed; the run seed is never passed to a bot (rule 02 §1).
 */
export interface AdjutantConfig {
  readonly kind: BotKindValue;
  readonly bot_seed: number;
}

/**
 * Outer replay entry recording when the adjutant was enabled, switched, or disabled (0002 §4.1).
 */
export interface AdjutantToggle {
  readonly tick: number;
  readonly enabled: boolean;
  readonly kind?: BotKindValue;
  readonly bot_seed?: number;
}

/**
 * Session-level replay extending core's Replay with outer metadata fields (0002 §4.1 & §8).
 * Core ignores outer fields, so a SessionReplay can be passed directly to core replay verification.
 */
export interface SessionReplay extends Replay {
  readonly command_sources: CommandSource[];
  readonly adjutant_log: AdjutantToggle[];
}

/**
 * Configuration for starting a real-time or clock-driven run session.
 */
export interface SessionConfig {
  readonly seed: number;
  readonly setup?: Setup;
  /** Real-time speed multiplier (1 = 10 ticks/s). Must be finite and > 0. Defaults to 1. */
  readonly speed?: number;
  /**
   * Maximum ticks executed in a single advance call when catching up after lag or backgrounding.
   * Excess elapsed time is carried over to subsequent advance calls (never dropped).
   * Must be a positive safe integer. Defaults to 600 (1 minute of game time).
   */
  readonly maxCatchUpTicks?: number;
  /** Optional adjutant enabled from tick 0. */
  readonly adjutant?: AdjutantConfig;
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
  /** Command rejections recorded by core during this step (empty when none occurred). */
  readonly rejections: readonly Rejection[];
  readonly result?: Result;
  readonly replay?: SessionReplay;
}
