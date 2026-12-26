import { NORMAL_JOB_GROWTH_MAX_LEVEL, NORMAL_ULTIMATE_GROWTH_MAX_LEVEL } from "../growthRules.js";
import { JOB_GROWTH_MAX_LEVEL } from "../job-growth.js";
import { ABILITY_GROWTH_MAX_MP_LEVEL } from "../ability-growth.js";
import { ULTIMATE_GROWTH_MAX_LEVEL } from "../ultimateGrowth.js";
import type { TuningKey } from "../tuning.js";
import { goddessChartItems, type GoddessChartEffect } from "./goddessChart.js";
import { RETIRED_MP_REFUNDS, V2_REQUIREMENTS } from "./legacy.js";
import { JOB_BRANCHES, abilityOwner, abilityRankJob } from "../content/jobLineage.js";

/**
 * What an opened item changes in the next run. Values are absolute, not
 * steps, so the result does not depend on the order items were opened in.
 */
export type ChartEffect =
  | { readonly kind: "squads"; readonly count: number }
  | { readonly kind: "squad_limit"; readonly limit: number }
  | { readonly kind: "tuning"; readonly key: TuningKey; readonly value: number }
  | { readonly kind: "job"; readonly job: string }
  | { readonly kind: "ability"; readonly ability: string }
  | { readonly kind: "ability_slots"; readonly slots: number }
  | { readonly kind: "lineage_ability_slots"; readonly lineage: string; readonly slots: 2 | 3 }
  | { readonly kind: "job_level"; readonly job: string; readonly level: number }
  | { readonly kind: "ability_level"; readonly ability: string; readonly level: number }
  | { readonly kind: "ultimate_level"; readonly job: string; readonly level: number }
  | GoddessChartEffect;

export type ChartEffectKind = ChartEffect["kind"];

/**
 * Effects whose content is undecided or that a run cannot take yet. Items with
 * one of them are listed, so the order of the stages is visible, but cannot be
 * opened. Remove a kind here, and apply it in plan.ts, when its Issue lands:
 *  - ability_slots: legacy global slot purchase; never available. #174 uses
 *    the lineage_ability_slots effect instead (same saved IDs remain invalid).
 */
export const WAITING_EFFECTS: readonly ChartEffectKind[] = ["ability_slots"];

export interface ChartItem {
  /**
   * Saved in profiles: never rename. So it names the step, not a 【仮】 amount
   * that may still change. Display names live in packages/web (0002 §6.3).
   */
  readonly id: string;
  /** Unlock stage of prototype-spec §4.4, 2 to 7. Stage 1 is the first state and has no item. */
  readonly stage: number;
  /** Items that must be open first. */
  readonly requires: readonly string[];
  /** Price in 星章. */
  readonly price: number;
  readonly effect: ChartEffect;
}

export type Chart = readonly ChartItem[];

export const FIRST_ITEM_STAGE = 2;
export const LAST_STAGE = 7;

// Keep the historical chart API while the content layer owns lineage/rank data.
export {
  JOB_BRANCHES,
  abilityOwner,
  abilityRankJob,
  jobLineages,
  type JobBranch,
} from "../content/jobLineage.js";

/** The extra prerequisite introduced in profile schema 3. */
export function abilityRankRequirement(id: string): string | undefined {
  if (!id.startsWith("ability_")) return undefined;
  const ability = id.slice("ability_".length);
  const rank = abilityRankJob(ability);
  return rank !== undefined && rank !== abilityOwner(ability) ? `job_${rank}` : undefined;
}

function item(
  stage: number,
  id: string,
  price: number,
  requires: readonly string[],
  effect: ChartEffect,
): ChartItem {
  return { id, stage, requires, price, effect };
}

/** Where the trunk splits into job branches: 3 adventurers per squad (#146, #316). */
const TRUNK_SPLIT = "squad_limit_up_2";

const jobItems: Chart = JOB_BRANCHES.filter((b) => !b.starter).map((b) =>
  item(4, `job_${b.job}`, 1200, [TRUNK_SPLIT], { kind: "job", job: b.job }),
);

