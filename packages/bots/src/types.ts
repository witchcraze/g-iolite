import { CommandType, NodeName, type Command, type View } from "@g-iolite/core";

/**
 * Bot decides commands from what a player sees.
 *
 * Act receives the View at the start of a tick and returns the commands
 * for that same tick, in the order they are to be applied. It may return
 * an empty array. It must not retain v or anything it references.
 */
export interface Bot {
  act(v: View): Command[];
}

export const BotKind = {
  Gather: "gather",
  GatherMix: "gather_mix",
  Fixed: "fixed",
  Reactive: "reactive",
  ReactiveFull: "reactive_full",
  ReactiveNoNest: "reactive_no_nest",
  ReactiveNoJobChange: "reactive_no_job_change",
  Goddess: "goddess",
  GatherMixGoddess: "gather_mix_goddess",
  GoddessAll: "goddess_all",
  SkilledMix: "skilled_mix",
} as const;

export type BotKindValue = (typeof BotKind)[keyof typeof BotKind];

export const BOT_KINDS: readonly BotKindValue[] = [
  BotKind.Gather,
  BotKind.GatherMix,
  BotKind.Fixed,
  BotKind.Reactive,
  BotKind.ReactiveFull,
  BotKind.ReactiveNoNest,
  BotKind.ReactiveNoJobChange,
];

/**
 * GODDESS_KINDS are the goddess (今の副官, #107), the judge pairings that
 * switch her on for some or all squads, and the 4-squad skilled player she is
 * judged against. They are not in BOT_KINDS, so a batch with no -bots runs
 * only the M1 bots; name them to run them.
 */
export const GODDESS_KINDS: readonly BotKindValue[] = [
  BotKind.Goddess,
  BotKind.GatherMixGoddess,
  BotKind.GoddessAll,
  BotKind.SkilledMix,
];

/**
 * PAIR_KINDS run two bots in one run for the judge. They are not one bot, so
 * createBot (and an adjutant built from it) rejects them; createRunBot builds them.
 */
export const PAIR_KINDS: readonly BotKindValue[] = [
  BotKind.GatherMixGoddess,
  BotKind.GoddessAll,
  BotKind.SkilledMix,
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

export function recruit(v: View, squad: number): Purchase {
  return {
    cmd: { tick: v.tick, type: CommandType.Buy, squad, node: NodeName.Recruit },
    cost: v.recruit_cost,
  };
}

export function upgrade(v: View, squad: number): Purchase {
  return {
    cmd: { tick: v.tick, type: CommandType.Buy, squad, node: NodeName.Upgrade },
    cost: v.squads[squad - 1]!.upgrade_cost,
  };
}

export function jobChange(v: View, squad: number, job: string): Purchase {
  return {
    cmd: { tick: v.tick, type: CommandType.Buy, squad, node: NodeName.JobChange, job },
    cost: v.job_change_cost,
  };
}
