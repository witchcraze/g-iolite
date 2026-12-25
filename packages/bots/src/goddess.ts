import {
  CommandType,
  NodeName,
  MAX_SQUADS,
  TICKS_PER_SECOND,
  within,
  type Command,
  type NestView,
  type TerrainView,
  type U64,
  type Vec,
  type View,
} from "@g-iolite/core";
import { BotRng } from "./rand.js";
import { chooseAbilityTpPurchase } from "./abilityPurchase.js";
import { compositionPenalty } from "./composition.js";
import {
  chooseHealEscort,
  isHealingSquad,
  sameEscort,
  validEscort,
  type HealEscortTarget,
} from "./healEscort.js";
import {
  DEFAULT_REACTIVE,
  HOME,
  RETARGET_DIST,
  THREAT_RADIUS,
  bestTarget,
  isHome,
  mayHeadOut,
  sameTarget,
  slowest,
  swarmTooLarge,
  targetPos,
  type Target,
} from "./reactive.js";
import {
  commandsLeft,
  recruit,
  upgrade,
  type Bot,
  type BudgetedBot,
  type GoddessBudget,
  type Purchase,
} from "./types.js";
import type { GoddessPurpose, GoddessTraceSink } from "./goddessTrace.js";
import { appendBotUltimate, withUltimatePolicy, type UltimatePolicy } from "./ultimate.js";

/**
 * How a goddess judges a raid while no other squad has anyone. Nobody holds
 * the guild then, so she counts her own squad as its guard: she heads out
 * while few enemies are near it, only to targets close enough to come back
 * from in time.
 */
export interface AloneParams {
  /** As in GoddessParams, against her own squad's attack. */
  readonly dangerSeconds: number;
  readonly safeSeconds: number;
  readonly maxRaidSeconds: number;
  /** The farthest she walks to a target, from where her squad stands. */
  readonly maxTravel: number;
}

/**
 * GoddessParams is one goddess's personality (#92, #107): which squad she
 * looks after and how freely she spends. The M2 goddess has one personality,
 * DEFAULT_GODDESS; more come with #91.
 */
export interface GoddessParams {
  /** The one squad (1..MAX_SQUADS) she commands. She never touches another. */
  readonly squad: number;
  /** She buys at most once in this many seconds. */
  readonly buyIntervalSeconds: number;
  /** She buys only when ともしび is at least this percent of the price. */
  readonly buyReservePct: number;
  /** She acts this many seconds after deciding, drawn from [min, max] (the reactive bot uses 1-2). */
  readonly reactMinSeconds: number;
  readonly reactMaxSeconds: number;
  readonly dangerSeconds: number;
  readonly safeSeconds: number;
  readonly maxRaidSeconds: number;
  /** Omitted, she never leaves the guild while no other squad holds it. */
  readonly alone?: AloneParams;
  /**
   * True: she heads out only while another squad holds the guild, whatever the
   * setup's per-squad limit is (#144). Omitted, that is asked of squads limited
   * to one adventurer only (mayHeadOut).
   */
  readonly leavesHolder?: boolean;
  /** Explicit #415 trial policy. Existing goddess kinds keep their old judgment. */
  readonly compositionJudgment?: boolean;
  /** #154 viable Hikui ranking weight; not damage or viability. */
  readonly hikuiWorth?: number;
  /** Explicit #478 debug profile only; absent keeps the original buy policy. */
  readonly abilityTpPurchase?: boolean;
  /** #512 debug-only fixed-target support decision. No new command or stats. */
  readonly healEscort?: boolean;
  /** #522 debug-only expansion of new raid target choice; no active redistribution. */
  readonly disperseCoveredNests?: boolean;
  /** #569 explicit debug-only, single-seat local defence coordination. */
  readonly localIntercept?: boolean;
}

/** DEFAULT_GODDESS is the gentle M2 goddess (#107). Values are provisional. */
export const DEFAULT_GODDESS: GoddessParams = {
  squad: 2,
  buyIntervalSeconds: 10,
  buyReservePct: 200,
  // Slower than the reactive bot's 1-2 s, so a person who plays well still
  // beats her (#91): with 1-2 s she matched the 4-squad skilled player (#107).
  reactMinSeconds: 10,
  reactMaxSeconds: 20,
  dangerSeconds: DEFAULT_REACTIVE.dangerSeconds,
  safeSeconds: DEFAULT_REACTIVE.safeSeconds,
  maxRaidSeconds: DEFAULT_REACTIVE.maxRaidSeconds,
};

