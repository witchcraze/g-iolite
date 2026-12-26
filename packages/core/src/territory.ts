import type { Vec } from "./command.js";
import { within } from "./num.js";

/** One provisional debug-only candidate, not final balance. */
export const TERRITORY_RADIUS = 1600;
export const TERRITORY_HP = 400;

export interface TerritoryLamp {
  readonly id: number;
  readonly pos: Vec;
  readonly activeAt: number;
  hp: number;
  readonly maxHP: number;
}

export function territoryRadius(lamp: TerritoryLamp): number {
  return Math.trunc((TERRITORY_RADIUS * lamp.hp) / lamp.maxHP);
}

/** Count only extant conquest lights; a killed nest's light begins next tick. */
export function territoryPower(lamps: readonly TerritoryLamp[], pos: Vec, tick: number): number {
  let count = 0;
  for (const lamp of lamps) {
    if (lamp.hp > 0 && tick >= lamp.activeAt) {
      const radius = territoryRadius(lamp);
      if (radius > 0 && within(pos, lamp.pos, radius) && ++count === 3) break;
    }
  }
  return 2 + count; // in halves: 1, 1.5, 2, 2.5
}

/** Integer ratio without overflowing intermediates, preserving legacy values at ratio 1. */
export function territoryScale(amount: number, num: number, den: number): number {
  if (num === den) return amount;
  const q = Math.trunc(amount / den);
  const r = amount % den;
  const fraction = Math.trunc((r * num) / den);
  if (q > Math.trunc((Number.MAX_SAFE_INTEGER - fraction) / num)) return Number.MAX_SAFE_INTEGER;
  return q * num + fraction;
}
