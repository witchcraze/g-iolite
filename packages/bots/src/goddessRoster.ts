import { APPRENTICE_GODDESS, type GoddessParams } from "./goddess.js";
import type { GoddessProfile } from "./sharedGoddess.js";
import type { UltimatePolicy } from "./ultimate.js";

/** #154 debug candidate roster. Names of the six known characters and the
 * initial Iolite tier are established; additional names, other tiers, roles'
 * exact numerical implementation, and every price are not adoption decisions. */
export const GODDESS_ROSTER_VERSION = 1;
export const MAX_GODDESS_GROWTH_LEVEL = 3;
export type GoddessTier = "apprentice" | "upper" | "supreme";
export type GoddessRole =
  | "generalist"
  | "offense"
  | "defense"
  | "hikui"
  | "economy"
  | "composition"
  | "multifront"
  | "cooperative_attack"
  | "crisis_support";

/** No judgment or combat stat unlocks from MP level. The two axes may be
 * compared independently. The levels are trial inputs, not paid entitlements. */
export interface GoddessGrowthLevels {
  readonly capacity: number;
  readonly reaction: number;
}

export interface GoddessRosterEntry {
  readonly id: string;
  readonly name: string;
  readonly proposedName: boolean;
  readonly tier: GoddessTier;
  readonly role: GoddessRole;
}

/** One bounded target-ranking weight in the existing target selector; all
 * normal viability, range, guild threat and retreat checks still apply. */
interface TrialParams extends Omit<GoddessParams, "squad"> {
  readonly hikuiWorth: number;
}
interface TrialDefinition extends GoddessRosterEntry {
  readonly capacity: number;
  readonly params: TrialParams;
  readonly ultimate: UltimatePolicy;
  readonly coordinate: boolean;
}

// All nine share the existing decisions. Personality differences are the
// choice of judgment parts and their thresholds, not extra simulation rules.
// Buy interval stays six seconds across the roster: reserve policy is the
// economy difference, not an additional hidden throughput multiplier.
const base: TrialParams = {
  buyIntervalSeconds: APPRENTICE_GODDESS.buyIntervalSeconds,
  buyReservePct: APPRENTICE_GODDESS.buyReservePct,
  reactMinSeconds: APPRENTICE_GODDESS.reactMinSeconds,
  reactMaxSeconds: APPRENTICE_GODDESS.reactMaxSeconds,
  dangerSeconds: APPRENTICE_GODDESS.dangerSeconds,
  safeSeconds: APPRENTICE_GODDESS.safeSeconds,
  maxRaidSeconds: APPRENTICE_GODDESS.maxRaidSeconds,
  alone: APPRENTICE_GODDESS.alone!,
  leavesHolder: true,
  hikuiWorth: 2,
};
const guardOnly = { ...base };
delete guardOnly.alone;
const upper: TrialParams = { ...base, reactMinSeconds: 2, reactMaxSeconds: 5 };
const supreme: TrialParams = { ...base, reactMinSeconds: 1, reactMaxSeconds: 4 };

