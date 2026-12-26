import {
  CommandType,
  TICKS_PER_SECOND,
  defaultContent,
  dist,
  jobIndex,
  walkToGuild,
  within,
  type Command,
  type NestView,
  type TerrainView,
  type U64,
  type Vec,
  type View,
} from "@g-iolite/core";
import { BotRng } from "./rand.js";
import {
  buyCheapest,
  commandsLeft,
  hasPurchasingEconomy,
  recruit,
  upgrade,
  type Bot,
  type Purchase,
} from "./types.js";

export interface ReactiveParams {
  readonly dangerSeconds: number;
  readonly safeSeconds: number;
  readonly maxRaidSeconds: number;
}

export interface ReactiveOpts {
  readonly noDelay?: boolean;
  readonly noNest?: boolean;
}

export const DEFAULT_REACTIVE: ReactiveParams = {
  dangerSeconds: 10,
  safeSeconds: 5,
  maxRaidSeconds: 40,
};

export interface Target {
  readonly nest: number;
  readonly enemy: number;
}

export const HOME: Target = { nest: 0, enemy: 0 };

export function sameTarget(a: Target, b: Target): boolean {
  return a.nest === b.nest && a.enemy === b.enemy;
}

export function isHome(t: Target): boolean {
  return t.nest === 0 && t.enemy === 0;
}

interface PendingMove {
  readonly tick: number;
  readonly to: Target;
}

const RAID_SQUAD = 2;
const GUARD_SQUAD = 1;

export const THREAT_RADIUS = 1500;
const SWARM_PER_RAIDER = 3;
const MIN_RAIDERS = 2;

/**
 * Whether a squad at home may head out for a raid, apart from how safe the
 * guild is (#143). A squad needs MIN_RAIDERS members. Where the setup's
 * per-squad limit is lower than that, a full squad will do, but only while
 * another squad holds the guild (holding, that squad's attack, is not 0): a
 * lone adventurer stays home.
 */
export function mayHeadOut(v: View, alive: number, members: number, holding: number): boolean {
  if (alive < members) {
    return false;
  }
  if (v.squad_limit !== undefined && v.squad_limit < MIN_RAIDERS) {
    return alive >= v.squad_limit && holding > 0;
  }
  return alive >= MIN_RAIDERS;
}

export const REACT_MIN_TICKS = 1 * TICKS_PER_SECOND;
export const REACT_MAX_TICKS = 2 * TICKS_PER_SECOND;

// Used when no job's speed is known (an empty squad); the warrior's speed (#125).
const FALLBACK_SPEED_PER_TICK = 14;
// A Hikui kill fills a whole depth, a nest half of one (#99): weigh raid time by that.
const HIKUI_WORTH = 2;
export const RETARGET_DIST = 300;

const CONTENT = defaultContent();

/**
 * Speed per tick of the job named in a View, from the content table (#125).
 * Bots read the table, not the setup's adventurer_speed_percent: this only
 * ranks raid targets, so a rough value is enough.
 */
export function jobSpeed(job: string): number {
  const i = jobIndex(CONTENT, job);
  return i >= 0 ? CONTENT.jobs[i]!.speed : FALLBACK_SPEED_PER_TICK;
}

/** Folds one more member into a squad's speed: a squad gets there with its slowest member. */
export function slowest(speed: number, job: string): number {
  const s = jobSpeed(job);
  return speed === 0 || s < speed ? s : speed;
}

export function nestById(v: View, id: number): NestView | undefined {
  for (let i = 0; i < v.nests.length; i++) {
    const n = v.nests[i]!;
    if (n.id === id) {
      return n;
    }
  }
  return undefined;
}

export function targetPos(v: View, t: Target): Vec | undefined {
  if (t.nest !== 0) {
    const n = nestById(v, t.nest);
    return n !== undefined ? n.pos : undefined;
  }
  if (t.enemy !== 0) {
    for (let i = 0; i < v.enemies.length; i++) {
      const e = v.enemies[i]!;
      if (e.id === t.enemy) {
        return e.pos;
      }
    }
    return undefined;
  }
  return v.guild;
}

export function swarmTooLarge(v: View, nest: number, alive: number): boolean {
  let n = 0;
  for (let i = 0; i < v.markers.length; i++) {
    const m = v.markers[i]!;
    if (m.nest === nest && m.swarm) {
      n += m.count;
    }
  }
  return n > alive * SWARM_PER_RAIDER;
}

/**
 * Distance a raid walks from `from` to `pos`. With terrain it is at least the gap
 * between their walks to the guild (#151): a target behind blocked ground counts as
 * farther than it looks.
 */
export function travel(v: View, terrain: TerrainView | null, from: Vec, pos: Vec): number {
  const d = dist(from, pos);
  if (terrain === null) return d;
  const gap = walkToGuild(terrain, v.guild, pos) - walkToGuild(terrain, v.guild, from);
  const g = gap < 0 ? -gap : gap;
  return g > d ? g : d;
}

