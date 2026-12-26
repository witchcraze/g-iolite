import { defaultChart, legacyChartV5, type Chart } from "./chart.js";
import { planRun, planNormalRun, type Formation } from "./plan.js";
import { INITIAL_GODDESS_ID } from "../content/goddessCatalog.js";
import {
  validV2Ownership,
  validV3Ownership,
  validV4Ownership,
  validV5Ownership,
  RETIRED_MP_REFUNDS,
  V3_ADDED_ABILITY_RANKS,
} from "./legacy.js";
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

/** Only a structurally valid old ownership set can acquire migration exceptions.
 * V1 has passed its existing first-ability migration before this runs.
 */
function upgradeV2ToV3(data: Data): Data {
  if (data["legacy_abilities"] !== undefined || !validV2Ownership(data["stars"], data["opened"])) {
    throw new RangeError("invalid legacy ownership");
  }
  const opened = data["opened"] as readonly string[];
  const exceptions = opened.filter((id) => {
    const rank = V3_ADDED_ABILITY_RANKS[id];
    return rank !== undefined && !opened.includes(rank);
  });
  return exceptions.length === 0 ? data : { ...data, legacy_abilities: exceptions };
}

/** Old ON and OFF seats both had an implicit Iolite assignment. The ON list
 * stays unchanged; no other goddess/rank/level is granted. */
function upgradeV3ToV4(data: Data): Data {
  if (!validV3Ownership(data["stars"], data["opened"], data["legacy_abilities"])) {
    throw new RangeError("invalid schema-3 ownership");
  }
  const formation = data["formation"];
  if (isObject(formation) && formation["goddess_ids"] !== undefined) {
    throw new RangeError("schema-3 formation cannot contain goddess identity assignments");
  }
  return isObject(formation) && Array.isArray(formation["squad_jobs"])
    ? {
        ...data,
        formation: {
          ...formation,
          goddess_ids: new Array(formation["squad_jobs"].length).fill(INITIAL_GODDESS_ID),
        },
      }
    : data;
}

/** V4 could not purchase stage-6 growth. Preserve lawful ownership and
 * formation without retroactively accepting previously unavailable IDs. */
function upgradeV4ToV5(data: Data): Data {
  if (!validV4Ownership(data["stars"], data["opened"], data["legacy_abilities"])) {
    throw new RangeError("invalid schema-4 ownership");
  }
  return data;
}

/** Validate old ownership before retiring legal purchases. Prices are nominal,
 * frozen at the schema boundary, because historical purchase costs were not stored. */
function upgradeV5ToV6(data: Data): Data {
  if (!validV5Ownership(data["stars"], data["opened"], data["legacy_abilities"]))
    throw new RangeError("invalid schema-5 ownership");
  const opened = data["opened"] as readonly string[];
  const retired = opened.filter((id) => Object.hasOwn(RETIRED_MP_REFUNDS, id));
  const stars =
    (data["stars"] as number) + retired.reduce((sum, id) => sum + RETIRED_MP_REFUNDS[id]!, 0);
  if (!Number.isSafeInteger(stars)) throw new RangeError("refund overflow");
  const formation = data["formation"];
  return {
    ...data,
    stars,
    opened: opened.filter((id) => !Object.hasOwn(RETIRED_MP_REFUNDS, id)),
    formation: isObject(formation) ? { ...formation, abilities: [] } : formation,
  };
}

/**
 * UPGRADES[0] turns version 1 into 2, and so on. Never change or remove one:
 * old saves go through all of them. Add one when a field changes, or when a
 * chart item is removed, renamed, or requires something else. A new item
 * needs none.
 */
const UPGRADES: readonly ProfileUpgrade[] = [
  upgradeV1ToV2,
  upgradeV2ToV3,
  upgradeV3ToV4,
  upgradeV4ToV5,
  upgradeV5ToV6,
];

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
  const { stars, opened, legacy_abilities, formation } = data as unknown as Profile & {
    formation?: unknown;
  };
  const profile: Profile = {
    stars,
    opened,
    ...(legacy_abilities !== undefined && legacy_abilities.length > 0 ? { legacy_abilities } : {}),
  };
  const parsedFormation = readFormation(profile, formation, chart, current >= 4, current >= 6);
  if (!parsedFormation.ok) return parsedFormation;
  return {
    ok: true,
    value: {
      schema_version: current,
      ...profile,
      formation: parsedFormation.value,
    },
  };
}

export function writeProfile(profile: SavedProfile): string {
  return JSON.stringify(profile);
}

/** The formation with its known fields only, or null when it cannot be picked. */
function readFormation(
  profile: Profile,
  x: unknown,
  chart: Chart,
  explicitGoddesses: boolean,
  passive: boolean,
): MetaResult<Formation | null> {
  try {
    if (
      passive &&
      isObject(x) &&
      Array.isArray(x["squad_jobs"]) &&
      (!Array.isArray(x["abilities"]) || x["abilities"].length !== 0)
    ) {
      return refuse(MetaReason.BadProfile, "normal formation abilities must be empty");
    }
    if (!isFormation(x)) {
      return { ok: true, value: null };
    }
    if (explicitGoddesses && !Array.isArray(x.goddess_ids)) {
      return refuse(MetaReason.LockedGoddess, "the formation has no goddess assignments");
    }
    const formation: Formation = {
      squad_jobs: x.squad_jobs,
      abilities: x.abilities.map(({ job, ability }) => ({ job, ability })),
      goddess_squads: x.goddess_squads,
      ...(x.goddess_ids !== undefined ? { goddess_ids: x.goddess_ids } : {}),
    };
    const plan = (passive ? planNormalRun : planRun)(profile, formation, chart);
    if (plan.ok) return { ok: true, value: formation };
    // Invalid goddess assignments in an otherwise well-shaped save are
    // refused instead of quietly resetting all the player's equipment.
    const goddessErrors = plan.errors.filter((error) => error.reason === MetaReason.LockedGoddess);
    if (goddessErrors.length > 0) return { ok: false, errors: goddessErrors };
    return { ok: true, value: null };
  } catch {
    return { ok: true, value: null };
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

/** Historical replay decoder: do not refund or remove legacy equipment. */
export function readLegacyProfileV5(text: string): MetaResult<SavedProfile> {
  return readProfile(text, legacyChartV5(), UPGRADES.slice(0, 4));
}
