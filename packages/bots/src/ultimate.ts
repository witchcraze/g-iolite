import {
  CommandType,
  RUN_TICKS,
  TICKS_PER_SECOND,
  type Command,
  type Setup,
  type TerrainView,
  type View,
} from "@g-iolite/core";
import {
  BotKind,
  commandsLeft,
  type Bot,
  type BotKindValue,
  type BudgetedBot,
  type GoddessBudget,
} from "./types.js";

import type { GoddessPurpose, GoddessTraceSink } from "./goddessTrace.js";

export type UltimatePolicy = "immediate" | "situational";
interface UltimateTrial {
  readonly base: BotKindValue;
  readonly policy: UltimatePolicy;
}

// Trial aliases do not enter the default bot or goddess lists. Their baseline
// identity is also the seed namespace, so the two policies use the same RNG.
const trials: Readonly<Record<string, UltimateTrial>> = {
  [BotKind.UltimateReactive]: { base: BotKind.Reactive, policy: "situational" },
  [BotKind.UltimateReactiveImmediate]: { base: BotKind.Reactive, policy: "immediate" },
  [BotKind.UltimateSkilledHuman]: { base: BotKind.SkilledHuman, policy: "situational" },
  [BotKind.UltimateSkilledHumanImmediate]: { base: BotKind.SkilledHuman, policy: "immediate" },
  [BotKind.UltimateGoddess]: { base: BotKind.Goddess, policy: "situational" },
  [BotKind.UltimateGoddessImmediate]: { base: BotKind.Goddess, policy: "immediate" },
  [BotKind.UltimateGoddessAll]: { base: BotKind.GoddessAll, policy: "situational" },
  [BotKind.UltimateGoddessAllImmediate]: { base: BotKind.GoddessAll, policy: "immediate" },
  [BotKind.UltimateGatherMixGoddess]: { base: BotKind.GatherMixGoddess, policy: "situational" },
  [BotKind.UltimateGatherMixGoddessImmediate]: {
    base: BotKind.GatherMixGoddess,
    policy: "immediate",
  },
};

export function ultimateTrial(kind: string): UltimateTrial | undefined {
  return Object.hasOwn(trials, kind) ? trials[kind] : undefined;
}

export function requireUltimateTrial(setup: Setup): void {
  if (setup.ultimate_jobs === undefined || setup.ultimate_jobs.length === 0) {
    throw new RangeError("bots: ultimate trial requires nonempty ultimate_jobs");
  }
}

/**
 * Only newly proposed AI ultimates are optional. Earlier commands (including
 * external ultimates) retain their order and are never dropped or rewritten.
 * A move can invalidate a caster; one extra ultimate per tick also prevents
 * two bots spending their ready offers on the same target/recipient. The core
 * still decides the actual outcome against committed state.
 */
export function appendBotUltimate(
  v: View,
  ordinary: Command[],
  candidates: readonly Command[],
): boolean {
  if (candidates.length === 0 || commandsLeft(v) <= ordinary.length) return false;
  if (ordinary.some((c) => c.type === CommandType.Ultimate)) return false;
  let best: Command | undefined;
  let bestEffect = 0;
  for (const c of candidates) {
    const u = v.squads[c.squad - 1]?.ultimate;
    if (
      c.type !== CommandType.Ultimate ||
      c.tick !== v.tick ||
      c.node !== undefined ||
      c.point !== undefined ||
      !u?.ready ||
      u.target_count <= 0 ||
      u.effective_total <= 0 ||
      ordinary.some(
        (o) => o.squad === c.squad && (o.type === CommandType.Move || o.type === CommandType.Run),
      )
    ) {
      continue;
    }
    if (
      best === undefined ||
      u.effective_total > bestEffect ||
      (u.effective_total === bestEffect && c.squad < best.squad)
    ) {
      best = c;
      bestEffect = u.effective_total;
    }
  }
  if (best === undefined) return false;
  ordinary.push(best);
  return true;
}

const WAIT_TICKS = 10 * TICKS_PER_SECOND;

/** Situational candidates use only the public clamped offer, not a private target plan. */
function worthwhile(v: View, squad: number): boolean {
  const u = v.squads[squad - 1]!.ultimate!;
  let attack = 0;
  let injured = false;
  for (const a of v.adventurers) {
    if (a.squad !== squad || a.downed) continue;
    if (a.job === u.job) attack = Math.max(attack, a.attack);
    if (a.hp <= Math.trunc(a.max_hp / 2)) injured = true;
  }
  if (attack <= 0) return false;
  // Divide before comparing to keep integer arithmetic exact even at large
  // stages. A single member's attack is a scale reference, NOT the predicted
  // nominal damage: reach, target HP, and the number of actual casters differ.
  const units = Math.trunc(u.effective_total / attack);
  switch (u.job) {
    case "knight":
    case "paladin":
    case "sorcerer":
    case "archmage":
      return u.target_count >= 2 && units >= 2;
    case "ranger":
    case "bowmaster":
      return units >= 3;
    case "bishop":
    case "saint":
      return units >= 2 && (u.target_count >= 2 || injured || units >= 4);
    default:
      return false;
  }
}

