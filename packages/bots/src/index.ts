import { squadCount, type Setup, type U64 } from "@g-iolite/core";
import {
  createFixed,
  defaultFixedScript,
  type FixedScript,
  type ScriptBuy,
  type ScriptMove,
} from "./fixed.js";
import { createGather, createGatherMix } from "./gather.js";
import {
  APPRENTICE_GODDESS,
  DEFAULT_GODDESS,
  createGoddess,
  createUltimateGoddess,
  goddessSeeds,
  withGoddesses,
  type GoddessParams,
  type GoddessSeat,
} from "./goddess.js";
import { createRaid } from "./raid.js";
import {
  DEFAULT_REACTIVE,
  REACT_MIN_TICKS,
  createReactive,
  createReactiveOpts,
  type ReactiveOpts,
  type ReactiveParams,
} from "./reactive.js";
import { createHoldRoads } from "./roads.js";
import { createSkilledHuman } from "./skilledHuman.js";
import {
  BOT_KINDS,
  BotKind,
  ERR_PAIR_KIND,
  ERR_UNKNOWN_KIND,
  GODDESS_KINDS,
  PAIR_KINDS,
  PLACE_KINDS,
  RAID_KINDS,
  type Bot,
  type BotKindValue,
} from "./types.js";

import { requireUltimateTrial, ultimateTrial, withUltimatePolicy } from "./ultimate.js";

/**
 * createBot builds a bot of the given kind for one run from the run setup
 * (docs/architecture/0002 §3.1). seed is the bot's own seed, derived
 * separately from the run seed, which a bot never receives (rule 02 §1).
 */
export function createBot(
  kind: BotKindValue | (string & {}),
  setup: Setup,
  seed: U64 | number | bigint | string,
): Bot {
  const trial = ultimateTrial(kind);
  if (trial !== undefined) {
    requireUltimateTrial(setup);
    if (trial.base === BotKind.Reactive) {
      return withUltimatePolicy(createReactive(seed), [1, 2], trial.policy, REACT_MIN_TICKS);
    }
    if (trial.base === BotKind.SkilledHuman) {
      return withUltimatePolicy(
        createSkilledHuman(seed),
        setup.squad_jobs.map((_, i) => i + 1),
        trial.policy,
        REACT_MIN_TICKS,
      );
    }
    if (trial.base === BotKind.Goddess) {
      return createUltimateGoddess(seed, DEFAULT_GODDESS, trial.policy);
    }
    throw new Error(`${ERR_PAIR_KIND}: ${kind}`);
  }
  switch (kind) {
    case BotKind.Gather:
      return createGather();
    case BotKind.GatherMix:
      return createGatherMix();
    case BotKind.Fixed:
      return createFixed(defaultFixedScript());
    case BotKind.Reactive:
      return createReactive(seed);
    case BotKind.ReactiveFull:
      return createReactiveOpts(seed, { noDelay: true });
    case BotKind.ReactiveNoNest:
      return createReactiveOpts(seed, { noNest: true });
    case BotKind.Goddess:
      return createGoddess(seed);
    case BotKind.CompositionGoddess:
      if (setup.nest_composition !== true) {
        throw new RangeError("bots: composition_goddess requires nest_composition trial");
      }
      return createGoddess(seed, { ...DEFAULT_GODDESS, compositionJudgment: true });
    case BotKind.ApprenticeGoddess:
      return createGoddess(seed, APPRENTICE_GODDESS);
    case BotKind.RaidOnce:
      return createRaid(1);
    case BotKind.RaidAlways:
      return createRaid(Infinity);
    case BotKind.HoldRoads:
      return createHoldRoads();
    case BotKind.SkilledHuman:
      return createSkilledHuman(seed);
    case BotKind.GatherMixGoddess:
    case BotKind.GoddessAll:
    case BotKind.SkilledMix:
    case BotKind.ApprenticeAll:
      throw new Error(`${ERR_PAIR_KIND}: ${kind}`);
    default:
      throw new Error(`${ERR_UNKNOWN_KIND}: ${kind}`);
  }
}

/** Give the person only its own purchase candidates, then retain the pairing's
 * command-ownership filter as the boundary for every returned command (#405).
 */
function gatherMixWithGoddesses(seats: readonly GoddessSeat[], ultimate = false): Bot {
  return withGoddesses(createGatherMix(seats.map((seat) => seat.squad)), seats, ultimate);
}

