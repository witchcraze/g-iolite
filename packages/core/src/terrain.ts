import type { Vec } from "./command.js";
import { Rng, isqrt, polar } from "./num.js";
import { MAP_HALF_SIZE, type Tuning } from "./tuning.js";

// Terrain and routes (prototype-spec §3.5, #124, #150).
//
// The map is a grid of square cells. A cell is open, slow (walkers in it move at
// terrain_slow_percent of their speed) or blocked (nobody enters it). Each run
// builds its grid once from its seed. Routes are computed once per target cell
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
/** How far from the wanted walk onWalk may place a point, in cost units (1.5 seconds). */
const WALK_TOLERANCE = 150;
/** How far past its farthest needed cell a bounded Field search goes, in cost units. */
const SEARCH_MARGIN = 3 * TERRAIN_CELL;
/** Route fields kept per run (squad destinations and detour waypoints). */
const FIELD_CACHE = 20;

/** Terrain as players, bots and screens see it. The arrays never change during a run. */
export interface TerrainView {
  readonly cell: number;
  readonly size: number;
  readonly origin: number;
  /** Speed in slow cells, in percent of the walker's own speed. */
  readonly slow_percent: number;
  /** Ground of each cell (Ground), row by row from the top-left: index = row * size + column. */
  readonly cells: Uint8Array;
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
  /** Cost of crossing a cell of each ground, in percent of an open cell (blocked unused). */
  readonly costPercent: Int32Array;
  private guild: Field | null = null;
  /** Cached route fields and the use count at their last use (the oldest is evicted). */
  private readonly cache: Field[] = [];
  private readonly lastUse: number[] = [];
  private uses = 0;
  private viewCache: TerrainView | null = null;

  constructor(cells: Uint8Array, slowPercent: number) {
    this.cells = cells;
    this.slowPercent = slowPercent;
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

  /**
   * Builds a run's terrain from its own random stream (prototype-spec §3.5).
   * Blobs of blocked and slow ground lie around the guild, outside its clear
   * radius; ground that cannot reach the guild becomes blocked.
   */
  static generate(rng: Rng, guild: Vec, t: Tuning): Terrain {
    const cells = new Uint8Array(CELLS);
    if (t.terrain_blocked_count === 0 && t.terrain_slow_count === 0) {
      return new Terrain(cells, t.terrain_slow_percent);
    }
    const clear2 = t.terrain_clear_radius * t.terrain_clear_radius;
    const span = Math.max(1, t.terrain_outer_radius - t.terrain_clear_radius);
    const radii = t.terrain_max_radius - t.terrain_min_radius + 1;
    const paint = (ground: GroundValue): void => {
      const angle = rng.intn(360);
      const dist = t.terrain_clear_radius + rng.intn(span);
      const rad = t.terrain_min_radius + rng.intn(radii);
      const c = polar(guild, dist, angle);
      const rad2 = rad * rad;
      const lo = cellOf(c.x - rad, c.y - rad);
      const hi = cellOf(c.x + rad, c.y + rad);
      const x0 = lo % TERRAIN_SIZE;
      const y0 = (lo - x0) / TERRAIN_SIZE;
      const x1 = hi % TERRAIN_SIZE;
      const y1 = (hi - x1) / TERRAIN_SIZE;
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const i = cy * TERRAIN_SIZE + cx;
          const px = cellCenterX(i);
          const py = cellCenterY(i);
          const dx = px - c.x;
          const dy = py - c.y;
          if (dx * dx + dy * dy > rad2) continue;
          const gx = px - guild.x;
          const gy = py - guild.y;
          if (gx * gx + gy * gy <= clear2) continue;
          if (ground === Ground.Slow && cells[i] === Ground.Blocked) continue;
          cells[i] = ground;
        }
      }
    };
    for (let i = 0; i < t.terrain_blocked_count; i++) paint(Ground.Blocked);
    for (let i = 0; i < t.terrain_slow_count; i++) paint(Ground.Slow);
    cells[cellOf(guild.x, guild.y)] = Ground.Open;

    const terrain = new Terrain(cells, t.terrain_slow_percent);
    if (!terrain.flat) {
      const f = terrain.guildField(guild);
      for (let i = 0; i < CELLS; i++) {
        if (!f.reachable(i)) cells[i] = Ground.Blocked;
      }
    }
    return terrain;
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
   * direction nearest `angle` (prototype-spec §3.1, §3.5): the center of the open cell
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

  /**
   * p itself when it is not blocked, otherwise the center of the nearest cell that is
   * not blocked (the lowest index on a tie).
   */
  nearestOpen(p: Vec): Vec {
    const c = cellOf(p.x, p.y);
    if (this.cells[c] !== Ground.Blocked) return p;
    const cx = c % TERRAIN_SIZE;
    const cy = (c - cx) / TERRAIN_SIZE;
    let best = -1;
    let bestD2 = 0;
    for (let r = 1; r < TERRAIN_SIZE; r++) {
      // Every cell of ring r is at least (r - 1/2) cells from p: stop once that is
      // farther than the best found.
      const near = (2 * r - 1) * HALF;
      if (best >= 0 && near * near > bestD2) break;
      for (let y = cy - r; y <= cy + r; y++) {
        if (y < 0 || y >= TERRAIN_SIZE) continue;
        for (let x = cx - r; x <= cx + r; x++) {
          if (x < 0 || x >= TERRAIN_SIZE) continue;
          if (y !== cy - r && y !== cy + r && x !== cx - r && x !== cx + r) continue;
          const i = y * TERRAIN_SIZE + x;
          if (this.cells[i] === Ground.Blocked) continue;
          const dx = CENTER_X[i]! - p.x;
          const dy = CENTER_Y[i]! - p.y;
          const d2 = dx * dx + dy * dy;
          if (best < 0 || d2 < bestD2 || (d2 === bestD2 && i < best)) {
            best = i;
            bestD2 = d2;
          }
        }
      }
    }
    if (best < 0) return p;
    return { x: CENTER_X[best]!, y: CENTER_Y[best]! };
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
