import type { Vec } from "./command.js";
import { Rng, cosDeg, dist2, isqrt, sinDeg } from "./num.js";
import {
  Ground,
  TERRAIN_CELL,
  TERRAIN_ORIGIN,
  TERRAIN_SIZE,
  Terrain,
  cellCenterX,
  cellCenterY,
  cellOf,
  type PlayArea,
} from "./terrain.js";
import { apexWalk, nestRing } from "./depth.js";
import { MAP_HALF_SIZE, type Tuning } from "./tuning.js";

// How a run's map is made (prototype-spec §3.6, #299): lands of wood, meadow, and
// marsh, long mountains with passes, and a guild away from the middle. The ground
// goes on past the play area without a wall around it. Integers only, and only the
// terrain's own random stream (rule 02 §2).

/** What the guild stands in. */
export const Around = { Wood: 0, Meadow: 1, Waterside: 2, MountainFoot: 3 } as const;
export type AroundValue = (typeof Around)[keyof typeof Around];

export interface MadeMap {
  readonly guild: Vec;
  readonly around: AroundValue;
  readonly terrain: Terrain;
  /** How many times the ground was drawn; 0 on a flat map. */
  readonly draws: number;
  /** Whether everything of the widest ring found its place (WIDE_RING). */
  readonly roomy: boolean;
}

/** A map must have room for this many nests and Hikui at the widest ring, or it is drawn again. */
export const WIDE_RING = { nests: 6, apexes: 3 } as const;
/** After this many draws, the one with the most room is taken as it is. */
export const MAX_DRAWS = 12;

const CELLS = TERRAIN_SIZE * TERRAIN_SIZE;
/** A mountain while the ground is drawn; Terrain keeps it as blocked ground and a mark. */
const MOUNTAIN = 3;
const Land = { Wood: 0, Meadow: 1, Marsh: 2 } as const;
/** Lands are dealt from this, over and over: 1 wood to 2 meadows to 1 marsh. */
const LAND_DEAL = [Land.Wood, Land.Meadow, Land.Marsh, Land.Meadow];

const LAND_GAP = 4300;
/** Clearings and paths are dug this far past the play area. */
const DIG_PAST = 1500;
const CLEARING_GAP = 1026;
/** The longest extra path between two clearings. */
const LOOP_REACH = 1744;
const GUILD_PATHS = 3;
const RIDGE_GAP = 2000;
const RIDGE_FROM_GUILD = 1900;
const RIDGE_TRIES = 60;
const RIDGE_STEP = 100;
const RIDGE_WIDTH = 520;
const RIDGE_BEND = 540;
const PASS_WIDTH = 300;

const sq = (v: number): number => v * v;

/** A whole number from lo to hi, both included. */
const between = (rng: Rng, lo: number, hi: number): number => lo + rng.intn(hi - lo + 1);

function guildPlace(rng: Rng, t: Tuning): Vec {
  const side = (half: number, min: number, max: number): number => {
    const off = Math.trunc((half * between(rng, min * 10, max * 10)) / 1000);
    return rng.intn(2) === 0 ? off : -off;
  };
  return {
    x: side(t.play_half_width, t.guild_min_x_percent, t.guild_max_x_percent),
    y: side(t.play_half_height, t.guild_min_y_percent, t.guild_max_y_percent),
  };
}

/** Sets every cell whose center lies within r of (x0, y0) that `only` allows. */
function disc(
  cells: Uint8Array,
  x0: number,
  y0: number,
  r: number,
  ground: number,
  only = -1,
): void {
  const first = (v: number): number =>
    Math.max(0, Math.ceil((v - TERRAIN_ORIGIN - TERRAIN_CELL / 2) / TERRAIN_CELL));
  const last = (v: number): number =>
    Math.min(TERRAIN_SIZE - 1, Math.floor((v - TERRAIN_ORIGIN - TERRAIN_CELL / 2) / TERRAIN_CELL));
  const x1 = first(x0 - r);
  const x2 = last(x0 + r);
  const y2 = last(y0 + r);
  for (let cy = first(y0 - r); cy <= y2; cy++) {
    for (let cx = x1; cx <= x2; cx++) {
      const i = cy * TERRAIN_SIZE + cx;
      if (only >= 0 && cells[i] !== only) continue;
      if (sq(cellCenterX(i) - x0) + sq(cellCenterY(i) - y0) <= r * r) cells[i] = ground;
    }
  }
}

