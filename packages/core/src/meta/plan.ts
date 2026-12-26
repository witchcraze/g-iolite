import { NORMAL_QUICK_CAST_CAP } from "../growthRules.js";
import { NORMAL_MAX_SQUADS, tables } from "../params.js";
import {
  MORE_MEMBERS_APEX_KINDS,
  canonicalJobLevels,
  canonicalAbilityLevels,
  canonicalUltimateLevels,
  firstStateSetup,
  moreMembersTuning,
  moreSquadsTuning,
  type JobAbility,
  type Setup,
} from "../setup.js";
import type { TuningOverrides } from "../tuning.js";
import { JobTier, lineageAbilityRows } from "../content/index.js";
import { ultimateForJob } from "../ultimate.js";
import {
  JOB_BRANCHES,
  defaultChart,
  jobAbilitySlotCapacity,
  legacyChartV2,
  legacyChartV5,
  type Chart,
} from "./chart.js";
import {
  INITIAL_GODDESS_ID,
  goddessIdentities,
  type GoddessId,
  type GoddessGrowthAxis,
} from "../content/goddessCatalog.js";
import {
  MetaReason,
  checkProfile,
  type MetaError,
  type MetaReasonValue,
  type MetaResult,
  type Profile,
} from "./profile.js";

/** What the player picks before a run, inside what the profile has opened. */
export interface Formation {
  /** The job of each squad, squad 1 first. Its length is the number of squads to bring. */
  readonly squad_jobs: readonly string[];
  /** The abilities each job carries (one row per equipped ability). Unselected jobs may keep their picks. */
  readonly abilities: readonly JobAbility[];
  /** Squads (from 1) the goddess takes charge of. */
  readonly goddess_squads: readonly number[];
  /** Seat-indexed identity; null is no assignment. Omission is the historical
   * all-Iolite assignment (internal old preparation callers only). */
  readonly goddess_ids?: readonly (GoddessId | null)[];
}

/**
 * Everything a run starts from. The goddess stays beside the setup because the
 * core does not read her (0002 §4.1).
 */
export interface GoddessEntitlement {
  readonly id: GoddessId;
  readonly capacity: number;
  readonly reaction: number;
}

export interface RunPlan {
  readonly setup: Setup;
  readonly goddess: {
    /** 1 is the apprentice (prototype-spec §4.4); higher ranks wait for #91. */
    readonly rank: number;
    /** Ascending. */
    readonly squads: readonly number[];
    /** Every seat, including initially OFF seats. */
    readonly assignments: readonly (GoddessEntitlement | null)[];
  };
}

/** What a profile allows in the formation. */
export interface OpenRange {
  readonly squads: number;
  readonly squadLimit: number;
  /** The kinds a Hikui may take. */
  readonly apexKinds: readonly string[];
  /** In the order of the content tables. */
  readonly jobs: readonly string[];
  readonly abilities: readonly string[];
  /** Purchased capacity per open job, in content-table order. */
  readonly abilitySlots: Readonly<Record<string, number>>;
  readonly jobLevels: Readonly<Record<string, number>>;
  readonly abilityLevels: Readonly<Record<string, number>>;
  readonly ultimateLevels: Readonly<Record<string, number>>;
  readonly goddessRank: number;
  readonly goddesses: readonly GoddessEntitlement[];
  readonly tuning: TuningOverrides;
}

