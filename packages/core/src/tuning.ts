import {
  FNV_OFFSET_HI,
  FNV_OFFSET_LO,
  fnvByte,
  fnvInt,
  fnvString,
  hex64,
  type U64,
} from "./u64.js";

// Structural constants (not overridable via Tuning).
export const TICKS_PER_SECOND = 10;
export const TICKS_PER_MINUTE = 60 * TICKS_PER_SECOND;
export const RUN_TICKS = 15 * TICKS_PER_MINUTE;
export const MAX_STAGE = 14;
/** Highest depth (夜の深さ) with its own multiplier; deeper tiers reuse this one (#99). */
export const MAX_DEPTH = 200;
export const MAP_HALF_SIZE = 12000;
/** The most squads a setup may have (prototype-spec §4.3). A setup has 1 to MAX_SQUADS (#121). */
export const MAX_SQUADS = 4;
export const MAX_REVIVE_PRICES = 60;

/**
 * Tuning values from docs/design/prototype-spec.md §5.1 (all 【仮】).
 * Structural constants (TICKS_PER_SECOND, TICKS_PER_MINUTE, RUN_TICKS,
 * MAX_STAGE, MAX_DEPTH, MAP_HALF_SIZE, MAX_SQUADS, MAX_REVIVE_PRICES) remain fixed outside Tuning.
 */
export interface Tuning {
  readonly guild_max_radius: number;
  readonly nest_ring_radius: number;
  readonly small_nest_radius: number;
  readonly nest_min_angle_gap: number;
  readonly nest_forecast_ticks: number;
  readonly start_open_nests: number;
  readonly nest_base_hp: number;
  readonly small_nest_hp: number;

  readonly adventurer_speed_percent: number;
  readonly adventurer_hp_percent: number;
  readonly carry_max_targets: number;
  readonly range_percent: number;
  readonly nest_attack_range: number;
  readonly aggro_range: number;
  readonly guild_reach_range: number;
  readonly revive_ticks: number;
  readonly guild_durability: number;
  readonly guild_damage_ratio: number;

  readonly first_window_start: number;
  readonly window_decide_ahead: number;
  readonly start_window_ticks: number;
  readonly min_window_ticks: number;
  readonly window_step_ticks: number;
  readonly spawn_per_window: number;
  readonly spawn_growth_percent: number;
  readonly count_esc_percent: number;
  readonly strong_esc_points: number;
  readonly strong_max_percent: number;
  readonly swarm_min: number;
  readonly swarm_max: number;
  readonly detour_radius: number;
  readonly detour_angle: number;

  readonly start_loot: number;
  readonly loot_per_tick: number;
  readonly nest_loot_bonus: number;
  /** Percent of an ordinary enemy's ともしび (prototype-spec §5.1.9, #133). 100 keeps the table. */
  readonly kill_loot_percent: number;
  /** Score for each nest destroyed (#133). */
  readonly nest_score: number;
  readonly recruit_base_count: number;
  readonly upgrade_step_percent: number;
  readonly upgrade_growth_percent: number;
  readonly upgrade_cost_growth_percent: number;
  readonly upgrade_member_cost_percent: number;
  readonly recruit_stage_percent: number;
  readonly stat_step_percent: number;

  readonly depth_need: number;
  readonly depth_need_step_percent: number;
  readonly depth_per_second: number;
  readonly depth_per_kill: number;
  readonly depth_nest_permille: number;
  readonly depth_apex_permille: number;

  readonly apex_radius: number;
  readonly apex_min_angle_gap: number;
  readonly apex_forecast_ticks: number;
  readonly apex_start_count: number;
  readonly apex_depth_interval: number;
  readonly apex_overflow: number;
  readonly apex_hp_step_percent: number;
  readonly apex_hp_soft_tier: number;
  readonly apex_hp_late_step_percent: number;
  readonly apex_loot: number;
  readonly apex_score: number;
  /** Each kill's score grows by this percent per depth above 1 (#99). 0 keeps one point a kill. */
  readonly kill_score_depth_step_percent: number;
  /** Enemies spawned per window grow by this percent per depth above 1 (#111). 0 keeps time-only growth. */
  readonly spawn_depth_step_percent: number;
  /** Most ordinary enemies standing (and due) at once (#116); beyond it, fewer but stronger spawn. */
  readonly max_enemies: number;
  /** At max_enemies, one enemy stands for at most this percent of one enemy (#116). */
  readonly max_enemy_weight_percent: number;
  readonly apex_drain_per_second: number;
  readonly apex_overflow_drain_mult: number;