/**
 * APPRENTICE_GODDESS is the goddess of the first state, before
 * any unlock (prototype-spec §4.4 and §6.2, #153). Runs of the first state
 * are over in a few minutes, so her times are shorter than those of
 * DEFAULT_GODDESS, which fit the 15 minutes of the full unlock. She is weaker
 * than a person who acts and buys at once, so stronger goddesses have room
 * above her (unlock step 7, #91). Alone, she raids the nests close to the
 * guild. Her squad is 1, the only squad of the first state; a caller sets
 * another. Values are provisional.
 */
export const APPRENTICE_GODDESS: GoddessParams = {
  ...DEFAULT_GODDESS,
  squad: 1,
  buyIntervalSeconds: 6,
  buyReservePct: 120,
  reactMinSeconds: 3,
  reactMaxSeconds: 6,
  alone: { dangerSeconds: 8, safeSeconds: 6, maxRaidSeconds: 40, maxTravel: 1500 },
  // Without it, several of her squads leave at once and the guild falls in the
  // second minute (#144).
  leavesHolder: true,
};

// A squad ordered to within this of the guild holds it. The small nest, the
// closest raid target, is 8 s of walking (800) away.
const HOLD_RADIUS = 300;
const samePoint = (a: Vec, b: Vec): boolean => a.x === b.x && a.y === b.y;

interface PendingMove {
  readonly tick: number;
  readonly to: Target;
  readonly escort?: HealEscortTarget;
}
interface PendingLocalMove {
  readonly tick: number;
  readonly enemy: number;
  readonly point: Vec;
  readonly purpose:
    | "local_intercept"
    | "local_return_gone"
    | "local_return_moved"
    | "local_return_guard"
    | "local_return_time";
}

function checkParams(p: GoddessParams): void {
  if (!Number.isSafeInteger(p.squad) || p.squad < 1 || p.squad > MAX_SQUADS) {
    throw new RangeError(`bots: goddess squad must be 1..${MAX_SQUADS} (got ${p.squad})`);
  }
  for (const [name, val] of [
    ["buyIntervalSeconds", p.buyIntervalSeconds],
    ["buyReservePct", p.buyReservePct],
    ["reactMinSeconds", p.reactMinSeconds],
    ["reactMaxSeconds", p.reactMaxSeconds],
    ["dangerSeconds", p.dangerSeconds],
    ["safeSeconds", p.safeSeconds],
    ["maxRaidSeconds", p.maxRaidSeconds],
    ["alone.dangerSeconds", p.alone?.dangerSeconds ?? 0],
    ["alone.safeSeconds", p.alone?.safeSeconds ?? 0],
    ["alone.maxRaidSeconds", p.alone?.maxRaidSeconds ?? 0],
    ["alone.maxTravel", p.alone?.maxTravel ?? 0],
  ] as const) {
    if (!Number.isSafeInteger(val) || val < 0) {
      throw new RangeError(`bots: goddess ${name} must be a non-negative integer (got ${val})`);
    }
  }
  if (p.hikuiWorth !== undefined && (!Number.isSafeInteger(p.hikuiWorth) || p.hikuiWorth < 1))
    throw new RangeError("bots: goddess Hikui priority must be a positive integer");
  if (p.reactMaxSeconds < p.reactMinSeconds) {
    throw new RangeError("bots: goddess reactMaxSeconds must not be below reactMinSeconds");
  }
}

/**
 * createGoddess builds a goddess (今の副官, #92/#107) that looks after one
 * squad: she raids nests and Hikui with it when the other squads can hold
 * the guild and brings it home when they cannot, and she buys recruits and
 * upgrades for that squad only, sparingly. She is the reactive bot's raid
 * judgment narrowed to one squad; the reactive bot itself stays the judge's
 * "skilled player" (prototype-spec §7). Like every bot she gets only the
 * setup, her own seed, and Views, never the run seed (rule 02 §1).
 */
