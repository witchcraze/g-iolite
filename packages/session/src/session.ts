import { sameData } from "./sameData.js";
import {
  APPRENTICE_GODDESS,
  BotKind,
  DEFAULT_GODDESS,
  GODDESS_ROSTER_VERSION,
  createBot,
  createGoddess,
  createUltimateGoddess,
  createProfiledGoddess,
  SharedGoddessPlanner,
  type SharedGoddessSeat,
  appendBotUltimate,
  requireUltimateTrial,
  ultimateTrial,
  type Bot,
  type BotKindValue,
  type GoddessTraceSink,
} from "@g-iolite/bots";
import {
  CommandType,
  EV_REJECT,
  NodeName,
  NORMAL_MAX_SQUADS,
  RULES_VERSION,
  TICKS_PER_SECOND,
  configSetup,
  canonicalJobLevels,
  canonicalAbilityLevels,
  abilityUpgradeIndex,
  canonicalUltimateLevels,
  createViewBuffer,
  newSim,
  squadCount,
  validateSetup,
  type Command,
  type EventKindValue,
  type Result,
  type Setup,
  type Sim,
  type TerrainView,
  type View,
  type ViewBuffer,
} from "@g-iolite/core";
import { GoddessTrace } from "./goddessTrace.js";
import {
  PROFILED_GODDESS_KIND,
  resolveProfiledAdjutant,
  normalRosterAdjutant,
  resolveNormalProfiledAdjutant,
  checkGoddessSetting,
  hasGoddessIdentity,
} from "./goddessProfiles.js";
import { planNormalRun, planRun, readLegacyProfileV5, validV4Ownership } from "@g-iolite/core/meta";
import {
  SESSION_REJECT_ADJUTANT_ACTIVE,
  SESSION_REJECT_ADJUTANT_DEPLOY_SCOPE,
  SESSION_REJECT_ADJUTANT_ULTIMATE_SCOPE,
  SESSION_REJECT_ADJUTANT_ABILITY_SCOPE,
  type AdjutantConfig,
  type AdjutantToggle,
  type CommandInput,
  type CommandSource,
  type EnqueueReceipt,
  type ExternalCommandSource,
  type NormalRunOrigin,
  type PlayMode,
  type SessionConfig,
  type SessionEvent,
  type SessionRejection,
  type SessionReplay,
  type SessionStepReport,
} from "./types.js";

export const MS_PER_TICK = 1000 / TICKS_PER_SECOND;
export const DEFAULT_MAX_CATCH_UP_TICKS = 600;
export const DEFAULT_ADJUTANT_KIND: BotKindValue = BotKind.Goddess;

function fnv1aUpdate(hash: number, str: string): number {
  let h = hash >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Deterministically derives a per-squad adjutant bot seed solely from Setup and squad number (1..the setup's squad count).
 * Never takes or reads the run seed (rule 02 §1), so the adjutant can be rebuilt from replay metadata alone.
 */
export function deriveAdjutantSeed(setup: Setup, squad: number): number {
  assertValidSquad(squad, squadCount(setup));
  let h = 0x811c9dc5;
  h = fnv1aUpdate(h, `squad:${squad}|`);
  h = fnv1aUpdate(h, `jobs:${setup.unlocked.jobs.join(",")}|`);
  h = fnv1aUpdate(h, `abilities:${setup.unlocked.abilities.join(",")}|`);
  h = fnv1aUpdate(h, `squad_jobs:${setup.squad_jobs.join(",")}|`);
  if (setup.squad_limit !== undefined) {
    h = fnv1aUpdate(h, `squad_limit:${setup.squad_limit}|`);
  }
  for (let i = 0; i < setup.start.length; i++) {
    const m = setup.start[i]!;
    h = fnv1aUpdate(h, `start:${m.squad}:${m.job}|`);
  }
  const slots = Object.entries(setup.ability_slots ?? {}).filter(([, cap]) => cap > 1);
  // Preserve the original seed for legacy one-slot setups.
  const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  for (const [job, cap] of slots.sort((a, b) => compare(a[0], b[0]))) {
    h = fnv1aUpdate(h, `slots:${job}:${cap}|`);
  }
  const equipment =
    slots.length > 0
      ? [...setup.abilities].sort((a, b) => compare(a.job, b.job) || compare(a.ability, b.ability))
      : setup.abilities;
  for (let i = 0; i < equipment.length; i++) {
    const a = equipment[i]!;
    h = fnv1aUpdate(h, `ab:${a.job}:${a.ability}|`);
  }
  // Sorted, since the order of a list does not change the run (#160).
  if (setup.enemy_kinds !== undefined) {
    h = fnv1aUpdate(h, `enemy_kinds:${listKey(setup.enemy_kinds)}|`);
  }
  if (setup.ability_rules === "lineage_passive") {
    h = fnv1aUpdate(h, "ability_rules:lineage_passive|");
  }
  if (setup.economy_rules === "none") {
    h = fnv1aUpdate(h, "economy_rules:none|");
  }
  if (setup.nest_composition_rules === "profiled")
    h = fnv1aUpdate(h, "nest_composition_rules:profiled|");
  if (setup.nest_composition === true) {
    h = fnv1aUpdate(h, "nest_composition:1|");
  }
  if (setup.guild_attack_rules === "persistent")
    h = fnv1aUpdate(h, "guild_attack_rules:persistent|");
  if (setup.guild_attack_trial === true) {
    h = fnv1aUpdate(h, "guild_attack_trial:1|");
  }
  // #495 reward-timing and #500 front renewal keep the underlying formation
  // bot seed unchanged in their matched debug preparations.
  if (setup.apex_kinds !== undefined) {
    h = fnv1aUpdate(h, `apex_kinds:${listKey(setup.apex_kinds)}|`);
  }
  if (setup.no_boss !== undefined) {
    h = fnv1aUpdate(h, `no_boss:${setup.no_boss ? "1" : "0"}|`);
  }
  if (setup.tuning !== undefined) {
    const keys = Object.keys(setup.tuning).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      const val = (setup.tuning as Readonly<Record<string, unknown>>)[k];
      if (val !== undefined) {
        h = fnv1aUpdate(h, `tuning:${k}=${String(val)}|`);
      }
    }
  }
  // Keep within positive 31-bit safe integer range (1..0x7fffffff).
  const masked = h & 0x7fffffff;
  return masked === 0 ? 1 : masked;
}

interface QueuedCommand {
  readonly cmd: CommandInput;
  readonly source: ExternalCommandSource;
}

function listKey(l: readonly string[]): string {
  return Array.isArray(l) ? [...l].sort().join(",") : String(l);
}

function copyList(l: readonly string[]): readonly string[] {
  return Array.isArray(l) ? [...l] : l;
}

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
    ...(s.ability_slots !== undefined
      ? {
          ability_slots:
            typeof s.ability_slots === "object" &&
            s.ability_slots !== null &&
            !Array.isArray(s.ability_slots)
              ? { ...s.ability_slots }
              : s.ability_slots,
        }
      : {}),
    // A non-list is kept as it is, so the core's setup check reports it.
    ...(s.enemy_kinds !== undefined ? { enemy_kinds: copyList(s.enemy_kinds) } : {}),
    ...(s.ultimate_jobs !== undefined ? { ultimate_jobs: copyList(s.ultimate_jobs) } : {}),
    ...(jobLevels !== undefined ? { job_levels: jobLevels } : {}),
    ...(abilityLevels !== undefined ? { ability_levels: abilityLevels } : {}),
    ...(s.ability_tp_trial === true ? { ability_tp_trial: true } : {}),
    ...(ultimateLevels !== undefined ? { ultimate_levels: ultimateLevels } : {}),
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
    ...(s.ability_rules !== undefined ? { ability_rules: s.ability_rules } : {}),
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
    ...(s.apex_kinds !== undefined ? { apex_kinds: copyList(s.apex_kinds) } : {}),
    ...(s.no_boss !== undefined ? { no_boss: s.no_boss } : {}),
    ...(s.tuning !== undefined ? { tuning: { ...s.tuning } } : {}),
  };
}

