import { SQUAD_COUNT, type Command, type View } from "@g-iolite/core";
import { buyCheapest, commandsLeft, recruit, upgrade, type Bot, type Purchase } from "./types.js";

/**
 * Gather is the "always gather" bot (常に集結, prototype-spec §6.1).
 * Never moves squads; buys the cheaper of recruiting into squad 1 and
 * upgrading squad 1 (recruiting on a tie).
 */
export function createGather(): Bot {
  return {
    act(v: View): Command[] {
      const c = buyCheapest(v, commandsLeft(v), [recruit(v, 1), upgrade(v, 1)]);
      return c !== undefined ? [c] : [];
    },
  };
}

/**
 * GatherMix is a state-blind defending-alone bot that mixes jobs across all
 * squads in the run setup (Issue #22 owner decision #2).
 */
export function createGatherMix(): Bot {
  return {
    act(v: View): Command[] {
      let bestSquad = 1;
      for (let q = 2; q <= SQUAD_COUNT; q++) {
        if (v.squads[q - 1]!.members < v.squads[bestSquad - 1]!.members) {
          bestSquad = q;
        }
      }
      const cands: Purchase[] = [recruit(v, bestSquad)];
      for (let q = 1; q <= SQUAD_COUNT; q++) {
        if (v.squads[q - 1]!.members > 0) {
          cands.push(upgrade(v, q));
        }
      }
      const c = buyCheapest(v, commandsLeft(v), cands);
      return c !== undefined ? [c] : [];
    },
  };
}
