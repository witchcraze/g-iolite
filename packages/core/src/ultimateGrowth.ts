import { ultimateForJob, type UltimateDef } from "./ultimate.js";
import { NORMAL_ULTIMATE_GROWTH_MAX_LEVEL, type GrowthRules } from "./growthRules.js";

/** #466 trial values only; normal MP purchase is a separate feature. */
export const ULTIMATE_GROWTH_MAX_LEVEL = 3;
const ULTIMATE_GROWTH_PER_LEVEL_PERCENT = 10;

export interface ResolvedUltimateGrowth {
  /** Effective definitions for enabled and unlocked techniques, sorted by job ID. */
  readonly definitions: ReadonlyMap<string, UltimateDef>;
  readonly errors: readonly string[];
}

/**
 * Resolve per-job relative technique growth once at the Setup boundary. The
 * existing ultimate catalog is the only source of base effects and eligibility.
 * Never compound on a previously resolved definition or change radius/cap/CD.
 * The caller must reject the Setup when errors is nonempty.
 */
export function resolveUltimateGrowth(
  growth: unknown,
  unlockedJobs: readonly string[],
  ultimateJobs: readonly string[],
  rules: GrowthRules = "legacy",
): ResolvedUltimateGrowth {
  const cap = rules === "normal" ? NORMAL_ULTIMATE_GROWTH_MAX_LEVEL : ULTIMATE_GROWTH_MAX_LEVEL;
  const enabled = [...new Set(ultimateJobs)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const definitions = new Map<string, UltimateDef>();
  for (const job of enabled) {
    const base = ultimateForJob(job);
    if (base !== undefined && unlockedJobs.includes(job)) definitions.set(job, base);
  }
  const errors: string[] = [];
  if (growth === undefined) return { definitions, errors };
  if (
    typeof growth !== "object" ||
    growth === null ||
    Array.isArray(growth) ||
    (Object.getPrototypeOf(growth) !== Object.prototype && Object.getPrototypeOf(growth) !== null)
  ) {
    errors.push("ultimate_levels must be an object");
    return { definitions, errors };
  }
  const levels = new Map<string, number>();
  for (const [job, level] of Object.entries(growth).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (ultimateForJob(job) === undefined) {
      errors.push(`ultimate_levels: job "${job}" has no technique`);
    } else if (!unlockedJobs.includes(job)) {
      errors.push(`ultimate_levels: job "${job}" is not unlocked`);
    } else if (!definitions.has(job)) {
      errors.push(`ultimate_levels: job "${job}" technique is not enabled`);
    } else if (
      typeof level !== "number" ||
      !Number.isSafeInteger(level) ||
      level < 0 ||
      level > cap
    ) {
      errors.push(`ultimate_levels: job "${job}" wants an integer from 0 to ${cap}`);
    } else {
      levels.set(job, level);
    }
  }
  if (errors.length > 0) return { definitions, errors };
  for (const [job, base] of definitions) {
    const level = levels.get(job) ?? 0;
    if (level === 0) continue;
    const pct = Math.trunc((base.pct * (100 + ULTIMATE_GROWTH_PER_LEVEL_PERCENT * level)) / 100);
    definitions.set(job, { ...base, pct });
  }
  return { definitions, errors };
}
