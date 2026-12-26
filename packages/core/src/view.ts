import type { OrderKindName, RejectReasonValue, Vec } from "./command.js";
import type { EnemyKindAmounts, NestComposition } from "./composition.js";
import type { Effect } from "./content/index.js";

export type NestCompositionView = Readonly<Omit<NestComposition, "kind_percent">> & {
  readonly kind_percent: Readonly<EnemyKindAmounts>;
};

export interface NestView {
  readonly id: number;
  readonly small: boolean;
  readonly pos: Vec;
  readonly open: boolean;
  readonly opens_at: number;
  readonly hp: number;
  readonly max_hp: number;
  /** Opt-in only; rates for the next decision, not a promise for an already planned spawn. */
  readonly composition?: NestCompositionView;
  /** #500 trial: stop scheduling new waves at this tick, not a guaranteed disappearance time. */
  readonly stop_reservations_at?: number;
}

export interface MarkerView {
  readonly tick: number;
  readonly nest: number;
  readonly pos: Vec;
  readonly swarm: boolean;
  readonly count: number;
  /** Opt-in only; actual scheduled enemy counts, not the current nest mixture. */
  readonly kind_counts?: Readonly<EnemyKindAmounts>;
  /** Per-enemy weight in thousandths, independent of the head count. */
  readonly weight?: number;
}

export interface EnemyView {
  readonly id: number;
  readonly kind: string;
  readonly stage: number;
  readonly pos: Vec;
  readonly hp: number;
  readonly max_hp: number;
  readonly owner?: number;
}

export interface AdventurerView {
  readonly id: number;
  readonly job: string;
  readonly squad: number;
  readonly stage: number;
  readonly pos: Vec;
  readonly hp: number;
  readonly max_hp: number;
  readonly attack: number;
  /** Debug territory attack/heal multiplier, and reciprocal incoming multiplier, in halves. */
  readonly territory_power_halves?: number;
  readonly range: number;
  readonly interval: number;
  readonly downed: boolean;
  readonly revive_at?: number;
}

export interface UltimateView {
  readonly job: string;
  readonly remaining_ticks: number;
  readonly ready: boolean;
  readonly reason?: RejectReasonValue;
  readonly target_count: number;
  readonly effective_total: number;
}

/** #477 explicit trial only; a public buy offer, not a reservation. */
export interface AbilityUpgradeView {
  readonly ability: string;
  readonly node: string;
  readonly level: number;
  readonly cap: number;
  readonly next_cost: number;
  readonly ready: boolean;
  readonly reason?: RejectReasonValue;
  /** The next full effect row changes; actual situational utility may still be masked. */
  readonly effect_changes: boolean;
  /** Definition values, not the realized combat result. Only present for a next level. */
  readonly next_effects?: {
    readonly before: readonly AbilityEffectView[];
    readonly after: readonly AbilityEffectView[];
  };
}

type AbilityEffectView = Readonly<Pick<Effect, "kind" | "amount" | "radius">>;

export interface SquadView {
  readonly order: OrderKindName;
  readonly point: Vec;
  readonly job: string;
  readonly members: number;
  /** Includes a fully downed squad: only a never-deployed squad has zero members. */
  readonly deployed: boolean;
  readonly downed: number;
  readonly upgrade_cost: number;
  readonly ultimate?: UltimateView;
  readonly ability_upgrades?: readonly AbilityUpgradeView[];
}

/** A Hikui (灯喰い, #99), standing or announced. `id` is its enemy id, or 0 while announced. */
export interface ApexView {
  readonly id: number;
  readonly kind: string;
  readonly tier: number;
  readonly pos: Vec;
  readonly appears_at: number;
  readonly present: boolean;
  readonly hp: number;
  readonly max_hp: number;
}

/** Read-only diagnostics: effective lost HP, not raw overkill or contact count. */
export interface GuildDamageView {
  /** Conditional HP/second at the current standing count and overflow (not a forecast). */
  readonly apex_pressure_per_second: number;
  readonly apex_loss: number;
  readonly intrusion_loss: number;
  /** Tick of the most recent positive effective intrusion damage, or -1. */
  readonly last_intrusion_tick: number;
}

type MutableGuildDamageView = {
  -readonly [K in keyof GuildDamageView]: GuildDamageView[K];
};

/** Present in ordinary territory rules and explicit territory trials; absent retains legacy visual-only lamps. */
export interface TerritoryLampView {
  readonly id: number;
  readonly pos: Vec;
  readonly hp: number;
  readonly max_hp: number;
  readonly radius: number;
}

export interface SiteStrikeView {
  readonly guild_hits: number;
  readonly lamp_hits: number;
  readonly lamp_loss: number;
  readonly extinguished: number;
  readonly last_hit_tick: number;
}
export interface View {
  readonly tick: number;
  readonly stage: number;
  readonly loot: number;
  /** Absent in historical purchasing runs. */
  readonly economy_rules?: "none";
  readonly ability_rules?: "lineage_passive";
  readonly guild: Vec;
  readonly guild_durability: number;
  /** Missing on older views: unknown, not zero. */
  readonly guild_damage?: GuildDamageView;
  readonly territory_lamps?: TerritoryLampView[];
  /** #583: direct site strikes, not global drain. Effective damage only. */
  readonly site_strikes?: SiteStrikeView;
  readonly nests: NestView[];
  readonly markers: MarkerView[];
  readonly enemies: EnemyView[];
  readonly adventurers: AdventurerView[];
  /** One per squad in the setup, squad 1 first (1..MAX_SQUADS, #121). */
  readonly squads: SquadView[];
  /** The most adventurers one squad may hold (#121); absent when the setup sets no limit per squad. */
  readonly squad_limit?: number;
  /** Depth (夜の深さ) from 1; `stage` is depth - 1, the stage of enemies spawned now. */
  readonly depth: number;
  /** Depth gauge and the amount that raises the depth, in whole points. */
  readonly depth_gauge: number;
  readonly depth_need: number;
  /** Whether the gauge has stopped because the map is full of Hikui. */
  readonly depth_stopped: boolean;
  /** How far a nest announced now lies from the guild, as a walk in map units (prototype-spec §3.6). */
  readonly nest_ring: number;
  /** Hikui standing or announced, in the order they were announced. */
  readonly apexes: ApexView[];
  readonly recruit_cost: number;
  /** First undeployed preparation slot, or 0 when all have deployed. */
  readonly next_deploy_squad: number;
  /** Same price as recruiting one member; 0 when the party is full or no slot remains. */
  readonly deploy_cost: number;
  readonly revive_cost: number;
  readonly commands_used: number;
  readonly command_cap: number;
  readonly kills: number;
  readonly nests_destroyed: number;
}

