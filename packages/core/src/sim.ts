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
  OrderKind,
  RejectReason,
  onMap,
  orderKindName,
  type Command,
  type Order,
  type RejectReasonValue,
  type Vec,
} from "./command.js";
import { applyEffectToStats, createEmptyAdvStats, hitDamage, type AdvStats } from "./effects.js";
import {
  Rng,
  STREAM_BOSS,
  STREAM_ESCALATION,
  STREAM_MID_BOSS,
  STREAM_PLACEMENT,
  STREAM_SPAWN,
  angleDiff,
  dist2,
  isqrt,
  nearer,
  polar,
  stepToward,
  within,
} from "./num.js";
import {
  ADVENTURER_SPEED,
  AGGRO_RANGE,
  AT_GUILD_RADIUS,
  BOSS_FORECAST_TICKS,
  BOSS_LATEST_TICK,
  BOSS_NESTS,
  BOSS_RADIUS,
  BOSS_SCORE_PER_SECOND,
  BURST_MAX_TARGETS,
  COMMANDS_PER_MIN,
  COUNT_ESC_PERCENT,
  DETOUR_ANGLE,
  DETOUR_RADIUS,
  ENEMY_BOSS,
  ENEMY_NORMAL,
  ENEMY_STRONG,
  Escalation,
  FIRST_WINDOW_START,
  GUILD_DAMAGE_RATIO,
  GUILD_DURABILITY,
  GUILD_MAX_RADIUS,
  GUILD_REACH_RANGE,
  HEAL_INTERVAL,
  LOOT_PER_TICK,
  MID_BOSS_COUNT,
  MID_BOSS_KINDS,
  MID_BOSS_MIN_ANGLE_GAP,
  MID_BOSS_RADIUS,
  MIN_WINDOW_TICKS,
  NEST_ATTACK_RANGE,
  NEST_BASE_HP,
  NEST_FORECAST_TICKS,
  NEST_LOOT_BONUS,
  NEST_MIN_ANGLE_GAP,
  NEST_RING_RADIUS,
  NODE_JOB_CHANGE_IDX,
  NODE_REVIVE_IDX,
  NODE_UPGRADE_IDX,
  ORDER_START_TICKS,
  QUICK_CAST_CAP,
  REVIVE_TICKS,
  RUN_TICKS,
  SMALL_NEST_HP,
  SMALL_NEST_RADIUS,
  SPAWN_MULT,
  SPAWN_PER_WINDOW,
  SPLASH_MAX_TARGETS,
  SQUAD_COUNT,
  START_OPEN_NESTS,
  START_WINDOW_TICKS,
  STAT_MULT,
  STRONG_ESC_POINTS,
  STRONG_MAX_PERCENT,
  SWARM_MAX,
  SWARM_MIN,
  TICKS_PER_MINUTE,
  TICKS_PER_SECOND,
  WINDOW_DECIDE_AHEAD,
  WINDOW_STEP_TICKS,
  adventurerStats,
  bandPercent,
  enemyKindName,
  escalationName,
  jobName,
  openNestTarget,
  recruitCost,
  recruitNode,
  reviveCost,
  stageAt,
  tables,
  type EscalationValue,
} from "./params.js";
import {
  EV_ARRIVE,
  EV_BOSS_FORECAST,
  EV_COMMAND,
  EV_DOWN,
  EV_FALL,
  EV_JOB_CHANGE,
  EV_KILL,
  EV_NEST_DESTROY,
  EV_NEST_FORECAST,
  EV_NEST_OPEN,
  EV_RECRUIT,
  EV_REJECT,
  EV_REVIVE,
  EV_SPAWN,
  EV_START,
  EV_WIN,
  EV_WINDOW,
  FORMAT_VERSION,
  type NestRecord,
  type NodeSpend,
  type Rejection,
  type Result,
  type RunRecord,
} from "./result.js";
import {
  defaultSetup,
  resolveSetup,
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
  BossView,
  EnemyView,
  MarkerView,
  NestView,
  SquadView,
  View,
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
  pos: Vec;
  hp: number;
  maxHP: number;
  attack: number;
  cooldown: number;
  healCD: number;
  downed: boolean;
  reviveAt: number;
  stopUntil: number;
  arrived: boolean;
}

interface Enemy {
  id: number;
  kind: number;
  stage: number;
  nest: number;
  pos: Vec;
  hp: number;
  maxHP: number;
  attack: number;
  cooldown: number;
  detour: boolean;
  waypoint: Vec;
  owner: number;
  home: Vec;
  leash: number;
  leg: number;
  slowUntil: number;
  slowPct: number;
  nextEscort: number;
}

interface Nest {
  id: number;
  small: boolean;
  angle: number;
  pos: Vec;
  open: boolean;
  opensAt: number;
  destroyed: boolean;
  hp: number;
  maxHP: number;
}

interface Spawn {
  tick: number;
  nest: number;
  swarm: boolean;
  detour: number;
  kinds: number[];
  position: Vec;
}

interface Burst {
  pos: Vec;
  dmg: number;
  radius: number;
}

const BOSS_NONE = 0;
const BOSS_FORECAST = 1;
const BOSS_PRESENT = 2;
const BOSS_DEAD = 3;

const END_FALL = 0;
const END_TIME = 1;
const END_BOSS = 2;

export class Sim {
  private readonly seed: number;
  private readonly setup: ResolvedSetup;
  private tickNum = 0;
  private overFlag = false;
  private wonFlag = false;

  private readonly rngPlace: Rng;
  private readonly rngSpawn: Rng;
  private readonly rngEsc: Rng;
  private readonly rngMid: Rng;
  private readonly rngBoss: Rng;

  private readonly guild: Vec;
  private guildHP = GUILD_DURABILITY;

  private readonly nests: Nest[] = [];
  private readonly advs: Adventurer[] = [];
  private enemies: Enemy[] = [];
  private readonly squads: [Order, Order, Order, Order];
  private readonly orderTick: [number, number, number, number];
  private pending: Spawn[] = [];

  private nextAdvID = 0;
  private nextEnemyID = 0;
  private nextNestID = 0;

  private nextWindow = FIRST_WINDOW_START;
  private windowLen = START_WINDOW_TICKS;
  private carry = 0;
  private countEsc = 0;
  private strongPct = 0;