function copyNormalOrigin(origin: NormalRunOrigin): NormalRunOrigin {
  return {
    ...(origin.ability_schema_version !== undefined
      ? { ability_schema_version: origin.ability_schema_version }
      : {}),
    ...(origin.goddess_schema_version !== undefined
      ? { goddess_schema_version: origin.goddess_schema_version }
      : {}),
    ...(origin.goddess_profile_version !== undefined
      ? { goddess_profile_version: origin.goddess_profile_version }
      : {}),
    ...(origin.growth_schema_version !== undefined
      ? { growth_schema_version: origin.growth_schema_version }
      : {}),
    ...(origin.economy_schema_version !== undefined
      ? { economy_schema_version: origin.economy_schema_version }
      : {}),
    opened: [...origin.opened],
    ...(origin.legacy_abilities !== undefined
      ? { legacy_abilities: [...origin.legacy_abilities] }
      : {}),
    formation: {
      squad_jobs: [...origin.formation.squad_jobs],
      ...(origin.formation.goddess_ids !== undefined
        ? { goddess_ids: [...origin.formation.goddess_ids] }
        : {}),
      abilities: origin.formation.abilities.map(({ job, ability }) => ({ job, ability })),
    },
  };
}

function hasGoddessOrigin(origin: NormalRunOrigin | undefined): boolean {
  return (
    origin?.goddess_schema_version !== undefined ||
    origin?.goddess_profile_version !== undefined ||
    origin?.formation?.goddess_ids !== undefined
  );
}

function cloneCommandInput(cmd: CommandInput): CommandInput {
  return {
    type: cmd.type,
    squad: cmd.squad,
    ...(cmd.point !== undefined ? { point: { x: cmd.point.x, y: cmd.point.y } } : {}),
    // Even an explicitly empty node is invalid for ultimate; preserve it through replay.
    ...(cmd.node !== undefined && (cmd.node !== "" || cmd.type === CommandType.Ultimate)
      ? { node: cmd.node }
      : {}),
  };
}

function assertValidSpeed(speed: number): void {
  if (!Number.isFinite(speed) || speed <= 0) {
    throw new RangeError(`session: speed must be a finite positive number (got ${speed})`);
  }
}

function assertValidElapsedMs(elapsedMs: number): void {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
    throw new RangeError(
      `session: elapsedMs must be a finite non-negative number (got ${elapsedMs})`,
    );
  }
}

function assertValidMaxCatchUpTicks(maxCatchUpTicks: number): void {
  if (!Number.isSafeInteger(maxCatchUpTicks) || maxCatchUpTicks <= 0) {
    throw new RangeError(
      `session: maxCatchUpTicks must be a positive safe integer (got ${maxCatchUpTicks})`,
    );
  }
}

function assertValidBotSeed(botSeed: number): void {
  if (!Number.isSafeInteger(botSeed)) {
    throw new RangeError(`session: adjutant bot_seed must be a safe integer (got ${botSeed})`);
  }
}

function assertValidSquad(squad: number, count: number): void {
  if (!Number.isSafeInteger(squad) || squad < 1 || squad > count) {
    throw new RangeError(`session: squad must be an integer in 1..${count} (got ${squad})`);
  }
}

/**
 * Builds a single-squad adjutant bot from kind, setup, squad, and its own bot_seed.
 * Never receives the run seed (rule 02 §1).
 */
function buildSquadAdjutant(
  kind: BotKindValue,
  setup: Setup,
  squad: number,
  botSeed: number,
  normalUltimate: boolean,
  trace?: GoddessTraceSink,
): Bot {
  const trial = ultimateTrial(kind);
  if (trial !== undefined) {
    if (trial.base !== BotKind.Goddess) {
      throw new RangeError("session: ultimate trial adjutant must be a single-squad goddess");
    }
    requireUltimateTrial(setup);
    return createUltimateGoddess(botSeed, { ...DEFAULT_GODDESS, squad }, trial.policy, trace);
  }
  if (kind === BotKind.Goddess) {
    return createGoddess(botSeed, { ...DEFAULT_GODDESS, squad }, trace);
  }
  if (kind === BotKind.CompositionGoddess) {
    if (setup.nest_composition !== true) {
      throw new RangeError("session: composition_goddess requires nest_composition trial");
    }
    return createGoddess(botSeed, { ...DEFAULT_GODDESS, squad, compositionJudgment: true }, trace);
  }
  if (kind === BotKind.ApprenticeGoddess) {
    const params = { ...APPRENTICE_GODDESS, squad };
    return normalUltimate
      ? createUltimateGoddess(botSeed, params, "situational", trace)
      : createGoddess(botSeed, params, trace);
  }
  return createBot(kind, cloneSetup(setup), botSeed);
}

// Only replaySession can reconstruct records from before ordinary roster assignments.
const LEGACY_NORMAL_REPLAY = Symbol("legacy normal replay");

/**
 * Clock-free real-time wrapper around a single @g-iolite/core Sim run (docs/architecture/0002 §8).
 *
 * Time is pushed in externally via advanceBy / advanceTo / stepOnce so unit tests can drive
 * execution deterministically while a Web Worker host drives it from wall-clock timers.
 */
export class Session {
  private readonly sim: Sim;
  private readonly setup: Setup;
  private readonly playMode: PlayMode | undefined;
  private readonly normalOrigin: NormalRunOrigin | undefined;
  /** New ordinary entitlement, including OFF and unassigned seats. */
  private readonly normalAssignments: readonly (AdjutantConfig | null)[] | undefined;
  private readonly viewBuf: ViewBuffer = createViewBuffer();
  private readonly maxCatchUpTicks: number;
  private speed: number;

  private accumulatedGameMs = 0;
  private lastNowMs: number | undefined;

  private pendingExternal: QueuedCommand[] = [];
  /** One slot per squad in the setup (#121), index 0 => squad 1. */
  private readonly adjutants: Array<Bot | null>;
  private readonly adjutantKinds: Array<BotKindValue | null>;
  private readonly commandSources: CommandSource[] = [];
  private readonly adjutantLog: AdjutantToggle[] = [];
  private bufferedEvents: SessionEvent[] = [];
  private bufferedSessionRejections: SessionRejection[] = [];
  private emittedCoreRejectCount = 0;
  private readonly goddessTrace: GoddessTrace | undefined;
  /** Lazily allocated only for explicit profile trials; never reset on seat toggles. */
  private sharedPlanner: SharedGoddessPlanner | undefined;
  private profiledSeats: Array<SharedGoddessSeat | null> | undefined;
  private goddessSettings: Map<string, string> | undefined;