export function createGoddess(
  seed: U64 | number | bigint | string,
  params: GoddessParams = DEFAULT_GODDESS,
  trace?: GoddessTraceSink,
): BudgetedBot {
  checkParams(params);
  const rng = new BotRng(seed);
  const squad = params.squad;
  const buyInterval = params.buyIntervalSeconds * TICKS_PER_SECOND;
  const reactMin = params.reactMinSeconds * TICKS_PER_SECOND;
  const reactMax = params.reactMaxSeconds * TICKS_PER_SECOND;

  let terrain: TerrainView | null = null;
  let out: Target = HOME;
  let outPos: Vec = { x: 0, y: 0 };
  let pending: PendingMove | PendingLocalMove | undefined;
  let escort: HealEscortTarget | undefined;
  let desiredEscort: HealEscortTarget | undefined;
  let desiredSpread = false;
  let spreadReceipt:
    | {
        point: Vec;
        previous: Target;
        previousPos: Vec;
        previousOrder: View["squads"][number]["order"];
      }
    | undefined;
  let escortReceipt:
    | { point: Vec; order: "move" | "run"; previous?: HealEscortTarget; previousPos: Vec }
    | undefined;
  let movePurpose: GoddessPurpose = "unknown";
  let pendingPurpose: GoddessPurpose = "unknown";
  let pendingDecisionTick = 0;
  let nextBuy = 0;
  let buyWaiting = false;
  let buyAt = 0;

  function delay(): number {
    return reactMin + rng.intn(reactMax - reactMin + 1);
  }

  function decide(v: View, budget?: GoddessBudget): Target {
    desiredEscort = undefined;
    desiredSpread = false;
    const members = v.squads[squad - 1]!.members;
    let alive = 0;
    let attack = 0;
    let sx = 0;
    let sy = 0;
    let speed = 0;
    let guard = 0;
    let holding = 0;
    let others = false;
    for (let i = 0; i < v.adventurers.length; i++) {
      const a = v.adventurers[i]!;
      if (a.squad !== squad) {
        others = true;
      }
      if (a.downed) {
        continue;
      }
      if (a.squad === squad) {
        alive++;
        attack += a.attack;
        sx += a.pos.x;
        sy += a.pos.y;
        speed = slowest(speed, a.job);
      } else if (
        within(a.pos, v.guild, THREAT_RADIUS) &&
        within(
          budget?.plannedPoints?.get(a.squad) ?? v.squads[a.squad - 1]!.point,
          v.guild,
          THREAT_RADIUS,
        )
      ) {
        // Only other squads near the guild and ordered to stay there hold it:
        // one sent out does not (#107), even before it has left, so goddesses
        // on several squads do not all head out at once (#111).
        guard += a.attack;
        // A squad raiding a nest close to the guild is in the guard, but it
        // does not hold the guild itself (#143).
        if (
          within(
            budget?.plannedPoints?.get(a.squad) ?? v.squads[a.squad - 1]!.point,
            v.guild,
            HOLD_RADIUS,
          )
        ) {
          holding += a.attack;
        }
      }
    }

    const alone = others ? undefined : params.alone;
    if (alone !== undefined) {
      guard = attack;
      holding = attack;
    }

    let threat = 0;
    for (let i = 0; i < v.enemies.length; i++) {
      const e = v.enemies[i]!;
      if (within(e.pos, v.guild, THREAT_RADIUS)) {
        threat += e.hp;
      }
    }
    const judge = alone ?? params;
    const danger = threat > guard * judge.dangerSeconds;
    const safe = threat <= guard * judge.safeSeconds;

    if (!isHome(out)) {
      const pos = targetPos(v, out);
      if (danger || alive * 2 < members) {
        if (trace !== undefined) movePurpose = danger ? "return_danger" : "return_losses";
        return HOME;
      }
      if (escort !== undefined) {
        if (
          pos === undefined ||
          holding === 0 ||
          !isHealingSquad(v, squad) ||
          !validEscort(v, squad, escort, budget) ||
          tooRisky(v, escort.nest, alive)
        ) {
          if (trace !== undefined) movePurpose = "escort_return";
          return HOME;
        }
        desiredEscort = escort;
        if (trace !== undefined) movePurpose = "escort_continue";
        return out;
      }
      if (pos !== undefined && !(out.nest !== 0 && tooRisky(v, out.nest, alive))) {
        if (trace !== undefined) movePurpose = "raid_continue";
        return out;
      }
      if (pos !== undefined || !safe || alive === 0) {
        if (trace !== undefined) {
          movePurpose =
            pos !== undefined ? "return_risky" : !safe ? "return_danger" : "return_losses";
        }
        return HOME;
      }
    } else if (
      !safe ||
      !mayHeadOut(v, alive, members, holding) ||
      (params.leavesHolder === true && holding === 0)
    ) {
      if (trace !== undefined) {
        movePurpose = !safe ? "guard_danger" : "guard_strength";
      }
      return HOME;
    }

    const from: Vec = { x: Math.trunc(sx / alive), y: Math.trunc(sy / alive) };
    // Only add an escort from an actual home order, and never open a guard
    // hole or interrupt a normal active raid. All old logic below is intact.
    const own = v.squads[squad - 1]!;
    if (
      params.healEscort === true &&
      isHome(out) &&
      holding > 0 &&
      own.point.x === v.guild.x &&
      own.point.y === v.guild.y
    ) {
      const candidate = chooseHealEscort(v, squad, from, alive, terrain, budget);
      if (candidate !== undefined) {
        desiredEscort = candidate;
        if (trace !== undefined) movePurpose = "escort_heal";
        return { nest: candidate.nest, enemy: 0 };
      }
    }

    // A small same-ID tie-break only: an assigned peer that could already
    // finish this nest within the existing raid-time threshold does not forbid
    // reinforcements. Do not widen the viable-target set or predict combat.
    let coordinationPenalty: ((nest: NestView) => number) | undefined;
    if (budget?.ownedSeats !== undefined) {
      const assigned = new Map<string, number>();
      for (const a of v.adventurers) {
        if (a.downed || a.squad === squad || !budget.ownedSeats.includes(a.squad)) continue;
        const p = budget.plannedPoints?.get(a.squad) ?? v.squads[a.squad - 1]!.point;
        const key = `${p.x}:${p.y}`;
        assigned.set(key, (assigned.get(key) ?? 0) + a.attack);
      }
      coordinationPenalty = (n) =>
        (assigned.get(`${n.pos.x}:${n.pos.y}`) ?? 0) * judge.maxRaidSeconds >= n.hp ? 100 : 0;
    }
    const target = bestTarget(
      v,
      from,
      alive,
      attack,
      judge.maxRaidSeconds,
      true,
      speed,
      terrain,
      alone?.maxTravel,
      params.compositionJudgment === true ? compositionPenalty(v, squad) : undefined,
      coordinationPenalty,
      params.hikuiWorth,
      params.disperseCoveredNests === true && coordinationPenalty !== undefined
        ? () => {
            desiredSpread = true;
          }
        : undefined,
    );
    if (trace !== undefined) {
      movePurpose =
        target.nest !== 0
          ? desiredSpread
            ? "raid_disperse"
            : "raid_nest"
          : target.enemy !== 0
            ? "raid_hikui"
            : isHome(out)
              ? "guard_no_target"
              : "return_no_target";
    }
    return target;
  }

  function tooRisky(v: View, nest: number, alive: number): boolean {
    for (let i = 0; i < v.nests.length; i++) {
      const n = v.nests[i]!;
      if (n.id === nest) {
        return !n.open || swarmTooLarge(v, nest, alive);
      }
    }
    return true;
  }

  /**
   * A run over the command cap drops an order. A squad still ordered to the guild
   * is home, whatever she asked for: else she would later go on from a raid that
   * never began, without asking whether anyone holds the guild.
   */
  function noticeDropped(v: View): void {
    const q = v.squads[squad - 1]!;
    const p = q.point;
    if (spreadReceipt !== undefined) {
      // A provisional spread order is not a successful raid until the next
      // actual View acknowledges the run destination. Restore the previous
      // order only if it really remains, otherwise reassess from home logic.
      if (q.order !== "run" || !samePoint(p, spreadReceipt.point)) {
        if (q.order === spreadReceipt.previousOrder && samePoint(p, spreadReceipt.previousPos)) {
          out = spreadReceipt.previous;
          outPos = spreadReceipt.previousPos;
        } else {
          out = HOME;
          outPos = { ...v.guild };
        }
      }
      spreadReceipt = undefined;
    }
    // Existing command admission is provisional. Confirm the resulting own
    // order at the next observed tick. Failed return restores prior escort
    // only if the squad really still has that order; failed departure is home.
    if (escortReceipt !== undefined) {
      if (q.order !== escortReceipt.order || !samePoint(p, escortReceipt.point)) {
        const old = escortReceipt.previous;
        if (old !== undefined && q.order === "move" && samePoint(p, escortReceipt.previousPos)) {
          escort = old;
          out = { nest: old.nest, enemy: 0 };
          outPos = escortReceipt.previousPos;
        } else {
          escort = undefined;
          out = HOME;
          outPos = { ...v.guild };
        }
      }
      escortReceipt = undefined;
    }
    if (escort !== undefined && (q.order !== "move" || !samePoint(p, outPos))) {
      escort = undefined;
      out = HOME;
      outPos = { ...v.guild };
    }
    const atGuild = p.x === v.guild.x && p.y === v.guild.y;
    if (!isHome(out) && atGuild && (outPos.x !== p.x || outPos.y !== p.y)) {
      out = HOME;
    }
  }

  function move(v: View, left: number, budget?: GoddessBudget): Command | undefined {
    noticeDropped(v);
    const local = params.localIntercept === true ? budget?.localIntercept : undefined;
    if (local !== undefined && isHome(out)) {
      if (local.seat !== squad || local.action === "hold") {
        // Only a new raid from HOME is suppressed. Existing raids/escorts
        // retain their old logic, and purchases/techniques use the usual cap.
        pending = undefined;
        trace?.({ phase: "move", purpose: "local_hold", tick: v.tick });
        return undefined;
      }
      if (
        pending === undefined ||
        !("point" in pending) ||
        pending.enemy !== local.enemy ||
        !samePoint(pending.point, local.point) ||
        pending.purpose !== local.purpose
      ) {
        pending = {
          tick: v.tick + delay(),
          enemy: local.enemy,
          point: { ...local.point },
          purpose: local.purpose,
        };
        pendingDecisionTick = v.tick;
      }
      if (v.tick < pending.tick || left <= 0) {
        trace?.({
          phase: "move",
          purpose: left <= 0 ? (budget?.capacityReason ?? "command_capacity") : "reaction_wait",
          tick: v.tick,
        });
        return undefined;
      }
      const command = { tick: v.tick, type: CommandType.Move, squad, point: pending.point };
      trace?.({
        phase: "move",
        purpose: pending.purpose,
        tick: v.tick,
        decidedTick: pendingDecisionTick,
        command,
        target: { nest: 0, enemy: pending.enemy },
      });
      pending = undefined;
      return command;
    }
    if (pending !== undefined && "point" in pending) pending = undefined;
    const want = decide(v, budget);
    if (sameTarget(want, out)) {
      pending = undefined;
      const p = targetPos(v, want);
      if (p !== undefined && want.enemy !== 0 && !within(p, outPos, RETARGET_DIST) && left > 0) {
        outPos = { x: p.x, y: p.y };
        const command = { tick: v.tick, type: CommandType.Run, squad, point: outPos };
        trace?.({
          phase: "move",
          purpose: "track_hikui",
          tick: v.tick,
          decidedTick: v.tick,
          command,
          target: want,
        });
        return command;
      }
      trace?.({
        phase: "move",
        purpose:
          p !== undefined && want.enemy !== 0 && !within(p, outPos, RETARGET_DIST) && left <= 0
            ? (budget?.capacityReason ?? "command_capacity")
            : movePurpose,
        tick: v.tick,
      });
    } else if (
      pending === undefined ||
      !sameTarget(pending.to, want) ||
      !sameEscort(pending.escort, desiredEscort)
    ) {
      pending = {
        tick: v.tick + delay(),
        to: want,
        ...(desiredEscort !== undefined ? { escort: desiredEscort } : {}),
      };
      if (trace !== undefined) {
        pendingPurpose = movePurpose;
        pendingDecisionTick = v.tick;
      }
    }

    if (pending === undefined || v.tick < pending.tick || left <= 0) {
      if (pending !== undefined)
        trace?.({
          phase: "move",
          purpose: left <= 0 ? (budget?.capacityReason ?? "command_capacity") : "reaction_wait",
          tick: v.tick,
        });
      return undefined;
    }
    const p = targetPos(v, pending.to);
    if (p === undefined) {
      pending = undefined;
      trace?.({ phase: "move", purpose: "target_gone", tick: v.tick });
      return undefined;
    }
    const previous = escort;
    const previousPos = outPos;
    if (desiredSpread) {
      const own = v.squads[squad - 1]!;
      spreadReceipt = {
        point: { ...p },
        previous: out,
        previousPos: { ...own.point },
        previousOrder: own.order,
      };
    }
    escort = pending.escort;
    out = pending.to;
    outPos = { x: p.x, y: p.y };
    pending = undefined;
    const type = escort !== undefined ? CommandType.Move : CommandType.Run;
    if (escort !== undefined || previous !== undefined)
      escortReceipt = {
        point: outPos,
        order: escort !== undefined ? "move" : "run",
        previousPos,
        ...(previous !== undefined ? { previous } : {}),
      };
    const command = { tick: v.tick, type, squad, point: outPos };
    trace?.({
      phase: "move",
      purpose: desiredSpread
        ? "raid_disperse"
        : pendingPurpose === "raid_disperse"
          ? "raid_nest"
          : pendingPurpose,
      tick: v.tick,
      decidedTick: pendingDecisionTick,
      command,
      target: out,
    });
    return command;
  }

  function buy(v: View, left: number, budget?: GoddessBudget): Command | undefined {
    if (left <= 0 || v.tick < nextBuy) {
      trace?.({
        phase: "buy",
        purpose: left <= 0 ? (budget?.capacityReason ?? "command_capacity") : "purchase_interval",
        tick: v.tick,
      });
      return undefined;
    }
    const trial =
      params.abilityTpPurchase === true && v.squads[squad - 1]?.ability_upgrades !== undefined;
    const owned = trial ? (budget?.purchaseSeats ?? [squad]) : undefined;
    let best: Purchase | undefined;
    if (owned !== undefined) {
      best = chooseAbilityTpPurchase(v, squad, v.loot, params.buyReservePct, owned);
    } else {
      const cands: Purchase[] = [recruit(v, squad), upgrade(v, squad)];
      for (let i = 0; i < cands.length; i++) {
        const c = cands[i]!;
        if (c.cost > 0 && (best === undefined || c.cost < best.cost)) {
          best = c;
        }
      }
    }
    if (best === undefined || v.loot * 100 < best.cost * params.buyReservePct) {
      buyWaiting = false;
      trace?.({
        phase: "buy",
        purpose: best === undefined ? "no_purchase" : "tp_reserve",
        tick: v.tick,
      });
      return undefined;
    }
    if (owned !== undefined && budget !== undefined) {
      best = chooseAbilityTpPurchase(v, squad, budget.loot, params.buyReservePct, owned);
    }
    if (
      budget !== undefined &&
      (best === undefined ||
        budget.loot < best.cost ||
        budget.loot * 100 < best.cost * params.buyReservePct)
    ) {
      // A peer's provisional reservation is not a decision to abandon this
      // purchase; preserve any pending reaction and do not start a cooldown.
      trace?.({ phase: "buy", purpose: "shared_tp", tick: v.tick });
      return undefined;
    }
    if (best === undefined) return undefined;
    // The same reaction delay as her moves, set by her personality
    // (reactMinSeconds..reactMaxSeconds, 10-20 s by default).
    if (!buyWaiting) {
      buyWaiting = true;
      buyAt = v.tick + delay();
    }
    if (v.tick < buyAt) {
      trace?.({ phase: "buy", purpose: "reaction_wait", tick: v.tick });
      return undefined;
    }
    buyWaiting = false;
    nextBuy = v.tick + buyInterval;
    // The purchase is re-evaluated at issuance, not held from buyAt.
    trace?.({
      phase: "buy",
      purpose: trial ? "buy_utility" : "buy_cheapest",
      tick: v.tick,
      decidedTick: v.tick,
      command: best.cmd,
    });
    return best.cmd;
  }

  function act(v: View, budget?: GoddessBudget): Command[] {
    const cmds: Command[] = [];
    if (squad > v.squads.length) {
      // The setup does not have her squad (#121): nothing to command.
      return cmds;
    }
    // The squads are split by owner (#92): she runs hers and the person
    // runs the rest, so she holds back no commands for the person.
    const left =
      budget === undefined ? commandsLeft(v) : Math.min(commandsLeft(v), budget.commands);
    // A profiled seat without admission does not make or consume pending decisions.
    if (budget !== undefined && left <= 0) {
      trace?.({ phase: "move", purpose: budget.capacityReason, tick: v.tick });
      trace?.({ phase: "buy", purpose: budget.capacityReason, tick: v.tick });
      return cmds;
    }
    const m = v.squads[squad - 1]!.deployed ? move(v, left, budget) : undefined;
    if (m !== undefined) {
      cmds.push(m);
    } else if (!v.squads[squad - 1]!.deployed) {
      trace?.({ phase: "move", purpose: "not_deployed", tick: v.tick });
    }
    const b = buy(v, left - cmds.length, budget);
    if (b !== undefined) {
      cmds.push(b);
    }
    return cmds;
  }
  return {
    useTerrain(t: TerrainView): void {
      terrain = t;
    },
    act(v: View): Command[] {
      return act(v);
    },
    actWithBudget(v: View, budget: GoddessBudget): Command[] {
      return act(v, budget);
    },
  };
}

