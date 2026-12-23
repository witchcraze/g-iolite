import type { Vec } from "./command.js";
import { dist2, isqrt, polar, type Rng } from "./num.js";
import { MAP_HALF_SIZE } from "./tuning.js";

// Terrain and routes (prototype-spec §3.5, #124, #150).
//
// The map is a grid of square cells. A cell is open, slow (walkers in it move at
// terrain_slow_percent of their speed) or blocked (nobody enters it). Each run
// builds its grid once from its seed (terrainMap.ts). Routes are computed once per target cell
// (the guild, a squad's destination, a detour waypoint) as a field: every cell
// knows its next cell toward the target, so a walker's step costs a lookup, not
// a search. Everything is integer arithmetic, so the same input gives the same
// result (rule 02 §2).

/** Side of one terrain cell in map units (2 seconds of a normal enemy's walk). */
export const TERRAIN_CELL = 200;
/** Cells along one side of the map. */
export const TERRAIN_SIZE = (2 * MAP_HALF_SIZE) / TERRAIN_CELL;
/** Map coordinate of the left (and top) edge of the grid. */
export const TERRAIN_ORIGIN = -MAP_HALF_SIZE;

export const Ground = {
  Open: 0,
  Slow: 1,
  Blocked: 2,
} as const;

export type GroundValue = (typeof Ground)[keyof typeof Ground];

const CELLS = TERRAIN_SIZE * TERRAIN_SIZE;
const HALF = TERRAIN_CELL / 2;
const ORTH = TERRAIN_CELL;
const DIAG = 283; // TERRAIN_CELL * sqrt(2), rounded
const UNREACHED = 0x7fffffff;
/** Distance between the samples of a line-of-sight check. */
const SIGHT_STEP = HALF;
/** How far from the wanted walk a place may lie, in cost units (1.5 seconds). */
const WALK_TOLERANCE = 150;
/** How far past its farthest needed cell a bounded Field search goes, in cost units. */
const SEARCH_MARGIN = 3 * TERRAIN_CELL;
/** Route fields kept per run (squad destinations and detour waypoints). */
const FIELD_CACHE = 20;

/** The rectangle nests, Hikui, and orders stay in (prototype-spec §3.6). Walkers may leave it. */
export interface PlayArea {
  readonly min_x: number;
  readonly max_x: number;
  readonly min_y: number;
  readonly max_y: number;
}

const WHOLE_MAP: PlayArea = {
  min_x: -MAP_HALF_SIZE,
  max_x: MAP_HALF_SIZE,
  min_y: -MAP_HALF_SIZE,
  max_y: MAP_HALF_SIZE,
};

/** Terrain as players, bots and screens see it. The arrays never change during a run. */
export interface TerrainView {
  readonly cell: number;
  readonly size: number;
  readonly origin: number;
  /** Speed in slow cells, in percent of the walker's own speed. */
  readonly slow_percent: number;
  /** Ground of each cell (Ground), row by row from the top-left: index = row * size + column. */
  readonly cells: Uint8Array;
  /** 1 where blocked ground is a mountain. It only looks different: nobody enters either. */
  readonly mountain: Uint8Array;
  /** Nests, Hikui, and the places of orders are all in here; the ground goes on outside it. */
  readonly play: PlayArea;
  /**
   * Next cell on the route to the guild, or -1 for the guild's cell, blocked cells, and
   * cells from which the guild is in plain sight (`direct`). Empty on a map without terrain.
   */
  readonly route: Int16Array;
  /** 1 where an enemy walks straight to the guild instead of following `route`. */
  readonly direct: Uint8Array;
  /**
   * Walking cost from each cell's center to the guild along `route`, in map units at
   * full speed (slow ground counts longer). Empty on a map without terrain. Read it
   * through walkToGuild.
   */
  readonly walk: Int32Array;
}

const SPAN = 2 * MAP_HALF_SIZE;

export function cellOf(x: number, y: number): number {
  let ux = x - TERRAIN_ORIGIN;
  let uy = y - TERRAIN_ORIGIN;
  if (ux < 0) ux = 0;
  else if (ux >= SPAN) ux = SPAN - 1;
  if (uy < 0) uy = 0;
  else if (uy >= SPAN) uy = SPAN - 1;
  // u / 200 rounded down, exact for 0 <= u < 24000 (5243 / 2^20 is 1/200 plus 2e-8).
  return ((uy * 5243) >>> 20) * TERRAIN_SIZE + ((ux * 5243) >>> 20);
}

