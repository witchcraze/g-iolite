import {
  TERRITORY_HP,
  territoryPower,
  territoryRadius,
  territoryScale,
  type TerritoryLamp,
} from "./territory.js";
import {
  Condition,
  EffectKind,
  NodeKind,
  Role,
  Tag,
  enemyIndex,
  jobIndex,
  nodeIndex,
  tagAny,
  type Effect,
} from "./content/index.js";
import {
  CommandType,
  NodeName,
  OrderKind,
  RejectReason,
  onMap,
  orderKindName,
  type Command,
  type Order,
  type RejectReasonValue,
  type Vec,
} from "./command.js";
import {
  apexDrain,
  apexOverflowing,
  atTier,
  depthTables,
  shareOfNeed,
  tableIndex,
  type DepthTables,
  apexWalk,
  nestRing,
  openNests,
  ringSteps,
} from "./depth.js";
import {
  advancePhase,
  advanceNormalPhase,
  chooseProfile,
  emptyComposition,
  pickKind,
  profileSwarm,
  profileWeight,
  writeComposition,
  type CompositionPhase,
  type EnemyKindAmounts,
  type NestProfile,
  type NestComposition,
} from "./composition.js";
import { abilityUpgradeIndex, abilityUpgradeNode, planAbilityUpgrade } from "./ability-upgrade.js";
import { applyEffectToStats, createEmptyAdvStats, hitDamage, type AdvStats } from "./effects.js";
import {
  Rng,
  STREAM_BOSS,
  STREAM_ESCALATION,
  STREAM_MID_BOSS,
  STREAM_NEST_PROFILE,
  STREAM_NEST_MIX,
  STREAM_SITE_STRIKE,
  STREAM_PLACEMENT,
  STREAM_SPAWN,
  STREAM_TERRAIN,
  bearing,
  compound,
  dist2,
  isqrt,
  nearer,
  polar,
  within,
} from "./num.js";
import {
  ENEMY_FAST,
  ENEMY_RANGED,
  ENEMY_NORMAL,
  ENEMY_STRONG,
  Escalation,
  MAX_DEPTH,
  MAX_STAGE,
  NODE_RECRUIT_IDX,
  NODE_REVIVE_IDX,
  NODE_UPGRADE_IDX,
  RUN_TICKS,
  SPAWN_MULT,
  STAT_MULT,
  TICKS_PER_MINUTE,
  TICKS_PER_SECOND,
  adventurerStats,
  growthAt,
  growthTable,
  bandPercent,
  enemyKindName,
  escalationName,
  jobName,
  recruitCost,
  recruitNode,
  reviveCost,
  tables,
  type EscalationValue,
} from "./params.js";
import {
  Ground,
  cellCenterX,
  cellCenterY,
  TERRAIN_CELL,
  cellOf,
  type Field,
  type Terrain,
  type TerrainView,
} from "./terrain.js";
import { makeMap, nestGap } from "./terrainMap.js";
import { ULTIMATE_CD_TICKS, type UltimateDef } from "./ultimate.js";
import { DEFAULT_TUNING, type Tuning } from "./tuning.js";
import {
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_APEX_FORECAST,
  EV_ARRIVE,
  EV_GUILD_HIT,
  EV_COMMAND,
  EV_DEPTH,
  EV_DOWN,
  EV_ENEMY_HIT,
  EV_FALL,
  EV_KILL,
  EV_NEST_DESTROY,
  EV_NEST_FORECAST,
  EV_NEST_OPEN,
  EV_NEST_RENEWAL_NOTICE,
  EV_NEST_RETIRE,
  EV_SITE_STRIKE,
  EV_RECRUIT,
  EV_REJECT,
  EV_REVIVE,
  EV_SPAWN,
  EV_START,
  EV_WIN,
  EV_WINDOW,
  EV_ULTIMATE,
  EV_ULTIMATE_HIT,
  EV_ULTIMATE_HIT_NEST,
  EV_ULTIMATE_HEAL,
  FORMAT_VERSION,
  RULES_VERSION,
  type ApexRecord,
  type EventKindValue,
  type EventSink,
  type NestRecord,
  type NestRenewalRecord,
  type NodeSpend,
  type Rejection,
  type Replay,
  type Result,
  type RunRecord,
  type TickCheckpoint,
} from "./result.js";
import {
  defaultSetup,
  resolveSetup,
  canonicalJobLevels,
  NEST_REWARD_TRIAL_CENTI,
  canonicalAbilityLevels,
  canonicalUltimateLevels,
  validateSetup,
  type ResolvedSetup,
  type Setup,
} from "./setup.js";
import {
  FNV_OFFSET_HI,
  FNV_OFFSET_LO,
  fnvInt,
  fnvString,
  hex64,
  seedToU64,
  type U64,
} from "./u64.js";
import type {
  AdventurerView,
  ApexView,
  EnemyView,
  MarkerView,
  MutableApexView,
  MutableAbilityUpgradeView,
  MutableVec,
  NestView,
  SquadView,
  View,
  ViewBuffer,
  UltimateView,
} from "./view.js";

export interface Config {
  readonly seed: number;
  readonly setup?: Setup;
}

export function configSetup(cfg: Config): Setup {
  return cfg.setup ?? defaultSetup();
}

export function validateConfig(cfg: Config): string[] {
  return validateSetup(configSetup(cfg));
}

export const ERR_INPUT_ORDER = "core: input log ticks must be non-negative and non-decreasing";

interface Adventurer {
  id: number;
  job: number;
  squad: number;
  stage: number;
  pos: MutableVec;
  hp: number;
  maxHP: number;
  attack: number;
  cooldown: number;
  healCD: number;
  downed: boolean;
  reviveAt: number;
  arrived: boolean;
  viewRng: number;
  viewInterval: number;
}

interface Enemy {
  id: number;
  kind: number;
  stage: number;
  nest: number;
  pos: MutableVec;
  hp: number;
  maxHP: number;
  attack: number;
  cooldown: number;
  detour: boolean;
  waypoint: Vec;
  /** Route to the detour waypoint (null on a map without terrain, §3.5). */
  wayField: Field | null;
  owner: number;
  home: Vec;
  leash: number;
  leg: number;
  slowUntil: number;
  slowPct: number;
  nextEscort: number;
  /** First surviving contact with the guild in the opt-in trial (#463). */
  guildContact: boolean;
  /** Hikui tier (灯喰い, #99), 0 for every other enemy. */
  tier: number;
  apexRec: number;
  /** Per-mille weight: one enemy standing for weight/1000 enemies held back by max_enemies (#116). */
  weight: number;
  /** Ticks left of a walk that keeps its step (prototype-spec §5.1.2, #200); 0 decides again. */
  stride: number;
  /** The step such a walk takes each tick. */
  stepX: number;
  stepY: number;
}

/** A Hikui announced but not yet standing. */
interface Announced {
  at: number;
  tier: number;
  kind: number;
  pos: Vec;
  rec: number;
}

interface Nest {
  id: number;
  small: boolean;
  /** Direction from the guild, in degrees: detours turn off from it. */
  angle: number;
  /** The ring it came with (prototype-spec §3.6); detours measure from it. */
  ring: number;
  pos: Vec;
  open: boolean;
  opensAt: number;
  destroyed: boolean;
  hp: number;
  maxHP: number;
  /** Detour waypoints to the left and right (index 0 and 1), worked out on first use. */
  detourWay: (Vec | null)[];
  /** Their route fields (null on a map without terrain, §3.5). */
  detourField: (Field | null)[];
  /** Fixed at announcement, opt-in trial only. */
  profile?: NestProfile;
  /** Trial-only notice record of this origin; it is immutable after notice except the outcome. */
  renewal?: NestRenewalRecord;
}

interface Spawn {
  tick: number;
  nest: number;
  swarm: boolean;
  detour: number;
  kinds: number[];
  position: Vec;
  /** Per-mille weight of each enemy of this spawn (#116); 1000 unless the window hit max_enemies. */
  weight: number;
  /** A summary of the frozen kinds, for trial forecasts. */
  kindCounts?: EnemyKindAmounts;
  /** Decision phase of an actually planned ranged enemy, not its due-time phase. */
  rangedPhase?: CompositionPhase;
}

interface Burst {
  pos: Vec;
  dmg: number;
  radius: number;
}

type UltimateTargetKind =
  typeof EV_ULTIMATE_HIT | typeof EV_ULTIMATE_HIT_NEST | typeof EV_ULTIMATE_HEAL;
interface UltimateTarget {
  kind: UltimateTargetKind;
  target: { id: number; pos: Vec; hp: number; maxHP: number };
  priority: number;
  rank: number;
  d2: number;
  amount: number;
}

interface UltimatePlan {
  reason: RejectReasonValue | "";
  remaining: number;
  targets: UltimateTarget[];
}

// Stable, unique order: priority, descending rank, nearest caster, kind, ID.
function compareUltimateTarget(a: UltimateTarget, b: UltimateTarget): number {
  return (
    a.priority - b.priority ||
    b.rank - a.rank ||
    a.d2 - b.d2 ||
    a.kind - b.kind ||
    a.target.id - b.target.id
  );
}

const END_FALL = 0;
const END_TIME = 1;

export class Sim {
  private readonly seed: number;
  private readonly setup: ResolvedSetup;
  private readonly tuning: Tuning;
  private readonly contentHash: string;
  private readonly statMult: readonly number[];
  private readonly spawnMult: readonly number[];
  private tickNum = 0;
  private overFlag = false;
  private wonFlag = false;

  private readonly rngPlace: Rng;
  private readonly rngSpawn: Rng;
  private readonly rngEsc: Rng;
  private readonly rngMid: Rng;
  private readonly rngBoss: Rng;
  private readonly rngProfile?: Rng;
  private readonly rngMix?: Rng;
  private readonly rngSite?: Rng;
  private siteDraws = 0;
  private siteGuildHits = 0;
  private siteLampHits = 0;
  private siteLampLoss = 0;
  private siteExtinguished = 0;
  private siteLastHit = -1;
  private compositionPhase: CompositionPhase = 0;
  private exposedRangedPhase: CompositionPhase = 0;
  private earlyRangedActive = false;

  private readonly guild: Vec;
  private guildHP: number;
  // Presentation-only accounting; not an input to simulation or state hash.
  private guildApexLoss = 0;
  private guildIntrusionLoss = 0;
  private lastGuildIntrusionTick = -1;
  private readonly terrain: Terrain;
  /** Route to the guild; null on a map without terrain, where every walk is straight (§3.5). */
  private readonly routeGuild: Field | null;

  private readonly nests: Nest[] = [];
  private readonly territoryLamps: TerritoryLamp[] = [];
  private readonly advs: Adventurer[] = [];
  private enemies: Enemy[] = [];
  private readonly squads: Order[];
  /** Route to each squad's destination (null on a map without terrain). */
  private readonly squadRoute: (Field | null)[];
  private readonly orderTick: number[];
  /** Absolute ready ticks, -1 before first deployment; absent in legacy setups. */
  private readonly ultimateReadyAt?: number[];
  /** Run-local TP levels, allocated only for explicit #477 trials. */
  private readonly abilityTpLevels?: number[][];
  private abilityTpBought = false;
  private pending: Spawn[] = [];
  private frontRenewalStep = 0;
  private renewingNest?: Nest;

  private nextAdvID = 0;
  private nextEnemyID = 0;
  private nextNestID = 0;

  private nextWindow: number;
  private windowLen: number;
  private carry = 0;
  private countEsc = 0;
  private strongPct = 0;

  private readonly depthTab: DepthTables;
  private depth = 1;
  /** Enemies that max_enemies kept from spawning as their own, each counted once (#116). */
  private capped = 0;
  /** Score from kills in hundredths: 100 a kill, more at deeper depths (#99). */
  private scoreKillsCenti = 0;
  private gauge = 0;
  private apexStanding = 0;
  private apexKills = 0;
  /** Multipliers by upgrade stage, for stats and for the price. */
  private readonly upgradeGrowth: readonly number[];
  private readonly upgradeCostGrowth: readonly number[];
  /** Attack range by enemy kind, under range_percent. */
  private readonly enemyRange: readonly number[];
  private scoreApex = 0;
  private readonly announced: Announced[] = [];

  private loot = 0;
  private kills = 0;
  private destroyed = 0;
  private revivals = 0;
  private fellTick = -1;
  private endTick = -1;

  private cmdMinute = 0;
  private cmdUsed = 0;

  private readonly inputLog: Command[] = [];
  private readonly checkpointList: TickCheckpoint[] = [];
  private eventSink: EventSink | undefined;
  private readonly rawSetup: Setup;
  private readonly rec: RunRecord;
  private readonly hash: U64 = { hi: FNV_OFFSET_HI, lo: FNV_OFFSET_LO };

  // Scratch buffers reused every tick.
  private movesX = new Int32Array(256);
  private movesY = new Int32Array(256);
  private reached: boolean[] = [];
  private advMoved: boolean[] = [];
  private anyAdvMoved = true;
  private hasAuras = false;
  private readonly escortSpawners: Enemy[] = [];
  private advDmg: number[] = [];
  private enemyDmg: number[] = [];
  private healed: number[] = [];
  private nestDmg: number[] = [];
  private st: AdvStats[] = [];
  private takenPM: number[] = [];
  private hitOf: number[] = [];
  private bursts: Burst[] = [];
  private readonly splashPicked: Int32Array;
  private readonly splashPickedD2: number[];
  private readonly burstPicked: Int32Array;
  private readonly burstPickedD2: number[];
  private readonly speedPctRef = { v: 0 };
  private aliveCount = 0;
  private aliveMaxTauntR = 0;
  private aliveMinX = 0;
  private aliveMaxX = 0;
  private aliveMinY = 0;
  private aliveMaxY = 0;
  private aliveIdx = new Int32Array(64);
  private aliveX = new Int32Array(64);
  private aliveY = new Int32Array(64);
  private aliveTauntR = new Int32Array(64);
  private aliveTauntLim = new Float64Array(64);
  // 64x64 uniform grid with cell width 512 (>> 9), covering [-16384, +16383].
  private readonly enemyGridHead = new Int32Array(4096).fill(-1);
  private enemyGridStale = true;
  private enemyGridNext = new Int32Array(256);
  /** Indexes of the enemies not on a stride, as of the last buildEnemyGrid, and their cells. */
  private near = new Int32Array(256);
  private nearCell = new Int32Array(256);
  private nearCount = 0;
  /** Where the last step taken by stepTowardInto was heading. */
  private goalX = 0;
  private goalY = 0;
  /** Whether some enemy ended this tick's walk close enough to the guild to have arrived. */
  private mayArrive = false;
  private enemyX = new Int32Array(256);
  private enemyY = new Int32Array(256);
  /** Straight distance within which an enemy can matter to an adventurer or the guild. */
  private readonly nearRange: number;
  /** The fastest an adventurer can ever walk in this run, per tick. */
  private readonly topAdvSpeed: number;
  private readonly sqMembersScratch: Int32Array;
  private readonly sqDownedScratch: Int32Array;

  constructor(cfg: Config, eventSink?: EventSink) {
    const cfgSetup = configSetup(cfg);
    const { resolved, errors } = resolveSetup(cfgSetup);
    if (errors.length > 0) {
      throw new Error(errors.join("\n"));
    }
    this.eventSink = eventSink;
    this.rawSetup = cloneSetup(cfgSetup);
    this.seed = cfg.seed;
    this.setup = resolved;
    if (resolved.ultimateJobs.length > 0)
      this.ultimateReadyAt = new Array<number>(resolved.squadJob.length).fill(-1);
    if (resolved.abilityTpTrial) {
      this.abilityTpLevels = resolved.squadJob.map(() => tables.abilities.map(() => 0));
    }
    this.sqMembersScratch = new Int32Array(resolved.squadJob.length);
    this.sqDownedScratch = new Int32Array(resolved.squadJob.length);
    this.tuning = resolved.tuning;
    this.contentHash = resolved.contentHash;
    this.statMult =
      this.tuning.stat_step_percent === DEFAULT_TUNING.stat_step_percent
        ? STAT_MULT
        : compound(this.tuning.stat_step_percent, MAX_DEPTH);
    this.spawnMult =
      this.tuning.spawn_growth_percent === DEFAULT_TUNING.spawn_growth_percent
        ? SPAWN_MULT
        : compound(this.tuning.spawn_growth_percent, MAX_STAGE);
    this.enemyRange = tables.enemies.map((e) => this.scaled(e.range));
    this.upgradeGrowth = growthTable(this.tuning.upgrade_growth_percent);
    this.upgradeCostGrowth = growthTable(this.tuning.upgrade_cost_growth_percent);
    this.guildHP = this.tuning.guild_durability;
    this.depthTab = depthTables(this.tuning);
    this.nextWindow = this.tuning.first_window_start;
    this.windowLen = this.tuning.start_window_ticks;
    this.splashPicked = new Int32Array(this.tuning.splash_max_targets);
    this.splashPickedD2 = new Array<number>(this.tuning.splash_max_targets).fill(0);
    this.burstPicked = new Int32Array(this.tuning.burst_max_targets);
    this.burstPickedD2 = new Array<number>(this.tuning.burst_max_targets).fill(0);

    const reach = this.reachBounds();
    this.nearRange = reach.range;
    this.topAdvSpeed = reach.speed;

    const seedU64 = seedToU64(cfg.seed);
    this.rngPlace = new Rng(seedU64, STREAM_PLACEMENT);
    this.rngSpawn = new Rng(seedU64, STREAM_SPAWN);
    this.rngEsc = new Rng(seedU64, STREAM_ESCALATION);
    this.rngMid = new Rng(seedU64, STREAM_MID_BOSS);
    this.rngBoss = new Rng(seedU64, STREAM_BOSS);
    if (this.setup.nestComposition) {
      this.rngProfile = new Rng(seedU64, STREAM_NEST_PROFILE);
      this.rngMix = new Rng(seedU64, STREAM_NEST_MIX);
    }

    if (this.setup.territorySiteStrikeTrial) this.rngSite = new Rng(seedU64, STREAM_SITE_STRIKE);

    const lootSpent: NodeSpend[] = tables.nodes.map((n) => ({
      node: n.name,
      count: 0,
      loot_centi: 0,
    }));
    this.loot = this.setup.economyRules === "none" ? 0 : this.tuning.start_loot * 100;
    this.rec = {
      loot_start_centi: this.loot,
      loot_time_centi: 0,
      loot_kills_centi: 0,
      ...(this.setup.nestRewardTrial || this.setup.cancelledWavePayoutTrial
        ? { loot_nests_centi: 0 }
        : {}),
      loot_spent: lootSpent,
      nests_destroyed: [],
      ...(this.setup.frontRenewalTrial ? { nest_renewals: [], spawn_renewal_dropped: 0 } : {}),
      guild_fell_tick: -1,
      end_tick: -1,
      depth_ticks: [],
      apexes: [],
      commands_accepted: 0,
      rejected: [],
      spawned: 0,
      spawn_decided: 0,
      spawn_windows_without_nest: 0,
      arrivals: 0,
      downs: 0,
    };

    const map = makeMap(new Rng(seedU64, STREAM_TERRAIN), this.tuning);
    this.guild = map.guild;
    this.terrain = map.terrain;
    this.event2(EV_START, this.guild.x, this.guild.y);
    this.routeGuild = this.terrain.flat ? null : this.terrain.guildField(this.guild);

    this.newNest(true);
    while (this.nests.length < openNests(this.ringSteps(), this.tuning)) {
      this.newNest(false, true);
    }
    for (let i = 0; i < this.nests.length; i++) {
      this.openNest(this.nests[i]!);
    }
    if (!this.setup.noBoss) {
      for (let c = 0; c < this.tuning.apex_start_count; c++) {
        this.announceApex(1, 0);
      }
      this.appearApexes();
    }

    // One order per squad in the setup (1..MAX_SQUADS, #121).
    this.squads = [];
    this.squadRoute = [];
    this.orderTick = [];
    for (let q = 0; q < resolved.squadJob.length; q++) {
      this.squads.push({ kind: OrderKind.Move, point: { x: this.guild.x, y: this.guild.y } });
      this.squadRoute.push(this.routeGuild);
      this.orderTick.push(-this.tuning.order_start_ticks);
    }

    for (const m of resolved.start) {
      this.addAdventurer(m.squad, jobIndex(tables, m.job));
    }
    this.recordCheckpoint(0);
  }

  /**
   * Attaches or clears the presentation event sink for subsequent ticks.
   * Constructor-time tick-0 events (e.g. EV_START) are only emitted when passed to newSim().
   */
  setEventSink(sink: EventSink | undefined): void {
    this.eventSink = sink;
  }

