import type { TuningKey } from "../tuning.js";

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
  | { readonly kind: "goddess_rank"; readonly rank: number };

export type ChartEffectKind = ChartEffect["kind"];

/**
 * Effects whose content is undecided or that a run cannot take yet. Items with
 * one of them are listed, so the order of the stages is visible, but cannot be
 * opened. Remove a kind here, and apply it in plan.ts, when its Issue lands:
 *  - ability_slots: legacy global slot purchase; never available. #174 uses
 *    the lineage_ability_slots effect instead (same saved IDs remain invalid).
 *  - job_level, ability_level: what a level raises is undecided (#148, #175)
 *  - goddess_rank: what a rank changes is undecided (#91, #154)
 */
export const WAITING_EFFECTS: readonly ChartEffectKind[] = [
  "ability_slots",
  "job_level",
  "ability_level",
  "goddess_rank",
];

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

/**
 * Job branches of prototype-spec §4.4 ("開放チャートの幹と枝", "アビリティと枠の順"):
 * each lineage opens its Bronze ability, then Silver and Gold abilities when
 * the matching jobs open. Warrior is
 * open from stage 1, so its branch starts directly from the trunk (3 per squad).
 */
export interface JobBranch {
  readonly job: string;
  readonly starter: boolean;
  /** The next two ranks of this lineage, not separate ability branches. */
  readonly upper: readonly [string, string];
  readonly first: string;
  readonly rest: readonly [string, string];
}

export const JOB_BRANCHES: readonly JobBranch[] = [
  {
    job: "warrior",
    starter: true,
    upper: ["knight", "paladin"],
    first: "brace",
    rest: ["charge", "taunt"],
  },
  {
    job: "archer",
    starter: false,
    upper: ["ranger", "bowmaster"],
    first: "snipe",
    rest: ["pin", "high_ground"],
  },
  {
    job: "mage",
    starter: false,
    upper: ["sorcerer", "archmage"],
    first: "fireball",
    rest: ["burst", "quick_cast"],
  },
  {
    job: "priest",
    starter: false,
    upper: ["bishop", "saint"],
    first: "blessing",
    rest: ["heal", "retreat"],
  },
];

/** The job whose branch opens `ability`, or undefined if unknown. */
export function abilityOwner(ability: string): string | undefined {
  for (const branch of JOB_BRANCHES) {
    if (branch.first === ability || branch.rest.includes(ability)) {
      return branch.job;
    }
  }
  return undefined;
}

/** Every ability on `job`'s branch, in chart order (first ability, then the rest). */
export function jobBranchAbilities(job: string): readonly string[] {
  const branch = JOB_BRANCHES.find((b) => b.job === job);
  return branch === undefined ? [] : [branch.first, ...branch.rest];
}

/** The job rank required to purchase an ability, not an equipment restriction.
 * Keep the lineage's original display/trial equipment ordering separately.
 */
export function abilityRankJob(ability: string): string | undefined {
  const silver = ["taunt", "pin", "quick_cast", "heal"];
  for (const branch of JOB_BRANCHES) {
    if (branch.first === ability) return branch.job;
    if (branch.rest.includes(ability)) return branch.upper[silver.includes(ability) ? 0 : 1];
  }
  return undefined;
}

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

const jobLevelItems: Chart = JOB_BRANCHES.map((b) =>
  item(
    6,
    `job_level_${b.job}_1`,
    5500,
    [b.first, ...b.rest].map((ability) => `ability_${ability}`),
    { kind: "job_level", job: b.job, level: 1 },
  ),
);

const abilityLevelItems: Chart = JOB_BRANCHES.flatMap((b) =>
  [b.first, ...b.rest].map((ability) =>
    item(
      6,
      `ability_level_${ability}_1`,
      abilityRankJob(ability) === b.upper[1] ? 5500 : 3500,
      [`ability_${ability}`],
      {
        kind: "ability_level",
        ability,
        level: 1,
      },
    ),
  ),
);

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
const DEFAULT_CHART: Chart = [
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
  // The costs (including the unavailable stage-6 items) are trial values.
  ...lineageSlotItems,
  // Retired global waiting item: preserve its ID and rejection, not a migration.
  item(5, "ability_slots_2", 6000, ids(jobItems), { kind: "ability_slots", slots: 2 }),

  // Stage 6: levels of jobs and abilities (#148).
  ...jobLevelItems,
  ...abilityLevelItems,

  // Stage 7: rank of the goddess, above the apprentice (rank 1) (#91).
  // Goddess unlocks join these requirements in #319.
  item(7, "goddess_rank_2", 8000, ids(jobLevelItems), { kind: "goddess_rank", rank: 2 }),
];

export function defaultChart(): Chart {
  return DEFAULT_CHART;
}

/** Historical schema-2 ownership and prefix order. Not a purchase chart.
 * The only changed prerequisites are the additional rank requirements.
 */
export function legacyChartV2(): Chart {
  const upper = new Set(upperJobItems.map((it) => it.id));
  const firstUpper = DEFAULT_CHART.findIndex((it) => upper.has(it.id));
  const lastAbility = DEFAULT_CHART.findIndex((it) => it.id === "ability_retreat");
  const oldAbilityItems = abilityItems.map((it) => ({
    ...it,
    price: abilityRankRequirement(it.id) === undefined ? it.price : 2600,
    requires: it.requires.filter((need) => need !== abilityRankRequirement(it.id)),
  }));
  return [
    ...DEFAULT_CHART.slice(0, firstUpper),
    ...oldAbilityItems,
    ...upperJobItems,
    ...DEFAULT_CHART.slice(lastAbility + 1),
  ];
}

/** Whether a run can take the item's effect today; false while its content is undecided. */
export function isAvailable(it: ChartItem): boolean {
  return !WAITING_EFFECTS.includes(it.effect.kind);
}
