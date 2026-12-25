import type { LocalInterceptDirective } from "./localIntercept.js";
import {
  CommandType,
  NodeName,
  type Command,
  type TerrainView,
  type Vec,
  type View,
} from "@g-iolite/core";

/**
 * Bot decides commands from what a player sees.
 *
 * Act receives the View at the start of a tick and returns the commands
 * for that same tick, in the order they are to be applied. It may return
 * an empty array. It must not retain v or anything it references.
 */
export interface Bot {
  act(v: View): Command[];
  /**
   * Hands the bot the run's terrain once, before the first act (prototype-spec §3.5).
   * A bot that never gets it measures straight distances, as before terrain.
   */
  useTerrain?(t: TerrainView): void;
}

/** Resolved, public-information limits for one profiled goddess decision. */
export interface GoddessBudget {
  readonly commands: number;
  readonly loot: number;
  readonly capacityReason: "command_capacity" | "shared_capacity";
  /** Only the same goddess's already planned orders; no core state is mutated. */
  readonly plannedPoints?: ReadonlyMap<number, Vec>;
  readonly ownedSeats?: readonly number[];
  /** Trial purchase reserves only; does not enable coordinated movement. */
  readonly purchaseSeats?: readonly number[];
  /** Explicit one-seat local intercept trial. Shared planner alone owns its lifecycle. */
  readonly localIntercept?: LocalInterceptDirective;
}

export interface BudgetedBot extends Bot {
  actWithBudget(v: View, budget: GoddessBudget): Command[];
}

export const BotKind = {
  Gather: "gather",
  GatherMix: "gather_mix",
  Fixed: "fixed",
  Reactive: "reactive",
  ReactiveFull: "reactive_full",
  ReactiveNoNest: "reactive_no_nest",
  Goddess: "goddess",
  /** Session-only explicit debug profile; not a legacy createBot or batch alias. */
  ProfiledGoddess: "profiled_goddess",
  /** Explicit trial-only policy; kept out of the legacy standard judgment lists. */
  CompositionGoddess: "composition_goddess",
  UltimateReactive: "ultimate_reactive",
  UltimateReactiveImmediate: "ultimate_reactive_immediate",
  UltimateSkilledHuman: "ultimate_skilled_human",
  UltimateSkilledHumanImmediate: "ultimate_skilled_human_immediate",
  UltimateGoddess: "ultimate_goddess",
  UltimateGoddessImmediate: "ultimate_goddess_immediate",
  UltimateGoddessAll: "ultimate_goddess_all",
  UltimateGoddessAllImmediate: "ultimate_goddess_all_immediate",
  UltimateGatherMixGoddess: "ultimate_gather_mix_goddess",
  UltimateGatherMixGoddessImmediate: "ultimate_gather_mix_goddess_immediate",
  GatherMixGoddess: "gather_mix_goddess",
  GoddessAll: "goddess_all",
  SkilledMix: "skilled_mix",
  SkilledHuman: "skilled_human",
  ApprenticeGoddess: "apprentice_goddess",
  ApprenticeAll: "apprentice_all",
  RaidOnce: "raid_once",
  RaidAlways: "raid_always",
  HoldRoads: "hold_roads",
} as const;

export type BotKindValue = (typeof BotKind)[keyof typeof BotKind];

export const BOT_KINDS: readonly BotKindValue[] = [
  BotKind.Gather,
  BotKind.GatherMix,
  BotKind.Fixed,
  BotKind.Reactive,
  BotKind.ReactiveFull,
  BotKind.ReactiveNoNest,
];

/**
 * GODDESS_KINDS are the goddess (今の副官, #107), the judge pairings that
 * switch her on for some or all squads, and the 4-squad skilled-player roles she is
 * judged against. They are not in BOT_KINDS, so a batch with no -bots runs
 * only the M1 bots; name them to run them.
 */
export const GODDESS_KINDS: readonly BotKindValue[] = [
  BotKind.Goddess,
  BotKind.GatherMixGoddess,
  BotKind.GoddessAll,
  BotKind.SkilledMix,
  BotKind.SkilledHuman,
  BotKind.ApprenticeGoddess,
  BotKind.ApprenticeAll,
];

/**
 * RAID_KINDS head out with squad 1 without judging whether it is safe
 * (prototype-spec §7.4, #133): raid_once breaks the first nest and then holds
 * the guild, raid_always never stops. They compare raiding with guarding while
 * one squad is open. Not in BOT_KINDS; name them to run them.
 */
export const RAID_KINDS: readonly BotKindValue[] = [BotKind.RaidOnce, BotKind.RaidAlways];

/**
 * PLACE_KINDS buy like gather_mix and stand elsewhere, so that a comparison
 * with it shows what the place is worth on a map (prototype-spec §6.1, #304).
 * Not in BOT_KINDS; name them to run them.
 */
export const PLACE_KINDS: readonly BotKindValue[] = [BotKind.HoldRoads];

/**
 * PAIR_KINDS run two bots in one run for the judge. They are not one bot, so
 * createBot (and an adjutant built from it) rejects them; createRunBot builds them.
 */
export const PAIR_KINDS: readonly BotKindValue[] = [
  BotKind.GatherMixGoddess,
  BotKind.GoddessAll,
  BotKind.SkilledMix,
  BotKind.ApprenticeAll,
  BotKind.UltimateGoddessAll,
  BotKind.UltimateGoddessAllImmediate,
  BotKind.UltimateGatherMixGoddess,
  BotKind.UltimateGatherMixGoddessImmediate,
];

export const ERR_UNKNOWN_KIND = "bots: unknown bot kind";
export const ERR_PAIR_KIND = "bots: a judge pairing is not one bot";

export interface Purchase {
  readonly cmd: Command;
  readonly cost: number;
}

export function commandsLeft(v: View): number {
  return v.command_cap - v.commands_used;
}

export function buyCheapest(
  v: View,
  left: number,
  cands: readonly Purchase[],
): Command | undefined {
  let best = -1;
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i]!;
    if (c.cost <= 0) {
      continue;
    }
    if (best < 0 || c.cost < cands[best]!.cost) {
      best = i;
    }
  }
  if (best < 0 || v.loot < cands[best]!.cost || left <= 0) {
    return undefined;
  }
  return cands[best]!.cmd;
}

/**
 * An additional member can be bought in a deployed squad within its limit,
 * or in the next undeployed slot as a deployment (#373). The whole-party
 * limit shows as recruit_cost/deploy_cost 0.
 */
export function canRecruit(v: View, squad: number): boolean {
  const sq = v.squads[squad - 1];
  return (
    sq !== undefined &&
    (sq.deployed || v.next_deploy_squad === squad) &&
    (v.squad_limit === undefined || sq.members < v.squad_limit)
  );
}

/** One-member purchase offer, explicitly deploying the next empty slot when needed. */
export function recruit(v: View, squad: number): Purchase {
  const deploy = v.squads[squad - 1]?.deployed === false;
  return {
    cmd: {
      tick: v.tick,
      type: CommandType.Buy,
      squad,
      node: deploy ? NodeName.Deploy : NodeName.Recruit,
    },
    cost: canRecruit(v, squad) ? (deploy ? v.deploy_cost : v.recruit_cost) : 0,
  };
}

/** upgrade costs 0 (not for sale) for a squad the setup does not have (#121). */
export function upgrade(v: View, squad: number): Purchase {
  return {
    cmd: { tick: v.tick, type: CommandType.Buy, squad, node: NodeName.Upgrade },
    cost: v.squads[squad - 1]?.upgrade_cost ?? 0,
  };
}
