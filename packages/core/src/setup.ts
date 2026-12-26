import {
  JobTier,
  abilityIndex,
  enemyIndex,
  jobIndex,
  lineageAbilityRows,
} from "./content/index.js";
import {
  APEX_KINDS,
  ENEMY_FAST,
  ENEMY_RANGED,
  ENEMY_NORMAL,
  ENEMY_STRONG,
  MAX_SQUADS,
  NORMAL_MAX_SQUADS,
  recruitNode,
  tables,
} from "./params.js";
import { resolveAbilityGrowth, type AbilityGrowthRow } from "./ability-growth.js";
import { resolveJobGrowth } from "./job-growth.js";
import { ultimateForJob, type UltimateDef } from "./ultimate.js";
import { resolveUltimateGrowth } from "./ultimateGrowth.js";
import { resolveTuning, type Tuning, type TuningOverrides } from "./tuning.js";

export interface Unlocked {
  readonly jobs: readonly string[];
  readonly abilities: readonly string[];
}

export interface Member {
  readonly squad: number;
  readonly job: string;
}

export interface JobAbility {
  readonly job: string;
  readonly ability: string;
}

/** #547: the two measured early-exposure comparison preparations, debug only. */
export type RangedStandoffTrial = "early" | "standoff";

export interface Setup {
  readonly unlocked: Unlocked;
  /**
   * The job of each squad, squad 1 first. Its length is the number of
   * squads, 1 to MAX_SQUADS (prototype-spec §4.3, #121).
   */
  readonly squad_jobs: readonly string[];
  /**
   * The most adventurers one squad may hold, starting members included
   * (#121). Omitted means no limit per squad; the whole party is still
   * limited by the recruit node's limit.
   */
  readonly squad_limit?: number;
  readonly start: readonly Member[];
  readonly abilities: readonly JobAbility[];
  /** Opt-in per-job ability capacity (1–3 for the prototype). Omitted jobs have one slot. */
  readonly ability_slots?: Readonly<Record<string, number>>;
  /** All acquired abilities of this lineage at or below the job rank are active. */
  readonly ability_rules?: "lineage_passive";
  /** Technique permission by unlocked job ID (ordinary plan or explicit trial); absent/empty means none. */
  readonly ultimate_jobs?: readonly string[];
  /** Explicit debug trial technique MP levels by enabled job ID (#466). */
  readonly ultimate_levels?: Readonly<Record<string, number>>;
  /** Explicit debug trial MP purchase levels by job ID (#175); absent/zero has no effect. */
  readonly job_levels?: Readonly<Record<string, number>>;
  /** Explicit debug trial MP levels by ability ID (#467), independent of equipment/job. */
  readonly ability_levels?: Readonly<Record<string, number>>;
  /** Explicit debug preparation permitting run-local TP ability purchases (#477). */
  readonly ability_tp_trial?: boolean;
  /**
   * The enemy kinds that may come out of nests (#160): "normal"; "strong", from
   * the "strong kinds mix in" escalation; and "fast", as the ring of nests
   * widens (#312). Omitted means the three legacy ordinary kinds. The #416 "ranged" trial candidate requires an explicit list and nest_composition. A list without "strong" leaves that
   * escalation out. "normal" is required.
   */
  readonly enemy_kinds?: readonly string[];
  /** Opt-in nest-composition playtest (#413); omitted/false keeps the legacy schedule. */
  readonly nest_composition?: boolean;
  /** Canonical ordinary profile composition with progressive exposure, not a trial. */
  readonly nest_composition_rules?: "profiled";
  /** Explicit composition playtest (#463): nest-born enemies keep attacking the guild after contact. */
  readonly guild_attack_trial?: boolean;
  /** Canonical normal recurring structure attacks (#606). */
  readonly guild_attack_rules?: "persistent";
  /** Explicit reward-timing playtest (#495), not a normal tuning or unlock. */
  readonly nest_reward_trial?: boolean;
  /** #561/#579: actual pending cancelled heads paid nominal TP only, explicit debug comparison. */
  readonly cancelled_wave_payout_trial?: boolean;
  /** Explicit front renewal playtest (#500) on the guild-attack control. */
  readonly front_renewal_trial?: boolean;
  /** Shared early 5% exposure; only standoff adds the ranged acquisition change. */
  readonly ranged_standoff_trial?: RangedStandoffTrial;
  /** Canonical ordinary territory mechanics (not a debug preparation). */
  readonly territory_rules?: "normalized";
  /** Canonical no-TP run. The absence retains the historical purchasing economy. */
  readonly economy_rules?: "none";
  /** Explicit debugging-only territory combat candidate. */
  readonly territory_lamp_trial?: boolean;
  /** #583: replaces the global Hikui drain with site strikes in the territory trial. */
  readonly territory_site_strike_trial?: boolean;
  /** #590: within the site-strike trial, only guild hits use the old single Hikui pressure. */
  readonly territory_site_strike_guild_normalized?: boolean;
  /**
   * The kinds a Hikui (灯喰い) may take (#160): "fortress", "heavy", "boss".
   * Omitted means all three, drawn as before.
   */
  readonly apex_kinds?: readonly string[];
  readonly no_boss?: boolean;
  readonly tuning?: TuningOverrides;
}