/** Direct predecessor of an upper job in the stage-4 trial (#173). */
export function jobPromotionRequirement(job: string): string | undefined {
  for (const b of JOB_BRANCHES) {
    if (b.upper[0] === job) return b.starter ? TRUNK_SPLIT : `job_${b.job}`;
    if (b.upper[1] === job) return `job_${b.upper[0]}`;
  }
  return undefined;
}

const upperJobItems: Chart = JOB_BRANCHES.flatMap((b) =>
  b.upper.map((job, i) =>
    item(4, `job_${job}`, i === 0 ? 2400 : 4800, [jobPromotionRequirement(job)!], {
      kind: "job",
      job,
    }),
  ),
);

/** MP purchases are shared within a lineage, capped separately by each job's rank.
 * The second slot requires the Silver job; the third also requires Gold and
 * the same lineage's second slot. Prices are trial values (#174).
 */
const lineageSlotItems: Chart = JOB_BRANCHES.flatMap((b) => {
  const secondId = `ability_slots_${b.job}_2`;
  return [
    item(5, secondId, 6000, [`job_${b.upper[0]}`], {
      kind: "lineage_ability_slots",
      lineage: b.job,
      slots: 2,
    }),
    item(5, `ability_slots_${b.job}_3`, 9000, [`job_${b.upper[1]}`, secondId], {
      kind: "lineage_ability_slots",
      lineage: b.job,
      slots: 3,
    }),
  ];
});

/** A known open job starts with one slot. An acquired slot applies to this
 * lineage only and never exceeds the job tier's 1/2/3 cap.
 * Profile validity and job availability are checked by the caller.
 */
export function jobAbilitySlotCapacity(
  job: string,
  opened: readonly string[],
  chart: Chart = defaultChart(),
): number {
  const branch = JOB_BRANCHES.find((b) => b.job === job || b.upper.includes(job));
  if (branch === undefined || branch.job === job) return 1;
  const cap = branch.upper[0] === job ? 2 : 3;
  let purchased = 1;
  for (const { id, effect } of chart) {
    if (
      effect.kind === "lineage_ability_slots" &&
      effect.lineage === branch.job &&
      opened.includes(id)
    ) {
      purchased = Math.max(purchased, effect.slots);
    }
  }
  return Math.min(purchased, cap);
}

const abilityItems: Chart = JOB_BRANCHES.flatMap((b) => {
  const firstId = `ability_${b.first}`;
  const firstReq = b.starter ? TRUNK_SPLIT : `job_${b.job}`;
  return [
    item(5, firstId, 2000, [firstReq], { kind: "ability", ability: b.first }),
    ...b.rest.map((ability) =>
      item(
        5,
        `ability_${ability}`,
        abilityRankJob(ability) === b.upper[1] ? 5000 : 2600,
        [firstId, abilityRankRequirement(`ability_${ability}`)!],
        { kind: "ability", ability },
      ),
    ),
  ];
});

/** Trial common progression gate (#486), independent of job/ability branches. */
export const GROWTH_GATE_REQUIRES = ["squad_limit_up_3"] as const;
const LEGACY_GROWTH_GATE = ["squad_limit_up_3", "income_up_1"] as const;

// #597: normal-only early pacing. IDs and their effects are unchanged so
// previously acquired rows remain acquired; historical chart prices/gates stay frozen.
type EarlyPacing = Pick<ChartItem, "price"> & Partial<Pick<ChartItem, "stage" | "requires">>;
const EARLY_PACING: Readonly<Record<string, EarlyPacing>> = {
  squads_3: { price: 9 },
  squads_4: { price: 18 },
  squad_limit_up_1: { stage: 2, price: 3, requires: [] },
  squad_limit_up_2: { price: 12 },
  squad_limit_up_3: { price: 36 },
  squad_limit_up_4: { price: 72 },
  job_archer: { stage: 2, price: 6, requires: [] },
  job_mage: { stage: 2, price: 6, requires: [] },
  job_priest: { stage: 2, price: 6, requires: [] },
  ability_brace: { stage: 2, price: 4, requires: [] },
  ability_snipe: { stage: 3, price: 9 },
  ability_fireball: { stage: 3, price: 9 },
  ability_blessing: { stage: 3, price: 9 },
};

