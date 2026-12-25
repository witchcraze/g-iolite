import {
  CommandType,
  MAX_SQUADS,
  NodeName,
  TICKS_PER_SECOND,
  type Command,
  type U64,
  type Vec,
  type View,
} from "@g-iolite/core";
import { createUltimateGoddess, type GoddessParams } from "./goddess.js";
import type { GoddessTraceSink } from "./goddessTrace.js";
import { commandsLeft, type BudgetedBot, type GoddessBudget } from "./types.js";
import type { UltimatePolicy } from "./ultimate.js";
import { LocalInterceptPlanner, type LocalInterceptDirective } from "./localIntercept.js";

/** A resolved identity and judgment profile, supplied by Session; no meta dependency. */
export interface GoddessProfile {
  readonly id: string;
  readonly version: number;
  /** Shared command submissions per fixed simulation minute, not per seat. */
  readonly capacity: number;
  readonly params: Omit<GoddessParams, "squad">;
  readonly ultimate: UltimatePolicy;
  readonly coordinate: boolean;
}

export function createProfiledGoddess(
  seed: U64 | number | bigint | string,
  profile: GoddessProfile,
  squad: number,
  trace?: GoddessTraceSink,
): BudgetedBot {
  checkIdentity(profile);
  if (profile.params.reactMinSeconds <= 0) {
    throw new RangeError("bots: profiled goddess requires nonzero reaction time");
  }
  return createUltimateGoddess(seed, { ...profile.params, squad }, profile.ultimate, trace);
}

export interface SharedGoddessSeat {
  readonly squad: number;
  readonly profile: GoddessProfile;
  readonly bot: BudgetedBot;
}

interface Capacity {
  readonly version: number;
  readonly cap: number;
  minute: number;
  used: number;
  /** Last actual submission by this identity, retained across minute boundaries. */
  cursor: number;
  readonly localIntercept?: LocalInterceptPlanner;
}

interface Reservation {
  readonly capacity: Capacity;
  slots: number;
  loot: number;
  readonly points: Map<number, Vec>;
  readonly seats: number[];
  nextSeat: number;
  localIntercept?: LocalInterceptDirective;
}

export interface SharedGoddessCommand {
  readonly squad: number;
  readonly command: Command;
}

export interface SharedGoddessPlan {
  /** Canonical seat order for Session; ordinary commands still precede ultimate arbitration. */
  readonly commands: readonly SharedGoddessCommand[];
}

interface Planned extends SharedGoddessCommand {
  readonly capacity: Capacity;
}

const WINDOW = 60 * TICKS_PER_SECOND;

function checkIdentity(profile: GoddessProfile): void {
  if (
    profile.id.length === 0 ||
    !Number.isSafeInteger(profile.version) ||
    profile.version < 1 ||
    !Number.isSafeInteger(profile.capacity) ||
    profile.capacity < 1
  )
    throw new RangeError("bots: invalid goddess identity/version/capacity");
}

/** Public offer estimates, not a replacement for core's actual price/acceptance. */
function buyCost(v: View, c: Command, trial = false): number {
  if (c.type !== CommandType.Buy) return 0;
  switch (c.node) {
    case NodeName.Recruit:
      return v.recruit_cost;
    case NodeName.Deploy:
      return v.deploy_cost;
    case NodeName.Upgrade:
      return v.squads[c.squad - 1]?.upgrade_cost ?? 0;
    case NodeName.Revive:
      return trial ? v.revive_cost : 0;
    default:
      return trial
        ? (v.squads[c.squad - 1]?.ability_upgrades?.find((offer) => offer.node === c.node)
            ?.next_cost ?? 0)
        : 0;
  }
}

/**
 * One run-scoped planner. Capacity is never a property of a seat (so switching
 * it off/on cannot mint more). A fixed simulation-minute boundary resets usage.
 * Plan in rotating priority order, then return commands in canonical seat order.
 * Provisional reservations apply only to this tick; only final submissions,
 * including core-rejected attempts, count against the next tick's ledger.
 */
export class SharedGoddessPlanner {
  private readonly capacities = new Map<string, Capacity>();
  private cursor = 0;
  private pending:
    { readonly plan: SharedGoddessPlan; readonly order: readonly Planned[] } | undefined;

  private capacity(profile: GoddessProfile, tick: number): Capacity {
    checkIdentity(profile);
    const minute = Math.trunc(tick / WINDOW);
    let cap = this.capacities.get(profile.id);
    if (cap === undefined) {
      cap = {
        version: profile.version,
        cap: profile.capacity,
        minute,
        used: 0,
        cursor: 0,
        ...(profile.params.localIntercept === true
          ? { localIntercept: new LocalInterceptPlanner() }
          : {}),
      };
      this.capacities.set(profile.id, cap);
    } else if (cap.version !== profile.version || cap.cap !== profile.capacity) {
      throw new RangeError("bots: goddess identity cannot change version/capacity during a run");
    } else if (cap.minute !== minute) {
      if (minute < cap.minute) throw new RangeError("bots: goddess planning tick moved backwards");
      cap.minute = minute;
      cap.used = 0;
    }
    return cap;
  }