const CENTER_X = new Int32Array(CELLS);
const CENTER_Y = new Int32Array(CELLS);
for (let c = 0; c < CELLS; c++) {
  const cx = c % TERRAIN_SIZE;
  CENTER_X[c] = TERRAIN_ORIGIN + cx * TERRAIN_CELL + HALF;
  CENTER_Y[c] = TERRAIN_ORIGIN + ((c - cx) / TERRAIN_SIZE) * TERRAIN_CELL + HALF;
}

export function cellCenterX(c: number): number {
  return CENTER_X[c]!;
}

export function cellCenterY(c: number): number {
  return CENTER_Y[c]!;
}

/**
 * Whether the line between the centers of cells a and b crosses no blocked cell and
 * no slow cell other than a and b (Field.isDirect). Sampled every half cell: coarse,
 * but a walker never ends a step in blocked ground anyway (the Sim slides it along).
 */
function clearLine(cells: Uint8Array, a: number, b: number): boolean {
  const ax = cellCenterX(a);
  const ay = cellCenterY(a);
  const dx = cellCenterX(b) - ax;
  const dy = cellCenterY(b) - ay;
  const len = isqrt(dx * dx + dy * dy);
  const steps = Math.trunc(len / SIGHT_STEP);
  if (steps < 2) return true;
  // Sample k is (ax + trunc(dx*k/steps), ay + trunc(dy*k/steps)). The quotients grow
  // by a whole part and a remainder each step, so no division runs per sample (#200).
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  const ux = dx * sx;
  const uy = dy * sy;
  const wx = Math.trunc(ux / steps);
  const wy = Math.trunc(uy / steps);
  const rxs = ux - wx * steps;
  const rys = uy - wy * steps;
  let qx = 0;
  let qy = 0;
  let rx = 0;
  let ry = 0;
  for (let k = 1; k < steps; k++) {
    qx += wx;
    rx += rxs;
    if (rx >= steps) {
      rx -= steps;
      qx++;
    }
    qy += wy;
    ry += rys;
    if (ry >= steps) {
      ry -= steps;
      qy++;
    }
    const s = cellOf(ax + sx * qx, ay + sy * qy);
    const g = cells[s]!;
    if (g === Ground.Blocked) return false;
    if (g === Ground.Slow && s !== a && s !== b) return false;
  }
  return true;
}

// Scratch heap shared by every Field search. A search runs to the end before any
// other starts, so sharing it cannot change a result.
let heapCost = new Int32Array(0);
let heapCell = new Int32Array(0);

/** A route field toward one target cell. */
export class Field {
  readonly target: number;
  /** Walking cost from each cell's center to the target, in map units at full speed. */
  readonly cost: Int32Array;
  /** Next cell toward the target, -1 at the target and where unreachable. */
  readonly next: Int16Array;
  /** Memo of isDirect: 0 not checked yet, 1 yes, 2 no. */
  private readonly sight: Int8Array;
  // The terrain's arrays, not the Terrain itself: Terrain holds its Fields, and a
  // Field holding its Terrain back would make a cycle in the Sim state.
  private readonly cells: Uint8Array;
  private readonly costPercent: Int32Array;

  /**
   * `need` lists the cells the field must cover (where its walkers stand). With a
   * list, the search stops a little past the farthest of them: walkers follow
   * `next` toward the target, so every cell they pass is covered. Without one, the
   * search covers the whole map.
   */
  constructor(terrain: Terrain, target: number, need?: readonly number[]) {
    this.cells = terrain.cells;
    this.costPercent = terrain.costPercent;
    this.target = target;
    this.cost = new Int32Array(CELLS).fill(UNREACHED);
    this.next = new Int16Array(CELLS).fill(-1);
    this.sight = new Int8Array(CELLS);
    this.search(need);
  }

  /** Whether walkers in every listed cell have a route (or stand in blocked ground). */
  covers(need: readonly number[]): boolean {
    const cells = this.cells;
    for (let i = 0; i < need.length; i++) {
      const c = need[i]!;
      if (cells[c] !== Ground.Blocked && this.cost[c]! === UNREACHED) return false;
    }
    return true;
  }