/** Smooth random hills from 0 to 1000 at every cell's center, about `step` map units apart. */
function noise(rng: Rng, step: number): Int32Array {
  const n = Math.ceil((2 * MAP_HALF_SIZE) / step) + 2;
  const grid = new Int32Array(n * n);
  for (let i = 0; i < grid.length; i++) grid[i] = rng.intn(1001);
  // The same along both axes: the grid line before each cell, and how far past it (of 1024).
  const line = new Int32Array(TERRAIN_SIZE);
  const past = new Int32Array(TERRAIN_SIZE);
  for (let k = 0; k < TERRAIN_SIZE; k++) {
    const u = k * TERRAIN_CELL + TERRAIN_CELL / 2;
    const a = Math.trunc(u / step);
    const f = u - a * step;
    line[k] = a;
    past[k] = Math.trunc((1024 * f * f * (3 * step - 2 * f)) / (step * step * step));
  }
  const out = new Int32Array(CELLS);
  for (let cy = 0; cy < TERRAIN_SIZE; cy++) {
    const row = line[cy]! * n;
    const h = past[cy]!;
    for (let cx = 0; cx < TERRAIN_SIZE; cx++) {
      const g = row + line[cx]!;
      const f = past[cx]!;
      const top = grid[g]! * (1024 - f) + grid[g + 1]! * f;
      const low = grid[g + n]! * (1024 - f) + grid[g + n + 1]! * f;
      out[cy * TERRAIN_SIZE + cx] = Math.trunc((top * (1024 - h) + low * h) / 1048576);
    }
  }
  return out;
}

/** Up to `most` points at least `gap` apart, the guild first. */
function scatter(
  rng: Rng,
  guild: Vec,
  x: number,
  y: number,
  gap: number,
  tries: number,
  most: number,
): Vec[] {
  const out = [guild];
  for (let k = 0; k < tries && out.length < most; k++) {
    const p = { x: between(rng, -x, x), y: between(rng, -y, y) };
    if (out.every((o) => dist2(o, p) >= gap * gap)) out.push(p);
  }
  return out;
}

/** Which clearings a path joins: the shortest tree through all of them, and some loops. */
function joinClearings(nodes: readonly Vec[], t: Tuning): [number, number][] {
  const n = nodes.length;
  const edges: [number, number][] = [];
  const joined = new Uint8Array(n * n);
  const join = (a: number, b: number): void => {
    edges.push([a, b]);
    joined[a * n + b] = joined[b * n + a] = 1;
  };
  const best = nodes.map((p) => dist2(nodes[0]!, p));
  const from = new Array<number>(n).fill(0);
  const inTree = new Uint8Array(n);
  inTree[0] = 1;
  for (let k = 1; k < n; k++) {
    let b = -1;
    for (let i = 0; i < n; i++) if (inTree[i] === 0 && (b < 0 || best[i]! < best[b]!)) b = i;
    inTree[b] = 1;
    join(from[b]!, b);
    for (let i = 0; i < n; i++) {
      const d = inTree[i] === 0 ? dist2(nodes[b]!, nodes[i]!) : 0;
      if (d < best[i]!) {
        best[i] = d;
        from[i] = b;
      }
    }
  }
  const near: { d: number; a: number; b: number }[] = [];
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const d = dist2(nodes[a]!, nodes[b]!);
      if (joined[a * n + b] === 0 && d < LOOP_REACH * LOOP_REACH) near.push({ d, a, b });
    }
  }
  near.sort((p, q) => p.d - q.d || p.a - q.a || p.b - q.b);
  const loops = Math.trunc((n * t.terrain_loop_percent + 50) / 100);
  for (const { a, b } of near.slice(0, loops)) join(a, b);

  const toGuild = nodes
    .map((p, i) => ({ d: dist2(nodes[0]!, p), i }))
    .slice(1)
    .sort((p, q) => p.d - q.d || p.i - q.i);
  let paths = edges.filter(([a, b]) => a === 0 || b === 0).length;
  for (const { i } of toGuild) {
    if (paths >= GUILD_PATHS) break;
    if (joined[i] === 1) continue;
    join(0, i);
    paths++;
  }
  return edges;
}

