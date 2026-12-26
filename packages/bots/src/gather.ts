import type { Command, View } from "@g-iolite/core";
import {
  buyCheapest,
  canRecruit,
  commandsLeft,
  hasPurchasingEconomy,
  recruit,
  upgrade,
  type Bot,
  type Purchase,
} from "./types.js";

/**
 * Gather is the "always gather" bot (常に集結, prototype-spec §6.1).
 * Never moves squads; buys the cheaper of recruiting into squad 1 and
 * upgrading squad 1 (recruiting on a tie).
 */
export function createGather(): Bot {
  return {
    act(v: View): Command[] {
      if (!hasPurchasingEconomy(v)) return [];
      const c = buyCheapest(v, commandsLeft(v), [recruit(v, 1), upgrade(v, 1)]);
      return c !== undefined ? [c] : [];
    },
  };
}

/**
 * GatherMix is a state-blind defending-alone bot that mixes jobs across all
 * squads in the run setup (Issue #22 owner decision #2). A mixed evaluation
 * leaves goddess-owned squads out of its purchase candidates (#405).
 */
export function createGatherMix(excludedSquads: readonly number[] = []): Bot {
  const excluded = [...excludedSquads];
  return {
    act(v: View): Command[] {
      if (!hasPurchasingEconomy(v)) return [];
      // The setup has 1..MAX_SQUADS squads (#121); a squad at the per-squad
      // limit is skipped so a free one gets the recruit.
      let bestSquad = 0;
      for (let q = 1; q <= v.squads.length; q++) {
        if (
          !excluded.includes(q) &&
          canRecruit(v, q) &&
          (bestSquad === 0 || v.squads[q - 1]!.members < v.squads[bestSquad - 1]!.members)
        ) {
          bestSquad = q;
        }
      }
      const cands: Purchase[] = bestSquad > 0 ? [recruit(v, bestSquad)] : [];
      for (let q = 1; q <= v.squads.length; q++) {
        if (!excluded.includes(q) && v.squads[q - 1]!.members > 0) {
          cands.push(upgrade(v, q));
        }
      }
      const c = buyCheapest(v, commandsLeft(v), cands);
      return c !== undefined ? [c] : [];
    },
  };
}