  /**
   * Whether a walker in cell c goes straight to the target: the line between the
   * two cell centers crosses no blocked cell and no slow cell other than the two ends.
   */
  isDirect(c: number): boolean {
    const m = this.sight[c]!;
    if (m !== 0) return m === 1;
    const ok = clearLine(this.cells, c, this.target);
    this.sight[c] = ok ? 1 : 2;
    return ok;
  }

  reachable(c: number): boolean {
    return this.cost[c]! !== UNREACHED;
  }

  // Dijkstra from the target outward over 8 neighbors, without cutting the corner
  // of a blocked cell. The heap orders by (cost, cell), so ties break the same way
  // every time.
  private search(need?: readonly number[]): void {
    const cells = this.cells;
    const mult = this.costPercent;
    const cost = this.cost;
    const next = this.next;
    const t = this.target;
    if (cells[t] === Ground.Blocked) return;
    // Binary heap ordered by (cost, cell) in two parallel arrays; it never holds more
    // entries than the 8 neighbor relaxations of every cell.
    if (heapCost.length === 0) {
      heapCost = new Int32Array(CELLS * 8 + 1);
      heapCell = new Int32Array(CELLS * 8 + 1);
    }
    const hc = heapCost;
    const hv = heapCell;
    let size = 0;
    const push = (c: number, v: number): void => {
      let i = size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        const pc = hc[p]!;
        if (pc < c || (pc === c && hv[p]! < v)) break;
        hc[i] = pc;
        hv[i] = hv[p]!;
        i = p;
      }
      hc[i] = c;
      hv[i] = v;
    };
    // Pops into popCost/popCell.
    let popCost = 0;
    let popCell = 0;
    const pop = (): void => {
      popCost = hc[0]!;
      popCell = hv[0]!;
      size--;
      const lc = hc[size]!;
      const lv = hv[size]!;
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= size) break;
        if (k + 1 < size) {
          const a = hc[k + 1]!;
          const b = hc[k]!;
          if (a < b || (a === b && hv[k + 1]! < hv[k]!)) k++;
        }
        const kc = hc[k]!;
        if (kc > lc || (kc === lc && hv[k]! > lv)) break;
        hc[i] = kc;
        hv[i] = hv[k]!;
        i = k;
      }
      hc[i] = lc;
      hv[i] = lv;
    };
    // Cells of `need` not settled yet; once none is left, search SEARCH_MARGIN further.
    let left = -1;
    let bound = UNREACHED;
    if (need !== undefined) {
      const mark = this.sight;
      left = 0;
      for (let i = 0; i < need.length; i++) {
        const c = need[i]!;
        if (cells[c] !== Ground.Blocked && mark[c] === 0) {
          mark[c] = -1;
          left++;
        }
      }
      if (left === 0) bound = SEARCH_MARGIN;
    }
    cost[t] = 0;
    push(0, t);
    while (size > 0) {
      pop();
      const u = popCell;
      const cu = popCost;
      if (cu !== cost[u]) continue;
      if (cu > bound) break;
      if (left > 0 && this.sight[u] === -1) {
        left--;
        if (left === 0) bound = cu + SEARCH_MARGIN;
      }
      const ux = u % TERRAIN_SIZE;
      const uy = (u - ux) / TERRAIN_SIZE;
      const mu = mult[cells[u]!]!;
      for (let dy = -1; dy <= 1; dy++) {
        const vy = uy + dy;
        if (vy < 0 || vy >= TERRAIN_SIZE) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const vx = ux + dx;
          if (vx < 0 || vx >= TERRAIN_SIZE) continue;
          const v = vy * TERRAIN_SIZE + vx;
          const gv = cells[v]!;
          if (gv === Ground.Blocked) continue;
          let base = ORTH;
          if (dx !== 0 && dy !== 0) {
            if (
              cells[uy * TERRAIN_SIZE + vx] === Ground.Blocked ||
              cells[vy * TERRAIN_SIZE + ux] === Ground.Blocked
            ) {
              continue;
            }
            base = DIAG;
          }
          const nc = cu + Math.trunc((base * (mu + mult[gv]!)) / 200);
          if (nc < cost[v]!) {
            cost[v] = nc;
            next[v] = u;
            push(nc, v);
          }
        }
      }
    }
    if (need !== undefined) this.sight.fill(0);
  }
}