  /**
   * Returns defensive copies of recorded state-hash checkpoints (tick 0, every 600 ticks, and endTick).
   * If a run ends exactly on a 600-tick boundary, that entry holds the post-end state hash.
   */
  checkpoints(): TickCheckpoint[] {
    return this.checkpointList.map((c) => ({ ...c }));
  }

  replay(): Replay {
    return {
      format_version: FORMAT_VERSION,
      rules_version: RULES_VERSION,
      seed: this.seed,
      setup: cloneSetup(this.rawSetup),
      commands: this.inputs(),
      hash: this.stateHashHex(),
      ...(this.contentHash !== "" ? { content_hash: this.contentHash } : {}),
      checkpoints: this.checkpoints(),
    };
  }

  tick(): number {
    return this.tickNum;
  }

  over(): boolean {
    return this.overFlag;
  }

  inputs(): Command[] {
    return this.inputLog.map((c) => {
      const copy: Command = {
        tick: c.tick,
        type: c.type,
        squad: c.squad,
        ...(c.point !== undefined ? { point: { x: c.point.x, y: c.point.y } } : {}),
        ...(c.node !== undefined && (c.type === CommandType.Ultimate || c.node !== "")
          ? { node: c.node }
          : {}),
      };
      return copy;
    });
  }

  step(cmds: readonly Command[] = []): void {
    if (this.overFlag) {
      return;
    }
    for (let i = 0; i < cmds.length; i++) {
      const raw = cmds[i]!;
      const c: Command = {
        tick: this.tickNum,
        type: raw.type,
        squad: raw.squad,
        ...(raw.point !== undefined ? { point: { x: raw.point.x, y: raw.point.y } } : {}),
        ...(raw.node !== undefined && (raw.type === CommandType.Ultimate || raw.node !== "")
          ? { node: raw.node }
          : {}),
      };
      this.inputLog.push(c);
      this.command(i, c);
    }
    this.updateNests();
    this.updateDepth();
    this.decideWindow();
    this.spawnDue();
    this.spawnEscorts();
    this.coolDown();
    this.move();
    this.attack();
    if (this.setup.territorySiteStrikeTrial) this.siteStrike();
    else this.apexPressure();
    if (this.arrive()) {
      return;
    }
    this.revive();
    if (this.setup.economyRules !== "none") {
      this.loot += this.tuning.loot_per_tick;
      this.rec.loot_time_centi += this.tuning.loot_per_tick;
    }

    this.tickNum++;
    if (this.tickNum >= RUN_TICKS) {
      this.endRun(RUN_TICKS, END_TIME);
    } else if (this.tickNum % TICKS_PER_MINUTE === 0) {
      this.recordCheckpoint(this.tickNum);
    }
  }

  stateHashHex(): string {
    return hex64(this.stateHashU64());
  }

