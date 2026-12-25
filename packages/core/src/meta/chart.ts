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
  | { readonly kind: "job_level"; readonly job: string; readonly level: number }
  | { readonly kind: "ability_level"; readonly ability: string; readonly level: number }
  | { readonly kind: "goddess_rank"; readonly rank: number };

export type ChartEffectKind = ChartEffect["kind"];

/**
 * Effects whose content is undecided or that a run cannot take yet. Items with
 * one of them are listed, so the order of the stages is visible, but cannot be
 * opened. Remove a kind here, and apply it in plan.ts, when its Issue lands:
 *  - ability_slots: the setup holds one ability per job (#147, #184)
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
 * each job opens its first ability, then the other two in any order. Warrior is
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

const abilityItems: Chart = JOB_BRANCHES.flatMap((b) => {
  const firstId = `ability_${b.first}`;
  const firstReq = b.starter ? TRUNK_SPLIT : `job_${b.job}`;
  return [
    item(5, firstId, 2000, [firstReq], { kind: "ability", ability: b.first }),
    ...b.rest.map((ability) =>
      item(5, `ability_${ability}`, 2600, [firstId], { kind: "ability", ability }),
    ),
  ];
});

const jobLevelItems: Chart = JOB_BRANCHES.map((b) =>
  item(
    6,
    `job_level_${b.job}_1`,
    4000,
    [b.first, ...b.rest].map((ability) => `ability_${ability}`),
    { kind: "job_level", job: b.job, level: 1 },
  ),
);

const abilityLevelItems: Chart = JOB_BRANCHES.flatMap((b) =>
  [b.first, ...b.rest].map((ability) =>
    item(6, `ability_level_${ability}_1`, 3500, [`ability_${ability}`], {
      kind: "ability_level",
      ability,
      level: 1,
    }),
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
  ...abilityItems,
  // Append after the former available items: their setupUpTo prefixes and
  // saved IDs keep their old meaning. Stages describe branch depth rather
  // than a mandatory global purchase order. The costs are trial values.
  ...upperJobItems,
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

/** Whether a run can take the item's effect today; false while its content is undecided. */
export function isAvailable(it: ChartItem): boolean {
  return !WAITING_EFFECTS.includes(it.effect.kind);
}