export class Terrain {
  readonly cells: Uint8Array;
  /** True when the map has no slow or blocked cell: every walk is a straight line. */
  readonly flat: boolean;
  readonly slowPercent: number;
  readonly mountain: Uint8Array;
  readonly play: PlayArea;
  /** Cost of crossing a cell of each ground, in percent of an open cell (blocked unused). */
  readonly costPercent: Int32Array;
  private guild: Field | null = null;
  /** Cached route fields and the use count at their last use (the oldest is evicted). */
  private readonly cache: Field[] = [];
  private readonly lastUse: number[] = [];
  private uses = 0;
  private viewCache: TerrainView | null = null;
  /** The cells of walkCells, by the walk they were asked for. */
  private readonly walks: { readonly r: number; readonly cells: Int32Array }[] = [];

  constructor(
    cells: Uint8Array,
    slowPercent: number,
    more: { readonly mountain?: Uint8Array; readonly play?: PlayArea } = {},
  ) {
    this.cells = cells;
    this.slowPercent = slowPercent;
    this.mountain = more.mountain ?? new Uint8Array(CELLS);
    this.play = more.play ?? WHOLE_MAP;
    let flat = true;
    for (let i = 0; i < CELLS; i++) {
      if (cells[i] !== Ground.Open) {
        flat = false;
        break;
      }
    }
    this.flat = flat;
    this.costPercent = new Int32Array([100, Math.trunc(10000 / slowPercent), 0]);
  }

  /** The route field to the guild, built on first use. */
  guildField(guild: Vec): Field {
    if (this.guild === null) {
      this.guild = new Field(this, cellOf(guild.x, guild.y));
    }
    return this.guild;
  }

  /**
   * The route field to the cell holding (x, y), covering at least the `need` cells
   * (Field). Fields are shared by every walker with the same target cell.
   */
  fieldTo(x: number, y: number, need: readonly number[]): Field {
    const c = cellOf(x, y);
    if (this.guild !== null && this.guild.target === c) return this.guild;
    this.uses++;
    let slot = -1;
    for (let i = 0; i < this.cache.length; i++) {
      if (this.cache[i]!.target === c) {
        slot = i;
        break;
      }
    }
    if (slot >= 0 && this.cache[slot]!.covers(need)) {
      this.lastUse[slot] = this.uses;
      return this.cache[slot]!;
    }
    const f = new Field(this, c, need);
    if (slot < 0) {
      if (this.cache.length < FIELD_CACHE) {
        slot = this.cache.length;
      } else {
        // Evict the field used longest ago (the first such slot on a tie).
        slot = 0;
        for (let i = 1; i < this.cache.length; i++) {
          if (this.lastUse[i]! < this.lastUse[slot]!) slot = i;
        }
      }
    }
    this.cache[slot] = f;
    this.lastUse[slot] = this.uses;
    return f;
  }

  blocked(x: number, y: number): boolean {
    return this.cells[cellOf(x, y)] === Ground.Blocked;
  }

  /** A walker's speed in cell c; never 0 for a walker that moves. */
  speedIn(c: number, speed: number): number {
    if (this.cells[c] !== Ground.Slow || speed <= 0) return speed;
    return Math.max(1, Math.trunc((speed * this.slowPercent) / 100));
  }

  /**
   * Walking cost from p to the guild: the straight distance where the guild is in
   * plain sight from p's cell, otherwise the route cost of p's cell.
   */
  costToGuild(guild: Vec, p: Vec): number {
    if (this.flat) return isqrt(dist2(p, guild));
    const f = this.guildField(guild);
    const c = cellOf(p.x, p.y);
    if (c === f.target || f.isDirect(c)) {
      const dx = p.x - guild.x;
      const dy = p.y - guild.y;
      return isqrt(dx * dx + dy * dy);
    }
    return f.cost[c]!;
  }

