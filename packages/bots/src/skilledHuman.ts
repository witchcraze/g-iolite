import {
  CommandType,
  within,
  type Command,
  type TerrainView,
  type U64,
  type Vec,
  type View,
} from "@g-iolite/core";
import { BotRng } from "./rand.js";
import {
  HOME,
  REACT_MIN_TICKS,
  REACT_MAX_TICKS,
  bestTarget,
  isHome,
  nestById,
  slowest,
  swarmTooLarge,
  targetPos,
  travel,
  type Target,
} from "./reactive.js";
import { commandsLeft, recruit, upgrade, type Bot, type Purchase } from "./types.js";

const THREAT_DISTANCE = 1500;
const HOME_RADIUS = 300;
const RETARGET_DISTANCE = 300;
const SAFE_THREAT = 5;
const RETURN_THREAT = 10;
const RAID_MAX_SECONDS = 40;

interface Squad {
  q: number;
  members: number;
  live: number;
  attack: number;
  power: number;
  sx: number;
  sy: number;
  speed: number;
  atHome: boolean;
  pos?: Vec;
}

/** Observe all four squads once when deciding a movement. Keep no references to View. */
function squadsOf(v: View): Squad[] {
  const all: Squad[] = v.squads.map((s, i) => ({
    q: i + 1,
    members: s.members,
    live: 0,
    attack: 0,
    power: 0,
    sx: 0,
    sy: 0,
    speed: 0,
    atHome: within(s.point, v.guild, HOME_RADIUS),
  }));
  for (const a of v.adventurers) {
    if (a.downed) continue;
    const s = all[a.squad - 1]!;
    s.live++;
    s.attack += a.attack;
    s.power += Math.trunc((a.attack * 1000) / Math.max(1, a.interval));
    s.sx += a.pos.x;
    s.sy += a.pos.y;
    s.speed = slowest(s.speed, a.job);
  }
  for (const s of all) {
    if (s.live > 0) {
      s.pos = { x: Math.trunc(s.sx / s.live), y: Math.trunc(s.sy / s.live) };
    }
  }
  return all;
}

interface ShoppingPick {
  purchase: Purchase;
  members: number;
  recruit: boolean;
}

/** One purchase across the whole party; among equal recruits, fill the smallest squad. */
function buy(v: View): Command | undefined {
  let best: ShoppingPick | undefined;
  for (let i = 0; i < v.squads.length; i++) {
    const members = v.squads[i]!.members;
    const cands: ShoppingPick[] = [{ purchase: recruit(v, i + 1), members, recruit: true }];
    if (members > 0) cands.push({ purchase: upgrade(v, i + 1), members, recruit: false });
    for (const c of cands) {
      const cost = c.purchase.cost;
      if (cost <= 0 || cost > v.loot) continue;
      if (
        best === undefined ||
        cost < best.purchase.cost ||
        (cost === best.purchase.cost &&
          ((c.recruit && !best.recruit) ||
            (c.recruit === best.recruit && c.members < best.members)))
      ) {
        best = c;
      }
    }
  }
  return best?.purchase.cmd;
}

/**
 * A single human-like commander (#112), not a pairing of adjutants. She
 * considers every squad for the expedition, checks the defense left at home,
 * continues to a new target while safe, and buys centrally for the whole team.
 * Only tactical decisions wait the human reaction time; purchases use the
 * visible offer and remaining shared command budget.
 */