  constructor(cfg: SessionConfig, legacyReplay?: typeof LEGACY_NORMAL_REPLAY) {
    const speed = cfg.speed ?? 1;
    const maxCatchUpTicks = cfg.maxCatchUpTicks ?? DEFAULT_MAX_CATCH_UP_TICKS;
    assertValidSpeed(speed);
    assertValidMaxCatchUpTicks(maxCatchUpTicks);
    if (cfg.playMode !== undefined && cfg.playMode !== "normal" && cfg.playMode !== "debug") {
      throw new RangeError("session: invalid play mode");
    }
    this.playMode = cfg.playMode;

    // Raw growth fields are debug-only unless a current normal origin will
    // independently derive the exact ordinary Setup below. Validate the raw
    // shape before cloning/canonicalizing can hide empty or invalid fields.
    const growthFields = [
      "job_levels",
      "ability_levels",
      "ability_tp_trial",
      "ultimate_levels",
    ] as const;
    const rawGrowth = growthFields.filter((field) => cfg.setup?.[field] !== undefined);
    if (rawGrowth.length > 0) {
      if (
        this.playMode !== "debug" &&
        !(
          this.playMode === "normal" &&
          cfg.normalOrigin?.growth_schema_version === 1 &&
          cfg.normalOrigin.economy_schema_version === 1
        )
      ) {
        throw new RangeError(
          `session: ${rawGrowth[0]} requires debug play mode or current normal growth origin`,
        );
      }
      if (this.playMode === "debug") {
        const errors = validateSetup(cfg.setup!);
        if (errors.length > 0) throw new RangeError(errors.join("\n"));
      }
    }

    this.speed = speed;
    this.maxCatchUpTicks = maxCatchUpTicks;
    if (cfg.normalOrigin !== undefined) {
      if (this.playMode !== "normal") {
        throw new RangeError("session: normalOrigin requires normal play mode");
      }
      const origin = cfg.normalOrigin;
      if (origin.ability_schema_version !== 3) {
        throw new RangeError("session: normal origin requires ability acquisition schema 3");
      }
      const rosterOrigin =
        origin.goddess_schema_version === 1 &&
        origin.goddess_profile_version === GODDESS_ROSTER_VERSION &&
        Array.isArray(origin.formation.goddess_ids);
      if (!rosterOrigin && (legacyReplay !== LEGACY_NORMAL_REPLAY || hasGoddessOrigin(origin))) {
        throw new RangeError("session: normal origin requires goddess assignment schema 1");
      }
      if (
        (origin.growth_schema_version !== 1 || origin.economy_schema_version !== 1) &&
        !(
          legacyReplay === LEGACY_NORMAL_REPLAY &&
          origin.growth_schema_version === undefined &&
          origin.economy_schema_version === undefined &&
          validV4Ownership(0, origin.opened, origin.legacy_abilities)
        )
      ) {
        throw new RangeError(
          "session: invalid normal origin: requires current growth schema or historical V4 ownership",
        );
      }
      if (origin.growth_schema_version === 1 && !rosterOrigin) {
        throw new RangeError("session: normal growth origin requires goddess assignment schema 1");
      }
      const plan = (origin.growth_schema_version === 1 ? planNormalRun : planRun)(
        {
          stars: 0,
          opened: origin.opened,
          ...(origin.legacy_abilities !== undefined
            ? { legacy_abilities: origin.legacy_abilities }
            : {}),
        },
        { ...origin.formation, goddess_squads: [] },
      );
      if (!plan.ok) {
        throw new RangeError(`session: invalid normal origin: ${plan.errors[0]!.detail}`);
      }
      if (cfg.setup !== undefined && !sameData(cfg.setup, plan.value.setup)) {
        const differing = rawGrowth.find(
          (field) => !sameData(cfg.setup![field], plan.value.setup[field]),
        );
        if (differing !== undefined) {
          throw new RangeError(
            `session: ${differing} requires debug play mode or exact ownership; setup differs from normal plan`,
          );
        }
        throw new RangeError("session: setup differs from normal plan");
      }
      if (cfg.setup !== undefined && rawGrowth.length > 0) {
        const errors = validateSetup(cfg.setup);
        if (errors.length > 0) throw new RangeError(errors.join("\n"));
      }
      this.normalOrigin = copyNormalOrigin(origin);
      if (rosterOrigin) {
        this.normalAssignments = plan.value.goddess.assignments.map((entitlement) =>
          entitlement === null ? null : normalRosterAdjutant(entitlement),
        );
      }
      this.setup = cloneSetup(plan.value.setup);
    } else {
      // Old/headless inputs are still reproducible. In particular a normal
      // mode string alone never authorizes a technique-enabled raw Setup.
      this.setup = cloneSetup(configSetup({ seed: cfg.seed, setup: cfg.setup }));
    }
    if (this.setup.ability_rules !== undefined && this.normalOrigin === undefined) {
      throw new RangeError("session: ability_rules requires an exact normal origin");
    }
    if (this.setup.economy_rules !== undefined && this.normalOrigin === undefined) {
      throw new RangeError("session: economy_rules requires an exact normal origin");
    }
    if (this.setup.territory_rules !== undefined && this.normalOrigin === undefined) {
      throw new RangeError("session: territory_rules requires an exact normal origin");
    }
    if (this.setup.guild_attack_rules !== undefined && this.normalOrigin === undefined) {
      throw new RangeError("session: guild_attack_rules requires an exact normal origin");
    }
    if (this.setup.nest_composition_rules !== undefined && this.normalOrigin === undefined) {
      throw new RangeError("session: nest_composition_rules requires an exact normal origin");
    }
    if (
      this.playMode !== "debug" &&
      (this.setup.territory_lamp_trial !== undefined ||
        this.setup.territory_site_strike_trial !== undefined ||
        this.setup.territory_site_strike_guild_normalized !== undefined)
    ) {
      throw new RangeError(
        "session: territory_lamp_trial / territory_site_strike_trial / territory_site_strike_guild_normalized requires debug play mode",
      );
    }
    if (this.playMode !== "debug" && this.setup.ranged_standoff_trial !== undefined) {
      throw new RangeError("session: ranged_standoff_trial requires debug play mode");
    }
    if (
      this.playMode !== "debug" &&
      Array.isArray(this.setup.enemy_kinds) &&
      this.setup.enemy_kinds.includes("ranged")
    ) {
      throw new RangeError("session: ranged enemy requires debug play mode");
    }
    if (this.playMode !== "debug" && this.setup.guild_attack_trial !== undefined) {
      throw new RangeError("session: guild_attack_trial requires debug play mode");
    }
    if (this.playMode !== "debug" && this.setup.cancelled_wave_payout_trial !== undefined) {
      throw new RangeError("session: cancelled_wave_payout_trial requires debug play mode");
    }
    if (this.playMode !== "debug" && this.setup.nest_reward_trial !== undefined) {
      throw new RangeError("session: nest_reward_trial requires debug play mode");
    }
    if (this.playMode !== "debug" && this.setup.front_renewal_trial !== undefined) {
      throw new RangeError("session: front_renewal_trial requires debug play mode");
    }
    if (
      this.playMode !== "debug" &&
      this.normalOrigin === undefined &&
      this.setup.ultimate_jobs !== undefined
    ) {
      throw new RangeError("session: ultimate_jobs requires debug play mode or a normal origin");
    }
    if (
      this.playMode === "normal" &&
      this.normalOrigin === undefined &&
      this.setup.ability_slots !== undefined
    ) {
      throw new RangeError("session: ability_slots requires a normal origin in normal play");
    }
    const n = squadCount(this.setup);
    if (this.playMode !== "debug" && n > NORMAL_MAX_SQUADS) {
      throw new RangeError(
        `session: more than ${NORMAL_MAX_SQUADS} squads require debug play mode`,
      );
    }
    if (
      this.playMode === "normal" &&
      this.normalOrigin === undefined &&
      legacyReplay !== LEGACY_NORMAL_REPLAY
    ) {
      throw new RangeError("session: new normal run requires a normal origin");
    }
    this.goddessTrace =
      this.playMode === "debug" && cfg.traceGoddessDecisions === true
        ? new GoddessTrace()
        : undefined;
    this.adjutants = Array.from({ length: n }, () => null);
    this.adjutantKinds = Array.from({ length: n }, () => null);

    const sink = (tick: number, kind: EventKindValue, v1: number, v2: number, v3: number): void => {
      this.bufferedEvents.push({ tick, kind, v1, v2, v3 });
    };
    this.sim = newSim({ seed: cfg.seed, setup: this.setup }, sink);

    if (cfg.adjutants !== undefined) {
      const keys = Object.keys(cfg.adjutants)
        .map((k) => Number(k))
        .sort((a, b) => a - b);
      for (let i = 0; i < keys.length; i++) {
        const squad = keys[i]!;
        const adjCfg = cfg.adjutants[squad];
        if (adjCfg !== undefined) {
          this.setSquadAdjutant(squad, adjCfg);
        }
      }
    }
  }