  private bossState = BOSS_NONE;
  private bossPos: Vec = { x: 0, y: 0 };
  private bossAt = 0;

  private loot = 0;
  private kills = 0;
  private destroyed = 0;
  private revivals = 0;
  private fellTick = -1;
  private endTick = -1;

  private cmdMinute = 0;
  private cmdUsed = 0;

  private readonly inputLog: Command[] = [];
  private readonly rec: RunRecord;
  private readonly hash: U64 = { hi: FNV_OFFSET_HI, lo: FNV_OFFSET_LO };

  // Scratch buffers reused every tick.
  private movesX: number[] = [];
  private movesY: number[] = [];
  private reached: boolean[] = [];
  private advDmg: number[] = [];
  private enemyDmg: number[] = [];
  private healed: number[] = [];
  private nestDmg: number[] = [];
  private st: AdvStats[] = [];
  private takenPM: number[] = [];
  private hitOf: number[] = [];
  private bursts: Burst[] = [];
  private readonly freeAngles = new Int32Array(360);
  private readonly splashPicked = new Int32Array(SPLASH_MAX_TARGETS);
  private readonly splashPickedD2 = new Array<number>(SPLASH_MAX_TARGETS).fill(0);
  private readonly burstPicked = new Int32Array(BURST_MAX_TARGETS);
  private readonly burstPickedD2 = new Array<number>(BURST_MAX_TARGETS).fill(0);
  private readonly speedPctRef = { v: 0 };

