import { sameData } from "./sameData.js";
import { BotKind, GODDESS_ROSTER_VERSION, type BotKindValue } from "@g-iolite/bots";
import {
  RULES_VERSION,
  TUNING_KEYS,
  resolveTuning,
  type Setup,
  type Result,
  type TuningKey,
} from "@g-iolite/core";
import {
  PROFILE_SCHEMA_VERSION,
  INITIAL_GODDESS_ID,
  type GoddessId,
  type GoddessEntitlement,
  defaultChart,
  firstFormation,
  newProfile,
  openItem,
  openRange,
  planNormalRun,
  type Formation,
  type SavedProfile,
  starsForRun,
  type RunStars,
} from "@g-iolite/core/meta";
import { normalRosterAdjutant } from "./goddessProfiles.js";
import type { AdjutantConfig, NormalRunOrigin, SessionConfig, SessionReplay } from "./types.js";

// Clients reach the saved profile through this package, since they do not
// import core runtime code (0002 §2, §4.4).
export {
  MetaReason,
  abilityRankJob,
  growthChoices,
  growthPreview,
  GROWTH_GATE_REQUIRES,
  type GrowthKind,
  type GrowthChoice,
  type GrowthPreview,
  applyRunResult,
  defaultChart,
  isAvailable,
  normalJobHasUltimate,
  openItem,
  readProfile,
  starsForRun,
  writeProfile,
  type Chart,
  type ChartItem,
  type MetaReasonValue,
  type RunStars,
  type SavedProfile,
} from "@g-iolite/core/meta";

/** What a run that starts from a profile needs, besides its seed. */
export interface ProfileRun {
  readonly setup: Setup;
  /** The goddess a squad gets when its goddess is switched on. */
  readonly goddess: BotKindValue;
  /** All permitted seats including those initially OFF; debug legacy callers
   * may omit this map. */
  readonly assignedAdjutants?: Readonly<Partial<Record<number, AdjutantConfig>>>;
  /** The squads whose goddess is on from the start. */
  readonly adjutants: NonNullable<SessionConfig["adjutants"]>;
}

/**
 * The formation of the next run: the one picked last, or else every open squad
 * with the first open job. Expects a profile that readProfile accepted.
 */
export type AssignedFormation = Formation & {
  readonly goddess_ids: readonly (GoddessId | null)[];
};

export function formationOf(profile: SavedProfile): AssignedFormation {
  if (profile.formation !== null) {
    return {
      ...profile.formation,
      goddess_ids:
        profile.formation.goddess_ids ?? profile.formation.squad_jobs.map(() => INITIAL_GODDESS_ID),
    };
  }
  const range = openRange(profile);
  if (!range.ok) {
    throw new Error(`session: the profile gives no formation: ${range.errors[0]!.detail}`);
  }
  const formation = firstFormation(range.value);
  return { ...formation, goddess_ids: formation.goddess_ids! };
}

/** Changes a pick only when the core accepts the entire resulting formation. */
function withFormation(profile: SavedProfile, formation: Formation): SavedProfile {
  return planNormalRun(profile, formation).ok ? { ...profile, formation } : profile;
}

/** Picks an open job for one squad; other squads, including those of this job, stay as they are. */
export function withSquadJob(profile: SavedProfile, squad: number, job: string): SavedProfile {
  const formation = formationOf(profile);
  if (!Number.isInteger(squad) || squad < 1 || squad > formation.squad_jobs.length) return profile;
  const squad_jobs = formation.squad_jobs.map((old, i) => (i + 1 === squad ? job : old));
  return withFormation(profile, { ...formation, squad_jobs });
}

/** Deprecated compatibility operation: normal abilities are acquired passives,
 * not editable equipment. Historical editing is not a current purchase path. */
export function withJobAbilityAt(
  profile: SavedProfile,
  job: string,
  slot: number,
  ability: string | null,
): SavedProfile {
  // Kept for compatibility with callers; normal skills no longer have slots.
  void job;
  void slot;
  void ability;
  return profile;
}

/** Deprecated compatibility operation, retained as a no-op. */
export function withJobAbility(
  profile: SavedProfile,
  job: string,
  ability: string | null,
): SavedProfile {
  return withJobAbilityAt(profile, job, 1, ability);
}