// The original test setup is also the implicit batch/search baseline. Adding
// candidate content rows must not silently open new jobs in these old runs (#52).
const DEFAULT_SETUP_JOBS = ["warrior", "archer", "mage", "priest"] as const;

export function defaultSetup(): Setup {
  return {
    unlocked: {
      jobs: [...DEFAULT_SETUP_JOBS],
      abilities: tables.abilities.map((a) => a.name),
    },
    squad_jobs: [...DEFAULT_SETUP_JOBS],
    start: [
      { squad: 1, job: "warrior" },
      { squad: 1, job: "archer" },
    ],
    abilities: [
      { job: "warrior", ability: "brace" },
      { job: "archer", ability: "snipe" },
      { job: "mage", ability: "fireball" },
      { job: "priest", ability: "blessing" },
    ],
  };
}

export function firstPlaySetup(): Setup {
  return {
    unlocked: {
      jobs: ["warrior", "archer"],
      abilities: [],
    },
    squad_jobs: ["warrior", "archer", "warrior", "archer"],
    start: [
      { squad: 1, job: "warrior" },
      { squad: 1, job: "archer" },
    ],
    abilities: [],
  };
}

/**
 * firstStateSetup is the first state before any unlock (prototype-spec §4.4,
 * #120, #121): one squad, one adventurer per squad, starting with one
 * warrior. Only the warrior is open, since jobs open at unlock step 4.
 * Hikui come as the fortress only (#160).
 */
export function firstStateSetup(): Setup {
  return {
    unlocked: {
      jobs: ["warrior"],
      abilities: [],
    },
    squad_jobs: ["warrior"],
    squad_limit: 1,
    start: [{ squad: 1, job: "warrior" }],
    abilities: [],
    // The fortress has no attack, so one adventurer is not cut down by a
    // Hikui at once (prototype-spec §5.2.5, #160).
    apex_kinds: ["fortress"],
    // Short, fast runs in which both sides grow by multiplying
    // (prototype-spec §4.4, #133). All 【仮】.
    tuning: {
      // Every purchase makes the squad half again as strong.
      upgrade_step_percent: 0,
      upgrade_growth_percent: 50,
      upgrade_cost_growth_percent: 20,
      // More members make a squad stronger for little more (#144): an upgrade costs 25% more
      // for each member past the first, and a recruit joins at the squad's stage.
      upgrade_member_cost_percent: 25,
      recruit_stage_percent: 100,
      start_loot: 10,
      kill_loot_percent: 1000,
      // What a strong hit has left goes on, so growth shows as more enemies felled.
      carry_max_targets: 8,
      // Enemies come in crowds and grow by multiplying too. Fewer than with more squads
      // (moreSquadsTuning): a lone adventurer led by the goddess fell within two minutes (#313).
      spawn_per_window: 10_000,
      spawn_growth_percent: 50,
      stat_step_percent: 40,
      depth_need: 600,
      depth_need_step_percent: 5,
      depth_per_kill: 1,
      // Depth rises often, so a Hikui comes at every third depth only.
      apex_depth_interval: 3,
      // Standing Hikui wear the guild down fast, so each unlock buys a little more time
      // instead of every run lasting seven minutes (prototype-spec §7.4, #135).
      apex_drain_per_second: 4,
      // The adventurer and the guild fall easily, and the adventurer is soon back.
      guild_durability: 4000,
      adventurer_hp_percent: 40,
      revive_ticks: 80,
      // Less walking.
      adventurer_speed_percent: 200,
      small_nest_hp: 3000,
      nest_base_hp: 9000,
      nest_score: 50,
      nest_loot_bonus: 30,
      // Coming near is enough to start a fight.
      range_percent: 400,
      aggro_range: 600,
      nest_attack_range: 250,
      guild_reach_range: 80,
    },
  };
}

/**
 * The values that change with the number of squads (unlock step 2,
 * prototype-spec §4.4, #134): enough ともしび to fill the squads early, more
 * enemies than one adventurer can hold (#313), and from the third squad on
 * prices that rise more slowly. Squads share the ともしび and each pays for its
 * own upgrades, so without that a third and a fourth squad made runs neither
 * longer nor better (#135). The points stay as in step 1, so
 * scores of both steps count alike. 【仮】
 */