  /** Current simulation tick. */
  tick(): number {
    return this.sim.tick();
  }

  /** Whether the run has ended (won, fell, or reached RUN_TICKS). */
  over(): boolean {
    return this.sim.over();
  }

  /** Returns a defensive copy of the resolved Setup for this run. */
  getSetup(): Setup {
    return cloneSetup(this.setup);
  }

  /** Current real-time speed multiplier (1 = 10 ticks/s). */
  getSpeed(): number {
    return this.speed;
  }

  /** Updates the speed multiplier for future elapsed time without retroactively scaling past time. */
  setSpeed(speed: number): void {
    assertValidSpeed(speed);
    this.speed = speed;
  }

  /** Configured maximum ticks executed per advance call. */
  getMaxCatchUpTicks(): number {
    return this.maxCatchUpTicks;
  }

  /** Returns per-squad adjutant enabled flags, one per squad in the setup (index 0 => squad 1). */
  getAdjutantSquads(): readonly boolean[] {
    return this.adjutants.map((a) => a !== null);
  }

  /** Returns whether the given squad (1..the setup's squad count) currently has an adjutant enabled. */
  isSquadAdjutantEnabled(squad: number): boolean {
    if (!Number.isSafeInteger(squad) || squad < 1 || squad > this.adjutants.length) {
      return false;
    }
    return this.adjutants[squad - 1] !== null;
  }

  /** Whole ticks of elapsed game time still pending carry-over. */
  pendingCatchUpTicks(): number {
    if (this.sim.over()) {
      return 0;
    }
    return Math.floor(this.accumulatedGameMs / MS_PER_TICK);
  }

  /** The run's terrain (prototype-spec §3.5). It never changes, so read it once. */
  terrainView(): TerrainView {
    return this.sim.terrainView();
  }

  /** Returns a defensive copy of the current View snapshot. */
  view(): View {
    return this.sim.view();
  }

  /** Returns the current run Result. */
  result(): Result {
    return this.sim.result();
  }

  /**
   * Returns the core Replay extended with outer session metadata (command_sources, adjutant_log).
   */
  replay(): SessionReplay {
    const base = this.sim.replay();
    return {
      ...base,
      ...(this.playMode !== undefined ? { play_mode: this.playMode } : {}),
      // Every new normal run keeps its origin, not just technique/multi-slot
      // setups. The outer marker catches missing origins in schema-3 data.
      ...(this.normalOrigin !== undefined
        ? {
            normal_ability_schema_version: 3 as const,
            ...(this.normalAssignments !== undefined
              ? { normal_goddess_schema_version: 1 as const }
              : {}),
            ...(this.normalOrigin.growth_schema_version === 1
              ? { normal_growth_schema_version: 1 as const }
              : {}),
            ...(this.normalOrigin.economy_schema_version === 1
              ? { normal_economy_schema_version: 1 as const }
              : {}),
            normal_origin: copyNormalOrigin(this.normalOrigin),
          }
        : {}),
      command_sources: [...this.commandSources],
      adjutant_log: this.adjutantLog.map((entry) => ({ ...entry })),
    };
  }

  /**
   * Drains any buffered events (such as tick-0 constructor events before the first advance).
   */
  drainEvents(): SessionEvent[] {
    if (this.bufferedEvents.length === 0) {
      return [];
    }
    const out = this.bufferedEvents;
    this.bufferedEvents = [];
    return out;
  }

  /**
   * Enqueues a player or external-agent command to be applied on the next tick in arrival order
   * (docs/architecture/0002 §8).
   * Player commands targeting a squad whose adjutant is currently enabled are dropped without
   * changing simulation state or consuming the command cap (#66, #92).
   */
  enqueue(cmd: CommandInput, source: ExternalCommandSource = "player"): EnqueueReceipt {
    const scheduledTick = this.sim.tick();
    if (this.sim.over()) {
      return { queued: false, scheduledTick };
    }
    if (source === "player" && this.isSquadAdjutantEnabled(cmd.squad)) {
      this.bufferedSessionRejections.push({
        tick: scheduledTick,
        type: cmd.type,
        squad: cmd.squad,
        reason: SESSION_REJECT_ADJUTANT_ACTIVE,
      });
      return {
        queued: false,
        scheduledTick,
        rejectedReason: SESSION_REJECT_ADJUTANT_ACTIVE,
      };
    }
    this.pendingExternal.push({ cmd: cloneCommandInput(cmd), source });
    return { queued: true, scheduledTick };
  }

  private normalUltimate(): boolean {
    return this.normalOrigin !== undefined && this.setup.ultimate_jobs !== undefined;
  }

  private checkUltimateAdjutant(kind: BotKindValue): void {
    if (
      this.normalOrigin !== undefined &&
      this.normalAssignments === undefined &&
      kind !== BotKind.ApprenticeGoddess
    ) {
      throw new RangeError("session: normal profile requires apprentice goddess");
    }
    const trial = ultimateTrial(kind);
    if (trial === undefined) return;
    if (this.playMode !== "debug") {
      throw new RangeError("session: ultimate trial adjutant requires debug play mode");
    }
    if (trial.base !== BotKind.Goddess) {
      throw new RangeError("session: ultimate trial adjutant must be a single-squad goddess");
    }
    requireUltimateTrial(this.setup);
  }

  private checkAbilityTpProfile(optedIn: boolean | undefined): void {
    if (optedIn === true && (this.playMode !== "debug" || this.setup.ability_tp_trial !== true)) {
      throw new RangeError("session: ability TP purchase profile requires debug ability_tp_trial");
    }
  }