/** Picks whether a squad starts its runs with the goddess on. */
export function withGoddess(profile: SavedProfile, squad: number, on: boolean): SavedProfile {
  const formation = formationOf(profile);
  const goddess_squads = formation.squad_jobs
    .map((_, i) => i + 1)
    .filter((s) => (s === squad ? on : formation.goddess_squads.includes(s)));
  return withFormation(profile, { ...formation, goddess_squads });
}

/** Chooses one owned identity or no assignment, without enabling a previously OFF seat. */
export function withAssignedGoddess(
  profile: SavedProfile,
  squad: number,
  id: GoddessId | null,
): SavedProfile {
  const formation = formationOf(profile);
  if (!Number.isSafeInteger(squad) || squad < 1 || squad > formation.squad_jobs.length)
    return profile;
  const goddess_ids = formation.goddess_ids.map((old, index) => (index === squad - 1 ? id : old));
  const goddess_squads =
    id === null ? formation.goddess_squads.filter((q) => q !== squad) : formation.goddess_squads;
  return withFormation(profile, { ...formation, goddess_ids, goddess_squads });
}

export function openGoddesses(profile: SavedProfile): readonly GoddessEntitlement[] {
  const range = openRange(profile);
  if (!range.ok) throw new Error("session: invalid profile goddess entitlements");
  return range.value.goddesses;
}

/** A value of the run that changes with a chart item. */
export interface TuningChange {
  readonly key: TuningKey;
  readonly from: number;
  readonly to: number;
}

/**
 * What a chart item changes in a run besides what it is named after: the values
 * of the run with everything it needs open, and with the item open too.
 */
export function tuningChanges(id: string): TuningChange[] {
  const chart = defaultChart();
  const needs = (itemId: string): string[] =>
    chart.find((it) => it.id === itemId)!.requires.flatMap((need) => [...needs(need), need]);
  const opened = [...new Set(needs(id))];
  const tuningWith = (items: readonly string[]) =>
    resolveTuning(runFromProfile({ ...firstProfile(), opened: items }).setup.tuning).tuning;
  const before = tuningWith(opened);
  const after = tuningWith([...opened, id]);
  return TUNING_KEYS.filter((key) => before[key] !== after[key]).map((key) => ({
    key,
    from: before[key],
    to: after[key],
  }));
}

/** Keep only the inputs to ordinary Setup generation. No MP or profile identity
 * is sent to the Worker or stored in the normal replay origin. */
export function normalOriginFromProfile(profile: SavedProfile): NormalRunOrigin {
  if (
    profile.schema_version !== PROFILE_SCHEMA_VERSION ||
    (profile.formation !== null && !Array.isArray(profile.formation.goddess_ids))
  ) {
    throw new RangeError(
      "session: new normal origin requires current profile schema and assignments",
    );
  }
  const formation = formationOf(profile);
  if (!planNormalRun(profile, formation).ok)
    throw new RangeError("session: invalid normal profile formation");
  return {
    ability_schema_version: 3,
    goddess_schema_version: 1,
    goddess_profile_version: GODDESS_ROSTER_VERSION,
    growth_schema_version: 1,
    economy_schema_version: 1,
    opened: [...profile.opened],
    ...(profile.legacy_abilities !== undefined
      ? { legacy_abilities: [...profile.legacy_abilities] }
      : {}),
    formation: {
      squad_jobs: [...formation.squad_jobs],
      goddess_ids: [...formation.goddess_ids],
      abilities: formation.abilities.map(({ job, ability }) => ({ job, ability })),
    },
  };
}

/** Current local Worker result metadata can receive ordinary MP. This is
 * format evidence only, not server-authenticated proof of purchases or score.
 * Older replay reconstruction does not turn historical records into new runs. */