/** Digs clearings and the bent paths between them into the woods. */
function dig(cells: Uint8Array, rng: Rng, guild: Vec, x: number, y: number, t: Tuning): void {
  const open = (px: number, py: number, r: number): void =>
    disc(cells, px, py, r, Ground.Open, Ground.Blocked);
  const nodes = scatter(rng, guild, x, y, CLEARING_GAP, 1500, 1500);
  for (const [a, b] of joinClearings(nodes, t)) {
    const p = nodes[a]!;
    const dx = nodes[b]!.x - p.x;
    const dy = nodes[b]!.y - p.y;
    const width = between(rng, t.terrain_path_min_radius, t.terrain_path_max_radius);
    // Its middle bends aside by up to 24% of its length.
    const bend = between(rng, -40, 40) * 6;
    const steps = Math.trunc(isqrt(dx * dx + dy * dy) / 100) + 1;
    for (let s = 0; s <= steps; s++) {
      const aside = 4 * bend * s * (steps - s);
      const whole = 1000 * steps * steps;
      open(
        p.x + Math.trunc((dx * s) / steps) - Math.trunc((dy * aside) / whole),
        p.y + Math.trunc((dy * s) / steps) + Math.trunc((dx * aside) / whole),
        width,
      );
    }
  }
  nodes.forEach((p, i) =>
    open(p.x, p.y, i === 0 ? t.terrain_clear_radius + 200 : between(rng, 330, 579)),
  );
}

/** Opens the meadows and the marshes, and holes in the woods where no path is dug. */
function layLands(
  cells: Uint8Array,
  rng: Rng,
  lands: readonly { at: Vec; land: number }[],
  x: number,
  y: number,
): void {
  const swayX = noise(rng, 1600);
  const swayY = noise(rng, 1600);
  const wide = noise(rng, 1700);
  const fine = noise(rng, 560);
  const wet = noise(rng, 1700);
  for (let i = 0; i < CELLS; i++) {
    const px = cellCenterX(i);
    const py = cellCenterY(i);
    // A cell belongs to the nearest land, seen from up to 9 seconds beside it.
    const p = {
      x: px + Math.trunc(((swayX[i]! - 500) * 9) / 5),
      y: py + Math.trunc(((swayY[i]! - 500) * 9) / 5),
    };
    let land = 0;
    let best = -1;
    for (let k = 0; k < lands.length; k++) {
      const d = dist2(lands[k]!.at, p);
      if (best < 0 || d < best) {
        best = d;
        land = lands[k]!.land;
      }
    }
    const trees = Math.trunc((wide[i]! * 7 + fine[i]! * 3) / 10);
    if (land === Land.Meadow) {
      if (trees < 640) cells[i] = Ground.Open;
    } else if (land === Land.Marsh) {
      if (trees < 600) cells[i] = Ground.Open;
      if (cells[i] === Ground.Open && wet[i]! > 540) cells[i] = Ground.Slow;
    } else if ((Math.abs(px) > x || Math.abs(py) > y) && trees < 430) {
      cells[i] = Ground.Open;
    }
  }
}

