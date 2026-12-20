import type { CommandTypeValue, RejectReasonValue } from "./command.js";
import type { EscalationName } from "./params.js";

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