/** Folds the opened items over the first state (stage 1). Expects a valid profile. */
function foldItems(profile: Profile, chart: Chart): OpenRange {
  const base = firstStateSetup();
  let squads = base.squad_jobs.length;
  let squadLimit = base.squad_limit!;
  let apexKinds = base.apex_kinds!;
  const jobs = [...base.unlocked.jobs];
  const abilities = [...base.unlocked.abilities];
  const jobLevels: Record<string, number> = {};
  const abilityLevels: Record<string, number> = {};
  const ultimateLevels: Record<string, number> = {};
  let goddessRank = 1;
  const goddessLevels = new Map<GoddessId, Record<GoddessGrowthAxis, number>>([
    [INITIAL_GODDESS_ID, { capacity: 0, reaction: 0 }],
  ]);
  const tuning: Record<string, number | undefined> = { ...base.tuning };

  // Chart order, never the order of profile.opened: a later item of the same
  // line replaces the earlier one.
  for (const it of chart) {
    if (!profile.opened.includes(it.id)) {
      continue;
    }
    const e = it.effect;
    switch (e.kind) {
      case "squads":
        squads = e.count;
        // Step 2 has its own values (#134); a later tuning item replaces them.
        Object.assign(tuning, moreSquadsTuning(e.count));
        break;
      case "squad_limit":
        squadLimit = e.limit;
        apexKinds = MORE_MEMBERS_APEX_KINDS;
        Object.assign(tuning, moreMembersTuning(e.limit));
        break;
      case "tuning":
        tuning[e.key] = e.value;
        break;
      case "job":
        jobs.push(e.job);
        break;
      case "ability":
        abilities.push(e.ability);
        break;
      case "lineage_ability_slots":
        // Capacity is derived from the lineage and purchased items below.
        break;
      case "goddess_rank":
        goddessRank = e.rank;
        break;
      case "goddess":
        goddessLevels.set(e.goddess, { capacity: 0, reaction: 0 });
        break;
      case "goddess_level": {
        const growth = goddessLevels.get(e.goddess);
        if (growth !== undefined) growth[e.axis] = e.level;
        break;
      }
      case "job_level":
        jobLevels[e.job] = e.level;
        break;
      case "ability_level":
        abilityLevels[e.ability] = e.level;
        break;
      case "ultimate_level":
        ultimateLevels[e.job] = e.level;
        break;
      case "ability_slots":
        // WAITING_EFFECTS: checkProfile refuses profiles that hold this.
        break;
    }
  }
  const openJobs = tables.jobs.map((j) => j.name).filter((n) => jobs.includes(n));
  return {
    squads,
    squadLimit,
    apexKinds,
    jobs: openJobs,
    abilities: tables.abilities.map((a) => a.name).filter((n) => abilities.includes(n)),
    abilitySlots: Object.fromEntries(
      openJobs.map((job) => [job, jobAbilitySlotCapacity(job, profile.opened, chart)]),
    ),
    jobLevels: canonicalJobLevels(jobLevels) ?? {},
    abilityLevels: canonicalAbilityLevels(abilityLevels) ?? {},
    ultimateLevels: canonicalUltimateLevels(ultimateLevels) ?? {},
    goddessRank,
    goddesses: goddessIdentities().flatMap(({ id }) => {
      const growth = goddessLevels.get(id);
      return growth === undefined ? [] : [{ id, ...growth }];
    }),
    tuning: tuning as TuningOverrides,
  };
}

export function openRange(profile: Profile, chart: Chart = defaultChart()): MetaResult<OpenRange> {
  const bad = checkProfile(profile, chart);
  return bad.length > 0
    ? { ok: false, errors: bad }
    : { ok: true, value: foldItems(profile, chart) };
}

/** A formation for whoever has not picked one: every open squad, with the first open job. */
export function firstFormation(range: OpenRange): Formation {
  return {
    squad_jobs: new Array<string>(range.squads).fill(range.jobs[0]!),
    abilities: [],
    goddess_squads: [],
    goddess_ids: new Array<GoddessId>(range.squads).fill(INITIAL_GODDESS_ID),
  };
}

/** True for an upper job whose base technique is acquired with the job (#450). */
export function normalJobHasUltimate(name: string): boolean {
  const job = tables.jobs.find((j) => j.name === name);
  return (
    (job?.tier === JobTier.Silver || job?.tier === JobTier.Gold) &&
    ultimateForJob(name) !== undefined
  );
}

/**
 * Builds the historical equipment-based run plan of a profile and formation.
 * Current ordinary callers use planNormalRun; legacy trials remain explicit.
 * Every pick outside what is open is refused.
 */
