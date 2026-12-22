import { BotKind, type BotKindValue } from "@g-iolite/bots";
import type { Setup } from "@g-iolite/core";
import {
  PROFILE_SCHEMA_VERSION,
  firstFormation,
  newProfile,
  openItem,
  openRange,
  planRun,
  type SavedProfile,
} from "@g-iolite/core/meta";
import type { SessionConfig } from "./types.js";

// Clients reach the saved profile through this package, since they do not
// import core runtime code (0002 §2, §4.4).
export {
  MetaReason,
  applyRunResult,
  defaultChart,
  openItem,
  readProfile,
  writeProfile,
  type MetaReasonValue,
  type SavedProfile,
} from "@g-iolite/core/meta";

/** What a run that starts from a profile needs, besides its seed. */
export interface ProfileRun {
  readonly setup: Setup;
  /** The goddess a squad gets when its goddess is switched on. */
  readonly goddess: BotKindValue;
  /** The squads whose goddess is on from the start. */
  readonly adjutants: NonNullable<SessionConfig["adjutants"]>;
}

/** Expects a profile that readProfile accepted. */
export function runFromProfile(profile: SavedProfile): ProfileRun {
  const range = openRange(profile);
  const plan = range.ok
    ? planRun(profile, profile.formation ?? firstFormation(range.value))
    : range;
  if (!plan.ok) {
    throw new Error(`session: the profile gives no run: ${plan.errors[0]!.detail}`);
  }
  // Rank 1 is the only one a profile can have until stronger goddesses open (#91, #154).
  const goddess = BotKind.ApprenticeGoddess;
  return {
    setup: plan.value.setup,
    goddess,
    adjutants: Object.fromEntries(
      plan.value.goddess.squads.map((squad) => [squad, { kind: goddess }]),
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
  return { ...opened.value, formation: { ...formation, squad_jobs } };
}