  constructor(cfg: Config) {
    const { resolved, errors } = resolveSetup(configSetup(cfg));
    if (errors.length > 0) {
      throw new Error(errors.join("\n"));
    }
    this.seed = cfg.seed;
    this.setup = resolved;

    const seedU64 = seedToU64(cfg.seed);
    this.rngPlace = new Rng(seedU64, STREAM_PLACEMENT);
    this.rngSpawn = new Rng(seedU64, STREAM_SPAWN);
    this.rngEsc = new Rng(seedU64, STREAM_ESCALATION);
    this.rngMid = new Rng(seedU64, STREAM_MID_BOSS);
    this.rngBoss = new Rng(seedU64, STREAM_BOSS);

    const lootSpent: NodeSpend[] = tables.nodes.map((n) => ({
      node: n.name,
      count: 0,
      loot_centi: 0,
    }));
    this.rec = {
      loot_time_centi: 0,
      loot_kills_centi: 0,
      loot_spent: lootSpent,
      nests_destroyed: [],
      guild_fell_tick: -1,
      destroyed_by_time: false,
      end_tick: -1,
      boss_forecast_tick: -1,
      boss_appear_tick: -1,
      boss_kill_tick: -1,
      commands_accepted: 0,
      rejected: [],
      spawned: 0,
      spawn_decided: 0,
      spawn_windows_without_nest: 0,
      arrivals: 0,
      downs: 0,
    };

    const r = isqrt(this.rngPlace.intn(GUILD_MAX_RADIUS * GUILD_MAX_RADIUS));
    this.guild = polar({ x: 0, y: 0 }, r, this.rngPlace.intn(360));
    this.event2(EV_START, this.guild.x, this.guild.y);

    this.newNest(true);
    while (this.nests.length < START_OPEN_NESTS) {
      this.newNest(false);
    }
    for (let i = 0; i < this.nests.length; i++) {
      this.openNest(this.nests[i]!);
    }
    this.placeMidBosses();

    this.squads = [
      { kind: OrderKind.Move, point: { x: this.guild.x, y: this.guild.y } },
      { kind: OrderKind.Move, point: { x: this.guild.x, y: this.guild.y } },
      { kind: OrderKind.Move, point: { x: this.guild.x, y: this.guild.y } },
      { kind: OrderKind.Move, point: { x: this.guild.x, y: this.guild.y } },
    ];
    this.orderTick = [
      -ORDER_START_TICKS,
      -ORDER_START_TICKS,
      -ORDER_START_TICKS,
      -ORDER_START_TICKS,
    ];

    for (const m of resolved.start) {
      this.addAdventurer(m.squad, jobIndex(tables, m.job));
    }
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
        ...(c.node !== undefined && c.node !== "" ? { node: c.node } : {}),
        ...(c.job !== undefined && c.job !== "" ? { job: c.job } : {}),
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
        ...(raw.node !== undefined && raw.node !== "" ? { node: raw.node } : {}),
        ...(raw.job !== undefined && raw.job !== "" ? { job: raw.job } : {}),
      };
      this.inputLog.push(c);
      this.command(i, c);
    }
    this.updateNests();
    this.updateBoss();
    this.decideWindow();
    this.spawnDue();
    this.spawnEscorts();
    this.coolDown();
    this.move();
    this.attack();
    if (this.wonFlag) {
      this.endRun(this.tickNum, END_BOSS);
      return;
    }
    if (this.arrive()) {
      return;
    }
    this.revive();
    this.loot += LOOT_PER_TICK;
    this.rec.loot_time_centi += LOOT_PER_TICK;

    this.tickNum++;
    if (this.tickNum >= RUN_TICKS) {
      this.endRun(RUN_TICKS, END_TIME);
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

    for (let q = 0; q < SQUAD_COUNT; q++) {
      const o = this.squads[q]!;
      fnvInt(h, o.kind);
      fnvInt(h, o.point.x);
      fnvInt(h, o.point.y);
    }
    fnvInt(h, this.revivals);
    fnvInt(h, this.bossState);
    fnvInt(h, this.bossAt);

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
      fnvInt(h, a.stopUntil);
      fnvInt(h, a.arrived ? 1 : 0);
    }
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i]!;
      fnvInt(h, e.id);
      fnvInt(h, e.pos.x);
      fnvInt(h, e.pos.y);
      fnvInt(h, e.hp);
      fnvInt(h, e.cooldown);
      fnvInt(h, e.leg);
      fnvInt(h, e.slowUntil);
      fnvInt(h, e.nextEscort);
    }
    for (let i = 0; i < this.nests.length; i++) {
      const n = this.nests[i]!;
      fnvInt(h, n.id);
      fnvInt(h, n.hp);
    }
    return h;
  }

  result(): Result {
    const scoreKills = this.kills;
    const scoreNests = this.destroyed * 20;
    const scoreBoss = this.wonFlag
      ? Math.trunc((RUN_TICKS - this.rec.boss_kill_tick) / TICKS_PER_SECOND) * BOSS_SCORE_PER_SECOND
      : 0;
    return {
      format_version: FORMAT_VERSION,
      seed: this.seed,
      won: this.wonFlag,
      fell_tick: this.fellTick,
      end_tick: this.endTick,
      boss_kill_tick: this.rec.boss_kill_tick,
      score: scoreKills + scoreNests + scoreBoss,
      score_kills: scoreKills,
      score_nests: scoreNests,
      score_boss: scoreBoss,
      kills: this.kills,
      nests_destroyed: this.destroyed,
      adventurers: this.advs.length,
      loot: Math.trunc(this.loot / 100),
      hash: this.stateHashHex(),
      record: {
        loot_time_centi: this.rec.loot_time_centi,
        loot_kills_centi: this.rec.loot_kills_centi,
        loot_spent: this.rec.loot_spent.map((s) => ({
          node: s.node,
          count: s.count,
          loot_centi: s.loot_centi,
        })),
        nests_destroyed: this.rec.nests_destroyed.map((n) => ({ ...n })),
        guild_fell_tick: this.rec.guild_fell_tick,
        destroyed_by_time: this.rec.destroyed_by_time,
        end_tick: this.rec.end_tick,
        boss_forecast_tick: this.rec.boss_forecast_tick,
        boss_appear_tick: this.rec.boss_appear_tick,
        boss_kill_tick: this.rec.boss_kill_tick,
        commands_accepted: this.rec.commands_accepted,
        rejected: this.rec.rejected.map((r) => ({ ...r })),
        spawned: this.rec.spawned,
        spawn_decided: this.rec.spawn_decided,
        spawn_windows_without_nest: this.rec.spawn_windows_without_nest,
        arrivals: this.rec.arrivals,
        downs: this.rec.downs,
      },
    };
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
      });
    }

    const markers: MarkerView[] = [];
    for (let i = 0; i < this.pending.length; i++) {
      const sp = this.pending[i]!;
      if (sp.tick - this.tickNum > WINDOW_DECIDE_AHEAD) continue;
      markers.push({
        tick: sp.tick,
        nest: sp.nest,
        pos: { x: sp.position.x, y: sp.position.y },
        swarm: sp.swarm,
        count: sp.kinds.length,
      });
    }

    const enemies: EnemyView[] = [];
    let boss: BossView | undefined;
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
      if (e.kind === ENEMY_BOSS) {
        boss = {
          pos: { x: e.pos.x, y: e.pos.y },
          appears_at: this.bossAt,
          present: true,
          hp: e.hp,
          max_hp: e.maxHP,
        };
      }
    }
    if (this.bossState === BOSS_FORECAST) {
      const hp = tables.enemies[ENEMY_BOSS]!.hp;
      boss = {
        pos: { x: this.bossPos.x, y: this.bossPos.y },
        appears_at: this.bossAt,
        present: false,
        hp,
        max_hp: hp,
      };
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
        range: rng,
        interval,
        downed: a.downed,
        ...(a.downed ? { revive_at: a.reviveAt } : {}),
        ...(a.stopUntil > this.tickNum ? { stopped_until: a.stopUntil } : {}),
      };
      adventurers.push(av);
    }

    const squadsArr: SquadView[] = [];
    for (let q = 0; q < SQUAD_COUNT; q++) {
      const o = this.squads[q]!;
      let members = 0;
      let downed = 0;
      for (let i = 0; i < this.advs.length; i++) {
        if (this.advs[i]!.squad === q + 1) {
          members++;
          if (this.advs[i]!.downed) downed++;
        }
      }
      squadsArr.push({
        order: orderKindName(o.kind),
        point: { x: o.point.x, y: o.point.y },
        job: jobName(this.setup.squadJob[q]!),
        members,
        downed,
        upgrade_cost: this.upgradeCost(q + 1),
      });
    }

    const commandsUsed =
      this.cmdMinute === Math.trunc(this.tickNum / TICKS_PER_MINUTE) ? this.cmdUsed : 0;
    const recCost = this.advs.length < recruitNode().limit ? recruitCost(this.advs.length) : 0;

    return {
      tick: this.tickNum,
      stage: stageAt(this.tickNum),
      loot: Math.trunc(this.loot / 100),
      guild: { x: this.guild.x, y: this.guild.y },
      guild_durability: this.guildHP,
      nests,
      markers,
      enemies,
      adventurers,
      squads: [squadsArr[0]!, squadsArr[1]!, squadsArr[2]!, squadsArr[3]!],
      ...(boss !== undefined ? { boss } : {}),
      recruit_cost: recCost,
      job_change_cost: this.nodeCost(NODE_JOB_CHANGE_IDX, 1),
      revive_cost: this.nodeCost(NODE_REVIVE_IDX, 1),
      commands_used: commandsUsed,
      command_cap: COMMANDS_PER_MIN,
      kills: this.kills,
      nests_destroyed: this.destroyed,
    };
  }

  private viewRange(a: Adventurer): { rng: number; interval: number } {
    const j = tables.jobs[a.job]!;
    let rng = j.range;
    let quick = 0;
    const apply = (e: Effect): void => {
      if (e.cond !== Condition.Always) return;
      if (e.kind === EffectKind.Range) {
        rng += e.amount;
      } else if (e.kind === EffectKind.QuickCast) {
        quick += e.amount;
      }
    };
    this.forEachEffect(a, apply);
    const cut = Math.min(quick * (a.stage - 1), QUICK_CAST_CAP);
    return {
      rng,
      interval: Math.max(Math.trunc((j.interval * (100 - cut)) / 100), 1),
    };
  }

  private event1(kind: number, v1: number): void {
    fnvInt(this.hash, this.tickNum);
    fnvInt(this.hash, kind);
    fnvInt(this.hash, v1);
  }

  private event2(kind: number, v1: number, v2: number): void {
    fnvInt(this.hash, this.tickNum);
    fnvInt(this.hash, kind);
    fnvInt(this.hash, v1);
    fnvInt(this.hash, v2);
  }

  private event3(kind: number, v1: number, v2: number, v3: number): void {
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
    if (how === END_BOSS) {
      this.event1(EV_WIN, tick);
      return;
    }
    this.fellTick = tick;
    this.rec.guild_fell_tick = tick;
    this.rec.destroyed_by_time = how === END_TIME;
    this.event2(EV_FALL, tick, this.guildHP);
  }

  private validateCommand(c: Command): RejectReasonValue | "" {
    if (c.type !== CommandType.Move && c.type !== CommandType.Run && c.type !== CommandType.Buy) {
      return RejectReason.UnknownType;
    }
    if (c.squad < 1 || c.squad > SQUAD_COUNT) {
      return RejectReason.UnknownSquad;
    }
    if (c.type !== CommandType.Buy) {
      if (c.point === undefined) {
        return RejectReason.MissingPoint;
      }
      if (!onMap(c.point)) {
        return RejectReason.OutsideMap;
      }
      return "";
    }
    const node = nodeIndex(tables, c.node ?? "");
    if (node < 0) {
      return RejectReason.UnknownNode;
    }
    switch (tables.nodes[node]!.kind) {
      case NodeKind.Recruit:
        if (this.advs.length >= recruitNode().limit) {
          return RejectReason.MaxAdventure;
        }
        break;
      case NodeKind.Upgrade:
        if (this.squadSize(c.squad) === 0) {
          return RejectReason.EmptySquad;
        }
        break;
      case NodeKind.JobChange: {
        const j = jobIndex(tables, c.job ?? "");
        if (j < 0) {
          return RejectReason.UnknownJob;
        }
        if (!this.setup.jobUnlocked[j]) {
          return RejectReason.LockedJob;
        }
        if (this.changeCandidate(c.squad, j) < 0) {
          return RejectReason.NoneToChange;
        }
        break;
      }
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
      if (this.cmdUsed >= COMMANDS_PER_MIN) {
        reason = RejectReason.CommandCap;
      }
    }
    if (reason !== "") {
      const rej: Rejection = {
        tick: this.tickNum,
        index,
        type: c.type,
        ...(c.node !== undefined && c.node !== "" ? { node: c.node } : {}),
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
      this.squads[q] = { kind, point: { x: c.point!.x, y: c.point!.y } };
      this.orderTick[q] = this.tickNum;
      for (let i = 0; i < this.advs.length; i++) {
        if (this.advs[i]!.squad === c.squad) {
          this.advs[i]!.arrived = false;
        }
      }
    } else if (c.type === CommandType.Buy) {
      this.buy(nodeIndex(tables, c.node ?? ""), c);
    }
    this.event2(EV_COMMAND, index, c.squad);
  }

  private buy(node: number, c: Command): void {
    const cost = this.nodeCost(node, c.squad) * 100;
    this.loot -= cost;
    const sp = this.rec.loot_spent[node]!;
    sp.count++;
    sp.loot_centi += cost;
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
          const st = adventurerStats(a.job, a.stage);
          a.maxHP = st.hp;
          a.attack = st.attack;
          if (!a.downed) {
            a.hp += a.maxHP - oldHP;
          }
        }
        break;
      case NodeKind.JobChange: {
        const job = jobIndex(tables, c.job ?? "");
        const a = this.advs[this.changeCandidate(c.squad, job)]!;
        const oldMax = a.maxHP;
        a.job = job;
        const st = adventurerStats(job, a.stage);
        a.maxHP = st.hp;
        a.attack = st.attack;
        a.hp = Math.max(Math.trunc((a.hp * a.maxHP) / oldMax), 1);
        a.stopUntil = this.tickNum + tables.nodes[node]!.stopTicks;
        a.cooldown = 0;
        a.healCD = 0;
        this.event2(EV_JOB_CHANGE, a.id, job);
        break;
      }
      case NodeKind.Revive: {
        const a = this.advs[this.reviveCandidate(c.squad)]!;
        a.downed = false;
        a.hp = a.maxHP;
        a.cooldown = 0;
        a.healCD = 0;
        a.arrived = false;
        a.reviveAt = 0;
        this.revivals++;
        this.event2(EV_REVIVE, a.id, 1);
        break;
      }
    }
  }

  private nodeCost(node: number, squad: number): number {
    const n = tables.nodes[node]!;
    switch (n.kind) {
      case NodeKind.Recruit:
        return recruitCost(this.advs.length);
      case NodeKind.Upgrade: {
        let c = 0;
        let count = 0;
        for (let i = 0; i < this.advs.length; i++) {
          if (this.advs[i]!.squad === squad) {
            const st = this.advs[i]!.stage;
            c += Math.trunc((st * (st + 1)) / 2) * n.cost;
            count++;
          }
        }
        if (count > 0) {
          const minCount = Math.trunc((this.advs.length + 1) / 2);
          if (count < minCount) {
            c = Math.trunc((c * minCount + count - 1) / count);
          }
        }
        return c;
      }
      case NodeKind.JobChange:
        return n.cost;
      case NodeKind.Revive:
        return reviveCost(this.advs.length, this.revivals);
    }
    return 0;
  }

  private upgradeCost(squad: number): number {
    return this.nodeCost(NODE_UPGRADE_IDX, squad);
  }

  private changeCandidate(squad: number, job: number): number {
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      if (a.squad === squad && !a.downed && a.job !== job && a.stopUntil <= this.tickNum) {
        return i;
      }
    }
    return -1;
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

  private addAdventurer(squad: number, job: number): void {
    this.nextAdvID++;
    const st = adventurerStats(job, 1);
    this.advs.push({
      id: this.nextAdvID,
      job,
      squad,
      stage: 1,
      pos: { x: this.guild.x, y: this.guild.y },
      hp: st.hp,
      maxHP: st.hp,
      attack: st.attack,
      cooldown: 0,
      healCD: 0,
      downed: false,
      reviveAt: 0,
      stopUntil: 0,
      arrived: false,
    });
    this.event3(EV_RECRUIT, this.nextAdvID, squad, job);
  }

  private nestByID(id: number): Nest | undefined {
    if (id < 1 || id > this.nests.length) {
      return undefined;
    }
    return this.nests[id - 1];
  }

  private newNest(small: boolean): Nest {
    let n = 0;
    for (let d = 0; d < 360; d++) {
      let ok = true;
      for (let i = 0; i < this.nests.length; i++) {
        const o = this.nests[i]!;
        if (!o.destroyed && angleDiff(d, o.angle) < NEST_MIN_ANGLE_GAP) {
          ok = false;
          break;
        }
      }
      if (ok) {
        this.freeAngles[n] = d;
        n++;
      }
    }
    const angle = this.freeAngles[this.rngPlace.intn(n)]!;
    const r = small ? SMALL_NEST_RADIUS : NEST_RING_RADIUS;
    this.nextNestID++;
    const nn: Nest = {
      id: this.nextNestID,
      small,
      angle,
      pos: polar(this.guild, r, angle),
      open: false,
      opensAt: this.tickNum + NEST_FORECAST_TICKS,
      destroyed: false,
      hp: 0,
      maxHP: 0,
    };
    this.nests.push(nn);
    this.event2(EV_NEST_FORECAST, nn.id, angle);
    return nn;
  }

  private openNest(n: Nest): void {
    n.open = true;
    n.opensAt = this.tickNum;
    if (n.small) {
      n.maxHP = SMALL_NEST_HP;
    } else {
      n.maxHP = Math.trunc((NEST_BASE_HP * STAT_MULT[stageAt(this.tickNum)]!) / 1000);
    }
    n.hp = n.maxHP;
    this.event2(EV_NEST_OPEN, n.id, n.maxHP);
  }

  private placeMidBosses(): void {
    const angles: number[] = [];
    for (let c = 0; c < MID_BOSS_COUNT; c++) {
      let n = 0;
      for (let d = 0; d < 360; d++) {
        let ok = true;
        for (let i = 0; i < angles.length; i++) {
          if (angleDiff(d, angles[i]!) < MID_BOSS_MIN_ANGLE_GAP) {
            ok = false;
            break;
          }
        }
        if (ok) {
          this.freeAngles[n] = d;
          n++;
        }
      }
      const angle = this.freeAngles[this.rngMid.intn(n)]!;
      angles.push(angle);
      const kind = MID_BOSS_KINDS[this.rngMid.intn(MID_BOSS_KINDS.length)]!;
      this.addEnemy(kind, 0, polar(this.guild, MID_BOSS_RADIUS, angle));
    }
  }

  private addEnemy(kind: number, stage: number, pos: Vec): number {
    const d = tables.enemies[kind]!;
    let hp = d.hp;
    let atk = d.attack;
    let st = stage;
    if (d.scales) {
      const mult = STAT_MULT[st]!;
      hp = Math.trunc((hp * mult) / 1000);
      atk = Math.trunc((atk * mult) / 1000);
    } else {
      st = 0;
    }
    this.nextEnemyID++;
    this.enemies.push({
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
      owner: 0,
      home: { x: pos.x, y: pos.y },
      leash: 0,
      leg: 0,
      slowUntil: 0,
      slowPct: 0,
      nextEscort: this.tickNum,
    });
    this.rec.spawned++;
    this.event2(EV_SPAWN, this.nextEnemyID, (kind << 8) | st);
    return this.enemies.length - 1;
  }

  private updateNests(): void {
    let live = 0;
    for (let i = 0; i < this.nests.length; i++) {
      const n = this.nests[i]!;
      if (n.destroyed) continue;
      live++;
      if (!n.open && n.opensAt === this.tickNum) {
        this.openNest(n);
      }
    }
    const target = openNestTarget(this.tickNum);
    while (live < target) {
      this.newNest(false);
      live++;
    }
  }

  private updateBoss(): void {
    if (this.setup.noBoss) return;
    if (this.bossState === BOSS_NONE) {
      if (this.destroyed < BOSS_NESTS && this.tickNum < BOSS_LATEST_TICK - BOSS_FORECAST_TICKS) {
        return;
      }
      this.bossState = BOSS_FORECAST;
      this.bossAt = this.tickNum + BOSS_FORECAST_TICKS;
      this.bossPos = polar(this.guild, BOSS_RADIUS, this.rngBoss.intn(360));
      this.rec.boss_forecast_tick = this.tickNum;
      this.event2(EV_BOSS_FORECAST, this.bossPos.x, this.bossPos.y);
    } else if (this.bossState === BOSS_FORECAST) {
      if (this.tickNum < this.bossAt) return;
      this.bossState = BOSS_PRESENT;
      this.rec.boss_appear_tick = this.tickNum;
      this.addEnemy(ENEMY_BOSS, 0, this.bossPos);
    }
  }

  private decideWindow(): void {
    if (this.tickNum !== this.nextWindow - WINDOW_DECIDE_AHEAD) {
      return;
    }
    const start = this.nextWindow;
    const length = this.windowLen;
    this.nextWindow += length;
    if (start >= RUN_TICKS) {
      return;
    }
    const minute = Math.trunc(start / TICKS_PER_MINUTE);
    let amount = Math.trunc((SPAWN_PER_WINDOW * SPAWN_MULT[minute]!) / 1000);
    amount = Math.trunc((amount * (100 + COUNT_ESC_PERCENT * this.countEsc)) / 100);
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
    const total = Math.trunc(this.carry / 1000);
    this.carry = this.carry % 1000;
    this.rec.spawn_decided += total;
    this.event2(EV_WINDOW, start, total);

    const counts = new Int32Array(open.length);
    for (let i = 0; i < total; i++) {
      const idx = this.rngSpawn.intn(open.length);
      counts[idx] = counts[idx]! + 1;
    }
    const swarmPct = bandPercent(start, 20, 40, 60);
    const detourPct = bandPercent(start, 10, 25, 25);
    const newSpawns: { spawn: Spawn; order: number }[] = [];
    for (let i = 0; i < open.length; i++) {
      const k = counts[i]!;
      if (k === 0) continue;
      const nn = this.nestByID(open[i]!)!;
      const swarm = this.rngSpawn.percent(swarmPct) && k >= SWARM_MIN;
      if (swarm) {
        const groups = Math.trunc((k + SWARM_MAX - 1) / SWARM_MAX);
        for (let g = 0; g < groups; g++) {
          let size = Math.trunc(k / groups);
          if (g < k % groups) {
            size++;
          }
          newSpawns.push({
            spawn: this.newSpawn(nn, start, true, size, detourPct),
            order: newSpawns.length,
          });
        }
      } else {
        for (let s = 0; s < k; s++) {
          const t = start + this.rngSpawn.intn(length);
          newSpawns.push({
            spawn: this.newSpawn(nn, t, false, 1, detourPct),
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

  private newSpawn(n: Nest, tick: number, swarm: boolean, size: number, detourPct: number): Spawn {
    let detour = 0;
    if (!n.small && this.rngSpawn.percent(detourPct)) {
      detour = this.rngSpawn.intn(2) === 0 ? -1 : 1;
    }
    const kinds = new Array<number>(size);
    for (let i = 0; i < size; i++) {
      kinds[i] = this.rngSpawn.percent(this.strongPct) ? ENEMY_STRONG : ENEMY_NORMAL;
    }
    return {
      tick,
      nest: n.id,
      swarm,
      detour,
      kinds,
      position: { x: n.pos.x, y: n.pos.y },
    };
  }

  private spawnDue(): void {
    let n = 0;
    while (n < this.pending.length && this.pending[n]!.tick === this.tickNum) {
      n++;
    }
    if (n === 0) return;
    const stage = stageAt(this.tickNum);
    for (let p = 0; p < n; p++) {
      const sp = this.pending[p]!;
      const nn = this.nestByID(sp.nest)!;
      for (let j = 0; j < sp.kinds.length; j++) {
        const idx = this.addEnemy(sp.kinds[j]!, stage, sp.position);
        const e = this.enemies[idx]!;
        e.nest = sp.nest;
        if (sp.detour !== 0) {
          e.detour = true;
          e.waypoint = polar(this.guild, DETOUR_RADIUS, nn.angle + sp.detour * DETOUR_ANGLE);
        }
        this.event3(EV_SPAWN, e.id, sp.nest, sp.detour);
      }
    }
    this.pending.splice(0, n);
  }

  private spawnEscorts(): void {
    const stage = stageAt(this.tickNum);
    const n = this.enemies.length;
    for (let i = 0; i < n; i++) {
      const o = this.enemies[i]!;
      const d = tables.enemies[o.kind]!;
      if (d.escortCount === 0 || this.tickNum < o.nextEscort) {
        continue;
      }
      o.nextEscort = this.tickNum + d.escortEvery;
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
  }

  private coolDown(): void {
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      if (a.cooldown > 0) a.cooldown--;
      if (a.healCD > 0) a.healCD--;
    }
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i]!;
      if (e.cooldown > 0) e.cooldown--;
    }
  }

  private stopped(a: Adventurer): boolean {
    return a.stopUntil > this.tickNum;
  }

  private forEachEffect(a: Adventurer, fn: (e: Effect) => void): void {
    const j = tables.jobs[a.job]!;
    for (let i = 0; i < j.effects.length; i++) {
      fn(j.effects[i]!);
    }
    const ab = this.setup.abilityOf[a.job]!;
    if (ab >= 0) {
      const effs = tables.abilities[ab]!.effects;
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
        return within(a.pos, this.guild, AT_GUILD_RADIUS);
      case Condition.OrderStart:
        return this.tickNum - this.orderTick[a.squad - 1]! < ORDER_START_TICKS;
      case Condition.Running:
        return o.kind === OrderKind.Run && !a.arrived;
    }
    return false;
  }

  private computeStatsInto(a: Adventurer, st: AdvStats): void {
    const j = tables.jobs[a.job]!;
    st.speed = ADVENTURER_SPEED;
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
    const ab = this.setup.abilityOf[a.job]!;
    if (ab >= 0) {
      const abEffs = tables.abilities[ab]!.effects;
      for (let i = 0; i < abEffs.length; i++) {
        const e = abEffs[i]!;
        if (this.holds(a, e.cond)) {
          applyEffectToStats(st, e, this.speedPctRef);
        }
      }
    }
    st.speed = Math.trunc((st.speed * (100 + this.speedPctRef.v)) / 100);
    const cut = Math.min(st.quickPct * (a.stage - 1), QUICK_CAST_CAP);
    st.interval = Math.max(Math.trunc((j.interval * (100 - cut)) / 100), 1);
  }

  private computeStats(): void {
    const na = this.advs.length;
    while (this.st.length < na) {
      this.st.push(createEmptyAdvStats());
    }
    let auras = false;
    for (let i = 0; i < na; i++) {
      const st = this.st[i]!;
      this.computeStatsInto(this.advs[i]!, st);
      if (st.auraPct > 0) auras = true;
    }
    if (this.takenPM.length < na) {
      this.takenPM.length = na;
    }
    for (let i = 0; i < na; i++) {
      if (!auras) {
        this.takenPM[i] = this.st[i]!.takenPM;
        continue;
      }
      const a = this.advs[i]!;
      let best = 0;
      const jt = tables.jobs[a.job]!.tag;
      for (let k = 0; k < na; k++) {
        const o = this.advs[k]!;
        const ost = this.st[k]!;
        if (
          k === i ||
          o.downed ||
          ost.auraPct <= best ||
          !tagAny(jt, ost.auraTag) ||
          !within(a.pos, o.pos, ost.auraR)
        ) {
          continue;
        }
        best = ost.auraPct;
      }
      this.takenPM[i] = Math.trunc((this.st[i]!.takenPM * (100 - best)) / 100);
    }
  }

  private move(): void {
    this.computeStats();
    const na = this.advs.length;
    const ne = this.enemies.length;
    if (this.movesX.length < na + ne) {
      this.movesX.length = na + ne;
      this.movesY.length = na + ne;
    }
    if (this.reached.length < na) {
      this.reached.length = na;
    }
    for (let i = 0; i < na; i++) {
      this.reached[i] = false;
    }

    for (let i = 0; i < na; i++) {
      const a = this.advs[i]!;
      this.movesX[i] = a.pos.x;
      this.movesY[i] = a.pos.y;
      if (a.downed || this.stopped(a)) continue;
      const o = this.squads[a.squad - 1]!;
      if (this.fights(a) && this.enemyInRange(a.pos, this.st[i]!.rng)) {
        continue;
      }
      const step = stepToward(a.pos, o.point, this.st[i]!.speed);
      this.movesX[i] = step.pos.x;
      this.movesY[i] = step.pos.y;
      this.reached[i] = step.reached;
    }
    for (let i = 0; i < ne; i++) {
      const p = this.enemyStep(this.enemies[i]!);
      this.movesX[na + i] = p.x;
      this.movesY[na + i] = p.y;
    }
    for (let i = 0; i < na; i++) {
      this.advs[i]!.pos = { x: this.movesX[i]!, y: this.movesY[i]! };
    }
    for (let i = 0; i < ne; i++) {
      this.enemies[i]!.pos = { x: this.movesX[na + i]!, y: this.movesY[na + i]! };
    }
    for (let i = 0; i < na; i++) {
      if (this.reached[i]) {
        this.advs[i]!.arrived = true;
      }
    }
  }

  private enemyStep(e: Enemy): Vec {
    const d = tables.enemies[e.kind]!;
    let speed = d.speed;
    if (e.slowUntil > this.tickNum) {
      speed = Math.trunc((speed * (100 - e.slowPct)) / 100);
    }
    const fight = (t: number): Vec => {
      const targetPos = this.advs[t]!.pos;
      if (within(e.pos, targetPos, d.range)) {
        return e.pos;
      }
      return stepToward(e.pos, targetPos, speed).pos;
    };
    if (d.role === Role.Fortress || d.role === Role.Boss) {
      return e.pos;
    }
    if (d.role === Role.Heavy) {
      const t = this.targetFor(e.pos, d.chase, e.home, d.leash);
      if (t >= 0) {
        return fight(t);
      }
      const corner = polar(e.home, d.patrol, 90 * e.leg);
      const step = stepToward(e.pos, corner, speed);
      if (step.reached) {
        e.leg = (e.leg + 1) % 4;
      }
      return step.pos;
    }
    if (e.owner !== 0) {
      const t = this.targetFor(e.pos, AGGRO_RANGE, e.home, e.leash);
      if (t >= 0) {
        return fight(t);
      }
      return stepToward(e.pos, e.home, speed).pos;
    }
    const t = this.targetFor(e.pos, AGGRO_RANGE, { x: 0, y: 0 }, 0);
    if (t >= 0) {
      return fight(t);
    }
    if (e.detour) {
      const step = stepToward(e.pos, e.waypoint, speed);
      if (step.reached) {
        e.detour = false;
      }
      return step.pos;
    }
    return stepToward(e.pos, this.guild, speed).pos;
  }

  private targetFor(p: Vec, r: number, home: Vec, leash: number): number {
    let best = -1;
    let bestD = 0;
    let taunt = false;
    const lim = (r + 1) * (r + 1);
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      if (a.downed) continue;
      const d2 = dist2(p, a.pos);
      const tr = this.st[i]!.tauntR;
      const t = tr > 0 && d2 < (tr + 1) * (tr + 1);
      if ((!t && d2 >= lim) || (t !== taunt && !t && best >= 0)) {
        continue;
      }
      if (leash > 0 && !within(a.pos, home, leash)) {
        continue;
      }
      if (t && !taunt) {
        best = i;
        bestD = isqrt(d2);
        taunt = true;
        continue;
      }
      const n = nearer(d2, best >= 0, bestD);
      if (n.ok) {
        best = i;
        bestD = n.d;
      }
    }
    return best;
  }

  private fights(a: Adventurer): boolean {
    return this.squads[a.squad - 1]!.kind === OrderKind.Move || a.arrived;
  }

  private enemyInRange(p: Vec, r: number): boolean {
    for (let i = 0; i < this.enemies.length; i++) {
      if (within(p, this.enemies[i]!.pos, r)) {
        return true;
      }
    }
    return false;
  }

  private attack(): void {
    this.computeStats();
    const na = this.advs.length;
    const ne = this.enemies.length;
    const nn = this.nests.length;

    if (this.advDmg.length < na) this.advDmg.length = na;
    for (let i = 0; i < na; i++) this.advDmg[i] = 0;

    if (this.enemyDmg.length < ne) this.enemyDmg.length = ne;
    for (let i = 0; i < ne; i++) this.enemyDmg[i] = 0;

    if (this.healed.length < na) this.healed.length = na;
    for (let i = 0; i < na; i++) this.healed[i] = 0;

    if (this.nestDmg.length < nn) this.nestDmg.length = nn;
    for (let i = 0; i < nn; i++) this.nestDmg[i] = 0;

    if (this.hitOf.length < na) this.hitOf.length = na;
    for (let i = 0; i < na; i++) this.hitOf[i] = 0;

    for (let i = 0; i < na; i++) {
      const a = this.advs[i]!;
      if (a.downed || this.stopped(a) || !this.fights(a)) {
        continue;
      }
      const st = this.st[i]!;
      if (st.healPct > 0 && a.healCD === 0) {
        const t = this.pickInjured(a.pos, st.healR);
        if (t >= 0) {
          this.healed[t] = this.healed[t]! + Math.trunc((a.attack * st.healPct) / 100);
          a.healCD = HEAL_INTERVAL;
        }
      }
      if (a.cooldown > 0) continue;

      const t = this.pickEnemy(a.pos, st.rng);
      if (t >= 0) {
        const e = this.enemies[t]!;
        const dmg = hitDamage(a.attack, st, tables.enemies[e.kind]!.tag);
        this.enemyDmg[t] = this.enemyDmg[t]! + dmg;
        this.hitOf[i] = e.id;

        if (st.splashPct > 0) {
          let pickedN = 0;
          const lim = (st.splashR + 1) * (st.splashR + 1);
          for (let k = 0; k < ne; k++) {
            if (k === t) continue;
            const d2 = dist2(e.pos, this.enemies[k]!.pos);
            if (d2 >= lim) continue;
            let pos = pickedN;
            while (pos > 0 && d2 < this.splashPickedD2[pos - 1]!) {
              pos--;
            }
            if (pos >= SPLASH_MAX_TARGETS) continue;
            const end = Math.min(pickedN, SPLASH_MAX_TARGETS - 1);
            for (let j = end; j > pos; j--) {
              this.splashPicked[j] = this.splashPicked[j - 1]!;
              this.splashPickedD2[j] = this.splashPickedD2[j - 1]!;
            }
            this.splashPicked[pos] = k;
            this.splashPickedD2[pos] = d2;
            if (pickedN < SPLASH_MAX_TARGETS) pickedN++;
          }
          const splashDmg = Math.trunc((dmg * st.splashPct) / 100);
          for (let j = 0; j < pickedN; j++) {
            const idx = this.splashPicked[j]!;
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
      const nt = this.pickNest(a.pos, Math.max(st.rng, NEST_ATTACK_RANGE));
      if (nt >= 0) {
        this.nestDmg[nt] = this.nestDmg[nt]! + hitDamage(a.attack, st, Tag.Nest);
        a.cooldown = st.interval;
      }
    }

    for (let i = 0; i < ne; i++) {
      const e = this.enemies[i]!;
      const d = tables.enemies[e.kind]!;
      if (e.cooldown > 0 || d.attack === 0) continue;
      const t = this.pickAdventurer(e.pos, d.range);
      if (t >= 0) {
        this.advDmg[t] = this.advDmg[t]! + Math.trunc((e.attack * this.takenPM[t]!) / 1000);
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
        a.reviveAt = this.tickNum + REVIVE_TICKS;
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
    const ne = this.enemies.length;
    const na = this.advs.length;
    for (let i = 0; i < ne; i++) {
      const e = this.enemies[i]!;
      e.hp -= this.enemyDmg[i]!;
      if (e.hp > 0) continue;
      for (let k = 0; k < na; k++) {
        if (this.hitOf[k] === e.id && this.st[k]!.burstPct > 0) {
          this.bursts.push({
            pos: { x: e.pos.x, y: e.pos.y },
            dmg: Math.trunc((this.advs[k]!.attack * this.st[k]!.burstPct) / 100),
            radius: this.st[k]!.burstR,
          });
        }
      }
    }
    this.removeDead();
    if (this.bursts.length === 0) return;

    for (let bi = 0; bi < this.bursts.length; bi++) {
      const b = this.bursts[bi]!;
      let pickedN = 0;
      const lim = (b.radius + 1) * (b.radius + 1);
      for (let i = 0; i < this.enemies.length; i++) {
        const d2 = dist2(b.pos, this.enemies[i]!.pos);
        if (d2 >= lim) continue;
        let pos = pickedN;
        while (pos > 0 && d2 < this.burstPickedD2[pos - 1]!) {
          pos--;
        }
        if (pos >= BURST_MAX_TARGETS) continue;
        const end = Math.min(pickedN, BURST_MAX_TARGETS - 1);
        for (let j = end; j > pos; j--) {
          this.burstPicked[j] = this.burstPicked[j - 1]!;
          this.burstPickedD2[j] = this.burstPickedD2[j - 1]!;
        }
        this.burstPicked[pos] = i;
        this.burstPickedD2[pos] = d2;
        if (pickedN < BURST_MAX_TARGETS) pickedN++;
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
    this.enemies.length = write;
  }

  private kill(e: Enemy): void {
    const d = tables.enemies[e.kind]!;
    this.kills++;
    let gain = 0;
    if (d.role === Role.Normal) {
      gain = killLoot(e.kind, e.stage, this.destroyed);
    } else if (d.role === Role.Fortress || d.role === Role.Heavy) {
      gain = d.loot * 100;
      this.credit(0, e.id);
    } else if (d.role === Role.Boss) {
      this.bossState = BOSS_DEAD;
      this.wonFlag = true;
      this.rec.boss_kill_tick = this.tickNum;
    }
    this.loot += gain;
    this.rec.loot_kills_centi += gain;
    this.event2(EV_KILL, e.id, gain);
  }

  private pickEnemy(p: Vec, r: number): number {
    let best = -1;
    let bestD = 0;
    const lim = (r + 1) * (r + 1);
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i]!;
      const d2 = dist2(p, e.pos);
      if (d2 >= lim || this.enemyDmg[i]! >= e.hp) continue;
      const n = nearer(d2, best >= 0, bestD);
      if (n.ok) {
        best = i;
        bestD = n.d;
      }
    }
    return best;
  }

  private pickAdventurer(p: Vec, r: number): number {
    let best = -1;
    let bestD = 0;
    let taunt = false;
    const lim = (r + 1) * (r + 1);
    for (let i = 0; i < this.advs.length; i++) {
      const a = this.advs[i]!;
      const d2 = dist2(p, a.pos);
      if (d2 >= lim || a.downed || this.advDmg[i]! >= a.hp) continue;
      const tr = this.st[i]!.tauntR;
      const t = tr > 0 && d2 < (tr + 1) * (tr + 1);
      if (t && !taunt) {
        best = i;
        bestD = isqrt(d2);
        taunt = true;
      } else if (t === taunt) {
        const n = nearer(d2, best >= 0, bestD);
        if (n.ok) {
          best = i;
          bestD = n.d;
        }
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
    n.destroyed = true;
    n.open = false;
    this.credit(n.id, 0);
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

  private credit(nestID: number, midBossID: number): void {
    this.destroyed++;
    const choices: EscalationValue[] = [Escalation.Count];
    if (this.windowLen > MIN_WINDOW_TICKS) {
      choices.push(Escalation.Interval);
    }
    if (this.tickNum >= 5 * TICKS_PER_MINUTE && this.strongPct < STRONG_MAX_PERCENT) {
      choices.push(Escalation.Strong);
    }
    const esc = choices[this.rngEsc.intn(choices.length)]!;
    if (esc === Escalation.Count) {
      this.countEsc++;
    } else if (esc === Escalation.Interval) {
      this.windowLen -= WINDOW_STEP_TICKS;
    } else if (esc === Escalation.Strong) {
      this.strongPct += STRONG_ESC_POINTS;
    }
    const rec: NestRecord = {
      ...(nestID !== 0 ? { nest: nestID } : {}),
      ...(midBossID !== 0 ? { mid_boss: midBossID } : {}),
      tick: this.tickNum,
      escalation: escalationName(esc),
    };
    this.rec.nests_destroyed.push(rec);
    this.event3(EV_NEST_DESTROY, nestID, esc, midBossID);
  }

  private arrive(): boolean {
    let write = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i]!;
      if (e.nest === 0 || !within(e.pos, this.guild, GUILD_REACH_RANGE)) {
        this.enemies[write] = e;
        write++;
        continue;
      }
      this.guildHP -= e.attack * GUILD_DAMAGE_RATIO;
      this.rec.arrivals++;
      this.event2(EV_ARRIVE, e.id, this.guildHP);
    }
    this.enemies.length = write;
    if (this.guildHP <= 0) {
      this.endRun(this.tickNum, END_FALL);
      return true;
    }
    return false;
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

function killLoot(kind: number, stage: number, destroyed: number): number {
  const base = (1 + Math.trunc(stage / 3)) * tables.enemies[kind]!.loot;
  return base * (100 + NEST_LOOT_BONUS * destroyed);
}

export function newSim(cfg: Config): Sim {
  return new Sim(cfg);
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
