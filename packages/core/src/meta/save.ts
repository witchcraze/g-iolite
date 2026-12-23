import { defaultChart, type Chart } from "./chart.js";
import { planRun, type Formation } from "./plan.js";
import { MetaReason, checkProfile, refuse, type MetaResult, type Profile } from "./profile.js";

/**
 * The one saved form (0002 §4.4): in the browser, on the server, and as the
 * text a player copies. What an item opens is not in it, only the item's ID,
 * so amounts and prices may change without touching old saves.
 */
export interface SavedProfile extends Profile {
  readonly schema_version: number;
  /** The formation picked last, or null before the first pick. */
  readonly formation: Formation | null;
}

type Data = Readonly<Record<string, unknown>>;

/** Turns the data of one version into the next version. */
export type ProfileUpgrade = (data: Data) => Data;

/**
 * Second/third abilities of each job gained their job's first ability as a
 * requirement in schema version 2 (#316). Adding the missing first ability
 * keeps every v1 save readable without dropping opened items or stars.
 */
const V2_FIRST_ABILITY: Readonly<Record<string, string>> = {
  ability_charge: "ability_brace",
  ability_taunt: "ability_brace",
  ability_pin: "ability_snipe",
  ability_high_ground: "ability_snipe",
  ability_burst: "ability_fireball",
  ability_quick_cast: "ability_fireball",
  ability_heal: "ability_blessing",
  ability_retreat: "ability_blessing",
};

function upgradeV1ToV2(data: Data): Data {
  const opened = data["opened"];
  if (!Array.isArray(opened)) {
    return data;
  }
  const next = [...(opened as readonly unknown[])];
  for (const id of opened) {
    if (typeof id !== "string") {
      continue;
    }
    const first = V2_FIRST_ABILITY[id];
    if (first !== undefined && !next.includes(first)) {
      next.push(first);
    }
  }
  return next.length === opened.length ? data : { ...data, opened: next };
}

/**
 * UPGRADES[0] turns version 1 into 2, and so on. Never change or remove one:
 * old saves go through all of them. Add one when a field changes, or when a
 * chart item is removed, renamed, or requires something else. A new item
 * needs none.
 */
const UPGRADES: readonly ProfileUpgrade[] = [upgradeV1ToV2];

export const PROFILE_SCHEMA_VERSION = UPGRADES.length + 1;

function isObject(x: unknown): x is Data {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/**
 * Reads a save of this version or an older one. Refuses with NewerVersion or
 * BadProfile, and then the caller must keep the text it has (0002 §4.4). A
 * formation that cannot be picked any more becomes null, since the player can
 * pick again; stars and opened items are never dropped that way.
 */
export function readProfile(
  text: string,
  chart: Chart = defaultChart(),
  upgrades: readonly ProfileUpgrade[] = UPGRADES,
): MetaResult<SavedProfile> {
  const current = upgrades.length + 1;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return refuse(MetaReason.BadProfile, "the save is not JSON");
  }
  const version = isObject(data) ? data["schema_version"] : undefined;
  if (!isObject(data) || !Number.isSafeInteger(version) || (version as number) < 1) {
    return refuse(MetaReason.BadProfile, "the save has no version");
  }
  if ((version as number) > current) {
    return refuse(MetaReason.NewerVersion, `the save has version ${version}, known is ${current}`);
  }
  try {
    for (const upgrade of upgrades.slice((version as number) - 1)) {
      data = upgrade(data as Data);
    }
  } catch {
    return refuse(MetaReason.BadProfile, `the save of version ${version} cannot be upgraded`);
  }
  // The checks may throw too: they put the values into their messages, and
  // {"toString":1} or a very deep list cannot be turned into text.
  try {
    const errors = checkProfile(data, chart);
    if (errors.length > 0) {
      return { ok: false, errors };
    }
  } catch {
    return refuse(MetaReason.BadProfile, "the save holds a value of a wrong type");
  }
  const { stars, opened, formation } = data as unknown as Profile & { formation?: unknown };
  const profile: Profile = { stars, opened };
  return {
    ok: true,
    value: {
      schema_version: current,
      stars,
      opened,
      formation: readFormation(profile, formation, chart),
    },
  };
}

export function writeProfile(profile: SavedProfile): string {
  return JSON.stringify(profile);
}

/** The formation with its known fields only, or null when it cannot be picked. */
function readFormation(profile: Profile, x: unknown, chart: Chart): Formation | null {
  try {
    if (!isFormation(x)) {
      return null;
    }
    const formation: Formation = {
      squad_jobs: x.squad_jobs,
      abilities: x.abilities.map(({ job, ability }) => ({ job, ability })),
      goddess_squads: x.goddess_squads,
    };
    return planRun(profile, formation, chart).ok ? formation : null;
  } catch {
    return null;
  }
}

/** The shape only; planRun checks the picks. */
function isFormation(x: unknown): x is Formation {
  return (
    isObject(x) &&
    Array.isArray(x["squad_jobs"]) &&
    Array.isArray(x["abilities"]) &&
    x["abilities"].every(isObject) &&
    Array.isArray(x["goddess_squads"])
  );
}
