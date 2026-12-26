// Pure content ownership metadata shared by the historical unlock chart and
// the normal lineage-passive ability projection. No profile or chart imports.
import { defaultContent } from "./default.js";

type LineageRank = 0 | 1 | 2;

interface LineageAbility {
  readonly name: string;
  readonly rank: LineageRank;
}

interface JobLineage {
  readonly jobs: readonly [string, string, string];
  readonly starter: boolean;
  /** Preserve the historical acquisition/display order separately from rank. */
  readonly abilities: readonly [
    LineageAbility,
    LineageAbility,
    LineageAbility,
    ...LineageAbility[],
  ];
}

const LINEAGES: readonly JobLineage[] = [
  {
    jobs: ["warrior", "knight", "paladin"],
    starter: true,
    abilities: [
      { name: "brace", rank: 0 },
      { name: "charge", rank: 2 },
      { name: "taunt", rank: 1 },
    ],
  },
  {
    jobs: ["archer", "ranger", "bowmaster"],
    starter: false,
    abilities: [
      { name: "snipe", rank: 0 },
      { name: "pin", rank: 1 },
      { name: "high_ground", rank: 2 },
    ],
  },
  {
    jobs: ["mage", "sorcerer", "archmage"],
    starter: false,
    abilities: [
      { name: "fireball", rank: 0 },
      { name: "burst", rank: 2 },
      { name: "quick_cast", rank: 1 },
    ],
  },
  {
    jobs: ["priest", "bishop", "saint"],
    starter: false,
    abilities: [
      { name: "blessing", rank: 0 },
      { name: "heal", rank: 1 },
      { name: "retreat", rank: 2 },
    ],
  },
];

/** Historical first/rest chart shape; keep old presets and purchase ordering. */
export interface JobBranch {
  readonly job: string;
  readonly starter: boolean;
  readonly upper: readonly [string, string];
  readonly first: string;
  readonly rest: readonly [string, string];
}

export const JOB_BRANCHES: readonly JobBranch[] = LINEAGES.map(({ jobs, starter, abilities }) => ({
  job: jobs[0],
  starter,
  upper: [jobs[1], jobs[2]],
  first: abilities[0].name,
  rest: [abilities[1].name, abilities[2].name],
}));

/** Ordered job IDs by acquisition lineage, from basic to highest. */
export function jobLineages(): readonly (readonly string[])[] {
  return LINEAGES.map(({ jobs }) => [...jobs]);
}

/** The job whose branch opens an ability, or undefined if unknown. */
export function abilityOwner(ability: string): string | undefined {
  return LINEAGES.find(({ abilities }) => abilities.some((row) => row.name === ability))?.jobs[0];
}

/** The job rank required to purchase or use a lineage-passive ability. The
 * historical equipment mode continues allowing cross-lineage picks. */
export function abilityRankJob(ability: string): string | undefined {
  for (const lineage of LINEAGES) {
    const row = lineage.abilities.find(({ name }) => name === ability);
    if (row !== undefined) return lineage.jobs[row.rank];
  }
  return undefined;
}

export interface LineageAbilityAssignment {
  readonly job: string;
  readonly ability: string;
}

/** All acquired, same-lineage abilities of the job's rank or below, in content
 * table order (not purchase or display order). Never consult slot purchases.
 * Locked jobs and unowned abilities produce no row. Input shape/ownership and
 * exact row completeness are validated by the caller's Setup boundary.
 */
export function lineageAbilityRows(
  unlockedJobs: readonly string[],
  ownedAbilities: readonly string[],
): readonly LineageAbilityAssignment[] {
  const content = defaultContent();
  const rows: LineageAbilityAssignment[] = [];
  for (const { name: job } of content.jobs) {
    if (!unlockedJobs.includes(job)) continue;
    const lineage = LINEAGES.find(({ jobs }) => jobs.includes(job));
    if (lineage === undefined) continue;
    const jobRank = lineage.jobs.indexOf(job);
    for (const { name: ability } of content.abilities) {
      if (!ownedAbilities.includes(ability)) continue;
      const row = lineage.abilities.find(({ name }) => name === ability);
      if (row !== undefined && row.rank <= jobRank) rows.push({ job, ability });
    }
  }
  return rows;
}