  plan(
    v: View,
    seats: readonly SharedGoddessSeat[],
    earlierCommands: number,
    earlierPurchases: readonly Command[] = [],
  ): SharedGoddessPlan {
    if (this.pending !== undefined) throw new Error("bots: previous goddess plan not committed");
    if (!Number.isSafeInteger(earlierCommands) || earlierCommands < 0)
      throw new RangeError("bots: invalid earlier command count");
    const ordered = [...seats].sort((a, b) => a.squad - b.squad);
    const reservations = new Map<string, Reservation>();
    const trial = (seat: SharedGoddessSeat): boolean =>
      seat.profile.params.abilityTpPurchase === true &&
      v.squads[seat.squad - 1]?.ability_upgrades !== undefined;
    // Reserve from earlier inputs and other trial decisions only when new
    // selection is opted in. This is a provisional snapshot quote; the
    // core still rechecks the ordered commands at their actual current cost.
    let trialLoot = v.loot;
    const hasTrial = ordered.some(trial);
    if (hasTrial)
      for (const c of earlierPurchases) trialLoot = Math.max(0, trialLoot - buyCost(v, c, true));
    for (let i = 0; i < ordered.length; i++) {
      const seat = ordered[i]!;
      if (
        !Number.isSafeInteger(seat.squad) ||
        seat.squad < 1 ||
        seat.squad > Math.min(MAX_SQUADS, v.squads.length) ||
        (i > 0 && ordered[i - 1]!.squad === seat.squad)
      ) {
        throw new RangeError("bots: invalid or duplicate shared goddess seat");
      }
      const cap = this.capacity(seat.profile, v.tick);
      if (!reservations.has(seat.profile.id))
        reservations.set(seat.profile.id, {
          capacity: cap,
          slots: cap.cap - cap.used,
          loot: v.loot,
          points: new Map(),
          seats: [],
          nextSeat: 0,
        });
      reservations.get(seat.profile.id)!.seats.push(seat.squad);
    }
    let left = Math.max(0, commandsLeft(v) - earlierCommands);
    for (const reserve of reservations.values()) {
      const local = reserve.capacity.localIntercept?.update(
        v,
        reserve.seats,
        Math.min(left, reserve.slots),
        earlierPurchases,
      );
      if (local !== undefined) reserve.localIntercept = local;
    }
    // The global cursor controls the ordering of identity turns only. When
    // that identity has a turn, consume its own rotated seat queue. Another
    // identity's later submission must not reset this one's fairness.
    const start = ordered.findIndex((s) => s.squad > this.cursor);
    const seatBySquad = new Map<number, SharedGoddessSeat>();
    for (const seat of ordered) seatBySquad.set(seat.squad, seat);
    for (const seat of ordered) {
      const group = reservations.get(seat.profile.id)!;
      if (seat.squad === group.seats[0]) {
        const first = group.seats.findIndex((squad) => squad > group.capacity.cursor);
        group.nextSeat = first < 0 ? 0 : first;
      }
    }
    const order: Planned[] = [];
    const bySeat = new Map<number, Command[]>();
    for (let j = 0; j < ordered.length; j++) {
      const turn = ordered[((start < 0 ? 0 : start) + j) % ordered.length]!;
      const reserve = reservations.get(turn.profile.id)!;
      const seat = seatBySquad.get(reserve.seats[reserve.nextSeat % reserve.seats.length]!)!;
      reserve.nextSeat++;
      const budget: GoddessBudget = {
        commands: Math.min(left, reserve.slots),
        loot: trial(seat) ? Math.min(reserve.loot, trialLoot) : reserve.loot,
        ...(trial(seat) ? { purchaseSeats: reserve.seats } : {}),
        capacityReason: reserve.slots <= left ? "shared_capacity" : "command_capacity",
        ...(seat.profile.coordinate
          ? { plannedPoints: reserve.points, ownedSeats: reserve.seats }
          : {}),
        ...(reserve.localIntercept !== undefined ? { localIntercept: reserve.localIntercept } : {}),
      };
      const commands = seat.bot.actWithBudget(v, budget);
      // Only the built-in profiled goddess is used in production. Guard its
      // contract here; never silently truncate after bot state was advanced.
      if (
        commands.length > budget.commands ||
        commands.some((c) => c.squad !== seat.squad || c.tick !== v.tick)
      )
        throw new Error("bots: profiled goddess exceeded admission or seat scope");
      bySeat.set(seat.squad, commands);
      for (const command of commands) {
        reserve.slots--;
        left--;
        reserve.loot = Math.max(0, reserve.loot - buyCost(v, command, trial(seat)));
        if (hasTrial) trialLoot = Math.max(0, trialLoot - buyCost(v, command, true));
        if (
          (command.type === CommandType.Move || command.type === CommandType.Run) &&
          command.point !== undefined
        )
          reserve.points.set(seat.squad, command.point);
        order.push({ squad: seat.squad, command, capacity: reserve.capacity });
      }
    }
    const plan = {
      commands: ordered.flatMap((s) =>
        bySeat.get(s.squad)!.map((command) => ({ squad: s.squad, command })),
      ),
    };
    this.pending = { plan, order };
    return plan;
  }

  /** Call after Session's final arbitration. Pass the original raw objects that
   * actually enter core, not accepted-only commands or discarded proposals. */
  commit(plan: SharedGoddessPlan, submitted: ReadonlySet<Command>): void {
    if (this.pending?.plan !== plan) throw new Error("bots: unknown goddess plan");
    const order = this.pending.order;
    for (const entry of order) {
      entry.capacity.localIntercept?.commit(entry.command, submitted.has(entry.command));
      if (submitted.has(entry.command)) {
        entry.capacity.used++;
        entry.capacity.cursor = entry.squad;
        this.cursor = entry.squad;
      }
    }
    this.pending = undefined;
  }
}