export function moreSquadsTuning(squads: number): TuningOverrides {
  return {
    start_loot: 300,
    spawn_per_window: 12_000,
    upgrade_cost_growth_percent: squads >= 4 ? 17 : squads === 3 ? 19 : 20,
  };
}

/**
 * moreSquadsSetup is unlock step 2 (prototype-spec §4.4, #143): the first
 * state with 2 to NORMAL_MAX_SQUADS squads open and moreSquadsTuning on top.
 * Everything else stays as in the first state, so a run still starts with one
 * adventurer in squad 1, and the other squads get theirs by deploying. 【仮】
 */
export function moreSquadsSetup(squads: number): Setup {
  if (!Number.isSafeInteger(squads) || squads < 2 || squads > NORMAL_MAX_SQUADS) {
    throw new RangeError(
      `core: moreSquadsSetup takes 2 to ${NORMAL_MAX_SQUADS} squads (got ${squads})`,
    );
  }
  const first = firstStateSetup();
  return {
    ...first,
    squad_jobs: new Array<string>(squads).fill("warrior"),
    tuning: { ...first.tuning, ...moreSquadsTuning(squads) },
  };
}

/**
 * How many adventurers a squad may have after each item of unlock step 3
 * (prototype-spec §4.4, #144). With ten, scores fell: recruits took the
 * ともしび that upgrades need. 【仮】
 */
export const MEMBER_LIMITS: readonly number[] = Object.freeze([2, 3, 4, 5]);

/**
 * The kinds a Hikui may take once a squad may have two (prototype-spec §5.2.5,
 * #144): the heavy and the boss fell a lone adventurer in a hit or two, so
 * they wait for step 3.
 */
export const MORE_MEMBERS_APEX_KINDS: readonly string[] = Object.freeze([
  "fortress",
  "heavy",
  "boss",
]);

/**
 * The value that changes with the squad limit (unlock step 3, #144). Recruits
 * take the ともしび of the first minutes, so without a lower price for members
 * past the first, a fifth adventurer per squad lowered the score. 【仮】
 */
export function moreMembersTuning(limit: number): TuningOverrides {
  return { upgrade_member_cost_percent: limit >= 5 ? 18 : 25 };
}

/**
 * moreMembersSetup is unlock step 3 with only its squad limit opened
 * (prototype-spec §4.4, #144): four squads that may each have `limit`
 * adventurers, against every kind of Hikui. 【仮】
 */
export function moreMembersSetup(limit: number): Setup {
  if (!MEMBER_LIMITS.includes(limit)) {
    throw new RangeError(
      `core: moreMembersSetup takes a limit of ${MEMBER_LIMITS.join(", ")} (got ${limit})`,
    );
  }
  const four = moreSquadsSetup(NORMAL_MAX_SQUADS);
  return {
    ...four,
    squad_limit: limit,
    apex_kinds: [...MORE_MEMBERS_APEX_KINDS],
    tuning: { ...four.tuning, ...moreMembersTuning(limit) },
  };
}

/** squadCount is the number of squads a setup has (#121). */
export function squadCount(st: Setup): number {
  return st.squad_jobs.length;
}

