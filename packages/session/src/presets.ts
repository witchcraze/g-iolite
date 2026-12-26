import { BotKind, type BotKindValue } from "@g-iolite/bots";
import {
  JobTier,
  defaultSetup,
  defaultContent,
  resolveAbilityGrowth,
  firstPlaySetup,
  firstStateSetup,
  moreMembersSetup,
  moreSquadsSetup,
  type Setup,
  type RangedStandoffTrial,
} from "@g-iolite/core";
import { setupUpTo, stage4JobSetup, stage5AbilitySetup } from "@g-iolite/core/meta";
import { DEFAULT_ADJUTANT_KIND } from "./session.js";

interface SetupPreset {
  /** Builds the setup anew for each caller. */
  readonly setup: () => Setup;
  /** The goddess a squad gets when its goddess is switched on. */
  readonly goddess: BotKindValue;
}

/** The #390 tier comparison's conditions, not an unlock-chart stage (#52).
 * The first squad starts with two different jobs as in the original comparison.
 * The other three squads deploy in their prepared order with the normal TP rules.
 */
function jobTierTrial(jobs: readonly [string, string, string, string]): Setup {
  const base = defaultSetup();
  return {
    ...base,
    unlocked: {
      jobs: [...base.unlocked.jobs, ...jobs.filter((job) => !base.unlocked.jobs.includes(job))],
      abilities: base.unlocked.abilities,
    },
    squad_jobs: [...jobs],
    start: [
      { squad: 1, job: jobs[0] },
      { squad: 1, job: jobs[1] },
    ],
    abilities: [],
    tuning: {
      start_loot: 600,
      kill_score_depth_step_percent: 50,
      spawn_depth_step_percent: 5,
    },
  };
}

/**
 * The built-in setups by name, and the only list of them in code: a row here is
 * enough to start a debug run with `?mode=debug&setup=<name>` (#206, #397). Names are
 * lowercase, since the URL is read without regard to case. README.md describes
 * them for people.
 */
const SILVER_JOBS = ["knight", "ranger", "sorcerer", "bishop"] as const;
const GOLD_JOBS = ["paladin", "bowmaster", "archmage", "saint"] as const;

function abilityGrowthTrialSetup(): Setup {
  return {
    ...jobTierTrial(["warrior", "ranger", "archmage", "saint"]),
    ability_slots: { ranger: 2, archmage: 3, saint: 3 },
    abilities: [
      { job: "warrior", ability: "snipe" },
      { job: "ranger", ability: "snipe" },
      { job: "ranger", ability: "pin" },
      { job: "archmage", ability: "fireball" },
      { job: "archmage", ability: "burst" },
      { job: "archmage", ability: "quick_cast" },
      { job: "saint", ability: "blessing" },
      { job: "saint", ability: "heal" },
      { job: "saint", ability: "retreat" },
    ],
    ability_levels: { snipe: 3, fireball: 1, pin: 2, blessing: 3, quick_cast: 3, heal: 3 },
  };
}

function guildAttackTrialSetup(): Setup {
  const base = jobTierTrial(["warrior", "archer", "mage", "priest"]);
  return {
    ...base,
    nest_composition: true,
    guild_attack_trial: true,
    tuning: { ...base.tuning, strong_max_percent: 0 },
  };
}

/** Exact bronze-stage4 preparation from #534; no accelerated gate/tuning. */
function rangedStandoffTrialSetup(mode: RangedStandoffTrial): Setup {
  return {
    ...stage4JobSetup(JobTier.Bronze),
    nest_composition: true,
    enemy_kinds: ["normal", "strong", "fast", "ranged"],
    ranged_standoff_trial: mode,
  };
}