  readonly at_guild_radius: number;
  readonly order_start_ticks: number;
  readonly heal_interval: number;
  readonly quick_cast_cap: number;
  readonly splash_max_targets: number;
  readonly burst_max_targets: number;
  readonly commands_per_min: number;

  /** Blobs of blocked ground around the guild (prototype-spec §3.5, #124). 0 with no slow blobs: no terrain. */
  readonly terrain_blocked_count: number;
  /** Blobs of slow ground around the guild (§3.5). */
  readonly terrain_slow_count: number;
  readonly terrain_min_radius: number;
  readonly terrain_max_radius: number;
  /** No terrain within this distance of the guild. */
  readonly terrain_clear_radius: number;
  /** Blob centers lie within this distance of the guild. */
  readonly terrain_outer_radius: number;
  /** Walkers in slow ground move at this percent of their speed. */
  readonly terrain_slow_percent: number;
}

export type TuningKey = keyof Tuning;
export type TuningOverrides = Partial<Tuning>;

interface TuningFieldSpec {
  readonly key: TuningKey;
  readonly defaultValue: number;
  readonly min: number;
  readonly max: number;
}

// Canonical field order for validation and content hashing.
const TUNING_SPECS: readonly TuningFieldSpec[] = [
  { key: "guild_max_radius", defaultValue: 2000, min: 1, max: 8000 },
  { key: "nest_ring_radius", defaultValue: 4000, min: 1, max: 10000 },
  { key: "small_nest_radius", defaultValue: 1200, min: 1, max: 10000 },
  { key: "nest_min_angle_gap", defaultValue: 30, min: 1, max: 90 },
  { key: "nest_forecast_ticks", defaultValue: 15 * TICKS_PER_SECOND, min: 0, max: RUN_TICKS },
  { key: "start_open_nests", defaultValue: 4, min: 1, max: 12 },
  { key: "nest_base_hp", defaultValue: 12000, min: 1, max: 100_000_000 },
  { key: "small_nest_hp", defaultValue: 5400, min: 1, max: 100_000_000 },

  // Scales every job's speed (content table, prototype-spec §5.2.1); 100 keeps the table (#125).
  { key: "adventurer_speed_percent", defaultValue: 100, min: 1, max: 1000 },
  // Scales every job's hp and not its attack; 100 keeps the table.
  { key: "adventurer_hp_percent", defaultValue: 100, min: 1, max: 1000 },
  // What an attack has left after its target falls goes on to the next nearest enemies in
  // range, up to this many of them; 0 wastes it (prototype-spec §5.1.2).
  { key: "carry_max_targets", defaultValue: 0, min: 0, max: 64 },
  // Scales the combat distances of the content tables: attack ranges of both sides and the
  // radii of splash, burst, taunt, heal, and aura. 100 keeps the tables.
  { key: "range_percent", defaultValue: 100, min: 10, max: 2000 },
  { key: "nest_attack_range", defaultValue: 100, min: 1, max: 5000 },
  { key: "aggro_range", defaultValue: 200, min: 0, max: 5000 },
  { key: "guild_reach_range", defaultValue: 30, min: 1, max: 5000 },
  { key: "revive_ticks", defaultValue: 20 * TICKS_PER_SECOND, min: 1, max: RUN_TICKS },
  { key: "guild_durability", defaultValue: 10000, min: 1, max: 100_000_000 },
  { key: "guild_damage_ratio", defaultValue: 3, min: 0, max: 1000 },

  { key: "first_window_start", defaultValue: 5 * TICKS_PER_SECOND, min: 0, max: RUN_TICKS },
  { key: "window_decide_ahead", defaultValue: 5 * TICKS_PER_SECOND, min: 0, max: RUN_TICKS },
  { key: "start_window_ticks", defaultValue: 10 * TICKS_PER_SECOND, min: 1, max: RUN_TICKS },
  { key: "min_window_ticks", defaultValue: 6 * TICKS_PER_SECOND, min: 1, max: RUN_TICKS },
  { key: "window_step_ticks", defaultValue: 1 * TICKS_PER_SECOND, min: 1, max: RUN_TICKS },
  { key: "spawn_per_window", defaultValue: 3000, min: 0, max: 1_000_000 },
  { key: "spawn_growth_percent", defaultValue: 27, min: 0, max: 100 },
  { key: "count_esc_percent", defaultValue: 15, min: 0, max: 500 },
  { key: "strong_esc_points", defaultValue: 10, min: 0, max: 100 },
  { key: "strong_max_percent", defaultValue: 50, min: 0, max: 100 },
  { key: "swarm_min", defaultValue: 5, min: 1, max: 100 },
  { key: "swarm_max", defaultValue: 12, min: 1, max: 100 },
  { key: "detour_radius", defaultValue: 3000, min: 0, max: 10000 },
  { key: "detour_angle", defaultValue: 60, min: 0, max: 180 },

  // ともしび a run starts with, in whole units (#98). Unlocks in the formation
  // screen raise it later (M3); the default is the minimum for a first run.
  { key: "start_loot", defaultValue: 150, min: 0, max: 1_000_000 },
  // Time income in 1/100 units per tick. 0 by default since #98; unlocks in the
  // formation screen add it later (M3). 10 means 1 per second.
  { key: "loot_per_tick", defaultValue: 0, min: 0, max: 1_000_000 },
  { key: "nest_loot_bonus", defaultValue: 65, min: 0, max: 1000 },
  { key: "kill_loot_percent", defaultValue: 100, min: 0, max: 1_000 },
  { key: "nest_score", defaultValue: 20, min: 0, max: 1_000_000 },
  { key: "recruit_base_count", defaultValue: 2, min: 0, max: 40 },
  { key: "upgrade_step_percent", defaultValue: 50, min: 0, max: 1000 },
  // Each upgrade also multiplies hp and attack, and its price, by this much more; 0 keeps
  // the additive steps of upgrade_step_percent and the price alone (prototype-spec §5.1.3).
  { key: "upgrade_growth_percent", defaultValue: 0, min: 0, max: 400 },
  { key: "upgrade_cost_growth_percent", defaultValue: 0, min: 0, max: 400 },
  // What each member of a squad past the first adds to the price of its upgrade, in percent of
  // one member's price; 100 charges every member in full (prototype-spec §5.1.3, #144).
  { key: "upgrade_member_cost_percent", defaultValue: 100, min: 0, max: 100 },
  // A recruit joins at this percent of the highest upgrade stage in its squad, at stage 1 or
  // above; 0 is always stage 1.
  { key: "recruit_stage_percent", defaultValue: 0, min: 0, max: 100 },
  { key: "stat_step_percent", defaultValue: 30, min: 0, max: 100 },

  // Depth gauge (夜の深さ, #99). Gauge amounts are in 1/100 points.
  { key: "depth_need", defaultValue: 6000, min: 1, max: 100_000_000 },
  { key: "depth_need_step_percent", defaultValue: 25, min: 0, max: 400 },
  { key: "depth_per_second", defaultValue: 30, min: 0, max: 1_000_000 },
  { key: "depth_per_kill", defaultValue: 5, min: 0, max: 1_000_000 },
  { key: "depth_nest_permille", defaultValue: 500, min: 0, max: 10_000 },
  { key: "depth_apex_permille", defaultValue: 1000, min: 0, max: 10_000 },

  // Hikui (灯喰い), the tiered strong enemies (#99).
  { key: "apex_radius", defaultValue: 7000, min: 1, max: 10000 },
  { key: "apex_min_angle_gap", defaultValue: 60, min: 1, max: 180 },
  { key: "apex_forecast_ticks", defaultValue: 15 * TICKS_PER_SECOND, min: 0, max: RUN_TICKS },
  { key: "apex_start_count", defaultValue: 0, min: 0, max: 12 },
  // A Hikui is announced at depth 1 + a multiple of this; 1 is every depth.
  { key: "apex_depth_interval", defaultValue: 1, min: 1, max: 100 },
  { key: "apex_overflow", defaultValue: 3, min: 1, max: 12 },
  { key: "apex_hp_step_percent", defaultValue: 35, min: 0, max: 400 },
  { key: "apex_hp_soft_tier", defaultValue: 20, min: 1, max: MAX_DEPTH },
  { key: "apex_hp_late_step_percent", defaultValue: 20, min: 0, max: 400 },
  { key: "apex_loot", defaultValue: 50, min: 0, max: 1_000_000 },
  { key: "apex_score", defaultValue: 50, min: 0, max: 1_000_000 },
  { key: "kill_score_depth_step_percent", defaultValue: 0, min: 0, max: 10_000 },
  { key: "spawn_depth_step_percent", defaultValue: 0, min: 0, max: 1_000 },
  { key: "max_enemies", defaultValue: 1500, min: 1, max: 1_000_000 },
  { key: "max_enemy_weight_percent", defaultValue: 300, min: 100, max: 100_000 },
  { key: "apex_drain_per_second", defaultValue: 2, min: 0, max: 1_000_000 },
  { key: "apex_overflow_drain_mult", defaultValue: 3, min: 1, max: 100 },

  { key: "at_guild_radius", defaultValue: 100, min: 0, max: 5000 },
  { key: "order_start_ticks", defaultValue: 5 * TICKS_PER_SECOND, min: 0, max: RUN_TICKS },
  { key: "heal_interval", defaultValue: 2 * TICKS_PER_SECOND, min: 1, max: RUN_TICKS },
  { key: "quick_cast_cap", defaultValue: 25, min: 0, max: 99 },
  { key: "splash_max_targets", defaultValue: 4, min: 1, max: 64 },
  { key: "burst_max_targets", defaultValue: 3, min: 1, max: 64 },
  { key: "commands_per_min", defaultValue: 30, min: 1, max: 1000 },

  // Terrain (prototype-spec §3.5, #124). Both counts 0 give the flat map of before #150.
  { key: "terrain_blocked_count", defaultValue: 14, min: 0, max: 64 },
  { key: "terrain_slow_count", defaultValue: 10, min: 0, max: 64 },
  { key: "terrain_min_radius", defaultValue: 400, min: 100, max: 5000 },
  { key: "terrain_max_radius", defaultValue: 1000, min: 100, max: 5000 },
  { key: "terrain_clear_radius", defaultValue: 600, min: 300, max: 5000 },
  { key: "terrain_outer_radius", defaultValue: 7500, min: 0, max: 2 * MAP_HALF_SIZE },
  { key: "terrain_slow_percent", defaultValue: 50, min: 10, max: 100 },
];