export function createSkilledHuman(seed: U64 | number | bigint | string): Bot {
  let terrain: TerrainView | null = null;
  let nextThink = 0;
  let raid = 0;
  let goal: Target = HOME;
  let goalPoint: Vec | null = null;
  const rng = new BotRng(seed);

  function move(v: View, all: readonly Squad[]): Command | undefined {
    let threat = 0;
    for (const e of v.enemies) {
      if (within(e.pos, v.guild, THREAT_DISTANCE)) threat += e.hp;
    }
    const guardOf = (q: number) =>
      all.reduce((sum, s) => sum + (s.q !== q && s.atHome ? s.attack : 0), 0);
    const safe = (guard: number, ratio: number) => guard > 0 && threat <= guard * ratio;
    const order = (q: number, point: Vec): Command => ({
      tick: v.tick,
      type: CommandType.Run,
      squad: q,
      point: { x: point.x, y: point.y },
    });
    const targetFor = (sq: Squad, pos: Vec): Target =>
      bestTarget(v, pos, sq.live, sq.attack, RAID_MAX_SECONDS, true, sq.speed, terrain);

    if (raid !== 0) {
      const sq = all[raid - 1]!;
      const target = targetPos(v, goal);
      const invalid =
        target === undefined ||
        (goal.nest !== 0 &&
          (!nestById(v, goal.nest)?.open || swarmTooLarge(v, goal.nest, sq.live)));
      // Chain to another target without a needless trip home, provided the
      // defenders can still hold the guild.
      if (invalid && sq.live > 0 && sq.pos !== undefined && safe(guardOf(raid), SAFE_THREAT)) {
        const t = targetFor(sq, sq.pos);
        const p = targetPos(v, t);
        if (!isHome(t) && p !== undefined) {
          goal = t;
          goalPoint = { x: p.x, y: p.y };
          return order(raid, p);
        }
      }
      if (
        sq.live * 2 < sq.members ||
        sq.live === 0 ||
        !safe(guardOf(raid), RETURN_THREAT) ||
        invalid
      ) {
        const q = raid;
        raid = 0;
        goal = HOME;
        goalPoint = null;
        if (!sq.atHome) return order(q, v.guild);
      } else if (
        goal.enemy !== 0 &&
        target !== undefined &&
        goalPoint !== null &&
        !within(target, goalPoint, RETARGET_DISTANCE)
      ) {
        goalPoint = { x: target.x, y: target.y };
        return order(raid, target);
      } else if (sq.atHome && goalPoint !== null) {
        // Recover an expedition order that was rejected at the command cap.
        return order(raid, goalPoint);
      } else {
        return undefined;
      }
    }

    // Evaluate every possible raiding squad using the attack remaining on
    // defense and an estimate of time to both travel and defeat its target.
    let chosen: { sq: Squad; t: Target; p: Vec; ticks: number } | undefined;
    for (const sq of all) {
      if (
        sq.live < Math.min(2, v.squad_limit ?? 2) ||
        sq.live !== sq.members ||
        sq.pos === undefined ||
        !safe(guardOf(sq.q), SAFE_THREAT)
      )
        continue;
      const t = targetFor(sq, sq.pos);
      if (isHome(t)) continue;
      const p = targetPos(v, t);
      if (p === undefined) continue;
      const hp =
        t.nest !== 0
          ? (nestById(v, t.nest)?.hp ?? 0)
          : (v.apexes.find((a) => a.present && a.id === t.enemy)?.hp ?? 0);
      const ticks =
        Math.trunc(travel(v, terrain, sq.pos, p) / Math.max(1, sq.speed)) +
        Math.trunc((hp * 1000) / Math.max(1, sq.power));
      if (chosen === undefined || ticks < chosen.ticks) chosen = { sq, t, p, ticks };
    }
    if (chosen !== undefined) {
      raid = chosen.sq.q;
      goal = chosen.t;
      goalPoint = { x: chosen.p.x, y: chosen.p.y };
      return order(raid, chosen.p);
    }
    return undefined;
  }

  return {
    useTerrain(t: TerrainView): void {
      terrain = t;
    },
    act(v: View): Command[] {
      let left = commandsLeft(v);
      if (left <= 0) return [];
      const out: Command[] = [];
      if (v.tick >= nextThink) {
        // One human revisits the tactical map every 1–2 seconds.
        nextThink = v.tick + REACT_MIN_TICKS + rng.intn(REACT_MAX_TICKS - REACT_MIN_TICKS + 1);
        const m = move(v, squadsOf(v));
        if (m !== undefined) {
          out.push(m);
          left--;
        }
      }
      if (left > 0 && v.economy_rules !== "none") {
        const c = buy(v);
        if (c !== undefined) out.push(c);
      }
      return out;
    },
  };
}
