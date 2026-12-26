import { Tag, type Job } from "./content/index.js";
import { NORMAL_JOB_GROWTH_MAX_LEVEL, type GrowthRules } from "./growthRules.js";

/** Trial values only (#175): no chart purchase or production price is enabled. */
export const JOB_GROWTH_MAX_LEVEL = 3;
export const JOB_GROWTH_PERCENT_PER_LEVEL = 5;

// The content rows already use exactly one of these role tags for each
// lineage. Do not import the meta chart or create another job-name table.
const FAMILY_TAGS: readonly number[] = [Tag.Warrior, Tag.Archer, Tag.Mage, Tag.Priest];

interface JobBaseStats {
  readonly hp: number;
  readonly attack: number;
}

export type JobGrowthResult =
  | {
      readonly ok: true;
      /** Absolute purchased levels, in content-table order (including zero). */
      readonly levels: readonly number[];
      /** Sum of purchased levels in the job's lineage, in content-table order. */
      readonly lineageLevels: readonly number[];
      /** Effective, not compounded, base stats; apply the normal run growth afterwards. */
      readonly baseStats: readonly JobBaseStats[];
    }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * Resolve optional job-ID levels once from the pristine content rows and
 * validated unlocked job IDs. No profile/chart access. No caller-supplied
 * multiplier or previously improved base value is accepted.
 */
export function resolveJobGrowth(
  jobs: readonly Job[],
  unlockedJobs: readonly string[],
  raw: unknown,
  rules: GrowthRules = "legacy",
): JobGrowthResult {
  const cap = rules === "normal" ? NORMAL_JOB_GROWTH_MAX_LEVEL : JOB_GROWTH_MAX_LEVEL;
  const levels = new Array<number>(jobs.length).fill(0);
  const errors: string[] = [];
  if (raw !== undefined) {
    if (
      typeof raw !== "object" ||
      raw === null ||
      Array.isArray(raw) ||
      (Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null)
    ) {
      return { ok: false, errors: ["job_levels must be an object"] };
    }
    const record = raw as Record<string, unknown>;
    // Independent from order in the serialized input, including diagnostics.
    const names = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of names) {
      const index = jobs.findIndex((job) => job.name === name);
      if (index < 0) {
        errors.push(`job_levels: unknown job "${name}"`);
        continue;
      }
      if (!unlockedJobs.includes(name)) {
        errors.push(`job_levels: job "${name}" is not unlocked`);
        continue;
      }
      const level = record[name];
      if (typeof level !== "number" || !Number.isSafeInteger(level) || level < 0 || level > cap) {
        errors.push(`job_levels: job "${name}" wants an integer from 0 to ${cap}`);
        continue;
      }
      if (level !== 0 && !FAMILY_TAGS.includes(jobs[index]!.tag)) {
        errors.push(`job_levels: job "${name}" has no single supported lineage`);
        continue;
      }
      levels[index] = level;
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const totals = FAMILY_TAGS.map((tag) =>
    jobs.reduce((total, job, i) => total + (job.tag === tag ? levels[i]! : 0), 0),
  );
  const lineageLevels = jobs.map((job) => totals[FAMILY_TAGS.indexOf(job.tag)] ?? 0);
  const baseStats = jobs.map((job, i) => {
    const percent = 100 + lineageLevels[i]! * JOB_GROWTH_PERCENT_PER_LEVEL;
    return {
      hp: Math.trunc((job.hp * percent) / 100),
      attack: Math.trunc((job.attack * percent) / 100),
    };
  });
  return { ok: true, levels, lineageLevels, baseStats };
}