  stateHashU64(): U64 {
    const h: U64 = { hi: this.hash.hi, lo: this.hash.lo };
    fnvInt(h, this.tickNum);
    fnvInt(h, this.guildHP);
    fnvInt(h, this.loot);
    fnvInt(h, this.kills);
    fnvInt(h, this.destroyed);
    fnvInt(h, this.carry);
    fnvInt(h, this.countEsc);
    fnvInt(h, this.strongPct);
    fnvInt(h, this.windowLen);
    fnvInt(h, this.nextWindow);
    fnvInt(h, this.fellTick);

    for (let q = 0; q < this.squads.length; q++) {
      const o = this.squads[q]!;
      fnvInt(h, o.kind);
      fnvInt(h, o.point.x);
      fnvInt(h, o.point.y);
    }
    // The squad count and the per-squad limit (#121) are hashed only when
    // they differ from the setups before them, so those hashes stay the same.
    if (this.squads.length !== LEGACY_SQUAD_COUNT) {
      fnvInt(h, this.squads.length);
    }
    if (this.setup.squadLimit > 0) {
      fnvInt(h, this.setup.squadLimit);
    }
    // Opt-in multi-slot preparation is part of the state identity. Keep the
    // legacy one-slot hashes untouched, and use resolved table order.
    if (this.setup.abilityRules === "lineage_passive") {
      fnvString(h, "ability_rules:lineage_passive");
      for (const [job, abilities] of this.setup.abilityOf.entries()) {
        if (abilities.length === 0) continue;
        fnvInt(h, job);
        fnvInt(h, abilities.length);
        for (const ability of abilities) fnvInt(h, ability);
      }
      fnvInt(h, -1);
    } else if (this.setup.abilitySlots.some((cap) => cap > 1)) {
      fnvString(h, "ability_slots");
      for (let j = 0; j < this.setup.abilitySlots.length; j++) {
        const cap = this.setup.abilitySlots[j]!;
        const equipment = this.setup.abilityOf[j]!;
        if (cap === 1 && equipment.length === 0) continue;
        fnvInt(h, j);
        fnvInt(h, cap);
        fnvInt(h, equipment.length);
        for (const a of equipment) fnvInt(h, a);
      }
      fnvInt(h, -1);
    }
    // Only nonzero purchased levels extend the legacy state identity (#175).
    if (this.setup.jobLevels.some((level) => level > 0)) {
      fnvString(h, "job_levels");
      for (const [job, level] of this.setup.jobLevels.entries()) {
        if (level === 0) continue;
        fnvInt(h, job);
        fnvInt(h, level);
      }
      fnvInt(h, -1);
    }
    // Only nonzero ability MP levels extend the legacy state identity (#467).
    if (this.setup.abilityLevels.some((level) => level > 0)) {
      fnvString(h, "ability_levels");
      for (const [ability, level] of this.setup.abilityLevels.entries()) {
        if (level === 0) continue;
        fnvInt(h, ability);
        fnvInt(h, level);
      }
      fnvInt(h, -1);
    }
    // A trial with no TP purchases has the same result/hash as its MP-only preparation.
    if (this.abilityTpBought) {
      fnvString(h, "ability_tp_levels");
      for (const [q, levels] of this.abilityTpLevels!.entries()) {
        for (const [ability, level] of levels.entries()) {
          if (level === 0) continue;
          fnvInt(h, q);
          fnvInt(h, ability);
          fnvInt(h, level);
        }
      }
      fnvInt(h, -1);
    }
    // Explicit technique MP purchases are distinct from permissions and current CD.
    if (this.setup.ultimateLevels.some((level) => level > 0)) {
      fnvString(h, "ultimate_levels");
      for (const [job, level] of this.setup.ultimateLevels.entries()) {
        if (level === 0) continue;
        fnvInt(h, job);
        fnvInt(h, level);
      }
      fnvInt(h, -1);
    }
    // Techniques are an opt-in setup identity and their absolute CD is state.
    if (this.ultimateReadyAt !== undefined) {
      fnvString(h, "ultimate_jobs");
      for (const j of this.setup.ultimateJobs) fnvInt(h, j);
      fnvInt(h, -1);
      for (let q = 0; q < this.ultimateReadyAt.length; q++) {
        fnvInt(h, this.setup.squadJob[q]!);
        fnvInt(h, this.ultimateReadyAt[q]!);
      }
    }
    // The enemy and Hikui kinds (#160) likewise, only when the setup lists them.
    if (this.setup.kindsSet) {
      fnvInt(h, this.setup.strongAllowed ? 1 : 0);
      fnvInt(h, this.setup.fastAllowed ? 1 : 0);
      if (this.setup.rangedAllowed) fnvString(h, "ranged");
      fnvInt(h, this.setup.apexKinds.length);
      for (let i = 0; i < this.setup.apexKinds.length; i++) {
        fnvInt(h, this.setup.apexKinds[i]!);
      }
    }
    fnvInt(h, this.revivals);
    fnvInt(h, this.depth);
    fnvInt(h, this.gauge);
    fnvInt(h, this.apexStanding);
    fnvInt(h, this.apexKills);
    for (let i = 0; i < this.announced.length; i++) {
      const a = this.announced[i]!;
      fnvInt(h, a.at);
      fnvInt(h, a.tier);
      fnvInt(h, a.kind);
      fnvInt(h, a.pos.x);
      fnvInt(h, a.pos.y);
    }

    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      fnvInt(h, a.id);
      fnvInt(h, a.job);
      fnvInt(h, a.squad);
      fnvInt(h, a.stage);
      fnvInt(h, a.pos.x);
      fnvInt(h, a.pos.y);
      fnvInt(h, a.hp);
      fnvInt(h, a.cooldown);
      fnvInt(h, a.healCD);
      fnvInt(h, a.reviveAt);
      fnvInt(h, a.arrived ? 1 : 0);
    }
    if (this.setup.guildAttackTrial) fnvString(h, "guild_attack_trial");
    if (this.setup.guildAttackRules) fnvString(h, "guild_attack_rules:persistent");
    if (this.setup.nestRewardTrial) fnvString(h, "nest_reward_trial");
    if (this.setup.cancelledWavePayoutTrial) fnvString(h, "cancelled_wave_payout_trial");
    if (this.setup.territoryRules !== undefined) fnvString(h, "territory_rules:normalized");
    if (this.setup.economyRules === "none") fnvString(h, "economy_rules:none");
    if (this.setup.territoryLampTrial) {
      fnvString(h, "territory_lamp_trial");
      for (const lamp of this.territoryLamps) {
        fnvInt(h, lamp.id);
        fnvInt(h, lamp.pos.x);
        fnvInt(h, lamp.pos.y);
        fnvInt(h, lamp.activeAt);
        fnvInt(h, lamp.hp);
        fnvInt(h, lamp.maxHP);
      }
    }
    if (this.setup.territorySiteStrikeTrial) {
      fnvString(h, "territory_site_strike_trial");
      fnvInt(h, this.siteDraws);
      if (this.setup.territorySiteStrikeGuildNormalized)
        fnvString(h, "territory_site_strike_guild_normalized");
    }
    if (this.setup.rangedStandoffTrial !== undefined) {
      fnvString(h, "ranged_standoff_trial");
      fnvString(h, this.setup.rangedStandoffTrial);
      fnvInt(h, this.earlyRangedActive ? 1 : 0);
    }
    if (this.setup.frontRenewalTrial) {
      fnvString(h, "front_renewal_trial");
      fnvInt(h, this.frontRenewalStep);
      fnvInt(h, this.renewingNest?.id ?? 0);
      fnvInt(h, this.renewingNest?.renewal?.stop_reservations_at ?? 0);
      fnvInt(h, this.rec.spawn_renewal_dropped ?? 0);
    }
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i]!;
      fnvInt(h, e.id);
      if (this.setup.guildAttackEnabled) fnvInt(h, e.guildContact ? 1 : 0);
      if (this.setup.rangedAllowed) fnvInt(h, e.kind);
      fnvInt(h, e.pos.x);
      fnvInt(h, e.pos.y);
      fnvInt(h, e.hp);
      fnvInt(h, e.cooldown);
      fnvInt(h, e.leg);
      fnvInt(h, e.slowUntil);
      if (e.weight !== 1000) {
        // Only weighted enemies (#116) add to the hash, so runs that never reach
        // max_enemies keep their state hashes.
        fnvInt(h, e.weight);
      }
      fnvInt(h, e.nextEscort);
      fnvInt(h, e.stride);
      if (e.stride > 0) {
        fnvInt(h, e.stepX);
        fnvInt(h, e.stepY);
      }
    }
    for (let i = 0; i < this.nests.length; i++) {
      const n = this.nests[i]!;
      fnvInt(h, n.id);
      fnvInt(h, n.hp);
      if (n.profile !== undefined) fnvString(h, n.profile);
    }
    // Hash the opt-in phase and the outstanding decisions, including choices
    // not yet in the visible forecast horizon. Old setups keep their bytes.
    if (this.setup.nestComposition) {
      fnvString(h, "nest_composition");
      if (this.setup.nestCompositionRules === "profiled") {
        fnvString(h, "nest_composition_rules:profiled");
        // The first nonempty decision is special even if it arrived late.
        fnvInt(h, this.rec.spawn_decided === 0 ? 1 : 0);
      }
      fnvInt(h, this.compositionPhase);
      if (this.setup.rangedAllowed) fnvInt(h, this.exposedRangedPhase);
      fnvInt(h, this.pending.length);
      for (const sp of this.pending) {
        fnvInt(h, sp.tick);
        fnvInt(h, sp.nest);
        fnvInt(h, sp.swarm ? 1 : 0);
        fnvInt(h, sp.detour);
        fnvInt(h, sp.weight);
        fnvInt(h, sp.position.x);
        fnvInt(h, sp.position.y);
        fnvInt(h, sp.kinds.length);
        if (this.setup.rangedAllowed) fnvInt(h, sp.rangedPhase ?? 0);
        for (const kind of sp.kinds) fnvInt(h, kind);
      }
    }
    return h;
  }

  result(): Result {
    const scoreKills = Math.trunc(this.scoreKillsCenti / 100);
    const scoreNests = this.destroyed * this.tuning.nest_score;
    const scoreApex = this.scoreApex;
    return {
      format_version: FORMAT_VERSION,
      seed: this.seed,
      won: this.wonFlag,
      fell_tick: this.fellTick,
      end_tick: this.endTick,
      depth: this.depth,
      apex_kills: this.apexKills,
      score: scoreKills + scoreNests + scoreApex,
      score_kills: scoreKills,
      score_nests: scoreNests,
      score_apex: scoreApex,
      kills: this.kills,
      nests_destroyed: this.destroyed,
      adventurers: this.advs.length,
      loot: Math.trunc(this.loot / 100),
      ...(this.setup.economyRules === "none" ? { economy_rules: "none" as const } : {}),
      ...(this.setup.guildAttackRules ? { guild_attack_rules: this.setup.guildAttackRules } : {}),
      ...(this.setup.abilityRules === "lineage_passive"
        ? { ability_rules: "lineage_passive" as const }
        : {}),
      hash: this.stateHashHex(),
      ...(this.contentHash !== "" ? { content_hash: this.contentHash } : {}),
      record: {
        loot_start_centi: this.rec.loot_start_centi,
        loot_time_centi: this.rec.loot_time_centi,
        loot_kills_centi: this.rec.loot_kills_centi,
        ...(this.rec.loot_nests_centi !== undefined
          ? { loot_nests_centi: this.rec.loot_nests_centi }
          : {}),
        loot_spent: this.rec.loot_spent.map((s) => ({
          node: s.node,
          count: s.count,
          loot_centi: s.loot_centi,
        })),
        nests_destroyed: this.rec.nests_destroyed.map((n) => ({ ...n })),
        ...(this.rec.nest_renewals !== undefined
          ? {
              nest_renewals: this.rec.nest_renewals.map((n) => ({ ...n })),
              spawn_renewal_dropped: this.rec.spawn_renewal_dropped,
            }
          : {}),
        guild_fell_tick: this.rec.guild_fell_tick,
        end_tick: this.rec.end_tick,
        depth_ticks: [...this.rec.depth_ticks],
        apexes: this.rec.apexes.map((a) => ({ ...a })),
        commands_accepted: this.rec.commands_accepted,
        rejected: this.rec.rejected.map((r) => ({ ...r })),
        spawned: this.rec.spawned,
        spawn_decided: this.rec.spawn_decided,
        spawn_windows_without_nest: this.rec.spawn_windows_without_nest,
        arrivals: this.rec.arrivals,
        downs: this.rec.downs,
        ...(this.capped > 0 ? { spawn_capped: this.capped } : {}),
        ...(this.rec.ultimates !== undefined
          ? { ultimates: this.rec.ultimates.map((u) => ({ ...u })) }
          : {}),
      },
    };
  }

  /**
   * The run's terrain (prototype-spec §3.5). It never changes during a run, so it is
   * not part of View; read it once.
   */
  terrainView(): TerrainView {
    return this.terrain.view(this.guild);
  }

  private writeNestComposition(out: NestComposition, profile: NestProfile): void {
    writeComposition(
      out,
      profile,
      this.compositionPhase,
      this.setup.strongAllowed,
      this.setup.fastAllowed,
      this.setup.rangedAllowed,
      this.earlyRangedActive,
      this.setup.nestCompositionRules === "profiled",
    );
  }

  private nestComposition(profile: NestProfile): NestComposition {
    const out = emptyComposition();
    this.writeNestComposition(out, profile);
    return out;
  }

  view(): View {
    const nests: NestView[] = [];
    for (let i = 0; i < this.nests.length; i++) {
      const n = this.nests[i]!;
      if (n.destroyed) continue;
      nests.push({
        id: n.id,
        small: n.small,
        pos: { x: n.pos.x, y: n.pos.y },
        open: n.open,
        opens_at: n.opensAt,
        hp: n.hp,
        max_hp: n.maxHP,
        ...(n.profile !== undefined ? { composition: this.nestComposition(n.profile) } : {}),
        ...(n.renewal !== undefined
          ? { stop_reservations_at: n.renewal.stop_reservations_at }
          : {}),
      });
    }

    const markers: MarkerView[] = [];
    for (let i = 0; i < this.pending.length; i++) {
      const sp = this.pending[i]!;
      if (sp.tick - this.tickNum > this.tuning.window_decide_ahead) continue;
      markers.push({
        tick: sp.tick,
        nest: sp.nest,
        pos: { x: sp.position.x, y: sp.position.y },
        swarm: sp.swarm,
        count: sp.kinds.length,
        ...(sp.kindCounts !== undefined
          ? { kind_counts: { ...sp.kindCounts }, weight: sp.weight }
          : {}),
      });
    }

    const enemies: EnemyView[] = [];
    const apexes: ApexView[] = [];
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i]!;
      const ev: EnemyView = {
        id: e.id,
        kind: enemyKindName(e.kind),
        stage: e.stage,
        pos: { x: e.pos.x, y: e.pos.y },
        hp: e.hp,
        max_hp: e.maxHP,
        ...(e.owner !== 0 ? { owner: e.owner } : {}),
      };
      enemies.push(ev);
      if (e.tier > 0) {
        const av: ApexView = {
          id: e.id,
          kind: enemyKindName(e.kind),
          tier: e.tier,
          pos: { x: e.pos.x, y: e.pos.y },
          appears_at: this.rec.apexes[e.apexRec]!.appear_tick,
          present: true,
          hp: e.hp,
          max_hp: e.maxHP,
        };
        apexes.push(av);
      }
    }
    for (let i = 0; i < this.announced.length; i++) {
      const a = this.announced[i]!;
      const hp = this.apexHP(a.kind, a.tier);
      const av: ApexView = {
        id: 0,
        kind: enemyKindName(a.kind),
        tier: a.tier,
        pos: { x: a.pos.x, y: a.pos.y },
        appears_at: a.at,
        present: false,
        hp,
        max_hp: hp,
      };
      apexes.push(av);
    }

    const adventurers: AdventurerView[] = [];
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      const { rng, interval } = this.viewRange(a);
      const av: AdventurerView = {
        id: a.id,
        job: jobName(a.job),
        squad: a.squad,
        stage: a.stage,
        pos: { x: a.pos.x, y: a.pos.y },
        hp: a.hp,
        max_hp: a.maxHP,
        attack: a.attack,
        ...(this.setup.territoryLampTrial
          ? { territory_power_halves: this.territoryPowerAt(a.pos) }
          : {}),
        range: rng,
        interval,
        downed: a.downed,
        ...(a.downed ? { revive_at: a.reviveAt } : {}),
      };
      adventurers.push(av);
    }

    const squadsArr: SquadView[] = [];
    for (let q = 0; q < this.squads.length; q++) {
      const o = this.squads[q]!;
      let members = 0;
      let downed = 0;
      for (let i = 0; i < this.advs.length; i++) {
        if (this.advs[i]!.squad === q + 1) {
          members++;
          if (this.advs[i]!.downed) downed++;
        }
      }
      const ultimate =
        this.ultimateReadyAt === undefined ? undefined : this.ultimateView(q + 1, members);
      squadsArr.push({
        order: orderKindName(o.kind),
        point: { x: o.point.x, y: o.point.y },
        job: jobName(this.setup.squadJob[q]!),
        members,
        deployed: members > 0,
        downed,
        upgrade_cost: this.setup.economyRules === "none" ? 0 : this.upgradeCost(q + 1),
        ...(ultimate !== undefined ? { ultimate } : {}),
        ...(this.abilityTpLevels !== undefined
          ? { ability_upgrades: this.writeAbilityUpgradeViews(q + 1, members, []) }
          : {}),
      });
    }

    const nextDeploySquad =
      this.setup.economyRules === "none" ? 0 : squadsArr.findIndex((s) => !s.deployed) + 1;
    const commandsUsed =
      this.cmdMinute === Math.trunc(this.tickNum / TICKS_PER_MINUTE) ? this.cmdUsed : 0;
    const recCost =
      this.setup.economyRules !== "none" && this.advs.length < recruitNode().limit
        ? recruitCost(this.advs.length, this.tuning.recruit_base_count)
        : 0;

    return {
      tick: this.tickNum,
      stage: this.stage(),
      loot: Math.trunc(this.loot / 100),
      ...(this.setup.economyRules === "none" ? { economy_rules: "none" as const } : {}),
      ...(this.setup.abilityRules === "lineage_passive"
        ? { ability_rules: "lineage_passive" as const }
        : {}),
      guild: { x: this.guild.x, y: this.guild.y },
      guild_durability: this.guildHP,
      ...(this.setup.territoryLampTrial ? { territory_lamps: this.territoryLampViews() } : {}),
      ...(this.setup.territorySiteStrikeTrial ? { site_strikes: this.siteStrikeView() } : {}),
      guild_damage: {
        apex_pressure_per_second: this.setup.territorySiteStrikeTrial
          ? 0
          : apexDrain(this.apexStanding, this.overflowing(), this.tuning),
        apex_loss: this.guildApexLoss,
        intrusion_loss: this.guildIntrusionLoss,
        last_intrusion_tick: this.lastGuildIntrusionTick,
      },
      nests,
      markers,
      enemies,
      adventurers,
      squads: squadsArr,
      ...(this.setup.squadLimit > 0 ? { squad_limit: this.setup.squadLimit } : {}),
      depth: this.depth,
      depth_gauge: Math.trunc(this.gauge / 100),
      depth_need: Math.trunc(this.need() / 100),
      depth_stopped: this.overflowing(),
      nest_ring: this.ring(),
      apexes,
      recruit_cost: recCost,
      next_deploy_squad: nextDeploySquad,
      deploy_cost: nextDeploySquad > 0 ? recCost : 0,
      revive_cost: this.setup.economyRules === "none" ? 0 : this.nodeCost(NODE_REVIVE_IDX, 1),
      commands_used: commandsUsed,
      command_cap: this.tuning.commands_per_min,
      kills: this.kills,
      nests_destroyed: this.destroyed,
    };
  }

  /**
   * viewInto populates a reusable ViewBuffer in place without per-tick
   * allocations (docs/architecture/0002 §3.3). Callers must not retain
   * references to the returned View or its arrays across ticks. Pooled objects
   * retain optional properties (`owner`, `revive_at`) as
   * `undefined` when absent to avoid hidden-class transitions.
   */
  viewInto(buf: ViewBuffer): View {
    const sameSim = buf.lastSim === this;
    if (!sameSim) {
      buf.lastSim = this;
      for (let i = 0; i < buf.enemyPool.length; i++) {
        buf.enemyPool[i]!.id = 0;
      }
    }
    const out = buf.view;
    const nests = out.nests;
    let nestCount = 0;
    for (let i = 0; i < this.nests.length; i++) {
      const n = this.nests[i]!;
      if (n.destroyed) continue;
      let nv = buf.nestPool[nestCount];
      if (nv === undefined) {
        nv = {
          id: 0,
          small: false,
          pos: { x: 0, y: 0 },
          open: false,
          opens_at: 0,
          hp: 0,
          max_hp: 0,
        };
        buf.nestPool[nestCount] = nv;
      }
      nv.id = n.id;
      nv.small = n.small;
      nv.pos.x = n.pos.x;
      nv.pos.y = n.pos.y;
      nv.open = n.open;
      nv.opens_at = n.opensAt;
      nv.hp = n.hp;
      nv.max_hp = n.maxHP;
      if (n.profile !== undefined) {
        nv.composition ??= emptyComposition();
        this.writeNestComposition(nv.composition, n.profile);
      } else if (nv.composition !== undefined) {
        delete nv.composition;
      }
      if (n.renewal !== undefined) {
        nv.stop_reservations_at = n.renewal.stop_reservations_at;
      } else if (nv.stop_reservations_at !== undefined) {
        delete nv.stop_reservations_at;
      }
      nests[nestCount++] = nv;
    }
    nests.length = nestCount;

    const markers = out.markers;
    let markerCount = 0;
    for (let i = 0; i < this.pending.length; i++) {
      const sp = this.pending[i]!;
      if (sp.tick - this.tickNum > this.tuning.window_decide_ahead) continue;
      let mv = buf.markerPool[markerCount];
      if (mv === undefined) {
        mv = { tick: 0, nest: 0, pos: { x: 0, y: 0 }, swarm: false, count: 0 };
        buf.markerPool[markerCount] = mv;
      }
      mv.tick = sp.tick;
      mv.nest = sp.nest;
      mv.pos.x = sp.position.x;
      mv.pos.y = sp.position.y;
      mv.swarm = sp.swarm;
      mv.count = sp.kinds.length;
      if (sp.kindCounts !== undefined) {
        mv.kind_counts ??= { normal: 0, strong: 0, fast: 0 };
        mv.kind_counts.normal = sp.kindCounts.normal;
        mv.kind_counts.strong = sp.kindCounts.strong;
        mv.kind_counts.fast = sp.kindCounts.fast;
        if (sp.kindCounts.ranged === undefined) delete mv.kind_counts.ranged;
        else mv.kind_counts.ranged = sp.kindCounts.ranged;
        mv.weight = sp.weight;
      } else if (mv.kind_counts !== undefined) {
        delete mv.kind_counts;
        delete mv.weight;
      }
      markers[markerCount++] = mv;
    }
    markers.length = markerCount;

    const enemies = out.enemies;
    const enemyPool = buf.enemyPool;
    const ne = this.enemies.length;
    while (enemyPool.length < ne) {
      enemyPool.push({
        id: 0,
        kind: "",
        stage: 0,
        pos: { x: 0, y: 0 },
        hp: 0,
        max_hp: 0,
        owner: undefined,
      });
    }
    const prevEnemyLen = sameSim ? enemies.length : 0;
    const simEnemies = this.enemies;
    for (let i = 0; i < ne; i++) {
      const e = simEnemies[i]!;
      const ev = enemyPool[i]!;
      if (ev.id !== e.id) {
        ev.id = e.id;
        ev.kind = tables.enemies[e.kind]!.name;
        ev.stage = e.stage;
        ev.max_hp = e.maxHP;
        ev.owner = e.owner !== 0 ? e.owner : undefined;
      }
      ev.pos.x = e.pos.x;
      ev.pos.y = e.pos.y;
      ev.hp = e.hp;
      if (i >= prevEnemyLen) {
        enemies[i] = ev;
      }
    }
    enemies.length = ne;
    const apexes = out.apexes;
    let apexCount = 0;
    if (this.apexStanding > 0) {
      for (let i = 0; i < ne; i++) {
        const e = simEnemies[i]!;
        if (e.tier === 0) continue;
        const av = this.apexSlot(buf, apexCount);
        av.id = e.id;
        av.kind = tables.enemies[e.kind]!.name;
        av.tier = e.tier;
        av.pos.x = e.pos.x;
        av.pos.y = e.pos.y;
        av.appears_at = this.rec.apexes[e.apexRec]!.appear_tick;
        av.present = true;
        av.hp = e.hp;
        av.max_hp = e.maxHP;
        apexes[apexCount++] = av;
      }
    }
    for (let i = 0; i < this.announced.length; i++) {
      const a = this.announced[i]!;
      const av = this.apexSlot(buf, apexCount);
      const hp = this.apexHP(a.kind, a.tier);
      av.id = 0;
      av.kind = tables.enemies[a.kind]!.name;
      av.tier = a.tier;
      av.pos.x = a.pos.x;
      av.pos.y = a.pos.y;
      av.appears_at = a.at;
      av.present = false;
      av.hp = hp;
      av.max_hp = hp;
      apexes[apexCount++] = av;
    }
    apexes.length = apexCount;

    const adventurers = out.adventurers;
    const na = this.advs.length;
    const sqMembers0 = this.sqMembersScratch;
    const sqDowned0 = this.sqDownedScratch;
    sqMembers0.fill(0);
    sqDowned0.fill(0);
    for (let i = 0; i < na; i++) {
      const a = this.advs[i]!;
      sqMembers0[a.squad - 1]!++;
      if (a.downed) sqDowned0[a.squad - 1]!++;
      let av = buf.advPool[i];
      if (av === undefined) {
        av = {
          id: 0,
          job: "",
          squad: 0,
          stage: 0,
          pos: { x: 0, y: 0 },
          hp: 0,
          max_hp: 0,
          attack: 0,
          range: 0,
          interval: 0,
          downed: false,
          revive_at: undefined,
        };
        buf.advPool[i] = av;
      }
      av.id = a.id;
      av.job = tables.jobs[a.job]!.name;
      av.squad = a.squad;
      av.stage = a.stage;
      av.pos.x = a.pos.x;
      av.pos.y = a.pos.y;
      av.hp = a.hp;
      av.max_hp = a.maxHP;
      av.attack = a.attack;
      if (this.setup.territoryLampTrial) av.territory_power_halves = this.territoryPowerAt(a.pos);
      else delete av.territory_power_halves;
      av.range = a.viewRng;
      av.interval = a.viewInterval;
      av.downed = a.downed;
      av.revive_at = a.downed ? a.reviveAt : undefined;
      adventurers[i] = av;
    }
    adventurers.length = na;

    const nq = this.squads.length;
    for (let q = out.squads.length; q < nq; q++) {
      out.squads.push({
        order: "move",
        point: { x: 0, y: 0 },
        job: "",
        members: 0,
        deployed: false,
        downed: 0,
        upgrade_cost: 0,
      });
    }
    out.squads.length = nq;
    if (this.setup.squadLimit > 0) {
      out.squad_limit = this.setup.squadLimit;
    } else {
      // Leave the key out, as view() does.
      delete out.squad_limit;
    }
    let nextDeploySquad = 0;
    for (let q = 0; q < nq; q++) {
      const o = this.squads[q]!;
      const sv = out.squads[q]!;
      sv.order = orderKindName(o.kind);
      sv.point.x = o.point.x;
      sv.point.y = o.point.y;
      sv.job = jobName(this.setup.squadJob[q]!);
      sv.members = sqMembers0[q]!;
      sv.deployed = sv.members > 0;
      if (nextDeploySquad === 0 && !sv.deployed) nextDeploySquad = q + 1;
      sv.downed = sqDowned0[q]!;
      sv.upgrade_cost = this.setup.economyRules === "none" ? 0 : this.upgradeCost(q + 1);
      const ultimate =
        this.ultimateReadyAt === undefined ? undefined : this.ultimateView(q + 1, sv.members);
      if (ultimate !== undefined) sv.ultimate = ultimate;
      else if (sv.ultimate !== undefined) delete sv.ultimate;
      if (this.abilityTpLevels !== undefined) {
        sv.ability_upgrades ??= [];
        this.writeAbilityUpgradeViews(q + 1, sv.members, sv.ability_upgrades);
      } else if (sv.ability_upgrades !== undefined) {
        delete sv.ability_upgrades;
      }
    }

    out.tick = this.tickNum;
    out.stage = this.stage();
    out.depth = this.depth;
    out.depth_gauge = Math.trunc(this.gauge / 100);
    out.depth_need = Math.trunc(this.need() / 100);
    out.depth_stopped = this.overflowing();
    out.nest_ring = this.ring();
    out.loot = Math.trunc(this.loot / 100);
    if (this.setup.economyRules === "none") out.economy_rules = "none";
    else delete out.economy_rules;
    if (this.setup.abilityRules === "lineage_passive") out.ability_rules = "lineage_passive";
    else delete out.ability_rules;
    out.guild.x = this.guild.x;
    out.guild.y = this.guild.y;
    out.guild_durability = this.guildHP;
    if (this.setup.territoryLampTrial) out.territory_lamps = this.territoryLampViews();
    else delete out.territory_lamps;
    const damage = (out.guild_damage ??= {
      apex_pressure_per_second: 0,
      apex_loss: 0,
      intrusion_loss: 0,
      last_intrusion_tick: -1,
    });
    damage.apex_pressure_per_second = this.setup.territorySiteStrikeTrial
      ? 0
      : apexDrain(this.apexStanding, this.overflowing(), this.tuning);
    if (this.setup.territorySiteStrikeTrial) out.site_strikes = this.siteStrikeView();
    else delete out.site_strikes;
    damage.apex_loss = this.guildApexLoss;
    damage.intrusion_loss = this.guildIntrusionLoss;
    damage.last_intrusion_tick = this.lastGuildIntrusionTick;
    out.recruit_cost =
      this.setup.economyRules !== "none" && na < recruitNode().limit
        ? recruitCost(na, this.tuning.recruit_base_count)
        : 0;
    out.next_deploy_squad = this.setup.economyRules === "none" ? 0 : nextDeploySquad;
    out.deploy_cost = out.next_deploy_squad > 0 ? out.recruit_cost : 0;
    out.revive_cost = this.setup.economyRules === "none" ? 0 : this.nodeCost(NODE_REVIVE_IDX, 1);
    out.commands_used =
      this.cmdMinute === Math.trunc(this.tickNum / TICKS_PER_MINUTE) ? this.cmdUsed : 0;
    out.command_cap = this.tuning.commands_per_min;
    out.kills = this.kills;
    out.nests_destroyed = this.destroyed;
    return out;
  }

  private apexSlot(buf: ViewBuffer, i: number): MutableApexView {
    let av = buf.apexPool[i];
    if (av === undefined) {
      av = {
        id: 0,
        kind: "",
        tier: 0,
        pos: { x: 0, y: 0 },
        appears_at: 0,
        present: false,
        hp: 0,
        max_hp: 0,
      };
      buf.apexPool[i] = av;
    }
    return av;
  }

  /** Fixed prepared-job choices; use the same current quote as command validation. */
  private writeAbilityUpgradeViews(
    squad: number,
    members: number,
    rows: MutableAbilityUpgradeView[],
  ): MutableAbilityUpgradeView[] {
    const ids = this.setup.abilityOf[this.setup.squadJob[squad - 1]!]!;
    const hasBudget =
      this.cmdMinute !== Math.trunc(this.tickNum / TICKS_PER_MINUTE) ||
      this.cmdUsed < this.tuning.commands_per_min;
    for (const [i, id] of ids.entries()) {
      const ability = tables.abilities[id]!.name;
      const node = abilityUpgradeNode(ability);
      const plan = planAbilityUpgrade(this.setup, this.abilityTpLevels!, members, this.loot, {
        type: CommandType.Buy,
        squad,
        node,
      })!;
      const quote = plan.quote!;
      const reason = plan.reason || (!hasBudget ? RejectReason.CommandCap : "");
      const growth = this.setup.abilityGrowth[id]!;
      const current = growth.effectsByTpLevel[quote.level]!;
      const next = growth.effectsByTpLevel[quote.level + 1];
      const changes =
        next !== undefined &&
        next.some((e, k) => e.amount !== current[k]!.amount || e.radius !== current[k]!.radius);
      const row = rows[i] ?? {
        ability,
        node,
        level: 0,
        cap: 0,
        next_cost: 0,
        ready: false,
        effect_changes: false,
      };
      row.ability = ability;
      row.node = node;
      row.level = quote.level;
      row.cap = quote.cap;
      row.next_cost = quote.nextCost;
      row.ready = reason === "";
      row.effect_changes = changes;
      if (next === undefined) delete row.next_effects;
      else {
        // View data must not alias the simulation's effect definitions. Keep
        // the existing copies in a reused buffer only while their values match.
        const matches = (
          values: readonly Pick<Effect, "kind" | "amount" | "radius">[],
          effects: readonly Effect[],
        ): boolean =>
          values.length === effects.length &&
          effects.every(
            (e, k) =>
              values[k]!.kind === e.kind &&
              values[k]!.amount === e.amount &&
              values[k]!.radius === e.radius,
          );
        if (
          row.next_effects === undefined ||
          !matches(row.next_effects.before, current) ||
          !matches(row.next_effects.after, next)
        ) {
          const copy = (effects: readonly Effect[]) =>
            effects.map(({ kind, amount, radius }) => ({ kind, amount, radius }));
          row.next_effects = { before: copy(current), after: copy(next) };
        }
      }
      if (reason !== "") row.reason = reason;
      else delete row.reason;
      rows[i] = row;
    }
    rows.length = ids.length;
    return rows;
  }

  /** Complete effect row for this squad and equipped ability, never an additive overlay. */
  private abilityEffects(squad: number, ability: number): readonly Effect[] {
    const level = this.abilityTpLevels?.[squad - 1]?.[ability] ?? 0;
    return this.setup.abilityGrowth[ability]!.effectsByTpLevel[level]!;
  }

  private maxAbilityEffects(ability: number): readonly Effect[] {
    const growth = this.setup.abilityGrowth[ability]!;
    return growth.effectsByTpLevel[this.setup.economyRules === "none" ? 0 : growth.tpCap]!;
  }

  private viewRange(a: Adventurer): { rng: number; interval: number } {
    const j = tables.jobs[a.job]!;
    let rng = j.range;
    let quick = 0;
    const jobEffs = j.effects;
    for (let i = 0; i < jobEffs.length; i++) {
      const e = jobEffs[i]!;
      if (e.cond !== Condition.Always) continue;
      if (e.kind === EffectKind.Range) rng += e.amount;
      else if (e.kind === EffectKind.QuickCast) quick += e.amount;
    }
    for (const ab of this.setup.abilityOf[a.job]!) {
      const abEffs = this.abilityEffects(a.squad, ab);
      for (let i = 0; i < abEffs.length; i++) {
        const e = abEffs[i]!;
        if (e.cond !== Condition.Always) continue;
        if (e.kind === EffectKind.Range) rng += e.amount;
        else if (e.kind === EffectKind.QuickCast) quick += e.amount;
      }
    }
    return {
      rng: this.scaled(rng),
      interval: this.attackInterval(j.interval, quick, a.stage),
    };
  }

  private attackInterval(base: number, quick: number, stage: number): number {
    // Legacy quick cast grows with in-run levels. Permanent passives apply
    // the bonus once from the beginning, with the same cap and rounding.
    const factor = this.setup.abilityRules === "lineage_passive" ? 1 : stage - 1;
    const cut = Math.min(quick * factor, this.tuning.quick_cast_cap);
    return Math.max(Math.trunc((base * (100 - cut)) / 100), 1);
  }

  private refreshAdvViewRange(a: Adventurer): void {
    const { rng, interval } = this.viewRange(a);
    a.viewRng = rng;
    a.viewInterval = interval;
  }

  private recordCheckpoint(tick: number): void {
    const len = this.checkpointList.length;
    if (len > 0 && this.checkpointList[len - 1]!.tick === tick) {
      this.checkpointList[len - 1] = { tick, hash: this.stateHashHex() };
      return;
    }
    this.checkpointList.push({ tick, hash: this.stateHashHex() });
  }

  private event1(kind: EventKindValue, v1: number): void {
    fnvInt(this.hash, this.tickNum);
    fnvInt(this.hash, kind);
    fnvInt(this.hash, v1);
    const sink = this.eventSink;
    if (sink !== undefined) {
      sink(this.tickNum, kind, v1, 0, 0);
    }
  }

  private event2(kind: EventKindValue, v1: number, v2: number): void {
    fnvInt(this.hash, this.tickNum);
    fnvInt(this.hash, kind);
    fnvInt(this.hash, v1);
    fnvInt(this.hash, v2);
    const sink = this.eventSink;
    if (sink !== undefined) {
      sink(this.tickNum, kind, v1, v2, 0);
    }
  }

  private event3(kind: EventKindValue, v1: number, v2: number, v3: number): void {
    this.foldEvent3(kind, v1, v2, v3);
    const sink = this.eventSink;
    if (sink !== undefined) {
      sink(this.tickNum, kind, v1, v2, v3);
    }
  }

  /** Folds an event into the hash without telling the sink. */
  private foldEvent3(kind: EventKindValue, v1: number, v2: number, v3: number): void {
    fnvInt(this.hash, this.tickNum);
    fnvInt(this.hash, kind);
    fnvInt(this.hash, v1);
    fnvInt(this.hash, v2);
    fnvInt(this.hash, v3);
  }

  private endRun(tick: number, how: number): void {
    this.overFlag = true;
    this.endTick = tick;
    this.rec.end_tick = tick;
    if (how === END_TIME) {
      // The run is a score attack until 15:00 (#99): standing to the end is the win.
      this.wonFlag = true;
      this.event1(EV_WIN, tick);
      this.recordCheckpoint(tick);
      return;
    }
    this.fellTick = tick;
    this.rec.guild_fell_tick = tick;
    this.event2(EV_FALL, tick, this.guildHP);
    this.recordCheckpoint(tick);
  }

  private validateCommand(c: Command): RejectReasonValue | "" {
    if (
      c.type !== CommandType.Move &&
      c.type !== CommandType.Run &&
      c.type !== CommandType.Buy &&
      c.type !== CommandType.Ultimate
    ) {
      return RejectReason.UnknownType;
    }
    // A squad the setup does not have is unknown too (#121).
    if (!Number.isSafeInteger(c.squad) || c.squad < 1 || c.squad > this.squads.length) {
      return RejectReason.UnknownSquad;
    }
    const members = this.squadSize(c.squad);
    if (c.type === CommandType.Ultimate) {
      if (members === 0) return RejectReason.Undeployed;
      if (c.point !== undefined || c.node !== undefined) return RejectReason.UltimateInvalidPayload;
      return this.ultimatePlan(c.squad, members).reason;
    }
    if (c.type !== CommandType.Buy) {
      if (members === 0) return RejectReason.Undeployed;
      if (c.point === undefined) {
        return RejectReason.MissingPoint;
      }
      if (!onMap(c.point)) {
        return RejectReason.OutsideMap;
      }
      return "";
    }
    if (this.setup.economyRules === "none") return RejectReason.EconomyDisabled;
    if (this.abilityTpLevels !== undefined) {
      const plan = planAbilityUpgrade(this.setup, this.abilityTpLevels, members, this.loot, c);
      if (plan !== undefined) return plan.reason;
    }
    const deploy = c.node === NodeName.Deploy;
    // A deploy uses the recruit content row; it has no independent price table.
    const node = deploy ? NODE_RECRUIT_IDX : nodeIndex(tables, c.node ?? "");
    if (node < 0) {
      return RejectReason.UnknownNode;
    }
    if (deploy) {
      if (members > 0) return RejectReason.AlreadyDeployed;
      for (let q = 1; q < c.squad; q++) {
        if (this.squadSize(q) === 0) return RejectReason.DeployOrder;
      }
    } else if (members === 0) {
      return RejectReason.Undeployed;
    }
    switch (tables.nodes[node]!.kind) {
      case NodeKind.Recruit:
        if (this.advs.length >= recruitNode().limit) {
          return RejectReason.MaxAdventure;
        }
        if (this.setup.squadLimit > 0 && members >= this.setup.squadLimit) {
          return RejectReason.SquadLimit;
        }
        break;
      case NodeKind.Upgrade:
        break;
      case NodeKind.Revive:
        if (this.reviveCandidate(c.squad) < 0) {
          return RejectReason.NoneDowned;
        }
        break;
    }
    if (this.loot < this.nodeCost(node, c.squad) * 100) {
      return RejectReason.NoLoot;
    }
    return "";
  }

  private command(index: number, c: Command): void {
    let reason = this.validateCommand(c);
    const minute = Math.trunc(this.tickNum / TICKS_PER_MINUTE);
    if (reason === "") {
      if (minute !== this.cmdMinute) {
        this.cmdMinute = minute;
        this.cmdUsed = 0;
      }
      if (this.cmdUsed >= this.tuning.commands_per_min) {
        reason = RejectReason.CommandCap;
      }
    }
    if (reason !== "") {
      const rej: Rejection = {
        tick: this.tickNum,
        index,
        type: c.type,
        ...(c.node !== undefined && (c.type === CommandType.Ultimate || c.node !== "")
          ? { node: c.node }
          : {}),
        reason,
      };
      this.rec.rejected.push(rej);
      fnvString(this.hash, reason);
      this.event1(EV_REJECT, index);
      return;
    }
    this.cmdUsed++;
    this.rec.commands_accepted++;
    const q = c.squad - 1;
    if (c.type === CommandType.Move || c.type === CommandType.Run) {
      const kind = c.type === CommandType.Run ? OrderKind.Run : OrderKind.Move;
      // A point in blocked ground moves to the nearest open cell (§3.5).
      const point = this.terrain.nearestOpen(c.point!);
      this.squads[q] = { kind, point: { x: point.x, y: point.y } };
      this.squadRoute[q] = this.terrain.flat
        ? null
        : this.terrain.fieldTo(point.x, point.y, this.squadCells(c.squad));
      this.orderTick[q] = this.tickNum;
      for (let i = 0; i < this.advs.length; i++) {
        if (this.advs[i]!.squad === c.squad) {
          this.advs[i]!.arrived = false;
        }
      }
    } else if (c.type === CommandType.Buy) {
      if (this.abilityTpLevels !== undefined && abilityUpgradeIndex(c.node) !== undefined) {
        this.buyAbilityUpgrade(c);
      } else {
        this.buy(
          c.node === NodeName.Deploy ? NODE_RECRUIT_IDX : nodeIndex(tables, c.node ?? ""),
          c,
        );
      }
    } else if (c.type === CommandType.Ultimate) {
      this.castUltimate(c.squad);
    }
    this.event2(EV_COMMAND, index, c.squad);
  }

  private territoryPowerAt(pos: Vec): number {
    return this.setup.territoryLampTrial
      ? territoryPower(this.territoryLamps, pos, this.tickNum)
      : 2;
  }

  private territoryLampViews() {
    return this.territoryLamps.map((lamp) => ({
      id: lamp.id,
      pos: { ...lamp.pos },
      hp: lamp.hp,
      max_hp: lamp.maxHP,
      radius: this.tickNum >= lamp.activeAt ? territoryRadius(lamp) : 0,
    }));
  }

  private ultimateDef(squad: number): UltimateDef | undefined {
    const job = this.setup.squadJob[squad - 1]!;
    return this.setup.ultimateDefinitions[job];
  }

  private ultimatePlan(squad: number, members: number): UltimatePlan {
    const def = this.ultimateDef(squad);
    const until = this.ultimateReadyAt?.[squad - 1] ?? -1;
    const remaining = until < 0 ? ULTIMATE_CD_TICKS : Math.max(0, until - this.tickNum);
    const targets: UltimateTarget[] = [];
    if (members === 0) return { reason: RejectReason.Undeployed, remaining, targets };
    if (def === undefined) return { reason: RejectReason.UltimateLocked, remaining, targets };
    if (remaining > 0) return { reason: RejectReason.UltimateCooldown, remaining, targets };

    // Exact current positions and living/eligible members, not the attack-phase
    // caches: earlier commands in this same tick may have moved the order,
    // recruited, upgraded, revived, killed, or healed.
    const job = this.setup.squadJob[squad - 1]!;
    const casters = this.advs.filter(
      (a) => a.squad === squad && a.job === job && !a.downed && this.fights(a),
    );
    if (casters.length === 0) return { reason: RejectReason.UltimateNoCaster, remaining, targets };
    const radius = Math.max(1, this.scaled(def.radius));
    const limit = (radius + 1) * (radius + 1);
    // Cheap exact broad phase for ready squads. Its bounds come from the
    // current casters, not a potentially stale combat grid; the per-caster
    // circle below still decides reach for dispersed formations.
    let minX = casters[0]!.pos.x,
      maxX = minX;
    let minY = casters[0]!.pos.y,
      maxY = minY;
    for (const a of casters) {
      minX = Math.min(minX, a.pos.x);
      maxX = Math.max(maxX, a.pos.x);
      minY = Math.min(minY, a.pos.y);
      maxY = Math.max(maxY, a.pos.y);
    }
    minX -= radius;
    maxX += radius;
    minY -= radius;
    maxY += radius;
    const consider = (
      kind: UltimateTargetKind,
      target: UltimateTarget["target"],
      priority: number,
      rank: number,
      maximum: number,
    ): void => {
      const { x, y } = target.pos;
      if (x < minX || x > maxX || y < minY || y > maxY) return;
      let d2 = limit;
      let sum = 0;
      for (const caster of casters) {
        const d = dist2(caster.pos, target.pos);
        if (d >= limit) continue;
        d2 = Math.min(d2, d);
        sum += territoryScale(caster.attack, this.territoryPowerAt(caster.pos), 2);
      }
      if (d2 === limit) return;
      // Split the percent product to avoid unsafe intermediate integers at
      // the upper tuning bounds. One truncation on the total, not per caster.
      const whole = Math.trunc(sum / 100);
      const amount = Math.min(maximum, whole * def.pct + Math.trunc(((sum % 100) * def.pct) / 100));
      if (amount <= 0) return;
      if (targets.length === def.cap) {
        const last = targets[targets.length - 1]!;
        // No allocation for candidates outside the bounded top list.
        const cmp =
          priority - last.priority ||
          last.rank - rank ||
          d2 - last.d2 ||
          kind - last.kind ||
          target.id - last.target.id;
        if (cmp >= 0) return;
      }
      const candidate: UltimateTarget = { kind, target, priority, rank, d2, amount };
      let at = targets.length;
      while (at > 0 && compareUltimateTarget(candidate, targets[at - 1]!) < 0) at--;
      targets.splice(at, 0, candidate);
      if (targets.length > def.cap) targets.pop();
    };
    if (def.kind === "heal") {
      for (const a of this.advs) {
        const missing = a.maxHP - a.hp;
        if (!a.downed && missing > 0) consider(EV_ULTIMATE_HEAL, a, 0, missing, missing);
      }
    } else {
      for (const e of this.enemies) {
        if (e.hp <= 0) continue;
        const priority = def.kind === "snipe" ? (e.tier > 0 ? 0 : 2) : 0;
        const rank = def.kind === "snipe" ? e.maxHP : 0;
        consider(EV_ULTIMATE_HIT, e, priority, rank, e.hp);
      }
      if (def.kind === "snipe") {
        for (const n of this.nests) {
          if (n.open && !n.destroyed && n.hp > 0) consider(EV_ULTIMATE_HIT_NEST, n, 1, 0, n.hp);
        }
      }
    }
    return {
      reason: targets.length === 0 ? RejectReason.UltimateNoTarget : "",
      remaining,
      targets,
    };
  }

  private ultimateView(squad: number, members: number): UltimateView | undefined {
    if (this.ultimateDef(squad) === undefined) return undefined;
    const plan = this.ultimatePlan(squad, members);
    const cap =
      this.cmdMinute === Math.trunc(this.tickNum / TICKS_PER_MINUTE) &&
      this.cmdUsed >= this.tuning.commands_per_min;
    const reason = plan.reason || (cap ? RejectReason.CommandCap : "");
    return {
      job: jobName(this.setup.squadJob[squad - 1]!),
      remaining_ticks: plan.remaining,
      ready: reason === "",
      ...(reason !== "" ? { reason } : {}),
      target_count: plan.targets.length,
      effective_total: plan.targets.reduce((sum, t) => sum + t.amount, 0),
    };
  }

  private castUltimate(squad: number): void {
    // Re-evaluate against the same committed state as validation (only the
    // shared command counter changed), so no mutable plan survives a command.
    const { targets } = this.ultimatePlan(squad, this.squadSize(squad));
    const job = this.setup.squadJob[squad - 1]!;
    this.ultimateReadyAt![squad - 1] = this.tickNum + ULTIMATE_CD_TICKS;
    this.rec.ultimates ??= [];
    const effective = targets.reduce((sum, t) => sum + t.amount, 0);
    this.rec.ultimates.push({
      tick: this.tickNum,
      squad,
      job: jobName(job),
      target_count: targets.length,
      effective_total: effective,
    });
    // Commit the actual effect to the replay hash irrespective of the optional
    // presentation sink. It does not use the sink or presentation state.
    fnvString(this.hash, "ultimate");
    fnvInt(this.hash, this.tickNum);
    fnvInt(this.hash, squad);
    fnvInt(this.hash, job);
    fnvInt(this.hash, targets.length);
    const sink = this.eventSink;
    if (sink !== undefined) sink(this.tickNum, EV_ULTIMATE, squad, job, targets.length);
    let deadEnemy = false;
    for (const t of targets) {
      const v = t.target;
      if (t.kind === EV_ULTIMATE_HEAL) v.hp += t.amount;
      else v.hp -= t.amount;
      if (t.kind === EV_ULTIMATE_HIT && v.hp === 0) deadEnemy = true;
      fnvInt(this.hash, t.kind);
      fnvInt(this.hash, v.id);
      fnvInt(this.hash, t.amount);
      if (sink !== undefined) sink(this.tickNum, t.kind, squad, v.id, t.amount);
    }
    // Reuse canonical kill/credit and nest destruction paths, not attack(),
    // its hit/burst bookkeeping, or its cached grid. Later commands and the
    // normal movement/attack phase see the actual remaining entities.
    if (deadEnemy) this.removeDead();
    for (const t of targets) {
      if (t.kind === EV_ULTIMATE_HIT_NEST && t.target.hp === 0)
        this.destroyNest(this.nestByID(t.target.id)!);
    }
  }

  /** Preserve all existing spend row order. Deploy precedes new ability-ID rows,
   * which are inserted in content order rather than first purchase order. */
  private recordSpend(node: string, cost: number): void {
    const rows = this.rec.loot_spent;
    let sp = rows.find((row) => row.node === node);
    if (sp === undefined) {
      sp = { node, count: 0, loot_centi: 0 };
      const ability = abilityUpgradeIndex(node);
      const i =
        node === NodeName.Deploy
          ? tables.nodes.length
          : rows.findIndex((row) => {
              const other = abilityUpgradeIndex(row.node);
              return ability !== undefined && other !== undefined && other > ability;
            });
      rows.splice(i < 0 ? rows.length : i, 0, sp);
    }
    sp.count++;
    sp.loot_centi += cost;
  }

  private buyAbilityUpgrade(c: Command): void {
    // Re-read the current quote, including previous commands in this tick.
    const levels = this.abilityTpLevels!;
    const plan = planAbilityUpgrade(this.setup, levels, this.squadSize(c.squad), this.loot, c);
    if (plan?.reason !== "" || plan.quote === undefined) {
      throw new Error("core: invalid accepted ability upgrade");
    }
    const quote = plan.quote;
    const level = quote.level + 1;
    const cost = quote.nextCost * 100;
    levels[c.squad - 1]![quote.ability] = level;
    this.abilityTpBought = true;
    this.loot -= cost;
    this.recordSpend(quote.node, cost);
    // The movement/stats phase uses this row. Refresh cached public range/interval.
    for (const a of this.advs) {
      if (a.squad === c.squad) this.refreshAdvViewRange(a);
    }
    fnvString(this.hash, "ability_upgrade");
    fnvInt(this.hash, c.squad);
    fnvInt(this.hash, quote.ability);
    fnvInt(this.hash, level);
    fnvInt(this.hash, cost);
  }

  private buy(node: number, c: Command): void {
    const cost = this.nodeCost(node, c.squad) * 100;
    this.loot -= cost;
    this.recordSpend(c.node === NodeName.Deploy ? NodeName.Deploy : tables.nodes[node]!.name, cost);
    switch (tables.nodes[node]!.kind) {
      case NodeKind.Recruit:
        this.addAdventurer(c.squad, this.setup.squadJob[c.squad - 1]!);
        break;
      case NodeKind.Upgrade:
        for (let i = 0; i < this.advs.length; i++) {
          const a = this.advs[i]!;
          if (a.squad !== c.squad) continue;
          const oldHP = a.maxHP;
          a.stage++;
          const st = adventurerStats(
            a.job,
            a.stage,
            this.tuning,
            this.upgradeGrowth,
            this.setup.jobBaseStats[a.job]!,
          );
          a.maxHP = st.hp;
          a.attack = st.attack;
          this.refreshAdvViewRange(a);
          if (!a.downed) {
            a.hp += a.maxHP - oldHP;
          }
        }
        break;
      case NodeKind.Revive: {
        const a = this.advs[this.reviveCandidate(c.squad)]!;
        a.downed = false;
        a.hp = a.maxHP;
        a.cooldown = 0;
        a.healCD = 0;
        a.arrived = false;
        a.reviveAt = 0;
        this.revivals++;
        // It gets up where it fell, maybe right beside enemies that took it for gone.
        for (let i = 0; i < this.enemies.length; i++) this.enemies[i]!.stride = 0;
        this.enemyGridStale = true;
        this.event2(EV_REVIVE, a.id, 1);
        break;
      }
    }
  }

  private nodeCost(node: number, squad: number): number {
    const n = tables.nodes[node]!;
    switch (n.kind) {
      case NodeKind.Recruit:
        return recruitCost(this.advs.length, this.tuning.recruit_base_count);
      case NodeKind.Upgrade: {
        let c = 0;
        let count = 0;
        for (let i = 0; i < this.advs.length; i++) {
          if (this.advs[i]!.squad === squad) {
            const st = this.advs[i]!.stage;
            const step = Math.trunc((st * (st + 1)) / 2) * n.cost;
            c += Math.trunc((step * growthAt(this.upgradeCostGrowth, st)) / 1000);
            count++;
          }
        }
        if (count > 0) {
          // Splitting the party into small squads must not make upgrades cheap
          // (#51), but a squad is never charged for more members than the
          // setup's per-squad limit lets it hold (#194).
          let minCount = Math.trunc((this.advs.length + 1) / 2);
          if (this.setup.squadLimit > 0) {
            minCount = Math.min(minCount, this.setup.squadLimit);
          }
          // The average member's price, once for the first member and at
          // upgrade_member_cost_percent for each of the others (#144).
          const others = Math.max(count, minCount) - 1;
          const percent = 100 + others * this.tuning.upgrade_member_cost_percent;
          c = Math.trunc((c * percent + 100 * count - 1) / (100 * count));
        }
        return c;
      }
      case NodeKind.Revive:
        return reviveCost(this.advs.length, this.revivals, this.tuning.recruit_base_count);
    }
    return 0;
  }

  private upgradeCost(squad: number): number {
    return this.nodeCost(NODE_UPGRADE_IDX, squad);
  }

  private reviveCandidate(squad: number): number {
    let best = -1;
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      if (a.squad === squad && a.downed && (best < 0 || a.reviveAt < this.advs[best]!.reviveAt)) {
        best = i;
      }
    }
    return best;
  }

  private squadSize(squad: number): number {
    let n = 0;
    for (let i = 0; i < this.advs.length; i++) {
      if (this.advs[i]!.squad === squad) n++;
    }
    return n;
  }

  /** The upgrade stage a new member of the squad starts at (recruit_stage_percent, #144). */
  private recruitStage(squad: number): number {
    let top = 1;
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      if (a.squad === squad) {
        top = Math.max(top, a.stage);
      }
    }
    return Math.max(1, Math.trunc((top * this.tuning.recruit_stage_percent) / 100));
  }

  private addAdventurer(squad: number, job: number): void {
    this.nextAdvID++;
    const stage = this.recruitStage(squad);
    const st = adventurerStats(
      job,
      stage,
      this.tuning,
      this.upgradeGrowth,
      this.setup.jobBaseStats[job]!,
    );
    const adv: Adventurer = {
      id: this.nextAdvID,
      job,
      squad,
      stage,
      pos: { x: this.guild.x, y: this.guild.y },
      hp: st.hp,
      maxHP: st.hp,
      attack: st.attack,
      cooldown: 0,
      healCD: 0,
      downed: false,
      reviveAt: 0,
      arrived: false,
      viewRng: 0,
      viewInterval: 0,
    };
    this.refreshAdvViewRange(adv);
    this.advs.push(adv);
    if (
      this.ultimateReadyAt !== undefined &&
      this.ultimateReadyAt[squad - 1] === -1 &&
      this.ultimateDef(squad) !== undefined
    ) {
      this.ultimateReadyAt[squad - 1] = this.tickNum + ULTIMATE_CD_TICKS;
    }
    this.event3(EV_RECRUIT, this.nextAdvID, squad, job);
  }

  private nestByID(id: number): Nest | undefined {
    if (id < 1 || id > this.nests.length) {
      return undefined;
    }
    return this.nests[id - 1];
  }

  private newNest(small: boolean, initial = false): Nest {
    const ring = this.ring();
    const r = small ? this.tuning.small_nest_radius : ring;
    const others = this.nests.filter((o) => !o.destroyed).map((o) => o.pos);
    const gap = nestGap(r, this.tuning);
    const pos = this.terrain.placeAt(this.guild, r, gap, others, this.rngPlace);
    const angle = bearing(this.guild, pos);
    this.nextNestID++;
    const nn: Nest = {
      id: this.nextNestID,
      small,
      angle,
      ring,
      pos,
      open: false,
      opensAt: this.tickNum + this.tuning.nest_forecast_ticks,
      destroyed: false,
      hp: 0,
      maxHP: 0,
      detourWay: [null, null],
      detourField: [null, null],
    };
    if (this.rngProfile !== undefined) {
      nn.profile = chooseProfile(
        this.rngProfile,
        nn.id,
        small,
        initial,
        this.nests[1]?.profile,
        this.setup.strongAllowed,
        this.setup.fastAllowed,
      );
    }
    this.nests.push(nn);
    this.event2(EV_NEST_FORECAST, nn.id, angle);
    return nn;
  }

  private openNest(n: Nest): void {
    n.open = true;
    n.opensAt = this.tickNum;
    if (n.small) {
      n.maxHP = this.tuning.small_nest_hp;
    } else {
      n.maxHP = Math.trunc((this.tuning.nest_base_hp * this.statMult[this.stage()]!) / 1000);
    }
    n.hp = n.maxHP;
    this.event2(EV_NEST_OPEN, n.id, n.maxHP);
  }

  /** Enemy stage of everything spawned now: depth - 1 (#99). */
  private stage(): number {
    const st = this.depth - 1;
    return st > MAX_DEPTH ? MAX_DEPTH : st;
  }

  /** How many times the ring of nests has widened; it never goes back (#312). */
  private ringSteps(): number {
    return ringSteps(this.depth, this.tuning);
  }

  /** The walk to the guild from a nest announced now. */
  private ring(): number {
    return nestRing(this.ringSteps(), this.tuning);
  }

  private need(): number {
    return this.depthTab.need[tableIndex(this.depth)]!;
  }

  private overflowing(): boolean {
    return apexOverflowing(this.apexStanding, this.announced.length, this.tuning);
  }

  /** Adds depth gauge points unless the map is full of Hikui. */
  private gain(points: number): void {
    if (points <= 0 || this.overflowing()) return;
    this.gauge += points;
  }

  private apexHP(kind: number, tier: number): number {
    return Math.max(1, atTier(this.depthTab, tier, tables.enemies[kind]!.hp));
  }

  private updateDepth(): void {
    if (this.tickNum > 0 && this.tickNum % TICKS_PER_SECOND === 0) {
      this.gain(this.tuning.depth_per_second);
    }
    while (!this.overflowing() && this.gauge >= this.need()) {
      this.gauge -= this.need();
      this.depth++;
      this.rec.depth_ticks.push(this.tickNum);
      this.event1(EV_DEPTH, this.depth);
      if (!this.setup.noBoss && (this.depth - 1) % this.tuning.apex_depth_interval === 0) {
        this.announceApex(this.depth, this.tuning.apex_forecast_ticks);
      }
    }
    this.appearApexes();
  }

  private announceApex(tier: number, ahead: number): void {
    // One that walks about keeps the place it came to.
    const others = [
      ...this.enemies.filter((e) => e.tier > 0).map((e) => e.home),
      ...this.announced.map((a) => a.pos),
    ];
    const pos = this.terrain.placeAt(
      this.guild,
      apexWalk(this.ring(), this.tuning),
      this.tuning.apex_min_gap,
      others,
      this.rngBoss,
    );
    const kinds = this.setup.apexKinds;
    // Ordinary permanent progression does not unlock stronger enemies via
    // purchases. On the first announced depth only the fortress is possible;
    // the second and third add the existing heavy and boss to the random pool.
    // The old selected-kind trials and legacy TP runs keep their uniform pool.
    const kindCount =
      this.setup.economyRules === "none" &&
      this.setup.abilityRules === "lineage_passive" &&
      kinds.length === 3
        ? Math.min(
            kinds.length,
            Math.max(1, Math.trunc((tier - 1) / this.tuning.apex_depth_interval)),
          )
        : kinds.length;
    const kind = kinds[this.rngMid.intn(kindCount)]!;
    const rec: ApexRecord = {
      tier,
      kind: enemyKindName(kind),
      forecast_tick: this.tickNum,
      appear_tick: -1,
      kill_tick: -1,
    };
    this.rec.apexes.push(rec);
    this.announced.push({
      at: this.tickNum + ahead,
      tier,
      kind,
      pos,
      rec: this.rec.apexes.length - 1,
    });
    this.event3(EV_APEX_FORECAST, pos.x, pos.y, tier);
  }

  private appearApexes(): void {
    let write = 0;
    const n = this.announced.length;
    for (let i = 0; i < n; i++) {
      const a = this.announced[i]!;
      if (a.at > this.tickNum) {
        this.announced[write++] = a;
        continue;
      }
      // A Hikui's HP grows by tier; its attack stays the row's value, and its escorts
      // take the current stage like every other spawn.
      const idx = this.addEnemy(a.kind, 0, a.pos);
      const e = this.enemies[idx]!;
      e.hp = this.apexHP(a.kind, a.tier);
      e.maxHP = e.hp;
      e.tier = a.tier;
      e.apexRec = a.rec;
      this.apexStanding++;
      this.rec.apexes[a.rec]!.appear_tick = this.tickNum;
    }
    this.announced.length = write;
  }

  private siteStrikeView() {
    return {
      guild_hits: this.siteGuildHits,
      lamp_hits: this.siteLampHits,
      lamp_loss: this.siteLampLoss,
      extinguished: this.siteExtinguished,
      last_hit_tick: this.siteLastHit,
    };
  }

  /** #583: one active site per surviving Hikui per second. The timing and seeded
   * target stream do not consume its ordinary combat cooldown or spawn draws. */
  private siteStrike(): void {
    if (this.apexStanding === 0 || this.guildHP <= 0) return;
    const damage = 4 * apexDrain(1, this.overflowing(), this.tuning);
    if (damage === 0) return;
    // Enemy array is in ascending creation-id order (stable removal).
    // Gather/sort live lamps only if this tick has a ready attacker.
    let lamps: TerritoryLamp[] | undefined;
    for (const e of this.enemies) {
      if (e.tier === 0 || e.hp <= 0) continue;
      const elapsed = this.tickNum - this.rec.apexes[e.apexRec]!.appear_tick;
      if (elapsed < TICKS_PER_SECOND || elapsed % TICKS_PER_SECOND !== 0) continue;
      lamps ??= this.territoryLamps
        .filter((l) => l.hp > 0 && this.tickNum >= l.activeAt)
        .sort((a, b) => a.id - b.id);
      // Category draw then uniform target within category; adding more lamps
      // does not make the guild immune. No lamp means a certain guild attack.
      let lamp: TerritoryLamp | undefined;
      if (lamps.length > 0) {
        this.siteDraws++;
        if (this.rngSite!.intn(4) !== 0) {
          this.siteDraws++;
          const i = this.rngSite!.intn(lamps.length);
          lamp = lamps[i]!;
          if (lamp.hp <= damage) lamps.splice(i, 1);
        }
      }
      this.siteLastHit = this.tickNum;
      if (lamp !== undefined) {
        const effective = Math.min(lamp.hp, damage);
        lamp.hp -= effective;
        this.siteLampHits++;
        this.siteLampLoss += effective;
        if (lamp.hp === 0) this.siteExtinguished++;
        this.event3(EV_SITE_STRIKE, e.id, lamp.id, effective);
      } else {
        const effective = Math.min(
          this.guildHP,
          this.setup.territorySiteStrikeGuildNormalized ? Math.trunc(damage / 4) : damage,
        );
        this.guildHP -= effective;
        this.guildApexLoss += effective;
        this.siteGuildHits++;
        this.event3(EV_SITE_STRIKE, e.id, 0, effective);
        if (this.guildHP === 0) break;
      }
    }
  }

  /** Standing Hikui drain the guild once a second, more while the map overflows. */
  private apexPressure(): void {
    if (this.apexStanding === 0 || this.tickNum % TICKS_PER_SECOND !== 0) return;
    const damage = apexDrain(this.apexStanding, this.overflowing(), this.tuning);
    this.guildApexLoss += Math.min(Math.max(0, this.guildHP), damage);
    this.guildHP -= damage;
  }

  private addEnemy(kind: number, stage: number, pos: Vec, weight = 1000): number {
    const d = tables.enemies[kind]!;
    let hp = d.hp;
    let atk = d.attack;
    let st = stage;
    if (d.scales) {
      const mult = this.statMult[st]!;
      hp = Math.trunc((hp * mult) / 1000);
      atk = Math.trunc((atk * mult) / 1000);
    } else {
      st = 0;
    }
    if (weight !== 1000) {
      // Stands for weight/1000 enemies (#116): as strong as they would be together.
      hp = Math.max(1, Math.trunc((hp * weight) / 1000));
      atk = Math.trunc((atk * weight) / 1000);
    }
    this.nextEnemyID++;
    const enemy: Enemy = {
      id: this.nextEnemyID,
      kind,
      stage: st,
      nest: 0,
      pos: { x: pos.x, y: pos.y },
      hp,
      maxHP: hp,
      attack: atk,
      cooldown: 0,
      detour: false,
      waypoint: { x: 0, y: 0 },
      wayField: null,
      owner: 0,
      home: { x: pos.x, y: pos.y },
      leash: 0,
      leg: 0,
      slowUntil: 0,
      slowPct: 0,
      nextEscort: this.tickNum,
      guildContact: false,
      tier: 0,
      apexRec: -1,
      weight,
      stride: 0,
      stepX: 0,
      stepY: 0,
    };
    this.enemies.push(enemy);
    this.enemyGridStale = true;
    if (d.escortCount > 0) {
      this.escortSpawners.push(enemy);
    }
    this.rec.spawned++;
    this.event2(EV_SPAWN, this.nextEnemyID, (kind << 8) | st);
    return this.enemies.length - 1;
  }

  /** #500: serially announce one old inner origin on a widening; coalesce jumps while waiting. */
  private updateFrontRenewal(): void {
    const steps = this.ringSteps();
    const widened = steps > this.frontRenewalStep;
    this.frontRenewalStep = steps;
    const waiting = this.renewingNest;
    if (waiting !== undefined) {
      if (
        this.tickNum >= waiting.renewal!.stop_reservations_at &&
        !this.pending.some((p) => p.nest === waiting.id)
      ) {
        // A natural end never calls credit/destroyNest. Existing enemies keep
        // the origin and the detour data. The ordinary replenishment below
        // announces the replacement at the current ring.
        waiting.destroyed = true;
        waiting.open = false;
        waiting.hp = 0;
        this.finishFrontRenewal(waiting, "natural");
        this.event1(EV_NEST_RETIRE, waiting.id);
      }
      return;
    }
    if (!widened) return;
    const chosen = this.nests.find(
      (n) => !n.destroyed && n.open && (n.small || n.ring < this.ring()),
    );
    if (chosen === undefined) return;
    const notice: NestRenewalRecord = {
      nest: chosen.id,
      notice_tick: this.tickNum,
      stop_reservations_at: this.tickNum + TICKS_PER_MINUTE,
    };
    chosen.renewal = notice;
    this.renewingNest = chosen;
    this.rec.nest_renewals!.push(notice);
    this.event2(EV_NEST_RENEWAL_NOTICE, chosen.id, notice.stop_reservations_at);
  }

  private finishFrontRenewal(n: Nest, kind: "natural" | "destroyed"): void {
    if (this.renewingNest !== n) return;
    n.renewal!.end_tick = this.tickNum;
    n.renewal!.end_kind = kind;
    this.renewingNest = undefined;
  }

  private updateNests(): void {
    if (this.setup.frontRenewalTrial) this.updateFrontRenewal();
    let live = 0;
    for (let i = 0; i < this.nests.length; i++) {
      const n = this.nests[i]!;
      if (n.destroyed) continue;
      live++;
      if (!n.open && n.opensAt === this.tickNum) {
        this.openNest(n);
      }
    }
    const target = openNests(this.ringSteps(), this.tuning);
    while (live < target) {
      this.newNest(false);
      live++;
    }
  }

  private decideWindow(): void {
    if (this.tickNum !== this.nextWindow - this.tuning.window_decide_ahead) {
      return;
    }
    const start = this.nextWindow;
    const length = this.windowLen;
    this.nextWindow += length;
    if (start >= RUN_TICKS) {
      return;
    }
    const minute = Math.trunc(start / TICKS_PER_MINUTE);
    let amount = Math.trunc((this.tuning.spawn_per_window * this.spawnMult[minute]!) / 1000);
    amount = Math.trunc((amount * (100 + this.tuning.count_esc_percent * this.countEsc)) / 100);
    amount = Math.trunc(
      (amount * (100 + this.tuning.spawn_depth_step_percent * this.stage())) / 100,
    );
    this.carry += amount;

    const open: number[] = [];
    for (let i = 0; i < this.nests.length; i++) {
      const n = this.nests[i]!;
      if (n.open && !n.destroyed) {
        open.push(n.id);
      }
    }
    if (open.length === 0) {
      this.rec.spawn_windows_without_nest++;
      return;
    }
    let total = Math.trunc(this.carry / 1000);
    this.carry = this.carry % 1000;
    // max_enemies (#116): spawn only what fits next to the enemies standing and
    // still to come. The ones that spawn stand for the rest of this window, up
    // to max_enemy_weight_percent each, so strength grows a step at a time;
    // whatever is left over, or a window with no room at all, is not spawned
    // and is not carried on, so held-back enemies never pile up on one enemy.
    let weight = 1000;
    const room = this.tuning.max_enemies - this.normalEnemiesStandingOrDue();
    if (total > room) {
      this.capped += total - Math.max(room, 0);
      if (room <= 0) {
        total = 0;
      } else {
        weight = Math.min(
          Math.trunc((total * 1000) / room),
          this.tuning.max_enemy_weight_percent * 10,
        );
        total = room;
      }
    }
    const firstNonempty = this.rec.spawn_decided === 0;
    if (!this.setup.frontRenewalTrial) {
      this.rec.spawn_decided += total;
      this.event2(EV_WINDOW, start, total);
    }
    const phaseBefore = this.compositionPhase;

    const counts = new Int32Array(open.length);
    if (this.rngMix !== undefined && total > 0) {
      this.compositionPhase =
        this.setup.nestCompositionRules === "profiled"
          ? advanceNormalPhase(
              this.compositionPhase,
              start,
              this.depth,
              this.destroyed + this.apexKills,
              firstNonempty,
            )
          : advancePhase(
              this.compositionPhase,
              this.depth,
              this.destroyed + this.apexKills,
              this.setup.rangedAllowed,
              this.exposedRangedPhase,
            );
      const cumulative = new Int32Array(open.length);
      let sum = 0;
      for (let i = 0; i < open.length; i++) {
        sum += profileWeight(this.nestByID(open[i]!)!.profile!);
        cumulative[i] = sum;
      }
      for (let i = 0; i < total; i++) {
        const draw = this.rngMix.intn(sum);
        let idx = 0;
        while (draw >= cumulative[idx]!) idx++;
        counts[idx] = counts[idx]! + 1;
      }
    } else {
      for (let i = 0; i < total; i++) {
        const idx = this.rngSpawn.intn(open.length);
        counts[idx] = counts[idx]! + 1;
      }
    }
    if (this.setup.frontRenewalTrial) {
      // Draw exactly as before, then redistribute only the allocation of the
      // draining origin in stable ID order. Weight and global cap are unchanged.
      const waiting = this.renewingNest;
      if (waiting !== undefined && this.tickNum >= waiting.renewal!.stop_reservations_at) {
        const i = open.indexOf(waiting.id);
        if (i >= 0) {
          const overflow = counts[i]!;
          counts[i] = 0;
          const recipients = open.length - 1;
          if (recipients === 0) {
            // Do not carry into a later burst. No new wave was scheduled.
            total -= overflow;
            this.rec.spawn_renewal_dropped! += overflow;
          } else {
            let extra = overflow % recipients;
            const share = Math.trunc(overflow / recipients);
            for (let j = 0; j < open.length; j++) {
              if (j === i) continue;
              counts[j] = counts[j]! + share + (extra > 0 ? 1 : 0);
              if (extra > 0) extra--;
            }
          }
        }
      }
      if (total === 0) this.compositionPhase = phaseBefore;
      this.rec.spawn_decided += total;
      this.event2(EV_WINDOW, start, total);
    }
    // #547: latch only when a new, nonempty reservation is decided, never
    // change already booked waves or advance the ordinary composition phase.
    if (
      this.setup.rangedStandoffTrial !== undefined &&
      total > 0 &&
      this.rngMix !== undefined &&
      this.depth >= 4
    )
      this.earlyRangedActive = true;
    const swarmPct = bandPercent(start, 20, 40, 60);
    const detourPct = bandPercent(start, 10, 25, 25);
    const newSpawns: { spawn: Spawn; order: number }[] = [];
    for (let i = 0; i < open.length; i++) {
      const k = counts[i]!;
      if (k === 0) continue;
      const nn = this.nestByID(open[i]!)!;
      const swarm =
        (this.rngMix !== undefined
          ? this.rngMix.percent(profileSwarm(nn.profile!))
          : this.rngSpawn.percent(swarmPct)) && k >= this.tuning.swarm_min;
      if (swarm) {
        const groups = Math.trunc((k + this.tuning.swarm_max - 1) / this.tuning.swarm_max);
        for (let g = 0; g < groups; g++) {
          let size = Math.trunc(k / groups);
          if (g < k % groups) {
            size++;
          }
          newSpawns.push({
            spawn: this.newSpawn(nn, start, true, size, detourPct, weight),
            order: newSpawns.length,
          });
        }
      } else {
        for (let s = 0; s < k; s++) {
          const t = start + this.rngSpawn.intn(length);
          newSpawns.push({
            spawn: this.newSpawn(nn, t, false, 1, detourPct, weight),
            order: newSpawns.length,
          });
        }
      }
    }
    // Strict total order: never reports two distinct spawns as equal (rule 02 §2).
    newSpawns.sort((a, b) => a.spawn.tick - b.spawn.tick || a.order - b.order);
    for (let i = 0; i < newSpawns.length; i++) {
      this.pending.push(newSpawns[i]!.spawn);
    }
  }

  /** Ordinary (non-Hikui) enemies standing plus those already decided but not yet spawned. */
  private normalEnemiesStandingOrDue(): number {
    let n = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i]!.tier === 0) {
        n++;
      }
    }
    for (let i = 0; i < this.pending.length; i++) {
      n += this.pending[i]!.kinds.length;
    }
    return n;
  }

  private newSpawn(
    n: Nest,
    tick: number,
    swarm: boolean,
    size: number,
    detourPct: number,
    weight: number,
  ): Spawn {
    let detour = 0;
    if (!n.small && this.rngSpawn.percent(detourPct)) {
      detour = this.rngSpawn.intn(2) === 0 ? -1 : 1;
    }
    const fastPct = this.setup.fastAllowed ? this.ringSteps() * this.tuning.fast_step_percent : 0;
    const kinds = new Array<number>(size);
    let kindCounts: EnemyKindAmounts | undefined;
    if (this.rngMix !== undefined) {
      kindCounts = {
        normal: 0,
        strong: 0,
        fast: 0,
        ...(this.setup.rangedAllowed ? { ranged: 0 } : {}),
      };
      for (let i = 0; i < size; i++) {
        const kind = pickKind(
          this.rngMix,
          n.profile!,
          this.compositionPhase,
          this.setup.strongAllowed,
          this.setup.fastAllowed,
          this.setup.rangedAllowed,
          this.earlyRangedActive,
          this.setup.nestCompositionRules === "profiled",
        );
        kinds[i] = kind;
        if (kind === ENEMY_STRONG) kindCounts.strong++;
        else if (kind === ENEMY_FAST) kindCounts.fast++;
        else if (kind === ENEMY_RANGED) kindCounts.ranged = (kindCounts.ranged ?? 0) + 1;
        else kindCounts.normal++;
      }
    } else {
      for (let i = 0; i < size; i++) {
        kinds[i] = this.rngSpawn.percent(this.strongPct)
          ? ENEMY_STRONG
          : fastPct > 0 && this.rngSpawn.percent(fastPct)
            ? ENEMY_FAST
            : ENEMY_NORMAL;
      }
    }
    return {
      tick,
      nest: n.id,
      swarm,
      detour,
      kinds,
      position: { x: n.pos.x, y: n.pos.y },
      weight,
      ...(kindCounts !== undefined ? { kindCounts } : {}),
      ...((kindCounts?.ranged ?? 0) > 0 ? { rangedPhase: this.compositionPhase } : {}),
    };
  }

  private spawnDue(): void {
    let n = 0;
    while (n < this.pending.length && this.pending[n]!.tick === this.tickNum) {
      n++;
    }
    if (n === 0) return;
    const stage = this.stage();
    for (let p = 0; p < n; p++) {
      const sp = this.pending[p]!;
      const nn = this.nestByID(sp.nest)!;
      for (let j = 0; j < sp.kinds.length; j++) {
        const idx = this.addEnemy(sp.kinds[j]!, stage, sp.position, sp.weight);
        if (
          sp.kinds[j] === ENEMY_RANGED &&
          sp.rangedPhase !== undefined &&
          sp.rangedPhase > this.exposedRangedPhase
        ) {
          this.exposedRangedPhase = sp.rangedPhase;
        }
        const e = this.enemies[idx]!;
        e.nest = sp.nest;
        if (sp.detour !== 0) {
          e.detour = true;
          const side = sp.detour < 0 ? 0 : 1;
          let way = nn.detourWay[side]!;
          if (way === null) {
            way = this.terrain.onWalk(
              this.guild,
              Math.trunc((nn.ring * this.tuning.detour_ring_percent) / 100),
              nn.angle + sp.detour * this.tuning.detour_angle,
            );
            nn.detourWay[side] = way;
            nn.detourField[side] = this.terrain.flat
              ? null
              : this.terrain.fieldTo(way.x, way.y, [cellOf(nn.pos.x, nn.pos.y)]);
          }
          e.waypoint = way;
          e.wayField = nn.detourField[side]!;
        }
        // Only for the hash: addEnemy already told the sink about this enemy, and
        // whether it detours stays in the core (prototype-spec §5.1.7, #204).
        this.foldEvent3(EV_SPAWN, e.id, sp.nest, sp.detour);
      }
    }
    this.pending.splice(0, n);
  }

  private spawnEscorts(): void {
    const spawners = this.escortSpawners;
    if (spawners.length === 0) return;
    let write = 0;
    let stage = -1;
    const n = spawners.length;
    for (let i = 0; i < n; i++) {
      const o = spawners[i]!;
      if (o.hp <= 0) continue;
      spawners[write++] = o;
      if (this.tickNum < o.nextEscort) {
        continue;
      }
      const d = tables.enemies[o.kind]!;
      o.nextEscort = this.tickNum + d.escortEvery;
      if (stage < 0) stage = this.stage();
      const owner = o.id;
      const home = o.pos;
      const leash = d.leash;
      let alive = 0;
      for (let k = 0; k < this.enemies.length; k++) {
        if (this.enemies[k]!.owner === owner) alive++;
      }
      const kind = enemyIndex(tables, d.escortKind);
      const count = Math.max(0, Math.min(d.escortCount, d.escortMax - alive));
      for (let c = 0; c < count; c++) {
        const k = this.addEnemy(kind, stage, home);
        const esc = this.enemies[k]!;
        esc.owner = owner;
        esc.leash = leash;
      }
    }
    spawners.length = write;
  }

  private coolDown(): void {
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      if (a.cooldown > 0) a.cooldown--;
      if (a.healCD > 0) a.healCD--;
    }
  }

  private forEachEffect(a: Adventurer, fn: (e: Effect) => void): void {
    const j = tables.jobs[a.job]!;
    for (let i = 0; i < j.effects.length; i++) {
      fn(j.effects[i]!);
    }
    for (const ab of this.setup.abilityOf[a.job]!) {
      const effs = this.abilityEffects(a.squad, ab);
      for (let i = 0; i < effs.length; i++) {
        fn(effs[i]!);
      }
    }
  }

  private holds(a: Adventurer, c: number): boolean {
    const o = this.squads[a.squad - 1]!;
    switch (c) {
      case Condition.Always:
        return true;
      case Condition.Holding:
        return a.arrived && a.pos.x === o.point.x && a.pos.y === o.point.y;
      case Condition.AtGuild:
        return within(a.pos, this.guild, this.tuning.at_guild_radius);
      case Condition.OrderStart:
        return this.tickNum - this.orderTick[a.squad - 1]! < this.tuning.order_start_ticks;
      case Condition.Running:
        return o.kind === OrderKind.Run && !a.arrived;
    }
    return false;
  }

  /** A combat distance of the content tables under range_percent. */
  private scaled(d: number): number {
    return Math.trunc((d * this.tuning.range_percent) / 100);
  }

  private computeStatsInto(a: Adventurer, st: AdvStats): void {
    const j = tables.jobs[a.job]!;
    st.speed = j.speed;
    st.rng = j.range;
    st.takenPM = 1000;
    st.splashPct = 0;
    st.splashR = 0;
    st.burstPct = 0;
    st.burstR = 0;
    st.slowPct = 0;
    st.slowTicks = 0;
    st.tauntR = 0;
    st.healPct = 0;
    st.healR = 0;
    st.auraPct = 0;
    st.auraR = 0;
    st.auraTag = Tag.None;
    st.auraPrimary = undefined;
    st.auraFallbackCount = 0;
    st.vsTag0 = undefined;
    st.vsTag1 = undefined;
    st.vsTagCount = 0;
    st.quickPct = 0;

    this.speedPctRef.v = 0;
    const jobEffs = j.effects;
    for (let i = 0; i < jobEffs.length; i++) {
      const e = jobEffs[i]!;
      if (this.holds(a, e.cond)) {
        applyEffectToStats(st, e, this.speedPctRef);
      }
    }
    for (const ab of this.setup.abilityOf[a.job]!) {
      const abEffs = this.abilityEffects(a.squad, ab);
      for (let i = 0; i < abEffs.length; i++) {
        const e = abEffs[i]!;
        if (this.holds(a, e.cond)) {
          if (this.setup.abilityRules === "lineage_passive" && e.kind === EffectKind.Heal) {
            // Fixed priest-line ability strengthens its innate healing.
            st.healPct += e.amount;
            st.healR = Math.max(st.healR, e.radius);
          } else if (this.setup.abilityRules === "lineage_passive" && e.kind === EffectKind.Taunt) {
            // Fixed warrior-line ability extends its innate taunt radius.
            st.tauntR += e.radius;
          } else {
            applyEffectToStats(st, e, this.speedPctRef);
          }
        }
      }
    }
    st.speed = Math.max(
      Math.trunc(
        (st.speed * this.tuning.adventurer_speed_percent * (100 + this.speedPctRef.v)) / 10000,
      ),
      1,
    );
    if (this.tuning.range_percent !== 100) {
      st.rng = this.scaled(st.rng);
      st.splashR = this.scaled(st.splashR);
      st.burstR = this.scaled(st.burstR);
      st.tauntR = this.scaled(st.tauntR);
      st.healR = this.scaled(st.healR);
      st.auraR = this.scaled(st.auraR);
    }
    st.interval = this.attackInterval(j.interval, st.quickPct, a.stage);
  }

  private computeStats(onlyMoved = false): void {
    const na = this.advs.length;
    if (!onlyMoved) {
      while (this.st.length < na) {
        this.st.push(createEmptyAdvStats());
      }
      if (this.takenPM.length < na) {
        this.takenPM.length = na;
      }
    }
    let auras = false;
    for (let i = 0; i < na; i++) {
      const st = this.st[i]!;
      if (!onlyMoved || this.advMoved[i]) {
        this.computeStatsInto(this.advs[i]!, st);
      }
      if (st.auraPct > 0) auras = true;
    }
    const hadAuras = this.hasAuras;
    this.hasAuras = auras;
    if (!auras) {
      for (let i = 0; i < na; i++) {
        if (!onlyMoved || hadAuras || this.advMoved[i]) {
          this.takenPM[i] = this.st[i]!.takenPM;
        }
      }
      return;
    }
    for (let i = 0; i < na; i++) {
      const a = this.advs[i]!;
      let best = 0;
      const jt = tables.jobs[a.job]!.tag;
      for (let k = 0; k < na; k++) {
        const o = this.advs[k]!;
        const ost = this.st[k]!;
        if (k === i || o.downed || ost.auraPct <= best) continue;
        if (tagAny(jt, ost.auraTag) && within(a.pos, o.pos, ost.auraR)) {
          best = ost.auraPct;
          continue;
        }
        // A stronger, narrower effect must not erase another effect from the
        // same source that actually reaches this receiver.
        for (let j = 0; j < ost.auraFallbackCount; j++) {
          const e = ost.auraFallbacks![j]!;
          if (e.amount <= best || !tagAny(jt, e.tag)) continue;
          const r = this.tuning.range_percent === 100 ? e.radius : this.scaled(e.radius);
          if (within(a.pos, o.pos, r)) best = e.amount;
        }
      }
      this.takenPM[i] = Math.trunc((this.st[i]!.takenPM * (100 - best)) / 100);
    }
  }

  private buildAliveCache(): void {
    const na = this.advs.length;
    if (this.aliveIdx.length < na) {
      const cap = Math.max(na, this.aliveIdx.length * 2);
      this.aliveIdx = new Int32Array(cap);
      this.aliveX = new Int32Array(cap);
      this.aliveY = new Int32Array(cap);
      this.aliveTauntR = new Int32Array(cap);
      this.aliveTauntLim = new Float64Array(cap);
    }
    let count = 0;
    let maxTr = 0;
    let minX = 0x7fffffff;
    let maxX = -0x7fffffff;
    let minY = 0x7fffffff;
    let maxY = -0x7fffffff;
    for (let i = 0; i < na; i++) {
      const a = this.advs[i]!;
      if (a.downed) continue;
      const tr = this.st[i]!.tauntR;
      if (tr > maxTr) maxTr = tr;
      const ax = a.pos.x;
      const ay = a.pos.y;
      if (ax < minX) minX = ax;
      if (ax > maxX) maxX = ax;
      if (ay < minY) minY = ay;
      if (ay > maxY) maxY = ay;
      this.aliveIdx[count] = i;
      this.aliveX[count] = ax;
      this.aliveY[count] = ay;
      this.aliveTauntR[count] = tr;
      this.aliveTauntLim[count] = tr > 0 ? (tr + 1) * (tr + 1) : 0;
      count++;
    }
    this.aliveCount = count;
    this.aliveMaxTauntR = maxTr;
    this.aliveMinX = minX;
    this.aliveMaxX = maxX;
    this.aliveMinY = minY;
    this.aliveMaxY = maxY;
  }

  /**
   * Lists the enemies anything can happen to this tick (`near`, in index order) and puts
   * them in the grid. The rest are on a walk that nothing can reach (strideFor), so
   * attacks and hits need not look at them.
   */
  private buildEnemyGrid(): void {
    const ne = this.enemies.length;
    if (this.enemyGridNext.length < ne) {
      const cap = Math.max(ne, this.enemyGridNext.length * 2);
      this.enemyGridNext = new Int32Array(cap);
      this.enemyX = new Int32Array(cap);
      this.enemyY = new Int32Array(cap);
      const near = new Int32Array(cap);
      near.set(this.near.subarray(0, this.nearCount));
      this.near = near;
      const cells = new Int32Array(cap);
      cells.set(this.nearCell.subarray(0, this.nearCount));
      this.nearCell = cells;
    }
    const head = this.enemyGridHead;
    const near = this.near;
    const nearCell = this.nearCell;
    for (let k = 0; k < this.nearCount; k++) {
      head[nearCell[k]!] = -1;
    }
    const next = this.enemyGridNext;
    const exArr = this.enemyX;
    const eyArr = this.enemyY;
    const enemies = this.enemies;
    let count = 0;
    for (let i = 0; i < ne; i++) {
      if (enemies[i]!.stride === 0) near[count++] = i;
    }
    this.nearCount = count;
    // Insert in reverse so each cell's linked list is in ascending enemy index order.
    for (let k = count - 1; k >= 0; k--) {
      const i = near[k]!;
      const ep = enemies[i]!.pos;
      const ex = ep.x;
      const ey = ep.y;
      exArr[i] = ex;
      eyArr[i] = ey;
      let cx = (ex + 16384) >> 9;
      if (cx < 0) cx = 0;
      else if (cx > 63) cx = 63;
      let cy = (ey + 16384) >> 9;
      if (cy < 0) cy = 0;
      else if (cy > 63) cy = 63;
      const cell = (cy << 6) | cx;
      nearCell[k] = cell;
      next[i] = head[cell]!;
      head[cell] = i;
    }
    this.enemyGridStale = false;
  }

  private stepTowardInto(
    px: number,
    py: number,
    tx: number,
    ty: number,
    speed: number,
    slot: number,
  ): boolean {
    this.goalX = tx;
    this.goalY = ty;
    const dx = tx - px;
    const dy = ty - py;
    const d2 = dx * dx + dy * dy;
    const s1 = speed + 1;
    if (d2 < s1 * s1) {
      this.movesX[slot] = tx;
      this.movesY[slot] = ty;
      return true;
    }
    const d = isqrt(d2);
    // Map coordinates (|dx|,|dy| <= 24000) and unit speeds fit well within signed 32-bit int.
    this.movesX[slot] = px + (((dx * speed) / d) | 0);
    this.movesY[slot] = py + (((dy * speed) / d) | 0);
    return false;
  }

  /**
   * One step toward (tx, ty) along a route field (§3.5): straight once the target is in
   * plain sight, otherwise toward the center of the next cell of the route. Never ends
   * in blocked ground. Without terrain (field null) it is stepTowardInto.
   */
  private routeStepInto(
    field: Field | null,
    px: number,
    py: number,
    tx: number,
    ty: number,
    speed: number,
    slot: number,
  ): boolean {
    if (field === null) {
      return this.stepTowardInto(px, py, tx, ty, speed, slot);
    }
    const c = cellOf(px, py);
    let sp = speed;
    // Terrain.speedIn, written out: this runs for every walker every tick (#200).
    if (this.terrain.cells[c] === Ground.Slow && speed > 0) {
      sp = Math.max(1, Math.trunc((speed * this.terrain.slowPercent) / 100));
    }
    if (c === field.target || field.isDirect(c)) {
      const reached = this.stepTowardInto(px, py, tx, ty, sp, slot);
      if (this.stepAllowed(c, slot)) return reached;
    }
    const n = field.next[c]!;
    if (n >= 0) {
      // No check for blocked ground (#200): from anywhere in cell c, a step toward the
      // center of a neighbor n stays in the cells between them, which the field only
      // links when they are open (no corner cutting), and the step rounds toward c.
      // This holds while speeds are never negative and the terrain never changes in a run.
      this.stepTowardInto(px, py, cellCenterX(n), cellCenterY(n), sp, slot);
      return false;
    }
    // Outside the field's search (a bounded Field): straight on, sliding along blocked ground.
    const reached = this.stepTowardInto(px, py, tx, ty, sp, slot);
    if (this.stepAllowed(c, slot)) return reached;
    this.slideInto(px, py, slot);
    return false;
  }

  /** Cells a squad's route must cover: its members and the guild, where they revive. */
  private squadCells(squad: number): number[] {
    const out = [cellOf(this.guild.x, this.guild.y)];
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      if (a.squad === squad) out.push(cellOf(a.pos.x, a.pos.y));
    }
    return out;
  }

  /** A short straight step (fighting, escorts, patrols) that slides along blocked ground. */
  private localStepInto(
    px: number,
    py: number,
    tx: number,
    ty: number,
    speed: number,
    slot: number,
  ): boolean {
    if (this.routeGuild === null) {
      return this.stepTowardInto(px, py, tx, ty, speed, slot);
    }
    const c = cellOf(px, py);
    const reached = this.stepTowardInto(px, py, tx, ty, this.terrain.speedIn(c, speed), slot);
    if (this.stepAllowed(c, slot)) return reached;
    this.slideInto(px, py, slot);
    return false;
  }

  /** Whether the step written to slot ends outside blocked ground (or starts inside it, in cell c). */
  private stepAllowed(c: number, slot: number): boolean {
    const cells = this.terrain.cells;
    return (
      cells[cellOf(this.movesX[slot]!, this.movesY[slot]!)] !== Ground.Blocked ||
      cells[c] === Ground.Blocked
    );
  }

  /** Keeps one axis of a step into blocked ground, or stays where it is. */
  private slideInto(px: number, py: number, slot: number): void {
    // Not a walk toward the goal any more: strideFor must not repeat it.
    this.goalX = px;
    this.goalY = py;
    const nx = this.movesX[slot]!;
    const ny = this.movesY[slot]!;
    const t = this.terrain;
    if (!t.blocked(nx, py)) {
      this.movesY[slot] = py;
      return;
    }
    if (!t.blocked(px, ny)) {
      this.movesX[slot] = px;
      return;
    }
    this.movesX[slot] = px;
    this.movesY[slot] = py;
  }

  private move(): void {
    this.computeStats();
    this.buildAliveCache();
    if (this.enemyGridStale) {
      this.buildEnemyGrid();
    }
    const na = this.advs.length;
    const ne = this.enemies.length;
    // One slot per adventurer, and one that the enemies take turns with.
    if (this.movesX.length <= na) {
      const cap = Math.max(na + 1, this.movesX.length * 2);
      this.movesX = new Int32Array(cap);
      this.movesY = new Int32Array(cap);
    }
    if (this.reached.length < na) {
      this.reached.length = na;
      this.advMoved.length = na;
    }
    for (let i = 0; i < na; i++) {
      this.reached[i] = false;
    }

    for (let i = 0; i < na; i++) {
      const a = this.advs[i]!;
      this.movesX[i] = a.pos.x;
      this.movesY[i] = a.pos.y;
      if (a.downed) continue;
      const o = this.squads[a.squad - 1]!;
      if (this.fights(a) && this.enemyInRange(a.pos, this.st[i]!.rng)) {
        continue;
      }
      this.reached[i] = this.routeStepInto(
        this.squadRoute[a.squad - 1]!,
        a.pos.x,
        a.pos.y,
        o.point.x,
        o.point.y,
        this.st[i]!.speed,
        i,
      );
    }
    const reach = this.tuning.guild_reach_range;
    this.mayArrive = false;
    // Enemies read the adventurers' positions from before this tick's walk, and never
    // each other's, so each one's step is applied at once.
    for (let i = 0; i < ne; i++) {
      const e = this.enemies[i]!;
      const pos = e.pos;
      if (e.cooldown > 0) e.cooldown--;
      if (e.stride > 0) {
        e.stride--;
        pos.x += e.stepX;
        pos.y += e.stepY;
        continue;
      }
      this.enemyStepInto(e, na);
      const dx = this.movesX[na]! - pos.x;
      const dy = this.movesY[na]! - pos.y;
      e.stride = this.strideFor(e, dx, dy);
      e.stepX = dx;
      e.stepY = dy;
      if (dx !== 0 || dy !== 0) {
        pos.x += dx;
        pos.y += dy;
      }
      if (Math.abs(pos.x - this.guild.x) <= reach && Math.abs(pos.y - this.guild.y) <= reach) {
        this.mayArrive = true;
      }
    }
    this.enemyGridStale = true;
    let anyMoved = false;
    for (let i = 0; i < na; i++) {
      const a = this.advs[i]!;
      const pos = a.pos;
      const nx = this.movesX[i]!;
      const ny = this.movesY[i]!;
      const arrivedNow = this.reached[i]! && !a.arrived;
      const moved = nx !== pos.x || ny !== pos.y || arrivedNow;
      this.advMoved[i] = moved;
      if (moved) {
        anyMoved = true;
        pos.x = nx;
        pos.y = ny;
        if (arrivedNow) {
          a.arrived = true;
        }
      }
    }
    this.anyAdvMoved = anyMoved;
  }

  /**
   * Bounds that hold for the whole run, whatever is bought or ordered: how far an enemy
   * can be and still notice, hit, or be hit by an adventurer or reach the guild, and how
   * fast an adventurer can walk. Only jobs in the prepared squads (including those
   * not yet deployed) or in the actual starting party can enter a run (#267, #388).
   * Count every unlocked ability, not only the equipped ones, and no ability at all:
   * an ability that never does anything must not change a run when toggled (#223).
   * Adding an unreachable job to the content cannot change a stride (#391).
   * Passive rules use exactly the fixed acquired abilities of reachable jobs (#599).
   */
  private reachBounds(): { range: number; speed: number } {
    const t = this.tuning;
    let range = Math.max(t.aggro_range, t.guild_reach_range);
    for (let i = 0; i < tables.enemies.length; i++) {
      // Preserve the old bounds exactly, even for old forbidden kinds (#416).
      if (i === ENEMY_RANGED && !this.setup.rangedAllowed) continue;
      const d = tables.enemies[i]!;
      range = Math.max(range, this.enemyRange[i]!, d.chase);
    }
    let speed = 1;
    const reachable = new Array<boolean>(tables.jobs.length).fill(false);
    for (const job of this.setup.squadJob) reachable[job] = true;
    for (const member of this.setup.start) reachable[jobIndex(tables, member.job)] = true;
    // Only actual assigned techniques can affect far-enemy stride safety.
    for (const job of this.setup.squadJob) {
      if (!this.setup.ultimateJobs.includes(job)) continue;
      const def = this.setup.ultimateDefinitions[job]!;
      range = Math.max(range, Math.max(1, this.scaled(def.radius)));
    }
    const abilities = [-1, ...this.setup.unlockedAbilities];
    for (let i = 0; i < tables.jobs.length; i++) {
      if (!reachable[i]) continue;
      const j = tables.jobs[i]!;
      if (this.setup.abilityRules === "lineage_passive") {
        // Only actual inherited acquired MP-initial effects can be active.
        // Include all positive conditional contributions for an upper bound.
        let hit = j.range;
        let pct = 100;
        let around = 0;
        let taunt = 0;
        const scan = (effects: readonly Effect[], passive: boolean): void => {
          for (const e of effects) {
            if (e.kind === EffectKind.Range) hit += Math.max(e.amount, 0);
            else if (e.kind === EffectKind.Speed) pct += Math.max(e.amount, 0);
            else if (e.kind === EffectKind.Taunt) {
              taunt = passive ? taunt + e.radius : Math.max(taunt, e.radius);
            } else if (e.kind === EffectKind.Splash || e.kind === EffectKind.KillBurst) {
              around = Math.max(around, e.radius);
            }
          }
        };
        scan(j.effects, false);
        for (const ability of this.setup.abilityOf[i]!) scan(this.maxAbilityEffects(ability), true);
        range = Math.max(range, this.scaled(hit + around), this.scaled(taunt));
        speed = Math.max(speed, Math.trunc((j.speed * t.adventurer_speed_percent * pct) / 10000));
        continue;
      }
      const slots = this.setup.abilitySlots[i]!;
      if (slots > 1) {
        // Upper bounds over all allowable sets (including unequipped abilities).
        // Sum the largest positive contributions independently for range and speed;
        // the maximum secondary radius may come from another ability.
        let hit = j.range;
        let pct = 100;
        let around = 0;
        let taunt = 0;
        const scan = (effects: readonly Effect[]): { hit: number; pct: number } => {
          let extraHit = 0;
          let extraPct = 0;
          for (const e of effects) {
            if (e.kind === EffectKind.Range) extraHit += Math.max(e.amount, 0);
            else if (e.kind === EffectKind.Speed) extraPct += Math.max(e.amount, 0);
            else if (e.kind === EffectKind.Taunt) taunt = Math.max(taunt, e.radius);
            else if (e.kind === EffectKind.Splash || e.kind === EffectKind.KillBurst)
              around = Math.max(around, e.radius);
          }
          return { hit: extraHit, pct: extraPct };
        };
        const base = scan(j.effects);
        hit += base.hit;
        pct += base.pct;
        const extra = this.setup.unlockedAbilities.map((k) => scan(this.maxAbilityEffects(k)));
        const biggest = (values: number[]): number =>
          values
            .sort((a, b) => b - a)
            .slice(0, slots)
            .reduce((sum, n) => sum + n, 0);
        hit += biggest(extra.map((e) => e.hit));
        pct += biggest(extra.map((e) => e.pct));
        range = Math.max(range, this.scaled(hit + around), this.scaled(taunt));
        speed = Math.max(speed, Math.trunc((j.speed * t.adventurer_speed_percent * pct) / 10000));
        continue;
      }
      for (const k of abilities) {
        let hit = j.range;
        let around = 0;
        let taunt = 0;
        let pct = 100;
        const extra = k < 0 ? [] : this.maxAbilityEffects(k);
        for (const e of [...j.effects, ...extra]) {
          if (e.kind === EffectKind.Range) hit += Math.max(e.amount, 0);
          else if (e.kind === EffectKind.Speed) pct += Math.max(e.amount, 0);
          else if (e.kind === EffectKind.Taunt) taunt = Math.max(taunt, e.radius);
          else if (e.kind === EffectKind.Splash || e.kind === EffectKind.KillBurst) {
            around = Math.max(around, e.radius);
          }
        }
        range = Math.max(range, this.scaled(hit + around), this.scaled(taunt));
        speed = Math.max(speed, Math.trunc((j.speed * t.adventurer_speed_percent * pct) / 10000));
      }
    }
    return { range, speed };
  }

  /**
   * How many more ticks an enemy may repeat the step (dx, dy) it is about to take without
   * looking again (prototype-spec §5.1.2, #200). 0 whenever anything could happen to it
   * meanwhile: an adventurer or the guild could come within nearRange (counting both
   * sides' speed), it could reach where it is going, or it could leave its kind of
   * ground or touch blocked ground. So only the direction of a far walk gets coarser.
   */
  private strideFor(e: Enemy, dx: number, dy: number): number {
    const px = e.pos.x;
    const py = e.pos.y;
    const still = dx === 0 && dy === 0;
    const step = Math.max(Math.abs(dx), Math.abs(dy));
    let n = STRIDE_TICKS;
    const role = tables.enemies[e.kind]!.role;
    if (role === Role.Fortress || role === Role.Boss) {
      // Never moves.
    } else if (role === Role.Heavy || e.slowUntil > this.tickNum) {
      return 0;
    } else if (still) {
      // Only an escort standing at its post stays still on purpose.
      if (e.owner === 0 || px !== e.home.x || py !== e.home.y) return 0;
    } else {
      n = Math.min(n, Math.trunc(STRIDE_LENGTH / step));
      const left = Math.max(Math.abs(this.goalX - px), Math.abs(this.goalY - py));
      n = Math.min(n, Math.trunc((left - 1) / step));
    }
    if (n < 2) return 0;

    // The larger of the two axis distances is never more than the straight distance.
    let gap = Math.max(Math.abs(this.guild.x - px), Math.abs(this.guild.y - py));
    const need = this.nearRange + n * (this.topAdvSpeed + step);
    for (let k = 0; k < this.aliveCount && gap > this.nearRange; k++) {
      const ax = Math.abs(this.aliveX[k]! - px);
      const ay = Math.abs(this.aliveY[k]! - py);
      const d = ax > ay ? ax : ay;
      if (d < gap) gap = d;
    }
    if (gap <= need) {
      n = Math.trunc((gap - this.nearRange - 1) / (this.topAdvSpeed + step));
      if (n < 2) return 0;
    }

    if (!still && this.routeGuild !== null) {
      // At most STRIDE_LENGTH, one cell: the walk ends in this cell or a neighbor, and
      // passes no cell but the four checked here.
      const cells = this.terrain.cells;
      const c = cellOf(px, py);
      const ground = cells[c]!;
      const end = cellOf(px + dx * n, py + dy * n);
      if (ground === Ground.Blocked || cells[end] !== ground) return 0;
      const sideX = cellOf(px + dx * n, py);
      const sideY = cellOf(px, py + dy * n);
      if (cells[sideX] !== ground || cells[sideY] !== ground) return 0;
    }
    return n - 1;
  }

  /**
   * Steps an enemy toward adventurer t, or holds it in range. With `slide` false (an
   * enemy on its way to the guild), a step into blocked ground returns false and the
   * caller overwrites the slot with a route step: the enemy walks its route (§3.5).
   */
  private enemyFightInto(
    e: Enemy,
    t: number,
    range: number,
    speed: number,
    slot: number,
    slide = true,
  ): boolean {
    const tp = this.advs[t]!.pos;
    const dx = tp.x - e.pos.x;
    const dy = tp.y - e.pos.y;
    const r1 = range + 1;
    if (dx * dx + dy * dy < r1 * r1) {
      this.movesX[slot] = e.pos.x;
      this.movesY[slot] = e.pos.y;
      return true;
    }
    if (slide || this.routeGuild === null) {
      this.localStepInto(e.pos.x, e.pos.y, tp.x, tp.y, speed, slot);
      return true;
    }
    const c = cellOf(e.pos.x, e.pos.y);
    this.stepTowardInto(e.pos.x, e.pos.y, tp.x, tp.y, this.terrain.speedIn(c, speed), slot);
    return this.stepAllowed(c, slot);
  }

  /** Only the nest-born fast trial enemy prefers the guild; a valid taunt
   * still overrides that preference. Callers supply their existing target
   * picker, which may have different chase and attack ranges. */
  private prefersGuild(e: Enemy, t: number): boolean {
    return (
      this.setup.guildAttackEnabled &&
      e.nest !== 0 &&
      e.kind === ENEMY_FAST &&
      !(t >= 0 && this.st[t]!.tauntR > 0 && within(e.pos, this.advs[t]!.pos, this.st[t]!.tauntR))
    );
  }

  private enemyStepInto(e: Enemy, slot: number): void {
    const d = tables.enemies[e.kind]!;
    if (d.role === Role.Fortress || d.role === Role.Boss) {
      this.movesX[slot] = e.pos.x;
      this.movesY[slot] = e.pos.y;
      return;
    }
    let speed = d.speed;
    if (e.slowUntil > this.tickNum) {
      speed = Math.trunc((speed * (100 - e.slowPct)) / 100);
    }
    if (d.role === Role.Heavy) {
      const t = this.targetFor(e.pos.x, e.pos.y, d.chase, e.home.x, e.home.y, d.leash);
      if (t >= 0) {
        this.enemyFightInto(e, t, this.enemyRange[e.kind]!, speed, slot);
        return;
      }
      const corner = polar(e.home, d.patrol, 90 * e.leg);
      if (
        this.localStepInto(e.pos.x, e.pos.y, corner.x, corner.y, speed, slot) ||
        (this.routeGuild !== null && this.movesX[slot] === e.pos.x && this.movesY[slot] === e.pos.y)
      ) {
        // A corner in blocked ground is skipped once the walker can get no closer.
        e.leg = (e.leg + 1) % 4;
      }
      return;
    }
    if (e.owner !== 0) {
      const t = this.targetFor(
        e.pos.x,
        e.pos.y,
        this.tuning.aggro_range,
        e.home.x,
        e.home.y,
        e.leash,
      );
      if (t >= 0) {
        this.enemyFightInto(e, t, this.enemyRange[e.kind]!, speed, slot);
        return;
      }
      this.localStepInto(e.pos.x, e.pos.y, e.home.x, e.home.y, speed, slot);
      return;
    }
    const chaseRange =
      this.setup.rangedStandoffTrial === "standoff" && e.nest !== 0 && e.kind === ENEMY_RANGED
        ? Math.max(this.tuning.aggro_range, this.enemyRange[e.kind]!)
        : this.tuning.aggro_range;
    const t = this.targetFor(e.pos.x, e.pos.y, chaseRange, 0, 0, 0);
    // An adventurer behind blocked ground does not hold the enemy: it walks its route on.
    if (
      t >= 0 &&
      !this.prefersGuild(e, t) &&
      this.enemyFightInto(e, t, this.enemyRange[e.kind]!, speed, slot, false)
    ) {
      return;
    }
    if (e.detour) {
      if (
        this.routeStepInto(e.wayField, e.pos.x, e.pos.y, e.waypoint.x, e.waypoint.y, speed, slot)
      ) {
        e.detour = false;
        e.wayField = null;
      }
      return;
    }
    this.routeStepInto(this.routeGuild, e.pos.x, e.pos.y, this.guild.x, this.guild.y, speed, slot);
  }

  private targetFor(
    px: number,
    py: number,
    r: number,
    hx: number,
    hy: number,
    leash: number,
  ): number {
    const count = this.aliveCount;
    if (count === 0) return -1;
    const maxBound = r > this.aliveMaxTauntR ? r : this.aliveMaxTauntR;
    if (
      px + maxBound < this.aliveMinX ||
      px - maxBound > this.aliveMaxX ||
      py + maxBound < this.aliveMinY ||
      py - maxBound > this.aliveMaxY
    ) {
      return -1;
    }
    let best = -1;
    let bestD2Cap = 0;
    let taunt = false;
    const lim = (r + 1) * (r + 1);
    const leashLim = leash > 0 ? (leash + 1) * (leash + 1) : 0;
    const aIdx = this.aliveIdx;
    const aX = this.aliveX;
    const aY = this.aliveY;
    const aTLim = this.aliveTauntLim;

    for (let k = 0; k < count; k++) {
      const ax = aX[k]!;
      const dx = px - ax;
      if (dx > maxBound || dx < -maxBound) continue;
      const ay = aY[k]!;
      const dy = py - ay;
      if (dy > maxBound || dy < -maxBound) continue;
      const d2 = dx * dx + dy * dy;
      const tLim = aTLim[k]!;
      const t = tLim > 0 && d2 < tLim;
      if ((!t && d2 >= lim) || (t !== taunt && !t && best >= 0)) {
        continue;
      }
      if (leashLim > 0) {
        const ldx = ax - hx;
        const ldy = ay - hy;
        if (ldx * ldx + ldy * ldy >= leashLim) continue;
      }
      if (t && !taunt) {
        best = aIdx[k]!;
        const d = isqrt(d2);
        bestD2Cap = d * d;
        taunt = true;
        continue;
      }
      if (best < 0 || d2 < bestD2Cap) {
        best = aIdx[k]!;
        const d = isqrt(d2);
        bestD2Cap = d * d;
      }
    }
    return best;
  }

  private fights(a: Adventurer): boolean {
    return this.squads[a.squad - 1]!.kind === OrderKind.Move || a.arrived;
  }

  private enemyInRange(p: Vec, r: number): boolean {
    if (this.enemies.length === 0) return false;
    const px = p.x;
    const py = p.y;
    const lim = (r + 1) * (r + 1);
    let minCx = (px - r + 16384) >> 9;
    if (minCx < 0) minCx = 0;
    else if (minCx > 63) minCx = 63;
    let maxCx = (px + r + 16384) >> 9;
    if (maxCx < 0) maxCx = 0;
    else if (maxCx > 63) maxCx = 63;
    let minCy = (py - r + 16384) >> 9;
    if (minCy < 0) minCy = 0;
    else if (minCy > 63) minCy = 63;
    let maxCy = (py + r + 16384) >> 9;
    if (maxCy < 0) maxCy = 0;
    else if (maxCy > 63) maxCy = 63;
    const head = this.enemyGridHead;
    const next = this.enemyGridNext;
    const exArr = this.enemyX;
    const eyArr = this.enemyY;
    for (let cy = minCy; cy <= maxCy; cy++) {
      const row = cy << 6;
      for (let cx = minCx; cx <= maxCx; cx++) {
        let i = head[row | cx]!;
        while (i !== -1) {
          const dx = px - exArr[i]!;
          if (dx <= r && dx >= -r) {
            const dy = py - eyArr[i]!;
            if (dy <= r && dy >= -r && dx * dx + dy * dy < lim) {
              return true;
            }
          }
          i = next[i]!;
        }
      }
    }
    return false;
  }

  private attack(): void {
    if (this.anyAdvMoved) {
      this.computeStats(true);
      this.buildAliveCache();
    }
    if (this.enemyGridStale) {
      this.buildEnemyGrid();
    }
    const na = this.advs.length;
    const ne = this.enemies.length;
    const nn = this.nests.length;

    if (this.advDmg.length < na) this.advDmg.length = na;
    for (let i = 0; i < na; i++) this.advDmg[i] = 0;

    while (this.enemyDmg.length < ne) this.enemyDmg.push(0);
    const near = this.near;
    for (let k = 0; k < this.nearCount; k++) this.enemyDmg[near[k]!] = 0;

    if (this.healed.length < na) this.healed.length = na;
    for (let i = 0; i < na; i++) this.healed[i] = 0;

    if (this.nestDmg.length < nn) this.nestDmg.length = nn;
    for (let i = 0; i < nn; i++) this.nestDmg[i] = 0;

    if (this.hitOf.length < na) this.hitOf.length = na;
    for (let i = 0; i < na; i++) this.hitOf[i] = 0;

    const sink = this.eventSink;

    for (let i = 0; i < na; i++) {
      const a = this.advs[i]!;
      if (a.downed || !this.fights(a)) {
        continue;
      }
      const st = this.st[i]!;
      const power = this.territoryPowerAt(a.pos);
      if (st.healPct > 0 && a.healCD === 0) {
        const t = this.pickInjured(a.pos, st.healR);
        if (t >= 0) {
          this.healed[t] =
            this.healed[t]! + territoryScale(Math.trunc((a.attack * st.healPct) / 100), power, 2);
          a.healCD = this.tuning.heal_interval;
        }
      }
      if (a.cooldown > 0) continue;

      const t = this.pickEnemy(a.pos, st.rng);
      if (t >= 0) {
        const e = this.enemies[t]!;
        const dmg = territoryScale(hitDamage(a.attack, st, tables.enemies[e.kind]!.tag), power, 2);
        // What the hit does not need for its target goes on to the next nearest.
        let rest = dmg - (e.hp - this.enemyDmg[t]!);
        this.enemyDmg[t] = this.enemyDmg[t]! + dmg;
        this.hitOf[i] = e.id;
        if (sink !== undefined) {
          sink(this.tickNum, EV_ADV_HIT, a.id, e.id, dmg);
        }
        for (let k = this.tuning.carry_max_targets; k > 0 && rest > 0; k--) {
          const next = this.pickEnemy(a.pos, st.rng);
          if (next < 0) break;
          const other = this.enemies[next]!;
          const left = other.hp - this.enemyDmg[next]!;
          const part = Math.min(rest, left);
          this.enemyDmg[next] = this.enemyDmg[next]! + part;
          rest -= left;
          if (sink !== undefined) {
            sink(this.tickNum, EV_ADV_HIT, a.id, other.id, part);
          }
        }

        if (st.splashPct > 0) {
          let pickedN = 0;
          const sr = st.splashR;
          const lim = (sr + 1) * (sr + 1);
          const ex0 = this.enemyX[t]!;
          const ey0 = this.enemyY[t]!;
          let minCx = (ex0 - sr + 16384) >> 9;
          if (minCx < 0) minCx = 0;
          else if (minCx > 63) minCx = 63;
          let maxCx = (ex0 + sr + 16384) >> 9;
          if (maxCx < 0) maxCx = 0;
          else if (maxCx > 63) maxCx = 63;
          let minCy = (ey0 - sr + 16384) >> 9;
          if (minCy < 0) minCy = 0;
          else if (minCy > 63) minCy = 63;
          let maxCy = (ey0 + sr + 16384) >> 9;
          if (maxCy < 0) maxCy = 0;
          else if (maxCy > 63) maxCy = 63;
          const head = this.enemyGridHead;
          const next = this.enemyGridNext;
          const exArr = this.enemyX;
          const eyArr = this.enemyY;
          const picked = this.splashPicked;
          const pickedD2 = this.splashPickedD2;
          for (let cy = minCy; cy <= maxCy; cy++) {
            const row = cy << 6;
            for (let cx = minCx; cx <= maxCx; cx++) {
              let k = head[row | cx]!;
              while (k !== -1) {
                if (k !== t) {
                  const dx = ex0 - exArr[k]!;
                  if (dx <= sr && dx >= -sr) {
                    const dy = ey0 - eyArr[k]!;
                    if (dy <= sr && dy >= -sr) {
                      const d2 = dx * dx + dy * dy;
                      if (d2 < lim) {
                        let pos = pickedN;
                        while (
                          pos > 0 &&
                          (d2 < pickedD2[pos - 1]! ||
                            (d2 === pickedD2[pos - 1]! && k < picked[pos - 1]!))
                        ) {
                          pos--;
                        }
                        if (pos < this.tuning.splash_max_targets) {
                          const end = Math.min(pickedN, this.tuning.splash_max_targets - 1);
                          for (let j = end; j > pos; j--) {
                            picked[j] = picked[j - 1]!;
                            pickedD2[j] = pickedD2[j - 1]!;
                          }
                          picked[pos] = k;
                          pickedD2[pos] = d2;
                          if (pickedN < this.tuning.splash_max_targets) pickedN++;
                        }
                      }
                    }
                  }
                }
                k = next[k]!;
              }
            }
          }
          const splashDmg = Math.trunc((dmg * st.splashPct) / 100);
          for (let j = 0; j < pickedN; j++) {
            const idx = picked[j]!;
            this.enemyDmg[idx] = this.enemyDmg[idx]! + splashDmg;
          }
        }
        if (st.slowPct > 0) {
          e.slowUntil = Math.max(e.slowUntil, this.tickNum + 1 + st.slowTicks);
          e.slowPct = Math.max(e.slowPct, st.slowPct);
        }
        a.cooldown = st.interval;
        continue;
      }

      if (this.enemyInRange(a.pos, st.rng)) {
        continue;
      }
      const nt = this.pickNest(a.pos, Math.max(st.rng, this.tuning.nest_attack_range));
      if (nt >= 0) {
        const dmg = territoryScale(hitDamage(a.attack, st, Tag.Nest), power, 2);
        this.nestDmg[nt] = this.nestDmg[nt]! + dmg;
        if (sink !== undefined) {
          sink(this.tickNum, EV_ADV_HIT_NEST, a.id, this.nests[nt]!.id, dmg);
        }
        a.cooldown = st.interval;
      }
    }

    for (let k = 0; k < this.nearCount; k++) {
      const e = this.enemies[near[k]!]!;
      const d = tables.enemies[e.kind]!;
      if (e.cooldown > 0 || d.attack === 0) continue;
      const t = this.pickAdventurer(e.pos, this.enemyRange[e.kind]!);
      // At contact, a fast enemy reserves its ordinary attack for the guild,
      // unless an attackable taunt target overrides it. The actual guild strike
      // waits until simultaneous combat and all kills have resolved.
      if (this.prefersGuild(e, t) && within(e.pos, this.guild, this.tuning.guild_reach_range)) {
        continue;
      }
      if (t >= 0) {
        const dmg = territoryScale(
          Math.trunc((e.attack * this.takenPM[t]!) / 1000),
          2,
          this.territoryPowerAt(this.advs[t]!.pos),
        );
        this.advDmg[t] = this.advDmg[t]! + dmg;
        if (sink !== undefined) {
          sink(this.tickNum, EV_ENEMY_HIT, e.id, this.advs[t]!.id, dmg);
        }
        e.cooldown = d.interval;
      }
    }

    for (let i = 0; i < na; i++) {
      const a = this.advs[i]!;
      if (a.downed) continue;
      a.hp -= this.advDmg[i]!;
      if (a.hp <= 0) {
        a.hp = 0;
        a.downed = true;
        a.cooldown = 0;
        a.healCD = 0;
        a.reviveAt = this.tickNum + this.tuning.revive_ticks;
        this.rec.downs++;
        this.event1(EV_DOWN, a.id);
        continue;
      }
      if (this.healed[i]! > 0) {
        a.hp = Math.min(a.maxHP, a.hp + this.healed[i]!);
      }
    }

    this.resolveKills();

    for (let i = 0; i < nn; i++) {
      const n = this.nests[i]!;
      if (this.nestDmg[i]! === 0) continue;
      n.hp -= this.nestDmg[i]!;
      if (n.hp <= 0) {
        n.hp = 0;
        this.destroyNest(n);
      }
    }
  }

  private resolveKills(): void {
    this.bursts.length = 0;
    const na = this.advs.length;
    let anyDead = false;
    for (let n = 0; n < this.nearCount; n++) {
      const i = this.near[n]!;
      const e = this.enemies[i]!;
      e.hp -= this.enemyDmg[i]!;
      if (e.hp > 0) continue;
      anyDead = true;
      for (let k = 0; k < na; k++) {
        if (this.hitOf[k] === e.id && this.st[k]!.burstPct > 0) {
          this.bursts.push({
            pos: { x: e.pos.x, y: e.pos.y },
            dmg: territoryScale(
              Math.trunc((this.advs[k]!.attack * this.st[k]!.burstPct) / 100),
              this.territoryPowerAt(this.advs[k]!.pos),
              2,
            ),
            radius: this.st[k]!.burstR,
          });
        }
      }
    }
    if (!anyDead) return;
    this.removeDead();
    if (this.bursts.length === 0) return;

    for (let bi = 0; bi < this.bursts.length; bi++) {
      const b = this.bursts[bi]!;
      let pickedN = 0;
      const br = b.radius;
      const bx = b.pos.x;
      const by = b.pos.y;
      const lim = (br + 1) * (br + 1);
      for (let i = 0; i < this.enemies.length; i++) {
        const ep = this.enemies[i]!.pos;
        const dx = bx - ep.x;
        if (dx > br || dx < -br) continue;
        const dy = by - ep.y;
        if (dy > br || dy < -br) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 >= lim) continue;
        let pos = pickedN;
        while (pos > 0 && d2 < this.burstPickedD2[pos - 1]!) {
          pos--;
        }
        if (pos >= this.tuning.burst_max_targets) continue;
        const end = Math.min(pickedN, this.tuning.burst_max_targets - 1);
        for (let j = end; j > pos; j--) {
          this.burstPicked[j] = this.burstPicked[j - 1]!;
          this.burstPickedD2[j] = this.burstPickedD2[j - 1]!;
        }
        this.burstPicked[pos] = i;
        this.burstPickedD2[pos] = d2;
        if (pickedN < this.tuning.burst_max_targets) pickedN++;
      }
      for (let j = 0; j < pickedN; j++) {
        this.enemies[this.burstPicked[j]!]!.hp -= b.dmg;
      }
    }
    this.removeDead();
  }

  private removeDead(): void {
    let write = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i]!;
      if (e.hp > 0) {
        this.enemies[write] = e;
        write++;
      } else {
        this.kill(e);
      }
    }
    if (write !== this.enemies.length) {
      this.enemies.length = write;
      this.enemyGridStale = true;
    }
  }

  private kill(e: Enemy): void {
    const d = tables.enemies[e.kind]!;
    this.kills++;
    const w = e.weight;
    const killScore = 100 + (this.depth - 1) * this.tuning.kill_score_depth_step_percent;
    this.scoreKillsCenti += w === 1000 ? killScore : Math.trunc((killScore * w) / 1000);
    let gain = 0;
    if (e.tier > 0) {
      this.apexStanding--;
      this.apexKills++;
      if (this.setup.economyRules !== "none")
        gain = atTier(this.depthTab, e.tier, this.tuning.apex_loot * 100);
      this.scoreApex += atTier(this.depthTab, e.tier, this.tuning.apex_score);
      this.rec.apexes[e.apexRec]!.kill_tick = this.tickNum;
      this.gain(shareOfNeed(this.depthTab, this.depth, this.tuning.depth_apex_permille));
    } else if (d.role === Role.Normal) {
      if (this.setup.economyRules !== "none") {
        gain = killLoot(e.kind, e.stage, this.destroyed, this.tuning);
        gain = weightedLoot(gain, w);
      }
      this.gain(
        w === 1000
          ? this.tuning.depth_per_kill
          : Math.trunc((this.tuning.depth_per_kill * w) / 1000),
      );
    }
    this.loot += gain;
    this.rec.loot_kills_centi += gain;
    this.event2(EV_KILL, e.id, gain);
  }

  private pickEnemy(p: Vec, r: number): number {
    if (this.enemies.length === 0) return -1;
    let best = -1;
    let bestD2Cap = 0;
    let bestD2EqCap = 0;
    const px = p.x;
    const py = p.y;
    const lim = (r + 1) * (r + 1);
    let minCx = (px - r + 16384) >> 9;
    if (minCx < 0) minCx = 0;
    else if (minCx > 63) minCx = 63;
    let maxCx = (px + r + 16384) >> 9;
    if (maxCx < 0) maxCx = 0;
    else if (maxCx > 63) maxCx = 63;
    let minCy = (py - r + 16384) >> 9;
    if (minCy < 0) minCy = 0;
    else if (minCy > 63) minCy = 63;
    let maxCy = (py + r + 16384) >> 9;
    if (maxCy < 0) maxCy = 0;
    else if (maxCy > 63) maxCy = 63;
    const head = this.enemyGridHead;
    const next = this.enemyGridNext;
    const exArr = this.enemyX;
    const eyArr = this.enemyY;
    const enemies = this.enemies;
    const enemyDmg = this.enemyDmg;
    for (let cy = minCy; cy <= maxCy; cy++) {
      const row = cy << 6;
      for (let cx = minCx; cx <= maxCx; cx++) {
        let i = head[row | cx]!;
        while (i !== -1) {
          const dx = px - exArr[i]!;
          if (dx <= r && dx >= -r) {
            const dy = py - eyArr[i]!;
            if (dy <= r && dy >= -r) {
              const d2 = dx * dx + dy * dy;
              if (d2 < lim && enemyDmg[i]! < enemies[i]!.hp) {
                if (best < 0 || d2 < bestD2Cap) {
                  const d = isqrt(d2);
                  best = i;
                  bestD2Cap = d * d;
                  bestD2EqCap = (d + 1) * (d + 1);
                } else if (d2 < bestD2EqCap && i < best) {
                  best = i;
                }
              }
            }
          }
          i = next[i]!;
        }
      }
    }
    return best;
  }

  private pickAdventurer(p: Vec, r: number): number {
    const count = this.aliveCount;
    if (count === 0) return -1;
    const px = p.x;
    const py = p.y;
    if (
      px + r < this.aliveMinX ||
      px - r > this.aliveMaxX ||
      py + r < this.aliveMinY ||
      py - r > this.aliveMaxY
    ) {
      return -1;
    }
    let best = -1;
    let bestD2Cap = 0;
    let taunt = false;
    const lim = (r + 1) * (r + 1);
    const aIdx = this.aliveIdx;
    const aX = this.aliveX;
    const aY = this.aliveY;
    const aTLim = this.aliveTauntLim;
    const advs = this.advs;
    const advDmg = this.advDmg;
    for (let k = 0; k < count; k++) {
      const dx = px - aX[k]!;
      if (dx > r || dx < -r) continue;
      const dy = py - aY[k]!;
      if (dy > r || dy < -r) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 >= lim) continue;
      const i = aIdx[k]!;
      if (advDmg[i]! >= advs[i]!.hp) continue;
      const tLim = aTLim[k]!;
      const t = tLim > 0 && d2 < tLim;
      if (t && !taunt) {
        best = i;
        const d = isqrt(d2);
        bestD2Cap = d * d;
        taunt = true;
      } else if (t === taunt && (best < 0 || d2 < bestD2Cap)) {
        best = i;
        const d = isqrt(d2);
        bestD2Cap = d * d;
      }
    }
    return best;
  }

  private pickInjured(p: Vec, r: number): number {
    let best = -1;
    let bestMiss = 0;
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      if (a.downed || !within(p, a.pos, r)) continue;
      const miss = a.maxHP - a.hp - this.healed[i]!;
      if (miss > bestMiss) {
        best = i;
        bestMiss = miss;
      }
    }
    return best;
  }

  private pickNest(p: Vec, r: number): number {
    let best = -1;
    let bestD = 0;
    for (let i = 0; i < this.nests.length; i++) {
      const n = this.nests[i]!;
      if (!n.open || n.destroyed || this.nestDmg[i]! >= n.hp || !within(p, n.pos, r)) {
        continue;
      }
      const res = nearer(dist2(p, n.pos), best >= 0, bestD);
      if (res.ok) {
        best = i;
        bestD = res.d;
      }
    }
    return best;
  }

  private destroyNest(n: Nest): void {
    if (n.destroyed) return;
    if (this.setup.frontRenewalTrial) this.finishFrontRenewal(n, "destroyed");
    n.destroyed = true;
    n.open = false;
    let cancelledDirect = 0;
    if (this.setup.economyRules !== "none" && this.setup.cancelledWavePayoutTrial) {
      // Only already scheduled, not yet emitted ordinary heads of this origin.
      // Read stage and destroyed count before credit changes either of them.
      const stage = this.stage();
      for (const sp of this.pending) {
        if (sp.nest !== n.id) continue;
        for (const kind of sp.kinds) {
          if (tables.enemies[kind]!.role !== Role.Normal) continue;
          cancelledDirect += weightedLoot(
            killLoot(kind, stage, this.destroyed, this.tuning),
            sp.weight,
          );
        }
      }
    }
    if (this.setup.territoryLampTrial) {
      this.territoryLamps.push({
        id: n.id,
        pos: { ...n.pos },
        hp: TERRITORY_HP,
        maxHP: TERRITORY_HP,
        activeAt: this.tickNum + 1,
      });
    }
    this.credit(n.id, cancelledDirect);
    let write = 0;
    for (let i = 0; i < this.pending.length; i++) {
      const sp = this.pending[i]!;
      if (sp.nest !== n.id) {
        this.pending[write] = sp;
        write++;
      }
    }
    this.pending.length = write;
  }

  private credit(nestID: number, cancelledDirect = 0): void {
    this.destroyed++;
    const direct =
      this.setup.economyRules === "none"
        ? 0
        : this.setup.nestRewardTrial
          ? NEST_REWARD_TRIAL_CENTI
          : cancelledDirect;
    if (direct > 0) {
      this.loot += direct;
      this.rec.loot_nests_centi = (this.rec.loot_nests_centi ?? 0) + direct;
    }
    this.gain(shareOfNeed(this.depthTab, this.depth, this.tuning.depth_nest_permille));
    const choices: EscalationValue[] = [Escalation.Count];
    if (this.windowLen > this.tuning.min_window_ticks) {
      choices.push(Escalation.Interval);
    }
    if (
      !this.setup.nestComposition &&
      this.setup.strongAllowed &&
      this.tickNum >= 5 * TICKS_PER_MINUTE &&
      this.strongPct < this.tuning.strong_max_percent
    ) {
      choices.push(Escalation.Strong);
    }
    const esc = choices[this.rngEsc.intn(choices.length)]!;
    if (esc === Escalation.Count) {
      this.countEsc++;
    } else if (esc === Escalation.Interval) {
      this.windowLen -= this.tuning.window_step_ticks;
    } else if (esc === Escalation.Strong) {
      this.strongPct += this.tuning.strong_esc_points;
    }
    const rec: NestRecord = {
      nest: nestID,
      tick: this.tickNum,
      escalation: escalationName(esc),
    };
    this.rec.nests_destroyed.push(rec);
    this.event3(EV_NEST_DESTROY, nestID, esc, direct);
  }

  private arrive(): boolean {
    // mayArrive rules out most ticks without a look at each enemy (#200).
    if (this.mayArrive) this.takeArrivals();
    if (this.guildHP <= 0) {
      this.endRun(this.tickNum, END_FALL);
      return true;
    }
    return false;
  }

  private recordGuildIntrusion(effective: number): void {
    if (effective <= 0) return;
    this.guildIntrusionLoss += effective;
    this.lastGuildIntrusionTick = this.tickNum;
  }

  private takeArrivals(): void {
    const gx = this.guild.x;
    const gy = this.guild.y;
    const r = this.tuning.guild_reach_range;
    const lim = (r + 1) * (r + 1);
    const enemies = this.enemies;
    const ne = enemies.length;
    let write = 0;
    for (let i = 0; i < ne; i++) {
      const e = enemies[i]!;
      if (e.nest !== 0 && e.stride === 0) {
        const dx = e.pos.x - gx;
        if (dx <= r && dx >= -r) {
          const dy = e.pos.y - gy;
          if (dy <= r && dy >= -r && dx * dx + dy * dy < lim) {
            if (!this.setup.guildAttackEnabled) {
              const damage = e.attack * this.tuning.guild_damage_ratio;
              this.recordGuildIntrusion(Math.min(Math.max(0, this.guildHP), damage));
              this.guildHP -= damage;
              this.rec.arrivals++;
              this.event2(EV_ARRIVE, e.id, this.guildHP);
              continue;
            }
            if (!e.guildContact) {
              e.guildContact = true;
              this.rec.arrivals++;
              this.event2(EV_ARRIVE, e.id, this.guildHP);
            }
            // Same cooldown as a normal attack. An enemy killed this tick is
            // already absent from this list; an enemy who attacked an adventurer
            // cannot attack the guild again in the same tick.
            if (e.cooldown === 0) {
              // Individual combat keeps exponential growth. Structure pressure grows
              // linearly with the spawn stage and represented enemy count (#606).
              const persistent = this.setup.guildAttackRules === "persistent";
              const damage = persistent
                ? Math.trunc(
                    (tables.enemies[e.kind]!.attack *
                      (100 + e.stage * this.tuning.stat_step_percent) *
                      e.weight *
                      this.tuning.guild_damage_ratio) /
                      100000,
                  )
                : e.attack * this.tuning.guild_damage_ratio;
              const effective = Math.min(Math.max(0, this.guildHP), damage);
              this.recordGuildIntrusion(effective);
              this.guildHP -= persistent ? effective : damage;
              e.cooldown = tables.enemies[e.kind]!.interval;
              this.event3(EV_GUILD_HIT, e.id, damage, effective);
            }
          }
        }
      }
      enemies[write] = e;
      write++;
    }
    if (write !== ne) {
      this.enemies.length = write;
      this.enemyGridStale = true;
    }
  }

  private revive(): void {
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      if (a.downed && a.reviveAt === this.tickNum) {
        a.downed = false;
        a.hp = a.maxHP;
        a.pos = { x: this.guild.x, y: this.guild.y };
        a.cooldown = 0;
        a.healCD = 0;
        a.arrived = false;
        a.reviveAt = 0;
        this.event1(EV_REVIVE, a.id);
      }
    }
  }
}

