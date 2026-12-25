import { APPRENTICE_GODDESS, BotKind, type GoddessProfile } from "@g-iolite/bots";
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
const identities: Readonly<Record<string, GoddessProfile>> = {
  trial_basic_a: basic,
  trial_basic_b: { ...basic, id: "trial_basic_b" },
  trial_tactical: {
    ...basic,
    id: "trial_tactical",
    params: { ...basic.params, compositionJudgment: true },
    ultimate: "situational",
    coordinate: true,
  },
};

export function resolveProfiledAdjutant(
  config: AdjutantConfig,
  playMode?: PlayMode,
): GoddessProfile | undefined {
  if (config.kind !== PROFILED_GODDESS_KIND) {
    if (config.goddess_id !== undefined || config.profile_version !== undefined)
      throw new RangeError("session: profile identity fields require profiled goddess kind");
    return undefined;
  }
  if (playMode !== "debug")
    throw new RangeError("session: profiled goddess requires debug play mode");
  const id = config.goddess_id;
  if (typeof id !== "string" || !Object.hasOwn(identities, id))
    throw new RangeError("session: unknown debug goddess identity");
  const profile = identities[id]!;
  if (config.profile_version !== profile.version)
    throw new RangeError("session: unsupported goddess profile version");
  return profile;
}

export const GODDESS_TRIAL_NAMES = ["shared_basic", "split_basic", "shared_tactical"] as const;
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
      name === "shared_tactical"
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
