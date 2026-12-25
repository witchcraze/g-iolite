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
/** Technical limit of the variable squad trial (#433), not a normal unlock. */
export const MAX_SQUADS = 20;
/** The normal profile and the legacy unlock-step preparations still allow four. */
export const NORMAL_MAX_SQUADS = 4;
export const MAX_REVIVE_PRICES = 60;

/**
 * Tuning values from docs/design/prototype-spec.md §5.1 (all 【仮】).
 * Structural constants (TICKS_PER_SECOND, TICKS_PER_MINUTE, RUN_TICKS,
 * MAX_STAGE, MAX_DEPTH, MAP_HALF_SIZE, MAX_SQUADS, MAX_REVIVE_PRICES) remain fixed outside Tuning.
 */
export interface Tuning {
  /** The play area (prototype-spec §3.6): half its width and height, around the middle of the map. */
  readonly play_half_width: number;
  readonly play_half_height: number;
  /** How far the guild stands from the middle, in percent of those. */
  readonly guild_min_x_percent: number;
  readonly guild_max_x_percent: number;
  readonly guild_min_y_percent: number;
  readonly guild_max_y_percent: number;
  /**
   * The walk from a new nest to the guild (prototype-spec §3.6, #312): the ring starts here and
   * widens by a step each time the depth has risen by nest_ring_depths, up to nest_ring_steps times.
   */
  readonly nest_ring_start: number;
  readonly nest_ring_step: number;
  readonly nest_ring_steps: number;
  readonly nest_ring_depths: number;
  readonly small_nest_radius: number;
  /** Nests stay a sixth of this apart: percent of their walk to the guild, between min and max. */
  readonly nest_gap_percent: number;
  readonly nest_gap_min: number;
  readonly nest_gap_max: number;
  readonly nest_forecast_ticks: number;
  /** Nests open at once, the small one included: one more with each step of the ring. */
  readonly start_open_nests: number;
  readonly max_open_nests: number;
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
  /** Of the enemies that are not strong, this percent more is fast with each step of the ring (#312). */
  readonly fast_step_percent: number;
  readonly swarm_min: number;
  readonly swarm_max: number;
  /** The walk from a detour's waypoint to the guild, in percent of the ring its nest came with. */
  readonly detour_ring_percent: number;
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

  /** The walk from a new Hikui to the guild: percent of the ring, and the least. */
  readonly apex_ring_percent: number;
  readonly apex_min_radius: number;
  /** Hikui stay this far apart (prototype-spec §3.6). */
  readonly apex_min_gap: number;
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

  /** Lands of wood, meadow, or marsh, the guild's included (prototype-spec §3.6, #299). 0: no terrain. */
  readonly terrain_land_count: number;
  /** Mountains, each a long band of blocked ground with one or two passes. */
  readonly terrain_ridge_count: number;
  /** Extra paths between clearings in the woods, in percent of the clearings. */
  readonly terrain_loop_percent: number;
  /** Half the width of a path in the woods. */
  readonly terrain_path_min_radius: number;
  readonly terrain_path_max_radius: number;
  /** No terrain within this distance of the guild. */
  readonly terrain_clear_radius: number;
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
  { key: "play_half_width", defaultValue: 9000, min: 1000, max: MAP_HALF_SIZE },
  { key: "play_half_height", defaultValue: 5400, min: 1000, max: MAP_HALF_SIZE },
  { key: "guild_min_x_percent", defaultValue: 15, min: 0, max: 80 },
  { key: "guild_max_x_percent", defaultValue: 45, min: 0, max: 80 },
  { key: "guild_min_y_percent", defaultValue: 10, min: 0, max: 80 },
  { key: "guild_max_y_percent", defaultValue: 35, min: 0, max: 80 },
  { key: "nest_ring_start", defaultValue: 2100, min: 1, max: 10000 },
  { key: "nest_ring_step", defaultValue: 580, min: 0, max: 10000 },
  { key: "nest_ring_steps", defaultValue: 5, min: 0, max: 20 },
  { key: "nest_ring_depths", defaultValue: 2, min: 1, max: MAX_DEPTH },
  { key: "small_nest_radius", defaultValue: 800, min: 1, max: 10000 },
  { key: "nest_gap_percent", defaultValue: 160, min: 0, max: 1000 },
  { key: "nest_gap_min", defaultValue: 2000, min: 0, max: 20000 },
  { key: "nest_gap_max", defaultValue: 5000, min: 0, max: 20000 },
  { key: "nest_forecast_ticks", defaultValue: 15 * TICKS_PER_SECOND, min: 0, max: RUN_TICKS },
  { key: "start_open_nests", defaultValue: 3, min: 1, max: 12 },
  { key: "max_open_nests", defaultValue: 6, min: 1, max: 12 },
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
  { key: "fast_step_percent", defaultValue: 8, min: 0, max: 100 },
  { key: "swarm_min", defaultValue: 5, min: 1, max: 100 },
  { key: "swarm_max", defaultValue: 12, min: 1, max: 100 },
  { key: "detour_ring_percent", defaultValue: 120, min: 0, max: 1000 },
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
  { key: "apex_ring_percent", defaultValue: 150, min: 0, max: 1000 },
  { key: "apex_min_radius", defaultValue: 2500, min: 1, max: 10000 },
  { key: "apex_min_gap", defaultValue: 1800, min: 0, max: 10000 },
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

  // Terrain (prototype-spec §3.5, §3.6). No lands give a flat map, mountains or not.
  { key: "terrain_land_count", defaultValue: 11, min: 0, max: 30 },
  { key: "terrain_ridge_count", defaultValue: 5, min: 0, max: 20 },
  { key: "terrain_loop_percent", defaultValue: 25, min: 0, max: 100 },
  { key: "terrain_path_min_radius", defaultValue: 220, min: 150, max: 2000 },
  { key: "terrain_path_max_radius", defaultValue: 300, min: 150, max: 2000 },
  { key: "terrain_clear_radius", defaultValue: 600, min: 300, max: 5000 },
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
  const ranges: readonly (readonly [TuningKey, TuningKey])[] = [
    ["guild_min_x_percent", "guild_max_x_percent"],
    ["guild_min_y_percent", "guild_max_y_percent"],
    ["nest_gap_min", "nest_gap_max"],
    ["start_open_nests", "max_open_nests"],
    ["terrain_path_min_radius", "terrain_path_max_radius"],
  ];
  for (const [low, high] of ranges) {
    if (t[low] > t[high]) add(`${low} (${t[low]}) must be <= ${high} (${t[high]})`);
  }
  if (t.swarm_min > t.swarm_max) {
    add(`swarm_min (${t.swarm_min}) must be <= swarm_max (${t.swarm_max})`);
  }

  const widest = t.nest_ring_start + t.nest_ring_steps * t.nest_ring_step;
  const radiusChecks: readonly [string, number][] = [
    ["nest_ring_start + nest_ring_steps * nest_ring_step", widest],
    ["small_nest_radius", t.small_nest_radius],
    ["apex_min_radius", t.apex_min_radius],
    ["apex_ring_percent of the widest ring", Math.trunc((widest * t.apex_ring_percent) / 100)],
    ["detour_ring_percent of the widest ring", Math.trunc((widest * t.detour_ring_percent) / 100)],
  ];
  for (let i = 0; i < radiusChecks.length; i++) {
    const [name, r] = radiusChecks[i]!;
    // The guild is off the middle, so that far there is always room to its other side.
    if (r > t.play_half_width) {
      add(`${name} (${r}) must be <= play_half_width (${t.play_half_width})`);
    }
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