  /** Validate without changing a seat or consuming its capacity. Replay checks
   * even profiled toggles that would never be reached in malformed input. */
  validateAdjutantConfig(squad: number, config: AdjutantConfig) {
    assertValidSquad(squad, this.adjutants.length);
    const profile =
      this.normalAssignments !== undefined
        ? resolveNormalProfiledAdjutant(config, this.normalAssignments[squad - 1] ?? null)
        : resolveProfiledAdjutant(config, this.playMode);
    this.checkUltimateAdjutant(config.kind);
    this.checkAbilityTpProfile(profile?.params.abilityTpPurchase);
    const derived = deriveAdjutantSeed(this.setup, squad);
    const botSeed = config.bot_seed !== undefined ? config.bot_seed : derived;
    assertValidBotSeed(botSeed);
    if (this.normalOrigin !== undefined && botSeed !== derived) {
      throw new RangeError("session: normal profile requires its derived goddess seed");
    }
    return { profile, botSeed };
  }

  /**
   * Enables, switches, or disables the adjutant (goddess) for a single squad (1..the setup's squad count).
   * The adjutant receives only its kind, setup, squad, its own bot_seed, and per-tick Views—never
   * the run seed (rule 02 §1).
   */
  setSquadAdjutant(squad: number, config: AdjutantConfig | null): void {
    assertValidSquad(squad, this.adjutants.length);
    if (this.sim.over()) {
      return;
    }
    const idx = squad - 1;
    if (config === null) {
      if (this.adjutants[idx] === null) {
        return;
      }
      this.goddessTrace?.resetSeat(squad);
      this.adjutants[idx] = null;
      this.adjutantKinds[idx] = null;
      if (this.profiledSeats !== undefined) this.profiledSeats[idx] = null;
      this.adjutantLog.push({ tick: this.sim.tick(), squad, enabled: false });
      return;
    }
    const { profile, botSeed } = this.validateAdjutantConfig(squad, config);
    // A repeated ON cannot restart the same ordinary adjutant.
    if (this.normalAssignments !== undefined && this.adjutants[idx] !== null) return;
    if (profile !== undefined) {
      this.goddessSettings ??= new Map();
      checkGoddessSetting(this.goddessSettings, config, profile);
      const bot = createProfiledGoddess(
        botSeed,
        profile,
        squad,
        this.goddessTrace?.sink(squad, profile.id),
      );
      this.sharedPlanner ??= new SharedGoddessPlanner();
      this.profiledSeats ??= new Array<SharedGoddessSeat | null>(this.adjutants.length).fill(null);
      this.profiledSeats[idx] = { squad, profile, bot };
      this.adjutants[idx] = bot;
    } else {
      this.adjutants[idx] = buildSquadAdjutant(
        config.kind,
        this.setup,
        squad,
        botSeed,
        this.normalUltimate(),
        this.goddessTrace?.sink(squad, config.kind),
      );
      if (this.profiledSeats !== undefined) this.profiledSeats[idx] = null;
    }
    this.goddessTrace?.resetSeat(squad);
    this.adjutants[idx]!.useTerrain?.(this.sim.terrainView());
    this.adjutantKinds[idx] = config.kind;
    this.adjutantLog.push({
      tick: this.sim.tick(),
      squad,
      enabled: true,
      kind: config.kind,
      bot_seed: botSeed,
      ...(profile !== undefined
        ? {
            goddess_id: profile.id,
            profile_version: profile.version,
            ...(config.capacity_level !== undefined
              ? { capacity_level: config.capacity_level }
              : {}),
            ...(config.reaction_level !== undefined
              ? { reaction_level: config.reaction_level }
              : {}),
          }
        : {}),
    });
  }

  /**
   * Switches all squads' adjutants on or off using the exact same per-squad adjutant_log format (#66).
   * When enabling, squads already enabled with the same kind are left running untouched.
   */
  setAllSquadAdjutants(config: AdjutantConfig | null): void {
    if (this.sim.over()) {
      return;
    }
    if (config !== null) {
      if (this.normalAssignments !== undefined) {
        throw new RangeError("session: normal profile requires assigned goddess toggles");
      }
      const profile = resolveProfiledAdjutant(config, this.playMode);
      this.checkAbilityTpProfile(profile?.params.abilityTpPurchase);
      if (profile !== undefined)
        checkGoddessSetting(new Map(this.goddessSettings), config, profile);
      if (config.bot_seed !== undefined) assertValidBotSeed(config.bot_seed);
    }
    for (let q = 1; q <= this.adjutants.length; q++) {
      const idx = q - 1;
      if (config === null) {
        if (this.adjutants[idx] !== null) {
          this.setSquadAdjutant(q, null);
        }
      } else if (
        this.adjutants[idx] === null ||
        this.adjutantKinds[idx] !== config.kind ||
        (config.kind === PROFILED_GODDESS_KIND &&
          this.profiledSeats?.[idx]?.profile.id !== config.goddess_id)
      ) {
        this.setSquadAdjutant(q, config);
      }
    }
  }

  /** Normal mode: enable or disable the immutable assigned identity, for one
   * seat or all assigned seats. An unassigned seat never gets a fallback bot. */
  setAssignedGoddesses(enabled: boolean, squad?: number): void {
    if (this.normalAssignments === undefined) {
      throw new RangeError("session: assigned goddess toggles require a normal roster origin");
    }
    if (typeof enabled !== "boolean") throw new RangeError("session: invalid goddess toggle");
    if (squad !== undefined) assertValidSquad(squad, this.adjutants.length);
    if (this.sim.over()) return;
    if (squad !== undefined && enabled && this.normalAssignments[squad - 1] === null) {
      throw new RangeError("session: squad has no assigned goddess");
    }
    for (let q = 1; q <= this.adjutants.length; q++) {
      if (squad !== undefined && q !== squad) continue;
      const config = this.normalAssignments[q - 1] ?? null;
      if (enabled && config !== null) this.setSquadAdjutant(q, config);
      else if (!enabled) this.setSquadAdjutant(q, null);
    }
  }

  /** Atomically restore all seats of an explicit debug trial (possibly distinct IDs). */
  setProfiledSquadAdjutants(configs: Readonly<Record<number, AdjutantConfig>>): void {
    if (this.sim.over()) return;
    if (this.playMode !== "debug" || Object.keys(configs).length !== this.adjutants.length)
      throw new RangeError("session: profiled assignment requires every debug seat");
    const settings = new Map(this.goddessSettings);
    for (let q = 1; q <= this.adjutants.length; q++) {
      const config = configs[q];
      const profile =
        config === undefined ? undefined : resolveProfiledAdjutant(config, this.playMode);
      if (config === undefined || profile === undefined)
        throw new RangeError("session: invalid profiled seat assignment");
      this.checkAbilityTpProfile(profile.params.abilityTpPurchase);
      checkGoddessSetting(settings, config, profile);
      if (config.bot_seed !== undefined) assertValidBotSeed(config.bot_seed);
    }
    for (let q = 1; q <= this.adjutants.length; q++) {
      const config = configs[q]!;
      if (this.profiledSeats?.[q - 1]?.profile.id !== config.goddess_id)
        this.setSquadAdjutant(q, config);
    }
  }

