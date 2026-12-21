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
import { BOT_KINDS, BotKind, ERR_UNKNOWN_KIND, type Bot, type BotKindValue } from "./types.js";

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
    case BotKind.GatherGoddess:
      return withGoddess(createGather(), createGoddess(seed), DEFAULT_GODDESS.squad);
    default:
      throw new Error(`${ERR_UNKNOWN_KIND}: ${kind}`);
  }
}

export {
  BOT_KINDS,
  BotKind,
  DEFAULT_GODDESS,
  DEFAULT_REACTIVE,
  ERR_UNKNOWN_KIND,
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
