// The unlock chart outside a run (0002 §2, §4.3). The simulation never imports
// this folder (eslint.config.mjs); the public entry is "@g-iolite/core/meta".
export {
  WAITING_EFFECTS,
  GROWTH_GATE_REQUIRES,
  growthChartItems,
  abilityRankJob,
  jobLineages,
  defaultChart,
  legacyChartV5,
  isAvailable,
  type Chart,
  type ChartEffect,
  type ChartEffectKind,
  type ChartItem,
} from "./chart.js";
export { checkChart } from "./check.js";
export {
  firstFormation,
  normalJobHasUltimate,
  openRange,
  planRun,
  planNormalRun,
  setupUpTo,
  stage4JobSetup,
  stage5AbilitySetup,
  type Formation,
  type OpenRange,
  type RunPlan,
} from "./plan.js";
export {
  MetaReason,
  applyRunResult,
  checkProfile,
  newProfile,
  openItem,
  starsForRun,
  type MetaError,
  type MetaReasonValue,
  type MetaResult,
  type Profile,
  type RunStars,
  type ScoredResult,
} from "./profile.js";
export {
  PROFILE_SCHEMA_VERSION,
  readProfile,
  readLegacyProfileV5,
  writeProfile,
  type ProfileUpgrade,
  type SavedProfile,
} from "./save.js";

export {
  INITIAL_GODDESS_ID,
  GODDESS_GROWTH_AXES,
  MAX_GODDESS_GROWTH_LEVEL,
  goddessIdentities,
  type GoddessId,
  type GoddessIdentity,
  type GoddessTier,
  type GoddessGrowthAxis,
} from "../content/goddessCatalog.js";
export type { GoddessEntitlement } from "./plan.js";

export { validV4Ownership, validV5Ownership } from "./legacy.js";

export {
  growthChoices,
  growthPreview,
  type GrowthKind,
  type GrowthChoice,
  type GrowthPreview,
} from "./growthPreview.js";
