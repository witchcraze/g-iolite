import {
  APPRENTICE_GODDESS,
  BotKind,
  GODDESS_ROSTER_VERSION,
  resolveRosterGoddess,
  type GoddessProfile,
  type GoddessGrowthLevels,
} from "@g-iolite/bots";
import type { GoddessEntitlement } from "@g-iolite/core/meta";
import { MAX_SQUADS } from "@g-iolite/core";
import type { AdjutantConfig, PlayMode } from "./types.js";

export const PROFILED_GODDESS_KIND = BotKind.ProfiledGoddess;

// Temporary trial identities only, not the nine-person roster or MP unlocks.
// Basic A/B deliberately have the same judgment/response/capacity so splitting
// a single ID is distinguishable from changing the judgment profile itself.
const basic: GoddessProfile = {
  id: "trial_basic_a",
  version: 1,
  capacity: 6,
  params: APPRENTICE_GODDESS,
  ultimate: "immediate",
  coordinate: false,
};
// #512 twin debug IDs: freeze Aqua v1/zero-growth candidate values rather
// than letting any future ordinary roster change alter this trial's replay.
const escortControl: GoddessProfile = {
  id: "trial_escort_control",
  version: 1,
  capacity: 10,
  params: {
    buyIntervalSeconds: 6,
    buyReservePct: 140,
    reactMinSeconds: 1,
    reactMaxSeconds: 4,
    safeSeconds: 3,
    dangerSeconds: 6,
    maxRaidSeconds: 35,
    leavesHolder: true,
    alone: { dangerSeconds: 8, safeSeconds: 6, maxRaidSeconds: 40, maxTravel: 1500 },
    compositionJudgment: true,
    hikuiWorth: 2,
  },
  ultimate: "situational",
  coordinate: true,
};
// #522 twin debug IDs: independent frozen Mica v1, zero-growth values.
const multifrontControl: GoddessProfile = {
  id: "trial_multifront_control",
  version: 1,
  capacity: 14,
  params: {
    buyIntervalSeconds: 6,
    buyReservePct: 120,
    reactMinSeconds: 1,
    reactMaxSeconds: 4,
    dangerSeconds: 10,
    safeSeconds: 5,
    maxRaidSeconds: 45,
    leavesHolder: true,
    alone: { dangerSeconds: 8, safeSeconds: 6, maxRaidSeconds: 40, maxTravel: 1500 },
    compositionJudgment: false,
    hikuiWorth: 2,
  },
  ultimate: "situational",
  coordinate: true,
};
// #569 freezes exactly the existing same-capacity tactical profile.
const tactical: GoddessProfile = {
  ...basic,
  id: "trial_tactical",
  params: { ...basic.params, compositionJudgment: true },
  ultimate: "situational",
  coordinate: true,
};
const identities: Readonly<Record<string, GoddessProfile>> = {
  trial_multifront_control: multifrontControl,
  trial_multifront: {
    ...multifrontControl,
    id: "trial_multifront",
    params: { ...multifrontControl.params, disperseCoveredNests: true },
  },
  trial_escort_control: escortControl,
  trial_escort: {
    ...escortControl,
    id: "trial_escort",
    params: { ...escortControl.params, healEscort: true },
  },
  trial_basic_a: basic,
  trial_basic_b: { ...basic, id: "trial_basic_b" },
  trial_ability_tp: {
    ...basic,
    id: "trial_ability_tp",
    params: { ...basic.params, abilityTpPurchase: true },
  },
  trial_tactical: tactical,
  trial_local_intercept: {
    ...tactical,
    id: "trial_local_intercept",
    params: { ...tactical.params, localIntercept: true },
  },
};

export function hasGoddessIdentity(
  config: Pick<
    AdjutantConfig,
    "goddess_id" | "profile_version" | "capacity_level" | "reaction_level"
  >,
): boolean {
  return (
    config.goddess_id !== undefined ||
    config.profile_version !== undefined ||
    config.capacity_level !== undefined ||
    config.reaction_level !== undefined
  );
}

export function resolveProfiledAdjutant(
  config: AdjutantConfig,
  playMode?: PlayMode,
): GoddessProfile | undefined {
  if (config.kind !== PROFILED_GODDESS_KIND) {
    if (hasGoddessIdentity(config))
      throw new RangeError("session: profile identity fields require profiled goddess kind");
    return undefined;
  }
  if (playMode !== "debug")
    throw new RangeError("session: profiled goddess requires debug play mode");
  const id = config.goddess_id;
  if (typeof id !== "string") throw new RangeError("session: unknown debug goddess identity");
  if (Object.hasOwn(identities, id)) {
    const profile = identities[id]!;
    if (config.profile_version !== profile.version)
      throw new RangeError("session: unsupported goddess profile version");
    if (config.capacity_level !== undefined || config.reaction_level !== undefined)
      throw new RangeError("session: #318 trial identity has no growth levels");
    return profile;
  }
  if (config.capacity_level === undefined || config.reaction_level === undefined)
    throw new RangeError("session: roster identity requires both growth levels");
  return resolveRosterGoddess(id, config.profile_version ?? -1, {
    capacity: config.capacity_level,
    reaction: config.reaction_level,
  }).profile;
}