export function planRun(
  profile: Profile,
  formation: Formation,
  chart: Chart = legacyChartV5(),
): MetaResult<RunPlan> {
  const range = openRange(profile, chart);
  if (!range.ok) {
    return range;
  }
  const open = range.value;
  const errs: MetaError[] = [];
  const add = (reason: MetaReasonValue, detail: string): void => {
    errs.push({ reason, detail });
  };

  const count = formation.squad_jobs.length;
  if (count < 1) {
    add(MetaReason.SquadCount, "the formation has no squad");
  } else if (count > Math.min(open.squads, NORMAL_MAX_SQUADS)) {
    add(
      MetaReason.LockedSquad,
      `the formation has ${count} squads, ${Math.min(open.squads, NORMAL_MAX_SQUADS)} of ${NORMAL_MAX_SQUADS} are open`,
    );
  }
  for (let q = 0; q < count; q++) {
    const job = formation.squad_jobs[q]!;
    if (!open.jobs.includes(job)) {
      add(MetaReason.LockedJob, `squad ${q + 1}: job "${job}" is not open`);
    }
  }
  const carrying = new Map<string, string[]>();
  for (const { job, ability } of formation.abilities) {
    if (!open.jobs.includes(job)) {
      add(MetaReason.LockedJob, `abilities: job "${job}" is not open`);
    }
    if (!open.abilities.includes(ability)) {
      add(MetaReason.LockedAbility, `ability "${ability}" is not open`);
    }
    const equipped = carrying.get(job) ?? [];
    const cap = open.abilitySlots[job] ?? 1;
    if (equipped.includes(ability)) {
      add(MetaReason.AbilitySlots, `job "${job}" has ability "${ability}" twice`);
    } else if (equipped.length >= cap) {
      add(MetaReason.AbilitySlots, `job "${job}" has ${cap} ability slot(s)`);
    }
    equipped.push(ability);
    carrying.set(job, equipped);
  }
  const ids =
    formation.goddess_ids === undefined
      ? new Array<GoddessId>(count).fill(INITIAL_GODDESS_ID)
      : formation.goddess_ids;
  const assignments: Array<GoddessEntitlement | null> = [];
  if (!Array.isArray(ids) || ids.length !== count) {
    add(MetaReason.LockedGoddess, "goddess assignments must match the squad count");
  } else {
    for (let i = 0; i < count; i++) {
      const id = ids[i];
      const entitlement = open.goddesses.find((g) => g.id === id);
      if (id !== null && entitlement === undefined) {
        add(MetaReason.LockedGoddess, `squad ${i + 1}: goddess is not open`);
      }
      assignments.push(entitlement ?? null);
    }
  }
  const goddessSquads = [...formation.goddess_squads].sort((a, b) => a - b);
  for (let i = 0; i < goddessSquads.length; i++) {
    const q = goddessSquads[i]!;
    if (!Number.isSafeInteger(q) || q < 1 || q > count) {
      add(MetaReason.LockedSquad, `goddess: the formation has no squad ${q}`);
    } else if (i > 0 && goddessSquads[i - 1] === q) {
      add(MetaReason.RepeatedSquad, `goddess: squad ${q} is listed twice`);
    } else if (assignments[q - 1] === null) {
      add(MetaReason.LockedGoddess, `goddess: squad ${q} has no assignment`);
    }
  }
  if (errs.length > 0) {
    return { ok: false, errors: errs };
  }

  // Parts of the first state that no item changes yet are kept: who starts
  // (one adventurer in squad 1), and the weaker upgrade step and larger spawns
  // (#122). Which stage changes them is undecided.
  const base = firstStateSetup();
  // Only jobs in the picked formation need technique permission (#450).
  // Every one of these has already passed the profile/open-job check above.
  const ultimateJobs = open.jobs.filter(
    (job) => formation.squad_jobs.includes(job) && normalJobHasUltimate(job),
  );
  // Leave the field absent for every old one-slot preparation/replay.
  const slots = Object.fromEntries(
    open.jobs
      .filter((job) => open.abilitySlots[job]! > 1)
      .map((job) => [job, open.abilitySlots[job]!]),
  );
  const ultimateLevels = Object.fromEntries(
    ultimateJobs
      .filter((job) => open.ultimateLevels[job] !== undefined)
      .map((job) => [job, open.ultimateLevels[job]!]),
  );
  const setup: Setup = {
    ...base,
    unlocked: { jobs: open.jobs, abilities: open.abilities },
    squad_jobs: [...formation.squad_jobs],
    squad_limit: open.squadLimit,
    apex_kinds: [...open.apexKinds],
    start: base.start.map((m) => ({ squad: m.squad, job: formation.squad_jobs[m.squad - 1]! })),
    // Content-table order, so the same picks give the same setup.
    abilities: open.jobs.flatMap((job) =>
      open.abilities
        .filter((ability) => carrying.get(job)?.includes(ability))
        .map((ability) => ({ job, ability })),
    ),
    ...(Object.keys(slots).length > 0 ? { ability_slots: slots } : {}),
    ...(ultimateJobs.length > 0 ? { ultimate_jobs: ultimateJobs } : {}),
    ...(Object.keys(open.jobLevels).length > 0 ? { job_levels: open.jobLevels } : {}),
    ...(Object.keys(open.abilityLevels).length > 0
      ? { ability_levels: open.abilityLevels, ability_tp_trial: true }
      : {}),
    ...(Object.keys(ultimateLevels).length > 0 ? { ultimate_levels: ultimateLevels } : {}),
    tuning: open.tuning,
  };
  return {
    ok: true,
    value: { setup, goddess: { rank: open.goddessRank, squads: goddessSquads, assignments } },
  };
}

