import type { Command } from "@g-iolite/core";

/** Observation only: the command is identified by reference until Session
 * has finished selecting its tick's input. No View is retained. */
export type GoddessPhase = "move" | "buy" | "ultimate";
export type GoddessPurpose =
  | "unknown"
  | "guard_danger"
  | "guard_strength"
  | "target_gone"
  | "guard_no_target"
  | "return_danger"
  | "return_losses"
  | "return_risky"
  | "return_no_target"
  | "raid_nest"
  | "raid_disperse"
  | "raid_hikui"
  | "raid_continue"
  | "escort_heal"
  | "escort_continue"
  | "escort_return"
  | "local_intercept"
  | "local_return_gone"
  | "local_return_moved"
  | "local_return_guard"
  | "local_return_time"
  | "local_hold"
  | "track_hikui"
  | "not_deployed"
  | "reaction_wait"
  | "command_capacity"
  | "shared_capacity"
  | "purchase_interval"
  | "no_purchase"
  | "tp_reserve"
  | "shared_tp"
  | "buy_cheapest"
  | "buy_utility"
  | "ultimate_cooldown"
  | "ultimate_unavailable"
  | "ultimate_no_offer"
  | "ultimate_not_ready"
  | "ultimate_wait_effect"
  | "ultimate_immediate"
  | "ultimate_worthwhile"
  | "ultimate_waited"
  | "ultimate_ending";

export interface GoddessTarget {
  readonly nest: number;
  readonly enemy: number;
}

export type GoddessDecision =
  | {
      readonly phase: GoddessPhase;
      readonly purpose: GoddessPurpose;
      readonly tick: number;
    }
  | {
      readonly phase: GoddessPhase;
      readonly purpose: GoddessPurpose;
      readonly tick: number;
      readonly decidedTick: number;
      readonly command: Command;
      readonly target?: GoddessTarget;
    };

export type GoddessTraceSink = (decision: GoddessDecision) => void;