  /**
   * The point whose walk to the guild takes `r` (in map units at full speed), in the
   * direction nearest `angle` (detours, prototype-spec §3.5), in or out of the play area: the center of the open cell
   * whose walk is within WALK_TOLERANCE of r and whose direction from the guild is
   * closest to `angle`. On a map without terrain this is the point r away in
   * direction `angle`, as before terrain.
   */
  onWalk(guild: Vec, r: number, angle: number): Vec {
    if (this.flat) return polar(guild, r, angle);
    const f = this.guildField(guild);
    const u = polar({ x: 0, y: 0 }, 10000, angle);
    // Route costs never undercut the straight walk by more than half a cell, and a
    // straight walk never exceeds the route cost: only cells in this band can match.
    const lo = r - WALK_TOLERANCE - TERRAIN_CELL;
    const hi = r + Math.trunc(r / 10) + WALK_TOLERANCE + TERRAIN_CELL;
    let best = -1;
    let bestDot = 0;
    let bestLen = 1;
    let near = -1;
    let nearErr = 0;
    const cost = f.cost;
    for (let c = 0; c < CELLS; c++) {
      const fc = cost[c]!;
      if (fc < lo || fc > hi || this.cells[c] === Ground.Blocked) continue;
      const px = CENTER_X[c]!;
      const py = CENTER_Y[c]!;
      const walk = this.costToGuild(guild, { x: px, y: py });
      const err = walk >= r ? walk - r : r - walk;
      if (near < 0 || err < nearErr) {
        near = c;
        nearErr = err;
      }
      if (err > WALK_TOLERANCE) continue;
      const vx = px - guild.x;
      const vy = py - guild.y;
      const len = Math.max(1, isqrt(vx * vx + vy * vy));
      const dot = vx * u.x + vy * u.y;
      // Larger dot/len is a closer direction; compare without dividing.
      if (best < 0 || dot * bestLen > bestDot * len) {
        best = c;
        bestDot = dot;
        bestLen = len;
      }
    }
    const c = best >= 0 ? best : near;
    if (c < 0) return this.nearestOpen(polar(guild, r, angle));
    return { x: CENTER_X[c]!, y: CENTER_Y[c]! };
  }

  private inPlay(p: Vec): boolean {
    const { min_x, max_x, min_y, max_y } = this.play;
    return p.x >= min_x && p.x <= max_x && p.y >= min_y && p.y <= max_y;
  }

  /**
   * The open cells of the play area whose walk to the guild takes `r`, give or take
   * WALK_TOLERANCE, in the order of their numbers. When there is none, the one cell whose
   * walk comes closest. Worked out once for each `r`.
   */
  private walkCells(guild: Vec, r: number): Int32Array {
    const known = this.walks.find((w) => w.r === r);
    if (known !== undefined) return known.cells;
    const found: number[] = [];
    let near = cellOf(guild.x, guild.y);
    let nearErr = r;
    for (let c = 0; c < CELLS; c++) {
      if (this.cells[c] === Ground.Blocked) continue;
      const p = { x: CENTER_X[c]!, y: CENTER_Y[c]! };
      if (!this.inPlay(p)) continue;
      const err = Math.abs(this.costToGuild(guild, p) - r);
      if (err <= WALK_TOLERANCE) found.push(c);
      if (err < nearErr) {
        near = c;
        nearErr = err;
      }
    }
    const cells = Int32Array.from(found.length > 0 ? found : [near]);
    this.walks.push({ r, cells });
    return cells;
  }

  /**
   * A random place in the play area whose walk to the guild takes `r`, at least `gap` from
   * `others` (prototype-spec §3.6). Without such a place the gap shrinks by a third at a
   * time. Draws one number, whatever the gap.
   */
  placeAt(guild: Vec, r: number, gap: number, others: readonly Vec[], rng: Rng): Vec {
    const cells = this.walkCells(guild, r);
    let free = new Int32Array(0);
    for (let g = gap; free.length === 0; g = Math.trunc((g * 2) / 3)) {
      free = cells.filter((c) =>
        others.every((o) => dist2(o, { x: CENTER_X[c]!, y: CENTER_Y[c]! }) >= g * g),
      );
    }
    const c = free[rng.intn(free.length)]!;
    return { x: CENTER_X[c]!, y: CENTER_Y[c]! };
  }

