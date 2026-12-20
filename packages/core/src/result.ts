import type { CommandTypeValue, RejectReasonValue } from "./command.js";
import type { EscalationName } from "./params.js";
import type { Command } from "./command.js";
import type { Setup } from "./setup.js";

export const FORMAT_VERSION = 2;

/**
 * Integer version of the simulation rules and default content.
 * Bump whenever the same inputs produce a different result (docs/architecture/0002 §3.5).
 */
export const RULES_VERSION = 1;

export interface Rejection {
  readonly tick: number;
  readonly index: number;
  readonly type: CommandTypeValue;
  readonly node?: string;
  readonly reason: RejectReasonValue;
}

export interface NestRecord {
  readonly nest?: number;
  readonly mid_boss?: number;
  readonly tick: number;
  readonly escalation: EscalationName;
}

export interface NodeSpend {
  readonly node: string;
  count: number;
  loot_centi: number;
}

export interface RunRecord {
  loot_time_centi: number;
  loot_kills_centi: number;
  loot_spent: NodeSpend[];
  nests_destroyed: NestRecord[];
  guild_fell_tick: number;
  destroyed_by_time: boolean;
  end_tick: number;
  boss_forecast_tick: number;
  boss_appear_tick: number;
  boss_kill_tick: number;
  commands_accepted: number;
  rejected: Rejection[];
  spawned: number;
  spawn_decided: number;
  spawn_windows_without_nest: number;
  arrivals: number;
  downs: number;
}

export interface Result {
  readonly format_version: number;
  readonly seed: number;
  readonly won: boolean;
  readonly fell_tick: number;
  readonly end_tick: number;
  readonly boss_kill_tick: number;
  readonly score: number;
  readonly score_kills: number;
  readonly score_nests: number;
  readonly score_boss: number;
  readonly kills: number;
  readonly nests_destroyed: number;
  readonly adventurers: number;
  readonly loot: number;
  readonly hash: string;
  readonly content_hash?: string;
  readonly record: RunRecord;
}

// Event kinds folded into the event hash. Never renumber them.
export const EV_START = 1;
export const EV_NEST_FORECAST = 2;
export const EV_NEST_OPEN = 3;
export const EV_WINDOW = 4;
export const EV_SPAWN = 5;
export const EV_RECRUIT = 6;
export const EV_COMMAND = 7;
export const EV_REJECT = 8;
export const EV_DOWN = 9;
export const EV_REVIVE = 10;
export const EV_KILL = 11;
export const EV_NEST_DESTROY = 12;
export const EV_ARRIVE = 13;
export const EV_FALL = 14;
export const EV_JOB_CHANGE = 15;
export const EV_BOSS_FORECAST = 16;
export const EV_WIN = 17;

// Presentation-only events emitted to an optional EventSink.
// They are NOT folded into the state hash, so RULES_VERSION and conformance hashes stay unchanged.
// Never renumber them.
export const EV_ADV_HIT = 18; // (tick, kind, advId, enemyId, dmg)
export const EV_ADV_HIT_NEST = 19; // (tick, kind, advId, nestId, dmg)
export const EV_ENEMY_HIT = 20; // (tick, kind, enemyId, advId, dmg)

export type EventKindValue =
  | typeof EV_START
  | typeof EV_NEST_FORECAST
  | typeof EV_NEST_OPEN
  | typeof EV_WINDOW
  | typeof EV_SPAWN
  | typeof EV_RECRUIT
  | typeof EV_COMMAND
  | typeof EV_REJECT
  | typeof EV_DOWN
  | typeof EV_REVIVE
  | typeof EV_KILL
  | typeof EV_NEST_DESTROY
  | typeof EV_ARRIVE
  | typeof EV_FALL
  | typeof EV_JOB_CHANGE
  | typeof EV_BOSS_FORECAST
  | typeof EV_WIN
  | typeof EV_ADV_HIT
  | typeof EV_ADV_HIT_NEST
  | typeof EV_ENEMY_HIT;

/**
 * Primitive-argument callback for presentation events.
 * Avoiding per-event objects keeps simulation overhead near zero when consumed.
 */
export type EventSink = (
  tick: number,
  kind: EventKindValue,
  v1: number,
  v2: number,
  v3: number,
) => void;

export interface TickCheckpoint {
  readonly tick: number;
  readonly hash: string;
}

export interface Replay {
  readonly format_version: number;
  readonly rules_version: number;
  readonly seed: number;
  readonly setup: Setup;
  readonly commands: Command[];
  readonly hash: string;
  readonly content_hash?: string;
  readonly checkpoints: TickCheckpoint[];
}