const STARTER_JOB_PRICES = [1, 4, 12, 24, 48, 96, 180, 360] as const;
const BASIC_JOB_PRICES = [9, 18, 36, 72, 144, 288, 576, 1152] as const;
const BASIC_ABILITY_PRICES = [12, 24, 48] as const;

function levelPrice(prices: readonly number[], level: number): number {
  const price = prices[level - 1];
  if (price === undefined) throw new RangeError("core: normal growth price is missing");
  return price;
}

function normalPacing(row: ChartItem): ChartItem {
  const early = EARLY_PACING[row.id];
  if (early !== undefined) return { ...row, ...early };
  const e = row.effect;
  const basic = JOB_BRANCHES.find((b) =>
    e.kind === "job_level"
      ? b.job === e.job
      : e.kind === "ability_level"
        ? b.first === e.ability
        : false,
  );
  if (basic !== undefined && e.kind === "job_level") {
    return {
      ...row,
      price: levelPrice(basic.starter ? STARTER_JOB_PRICES : BASIC_JOB_PRICES, e.level),
      ...(e.level === 1 ? { requires: basic.starter ? [] : [`job_${basic.job}`] } : {}),
    };
  }
  if (basic !== undefined && e.kind === "ability_level") {
    return {
      ...row,
      price: levelPrice(BASIC_ABILITY_PRICES, e.level),
      ...(e.level === 1 ? { requires: [`ability_${basic.first}`] } : {}),
    };
  }
  return row;
}

function growthLine(
  idPrefix: string,
  basePrice: number,
  cap: number,
  ownership: readonly string[],
  effect: (level: number) => ChartEffect,
  gate: readonly string[],
): Chart {
  return Array.from({ length: cap }, (_, i) => {
    const level = i + 1;
    return item(
      6,
      `${idPrefix}_${level}`,
      basePrice + i * 2000,
      i === 0 ? [...gate, ...ownership] : [`${idPrefix}_${i}`],
      effect(level),
    );
  });
}

/** Each acquired item has its own MP line; prices and gate are trial values. */
export function growthChartItems(legacy = false): Chart {
  const gate = legacy ? LEGACY_GROWTH_GATE : GROWTH_GATE_REQUIRES;
  const rows = [
    ...JOB_BRANCHES.flatMap((b) =>
      [b.job, ...b.upper].flatMap((job) =>
        growthLine(
          `job_level_${job}`,
          5500,
          legacy ? JOB_GROWTH_MAX_LEVEL : NORMAL_JOB_GROWTH_MAX_LEVEL,
          b.starter && job === b.job ? [] : [`job_${job}`],
          (level) => ({ kind: "job_level", job, level }),
          gate,
        ),
      ),
    ),
    ...JOB_BRANCHES.flatMap((b) =>
      [b.first, ...b.rest].flatMap((ability) =>
        growthLine(
          `ability_level_${ability}`,
          abilityRankJob(ability) === b.upper[1] ? 5500 : 3500,
          ABILITY_GROWTH_MAX_MP_LEVEL,
          [`ability_${ability}`],
          (level) => ({ kind: "ability_level", ability, level }),
          gate,
        ),
      ),
    ),
    ...JOB_BRANCHES.flatMap((b) =>
      b.upper.flatMap((job) =>
        growthLine(
          `ultimate_level_${job}`,
          5500,
          legacy ? ULTIMATE_GROWTH_MAX_LEVEL : NORMAL_ULTIMATE_GROWTH_MAX_LEVEL,
          [`job_${job}`],
          (level) => ({ kind: "ultimate_level", job, level }),
          gate,
        ),
      ),
    ),
  ];
  return legacy ? rows : rows.map(normalPacing);
}

function ids(items: Chart): string[] {
  return items.map((i) => i.id);
}

/**
 * The unlock chart (prototype-spec §4.4). The order of the stages is the
 * owner's (#120); from 3 adventurers per squad (`squad_limit_up_2`), the chart
 * branches per job (#146, #147, #316). Prices follow prototype-spec §4.5:
 * stages 2 and 3 are measured, and the later ones are estimates that the check
 * of each stage replaces.
 * An item is listed after the items it requires.
 */