/** Squads every setup had before #121; hashing the count only when it differs keeps those hashes. */
const LEGACY_SQUAD_COUNT = 4;

/** The longest walk that keeps its step, in ticks (2 seconds) and in map units (one terrain cell). */
const STRIDE_TICKS = 20;
const STRIDE_LENGTH = TERRAIN_CELL;

function cloneSetup(s: Setup): Setup {
  const jobLevels = canonicalJobLevels(s.job_levels);
  const abilityLevels = canonicalAbilityLevels(s.ability_levels);
  const ultimateLevels = canonicalUltimateLevels(s.ultimate_levels);
  return {
    unlocked: {
      jobs: [...s.unlocked.jobs],
      abilities: [...s.unlocked.abilities],
    },
    squad_jobs: [...s.squad_jobs],
    ...(s.squad_limit !== undefined ? { squad_limit: s.squad_limit } : {}),
    start: s.start.map((m) => ({ ...m })),
    abilities: s.abilities.map((a) => ({ ...a })),
    ...(s.ability_slots !== undefined ? { ability_slots: { ...s.ability_slots } } : {}),
    ...(s.ability_rules !== undefined ? { ability_rules: s.ability_rules } : {}),
    ...(s.ultimate_jobs !== undefined ? { ultimate_jobs: [...s.ultimate_jobs] } : {}),
    ...(jobLevels !== undefined ? { job_levels: jobLevels } : {}),
    ...(abilityLevels !== undefined ? { ability_levels: abilityLevels } : {}),
    ...(s.ability_tp_trial === true ? { ability_tp_trial: true } : {}),
    ...(ultimateLevels !== undefined ? { ultimate_levels: ultimateLevels } : {}),
    ...(s.enemy_kinds !== undefined ? { enemy_kinds: [...s.enemy_kinds] } : {}),
    ...(s.nest_composition !== undefined ? { nest_composition: s.nest_composition } : {}),
    ...(s.nest_composition_rules !== undefined
      ? { nest_composition_rules: s.nest_composition_rules }
      : {}),
    ...(s.guild_attack_rules !== undefined ? { guild_attack_rules: s.guild_attack_rules } : {}),
    ...(s.guild_attack_trial !== undefined ? { guild_attack_trial: s.guild_attack_trial } : {}),
    ...(s.nest_reward_trial !== undefined ? { nest_reward_trial: s.nest_reward_trial } : {}),
    ...(s.cancelled_wave_payout_trial !== undefined
      ? { cancelled_wave_payout_trial: s.cancelled_wave_payout_trial }
      : {}),
    ...(s.territory_rules !== undefined ? { territory_rules: s.territory_rules } : {}),
    ...(s.economy_rules !== undefined ? { economy_rules: s.economy_rules } : {}),
    ...(s.territory_lamp_trial !== undefined
      ? { territory_lamp_trial: s.territory_lamp_trial }
      : {}),
    ...(s.territory_site_strike_trial !== undefined
      ? { territory_site_strike_trial: s.territory_site_strike_trial }
      : {}),
    ...(s.territory_site_strike_guild_normalized !== undefined
      ? { territory_site_strike_guild_normalized: s.territory_site_strike_guild_normalized }
      : {}),
    ...(s.front_renewal_trial !== undefined ? { front_renewal_trial: s.front_renewal_trial } : {}),
    ...(s.ranged_standoff_trial !== undefined
      ? { ranged_standoff_trial: s.ranged_standoff_trial }
      : {}),
    ...(s.apex_kinds !== undefined ? { apex_kinds: [...s.apex_kinds] } : {}),
    ...(s.no_boss !== undefined ? { no_boss: s.no_boss } : {}),
    ...(s.tuning !== undefined ? { tuning: { ...s.tuning } } : {}),
  };
}

