import {
  CommandType,
  SQUAD_COUNT,
  TICKS_PER_SECOND,
  within,
  type Command,
  type U64,
  type Vec,
  type View,
} from "@g-iolite/core";
import { BotRng } from "./rand.js";
import {
  DEFAULT_REACTIVE,
  HOME,
  MIN_RAIDERS,
  REACT_MAX_TICKS,
  REACT_MIN_TICKS,
  RETARGET_DIST,
  THREAT_RADIUS,
  bestTarget,
  isHome,
  sameTarget,
  swarmTooLarge,
  targetPos,
  type Target,
} from "./reactive.js";
import { commandsLeft, recruit, upgrade, type Bot, type Purchase } from "./types.js";

/**
 * GoddessParams is one goddess's personality (#92, #107): which squad she
 * looks after and how freely she spends. The M2 goddess has one personality,
 * DEFAULT_GODDESS; more come with #91.
 */
export interface GoddessParams {
  /** The one squad (1..SQUAD_COUNT) she commands. She never touches another. */
  readonly squad: number;
  /** She buys at most once in this many seconds. */
  readonly buyIntervalSeconds: number;
  /** She buys only when ともしび is at least this percent of the price. */
  readonly buyReservePct: number;
  /** Commands of each minute's cap she leaves unused for the person. */
  readonly leaveCommands: number;
  readonly dangerSeconds: number;
  readonly safeSeconds: number;
  readonly maxRaidSeconds: number;
}

/** DEFAULT_GODDESS is the gentle M2 goddess (#107). Values are provisional. */
export const DEFAULT_GODDESS: GoddessParams = {
  squad: 2,
  buyIntervalSeconds: 10,
  buyReservePct: 200,
  leaveCommands: 10,
  dangerSeconds: DEFAULT_REACTIVE.dangerSeconds,
  safeSeconds: DEFAULT_REACTIVE.safeSeconds,
  maxRaidSeconds: DEFAULT_REACTIVE.maxRaidSeconds,
};

interface PendingMove {
  readonly tick: number;
  readonly to: Target;
}