  /**
   * Injects a custom Bot instance as a squad's adjutant (primarily for tests or custom adjutant hooks).
   * Pass null to disable.
   */
  setCustomSquadAdjutant(
    squad: number,
    bot: Bot | null,
    meta?: { kind?: BotKindValue; bot_seed?: number },
  ): void {
    assertValidSquad(squad, this.adjutants.length);
    if (this.sim.over()) {
      return;
    }
    const idx = squad - 1;
    if (bot === null) {
      if (this.adjutants[idx] === null) {
        return;
      }
      this.goddessTrace?.resetSeat(squad);
      this.adjutants[idx] = null;
      this.adjutantKinds[idx] = null;
      if (this.profiledSeats !== undefined) this.profiledSeats[idx] = null;
      this.adjutantLog.push({ tick: this.sim.tick(), squad, enabled: false });
      return;
    }
    if (this.normalOrigin !== undefined) {
      throw new RangeError("session: normal profile does not take custom adjutants");
    }
    if (meta?.kind === PROFILED_GODDESS_KIND)
      throw new RangeError("session: custom adjutant cannot claim a profiled goddess identity");
    if (meta?.kind !== undefined) this.checkUltimateAdjutant(meta.kind);
    if (meta?.bot_seed !== undefined) {
      assertValidBotSeed(meta.bot_seed);
    }
    this.goddessTrace?.resetSeat(squad);
    this.adjutants[idx] = bot;
    if (this.profiledSeats !== undefined) this.profiledSeats[idx] = null;
    bot.useTerrain?.(this.sim.terrainView());
    this.adjutantKinds[idx] = meta?.kind ?? null;
    this.adjutantLog.push({
      tick: this.sim.tick(),
      squad,
      enabled: true,
      ...(meta?.kind !== undefined ? { kind: meta.kind } : {}),
      ...(meta?.bot_seed !== undefined ? { bot_seed: meta.bot_seed } : {}),
    });
  }

  /**
   * Initializes the reference timestamp for subsequent advanceTo(nowMs) calls.
   */
  syncClock(nowMs: number): void {
    if (!Number.isFinite(nowMs)) {
      throw new RangeError(`session: nowMs must be finite (got ${nowMs})`);
    }
    this.lastNowMs = nowMs;
  }

  /**
   * Accounts elapsed time at the current speed, without executing ticks or draining events.
   * This lets the Worker finish all whole ticks due at an input's receipt time before applying it.
   * On the first call without syncClock(), initializes the reference timestamp.
   * Backwards clock jumps are clamped to 0 ms.
   */
  accrueTo(nowMs: number): void {
    if (!Number.isFinite(nowMs)) {
      throw new RangeError(`session: nowMs must be finite (got ${nowMs})`);
    }
    if (this.lastNowMs === undefined) {
      this.lastNowMs = nowMs;
      return;
    }
    const deltaMs = nowMs > this.lastNowMs ? nowMs - this.lastNowMs : 0;
    this.lastNowMs = nowMs > this.lastNowMs ? nowMs : this.lastNowMs;
    assertValidElapsedMs(deltaMs);
    if (!this.sim.over()) {
      this.accumulatedGameMs += deltaMs * this.speed;
    }
  }

  /** Advances to an external monotonic timestamp using accrueTo(), then executes at most one catch-up chunk. */
  advanceTo(nowMs: number): SessionStepReport {
    this.accrueTo(nowMs);
    return this.advanceBy(0);
  }

  /**
   * Advances the session by elapsedMs of real time (scaled by speed).
   * Executes at most maxCatchUpTicks in this call and carries any remainder over to future calls.
   */
  advanceBy(elapsedMs: number): SessionStepReport {
    assertValidElapsedMs(elapsedMs);
    if (this.sim.over()) {
      this.accumulatedGameMs = 0;
      const events = this.drainEvents();
      const result = this.sim.result();
      const rejections = this.collectRejections(events, result);
      return {
        ticksAdvanced: 0,
        tick: this.sim.tick(),
        over: true,
        remainingTicks: 0,
        view: this.sim.view(),
        events,
        rejections,
        ...this.traceReport(rejections),
        result,
        replay: this.replay(),
      };
    }

    this.accumulatedGameMs += elapsedMs * this.speed;
    const dueTicks = Math.floor(this.accumulatedGameMs / MS_PER_TICK);
    const ticksToRun = Math.min(dueTicks, this.maxCatchUpTicks);

    let actualTicks = 0;
    for (let i = 0; i < ticksToRun; i++) {
      if (this.sim.over()) {
        break;
      }
      this.stepOneTick();
      actualTicks++;
    }

    if (this.sim.over()) {
      this.accumulatedGameMs = 0;
    } else if (actualTicks > 0) {
      this.accumulatedGameMs -= actualTicks * MS_PER_TICK;
      if (this.accumulatedGameMs < 0) {
        this.accumulatedGameMs = 0;
      }
    }

    const events = this.drainEvents();
    const over = this.sim.over();
    const remainingTicks = over ? 0 : Math.floor(this.accumulatedGameMs / MS_PER_TICK);
    const result = over ? this.sim.result() : undefined;
    const rejections = this.collectRejections(events, result);

    return {
      ticksAdvanced: actualTicks,
      tick: this.sim.tick(),
      over,
      remainingTicks,
      view: this.sim.view(),
      events,
      rejections,
      ...this.traceReport(rejections),
      ...(over ? { result, replay: this.replay() } : {}),
    };
  }

  /**
   * Advances the simulation by exactly one tick without reading or modifying accumulated real time.
   */
  stepOnce(): SessionStepReport {
    if (this.sim.over()) {
      const events = this.drainEvents();
      const result = this.sim.result();
      const rejections = this.collectRejections(events, result);
      return {
        ticksAdvanced: 0,
        tick: this.sim.tick(),
        over: true,
        remainingTicks: 0,
        view: this.sim.view(),
        events,
        rejections,
        ...this.traceReport(rejections),
        result,
        replay: this.replay(),
      };
    }

    this.stepOneTick();
    const events = this.drainEvents();
    const over = this.sim.over();
    if (over) {
      this.accumulatedGameMs = 0;
    }
    const remainingTicks = over ? 0 : Math.floor(this.accumulatedGameMs / MS_PER_TICK);
    const result = over ? this.sim.result() : undefined;
    const rejections = this.collectRejections(events, result);

    return {
      ticksAdvanced: 1,
      tick: this.sim.tick(),
      over,
      remainingTicks,
      view: this.sim.view(),
      events,
      rejections,
      ...this.traceReport(rejections),
      ...(over ? { result, replay: this.replay() } : {}),
    };
  }

  private collectRejections(
    events: readonly SessionEvent[],
    cachedResult?: Result,
  ): SessionRejection[] {
    const out: SessionRejection[] =
      this.bufferedSessionRejections.length > 0 ? this.bufferedSessionRejections : [];
    this.bufferedSessionRejections = [];

    let hasCoreReject = false;
    for (let i = 0; i < events.length; i++) {
      if (events[i]!.kind === EV_REJECT) {
        hasCoreReject = true;
        break;
      }
    }
    if (hasCoreReject) {
      const allRejected = (cachedResult ?? this.sim.result()).record.rejected;
      if (allRejected.length > this.emittedCoreRejectCount) {
        const next = allRejected.slice(this.emittedCoreRejectCount);
        this.emittedCoreRejectCount = allRejected.length;
        for (let i = 0; i < next.length; i++) {
          out.push(next[i]!);
        }
      }
    }
    return out;
  }

  private traceReport(
    rejections: readonly SessionRejection[],
  ): Pick<SessionStepReport, "goddessDecisions"> | undefined {
    return this.goddessTrace === undefined
      ? undefined
      : { goddessDecisions: this.goddessTrace.drain(rejections) };
  }

