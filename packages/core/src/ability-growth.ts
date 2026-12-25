import { EffectKind, type Ability, type Effect } from "./content/index.js";

/** #467 comparison inputs only, not normal MP prices or adopted balance. */
export const ABILITY_GROWTH_MAX_MP_LEVEL = 3;
const MP_PERCENT = 5;
const TP_PERCENT = 20;

export interface AbilityGrowthRow {
  readonly tpCap: number;
  /** Index is the TP level. Entries are complete effects, never deltas to reapply. */
  readonly effectsByTpLevel: readonly (readonly Effect[])[];
}

export type AbilityGrowthResult =
  | {
      readonly ok: true;
      /** Absolute MP purchase levels and effective rows, both in content-table order. */
      readonly levels: readonly number[];
      readonly abilities: readonly AbilityGrowthRow[];
    }
  | { readonly ok: false; readonly errors: readonly string[] };

function scaled(base: number, mp: number, tp: number): number {
  return Math.trunc((base * (100 + mp * MP_PERCENT + tp * TP_PERCENT)) / 100);
}

function boundedPoints(base: number, mp: number, tp: number, step: number, cap: number): number {
  // Do not reduce an existing baseline, or introduce immunity/stopping.
  return Math.max(base, Math.min(cap, base + mp + tp * step));
}

/**
 * Resolve one existing effect. Keep condition, tag, and other dimensions intact.
 * QuickCast can round to the old amount or saturate its existing run-stage cap;
 * Heal can be masked by a job's intrinsic maximum. Neither changes aggregation
 * or promises a valuable purchase. These candidates are not ready for sale.
 */
function trialEffect(e: Effect, mp: number, tp: number): Effect | undefined {
  switch (e.kind) {
    case EffectKind.Speed:
    case EffectKind.Range:
    case EffectKind.DamageVsTag:
    case EffectKind.Splash:
    case EffectKind.KillBurst:
    case EffectKind.QuickCast:
    case EffectKind.Heal:
      return { ...e, amount: scaled(e.amount, mp, tp) };
    case EffectKind.Taunt:
      return { ...e, radius: scaled(e.radius, mp, tp) };
    case EffectKind.DamageTaken:
      return { ...e, amount: boundedPoints(e.amount, mp, tp, 4, 75) };
    case EffectKind.SlowOnHit:
      return { ...e, amount: boundedPoints(e.amount, mp, tp, 5, 80) };
    case EffectKind.GuardAura:
      return { ...e, amount: boundedPoints(e.amount, mp, tp, 3, 75) };
    default:
      // A new or malformed kind needs an explicit trial policy. Never treat it
      // as a promising upgrade by guessing the meaning of its fields.
      return undefined;
  }
}

export function resolveAbilityGrowth(
  abilities: readonly Ability[],
  unlockedAbilities: readonly string[],
  raw: unknown,
): AbilityGrowthResult {
  const levels = new Array<number>(abilities.length).fill(0);
  const errors: string[] = [];
  if (raw !== undefined) {
    if (
      typeof raw !== "object" ||
      raw === null ||
      Array.isArray(raw) ||
      (Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null)
    ) {
      return { ok: false, errors: ["ability_levels must be an object"] };
    }
    const record = raw as Record<string, unknown>;
    const names = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of names) {
      const index = abilities.findIndex((ability) => ability.name === name);
      if (index < 0) {
        errors.push(`ability_levels: unknown ability "${name}"`);
        continue;
      }
      if (!unlockedAbilities.includes(name)) {
        errors.push(`ability_levels: ability "${name}" is not unlocked`);
        continue;
      }
      const level = record[name];
      if (
        typeof level !== "number" ||
        !Number.isSafeInteger(level) ||
        level < 0 ||
        level > ABILITY_GROWTH_MAX_MP_LEVEL
      ) {
        errors.push(
          `ability_levels: ability "${name}" wants an integer from 0 to ${ABILITY_GROWTH_MAX_MP_LEVEL}`,
        );
        continue;
      }
      levels[index] = level;
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const resolved: AbilityGrowthRow[] = [];
  for (const [index, ability] of abilities.entries()) {
    const mp = levels[index]!;
    if (mp === 0) {
      resolved.push({ tpCap: 0, effectsByTpLevel: [ability.effects] });
      continue;
    }
    const tpCap = mp + 1;
    const effectsByTpLevel: Effect[][] = [];
    for (let tp = 0; tp <= tpCap; tp++) {
      const effects: Effect[] = [];
      for (const original of ability.effects) {
        const grown = trialEffect(original, mp, tp);
        if (grown === undefined) {
          return {
            ok: false,
            errors: [`ability_levels: ability "${ability.name}" has unsupported effect kind`],
          };
        }
        effects.push(grown);
      }
      effectsByTpLevel.push(effects);
    }
    resolved.push({ tpCap, effectsByTpLevel });
  }
  return { ok: true, levels, abilities: resolved };
}