export function bestTarget(
  v: View,
  from: Vec,
  alive: number,
  attack: number,
  maxRaidSeconds: number,
  nests: boolean,
  speed: number,
  terrain: TerrainView | null = null,
  /** Targets farther to walk than this are left alone. */
  maxTravel = Number.MAX_SAFE_INTEGER,
  /** Optional small mismatch penalty for comparable, already viable nests (#415). */
  nestPenalty?: (nest: NestView) => number,
  /** Optional same-ID coordination tie-break; no additional target is made viable. */
  coordinationPenalty?: (nest: NestView) => number,
  /** #154 only: old targets retain default ranking and viability. */
  hikuiWorth = HIKUI_WORTH,
  /** #522 explicit debug only. Invoked when an already covered nest is
   * replaced by another old-viable, uncovered nest inside the raid-time budget. */
  onDisperse?: () => void,
): Target {
  const perTick = speed > 0 ? speed : FALLBACK_SPEED_PER_TICK;
  if (attack <= 0) {
    return HOME;
  }
  let best: Target = HOME;
  let bestTicks = 0;
  // No extra array or computations for the legacy route.
  const candidates: { nest: NestView; ticks: number; way: number }[] | undefined =
    nestPenalty === undefined && coordinationPenalty === undefined ? undefined : [];

  const consider = (t: Target, pos: Vec, hp: number, worth: number, nest?: NestView): void => {
    if (hp > attack * maxRaidSeconds) {
      return;
    }
    const way = travel(v, terrain, from, pos);
    if (way > maxTravel) {
      return;
    }
    const ticks = Math.trunc(
      (Math.trunc(way / perTick) + Math.trunc((hp * TICKS_PER_SECOND) / attack)) / worth,
    );
    if (
      candidates !== undefined &&
      nest !== undefined &&
      (nest.composition !== undefined || coordinationPenalty !== undefined)
    ) {
      candidates.push({ nest, ticks, way });
    }
    if (isHome(best) || ticks < bestTicks) {
      best = t;
      bestTicks = ticks;
    }
  };

  // While the map is full of Hikui the depth gauge stops, so only Hikui are worth a raid.
  const nestsWorth = nests && !v.depth_stopped;
  for (let i = 0; nestsWorth && i < v.nests.length; i++) {
    const n = v.nests[i]!;
    if (n.open && !swarmTooLarge(v, n.id, alive)) {
      consider({ nest: n.id, enemy: 0 }, n.pos, n.hp, 1, n);
    }
  }

  // Hikui (灯喰い, #99): standing ones, counted with their escorts.
  for (let i = 0; i < v.apexes.length; i++) {
    const a = v.apexes[i]!;
    if (!a.present) {
      continue;
    }
    let hp = a.hp;
    for (let k = 0; k < v.enemies.length; k++) {
      const esc = v.enemies[k]!;
      if (esc.owner === a.id) {
        hp += esc.hp;
      }
    }
    consider({ nest: 0, enemy: a.id }, a.pos, hp, hikuiWorth);
  }

  // Preserve the old winner if it was a Hikui, and never admit a distant or
  // unsafe target. Only compare near-equal eligible nests (at most 10% more
  // original raid time AND travel). This also leaves active raids alone.
  if (best.nest !== 0 && candidates !== undefined) {
    const baseline = candidates.find((c) => c.nest.id === best.nest);
    if (baseline !== undefined) {
      let chosen = baseline;
      const rank = (c: typeof baseline) =>
        c.ticks +
        Math.trunc(
          (c.ticks * ((nestPenalty?.(c.nest) ?? 0) + (coordinationPenalty?.(c.nest) ?? 0))) / 1000,
        );
      let chosenRank = rank(chosen);
      for (const c of candidates) {
        if (
          c.ticks > baseline.ticks + Math.trunc(baseline.ticks / 10) ||
          c.way > baseline.way + Math.trunc(baseline.way / 10)
        )
          continue;
        const r = rank(c);
        if (r < chosenRank || (r === chosenRank && c.ticks < chosen.ticks)) {
          chosen = c;
          chosenRank = r;
        }
      }
      // The old tie-break remains the first choice. For the explicit trial,
      // only widen the search if that choice already has nominal coverage.
      // A second front must independently pass all old viability tests above,
      // and its approximate travel + attack time must fit the existing raid
      // budget. No new target gets admitted and a Hikui winner is unchanged.
      if (onDisperse !== undefined && (coordinationPenalty?.(chosen.nest) ?? 0) > 0) {
        let alternate: typeof chosen | undefined;
        let alternateRank = Number.MAX_SAFE_INTEGER;
        const limit = maxRaidSeconds * TICKS_PER_SECOND;
        for (const c of candidates) {
          if (
            (coordinationPenalty?.(c.nest) ?? 0) > 0 ||
            c.ticks > limit ||
            c.way > limit * perTick
          )
            continue;
          const r = rank(c);
          if (
            alternate === undefined ||
            r < alternateRank ||
            (r === alternateRank && c.ticks < alternate.ticks)
          ) {
            alternate = c;
            alternateRank = r;
          }
        }
        if (alternate !== undefined) {
          chosen = alternate;
          onDisperse();
        }
      }
      return { nest: chosen.nest.id, enemy: 0 };
    }
  }
  return best;
}

