import type { Setup, U64 } from "@g-iolite/core";
import {
  createFixed,
  defaultFixedScript,
  type FixedScript,
  type ScriptBuy,
  type ScriptMove,
} from "./fixed.js";
import { createGather, createGatherMix } from "./gather.js";
import { DEFAULT_GODDESS, createGoddess, withGoddess, type GoddessParams } from "./goddess.js";
import {
  DEFAULT_REACTIVE,
  createReactive,
  createReactiveOpts,
  type ReactiveOpts,
  type ReactiveParams,
} from "./reactive.js";
import {
  BOT_KINDS,
  BotKind,
  ERR_PAIR_KIND,
  ERR_UNKNOWN_KIND,
  GODDESS_KINDS,
  PAIR_KINDS,
  type Bot,
  type BotKindValue,
} from "./types.js";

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
  switch (kind) {
    case BotKind.Gather:
      return createGather();
    case BotKind.GatherMix:
      return createGatherMix();
    case BotKind.Fixed:
      return createFixed(setup, defaultFixedScript());
    case BotKind.Reactive:
      return createReactive(setup, seed);
    case BotKind.ReactiveFull:
      return createReactiveOpts(setup, seed, { noDelay: true });
    case BotKind.ReactiveNoNest:
      return createReactiveOpts(setup, seed, { noNest: true });
    case BotKind.ReactiveNoJobChange:
      return createReactiveOpts(setup, seed, { noJobChange: true });
    case BotKind.Goddess:
      return createGoddess(seed);
    case BotKind.GatherMixGoddess:
      throw new Error(`${ERR_PAIR_KIND}: ${kind}`);
    default:
      throw new Error(`${ERR_UNKNOWN_KIND}: ${kind}`);
  }
}

/** PAIR_GODDESS_SQUAD is the squad the goddess runs in a judge pairing: the one the run starts with. */
export const PAIR_GODDESS_SQUAD = 1;

/**
 * createRunBot builds what plays one batch run: a single bot (createBot) or a
 * judge pairing from PAIR_KINDS. gather_mix_goddess is the "always gather and
 * mix" bot as the person with a goddess on squad 1, the squad the run starts
 * with, so she has adventurers to send out from the first tick (#107).
 */
export function createRunBot(
  kind: BotKindValue | (string & {}),
  setup: Setup,
  seed: U64 | number | bigint | string,
): Bot {
  if (kind === BotKind.GatherMixGoddess) {
    return withGoddess(
      createGatherMix(),
      createGoddess(seed, { ...DEFAULT_GODDESS, squad: PAIR_GODDESS_SQUAD }),
      PAIR_GODDESS_SQUAD,
    );
  }
  return createBot(kind, setup, seed);
}

export {
  BOT_KINDS,
  BotKind,
  DEFAULT_GODDESS,
  DEFAULT_REACTIVE,
  ERR_PAIR_KIND,
  ERR_UNKNOWN_KIND,
  GODDESS_KINDS,
  PAIR_KINDS,
  createFixed,
  createGather,
  createGatherMix,
  createGoddess,
  createReactive,
  createReactiveOpts,
  defaultFixedScript,
  withGoddess,
  type Bot,
  type BotKindValue,
  type FixedScript,
  type GoddessParams,
  type ReactiveOpts,
  type ReactiveParams,
  type ScriptBuy,
  type ScriptMove,
};
