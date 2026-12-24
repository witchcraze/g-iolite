import type { Job } from "@g-iolite/core/content";
import type { JobPresentation } from "../../src/presentationRows.js";

// Test-only rows. A modest trade-off against archer, not a strict upgrade.
// No effect, condition, drawing function, command or gameplay rule is added.
export const EXTRA_JOB: Job = {
  name: "fixture_bow",
  tier: 1, // Bronze
  tag: 2, // Archer
  hp: 620,
  attack: 71,
  range: 150,
  interval: 10,
  speed: 15,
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