export function isCurrentNormalReplay(replay: SessionReplay): boolean {
  const current =
    replay.rules_version === RULES_VERSION &&
    replay.setup.territory_rules === "normalized" &&
    replay.setup.nest_composition_rules === "profiled" &&
    replay.setup.guild_attack_rules === "persistent" &&
    replay.setup.economy_rules === "none" &&
    replay.setup.ability_rules === "lineage_passive" &&
    replay.normal_economy_schema_version === 1 &&
    replay.normal_origin?.economy_schema_version === 1 &&
    replay.play_mode === "normal" &&
    replay.normal_ability_schema_version === 3 &&
    replay.normal_goddess_schema_version === 1 &&
    replay.normal_growth_schema_version === 1 &&
    replay.normal_origin?.ability_schema_version === 3 &&
    replay.normal_origin.goddess_schema_version === 1 &&
    replay.normal_origin.goddess_profile_version === GODDESS_ROSTER_VERSION &&
    replay.normal_origin.growth_schema_version === 1;
  if (!current || replay.normal_origin === undefined) return false;
  const origin = replay.normal_origin;
  try {
    const plan = planNormalRun(
      {
        stars: 0,
        opened: origin.opened,
        ...(origin.legacy_abilities !== undefined
          ? { legacy_abilities: origin.legacy_abilities }
          : {}),
      },
      { ...origin.formation, goddess_squads: [] },
    );
    return plan.ok && sameData(replay.setup, plan.value.setup);
  } catch {
    return false;
  }
}

/** Ordinary finished runs earn at least the cost of the first additional
 * squad. Keep the normal-only completion bonus distinct from score sources. */
export function normalRunStars(result: Result, replay: SessionReplay): RunStars | null {
  if (
    !isCurrentNormalReplay(replay) ||
    result.economy_rules !== "none" ||
    result.guild_attack_rules !== "persistent" ||
    result.ability_rules !== "lineage_passive" ||
    result.seed !== replay.seed ||
    result.hash !== replay.hash ||
    !(result.won || result.fell_tick >= 0)
  )
    return null;
  const score = starsForRun(result);
  const completion_bonus = Math.max(0, 3 - score.total);
  return completion_bonus === 0
    ? score
    : { ...score, total: score.total + completion_bonus, completion_bonus };
}
export function applyNormalRunResult(
  profile: SavedProfile,
  result: Result,
  replay: SessionReplay,
): SavedProfile {
  const reward = normalRunStars(result, replay);
  return reward === null
    ? profile
    : { ...profile, stars: Math.min(Number.MAX_SAFE_INTEGER, profile.stars + reward.total) };
}

/** Expects a profile that readProfile accepted. */
export function runFromProfile(profile: SavedProfile): ProfileRun {
  const plan = planNormalRun(profile, formationOf(profile));
  if (!plan.ok) {
    throw new Error(`session: the profile gives no run: ${plan.errors[0]!.detail}`);
  }
  const assignedAdjutants = Object.fromEntries(
    plan.value.goddess.assignments.flatMap((entitlement, index) =>
      entitlement === null ? [] : [[index + 1, normalRosterAdjutant(entitlement)] as const],
    ),
  );
  return {
    setup: plan.value.setup,
    // Historical single-kind display fallback, not the normal assignment.
    goddess: BotKind.ApprenticeGoddess,
    assignedAdjutants,
    adjutants: Object.fromEntries(
      plan.value.goddess.squads.map((squad) => [squad, assignedAdjutants[squad]!]),
    ),
  };
}

/** The profile of a player who has none yet: the first state, with nothing earned. */
export function firstProfile(): SavedProfile {
  return { schema_version: PROFILE_SCHEMA_VERSION, ...newProfile(), formation: null };
}

/**
 * Pays for one chart item and opens it for the next run, which brings every open
 * squad: the formation picked last grows to that. A profile that cannot open the
 * item comes back as it is.
 */
export function openForNextRun(profile: SavedProfile, id: string): SavedProfile {
  const opened = openItem(profile, id);
  if (!opened.ok) {
    return profile;
  }
  const { formation } = opened.value;
  const range = openRange(opened.value);
  if (formation === null || !range.ok) {
    return opened.value;
  }
  const all = firstFormation(range.value).squad_jobs;
  const squad_jobs = [...formation.squad_jobs, ...all.slice(formation.squad_jobs.length)];
  const assigned = formationOf(opened.value);
  const goddess_ids = [
    ...assigned.goddess_ids,
    ...all.slice(formation.squad_jobs.length).map((): GoddessId => INITIAL_GODDESS_ID),
  ];
  return { ...opened.value, formation: { ...formation, squad_jobs, goddess_ids } };
}