/** Optional technique wrapper, keeping the original goddess and her RNG intact. */
export function createUltimateGoddess(
  seed: U64 | number | bigint | string,
  params: GoddessParams,
  policy: UltimatePolicy,
  trace?: GoddessTraceSink,
): BudgetedBot {
  return withUltimatePolicy(
    createGoddess(seed, params, trace),
    [params.squad],
    policy,
    params.reactMinSeconds * TICKS_PER_SECOND,
    trace,
  );
}

/** GoddessSeat is one goddess and the squad she is switched on for. */
export interface GoddessSeat {
  readonly bot: Bot;
  readonly squad: number;
}

/**
 * withGoddesses runs a person-like bot (or none) and goddesses in the same
 * run, the way the browser will (#66): a squad whose goddess is on is hers,
 * so the person's commands for it are dropped, and the goddesses' commands
 * come after the person's (0002 §8), in squad order. Used to judge the
 * goddess with some or all squads switched on (#107).
 */
export function withGoddesses(
  person: Bot | null,
  seats: readonly GoddessSeat[],
  ultimateTrial = false,
): Bot {
  const order = [...seats].sort((a, b) => a.squad - b.squad);
  for (let i = 1; i < order.length; i++) {
    if (order[i]!.squad === order[i - 1]!.squad) {
      throw new RangeError(`bots: two goddesses on squad ${order[i]!.squad}`);
    }
  }
  return {
    useTerrain(t: TerrainView): void {
      person?.useTerrain?.(t);
      for (let k = 0; k < order.length; k++) {
        order[k]!.bot.useTerrain?.(t);
      }
    },
    act(v: View): Command[] {
      const cmds: Command[] = [];
      const candidates: Command[] | undefined = ultimateTrial ? [] : undefined;
      if (person !== null) {
        const pc = person.act(v);
        for (let i = 0; i < pc.length; i++) {
          const c = pc[i]!;
          let owned = false;
          for (let k = 0; k < order.length; k++) {
            if (order[k]!.squad === c.squad) {
              owned = true;
              break;
            }
          }
          if (!owned) {
            if (candidates !== undefined && c.type === CommandType.Ultimate) candidates.push(c);
            else cmds.push(c);
          }
        }
      }
      for (let k = 0; k < order.length; k++) {
        const gc = order[k]!.bot.act(v);
        for (let i = 0; i < gc.length; i++) {
          const c = gc[i]!;
          if (
            c.type === CommandType.Buy &&
            c.node === NodeName.Deploy &&
            c.squad !== order[k]!.squad
          )
            continue;
          if (candidates !== undefined && c.type === CommandType.Ultimate) {
            if (c.squad === order[k]!.squad) candidates.push(c);
          } else cmds.push(c);
        }
      }
      if (candidates !== undefined) appendBotUltimate(v, cmds, candidates);
      return cmds;
    },
  };
}

/**
 * goddessSeeds derives one bot seed per goddess from the pairing's bot seed,
 * so goddesses on different squads do not share a stream (rule 02 §2).
 */
export function goddessSeeds(seed: U64 | number | bigint | string, n: number): number[] {
  const r = new BotRng(seed);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(r.intn(0x7fffffff));
  }
  return out;
}