const roster = [
  {
    id: "iolite",
    name: "アイオライト",
    proposedName: false,
    tier: "apprentice",
    role: "generalist",
    capacity: 6,
    params: base,
    ultimate: "immediate",
    coordinate: false,
  },
  {
    id: "pyrite",
    name: "パイライト",
    proposedName: false,
    tier: "apprentice",
    role: "offense",
    capacity: 6,
    params: {
      ...base,
      safeSeconds: 8,
      dangerSeconds: 14,
      maxRaidSeconds: 60,
      leavesHolder: false,
      alone: { dangerSeconds: 12, safeSeconds: 9, maxRaidSeconds: 60, maxTravel: 2500 },
    },
    ultimate: "immediate",
    coordinate: false,
  },
  {
    id: "turquoise",
    name: "ターコイズ",
    proposedName: false,
    tier: "apprentice",
    role: "defense",
    capacity: 6,
    params: {
      ...guardOnly,
      maxRaidSeconds: 0,
      buyReservePct: 100,
      safeSeconds: 0,
      dangerSeconds: 5,
    },
    ultimate: "immediate",
    coordinate: false,
  },
  {
    id: "selenite",
    name: "セレナイト",
    proposedName: false,
    tier: "upper",
    role: "hikui",
    capacity: 8,
    params: { ...upper, hikuiWorth: 4, maxRaidSeconds: 65 },
    ultimate: "situational",
    coordinate: false,
  },
  {
    id: "citrine",
    name: "シトリン",
    proposedName: false,
    tier: "upper",
    role: "economy",
    capacity: 8,
    params: { ...upper, buyReservePct: 100, maxRaidSeconds: 35 },
    ultimate: "situational",
    coordinate: true,
  },
  {
    id: "fluorite",
    name: "フローライト",
    proposedName: true,
    tier: "upper",
    role: "composition",
    capacity: 8,
    params: { ...upper, compositionJudgment: true },
    ultimate: "situational",
    coordinate: false,
  },
  // Mica's stronger capacity remains shared even when several seats are on.
  // Target-composition specialization belongs to other peers, not an automatic
  // strict upgrade merely because this identity can issue more commands.
  {
    id: "mica",
    name: "マイカ",
    proposedName: false,
    tier: "supreme",
    role: "multifront",
    capacity: 14,
    params: { ...supreme, compositionJudgment: false, maxRaidSeconds: 45 },
    ultimate: "situational",
    coordinate: true,
  },
  {
    id: "garnet",
    name: "ガーネット",
    proposedName: true,
    tier: "supreme",
    role: "cooperative_attack",
    capacity: 10,
    params: {
      ...supreme,
      compositionJudgment: true,
      hikuiWorth: 3,
      safeSeconds: 7,
      dangerSeconds: 12,
      maxRaidSeconds: 65,
    },
    ultimate: "situational",
    coordinate: true,
  },
  {
    id: "aquamarine",
    name: "アクアマリン",
    proposedName: true,
    tier: "supreme",
    role: "crisis_support",
    capacity: 10,
    params: {
      ...supreme,
      compositionJudgment: true,
      safeSeconds: 3,
      dangerSeconds: 6,
      maxRaidSeconds: 35,
      buyReservePct: 140,
    },
    ultimate: "situational",
    coordinate: true,
  },
] as const satisfies readonly TrialDefinition[];

export interface ResolvedRosterGoddess {
  readonly entry: GoddessRosterEntry;
  readonly growth: GoddessGrowthLevels;
  readonly profile: GoddessProfile & { readonly params: TrialParams };
}

function entryOf(d: TrialDefinition): GoddessRosterEntry {
  return { id: d.id, name: d.name, proposedName: d.proposedName, tier: d.tier, role: d.role };
}

/** Return fresh metadata, not references to the private decision table. */
export function goddessRoster(): readonly GoddessRosterEntry[] {
  return roster.map(entryOf);
}

function checkLevel(level: number): void {
  if (!Number.isSafeInteger(level) || level < 0 || level > MAX_GODDESS_GROWTH_LEVEL) {
    throw new RangeError("bots: invalid goddess growth level");
  }
}

/** Versioned trial resolution. Profile identity + version + both growth levels
 * must remain fixed for that identity during a run (Session restriction). */
export function resolveRosterGoddess(
  id: string,
  version: number,
  growth: GoddessGrowthLevels,
): ResolvedRosterGoddess {
  if (version !== GODDESS_ROSTER_VERSION)
    throw new RangeError("bots: unsupported goddess roster version");
  const d: TrialDefinition | undefined = roster.find((candidate) => candidate.id === id);
  if (d === undefined) throw new RangeError("bots: unknown goddess roster identity");
  if (typeof growth !== "object" || growth === null || Array.isArray(growth))
    throw new RangeError("bots: invalid goddess growth levels");
  checkLevel(growth.capacity);
  checkLevel(growth.reaction);
  const params: TrialParams = {
    ...d.params,
    ...(d.params.alone !== undefined ? { alone: { ...d.params.alone } } : {}),
    reactMinSeconds: Math.max(1, d.params.reactMinSeconds - growth.reaction),
    reactMaxSeconds: Math.max(1, d.params.reactMaxSeconds - growth.reaction),
  };
  return {
    entry: entryOf(d),
    growth: { capacity: growth.capacity, reaction: growth.reaction },
    profile: {
      id: d.id,
      version,
      capacity: d.capacity + 2 * growth.capacity,
      params,
      ultimate: d.ultimate,
      coordinate: d.coordinate,
    },
  };
}