export interface ResolvedSetup {
  /** One job index per squad; its length is the number of squads. */
  readonly squadJob: readonly number[];
  /** The most adventurers per squad, or 0 for no limit per squad. */
  readonly squadLimit: number;
  readonly start: readonly Member[];
  readonly abilityOf: readonly (readonly number[])[];
  /** Historical equipment capacity only. */
  readonly abilitySlots: readonly number[];
  readonly abilityRules?: "lineage_passive";
  /** Validated technique permissions, in canonical job table order. */
  readonly ultimateJobs: readonly number[];
  /** Per-job absolute purchased levels and resolved enabled definitions. */
  readonly ultimateLevels: readonly number[];
  readonly ultimateDefinitions: readonly (UltimateDef | undefined)[];
  /** Absolute purchase levels and effective pristine bases, in job table order. */
  readonly jobLevels: readonly number[];
  /** Absolute MP levels and complete effect rows at each permitted TP level. */
  readonly abilityLevels: readonly number[];
  readonly abilityTpTrial: boolean;
  readonly abilityGrowth: readonly AbilityGrowthRow[];
  readonly jobBaseStats: readonly { readonly hp: number; readonly attack: number }[];
  /** Validated unlocked ability IDs, in table order. Includes unequipped abilities. */
  readonly unlockedAbilities: readonly number[];
  /** Whether the "strong kinds mix in" escalation may happen (enemy_kinds, #160). */
  readonly strongAllowed: boolean;
  readonly nestComposition: boolean;
  readonly nestCompositionRules?: "profiled";
  readonly guildAttackTrial: boolean;
  readonly guildAttackRules?: "persistent";
  readonly guildAttackEnabled: boolean;
  readonly nestRewardTrial: boolean;
  readonly cancelledWavePayoutTrial: boolean;
  readonly territoryRules?: "normalized";
  readonly economyRules?: "none";
  readonly territoryLampTrial: boolean;
  readonly territorySiteStrikeTrial: boolean;
  readonly territorySiteStrikeGuildNormalized: boolean;
  readonly frontRenewalTrial: boolean;
  readonly rangedStandoffTrial: RangedStandoffTrial | undefined;
  /** Explicit new candidate, only in an opt-in composition trial (#416). */
  readonly rangedAllowed: boolean;
  /** Whether fast enemies mix in as the ring widens (enemy_kinds, #312). */
  readonly fastAllowed: boolean;
  /** Enemy rows a Hikui may take, in APEX_KINDS order; all of them when apex_kinds is omitted. */
  readonly apexKinds: readonly number[];
  /** True when the setup sets enemy_kinds or apex_kinds, so the run hashes them (#160). */
  readonly kindsSet: boolean;
  readonly noBoss: boolean;
  readonly tuning: Tuning;
  readonly contentHash: string;
}

// One indivisible, unadopted reward-timing candidate (#488/#495).
export const NEST_REWARD_TRIAL_CENTI = 8_000;
const NEST_REWARD_CONTROL_BONUS = 65;
const NEST_REWARD_TRIAL_BONUS = 64;