export const GODDESS_TRIAL_NAMES = [
  "shared_basic",
  "split_basic",
  "shared_tactical",
  "shared_local_intercept",
  "shared_ability_tp",
  "shared_escort_control",
  "shared_escort",
  "shared_multifront_control",
  "shared_multifront",
] as const;
export type GoddessTrialName = (typeof GODDESS_TRIAL_NAMES)[number];
export function isGoddessTrialName(name: string): name is GoddessTrialName {
  return GODDESS_TRIAL_NAMES.some((trial) => trial === name);
}

/** The chooser starts all assigned seats; single/all off-on keep this map. */
export function debugGoddessTrialAdjutants(
  name: GoddessTrialName,
  squads: number,
): Readonly<Record<number, AdjutantConfig>> {
  if (
    !isGoddessTrialName(name) ||
    !Number.isSafeInteger(squads) ||
    squads < 1 ||
    squads > MAX_SQUADS
  )
    throw new RangeError("session: invalid goddess trial or squad count");
  const configs: Record<number, AdjutantConfig> = {};
  for (let q = 1; q <= squads; q++) {
    const id =
      name === "shared_multifront_control"
        ? "trial_multifront_control"
        : name === "shared_multifront"
          ? "trial_multifront"
          : name === "shared_escort_control"
            ? "trial_escort_control"
            : name === "shared_escort"
              ? "trial_escort"
              : name === "shared_ability_tp"
                ? "trial_ability_tp"
                : name === "shared_local_intercept"
                  ? "trial_local_intercept"
                  : name === "shared_tactical"
                    ? "trial_tactical"
                    : name === "split_basic" && q % 2 === 0
                      ? "trial_basic_b"
                      : "trial_basic_a";
    configs[q] = {
      kind: PROFILED_GODDESS_KIND,
      goddess_id: id,
      profile_version: identities[id]!.version,
    };
  }
  return configs;
}

/** One immutable growth/identity choice per run, including after disabling all
 * its seats. A scratch map allows atomic validation of bulk changes. */
export function checkGoddessSetting(
  settings: Map<string, string>,
  config: AdjutantConfig,
  profile: GoddessProfile,
): void {
  const key = `${profile.version}:${config.capacity_level ?? ""}:${config.reaction_level ?? ""}`;
  const previous = settings.get(profile.id);
  if (previous !== undefined && previous !== key)
    throw new RangeError("session: cannot change goddess profile growth levels during a run");
  settings.set(profile.id, key);
}
export interface RosterTrialSelection {
  readonly id: string;
  readonly growth: GoddessGrowthLevels;
}
export function debugRosterAdjutants(
  selection: RosterTrialSelection,
  squads: number,
): Readonly<Record<number, AdjutantConfig>> {
  if (!Number.isSafeInteger(squads) || squads < 1 || squads > MAX_SQUADS)
    throw new RangeError("session: invalid roster trial squad count");
  const resolved = resolveRosterGoddess(selection.id, GODDESS_ROSTER_VERSION, selection.growth);
  const configs: Record<number, AdjutantConfig> = {};
  for (let q = 1; q <= squads; q++)
    configs[q] = {
      kind: PROFILED_GODDESS_KIND,
      goddess_id: resolved.entry.id,
      profile_version: resolved.profile.version,
      capacity_level: resolved.growth.capacity,
      reaction_level: resolved.growth.reaction,
    };
  return configs;
}

/** Normal assignment derived from the purchased meta plan, never debug input. */
export function normalRosterAdjutant(entitlement: GoddessEntitlement): AdjutantConfig {
  return {
    kind: PROFILED_GODDESS_KIND,
    goddess_id: entitlement.id,
    profile_version: GODDESS_ROSTER_VERSION,
    capacity_level: entitlement.capacity,
    reaction_level: entitlement.reaction,
  };
}

/** Only the exact per-seat entitlement can enter a normal Session. */
export function resolveNormalProfiledAdjutant(
  config: AdjutantConfig,
  expected: AdjutantConfig | null,
): GoddessProfile {
  if (
    expected === null ||
    config.kind !== expected.kind ||
    config.goddess_id !== expected.goddess_id ||
    config.profile_version !== expected.profile_version ||
    config.capacity_level !== expected.capacity_level ||
    config.reaction_level !== expected.reaction_level
  ) {
    throw new RangeError(
      "session: normal profile requires its assigned goddess, not a debug trial or other configuration",
    );
  }
  return resolveRosterGoddess(expected.goddess_id!, expected.profile_version!, {
    capacity: expected.capacity_level!,
    reaction: expected.reaction_level!,
  }).profile;
}
