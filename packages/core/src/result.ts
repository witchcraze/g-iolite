import type { CommandTypeValue, RejectReasonValue } from "./command.js";
import type { EscalationName } from "./params.js";
import type { Command } from "./command.js";
import type { Setup } from "./setup.js";

export const FORMAT_VERSION = 5;

/**
 * Integer version of the simulation rules and default content.
 * Bump whenever the same inputs produce a different result (docs/architecture/0002 §3.5).
 */
export const RULES_VERSION = 44;

export interface Rejection {
  readonly tick: number;
  readonly index: number;
  readonly type: CommandTypeValue;
  readonly node?: string;
  readonly reason: RejectReasonValue;
}

/** Explicit #500 trial: a notice stays pending until retirement or active destruction. */
export interface NestRenewalRecord {
  readonly nest: number;
  readonly notice_tick: number;
  readonly stop_reservations_at: number;
  end_tick?: number;
  end_kind?: "natural" | "destroyed";
}

export interface NestRecord {
  readonly nest: number;
  readonly tick: number;
  readonly escalation: EscalationName;
}

/** One Hikui (灯喰い, #99) from its announcement on. Ticks are -1 until they happen. */
export interface ApexRecord {
  readonly tier: number;
  readonly kind: string;
  readonly forecast_tick: number;
  appear_tick: number;
  kill_tick: number;
}

export interface NodeSpend {
  readonly node: string;
  count: number;
  loot_centi: number;
}

export interface UltimateRecord {
  readonly tick: number;
  readonly squad: number;
  readonly job: string;
  readonly target_count: number;
  readonly effective_total: number;
}

export interface RunRecord {
  /** Actual successful technique casts; absent from older/no-cast runs. */
  ultimates?: UltimateRecord[];
  /** ともしび the run started with (Tuning.start_loot, #98). */
  loot_start_centi: number;
  loot_time_centi: number;
  loot_kills_centi: number;
  /** Direct active nest destruction TP; present only in the explicit #495 trial. */
  loot_nests_centi?: number;
  loot_spent: NodeSpend[];
  nests_destroyed: NestRecord[];
  /** Notices, including those still outstanding when the run ends (#500 trial only). */
  nest_renewals?: NestRenewalRecord[];
  /** Heads discarded when the stopped nest is the only eligible origin (#500 trial only). */
  spawn_renewal_dropped?: number;
  guild_fell_tick: number;
  end_tick: number;
  /** Tick at which depth i + 2 was reached (depth 1 is the start). */
  depth_ticks: number[];
  apexes: ApexRecord[];
  commands_accepted: number;
  rejected: Rejection[];
  spawned: number;
  spawn_decided: number;
  spawn_windows_without_nest: number;
  /** Enemies that max_enemies kept from spawning as their own, each counted once (#116); absent when the cap never applied. Some of them add to the weight of those that spawned; the rest never spawn. */
  spawn_capped?: number;
  /** Ordinary enemies reaching the guild (first contact only in #463 trial). */
  arrivals: number;
  downs: number;
}

export interface Result {
  readonly format_version: number;
  readonly seed: number;
  /** The guild stood until the end of the run (15:00). */
  readonly won: boolean;
  /** Tick at which the guild fell, or -1 when it stood to the end. */
  readonly fell_tick: number;
  readonly end_tick: number;
  /** Depth (夜の深さ) reached, from 1. */
  readonly depth: number;
  readonly apex_kills: number;
  readonly score: number;
  readonly score_kills: number;
  readonly score_nests: number;
  readonly score_apex: number;
  readonly kills: number;
  readonly nests_destroyed: number;
  readonly adventurers: number;
  readonly loot: number;
  /** Absent in historical purchasing runs. */
  readonly economy_rules?: "none";
  readonly guild_attack_rules?: "persistent";
  readonly ability_rules?: "lineage_passive";
  readonly hash: string;
  readonly content_hash?: string;
  readonly record: RunRecord;
}

// Event kinds folded into the event hash. Never renumber them.
export const EV_START = 1;
export const EV_NEST_FORECAST = 2;
export const EV_NEST_OPEN = 3;
export const EV_WINDOW = 4;
export const EV_SPAWN = 5; // (tick, kind, enemyId, enemyKind << 8 | stage), once per enemy in the sink (#204)
export const EV_RECRUIT = 6;
export const EV_COMMAND = 7;
export const EV_REJECT = 8;
export const EV_DOWN = 9;
export const EV_REVIVE = 10;
export const EV_KILL = 11;
export const EV_NEST_DESTROY = 12; // (tick, kind, nestId, escalation, direct TP centi-units; 0 outside #495/#561 trials)
// Legacy: one-hit arrival, enemy removed, v2 is post-damage guild HP.
// Guild-attack trial: first surviving contact, v2 is current HP before this
// enemy's strike (if any). Use EV_GUILD_HIT for the actual strike.
export const EV_ARRIVE = 13; // (tick, kind, enemyId, guildHP)
export const EV_FALL = 14;
// 15 was the in-run job change, removed in #267. Do not reuse it.
export const EV_APEX_FORECAST = 16; // (tick, kind, x, y, tier)
export const EV_WIN = 17; // the guild stood until the end of the run

// Presentation-only events emitted to an optional EventSink.
// They are NOT folded into the state hash, so RULES_VERSION and conformance hashes stay unchanged.
// Never renumber them.
export const EV_ADV_HIT = 18; // (tick, kind, advId, enemyId, dmg)
export const EV_ADV_HIT_NEST = 19; // (tick, kind, advId, nestId, dmg)
export const EV_ENEMY_HIT = 20; // (tick, kind, enemyId, advId, dmg)

// Folded into the state hash like 1–17.
export const EV_DEPTH = 21; // (tick, kind, newDepth)

// Technique presentation notifications; the simulation folds the actual committed
// effects into its hash independently of whether a sink is installed.
export const EV_ULTIMATE = 22; // (tick, kind, squad, jobIndex, targetCount)
export const EV_ULTIMATE_HIT = 23; // (tick, kind, squad, enemyId, effectiveDamage)
export const EV_ULTIMATE_HIT_NEST = 24; // (tick, kind, squad, nestId, effectiveDamage)
export const EV_ULTIMATE_HEAL = 25; // (tick, kind, squad, adventurerId, effectiveHeal)

// Trial-only actual guild strike; unlike EV_ARRIVE, can repeat for a surviving enemy.
export const EV_GUILD_HIT = 26; // (tick, kind, enemyId, rawDamage, effectiveDamage)

// Trial-only, folded state changes, not active destruction.
export const EV_NEST_RENEWAL_NOTICE = 27; // (tick, kind, nestId, stopReservationsAt)
export const EV_NEST_RETIRE = 28; // (tick, kind, nestId)

// #583: actual effective harm at one site; target 0 is the guild, otherwise lamp id.
export const EV_SITE_STRIKE = 29; // (tick, kind, enemyId, siteId, effectiveDamage)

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
  | typeof EV_APEX_FORECAST
  | typeof EV_WIN
  | typeof EV_DEPTH
  | typeof EV_ADV_HIT
  | typeof EV_ADV_HIT_NEST
  | typeof EV_ENEMY_HIT
  | typeof EV_ULTIMATE
  | typeof EV_ULTIMATE_HIT
  | typeof EV_ULTIMATE_HIT_NEST
  | typeof EV_ULTIMATE_HEAL
  | typeof EV_GUILD_HIT
  | typeof EV_NEST_RENEWAL_NOTICE
  | typeof EV_NEST_RETIRE
  | typeof EV_SITE_STRIKE;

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