/**
 * createRunBot builds what plays one batch run: a single bot (createBot) or a
 * judge pairing from PAIR_KINDS, which switches the goddess on for some
 * squads (#92, #107). The run starts with squad 1 only, so a goddess there
 * has adventurers from the first tick.
 * - gather_mix_goddess: goddess on for squad 1, the person ("always gather
 *   and mix") runs squads 2-4.
 * - goddess_all: goddess on for every squad, no person.
 * - apprentice_all: the apprentice goddess (#153) on for every squad, no
 *   person, as goddess_all.
 * - skilled_mix: the 4-squad skilled player the goddess is judged against
 *   (#91, #107). No goddess: the person holds the guild with squads 2-4 like
 *   "always gather and mix" and attacks with squad 1 using the reactive bot's
 *   raid judgment, reacting in 1-2 s and buying whenever it can. The reactive
 *   bot itself, which uses squads 1-2 only, stays as the M1 judge's player.
 */
export function createRunBot(
  kind: BotKindValue | (string & {}),
  setup: Setup,
  seed: U64 | number | bigint | string,
): Bot {
  const trial = ultimateTrial(kind);
  if (trial !== undefined) {
    requireUltimateTrial(setup);
    if (trial.base === BotKind.GatherMixGoddess) {
      return gatherMixWithGoddesses(
        [
          {
            bot: createUltimateGoddess(seed, { ...DEFAULT_GODDESS, squad: 1 }, trial.policy),
            squad: 1,
          },
        ],
        true,
      );
    }
    if (trial.base === BotKind.GoddessAll) {
      const n = squadCount(setup);
      const seeds = goddessSeeds(seed, n);
      const seats: GoddessSeat[] = [];
      for (let q = 1; q <= n; q++) {
        seats.push({
          bot: createUltimateGoddess(seeds[q - 1]!, { ...DEFAULT_GODDESS, squad: q }, trial.policy),
          squad: q,
        });
      }
      return withGoddesses(null, seats, true);
    }
    return createBot(kind, setup, seed);
  }
  if (kind === BotKind.GatherMixGoddess) {
    return gatherMixWithGoddesses([
      { bot: createGoddess(seed, { ...DEFAULT_GODDESS, squad: 1 }), squad: 1 },
    ]);
  }
  if (kind === BotKind.GoddessAll || kind === BotKind.ApprenticeAll) {
    // One goddess per squad in the setup (#121). goddessSeeds draws in
    // order, so the first squads' seeds do not depend on the count.
    const params = kind === BotKind.GoddessAll ? DEFAULT_GODDESS : APPRENTICE_GODDESS;
    const n = squadCount(setup);
    const seeds = goddessSeeds(seed, n);
    const seats: GoddessSeat[] = [];
    for (let q = 1; q <= n; q++) {
      seats.push({ bot: createGoddess(seeds[q - 1]!, { ...params, squad: q }), squad: q });
    }
    return withGoddesses(null, seats);
  }
  if (kind === BotKind.SkilledMix) {
    const raider: GoddessParams = {
      ...DEFAULT_GODDESS,
      squad: 1,
      buyIntervalSeconds: 0,
      buyReservePct: 100,
      reactMinSeconds: 1,
      reactMaxSeconds: 2,
    };
    return gatherMixWithGoddesses([{ bot: createGoddess(seed, raider), squad: raider.squad }]);
  }
  return createBot(kind, setup, seed);
}

export {
  APPRENTICE_GODDESS,
  BOT_KINDS,
  BotKind,
  DEFAULT_GODDESS,
  DEFAULT_REACTIVE,
  ERR_PAIR_KIND,
  ERR_UNKNOWN_KIND,
  GODDESS_KINDS,
  PAIR_KINDS,
  PLACE_KINDS,
  RAID_KINDS,
  createFixed,
  createGather,
  createGatherMix,
  createGoddess,
  createUltimateGoddess,
  createHoldRoads,
  createSkilledHuman,
  createRaid,
  createReactive,
  createReactiveOpts,
  defaultFixedScript,
  goddessSeeds,
  withGoddesses,
  type Bot,
  type BotKindValue,
  type FixedScript,
  type GoddessParams,
  type GoddessSeat,
  type ReactiveOpts,
  type ReactiveParams,
  type ScriptBuy,
  type ScriptMove,
};

export {
  appendBotUltimate,
  requireUltimateTrial,
  ultimateTrial,
  withUltimatePolicy,
  type UltimatePolicy,
} from "./ultimate.js";

export type {
  GoddessDecision,
  GoddessPhase,
  GoddessPurpose,
  GoddessTraceSink,
} from "./goddessTrace.js";

export {
  SharedGoddessPlanner,
  createProfiledGoddess,
  type GoddessProfile,
  type SharedGoddessSeat,
  type SharedGoddessPlan,
} from "./sharedGoddess.js";
export type { BudgetedBot, GoddessBudget } from "./types.js";

export {
  GODDESS_ROSTER_VERSION,
  MAX_GODDESS_GROWTH_LEVEL,
  goddessRoster,
  resolveRosterGoddess,
  type GoddessTier,
  type GoddessRole,
  type GoddessGrowthLevels,
  type GoddessRosterEntry,
  type ResolvedRosterGoddess,
} from "./goddessRoster.js";
