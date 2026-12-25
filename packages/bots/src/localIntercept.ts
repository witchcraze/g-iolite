import {
  CommandType,
  TICKS_PER_SECOND,
  dist2,
  isqrt,
  onMap,
  within,
  type Command,
  type EnemyView,
  type Vec,
  type View,
} from "@g-iolite/core";
import { THREAT_RADIUS } from "./reactive.js";

const HOLD_RADIUS = 300;
const LOCAL_TICKS = 10 * TICKS_PER_SECOND;
const same = (a: Vec, b: Vec): boolean => a.x === b.x && a.y === b.y;

type ReturnPurpose =
  "local_return_gone" | "local_return_moved" | "local_return_guard" | "local_return_time";

export type LocalInterceptDirective =
  | { readonly seat: number; readonly action: "hold"; readonly enemy: number }
  | {
      readonly seat: number;
      readonly action: "move";
      readonly enemy: number;
      readonly point: Vec;
      readonly purpose: "local_intercept" | ReturnPurpose;
    };

interface Choice {
  readonly enemy: number;
  readonly enemyPos: Vec;
  readonly seat: number;
  readonly point: Vec;
  readonly home: Vec;
}

interface Attempt extends Choice {
  phase: "pending" | "departureReceipt" | "active" | "return" | "returnReceipt" | "returning";
  departedAt?: number;
  returnPurpose?: ReturnPurpose;
}

interface Observation {
  readonly point: Vec;
  readonly attempted: boolean;
  readonly stationary: boolean;
}

function ordinaryRanged(e: EnemyView): boolean {
  return e.kind === "ranged" && (e.owner ?? 0) === 0;
}

function holding(v: View, seat: number): boolean {
  return (
    within(v.squads[seat - 1]!.point, v.guild, HOLD_RADIUS) &&
    v.adventurers.some(
      (a) => a.squad === seat && !a.downed && within(a.pos, v.guild, THREAT_RADIUS),
    )
  );
}

function allHome(v: View, owned: readonly number[]): boolean {
  return owned.every(
    (seat) =>
      same(v.squads[seat - 1]!.point, v.guild) &&
      v.adventurers.every((a) => a.squad !== seat || a.downed || same(a.pos, v.guild)),
  );
}

function outsideGuardRange(v: View, e: EnemyView): boolean {
  return !v.adventurers.some(
    (a) =>
      !a.downed &&
      within(a.pos, v.guild, THREAT_RADIUS) &&
      within(v.squads[a.squad - 1]!.point, v.guild, THREAT_RADIUS) &&
      within(a.pos, e.pos, a.range),
  );
}

// First rounded integer point along the segment, not a terrain path search.
// Exact integer arithmetic (round ties toward +infinity, like #566).
function localPoint(home: Vec, enemy: Vec, range: number): Vec | undefined {
  const d2 = dist2(home, enemy);
  const d = isqrt(d2);
  const length = d * d === d2 ? d : d + 1;
  if (length === 0 || within(home, enemy, range)) return undefined;
  const dx = enemy.x - home.x,
    dy = enemy.y - home.y;
  for (let i = 1; i <= Math.min(length, HOLD_RADIUS); i++) {
    const p = {
      x: home.x + Math.floor((2 * i * dx + length) / (2 * length)),
      y: home.y + Math.floor((2 * i * dy + length) / (2 * length)),
    };
    if (onMap(p) && within(p, home, HOLD_RADIUS - 1) && within(p, enemy, range)) return p;
  }
  return undefined;
}

/** One opt-in same-ID coordination state. Seat bots keep their ordinary
 * reaction timer; this state owns just the target/seat/point and next-View
 * receipt. There is no chase, extra command capacity or return reservation.
 */
export class LocalInterceptPlanner {
  private observed = new Map<number, Observation>();
  private observedTick = -1;
  private attempt: Attempt | undefined;

  private observe(v: View): void {
    const contiguous = this.observedTick + 1 === v.tick;
    const next = new Map<number, Observation>();
    for (const e of v.enemies) {
      if (!ordinaryRanged(e)) continue;
      const old = this.observed.get(e.id);
      next.set(e.id, {
        point: { ...e.pos },
        attempted: old?.attempted === true,
        stationary: contiguous && old !== undefined && same(old.point, e.pos),
      });
    }
    // Never treat a gap while all seats were OFF as uninterrupted observation,
    // or reclaim a seat changed outside this planner during that gap.
    if (!contiguous) this.attempt = undefined;
    this.observed = next;
    this.observedTick = v.tick;
  }