export const TUNING_KEYS: readonly TuningKey[] = TUNING_SPECS.map((s) => s.key);

const SPEC_BY_KEY: ReadonlyMap<string, TuningFieldSpec> = new Map(
  TUNING_SPECS.map((s) => [s.key, s]),
);

const DEFAULT_TUNING_OBJ: Record<string, number> = {};
for (const s of TUNING_SPECS) {
  DEFAULT_TUNING_OBJ[s.key] = s.defaultValue;
}
export const DEFAULT_TUNING: Tuning = Object.freeze(DEFAULT_TUNING_OBJ as unknown as Tuning);

export function defaultTuning(): Tuning {
  return { ...DEFAULT_TUNING };
}

/**
 * Computes a deterministic 64-bit FNV-1a hex content hash over all Tuning values
 * in canonical field order.
 */
export function tuningHash(t: Tuning): string {
  const h: U64 = { hi: FNV_OFFSET_HI, lo: FNV_OFFSET_LO };
  fnvString(h, "tuning:v1");
  fnvByte(h, 0);
  for (let i = 0; i < TUNING_SPECS.length; i++) {
    const key = TUNING_SPECS[i]!.key;
    fnvString(h, key);
    fnvByte(h, 0);
    fnvInt(h, t[key]);
  }
  return hex64(h);
}

