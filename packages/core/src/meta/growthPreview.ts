import { resolveJobGrowth } from "../job-growth.js";
import { resolveAbilityGrowth } from "../ability-growth.js";
import { resolveUltimateGrowth } from "../ultimateGrowth.js";
import { tables } from "../params.js";
import type { Effect } from "../content/index.js";
import { growthChartItems } from "./chart.js";
import { normalJobHasUltimate, openRange } from "./plan.js";
import type { Profile } from "./profile.js";

export type GrowthKind = "job_level" | "ability_level" | "ultimate_level";
export interface GrowthChoice {
  readonly kind: GrowthKind;
  readonly id: string;
  readonly level: number;
  readonly cap: number;
}
type DefinedEffect = Pick<Effect, "kind" | "amount" | "radius">;
interface Stat {
  readonly hp: number;
  readonly attack: number;
}
export type GrowthPreview =
  | { readonly kind: "job_level"; readonly before: Stat; readonly after: Stat }
  | {
      readonly kind: "ability_level";
      readonly before: readonly DefinedEffect[];
      readonly after: readonly DefinedEffect[];
      readonly tpCapBefore: number;
      readonly tpCapAfter: number;
    }
  | { readonly kind: "ultimate_level"; readonly before: number; readonly after: number };

function rangeOf(profile: Profile) {
  const r = openRange(profile);
  if (!r.ok) throw new RangeError("core: invalid profile growth preview");
  return r.value;
}

/** Acquired items only, in the canonical content order. No all-branch purchase requirement. */
export function growthChoices(profile: Profile): readonly GrowthChoice[] {
  const range = rangeOf(profile);
  const rows = growthChartItems();
  function choice(kind: GrowthKind, id: string, level: number): GrowthChoice {
    const cap = rows.filter((r) => r.id.startsWith(`${kind}_${id}_`)).length;
    return { kind, id, level, cap };
  }
  return [
    ...range.jobs.map((id) => choice("job_level", id, range.jobLevels[id] ?? 0)),
    ...range.abilities.map((id) => choice("ability_level", id, range.abilityLevels[id] ?? 0)),
    ...range.jobs
      .filter(normalJobHasUltimate)
      .map((id) => choice("ultimate_level", id, range.ultimateLevels[id] ?? 0)),
  ];
}

/** Next definition values even if the common gate or MP is still missing.
 * This never grants ownership or promises realized combat utility. */
export function growthPreview(
  profile: Profile,
  kind: GrowthKind,
  id: string,
): GrowthPreview | undefined {
  const range = rangeOf(profile);
  const selected = growthChoices(profile).find((c) => c.kind === kind && c.id === id);
  if (selected === undefined || selected.level >= selected.cap) return undefined;
  const next = selected.level + 1;
  if (kind === "job_level") {
    const before = resolveJobGrowth(tables.jobs, range.jobs, range.jobLevels, "normal");
    const after = resolveJobGrowth(
      tables.jobs,
      range.jobs,
      { ...range.jobLevels, [id]: next },
      "normal",
    );
    const i = tables.jobs.findIndex((job) => job.name === id);
    if (!before.ok || !after.ok) throw new RangeError("core: invalid job growth preview");
    return { kind, before: before.baseStats[i]!, after: after.baseStats[i]! };
  }
  if (kind === "ability_level") {
    const before = resolveAbilityGrowth(
      tables.abilities,
      range.abilities,
      range.abilityLevels,
      "normal",
    );
    const after = resolveAbilityGrowth(
      tables.abilities,
      range.abilities,
      {
        ...range.abilityLevels,
        [id]: next,
      },
      "normal",
    );
    const i = tables.abilities.findIndex((ability) => ability.name === id);
    if (!before.ok || !after.ok) throw new RangeError("core: invalid ability growth preview");
    const oldRow = before.abilities[i]!;
    const newRow = after.abilities[i]!;
    const effects = (entries: readonly Effect[]) =>
      entries.map(({ kind, amount, radius }) => ({ kind, amount, radius }));
    return {
      kind,
      before: effects(oldRow.effectsByTpLevel[0]!),
      after: effects(newRow.effectsByTpLevel[0]!),
      tpCapBefore: oldRow.tpCap,
      tpCapAfter: newRow.tpCap,
    };
  }
  const before = resolveUltimateGrowth({ [id]: selected.level }, range.jobs, [id], "normal");
  const after = resolveUltimateGrowth({ [id]: next }, range.jobs, [id], "normal");
  if (before.errors.length > 0 || after.errors.length > 0)
    throw new RangeError("core: invalid technique growth preview");
  return { kind, before: before.definitions.get(id)!.pct, after: after.definitions.get(id)!.pct };
}