/** Current normal rules; historical and isolated debug plans remain reproducible. */
export function planNormalRun(
  profile: Profile,
  formation: Formation,
  chart: Chart = defaultChart(),
): MetaResult<RunPlan> {
  if (!Array.isArray(formation.abilities) || formation.abilities.length !== 0) {
    return {
      ok: false,
      errors: [
        { reason: MetaReason.BadProfile, detail: "normal abilities are passive, not equipment" },
      ],
    };
  }
  const plan = planRun(profile, formation, chart);
  if (!plan.ok) return plan;
  const { ability_slots, ability_tp_trial, ...base } = plan.value.setup;
  void ability_slots;
  void ability_tp_trial;
  const setup: Setup = {
    ...base,
    territory_rules: "normalized",
    nest_composition_rules: "profiled",
    economy_rules: "none",
    ability_rules: "lineage_passive",
    start: formation.squad_jobs.flatMap((job, index) =>
      Array.from({ length: base.squad_limit! }, () => ({ squad: index + 1, job })),
    ),
    abilities: lineageAbilityRows(base.unlocked.jobs, base.unlocked.abilities),
    // Purchase of more allies must not itself strengthen enemies in normal play.
    // Retain the old TP-era tuning and species gates only in planRun/debug.
    apex_kinds: [...MORE_MEMBERS_APEX_KINDS],
    tuning: {
      ...base.tuning,
      spawn_per_window: firstStateSetup().tuning!.spawn_per_window,
      quick_cast_cap: NORMAL_QUICK_CAST_CAP,
      start_loot: 0,
      loot_per_tick: 0,
    },
  };
  return { ok: true, value: { ...plan.value, setup } };
}

/**
 * Stage-4 normal unlock comparison (#173). Choose the four jobs of a tier and
 * exactly their chart prerequisites; explicitly keep the same stage-3 TP and
 * income choices in every comparison. No abilities, slots, or ultimate trial.
 * Never use setupUpTo here: its table prefix and all-first-job formation are
 * the historical step-3 comparison.
 */