/** Raises one mountain. Reports whether it found a place. */
function raiseRidge(
  cells: Uint8Array,
  rng: Rng,
  guild: Vec,
  first: { facing: number; foot: boolean } | undefined,
  ridges: Vec[][],
  x: number,
  y: number,
  t: Tuning,
): boolean {
  const clear = t.terrain_clear_radius;
  let center: Vec = { x: between(rng, -x, x), y: between(rng, -y, y) };
  let along = rng.intn(360);
  let keep = RIDGE_FROM_GUILD;
  let bend = RIDGE_BEND;
  if (first !== undefined) {
    const { facing, foot } = first;
    const away = foot ? clear + between(rng, 800, 1049) : between(rng, 2250, 3150);
    const dx = Math.trunc((cosDeg(facing) * away) / 10000);
    const dy = Math.trunc((sinDeg(facing) * away) / 10000);
    center = { x: guild.x + dx, y: guild.y + dy };
    if (Math.abs(center.x) > t.play_half_width || Math.abs(center.y) > t.play_half_height) {
      center = { x: guild.x - dx, y: guild.y - dy };
    }
    along = facing + 90 + between(rng, -20, 20);
    keep = clear + (foot ? 350 : 450);
    if (foot) bend = Math.trunc((bend * 35) / 100);
  }
  const half = 33 * between(rng, 80, 120);
  if (rng.intn(2) === 0) bend = -bend;
  const phase = rng.intn(360);
  const line: Vec[] = [];
  for (let s = -half; s <= half; s += RIDGE_STEP) {
    // One slow wave from end to end, and a small quick one on it.
    const slow = sinDeg(Math.trunc((s * 178) / half) + phase);
    const quick = sinDeg(Math.trunc((s * 516) / half) + 2 * phase);
    const aside = Math.trunc((bend * (100 * slow + 35 * quick)) / 1000000);
    line.push({
      x: center.x + Math.trunc((cosDeg(along) * s - sinDeg(along) * aside) / 10000),
      y: center.y + Math.trunc((sinDeg(along) * s + cosDeg(along) * aside) / 10000),
    });
  }
  if (line.some((p) => dist2(p, guild) < keep * keep)) return false;
  const tooNear = (p: Vec, q: Vec): boolean => dist2(p, q) < RIDGE_GAP * RIDGE_GAP;
  if (ridges.some((other) => other.some((p) => line.some((q) => tooNear(p, q))))) return false;
  const inside = line.filter(
    (p) => Math.abs(p.x) < MAP_HALF_SIZE - 100 && Math.abs(p.y) < MAP_HALF_SIZE - 100,
  );
  const n = inside.length;
  // A pass goes where the ground is open already, not at the very ends.
  const open: number[] = [];
  for (let i = 0; i < n; i++) {
    if (100 * i <= 12 * n || 100 * i >= 88 * n) continue;
    if (cells[cellOf(inside[i]!.x, inside[i]!.y)] !== Ground.Blocked) open.push(i);
  }
  if (open.length === 0) return false;
  const passes = [open[rng.intn(open.length)]!];
  const far = open.filter((i) => 100 * Math.abs(i - passes[0]!) > 35 * n);
  if (far.length > 0 && rng.percent(60)) passes.push(far[rng.intn(far.length)]!);
  for (let i = 0; i < n; i++) {
    // Thin at both ends, and uneven on the way.
    const end = Math.min(1000, Math.trunc((6000 * Math.min(i, n - 1 - i)) / n));
    const width = Math.trunc(
      (RIDGE_WIDTH * (550 + Math.trunc((45 * end) / 100)) * (850 + 30 * ((i * 37) % 10))) / 1000000,
    );
    const p = inside[i]!;
    const gap = PASS_WIDTH + Math.trunc((width * 4) / 5);
    if (passes.some((k) => dist2(inside[k]!, p) < gap * gap)) continue;
    disc(cells, p.x, p.y, width, MOUNTAIN);
  }
  ridges.push(inside);
  return true;
}