const LEGACY_V5_CHART: Chart = [
  // Stage 2: number of squads (#143).
  item(2, "squads_2", 3, [], { kind: "squads", count: 2 }),
  item(2, "squads_3", 150, ["squads_2"], { kind: "squads", count: 3 }),
  item(2, "squads_4", 300, ["squads_3"], { kind: "squads", count: 4 }),

  // Stage 3: adventurers per squad (#144), as in MEMBER_LIMITS of setup.ts, with
  // the starting ともしび and the income (#145) between them, since more
  // adventurers need more ともしび. In the order of the prices. 【仮】
  item(3, "squad_limit_up_1", 400, ["squads_4"], { kind: "squad_limit", limit: 2 }),
  item(3, "start_loot_up_1", 500, ["squads_4"], { kind: "tuning", key: "start_loot", value: 600 }),
  item(3, "squad_limit_up_2", 650, ["squad_limit_up_1"], { kind: "squad_limit", limit: 3 }),
  item(3, "income_up_1", 800, ["squads_4"], { kind: "tuning", key: "loot_per_tick", value: 50 }),
  item(3, "squad_limit_up_3", 1000, ["squad_limit_up_2"], { kind: "squad_limit", limit: 4 }),
  item(3, "start_loot_up_2", 1200, ["start_loot_up_1"], {
    kind: "tuning",
    key: "start_loot",
    value: 1000,
  }),
  item(3, "squad_limit_up_4", 1400, ["squad_limit_up_3"], { kind: "squad_limit", limit: 5 }),
  item(3, "income_up_2", 1600, ["income_up_1"], {
    kind: "tuning",
    key: "loot_per_tick",
    value: 100,
  }),

  // Stage 4: jobs (#146). Stage 5: abilities and second slot (#147).
  ...jobItems,
  ...upperJobItems,
  ...abilityItems,
  // Stages describe branch depth rather than mandatory global purchase order.
  // The costs (including stage-6 growth) are trial values.
  ...lineageSlotItems,
  // Retired global waiting item: preserve its ID and rejection, not a migration.
  item(5, "ability_slots_2", 6000, ids(jobItems), { kind: "ability_slots", slots: 2 }),

  // Stage 6: individual job, ability and technique growth (#486).
  ...growthChartItems(true),

  // Stage 7: independent goddess branch, reached from the common trunk (#319).
  ...goddessChartItems(true),
];

// The historical chart is frozen. Rebuild only ordinary growth rows so
// its longer lines do not add or reprice purchases in the old V2/V5 tables.
const NORMAL_CHART: Chart = [
  ...LEGACY_V5_CHART.filter(
    (row) =>
      row.id !== "ability_slots_2" &&
      !Object.hasOwn(RETIRED_MP_REFUNDS, row.id) &&
      ![
        "job_level",
        "ability_level",
        "ultimate_level",
        "goddess",
        "goddess_level",
        "goddess_rank",
      ].includes(row.effect.kind),
  ).map((row) =>
    normalPacing({
      ...row,
      requires: row.requires.filter((id) => !Object.hasOwn(RETIRED_MP_REFUNDS, id)),
    }),
  ),
  ...growthChartItems(),
  ...goddessChartItems(),
];

export function defaultChart(): Chart {
  return NORMAL_CHART;
}

/** Historical trial chart, not the current purchase chart. */
export function legacyChartV5(): Chart {
  return LEGACY_V5_CHART;
}

/** Historical schema-2 ownership and prefix order. Not a purchase chart.
 * The only changed prerequisites are the additional rank requirements.
 */
export function legacyChartV2(): Chart {
  return Object.entries(V2_REQUIREMENTS).map(([id, requires]) => {
    const it = LEGACY_V5_CHART.find((row) => row.id === id);
    if (it === undefined) throw new Error(`core: historic chart item "${id}" is unavailable`);
    return { ...it, requires };
  });
}

/** Whether a run can take the item's effect today; false while its content is undecided. */
export function isAvailable(it: ChartItem): boolean {
  return !WAITING_EFFECTS.includes(it.effect.kind);
}