export function createReactive(seed: U64 | number | bigint | string): Bot {
  return createReactiveOpts(seed, {});
}

export function createReactiveOpts(
  seed: U64 | number | bigint | string,
  opts: ReactiveOpts,
  params: ReactiveParams = DEFAULT_REACTIVE,
): Bot {
  const rng = new BotRng(seed);
  const noDelay = opts.noDelay ?? false;
  const noNest = opts.noNest ?? false;

  let terrain: TerrainView | null = null;
  let out: Target = HOME;
  let outPos: Vec = { x: 0, y: 0 };
  let pending: PendingMove | undefined;
  let buyWaiting = false;
  let buyAt = 0;

  function delay(): number {
    if (noDelay) {
      return 0;
    }
    return REACT_MIN_TICKS + rng.intn(REACT_MAX_TICKS - REACT_MIN_TICKS + 1);
  }

  function tooRisky(v: View, t: Target, alive: number): boolean {
    if (t.nest === 0) {
      return false;
    }
    const n = nestById(v, t.nest);
    return n === undefined || !n.open || swarmTooLarge(v, t.nest, alive);
  }

  function decide(v: View): Target {
    let alive = 0;
    const members = v.squads[RAID_SQUAD - 1]!.members;
    let attack = 0;
    let sx = 0;
    let sy = 0;
    let speed = 0;
    let guard = 0;

    for (let i = 0; i < v.adventurers.length; i++) {
      const a = v.adventurers[i]!;
      if (a.downed) {
        continue;
      }
      if (a.squad === RAID_SQUAD) {
        alive++;
        attack += a.attack;
        sx += a.pos.x;
        sy += a.pos.y;
        speed = slowest(speed, a.job);
      } else if (a.squad === GUARD_SQUAD) {
        guard += a.attack;
      }
    }

    let threat = 0;
    for (let i = 0; i < v.enemies.length; i++) {
      const e = v.enemies[i]!;
      // Threat stays a straight radius: counting it on foot left raids out while
      // enemies behind a wall closed in (seeds 1-100 and 101-200, #151).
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
      if (pos !== undefined && !tooRisky(v, out, alive)) {
        return out;
      }
      if (pos !== undefined) {
        return HOME;
      }
      if (!safe || alive === 0) {
        return HOME;
      }
    } else if (!safe || !mayHeadOut(v, alive, members, guard)) {
      return HOME;
    }

    const from: Vec = { x: Math.trunc(sx / alive), y: Math.trunc(sy / alive) };
    return bestTarget(v, from, alive, attack, params.maxRaidSeconds, !noNest, speed, terrain);
  }

  function move(v: View): Command | undefined {
    const want = decide(v);
    if (sameTarget(want, out)) {
      pending = undefined;
      const p = targetPos(v, want);
      if (
        p !== undefined &&
        want.enemy !== 0 &&
        !within(p, outPos, RETARGET_DIST) &&
        commandsLeft(v) > 0
      ) {
        outPos = { x: p.x, y: p.y };
        return { tick: v.tick, type: CommandType.Run, squad: RAID_SQUAD, point: outPos };
      }
    } else if (pending === undefined || !sameTarget(pending.to, want)) {
      pending = { tick: v.tick + delay(), to: want };
    }

    if (pending === undefined || v.tick < pending.tick || commandsLeft(v) <= 0) {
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
    return { tick: v.tick, type: CommandType.Run, squad: RAID_SQUAD, point: outPos };
  }

  function buy(v: View, left: number, cands: readonly Purchase[]): Command | undefined {
    const c = buyCheapest(v, left, cands);
    if (c === undefined) {
      buyWaiting = false;
      return undefined;
    }
    if (noDelay) {
      buyWaiting = false;
      return c;
    }
    if (!buyWaiting) {
      buyWaiting = true;
      buyAt = v.tick + delay();
    }
    if (v.tick < buyAt) {
      return undefined;
    }
    buyWaiting = false;
    return c;
  }

  return {
    useTerrain(t: TerrainView): void {
      terrain = t;
    },
    act(v: View): Command[] {
      const cmds: Command[] = [];
      // A setup with one squad (#121) has no raid squad: the bot only holds
      // the guild with squad 1 and buys for it.
      const hasRaid = v.squads.length >= RAID_SQUAD;
      const m = v.squads[RAID_SQUAD - 1]?.deployed ? move(v) : undefined;
      if (m !== undefined) {
        cmds.push(m);
      }
      if (!hasPurchasingEconomy(v)) return cmds;
      const guard = v.squads[GUARD_SQUAD - 1]!.members;
      const raid = hasRaid ? v.squads[RAID_SQUAD - 1]!.members : 0;
      const to =
        !hasRaid || !v.squads[GUARD_SQUAD - 1]!.deployed || guard < raid ? GUARD_SQUAD : RAID_SQUAD;
      const left = commandsLeft(v) - cmds.length;
      const cands: Purchase[] = [recruit(v, to), upgrade(v, RAID_SQUAD), upgrade(v, GUARD_SQUAD)];
      const b = buy(v, left, cands);
      if (b !== undefined) {
        cmds.push(b);
      }
      return cmds;
    },
  };
}