function checkParams(p: GoddessParams): void {
  if (!Number.isSafeInteger(p.squad) || p.squad < 1 || p.squad > SQUAD_COUNT) {
    throw new RangeError(`bots: goddess squad must be 1..${SQUAD_COUNT} (got ${p.squad})`);
  }
  for (const [name, val] of [
    ["buyIntervalSeconds", p.buyIntervalSeconds],
    ["buyReservePct", p.buyReservePct],
    ["leaveCommands", p.leaveCommands],
    ["dangerSeconds", p.dangerSeconds],
    ["safeSeconds", p.safeSeconds],
    ["maxRaidSeconds", p.maxRaidSeconds],
  ] as const) {
    if (!Number.isSafeInteger(val) || val < 0) {
      throw new RangeError(`bots: goddess ${name} must be a non-negative integer (got ${val})`);
    }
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
): Bot {
  checkParams(params);
  const rng = new BotRng(seed);
  const squad = params.squad;
  const buyInterval = params.buyIntervalSeconds * TICKS_PER_SECOND;

  let out: Target = HOME;
  let outPos: Vec = { x: 0, y: 0 };
  let pending: PendingMove | undefined;
  let nextBuy = 0;
  let buyWaiting = false;
  let buyAt = 0;

  function delay(): number {
    return REACT_MIN_TICKS + rng.intn(REACT_MAX_TICKS - REACT_MIN_TICKS + 1);
  }

  function decide(v: View): Target {
    const members = v.squads[squad - 1]!.members;
    let alive = 0;
    let attack = 0;
    let sx = 0;
    let sy = 0;
    let guard = 0;
    for (let i = 0; i < v.adventurers.length; i++) {
      const a = v.adventurers[i]!;
      if (a.downed) {
        continue;
      }
      if (a.squad === squad) {
        alive++;
        attack += a.attack;
        sx += a.pos.x;
        sy += a.pos.y;
      } else if (within(a.pos, v.guild, THREAT_RADIUS)) {
        // Only other squads near the guild hold it; one sent out does not (#107 review).
        guard += a.attack;
      }
    }

    let threat = 0;
    for (let i = 0; i < v.enemies.length; i++) {
      const e = v.enemies[i]!;
      if (within(e.pos, v.guild, THREAT_RADIUS)) {
        threat += e.hp;
      }
    }
    const danger = threat > guard * params.dangerSeconds;
    const safe = threat <= guard * params.safeSeconds;

    if (!isHome(out)) {
      const pos = targetPos(v, out);
      if (danger || alive * 2 < members) {
        return HOME;
      }
      if (pos !== undefined && !(out.nest !== 0 && tooRisky(v, out.nest, alive))) {
        return out;
      }
      if (pos !== undefined || !safe || alive === 0) {
        return HOME;
      }
    } else if (alive < MIN_RAIDERS || alive < members || !safe) {
      return HOME;
    }

    const from: Vec = { x: Math.trunc(sx / alive), y: Math.trunc(sy / alive) };
    return bestTarget(v, from, alive, attack, params.maxRaidSeconds, true);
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

  function move(v: View, left: number): Command | undefined {
    const want = decide(v);
    if (sameTarget(want, out)) {
      pending = undefined;
      const p = targetPos(v, want);
      if (p !== undefined && want.enemy !== 0 && !within(p, outPos, RETARGET_DIST) && left > 0) {
        outPos = { x: p.x, y: p.y };
        return { tick: v.tick, type: CommandType.Run, squad, point: outPos };
      }
    } else if (pending === undefined || !sameTarget(pending.to, want)) {
      pending = { tick: v.tick + delay(), to: want };
    }

    if (pending === undefined || v.tick < pending.tick || left <= 0) {
      return undefined;
    }
    const p = targetPos(v, pending.to);
    if (p === undefined) {
      pending = undefined;
      return undefined;
    }
    out = pending.to;
    outPos = { x: p.x, y: p.y };
    pending = undefined;
    return { tick: v.tick, type: CommandType.Run, squad, point: outPos };
  }

  function buy(v: View, left: number): Command | undefined {
    if (left <= 0 || v.tick < nextBuy) {
      return undefined;
    }
    const cands: Purchase[] = [recruit(v, squad), upgrade(v, squad)];
    let best: Purchase | undefined;
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i]!;
      if (c.cost > 0 && (best === undefined || c.cost < best.cost)) {
        best = c;
      }
    }
    if (best === undefined || v.loot * 100 < best.cost * params.buyReservePct) {
      buyWaiting = false;
      return undefined;
    }
    // Same 1-2 s reaction delay as her moves and the reactive bot's buys.
    if (!buyWaiting) {
      buyWaiting = true;
      buyAt = v.tick + delay();
    }
    if (v.tick < buyAt) {
      return undefined;
    }
    buyWaiting = false;
    nextBuy = v.tick + buyInterval;
    return best.cmd;
  }

  return {
    act(v: View): Command[] {
      const cmds: Command[] = [];
      const left = commandsLeft(v) - params.leaveCommands;
      const m = move(v, left);
      if (m !== undefined) {
        cmds.push(m);
      }
      const b = buy(v, left - cmds.length);
      if (b !== undefined) {
        cmds.push(b);
      }
      return cmds;
    },
  };
}

/**
 * withGoddess runs a person-like bot and a goddess in the same run, the way
 * the browser will (#66): the person cannot command the goddess's squad, so
 * the person's commands for it are dropped, and the goddess's commands come
 * after the person's (0002 §8). Used to judge the goddess (#107).
 */
export function withGoddess(person: Bot, goddess: Bot, goddessSquad: number): Bot {
  return {
    act(v: View): Command[] {
      const cmds: Command[] = [];
      const pc = person.act(v);
      for (let i = 0; i < pc.length; i++) {
        if (pc[i]!.squad !== goddessSquad) {
          cmds.push(pc[i]!);
        }
      }
      const gc = goddess.act(v);
      for (let i = 0; i < gc.length; i++) {
        cmds.push(gc[i]!);
      }
      return cmds;
    },
  };
}