export function stage4JobSetup(tier: number): Setup {
  if (tier !== JobTier.Bronze && tier !== JobTier.Silver && tier !== JobTier.Gold) {
    throw new RangeError(`core: unknown stage-4 job tier ${tier}`);
  }
  const chart = legacyChartV5();
  const jobs = JOB_BRANCHES.map((branch) =>
    tier === JobTier.Bronze ? branch.job : branch.upper[tier - JobTier.Silver]!,
  );
  const needed = new Set<string>();
  const include = (id: string): void => {
    if (needed.has(id)) return;
    const row = chart.find((it) => it.id === id);
    if (row === undefined) throw new Error(`core: no stage-4 chart item "${id}"`);
    needed.add(id);
    for (const pre of row.requires) include(pre);
  };
  for (const id of ["squad_limit_up_2", "start_loot_up_1", "income_up_1"]) include(id);
  for (const job of jobs) {
    if (!firstStateSetup().unlocked.jobs.includes(job)) include(`job_${job}`);
  }
  const plan = planRun(
    { stars: 0, opened: chart.filter((it) => needed.has(it.id)).map((it) => it.id) },
    { squad_jobs: jobs, abilities: [], goddess_squads: [] },
    chart,
  );
  if (!plan.ok) throw new Error(`core: invalid stage-4 trial: ${JSON.stringify(plan.errors)}`);
  // Historical stage-4 comparison (#136): keep its no-technique control
  // unchanged even though a new ordinary profile run gets techniques (#450).
  const { ultimate_jobs: _techniques, ...control } = plan.value.setup;
  void _techniques;
  return control;
}

/** Stage-5 comparison (#174): the same four Gold jobs and TP as stage 4,
 * with one, two or three of each lineage's abilities equipped. The normal
 * job techniques are present in all three. Stage-4 historic controls stay
 * technique-free. Prices and equipment are comparison candidates only.
 */
export function stage5AbilitySetup(slots: 1 | 2 | 3): Setup {
  const chart = legacyChartV5();
  const jobs = JOB_BRANCHES.map((branch) => branch.upper[1]);
  const needed = new Set<string>();
  const include = (id: string): void => {
    if (needed.has(id)) return;
    const row = chart.find((it) => it.id === id);
    if (row === undefined) throw new Error(`core: no stage-5 chart item "${id}"`);
    needed.add(id);
    for (const pre of row.requires) include(pre);
  };
  for (const id of ["squad_limit_up_2", "start_loot_up_1", "income_up_1"]) include(id);
  for (const job of jobs) include(`job_${job}`);
  const abilities = JOB_BRANCHES.flatMap((branch) => {
    if (slots > 1) include(`ability_slots_${branch.job}_${slots}`);
    return [branch.first, ...branch.rest].slice(0, slots).map((ability) => {
      include(`ability_${ability}`);
      return { job: branch.upper[1], ability };
    });
  });
  const plan = planRun(
    { stars: 0, opened: chart.filter((it) => needed.has(it.id)).map((it) => it.id) },
    { squad_jobs: jobs, abilities, goddess_squads: [] },
    chart,
  );
  if (!plan.ok) throw new Error(`core: invalid stage-5 comparison: ${JSON.stringify(plan.errors)}`);
  return plan.value.setup;
}

/**
 * The setup of a run in which the items up to `id` are open, in the order of the
 * chart, with every open squad and the first job: how step 3 is played, where the
 * squad limit, the starting ともしび, and the income take turns (#145).
 */
export function setupUpTo(id: string): Setup {
  // Historical prefix preparations keep schema-2 ordering/ownership and
  // do not imply additional jobs are purchased by today's chart.
  const chart = legacyChartV2();
  const last = chart.findIndex((it) => it.id === id);
  const profile: Profile = { stars: 0, opened: chart.slice(0, last + 1).map((it) => it.id) };
  const range = openRange(profile, chart);
  const plan = range.ok ? planRun(profile, firstFormation(range.value), chart) : range;
  if (last < 0 || !plan.ok) {
    throw new RangeError(`core: the items up to "${id}" give no run`);
  }
  return plan.value.setup;
}