export function resolveSetup(st: Setup): { resolved: ResolvedSetup; errors: string[] } {
  const errs: string[] = [];
  const add = (msg: string): void => {
    errs.push(`core: setup: ${msg}`);
  };

  const jobUnlocked = new Array<boolean>(tables.jobs.length).fill(false);
  const abilityOf = tables.jobs.map(() => [] as number[]);
  const abilitySlots = new Array<number>(tables.jobs.length).fill(1);

  for (const name of st.unlocked.jobs) {
    const j = jobIndex(tables, name);
    if (j < 0) {
      add(`unknown job "${name}"`);
    } else if (jobUnlocked[j]) {
      add(`job "${name}" unlocked twice`);
    } else {
      jobUnlocked[j] = true;
    }
  }

  const abUnlocked = new Array<boolean>(tables.abilities.length).fill(false);
  for (const name of st.unlocked.abilities) {
    const a = abilityIndex(tables, name);
    if (a < 0) {
      add(`unknown ability "${name}"`);
    } else if (abUnlocked[a]) {
      add(`ability "${name}" unlocked twice`);
    } else {
      abUnlocked[a] = true;
    }
  }

  const jobOf = (where: string, name: string): { id: number; ok: boolean } => {
    const j = jobIndex(tables, name);
    if (j < 0) {
      add(`${where}: unknown job "${name}"`);
      return { id: 0, ok: false };
    }
    if (!jobUnlocked[j]) {
      add(`${where}: job "${name}" is not unlocked`);
      return { id: 0, ok: false };
    }
    return { id: j, ok: true };
  };

  const ultimateJobs: number[] = [];
  if (st.ultimate_jobs !== undefined) {
    if (!Array.isArray(st.ultimate_jobs)) {
      add("ultimate_jobs must be a list");
    } else {
      for (const name of st.ultimate_jobs) {
        const { id, ok } = jobOf("ultimate_jobs", name);
        if (!ok) continue;
        if (
          ultimateForJob(name) === undefined ||
          (tables.jobs[id]!.tier !== JobTier.Silver && tables.jobs[id]!.tier !== JobTier.Gold)
        ) {
          add(`ultimate_jobs: job "${name}" has no technique`);
        } else if (ultimateJobs.includes(id)) {
          add(`ultimate_jobs: job "${name}" listed twice`);
        } else {
          ultimateJobs.push(id);
        }
      }
      ultimateJobs.sort((a, b) => a - b);
    }
  }

  const count = st.squad_jobs.length;
  if (count < 1 || count > MAX_SQUADS) {
    add(`squad_jobs has ${count} entries, want 1 to ${MAX_SQUADS}`);
  }
  const squadJob = new Array<number>(Math.min(Math.max(count, 0), MAX_SQUADS)).fill(0);
  for (let q = 0; q < squadJob.length; q++) {
    const { id, ok } = jobOf(`squad ${q + 1}`, st.squad_jobs[q]!);
    if (ok) {
      squadJob[q] = id;
    }
  }

  const limit = recruitNode().limit;
  let squadLimit = 0;
  if (st.squad_limit !== undefined) {
    if (!Number.isSafeInteger(st.squad_limit) || st.squad_limit < 1 || st.squad_limit > limit) {
      add(`squad_limit is ${st.squad_limit}, want an integer from 1 to ${limit}`);
    } else {
      squadLimit = st.squad_limit;
    }
  }
  if (st.start.length === 0 || st.start.length > limit) {
    add(`the starting party has ${st.start.length} adventurers, want 1 to ${limit}`);
  }
  const perSquad = new Array<number>(squadJob.length).fill(0);
  for (let i = 0; i < st.start.length; i++) {
    const m = st.start[i]!;
    if (!Number.isSafeInteger(m.squad) || m.squad < 1 || m.squad > squadJob.length) {
      add(`starting member ${i}: squad ${m.squad}`);
    } else {
      perSquad[m.squad - 1]!++;
    }
    jobOf(`starting member ${i}`, m.job);
  }
  for (let q = 0; q < perSquad.length; q++) {
    if (squadLimit > 0 && perSquad[q]! > squadLimit) {
      add(`squad ${q + 1} starts with ${perSquad[q]} adventurers, over squad_limit ${squadLimit}`);
    }
  }

  if (st.economy_rules !== undefined && st.economy_rules !== "none") {
    add("economy_rules must be none");
  }
  if (st.economy_rules === "none") {
    if (st.territory_rules !== "normalized") {
      add("economy_rules requires normalized territory_rules");
    }
    if (st.ability_tp_trial !== undefined) {
      add("economy_rules cannot use ability_tp_trial");
    }
    if (squadLimit === 0) {
      add("economy_rules requires an explicit squad_limit");
    }
    for (let q = 0; q < perSquad.length; q++) {
      if (perSquad[q] !== squadLimit) {
        add(`economy_rules requires squad ${q + 1} to start with squad_limit members`);
      }
    }
    for (const m of st.start) {
      if (
        Number.isSafeInteger(m.squad) &&
        m.squad >= 1 &&
        m.squad <= squadJob.length &&
        m.job !== st.squad_jobs[m.squad - 1]
      ) {
        add("economy_rules requires starting members to match the prepared job");
      }
    }
  }

  if (st.ability_rules !== undefined && st.ability_rules !== "lineage_passive") {
    add("ability_rules must be lineage_passive");
  }
  if (st.ability_rules === "lineage_passive") {
    if (st.economy_rules !== "none" || st.territory_rules !== "normalized") {
      add("ability_rules requires economy_rules none and normalized territory_rules");
    }
    if (st.ability_slots !== undefined || st.ability_tp_trial !== undefined) {
      add("ability_rules cannot use equipment slots or ability_tp_trial");
    }
    const expected = lineageAbilityRows(st.unlocked.jobs, st.unlocked.abilities);
    if (
      !Array.isArray(st.abilities) ||
      st.abilities.length !== expected.length ||
      !expected.every(({ job, ability }, i) => {
        const row = st.abilities[i];
        return (
          row !== null && typeof row === "object" && row.job === job && row.ability === ability
        );
      })
    ) {
      add("ability_rules requires exact lineage-passive ability rows in content order");
    }
    for (const { job, ability } of expected) {
      abilityOf[jobIndex(tables, job)]!.push(abilityIndex(tables, ability));
    }
  } else {
    if (st.ability_slots !== undefined) {
      if (
        typeof st.ability_slots !== "object" ||
        st.ability_slots === null ||
        Array.isArray(st.ability_slots)
      ) {
        add("ability_slots must be an object");
      } else {
        for (const [name, cap] of Object.entries(st.ability_slots)) {
          const { id, ok } = jobOf("ability_slots", name);
          if (!Number.isSafeInteger(cap) || cap < 1 || cap > 3) {
            add(`ability_slots: job "${name}" wants an integer from 1 to 3`);
          } else if (ok) {
            abilitySlots[id] = cap;
          }
        }
      }
    }

    for (const ja of st.abilities) {
      const { id: j, ok } = jobOf("abilities", ja.job);
      const a = abilityIndex(tables, ja.ability);
      if (a < 0) {
        add(`unknown ability "${ja.ability}"`);
      } else if (!abUnlocked[a]) {
        add(`ability "${ja.ability}" is not unlocked`);
      } else if (ok) {
        const selected = abilityOf[j]!;
        if (selected.includes(a)) {
          add(`job "${ja.job}" has ability "${ja.ability}" twice`);
        } else if (selected.length >= abilitySlots[j]!) {
          add(
            abilitySlots[j] === 1
              ? `job "${ja.job}" has two abilities`
              : `job "${ja.job}" exceeds ability_slots ${abilitySlots[j]}`,
          );
        } else {
          selected.push(a);
        }
      }
    }
  }
  // Equipment order is not a gameplay choice. Apply each job's abilities in table order.
  for (const selected of abilityOf) selected.sort((a, b) => a - b);

  const kindList = (
    field: string,
    names: readonly string[] | undefined,
    allowed: readonly number[],
  ): boolean[] | undefined => {
    if (names === undefined) {
      return undefined;
    }
    if (!Array.isArray(names)) {
      add(`${field} must be a list`);
      return undefined;
    }
    const on = new Array<boolean>(tables.enemies.length).fill(false);
    if (names.length === 0) {
      add(`${field} is empty`);
    }
    for (const name of names) {
      const e = enemyIndex(tables, name);
      if (e < 0 || !allowed.includes(e)) {
        add(`${field}: unknown kind "${name}"`);
      } else if (on[e]) {
        add(`${field}: kind "${name}" listed twice`);
      } else {
        on[e] = true;
      }
    }
    return on;
  };
  const enemyOn = kindList("enemy_kinds", st.enemy_kinds, [
    ENEMY_NORMAL,
    ENEMY_STRONG,
    ENEMY_FAST,
    ENEMY_RANGED,
  ]);
  const rangedAllowed = enemyOn?.[ENEMY_RANGED] === true;
  if (rangedAllowed && st.nest_composition !== true) {
    add('enemy_kinds "ranged" requires nest_composition trial');
  }
  if (enemyOn !== undefined && st.enemy_kinds!.length > 0 && enemyOn[ENEMY_NORMAL] !== true) {
    add(`enemy_kinds must include "normal"`);
  }
  if (st.ranged_standoff_trial !== undefined) {
    if (st.ranged_standoff_trial !== "early" && st.ranged_standoff_trial !== "standoff") {
      add('ranged_standoff_trial must be "early" or "standoff"');
    }
    if (!rangedAllowed || st.nest_composition !== true) {
      add("ranged_standoff_trial requires nest_composition and ranged enemy kind");
    }
    if (
      st.guild_attack_trial === true ||
      st.nest_reward_trial === true ||
      st.front_renewal_trial === true
    ) {
      add("ranged_standoff_trial is a separate playtest");
    }
  }
  const apexOn = kindList("apex_kinds", st.apex_kinds, APEX_KINDS);
  const apexKinds = apexOn === undefined ? [...APEX_KINDS] : APEX_KINDS.filter((k) => apexOn[k]);

  if (st.nest_composition_rules !== undefined && st.nest_composition_rules !== "profiled") {
    add("nest_composition_rules must be profiled");
  }
  if (
    st.nest_composition_rules === "profiled" &&
    (st.territory_rules !== "normalized" ||
      st.economy_rules !== "none" ||
      st.ability_rules !== "lineage_passive" ||
      st.nest_composition !== undefined ||
      st.enemy_kinds !== undefined)
  ) {
    add(
      "nest_composition_rules requires canonical ordinary rules and all ordinary kinds, not debug flags",
    );
  }
  if (st.nest_composition !== undefined && typeof st.nest_composition !== "boolean") {
    add("nest_composition must be true or false");
  }

  if (st.guild_attack_rules !== undefined && st.guild_attack_rules !== "persistent") {
    add("guild_attack_rules must be persistent");
  }
  if (
    st.guild_attack_rules === "persistent" &&
    (st.nest_composition_rules !== "profiled" ||
      st.territory_rules !== "normalized" ||
      st.economy_rules !== "none" ||
      st.ability_rules !== "lineage_passive" ||
      st.guild_attack_trial !== undefined)
  ) {
    add("guild_attack_rules requires canonical ordinary rules, not debug flags");
  }
  if (st.guild_attack_trial !== undefined && typeof st.guild_attack_trial !== "boolean") {
    add("guild_attack_trial must be true or false");
  }
  if (st.guild_attack_trial === true && st.nest_composition !== true) {
    add("guild_attack_trial requires nest_composition trial");
  }
  if (st.front_renewal_trial !== undefined && typeof st.front_renewal_trial !== "boolean") {
    add("front_renewal_trial must be true or false");
  }
  if (st.front_renewal_trial === true && st.guild_attack_trial !== true) {
    add("front_renewal_trial requires guild_attack_trial");
  }
  if (st.front_renewal_trial === true && st.nest_reward_trial === true) {
    add("front_renewal_trial and nest_reward_trial are separate playtests");
  }

  const jobGrowth = resolveJobGrowth(tables.jobs, st.unlocked.jobs, st.job_levels);
  if (!jobGrowth.ok) {
    for (const err of jobGrowth.errors) add(err);
  }

  const abilityGrowth = resolveAbilityGrowth(
    tables.abilities,
    st.unlocked.abilities,
    st.ability_levels,
  );
  if (!abilityGrowth.ok) {
    for (const err of abilityGrowth.errors) add(err);
  }

  const ultimateGrowth = resolveUltimateGrowth(
    st.ultimate_levels,
    st.unlocked.jobs,
    ultimateJobs.map((job) => tables.jobs[job]!.name),
  );
  for (const err of ultimateGrowth.errors) add(err);
  const techniqueLevels =
    ultimateGrowth.errors.length === 0 ? canonicalUltimateLevels(st.ultimate_levels) : undefined;

  if (st.ability_tp_trial !== undefined && typeof st.ability_tp_trial !== "boolean") {
    add("ability_tp_trial must be true or false");
  }
  if (
    st.ability_tp_trial === true &&
    abilityGrowth.ok &&
    !abilityGrowth.levels.some((n) => n > 0)
  ) {
    add("ability_tp_trial requires a positive ability_levels purchase");
  }

  if (st.nest_reward_trial !== undefined && typeof st.nest_reward_trial !== "boolean") {
    add("nest_reward_trial must be true or false");
  }
  if (
    st.cancelled_wave_payout_trial !== undefined &&
    typeof st.cancelled_wave_payout_trial !== "boolean"
  ) {
    add("cancelled_wave_payout_trial must be true or false");
  }
  const cancelledWavePayoutTrial = st.cancelled_wave_payout_trial === true;
  // #579: only the measured standoff combination may share the existing
  // composition/early-exposure machinery. The separate early and composition
  // controls remain isolated; their flags alone do not unlock this pairing.
  const standoffPayout =
    st.ranged_standoff_trial === "standoff" && st.nest_composition === true && rangedAllowed;
  if (
    cancelledWavePayoutTrial &&
    (st.nest_reward_trial === true ||
      (!standoffPayout &&
        (st.nest_composition === true || st.ranged_standoff_trial !== undefined)) ||
      st.guild_attack_trial === true ||
      st.front_renewal_trial === true ||
      st.ability_tp_trial === true)
  ) {
    add("cancelled_wave_payout_trial is a separate playtest");
  }
  if (st.territory_rules !== undefined && st.territory_rules !== "normalized") {
    add("territory_rules must be normalized");
  }
  if (
    st.territory_rules === "normalized" &&
    (st.territory_lamp_trial !== undefined ||
      st.territory_site_strike_trial !== undefined ||
      st.territory_site_strike_guild_normalized !== undefined ||
      st.nest_composition !== undefined ||
      st.guild_attack_trial !== undefined ||
      st.nest_reward_trial !== undefined ||
      st.cancelled_wave_payout_trial !== undefined ||
      st.front_renewal_trial !== undefined ||
      st.ranged_standoff_trial !== undefined)
  ) {
    add("territory_rules cannot be combined with debug battle trials");
  }
  if (st.territory_lamp_trial !== undefined && typeof st.territory_lamp_trial !== "boolean") {
    add("territory_lamp_trial must be true or false");
  }
  if (
    st.territory_lamp_trial === true &&
    (st.nest_composition === true ||
      st.guild_attack_trial === true ||
      st.nest_reward_trial === true ||
      cancelledWavePayoutTrial ||
      st.front_renewal_trial === true ||
      st.ranged_standoff_trial !== undefined ||
      st.ability_tp_trial === true)
  ) {
    add("territory_lamp_trial is a separate playtest");
  }
  if (
    st.territory_site_strike_trial !== undefined &&
    typeof st.territory_site_strike_trial !== "boolean"
  ) {
    add("territory_site_strike_trial must be true or false");
  }
  if (st.territory_site_strike_trial === true && st.territory_lamp_trial !== true) {
    add("territory_site_strike_trial requires territory_lamp_trial");
  }
  if (
    st.territory_site_strike_guild_normalized !== undefined &&
    typeof st.territory_site_strike_guild_normalized !== "boolean"
  ) {
    add("territory_site_strike_guild_normalized must be true or false");
  }
  if (
    st.territory_site_strike_guild_normalized === true &&
    st.territory_site_strike_trial !== true
  ) {
    add("territory_site_strike_guild_normalized requires territory_site_strike_trial");
  }
  // Validate the original tuning before deriving trial values; do not mask
  // invalid input or silently override another reward experiment.
  const baseTuning = resolveTuning(st.tuning);
  for (const err of baseTuning.errors) {
    errs.push(err);
  }
  const nestRewardTrial = st.nest_reward_trial === true;
  if (
    nestRewardTrial &&
    baseTuning.errors.length === 0 &&
    baseTuning.tuning.nest_loot_bonus !== NEST_REWARD_CONTROL_BONUS
  ) {
    add("nest_reward_trial requires the control nest_loot_bonus of 65");
  }
  const resolvedTuning =
    nestRewardTrial &&
    baseTuning.errors.length === 0 &&
    baseTuning.tuning.nest_loot_bonus === NEST_REWARD_CONTROL_BONUS
      ? resolveTuning({ ...st.tuning, nest_loot_bonus: NEST_REWARD_TRIAL_BONUS })
      : baseTuning;

  return {
    resolved: {
      squadJob,
      squadLimit,
      start: st.start.map((m) => ({ squad: m.squad, job: m.job })),
      abilityOf,
      abilitySlots,
      abilityRules: st.ability_rules,
      ultimateJobs,
      ultimateLevels: tables.jobs.map((job) => techniqueLevels?.[job.name] ?? 0),
      ultimateDefinitions: tables.jobs.map((job) => ultimateGrowth.definitions.get(job.name)),
      jobLevels: jobGrowth.ok ? jobGrowth.levels : tables.jobs.map(() => 0),
      abilityLevels: abilityGrowth.ok ? abilityGrowth.levels : tables.abilities.map(() => 0),
      abilityTpTrial: st.ability_tp_trial === true,
      abilityGrowth: abilityGrowth.ok
        ? abilityGrowth.abilities
        : tables.abilities.map((a) => ({ tpCap: 0, effectsByTpLevel: [a.effects] })),
      jobBaseStats: jobGrowth.ok ? jobGrowth.baseStats : tables.jobs,
      unlockedAbilities: abUnlocked.flatMap((unlocked, id) => (unlocked ? [id] : [])),
      strongAllowed: enemyOn === undefined || enemyOn[ENEMY_STRONG] === true,
      nestComposition: st.nest_composition === true || st.nest_composition_rules === "profiled",
      nestCompositionRules: st.nest_composition_rules,
      guildAttackTrial: st.guild_attack_trial === true,
      guildAttackRules: st.guild_attack_rules,
      guildAttackEnabled: st.guild_attack_trial === true || st.guild_attack_rules === "persistent",
      nestRewardTrial,
      cancelledWavePayoutTrial,
      territoryRules: st.territory_rules,
      economyRules: st.economy_rules,
      territoryLampTrial: st.territory_rules === "normalized" || st.territory_lamp_trial === true,
      territorySiteStrikeTrial:
        st.territory_rules === "normalized" || st.territory_site_strike_trial === true,
      territorySiteStrikeGuildNormalized:
        st.territory_rules === "normalized" || st.territory_site_strike_guild_normalized === true,
      frontRenewalTrial: st.front_renewal_trial === true,
      rangedStandoffTrial: st.ranged_standoff_trial,
      fastAllowed: enemyOn === undefined || enemyOn[ENEMY_FAST] === true,
      rangedAllowed,
      apexKinds: apexKinds.length > 0 ? apexKinds : [...APEX_KINDS],
      kindsSet: st.enemy_kinds !== undefined || st.apex_kinds !== undefined,
      noBoss: st.no_boss === true,
      tuning: resolvedTuning.tuning,
      contentHash: resolvedTuning.contentHash,
    },
    errors: errs,
  };
}

/** Only call after validating the raw setup. Omit zero levels in recorded input. */
export function canonicalJobLevels(levels: Setup["job_levels"]): Setup["job_levels"] {
  if (levels === undefined) return undefined;
  const entries = tables.jobs.flatMap((job) => {
    const level = levels[job.name] ?? 0;
    return level > 0 ? [[job.name, level] as const] : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Only call after validating the raw setup. Omit zero levels in recorded input. */
export function canonicalAbilityLevels(levels: Setup["ability_levels"]): Setup["ability_levels"] {
  if (levels === undefined) return undefined;
  const entries = tables.abilities.flatMap((ability) => {
    const level = levels[ability.name] ?? 0;
    return level > 0 ? [[ability.name, level] as const] : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Only call after validating the raw setup. Omit zero levels in recorded input. */
export function canonicalUltimateLevels(
  levels: Setup["ultimate_levels"],
): Setup["ultimate_levels"] {
  if (levels === undefined) return undefined;
  const entries = tables.jobs.flatMap((job) => {
    const level = levels[job.name] ?? 0;
    return level > 0 ? [[job.name, level] as const] : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function validateSetup(st: Setup): string[] {
  return resolveSetup(st).errors;
}
