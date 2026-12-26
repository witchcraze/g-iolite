import type { ChartItem } from "./chart.js";
import {
  GODDESS_GROWTH_AXES,
  INITIAL_GODDESS_ID,
  MAX_GODDESS_GROWTH_LEVEL,
  goddessIdentities,
  type GoddessGrowthAxis,
  type GoddessId,
  type GoddessTier,
} from "../content/goddessCatalog.js";

export type GoddessChartEffect =
  | { readonly kind: "goddess_rank"; readonly rank: 2 | 3 }
  | { readonly kind: "goddess"; readonly goddess: GoddessId }
  | {
      readonly kind: "goddess_level";
      readonly goddess: GoddessId;
      readonly axis: GoddessGrowthAxis;
      readonly level: number;
    };

type GoddessChartItem = Omit<ChartItem, "effect"> & {
  readonly effect: GoddessChartEffect;
};

/** Prototype prices and common trunk prerequisites, subject to #376.
 * The stage-7 branch does not mandate purchasing all of another branch.
 * These rows are separate from combat growth. Their prices, prerequisites
 * and roster metadata are trial values, not final balance decisions. */
const tierGate: Readonly<Record<GoddessTier, string>> = {
  apprentice: "squad_limit_up_2",
  upper: "goddess_rank_2",
  supreme: "goddess_rank_3",
};
const unlockPrice: Readonly<Record<GoddessTier, number>> = {
  apprentice: 1200,
  upper: 10_000,
  supreme: 18_000,
};
function item(
  id: string,
  price: number,
  requires: readonly string[],
  effect: GoddessChartEffect,
): GoddessChartItem {
  return { id, stage: 7, price, requires, effect };
}

export function goddessChartItems(legacy = false): readonly GoddessChartItem[] {
  return [
    // Reuse the existing never-purchasable rank-2 ID when #319 enables it.
    item(
      "goddess_rank_2",
      8000,
      legacy ? ["squad_limit_up_3", "income_up_1"] : ["squad_limit_up_3"],
      {
        kind: "goddess_rank",
        rank: 2,
      },
    ),
    item(
      "goddess_rank_3",
      16_000,
      legacy
        ? ["goddess_rank_2", "squad_limit_up_4", "income_up_2"]
        : ["goddess_rank_2", "squad_limit_up_4"],
      {
        kind: "goddess_rank",
        rank: 3,
      },
    ),
    ...goddessIdentities().flatMap(({ id, tier }) => {
      const gate = tierGate[tier];
      const unlockId = `goddess_${id}`;
      const prerequisite = id === INITIAL_GODDESS_ID ? gate : unlockId;
      const early = !legacy && tier === "apprentice";
      const growth = GODDESS_GROWTH_AXES.flatMap((axis) =>
        Array.from({ length: MAX_GODDESS_GROWTH_LEVEL }, (_, index) => {
          const level = index + 1;
          const prefix = `goddess_level_${id}_${axis}`;
          return item(
            `${prefix}_${level}`,
            early
              ? id === INITIAL_GODDESS_ID
                ? (axis === "capacity" ? [6, 18, 54] : [9, 27, 81])[index]!
                : [18, 36, 72][index]!
              : unlockPrice[tier] + level * 1000,
            index === 0
              ? early && id === INITIAL_GODDESS_ID
                ? []
                : [prerequisite]
              : [`${prefix}_${index}`],
            { kind: "goddess_level", goddess: id, axis, level },
          );
        }),
      );
      return id === INITIAL_GODDESS_ID
        ? growth
        : [
            item(unlockId, early ? 12 : unlockPrice[tier], early ? [] : [gate], {
              kind: "goddess",
              goddess: id,
            }),
            ...growth,
          ];
    }),
  ];
}