export interface MutableVec {
  x: number;
  y: number;
}

export interface MutableNestView {
  id: number;
  small: boolean;
  pos: MutableVec;
  open: boolean;
  opens_at: number;
  hp: number;
  max_hp: number;
  composition?: NestComposition;
  stop_reservations_at?: number;
}

export interface MutableMarkerView {
  tick: number;
  nest: number;
  pos: MutableVec;
  swarm: boolean;
  count: number;
  kind_counts?: EnemyKindAmounts;
  weight?: number;
}

export interface MutableEnemyView {
  id: number;
  kind: string;
  stage: number;
  pos: MutableVec;
  hp: number;
  max_hp: number;
  owner?: number;
}

export interface MutableAdventurerView {
  id: number;
  job: string;
  squad: number;
  stage: number;
  pos: MutableVec;
  hp: number;
  max_hp: number;
  attack: number;
  territory_power_halves?: number;
  range: number;
  interval: number;
  downed: boolean;
  revive_at?: number;
}

export type MutableAbilityUpgradeView = {
  -readonly [K in keyof AbilityUpgradeView]: AbilityUpgradeView[K];
};

export interface MutableSquadView {
  order: OrderKindName;
  point: MutableVec;
  job: string;
  members: number;
  deployed: boolean;
  downed: number;
  upgrade_cost: number;
  ultimate?: UltimateView;
  ability_upgrades?: MutableAbilityUpgradeView[];
}

export interface MutableApexView {
  id: number;
  kind: string;
  tier: number;
  pos: MutableVec;
  appears_at: number;
  present: boolean;
  hp: number;
  max_hp: number;
}

/**
 * MutableView is the in-place mutable backing View owned by ViewBuffer and
 * populated on each Sim.viewInto() call. Callers must treat the returned View
 * as read-only and MUST NOT retain references to it across ticks.
 */
export interface MutableView {
  tick: number;
  stage: number;
  loot: number;
  economy_rules?: "none";
  ability_rules?: "lineage_passive";
  guild: MutableVec;
  guild_durability: number;
  guild_damage?: MutableGuildDamageView;
  territory_lamps?: TerritoryLampView[];
  site_strikes?: SiteStrikeView;
  nests: MutableNestView[];
  markers: MutableMarkerView[];
  enemies: MutableEnemyView[];
  adventurers: MutableAdventurerView[];
  squads: MutableSquadView[];
  squad_limit?: number;
  depth: number;
  depth_gauge: number;
  depth_need: number;
  depth_stopped: boolean;
  nest_ring: number;
  apexes: MutableApexView[];
  recruit_cost: number;
  next_deploy_squad: number;
  deploy_cost: number;
  revive_cost: number;
  commands_used: number;
  command_cap: number;
  kills: number;
  nests_destroyed: number;
}

/**
 * ViewBuffer is a reusable container for Sim.viewInto() that avoids per-tick
 * allocations during bot runs (docs/architecture/0002 §3.3). Callers that use
 * viewInto MUST NOT retain references to the returned View across ticks.
 */
export interface ViewBuffer {
  readonly view: MutableView;
  readonly nestPool: MutableNestView[];
  readonly markerPool: MutableMarkerView[];
  readonly enemyPool: MutableEnemyView[];
  readonly advPool: MutableAdventurerView[];
  readonly apexPool: MutableApexView[];
  /** @internal Tracks which Sim instance last populated this buffer. */
  lastSim?: unknown;
}

export function createViewBuffer(): ViewBuffer {
  const emptySquad = (): MutableSquadView => ({
    order: "move",
    point: { x: 0, y: 0 },
    job: "",
    members: 0,
    deployed: false,
    downed: 0,
    upgrade_cost: 0,
  });
  return {
    view: {
      tick: 0,
      stage: 1,
      loot: 0,
      guild: { x: 0, y: 0 },
      guild_durability: 0,
      guild_damage: {
        apex_pressure_per_second: 0,
        apex_loss: 0,
        intrusion_loss: 0,
        last_intrusion_tick: -1,
      },
      nests: [],
      markers: [],
      enemies: [],
      adventurers: [],
      squads: [emptySquad(), emptySquad(), emptySquad(), emptySquad()],
      depth: 1,
      depth_gauge: 0,
      depth_need: 0,
      depth_stopped: false,
      nest_ring: 0,
      apexes: [],
      recruit_cost: 0,
      next_deploy_squad: 0,
      deploy_cost: 0,
      revive_cost: 0,
      commands_used: 0,
      command_cap: 0,
      kills: 0,
      nests_destroyed: 0,
    },
    nestPool: [],
    markerPool: [],
    enemyPool: [],
    advPool: [],
    apexPool: [],
  };
}