  /** How many places, up to `most`, placeAt could give at once without shrinking the gap. */
  roomAt(guild: Vec, r: number, gap: number, most: number): number {
    const taken: Vec[] = [];
    for (const c of this.walkCells(guild, r)) {
      const p = { x: CENTER_X[c]!, y: CENTER_Y[c]! };
      if (Math.abs(this.costToGuild(guild, p) - r) > WALK_TOLERANCE) continue;
      if (taken.length < most && taken.every((o) => dist2(o, p) >= gap * gap)) taken.push(p);
    }
    return taken.length;
  }

  /**
   * Where an order to p leads: the nearest place to it that is in the play area and not
   * blocked, which is p itself or the center of a cell (the lowest index on a tie).
   */
  nearestOpen(p: Vec): Vec {
    const { min_x, max_x, min_y, max_y } = this.play;
    const q = {
      x: Math.max(min_x, Math.min(max_x, p.x)),
      y: Math.max(min_y, Math.min(max_y, p.y)),
    };
    if (!this.blocked(q.x, q.y)) return q;
    let best = q;
    let bestD2 = -1;
    for (let c = 0; c < CELLS; c++) {
      if (this.cells[c] === Ground.Blocked) continue;
      const at = { x: CENTER_X[c]!, y: CENTER_Y[c]! };
      if (!this.inPlay(at)) continue;
      const d2 = dist2(at, p);
      if (bestD2 < 0 || d2 < bestD2) {
        best = at;
        bestD2 = d2;
      }
    }
    return best;
  }

  /** The terrain for View readers, built once. */
  view(guild: Vec): TerrainView {
    if (this.viewCache !== null) return this.viewCache;
    let route = new Int16Array(0);
    let direct = new Uint8Array(0);
    let walk = new Int32Array(0);
    if (!this.flat) {
      const f = this.guildField(guild);
      walk = f.cost.slice();
      route = new Int16Array(CELLS).fill(-1);
      direct = new Uint8Array(CELLS);
      for (let i = 0; i < CELLS; i++) {
        if (this.cells[i] === Ground.Blocked || i === f.target) continue;
        if (f.isDirect(i)) direct[i] = 1;
        else route[i] = f.next[i]!;
      }
    }
    this.viewCache = {
      cell: TERRAIN_CELL,
      size: TERRAIN_SIZE,
      origin: TERRAIN_ORIGIN,
      slow_percent: this.slowPercent,
      // A copy, so a reader that writes to it cannot change the run.
      cells: this.cells.slice(),
      mountain: this.mountain.slice(),
      play: { ...this.play },
      route,
      direct,
      walk,
    };
    return this.viewCache;
  }
}

/**
 * Walking cost from p to the guild in map units at full speed (prototype-spec §3.5):
 * the straight distance where the guild is in plain sight from p's cell (and on a map
 * without terrain), otherwise the route cost of p's cell. Never less than the straight
 * distance by more than half a cell.
 */
export function walkToGuild(t: TerrainView, guild: Vec, p: Vec): number {
  const dx = p.x - guild.x;
  const dy = p.y - guild.y;
  if (t.walk.length === 0) return isqrt(dx * dx + dy * dy);
  const c = cellOf(p.x, p.y);
  if (t.direct[c] === 1 || c === cellOf(guild.x, guild.y)) return isqrt(dx * dx + dy * dy);
  const w = t.walk[c]!;
  // A blocked cell has no walk (a squad's center can fall in one): straight then.
  if (w === UNREACHED) return isqrt(dx * dx + dy * dy);
  return w;
}

/**
 * The route an enemy walks from p to the guild as a polyline (for screens, #152):
 * cell centers along `route`, then the guild once it is in plain sight.
 */
export function routeToGuild(t: TerrainView, guild: Vec, p: Vec): Vec[] {
  const out: Vec[] = [{ x: p.x, y: p.y }];
  if (t.route.length === 0) {
    out.push({ x: guild.x, y: guild.y });
    return out;
  }
  let c = cellOf(p.x, p.y);
  for (let guard = 0; guard < CELLS; guard++) {
    if (t.direct[c] === 1) break;
    const n = t.route[c]!;
    if (n < 0) break;
    out.push({ x: cellCenterX(n), y: cellCenterY(n) });
    c = n;
  }
  out.push({ x: guild.x, y: guild.y });
  return out;
}