const SETUP_PRESETS = {
  default: { setup: defaultSetup, goddess: DEFAULT_ADJUTANT_KIND },
  first_play: { setup: firstPlaySetup, goddess: DEFAULT_ADJUTANT_KIND },
  // Named non-persistent playtests; no MP unlock or new price.
  jobs_bronze: {
    setup: () => jobTierTrial(["warrior", "archer", "mage", "priest"]),
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  nest_composition_trial: {
    setup: () => {
      const base = jobTierTrial(["warrior", "archer", "mage", "priest"]);
      return { ...base, nest_composition: true, tuning: { ...base.tuning, strong_max_percent: 0 } };
    },
    goddess: BotKind.CompositionGoddess,
  },
  // #463: same preparation/conditions as the composition trial, only the
  // guild attack contract changes. No accelerated spawn or extra cap.
  guild_attack_trial: { setup: guildAttackTrialSetup, goddess: BotKind.CompositionGoddess },
  front_renewal_trial: {
    setup: () => ({ ...guildAttackTrialSetup(), front_renewal_trial: true }),
    goddess: BotKind.CompositionGoddess,
  },
  // Accelerated progression, not a proposed balance. Show the actual gate
  // and candidate in a short debug run with ordinary simulation commands.
  ranged_enemy_trial: {
    setup: () => {
      const base = jobTierTrial(["warrior", "archer", "mage", "priest"]);
      return {
        ...base,
        nest_composition: true,
        enemy_kinds: ["normal", "strong", "fast", "ranged"],
        no_boss: true,
        tuning: {
          ...base.tuning,
          strong_max_percent: 0,
          nest_attack_range: 5000,
          nest_base_hp: 700,
          small_nest_hp: 500,
          depth_need: 100,
          depth_need_step_percent: 0,
          depth_nest_permille: 3000,
          depth_per_second: 5,
          nest_forecast_ticks: 40,
          spawn_per_window: 12_000,
          spawn_depth_step_percent: 0,
          stat_step_percent: 5,
        },
      };
    },
    goddess: BotKind.CompositionGoddess,
  },
  ranged_early_trial: {
    setup: () => rangedStandoffTrialSetup("early"),
    goddess: BotKind.CompositionGoddess,
  },
  ranged_standoff_trial: {
    setup: () => rangedStandoffTrialSetup("standoff"),
    goddess: BotKind.CompositionGoddess,
  },
  // #579: exactly the existing standoff comparison plus cancelled-wave payout.
  ranged_standoff_cancelled_wave_payout: {
    setup: () => ({ ...rangedStandoffTrialSetup("standoff"), cancelled_wave_payout_trial: true }),
    goddess: BotKind.CompositionGoddess,
  },
  jobs_silver: {
    setup: () => jobTierTrial(SILVER_JOBS),
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  jobs_gold: {
    setup: () => jobTierTrial(GOLD_JOBS),
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  // #495: identical #488 preparation and bot seed, with the reward-timing
  // candidate enabled. No normal acquisition, price or other combat changes.
  nest_reward_trial: {
    setup: () => ({ ...jobTierTrial(GOLD_JOBS), nest_reward_trial: true }),
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  // #156: keep the same comparison setup, and only enable the four assigned jobs' ultimates.
  jobs_silver_ultimate: {
    setup: () => ({ ...jobTierTrial(SILVER_JOBS), ultimate_jobs: [...SILVER_JOBS] }),
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  jobs_gold_ultimate: {
    setup: () => ({ ...jobTierTrial(GOLD_JOBS), ultimate_jobs: [...GOLD_JOBS] }),
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  // #158: opt-in judgement; the existing manual trial names and bot kind stay unchanged.
  jobs_silver_ultimate_goddess: {
    setup: () => ({ ...jobTierTrial(SILVER_JOBS), ultimate_jobs: [...SILVER_JOBS] }),
    goddess: BotKind.UltimateGoddess,
  },
  jobs_gold_ultimate_goddess: {
    setup: () => ({ ...jobTierTrial(GOLD_JOBS), ultimate_jobs: [...GOLD_JOBS] }),
    goddess: BotKind.UltimateGoddess,
  },
  ultimate_growth_trial: {
    setup: () => ({
      ...jobTierTrial(GOLD_JOBS),
      ultimate_jobs: [...GOLD_JOBS],
      ultimate_levels: { paladin: 1, bowmaster: 3, archmage: 2, saint: 1 },
    }),
    goddess: BotKind.UltimateGoddess,
  },
  job_growth_trial: {
    setup: () => {
      const base = jobTierTrial(GOLD_JOBS);
      return {
        ...base,
        unlocked: { ...base.unlocked, jobs: [...base.unlocked.jobs, ...SILVER_JOBS] },
        job_levels: { warrior: 1, knight: 2, paladin: 3, archer: 1 },
      };
    },
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  ability_growth_trial: {
    setup: abilityGrowthTrialSetup,
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  ability_tp_trial: {
    setup: () => ({ ...abilityGrowthTrialSetup(), ability_tp_trial: true }),
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  ability_slots_trial: {
    setup: () => ({
      ...jobTierTrial(["warrior", "ranger", "archmage", "saint"]),
      ability_slots: { ranger: 2, archmage: 3, saint: 3 },
      abilities: [
        { job: "warrior", ability: "brace" },
        { job: "ranger", ability: "snipe" },
        { job: "ranger", ability: "pin" },
        { job: "archmage", ability: "fireball" },
        { job: "archmage", ability: "burst" },
        { job: "archmage", ability: "quick_cast" },
        { job: "saint", ability: "blessing" },
        { job: "saint", ability: "high_ground" },
        { job: "saint", ability: "retreat" },
      ],
    }),
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  // #433 technical trial only; the normal profile still opens at most four.
  squads_8_trial: {
    setup: () => {
      const base = jobTierTrial(["warrior", "archer", "mage", "priest"]);
      return { ...base, squad_jobs: [...base.squad_jobs, ...base.squad_jobs] };
    },
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  // Larger profile/capacity trial, not a normal unlock or device guarantee.
  squads_20_trial: {
    setup: () => {
      const base = jobTierTrial(["warrior", "archer", "mage", "priest"]);
      return { ...base, squad_jobs: Array.from({ length: 5 }, () => base.squad_jobs).flat() };
    },
    goddess: DEFAULT_ADJUTANT_KIND,
  },
  // Unlock steps (prototype-spec §4.4). Names and values are 【仮】. The apprentice
  // goddess plays until stronger goddesses open at step 7 (#153, #143).
  // The state before any unlock (#121).
  first_state: { setup: firstStateSetup, goddess: BotKind.ApprenticeGoddess },
  // Step 2: one squad more each (#143).
  squads_2: { setup: () => moreSquadsSetup(2), goddess: BotKind.ApprenticeGoddess },
  squads_3: { setup: () => moreSquadsSetup(3), goddess: BotKind.ApprenticeGoddess },
  squads_4: { setup: () => moreSquadsSetup(4), goddess: BotKind.ApprenticeGoddess },
  // Step 3: more adventurers per squad (#144).
  members_2: { setup: () => moreMembersSetup(2), goddess: BotKind.ApprenticeGoddess },
  members_3: { setup: () => moreMembersSetup(3), goddess: BotKind.ApprenticeGoddess },
  members_4: { setup: () => moreMembersSetup(4), goddess: BotKind.ApprenticeGoddess },
  members_5: { setup: () => moreMembersSetup(5), goddess: BotKind.ApprenticeGoddess },
  // Step 3 with the starting ともしび and the income between the squad limits: all
  // chart items up to the one of the name (#145).
  start_loot_up_1: {
    setup: () => setupUpTo("start_loot_up_1"),
    goddess: BotKind.ApprenticeGoddess,
  },
  income_up_1: { setup: () => setupUpTo("income_up_1"), goddess: BotKind.ApprenticeGoddess },
  start_loot_up_2: {
    setup: () => setupUpTo("start_loot_up_2"),
    goddess: BotKind.ApprenticeGoddess,
  },
  income_up_2: { setup: () => setupUpTo("income_up_2"), goddess: BotKind.ApprenticeGoddess },
  // Normal chart ownership + actual selected jobs, not the isolated mixed-start
  // jobs_* trial setups (#173).
  stage4_bronze: {
    setup: () => stage4JobSetup(JobTier.Bronze),
    goddess: BotKind.ApprenticeGoddess,
  },
  territory_site_strike_guild_normalized: {
    setup: () => ({
      ...stage4JobSetup(JobTier.Bronze),
      territory_lamp_trial: true,
      territory_site_strike_trial: true,
      territory_site_strike_guild_normalized: true,
    }),
    goddess: BotKind.ApprenticeGoddess,
  },
  territory_site_strike_trial: {
    setup: () => ({
      ...stage4JobSetup(JobTier.Bronze),
      territory_lamp_trial: true,
      territory_site_strike_trial: true,
    }),
    goddess: BotKind.ApprenticeGoddess,
  },
  territory_lamp_trial: {
    setup: () => ({ ...stage4JobSetup(JobTier.Bronze), territory_lamp_trial: true }),
    goddess: BotKind.ApprenticeGoddess,
  },
  stage4_bronze_cancelled_wave_payout: {
    setup: () => ({ ...stage4JobSetup(JobTier.Bronze), cancelled_wave_payout_trial: true }),
    goddess: BotKind.ApprenticeGoddess,
  },
  stage4_silver: {
    setup: () => stage4JobSetup(JobTier.Silver),
    goddess: BotKind.ApprenticeGoddess,
  },
  stage4_gold: { setup: () => stage4JobSetup(JobTier.Gold), goddess: BotKind.ApprenticeGoddess },
  // Same Gold lineup / normal techniques, progressively opened equipment (#174).
  stage5_slots_1: { setup: () => stage5AbilitySetup(1), goddess: BotKind.UltimateGoddess },
  stage5_slots_1_cancelled_wave_payout: {
    setup: () => ({ ...stage5AbilitySetup(1), cancelled_wave_payout_trial: true }),
    goddess: BotKind.UltimateGoddess,
  },
  stage5_slots_2: { setup: () => stage5AbilitySetup(2), goddess: BotKind.UltimateGoddess },
  stage5_slots_3: { setup: () => stage5AbilitySetup(3), goddess: BotKind.UltimateGoddess },
  // #154: representative stage-7 judgment trial; stage-6 growth is not assumed.
  stage7_goddess_trial: {
    setup: () => ({ ...stage5AbilitySetup(3), nest_composition: true }),
    goddess: BotKind.UltimateGoddess,
  },
} as const satisfies Readonly<Record<string, SetupPreset>>;

/** Name of a built-in setup, which clients can select without importing core runtime code. */
export type SetupPresetName = keyof typeof SETUP_PRESETS;

/** Every built-in setup name, in the order of the table. */
export const SETUP_PRESET_NAMES = Object.keys(SETUP_PRESETS) as readonly SetupPresetName[];

/** Whether `name` is a built-in setup. */
export function isSetupPresetName(name: string): name is SetupPresetName {
  return Object.hasOwn(SETUP_PRESETS, name);
}

/** The goddess a built-in setup uses. */
export function adjutantKindForPreset(preset: SetupPresetName): BotKindValue {
  return SETUP_PRESETS[preset].goddess;
}

/** Resolves a named built-in setup using @g-iolite/core definitions. */
export function resolveSetupPreset(preset: SetupPresetName): Setup {
  return SETUP_PRESETS[preset].setup();
}

/** Narrow read-only debug presentation data; the core resolver owns both levels and caps. */
export function abilityGrowthPreview(setup: Setup): readonly {
  readonly ability: string;
  readonly level: number;
  readonly tpCap: number;
}[] {
  const catalog = defaultContent().abilities;
  const result = resolveAbilityGrowth(catalog, setup.unlocked.abilities, setup.ability_levels);
  if (!result.ok) throw new RangeError(result.errors.join("\n"));
  return catalog.flatMap((entry, i) => {
    const level = result.levels[i]!;
    return level === 0 ? [] : [{ ability: entry.name, level, tpCap: result.abilities[i]!.tpCap }];
  });
}