/**
 * Preserve the original bot and all its random draws. Track only the first
 * charged/eligible tick per owned squad; never retain a View. The situational
 * delay is the bot's existing lower reaction bound, not a new RNG stream.
 */
export function withUltimatePolicy(
  bot: BudgetedBot,
  squads: readonly number[],
  policy: UltimatePolicy,
  reactionTicks: number,
  trace?: GoddessTraceSink,
): BudgetedBot;
export function withUltimatePolicy(
  bot: Bot,
  squads: readonly number[],
  policy: UltimatePolicy,
  reactionTicks: number,
  trace?: GoddessTraceSink,
): Bot;
export function withUltimatePolicy(
  bot: Bot,
  squads: readonly number[],
  policy: UltimatePolicy,
  reactionTicks: number,
  trace?: GoddessTraceSink,
): Bot {
  const chargedAt = squads.map(() => -1);
  const eligibleAt = squads.map(() => -1);
  function act(v: View, budget?: GoddessBudget): Command[] {
    const ordinary =
      budget === undefined ? bot.act(v) : (bot as BudgetedBot).actWithBudget(v, budget);
    if (budget !== undefined && ordinary.length >= budget.commands) {
      for (let i = 0; i < squads.length; i++) {
        const q = v.squads[squads[i]! - 1];
        const u = q?.ultimate;
        // A real cooldown/death observed in the View ends the old charge,
        // even without an admission slot. Never begin a new reaction here.
        if (u === undefined || !q!.deployed || q!.downed >= q!.members || u.remaining_ticks > 0) {
          chargedAt[i] = -1;
          eligibleAt[i] = -1;
        }
        if (u !== undefined)
          trace?.({ phase: "ultimate", purpose: budget.capacityReason, tick: v.tick });
      }
      return ordinary;
    }
    let candidates: Command[] | undefined;
    for (let i = 0; i < squads.length; i++) {
      const squad = squads[i]!;
      const q = v.squads[squad - 1];
      const u = q?.ultimate;
      if (u === undefined || !q!.deployed || q!.downed >= q!.members || u.remaining_ticks > 0) {
        chargedAt[i] = -1;
        eligibleAt[i] = -1;
        if (u !== undefined)
          trace?.({
            phase: "ultimate",
            purpose:
              !q!.deployed || q!.downed >= q!.members
                ? "ultimate_unavailable"
                : "ultimate_cooldown",
            tick: v.tick,
          });
        continue;
      }
      if (chargedAt[i] === -1) chargedAt[i] = v.tick;
      // The current offer may vanish before a slower goddess reacts. Keep
      // the first observed opportunity for this charge; any later cast still
      // evaluates the *current* offer and never remembers a target identity.
      if (u.target_count <= 0 || u.effective_total <= 0) {
        trace?.({ phase: "ultimate", purpose: "ultimate_no_offer", tick: v.tick });
        continue;
      }
      if (eligibleAt[i] === -1) eligibleAt[i] = v.tick;
      if (!u.ready) {
        trace?.({ phase: "ultimate", purpose: "ultimate_not_ready", tick: v.tick });
        continue;
      }
      // Profiled immediate policy can be tactically naive, but not react in
      // zero ticks. Legacy trial aliases keep their original behavior.
      if (
        budget !== undefined &&
        policy === "immediate" &&
        v.tick - eligibleAt[i]! < reactionTicks
      ) {
        trace?.({ phase: "ultimate", purpose: "reaction_wait", tick: v.tick });
        continue;
      }
      let purpose: GoddessPurpose = "ultimate_immediate";
      if (policy === "situational") {
        if (v.tick - eligibleAt[i]! < reactionTicks) {
          trace?.({ phase: "ultimate", purpose: "reaction_wait", tick: v.tick });
          continue;
        }
        const waited = v.tick - chargedAt[i]! >= WAIT_TICKS + reactionTicks;
        const ending = RUN_TICKS - v.tick <= WAIT_TICKS;
        if (!waited && !ending && !worthwhile(v, squad)) {
          trace?.({ phase: "ultimate", purpose: "ultimate_wait_effect", tick: v.tick });
          continue;
        }
        if (trace !== undefined)
          purpose = waited ? "ultimate_waited" : ending ? "ultimate_ending" : "ultimate_worthwhile";
      }
      const command = { tick: v.tick, type: CommandType.Ultimate, squad };
      (candidates ??= []).push(command);
      trace?.({ phase: "ultimate", purpose, tick: v.tick, decidedTick: v.tick, command });
    }
    if (candidates !== undefined) appendBotUltimate(v, ordinary, candidates);
    return ordinary;
  }
  const wrapped: Bot = {
    useTerrain(t: TerrainView): void {
      bot.useTerrain?.(t);
    },
    act(v: View): Command[] {
      return act(v);
    },
  };
  if ("actWithBudget" in bot) {
    const budgeted: BudgetedBot = {
      ...wrapped,
      actWithBudget(v: View, budget: GoddessBudget): Command[] {
        return act(v, budget);
      },
    };
    return budgeted;
  }
  return wrapped;
}
