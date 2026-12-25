import { CommandType, RejectReason, type Command } from "./command.js";
import { abilityIndex } from "./content/index.js";
import { tables } from "./params.js";
import type { ResolvedSetup } from "./setup.js";

/** #477 debug-only naming/price candidates. Not adopted balance. */
const PREFIX = "ability_upgrade:";
const COST_FACTOR = 4;

export function abilityUpgradeNode(ability: string): string {
  return PREFIX + ability;
}

/** Undefined means a different purchase; -1 means an invalid ability ID. */
export function abilityUpgradeIndex(node: string | undefined): number | undefined {
  return typeof node === "string" && node.startsWith(PREFIX)
    ? abilityIndex(tables, node.slice(PREFIX.length))
    : undefined;
}

export const AbilityUpgradeReject = {
  InvalidPayload: RejectReason.AbilityUpgradeInvalidPayload,
  NotEquipped: RejectReason.AbilityUpgradeNotEquipped,
  Locked: RejectReason.AbilityUpgradeLocked,
  Max: RejectReason.AbilityUpgradeMax,
} as const;

type AbilityUpgradeReason =
  | ""
  | (typeof AbilityUpgradeReject)[keyof typeof AbilityUpgradeReject]
  | typeof RejectReason.UnknownNode
  | typeof RejectReason.UnknownSquad
  | typeof RejectReason.Undeployed
  | typeof RejectReason.NoLoot;

export interface AbilityUpgradeQuote {
  readonly ability: number;
  readonly node: string;
  readonly level: number;
  readonly cap: number;
  /** Whole TP, as in the other purchase quotes; zero if there is no next level. */
  readonly nextCost: number;
}

export interface AbilityUpgradePlan {
  readonly reason: AbilityUpgradeReason;
  readonly quote?: AbilityUpgradeQuote;
}

/** Run-local levels in canonical squad/ability order. Undefined entries are zero. */
export type AbilityTpLevels = readonly (readonly number[] | undefined)[];

type UpgradeSetup = Pick<ResolvedSetup, "squadJob" | "abilityOf" | "abilityGrowth">;

/**
 * Pure candidate plan. The caller supplies current member count (including
 * downed members) and TP for THIS command, not the start-of-tick View's snapshot.
 * Re-run for each ordered command and mutate only after the normal command
 * budget/ownership checks accept it. A rejected submission must never spend TP
 * or a core acceptance slot; the separate goddess submission budget is unchanged.
 *
 * Price is intentionally a simple per-squad quadratic candidate (4/16/36/64).
 * No effect is reapplied here: #467's complete effect row at the new TP level
 * is the sole source of combat effects. The caller uses the same level for all
 * members of this squad who actually equip the ability, including recruits.
 */
export function planAbilityUpgrade(
  setup: UpgradeSetup,
  levels: AbilityTpLevels,
  members: number,
  lootCenti: number,
  c: Pick<Command, "type" | "squad" | "node" | "point">,
): AbilityUpgradePlan | undefined {
  if (c.type !== CommandType.Buy) return undefined;
  const ability = abilityUpgradeIndex(c.node);
  if (ability === undefined) return undefined;
  if (ability < 0) return { reason: RejectReason.UnknownNode };
  if (!Number.isSafeInteger(c.squad) || c.squad < 1 || c.squad > setup.squadJob.length) {
    return { reason: RejectReason.UnknownSquad };
  }
  if (c.point !== undefined) return { reason: AbilityUpgradeReject.InvalidPayload };
  const q = c.squad - 1;
  // Formation job, not an arbitrary initial member's job, defines the choices.
  if (!setup.abilityOf[setup.squadJob[q]!]!.includes(ability)) {
    return { reason: AbilityUpgradeReject.NotEquipped };
  }
  const level = levels[q]?.[ability] ?? 0;
  const cap = setup.abilityGrowth[ability]!.tpCap;
  const next = level + 1;
  const nextCost = level < cap ? COST_FACTOR * next * next : 0;
  const quote: AbilityUpgradeQuote = { ability, node: c.node!, level, cap, nextCost };
  if (members === 0) return { reason: RejectReason.Undeployed, quote };
  if (cap === 0) return { reason: AbilityUpgradeReject.Locked, quote };
  if (level >= cap) return { reason: AbilityUpgradeReject.Max, quote };
  if (lootCenti < nextCost * 100) return { reason: RejectReason.NoLoot, quote };
  return { reason: "", quote };
}