/** Draws the ground of one map. */
function drawGround(rng: Rng, guild: Vec, around: AroundValue, t: Tuning): Uint8Array {
  const cells = new Uint8Array(CELLS).fill(Ground.Blocked);
  const x = Math.min(MAP_HALF_SIZE - 400, t.play_half_width + DIG_PAST);
  const y = Math.min(MAP_HALF_SIZE - 400, t.play_half_height + DIG_PAST);
  const all = MAP_HALF_SIZE;
  const sites = scatter(rng, guild, all, all, LAND_GAP, 400, t.terrain_land_count);
  const hand: number[] = [];
  while (hand.length < sites.length) hand.push(...LAND_DEAL);
  const lands = sites.map((at, i) => {
    if (i === 0) return { at, land: around === Around.Wood ? Land.Wood : Land.Meadow };
    return { at, land: hand.splice(rng.intn(Math.min(hand.length, LAND_DEAL.length)), 1)[0]! };
  });
  dig(cells, rng, guild, x, y, t);
  layLands(cells, rng, lands, x, y);

  // The lake, or the first mountain, lies this way from the guild.
  const facing = rng.intn(360);
  if (around === Around.Waterside) {
    const away = t.terrain_clear_radius + 800;
    for (let k = -3; k <= 3; k++) {
      disc(
        cells,
        guild.x +
          Math.trunc((cosDeg(facing) * away - sinDeg(facing) * k * 420) / 10000) +
          between(rng, -200, 199),
        guild.y +
          Math.trunc((sinDeg(facing) * away + cosDeg(facing) * k * 420) / 10000) +
          between(rng, -200, 199),
        between(rng, 600, 899),
        Ground.Slow,
      );
    }
  }
  const ridges: Vec[][] = [];
  for (let r = 0; r < t.terrain_ridge_count; r++) {
    const first = r === 0 ? { facing, foot: around === Around.MountainFoot } : undefined;
    for (let k = 0; k < RIDGE_TRIES; k++) {
      if (raiseRidge(cells, rng, guild, first, ridges, x, y, t)) break;
    }
  }
  disc(cells, guild.x, guild.y, t.terrain_clear_radius, Ground.Open);
  cells[cellOf(guild.x, guild.y)] = Ground.Open;
  return cells;
}

/** Makes the map of a run: where the guild stands, and the ground. */
export function makeMap(rng: Rng, t: Tuning): MadeMap {
  const play: PlayArea = {
    min_x: -t.play_half_width,
    max_x: t.play_half_width,
    min_y: -t.play_half_height,
    max_y: t.play_half_height,
  };
  const guild = guildPlace(rng, t);
  const around = rng.intn(4) as AroundValue;
  if (t.terrain_land_count === 0) {
    const flat = new Terrain(new Uint8Array(CELLS), t.terrain_slow_percent, { play });
    return { guild, around, terrain: flat, draws: 0, roomy: true };
  }
  const ring = nestRing(t.nest_ring_steps, t);
  const want = WIDE_RING.nests + WIDE_RING.apexes;
  let best: Terrain | undefined;
  let bestRoom = -1;
  let draws = 0;
  while (draws < MAX_DRAWS && bestRoom < want) {
    draws++;
    const cells = drawGround(rng, guild, around, t);
    const mountain = new Uint8Array(CELLS);
    for (let i = 0; i < CELLS; i++) {
      if (cells[i] !== MOUNTAIN) continue;
      mountain[i] = 1;
      cells[i] = Ground.Blocked;
    }
    const terrain = new Terrain(cells, t.terrain_slow_percent, { play, mountain });
    // Ground that cannot reach the guild is blocked, so that every place has a way home.
    const f = terrain.guildField(guild);
    for (let i = 0; i < CELLS; i++) if (!f.reachable(i)) cells[i] = Ground.Blocked;
    const room =
      terrain.roomAt(guild, ring, nestGap(ring, t), WIDE_RING.nests) +
      terrain.roomAt(guild, apexWalk(ring, t), t.apex_min_gap, WIDE_RING.apexes);
    if (room > bestRoom) {
      best = terrain;
      bestRoom = room;
    }
  }
  return { guild, around, terrain: best!, draws, roomy: bestRoom >= want };
}

/** How far a new nest stays from the others, by its walk to the guild. */
export function nestGap(walk: number, t: Tuning): number {
  const wide = Math.trunc((walk * t.nest_gap_percent) / 100);
  return Math.trunc(Math.max(t.nest_gap_min, Math.min(t.nest_gap_max, wide)) / 6);
}