export interface ResolvedTuning {
  readonly tuning: Tuning;
  readonly contentHash: string;
  readonly errors: string[];
}

function cmpString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Validates and applies optional tuning overrides on top of DEFAULT_TUNING.
 * Returns an empty contentHash when effective values match DEFAULT_TUNING.
 */
export function resolveTuning(overrides?: TuningOverrides): ResolvedTuning {
  if (overrides === undefined) {
    return { tuning: DEFAULT_TUNING, contentHash: "", errors: [] };
  }

  const errs: string[] = [];
  const add = (msg: string): void => {
    errs.push(`core: setup: tuning: ${msg}`);
  };

  if (typeof overrides !== "object" || overrides === null || Array.isArray(overrides)) {
    add("must be a plain object");
    return { tuning: DEFAULT_TUNING, contentHash: "", errors: errs };
  }
  const proto: unknown = Object.getPrototypeOf(overrides);
  if (proto !== Object.prototype && proto !== null) {
    add("must be a plain object");
    return { tuning: DEFAULT_TUNING, contentHash: "", errors: errs };
  }

  const raw = overrides as Record<string, unknown>;
  const keys = Object.keys(raw).sort(cmpString);
  const merged: Record<string, number> = { ...DEFAULT_TUNING };
  let differsFromDefault = false;

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const val = raw[key];
    const spec = SPEC_BY_KEY.get(key);
    if (spec === undefined) {
      add(`unknown field "${key}"`);
      continue;
    }
    if (val === undefined) {
      continue;
    }
    if (typeof val !== "number" || !Number.isSafeInteger(val)) {
      add(`${key}: must be a safe integer, got ${String(val)}`);
      continue;
    }
    if (val < spec.min || val > spec.max) {
      add(`${key}: must be between ${spec.min} and ${spec.max}, got ${val}`);
      continue;
    }
    merged[key] = val;
    if (val !== spec.defaultValue) {
      differsFromDefault = true;
    }
  }

  const t = merged as unknown as Tuning;

  // Cross-field invariants so valid overrides cannot break placement, spawn windows, or map bounds.
  if (t.min_window_ticks > t.start_window_ticks) {
    add(
      `min_window_ticks (${t.min_window_ticks}) must be <= start_window_ticks (${t.start_window_ticks})`,
    );
  }
  if (t.window_decide_ahead > t.first_window_start) {
    add(
      `window_decide_ahead (${t.window_decide_ahead}) must be <= first_window_start (${t.first_window_start})`,
    );
  }
  if (t.window_decide_ahead > t.min_window_ticks) {
    add(
      `window_decide_ahead (${t.window_decide_ahead}) must be <= min_window_ticks (${t.min_window_ticks})`,
    );
  }
  if (t.window_step_ticks > t.min_window_ticks) {
    add(
      `window_step_ticks (${t.window_step_ticks}) must be <= min_window_ticks (${t.min_window_ticks})`,
    );
  }
  if (t.terrain_min_radius > t.terrain_max_radius) {
    add(
      `terrain_min_radius (${t.terrain_min_radius}) must be <= terrain_max_radius (${t.terrain_max_radius})`,
    );
  }
  if (t.terrain_outer_radius < t.terrain_clear_radius) {
    add(
      `terrain_outer_radius (${t.terrain_outer_radius}) must be >= terrain_clear_radius (${t.terrain_clear_radius})`,
    );
  }
  if (t.swarm_min > t.swarm_max) {
    add(`swarm_min (${t.swarm_min}) must be <= swarm_max (${t.swarm_max})`);
  }

  const radiusChecks: readonly [string, number][] = [
    ["nest_ring_radius", t.nest_ring_radius],
    ["small_nest_radius", t.small_nest_radius],
    ["apex_radius", t.apex_radius],
    ["detour_radius", t.detour_radius],
  ];
  for (let i = 0; i < radiusChecks.length; i++) {
    const [name, r] = radiusChecks[i]!;
    if (t.guild_max_radius + r > MAP_HALF_SIZE) {
      add(`guild_max_radius (${t.guild_max_radius}) + ${name} (${r}) must be <= ${MAP_HALF_SIZE}`);
    }
  }

  const maxActiveNests = Math.max(t.start_open_nests, 6);
  if ((maxActiveNests - 1) * (2 * t.nest_min_angle_gap - 1) >= 360) {
    add(
      `nest_min_angle_gap (${t.nest_min_angle_gap}) is too large to guarantee placing ${maxActiveNests} active nests`,
    );
  }
  // At most max(apex_start_count, apex_overflow) Hikui stand or wait at once.
  const maxApex = Math.max(t.apex_start_count, t.apex_overflow);
  if (maxApex > 1 && (maxApex - 1) * (2 * t.apex_min_angle_gap - 1) >= 360) {
    add(
      `apex_min_angle_gap (${t.apex_min_angle_gap}) is too large to guarantee placing ${maxApex} Hikui`,
    );
  }

  if (errs.length > 0) {
    return { tuning: DEFAULT_TUNING, contentHash: "", errors: errs };
  }
  if (!differsFromDefault) {
    return { tuning: DEFAULT_TUNING, contentHash: "", errors: [] };
  }
  return { tuning: Object.freeze(t), contentHash: tuningHash(t), errors: [] };
}

export function validateTuningOverrides(overrides?: TuningOverrides): string[] {
  return resolveTuning(overrides).errors;
}