  private choose(v: View, owned: readonly number[]): Choice | undefined {
    if (owned.length < 2 || !allHome(v, owned)) return undefined;
    let best: Choice | undefined;
    let bestDistance = 0;
    for (const e of v.enemies) {
      const seen = this.observed.get(e.id);
      if (
        !seen?.stationary ||
        seen.attempted ||
        !within(e.pos, v.guild, THREAT_RADIUS) ||
        !outsideGuardRange(v, e)
      )
        continue;
      for (const seat of owned) {
        if (!owned.some((other) => other !== seat && holding(v, other))) continue;
        const members = v.adventurers.filter((a) => a.squad === seat && !a.downed);
        if (members.length === 0) continue;
        const range = Math.max(...members.map((a) => a.range));
        const point = localPoint(v.guild, e.pos, range);
        if (point === undefined) continue;
        const distance = dist2(v.guild, point);
        if (
          best === undefined ||
          distance < bestDistance ||
          (distance === bestDistance &&
            (seat < best.seat || (seat === best.seat && e.id < best.enemy)))
        ) {
          best = { seat, enemy: e.id, enemyPos: { ...e.pos }, point, home: { ...v.guild } };
          bestDistance = distance;
        }
      }
    }
    return best;
  }

  update(
    v: View,
    owned: readonly number[],
    capacity: number,
    earlier: readonly Command[],
  ): LocalInterceptDirective | undefined {
    this.observe(v);
    // Do not compete with an already submitted external positional command.
    if (
      earlier.some(
        (c) =>
          owned.includes(c.squad) && (c.type === CommandType.Move || c.type === CommandType.Run),
      )
    ) {
      this.attempt = undefined;
      return undefined;
    }
    let a = this.attempt;
    if (a !== undefined) {
      const order = v.squads[a.seat - 1]!;
      const atPoint = order.order === "move" && same(order.point, a.point);
      const atHome = order.order === "move" && same(order.point, a.home);
      const enemy = v.enemies.find((e) => e.id === a!.enemy && ordinaryRanged(e));
      const others = owned.some((seat) => seat !== a!.seat && holding(v, seat));
      const alive = v.adventurers.filter((x) => x.squad === a!.seat && !x.downed);
      if (!owned.includes(a.seat) || !same(a.home, v.guild)) a = undefined;
      else if (a.phase === "pending") {
        if (
          capacity <= 0 ||
          !others ||
          !allHome(v, owned) ||
          enemy === undefined ||
          !same(enemy.pos, a.enemyPos) ||
          !outsideGuardRange(v, enemy) ||
          !alive.some((x) => within(a!.point, enemy.pos, x.range))
        )
          a = undefined;
      } else if (a.phase === "departureReceipt") {
        if (atPoint) a.phase = "active";
        else a = undefined;
      } else if (a.phase === "returnReceipt") {
        if (atHome) a.phase = "returning";
        else a = undefined;
      } else if (a.phase === "returning") {
        if (!atHome || alive.every((x) => same(x.pos, v.guild))) a = undefined;
      } else if (!atPoint) a = undefined;
      if (a?.phase === "returning" && alive.every((x) => same(x.pos, v.guild))) a = undefined;
      if (a?.phase === "active") {
        const purpose: ReturnPurpose | undefined =
          enemy === undefined
            ? "local_return_gone"
            : !same(enemy.pos, a.enemyPos)
              ? "local_return_moved"
              : !others || alive.length === 0
                ? "local_return_guard"
                : v.tick >= a.departedAt! + LOCAL_TICKS
                  ? "local_return_time"
                  : undefined;
        if (purpose !== undefined) {
          a.phase = "return";
          a.returnPurpose = purpose;
        }
      }
      this.attempt = a;
      // Do not immediately start another intercept on the same tick an old
      // one was canceled/finished. This releases ordinary raid decisions.
      if (a === undefined) return undefined;
    }
    if (a === undefined && capacity > 0) {
      const choice = this.choose(v, owned);
      if (choice !== undefined) {
        this.observed.set(choice.enemy, { ...this.observed.get(choice.enemy)!, attempted: true });
        this.attempt = a = { ...choice, phase: "pending" };
      }
    }
    if (a === undefined) return undefined;
    return a.phase === "pending"
      ? { seat: a.seat, enemy: a.enemy, action: "move", point: a.point, purpose: "local_intercept" }
      : a.phase === "return"
        ? { seat: a.seat, enemy: a.enemy, action: "move", point: a.home, purpose: a.returnPurpose! }
        : { seat: a.seat, enemy: a.enemy, action: "hold" };
  }

  commit(command: Command, submitted: boolean): void {
    const a = this.attempt;
    if (
      a === undefined ||
      command.squad !== a.seat ||
      command.type !== CommandType.Move ||
      command.point === undefined
    )
      return;
    if (a.phase === "pending" && same(command.point, a.point)) {
      if (submitted) {
        a.phase = "departureReceipt";
        a.departedAt = command.tick;
      } else this.attempt = undefined;
    } else if (a.phase === "return" && same(command.point, a.home)) {
      if (submitted) a.phase = "returnReceipt";
      else this.attempt = undefined;
    }
  }
}