  private stepOneTick(): void {
    const tick = this.sim.tick();
    const tickCmds: Command[] = [];

    // 1. Player and external agent commands that arrived since the previous tick, in arrival order (0002 §8).
    // Player commands targeting a squad whose adjutant is enabled are dropped without touching core (#66, #92).
    if (this.pendingExternal.length > 0) {
      const drained = this.pendingExternal;
      this.pendingExternal = [];
      for (let i = 0; i < drained.length; i++) {
        const item = drained[i]!;
        const raw = item.cmd;
        if (item.source === "player" && this.isSquadAdjutantEnabled(raw.squad)) {
          this.bufferedSessionRejections.push({
            tick,
            type: raw.type,
            squad: raw.squad,
            reason: SESSION_REJECT_ADJUTANT_ACTIVE,
          });
          continue;
        }
        tickCmds.push({ tick, ...cloneCommandInput(raw) });
        this.commandSources.push(item.source);
      }
    }

    // 2. Per-squad adjutant commands decided from the start-of-tick View, in squad order 1..the setup's squad count (0002 §7.3 & §8).
    let hasAdjutant = false;
    for (let i = 0; i < this.adjutants.length; i++) {
      if (this.adjutants[i] !== null) {
        hasAdjutant = true;
        break;
      }
    }
    if (hasAdjutant) {
      const startView = this.sim.viewInto(this.viewBuf);
      let candidates: Command[] | undefined;
      const profiled = this.profiledSeats?.filter(
        (seat): seat is SharedGoddessSeat => seat !== null,
      );
      const useShared = profiled !== undefined && profiled.length > 0;
      const externalCount = tickCmds.length;
      // Legacy bot calls and return order are unchanged. When profile trials
      // coexist, remember which seat issued each ordinary command (custom
      // legacy bots may issue a command whose squad differs from the seat).
      const legacySeats = useShared ? ([] as number[]) : undefined;
      for (let i = 0; i < this.adjutants.length; i++) {
        const adj = this.adjutants[i];
        if (adj === null || adj === undefined || this.profiledSeats?.[i] != null) {
          continue;
        }
        const adjCmds = adj.act(startView);
        for (let j = 0; j < adjCmds.length; j++) {
          const raw = adjCmds[j]!;
          if (raw.type === CommandType.Buy && raw.node === NodeName.Deploy && raw.squad !== i + 1) {
            this.goddessTrace?.returned(
              i + 1,
              this.adjutantKinds[i] ?? "custom",
              tick,
              raw,
              raw,
              SESSION_REJECT_ADJUTANT_DEPLOY_SCOPE,
            );
            this.bufferedSessionRejections.push({
              tick,
              type: raw.type,
              squad: raw.squad,
              node: raw.node,
              reason: SESSION_REJECT_ADJUTANT_DEPLOY_SCOPE,
            });
            continue;
          }
          if (
            this.setup.ability_tp_trial === true &&
            raw.type === CommandType.Buy &&
            abilityUpgradeIndex(raw.node) !== undefined &&
            raw.squad !== i + 1
          ) {
            this.goddessTrace?.returned(
              i + 1,
              this.adjutantKinds[i] ?? "custom",
              tick,
              raw,
              raw,
              SESSION_REJECT_ADJUTANT_ABILITY_SCOPE,
            );
            this.bufferedSessionRejections.push({
              tick,
              type: raw.type,
              squad: raw.squad,
              node: raw.node,
              reason: SESSION_REJECT_ADJUTANT_ABILITY_SCOPE,
            });
            continue;
          }
          if (raw.type === CommandType.Ultimate && raw.squad !== i + 1) {
            this.goddessTrace?.returned(
              i + 1,
              this.adjutantKinds[i] ?? "custom",
              tick,
              raw,
              raw,
              SESSION_REJECT_ADJUTANT_ULTIMATE_SCOPE,
            );
            this.bufferedSessionRejections.push({
              tick,
              type: raw.type,
              squad: raw.squad,
              reason: SESSION_REJECT_ADJUTANT_ULTIMATE_SCOPE,
            });
            continue;
          }
          // Only technique-aware trial policies and the normal apprentice
          // participate in arbitration. Preserve older/custom commands.
          const command = { tick, ...cloneCommandInput(raw) };
          this.goddessTrace?.returned(i + 1, this.adjutantKinds[i] ?? "custom", tick, raw, command);
          if (
            raw.type === CommandType.Ultimate &&
            (ultimateTrial(this.adjutantKinds[i] ?? "") !== undefined ||
              (this.normalUltimate() && this.adjutantKinds[i] === BotKind.ApprenticeGoddess))
          ) {
            (candidates ??= []).push(command);
          } else {
            tickCmds.push(command);
            legacySeats?.push(i + 1);
            this.commandSources.push("adjutant");
          }
        }
      }
      if (useShared) {
        const plan = this.sharedPlanner!.plan(startView, profiled, tickCmds.length, tickCmds);
        const actualByRaw = new Map<Command, Command>();
        const ordinary: { seat: number; command: Command }[] = legacySeats!.map((seat, i) => ({
          seat,
          command: tickCmds[externalCount + i]!,
        }));
        for (const { squad, command: raw } of plan.commands) {
          const command = { tick, ...cloneCommandInput(raw) };
          actualByRaw.set(raw, command);
          this.goddessTrace?.returned(
            squad,
            this.profiledSeats![squad - 1]!.profile.id,
            tick,
            raw,
            command,
          );
          if (raw.type === CommandType.Ultimate) (candidates ??= []).push(command);
          else {
            ordinary.push({ seat: squad, command });
            this.commandSources.push("adjutant");
          }
        }
        // Stable insertion order within each seat; external -> seat ordinary
        // -> single ultimate arbitration is preserved, despite rotating admission.
        const ordered = ordinary
          .map((entry, i) => ({ ...entry, i }))
          .sort((a, b) => a.seat - b.seat || a.i - b.i);
        tickCmds.splice(
          externalCount,
          tickCmds.length - externalCount,
          ...ordered.map((entry) => entry.command),
        );
        if (candidates !== undefined && appendBotUltimate(startView, tickCmds, candidates))
          this.commandSources.push("adjutant");
        const submitted = new Set<Command>();
        for (const entry of plan.commands)
          if (tickCmds.includes(actualByRaw.get(entry.command)!)) submitted.add(entry.command);
        this.sharedPlanner!.commit(plan, submitted);
      } else if (candidates !== undefined && appendBotUltimate(startView, tickCmds, candidates)) {
        this.commandSources.push("adjutant");
      }
    }

    const eventStart = this.bufferedEvents.length;
    this.sim.step(tickCmds);
    this.goddessTrace?.finishTick(tickCmds, this.bufferedEvents, eventStart);
  }
}

function adjutantConfigFromToggle(entry: AdjutantToggle): AdjutantConfig {
  if (entry.kind === undefined) throw new RangeError("session: replay toggle missing kind");
  return {
    kind: entry.kind,
    ...(entry.bot_seed !== undefined ? { bot_seed: entry.bot_seed } : {}),
    ...(entry.goddess_id !== undefined ? { goddess_id: entry.goddess_id } : {}),
    ...(entry.profile_version !== undefined ? { profile_version: entry.profile_version } : {}),
    ...(entry.capacity_level !== undefined ? { capacity_level: entry.capacity_level } : {}),
    ...(entry.reaction_level !== undefined ? { reaction_level: entry.reaction_level } : {}),
  };
}

export function createSession(cfg: SessionConfig): Session {
  return new Session(cfg);
}

