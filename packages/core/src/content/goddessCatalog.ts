// #319: identity and purchase metadata only. Decision policies, reaction
// intervals, command capacity, names and graphics remain outside meta.
export const INITIAL_GODDESS_ID = "iolite";
export const GODDESS_GROWTH_AXES = ["capacity", "reaction"] as const;
export type GoddessGrowthAxis = (typeof GODDESS_GROWTH_AXES)[number];
export const MAX_GODDESS_GROWTH_LEVEL = 3;
export type GoddessTier = "apprentice" | "upper" | "supreme";

const identities = [
  { id: INITIAL_GODDESS_ID, tier: "apprentice" },
  { id: "pyrite", tier: "apprentice" },
  { id: "turquoise", tier: "apprentice" },
  { id: "selenite", tier: "upper" },
  { id: "citrine", tier: "upper" },
  { id: "fluorite", tier: "upper" },
  { id: "mica", tier: "supreme" },
  { id: "garnet", tier: "supreme" },
  { id: "aquamarine", tier: "supreme" },
] as const satisfies readonly { readonly id: string; readonly tier: GoddessTier }[];

export type GoddessId = (typeof identities)[number]["id"];
export interface GoddessIdentity {
  readonly id: GoddessId;
  readonly tier: GoddessTier;
}

/** Fresh copies, so callers cannot change the registry behind later runs. */
export function goddessIdentities(): readonly GoddessIdentity[] {
  return identities.map(({ id, tier }) => ({ id, tier }));
}
