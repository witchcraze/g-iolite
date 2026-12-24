import {
  CommandType,
  TERRAIN_CELL,
  dist,
  routeToGuild,
  walkToGuild,
  type Command,
  type TerrainView,
  type Vec,
  type View,
} from "@g-iolite/core";
import { createGatherMix } from "./gather.js";
import { commandsLeft, type Bot } from "./types.js";

/** How far from the guild a road is held: 9 to 19 s of walking at 100 map units a second (#304). */
const HOLD_NEAR = 900;
const HOLD_FAR = 1900;
/** A road counts as passing a place when it comes this close, about the reach of a squad there. */
const PASS_RANGE = TERRAIN_CELL;
const SAMPLE_STEP = TERRAIN_CELL / 2;

/** Points along the enemies' road from `from` to the guild, in the band where roads are held. */
function heldPart(t: TerrainView | null, guild: Vec, from: Vec): Vec[] {
  const road = t === null ? [from, guild] : routeToGuild(t, guild, from);
  const out: Vec[] = [];
  for (let i = 1; i < road.length; i++) {
    const a = road[i - 1]!;
    const b = road[i]!;
    const steps = Math.max(1, Math.trunc(dist(a, b) / SAMPLE_STEP));
    for (let k = 0; k < steps; k++) {
      const p = {
        x: a.x + Math.trunc(((b.x - a.x) * k) / steps),
        y: a.y + Math.trunc(((b.y - a.y) * k) / steps),
      };
      const walk = t === null ? dist(p, guild) : walkToGuild(t, guild, p);
      if (walk >= HOLD_NEAR && walk <= HOLD_FAR) {
        out.push(p);
      }
    }
  }
  return out;
}

function comesNear(road: readonly Vec[], p: Vec): number {
  let near = PASS_RANGE + 1;
  for (const q of road) {
    near = Math.min(near, dist(p, q));
  }
  return near;
}

/**
 * The place most of the roads pass, or undefined when no road has a part in
 * the band. Between places with the same number of roads, the one where the
 * roads come closest together, then the first: roads are in the order of the
 * nests, each from its nest to the guild.
 */
export function busiestPlace(roads: readonly (readonly Vec[])[]): Vec | undefined {
  let best: Vec | undefined;
  let bestCount = 0;
  let bestSpread = 0;
  for (const road of roads) {
    for (const p of road) {
      let count = 0;
      let spread = 0;
      for (const other of roads) {
        const near = comesNear(other, p);
        if (near <= PASS_RANGE) {
          count++;
          spread += near;
        }
      }
      if (count > bestCount || (count === bestCount && spread < bestSpread)) {
        best = p;
        bestCount = count;
        bestSpread = spread;
      }
    }
  }
  return best;
}

/**
 * Places for up to `squads` squads, one each: every time the busiest place of
 * the roads that no place before it holds. Fewer when the roads run out.
 */
export function placesToHold(roads: readonly (readonly Vec[])[], squads: number): Vec[] {
  const places: Vec[] = [];
  let left = roads;
  while (places.length < squads) {
    const place = busiestPlace(left);
    if (place === undefined) {
      break;
    }
    places.push(place);
    left = left.filter((road) => comesNear(road, place) > PASS_RANGE);
  }
  return places;
}

/**
 * HoldRoads keeps squad 1 at the guild and spreads the others over the open
 * nests' roads, each where most of the roads not held yet pass
 * (prototype-spec §6.1, #304). It buys like "always gather and mix", so the two
 * differ only in where the squads stand. A squad without a road to hold is at
 * the guild, so with one squad it is the same bot.
 */
export function createHoldRoads(): Bot {
  const buyer = createGatherMix();
  let terrain: TerrainView | null = null;
  let openNests = "";
  let places: Vec[] = [];
  /** Where each squad was last sent; undefined while it stands at the guild. */
  const sent: (Vec | undefined)[] = [];
  return {
    act(v: View): Command[] {
      const buys = buyer.act(v);
      if (v.squads.length < 2) {
        return buys;
      }
      const open = v.nests.filter((n) => n.open);
      const key = open.map((n) => n.id).join();
      if (key !== openNests) {
        openNests = key;
        const roads = open.map((n) => heldPart(terrain, v.guild, n.pos));
        places = placesToHold(roads, v.squads.length - 1);
      }
      const cmds: Command[] = [];
      // The purchase comes first, as in "always gather and mix".
      let left = commandsLeft(v) - buys.length;
      for (let q = 2; q <= v.squads.length && left > 0; q++) {
        if (!v.squads[q - 1]!.deployed) continue;
        const at = sent[q];
        const place = places[q - 2];
        if (at?.x === place?.x && at?.y === place?.y) {
          continue;
        }
        sent[q] = place;
        const p = place ?? v.guild;
        cmds.push({ tick: v.tick, type: CommandType.Move, squad: q, point: { x: p.x, y: p.y } });
        left--;
      }
      return [...buys, ...cmds];
    },
    useTerrain(t: TerrainView): void {
      terrain = t;
    },
  };
}
