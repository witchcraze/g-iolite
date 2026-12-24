import type { ContentSet, Job } from "@g-iolite/core/content";
import type { JobPresentation } from "../../src/presentationRows.js";

// Test-only row templates. The longer range and faster walk also change the
// global-table bounds of the old rules (#391); the row lives in an isolated tier.
// No effect, condition, drawing function, command or gameplay rule is added.
export const EXTRA_JOB: Job = {
  name: "fixture_bow",
  tier: 1, // Bronze
  tag: 2, // Archer
  hp: 620,
  attack: 71,
  range: 250,
  interval: 10,
  speed: 25,
  effects: [],
};

export const EXTRA_JOB_PRESENTATION: JobPresentation = {
  id: EXTRA_JOB.name,
  label: "検証用の弓職",
  mark: "bow",
  rankMarks: 0,
  color: 0x123456,
  icon: "archer",
  attack: "ranged",
};

/** Give the test row its own comparison group, even as production tiers grow.
 * Same-tier upgrades are tested separately with small synthetic groups.
 */
export function extraRows(content: Pick<ContentSet, "jobs">): {
  readonly job: Job;
  readonly presentation: JobPresentation;
} {
  const used = new Set(content.jobs.map((job) => job.tier));
  let tier = 1;
  while (used.has(tier)) tier++;
  return {
    job: { ...EXTRA_JOB, tier },
    presentation: { ...EXTRA_JOB_PRESENTATION, rankMarks: Math.min(3, tier - 1) },
  };
}