/**
 * An ordinary enemy's ともしび in 1/100 units (prototype-spec §5.1.9). Only those
 * rows have `loot`; a Hikui pays apex_loot.
 */
function killLoot(kind: number, stage: number, destroyed: number, t: Tuning): number {
  const base = (1 + Math.trunc(stage / 3)) * (tables.enemies[kind]!.loot ?? 0);
  return Math.trunc((base * (100 + t.nest_loot_bonus * destroyed) * t.kill_loot_percent) / 100);
}

function weightedLoot(gain: number, weight: number): number {
  return weight === 1000 ? gain : Math.trunc((gain * weight) / 1000);
}

export function newSim(cfg: Config, eventSink?: EventSink): Sim {
  return new Sim(cfg, eventSink);
}

export function runSim(cfg: Config, inputs: readonly Command[] = []): Result {
  const errs = validateConfig(cfg);
  if (errs.length > 0) {
    throw new Error(errs.join("\n"));
  }
  for (let i = 0; i < inputs.length; i++) {
    const c = inputs[i]!;
    if (c.tick < 0 || (i > 0 && c.tick < inputs[i - 1]!.tick)) {
      throw new Error(ERR_INPUT_ORDER);
    }
  }
  const s = new Sim(cfg);
  let i = 0;
  while (!s.over()) {
    let j = i;
    const t = s.tick();
    while (j < inputs.length && inputs[j]!.tick === t) {
      j++;
    }
    s.step(i === j ? [] : inputs.slice(i, j));
    i = j;
  }
  return s.result();
}