/**
 * Rebuilds a run from a recorded SessionReplay by re-applying recorded player/agent commands
 * and reconstructing every squad's adjutant from adjutant_log (0002 §4.1, #66).
 */
export function replaySession(replay: SessionReplay): {
  readonly result: Result;
  readonly replay: SessionReplay;
} {
  if (replay.rules_version !== RULES_VERSION) {
    throw new RangeError(
      `session: replay rules version ${replay.rules_version}, expected ${RULES_VERSION}`,
    );
  }
  let origin = replay.normal_origin;
  if (replay.normal_ability_schema_version !== undefined) {
    if (replay.normal_ability_schema_version !== 3 || origin?.ability_schema_version !== 3) {
      throw new RangeError("session: schema 3 replay requires a schema 3 normal origin");
    }
  } else if (origin?.ability_schema_version !== undefined) {
    throw new RangeError("session: versioned normal origin requires replay schema marker");
  }
  const rosterReplay = replay.normal_goddess_schema_version !== undefined;
  if (rosterReplay) {
    if (
      replay.play_mode !== "normal" ||
      replay.normal_goddess_schema_version !== 1 ||
      replay.normal_ability_schema_version !== 3 ||
      origin?.goddess_schema_version !== 1 ||
      origin.goddess_profile_version !== GODDESS_ROSTER_VERSION ||
      !Array.isArray(origin.formation.goddess_ids)
    ) {
      throw new RangeError(
        "session: goddess schema 1 replay requires normal play mode and its normal origin",
      );
    }
  } else if (hasGoddessOrigin(origin)) {
    throw new RangeError("session: goddess origin requires replay schema marker");
  }
  if (replay.normal_growth_schema_version !== undefined) {
    if (
      replay.normal_growth_schema_version !== 1 ||
      !rosterReplay ||
      origin?.growth_schema_version !== 1
    ) {
      throw new RangeError("session: growth schema 1 replay requires current normal origin");
    }
  } else if (origin?.growth_schema_version !== undefined) {
    throw new RangeError("session: growth origin requires replay schema marker");
  }
  if (
    replay.normal_economy_schema_version !== undefined ||
    origin?.economy_schema_version !== undefined ||
    replay.normal_growth_schema_version !== undefined
  ) {
    if (
      replay.normal_economy_schema_version !== 1 ||
      origin?.economy_schema_version !== 1 ||
      replay.normal_growth_schema_version !== 1 ||
      !rosterReplay
    ) {
      throw new RangeError("session: current normal economy requires its schema marker and origin");
    }
  }
  const oldOrigin =
    origin !== undefined && origin.ability_schema_version === undefined ? origin : undefined;
  if (!rosterReplay && origin !== undefined && oldOrigin === undefined) {
    // Previous schema-3 normal records had a single implicit Iolite kind.
    // New chart purchase IDs must not be accepted via that historical path.
    const restored = readLegacyProfileV5(
      JSON.stringify({
        schema_version: 3,
        stars: 0,
        opened: origin.opened,
        ...(origin.legacy_abilities !== undefined
          ? { legacy_abilities: origin.legacy_abilities }
          : {}),
        formation: { ...origin.formation, goddess_squads: [] },
      }),
    );
    if (!restored.ok || restored.value.formation === null) {
      throw new RangeError("session: invalid historical normal origin");
    }
  }
  if (oldOrigin !== undefined) {
    // Only replay reconstruction may interpret an older ownership record.
    // A new normal start never guesses missing rank permissions.
    if (oldOrigin.legacy_abilities !== undefined) {
      throw new RangeError("session: invalid legacy normal origin");
    }
    const restored = readLegacyProfileV5(
      JSON.stringify({
        schema_version: 2,
        stars: 0,
        opened: oldOrigin.opened,
        formation: { ...oldOrigin.formation, goddess_squads: [] },
      }),
    );
    if (!restored.ok || restored.value.formation === null) {
      throw new RangeError("session: invalid legacy normal origin");
    }
    origin = {
      ...copyNormalOrigin(oldOrigin),
      ability_schema_version: 3,
      ...(restored.value.legacy_abilities !== undefined
        ? { legacy_abilities: restored.value.legacy_abilities }
        : {}),
    };
  }
  const session = new Session(
    {
      seed: replay.seed,
      setup: replay.setup,
      ...(replay.play_mode !== undefined ? { playMode: replay.play_mode } : {}),
      ...(origin !== undefined ? { normalOrigin: origin } : {}),
    },
    replay.play_mode === "normal" && replay.normal_growth_schema_version === undefined
      ? LEGACY_NORMAL_REPLAY
      : undefined,
  );
  // Validate identity metadata even if an invalid record would never reach
  // the toggle. New normal records require exact seat entitlements throughout.
  for (const entry of replay.adjutant_log) {
    if (!rosterReplay && entry.kind !== PROFILED_GODDESS_KIND && !hasGoddessIdentity(entry))
      continue;
    if (!entry.enabled) {
      if (hasGoddessIdentity(entry) || entry.kind !== undefined || entry.bot_seed !== undefined)
        throw new RangeError("session: invalid profiled replay toggle");
      continue;
    }
    if (entry.kind === undefined) throw new RangeError("session: invalid profiled replay toggle");
    session.validateAdjutantConfig(entry.squad, adjutantConfigFromToggle(entry));
  }
  let cmdIdx = 0;
  let logIdx = 0;

  while (!session.over()) {
    const t = session.tick();

    while (logIdx < replay.adjutant_log.length && replay.adjutant_log[logIdx]!.tick === t) {
      const entry = replay.adjutant_log[logIdx]!;
      logIdx++;
      if (!entry.enabled) {
        if (hasGoddessIdentity(entry))
          throw new RangeError("session: disabled toggle cannot carry a goddess identity");
        session.setSquadAdjutant(entry.squad, null);
      } else {
        if (entry.kind === undefined) {
          throw new Error(`session: adjutant_log entry at tick ${t} missing kind`);
        }
        session.setSquadAdjutant(entry.squad, adjutantConfigFromToggle(entry));
      }
    }

    while (cmdIdx < replay.commands.length && replay.commands[cmdIdx]!.tick === t) {
      const cmd = replay.commands[cmdIdx]!;
      const source = replay.command_sources[cmdIdx] ?? "player";
      cmdIdx++;
      if (source === "adjutant") {
        // Reconstructed adjutants emit their own commands deterministically.
        continue;
      }
      session.enqueue(
        {
          type: cmd.type,
          squad: cmd.squad,
          ...(cmd.point !== undefined ? { point: cmd.point } : {}),
          ...(cmd.node !== undefined ? { node: cmd.node } : {}),
        },
        source,
      );
    }

    session.stepOnce();
  }

  if (
    (rosterReplay && logIdx !== replay.adjutant_log.length) ||
    replay.adjutant_log.slice(logIdx).some((e) => e.kind === PROFILED_GODDESS_KIND)
  )
    throw new RangeError("session: unreached profiled replay toggle");
  const rebuilt = session.replay();
  if (oldOrigin !== undefined) {
    // Preserve the old wire metadata only on replay reconstruction. It is
    // not accepted as a new Session origin, even after successful replay.
    const { normal_ability_schema_version: _schema, ...legacyRebuilt } = rebuilt;
    void _schema;
    return {
      result: session.result(),
      replay: { ...legacyRebuilt, normal_origin: copyNormalOrigin(oldOrigin) },
    };
  }
  return { result: session.result(), replay: rebuilt };
}
