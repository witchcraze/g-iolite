import type { AdventurerView, TerrainView, Vec, View } from "@g-iolite/core";
import { Ground } from "@g-iolite/session";
import type { MutablePoint } from "./interpolator.js";

/**
 * Where to draw the figures of a crowd (#131). Members of a squad stand on one spot and
 * enemies can walk onto it, so drawn in place they would hide each other. This moves only
 * the drawing: a squad spreads around its spot, and enemies step back until they touch it.
 * Lengths are in world units; `radius` is the drawn radius of a figure.
 */

/** The angle between neighbours of a sunflower's seeds, which fill a disc evenly. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** Radii from the middle of a squad to its outermost figure at most. */
const MAX_SPREAD = 3;
/** Half the widest walking crowd, in world units (§3.6). */
const ROAD_RADIUS = 300;
/** Stable places in a disc, shared by all frames. */
const LANES = Array.from({ length: 256 }, (_, id) => {
  const angle = id * GOLDEN_ANGLE;
  return { x: Math.cos(angle), y: Math.sin(angle), reach: ROAD_RADIUS * Math.sqrt((id % 7) / 6) };
});
/** Radii from the spot to the middle of each squad once several have members. */
const SQUAD_SHIFT = 1.5;

/** A squad as drawn: its middle, and how far its figures reach. */
export interface Spot extends MutablePoint {
  radius: number;
}

export class Crowd {
  private view: View | null = null;
  private readonly slots = new Map<number, number>();
  private readonly sizes: number[] = [];
  private filledSquads = 0;
  /** The guild's house as drawn. */
  private house: Readonly<Spot> | null = null;

  private terrain: TerrainView | null = null;
  /** Summed-area table: a segment through an entirely open rectangle needs no sweep. */
  private walls = new Uint32Array(0);

  setTerrain(terrain: TerrainView): void {
    this.terrain = terrain;
    const { size, cells } = terrain;
    const stride = size + 1;
    this.walls = new Uint32Array(stride * stride);
    for (let y = 0; y < size; y++) {
      let rowWalls = 0;
      for (let x = 0; x < size; x++) {
        if (cells[y * size + x] === Ground.Blocked) rowWalls++;
        this.walls[(y + 1) * stride + x + 1] = this.walls[y * stride + x + 1]! + rowWalls;
      }
    }
  }

  setHouse(guild: Vec, radius: number): void {
    this.house = { x: guild.x, y: guild.y, radius };
  }

  /** Gives each member its place in its squad. */
  update(view: View): void {
    if (view === this.view) {
      return;
    }
    this.view = view;
    this.slots.clear();
    this.sizes.length = 0;
    for (const adv of view.adventurers) {
      const size = this.sizes[adv.squad] ?? 0;
      this.slots.set(adv.id, size);
      this.sizes[adv.squad] = size + 1;
    }
    this.filledSquads = this.sizes.filter((size) => size > 0).length;
  }

  /**
   * Moves the spot of an adventurer to the middle of the squad as drawn: off the other squads,
   * and beside the house if it stands there, so that the house stays in sight (#301). Each
   * squad always moves its own way, so that nothing jumps when it walks past the guild.
   */
  placeSquad(adv: AdventurerView, radius: number, spot: Spot): void {
    const size = this.sizes[adv.squad] ?? 1;
    spot.radius = (1 + this.spread(size, size)) * radius;
    let shift = this.filledSquads > 1 ? SQUAD_SHIFT * radius : 0;
    const { house } = this;
    if (house !== null) {
      const touch = house.radius + spot.radius;
      const share = Math.min(1, Math.hypot(spot.x - house.x, spot.y - house.y) / (2 * touch));
      shift = Math.max(shift, touch * (1 - share) ** 2);
    }
    const count = this.view?.squads.length ?? 4;
    if (count > 4 && this.filledSquads > 4)
      shift = Math.max(shift, (SQUAD_SHIFT * radius * this.filledSquads) / 4);
    const angle = Math.PI * (0.75 + adv.squad * (count > 4 ? 2 / count : 0.5));
    spot.x += Math.cos(angle) * shift;
    spot.y += Math.sin(angle) * shift;
  }

  /** Moves the middle of a squad to the place of one of its members. */
  placeMember(adv: AdventurerView, radius: number, point: MutablePoint): void {
    const slot = this.slots.get(adv.id) ?? 0;
    const spread = this.spread(slot + 1, this.sizes[adv.squad] ?? 1) * radius;
    point.x += Math.cos(slot * GOLDEN_ANGLE) * spread;
    point.y += Math.sin(slot * GOLDEN_ANGLE) * spread;
  }

  /** Spreads walkers across the road, but lets a fight keep its touching distance (#302). */
  placeEnemy(
    id: number,
    radius: number,
    spots: readonly Readonly<Spot>[],
    point: MutablePoint,
  ): void {
    const x = point.x;
    const y = point.y;
    const lane = LANES[id % LANES.length]!;
    let nearest: Readonly<Spot> | null = null;
    let nearestSq = 1;
    // Include the house even when there is no adventurer guarding it.
    for (let i = 0; i <= spots.length; i++) {
      const spot = i === spots.length ? this.house : spots[i]!;
      if (spot === null) continue;
      const dx = x - spot.x;
      const dy = y - spot.y;
      const touch = spot.radius + radius;
      const reach = Math.max(2 * touch, touch + 2 * ROAD_RADIUS);
      if (dx <= -reach || dx >= reach || dy <= -reach || dy >= reach) continue;
      const sq = (dx * dx + dy * dy) / (reach * reach);
      if (sq < nearestSq) {
        nearest = spot;
        nearestSq = sq;
      }
    }

    let shift = lane.reach;
    if (nearest !== null) {
      const touch = nearest.radius + radius;
      const distance = Math.sqrt(nearestSq) * Math.max(2 * touch, touch + 2 * ROAD_RADIUS);
      shift *= Math.min(1, Math.max(0, (distance - touch) / (2 * ROAD_RADIUS)));
    }
    point.x += lane.x * shift;
    point.y += lane.y * shift;

    if (nearest !== null) {
      const touch = nearest.radius + radius;
      const dx = point.x - nearest.x;
      const dy = point.y - nearest.y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance < 2 * touch) {
        const back = touch * (1 - distance / (2 * touch)) ** 2;
        point.x += (distance > 0 ? dx / distance : lane.x) * back;
        point.y += (distance > 0 ? dy / distance : lane.y) * back;
      }
    }
    this.keepOnRoad(x, y, point);
  }

  /**
   * A walking enemy strikes the member actually hit, not the house or the centre of
   * the squad. At full reach the target can itself step up to one figure radius
   * from its resting place and still touch the attacker. Never cross blocked ground.
   */
  strikeMember(
    point: MutablePoint,
    target: Vec,
    enemyRadius: number,
    memberRadius: number,
    swing: number,
  ): void {
    const x = point.x;
    const y = point.y;
    const dx = target.x - x;
    const dy = target.y - y;
    const distance = Math.hypot(dx, dy);
    if (distance === 0) return;
    const step = swing * Math.min(distance, Math.max(memberRadius, distance - enemyRadius));
    point.x += (dx / distance) * step;
    point.y += (dy / distance) * step;
    this.keepOnRoad(x, y, point);
  }

  /** Stop just before the first blocked cell, even if the other side of the wall is open. */
  keepOnRoad(x: number, y: number, point: MutablePoint): void {
    const terrain = this.terrain;
    if (terrain === null) return;
    const { cell, size, origin, cells } = terrain;
    let col = Math.floor((x - origin) / cell);
    let row = Math.floor((y - origin) / cell);
    const endCol = Math.floor((point.x - origin) / cell);
    const endRow = Math.floor((point.y - origin) / cell);
    if (col === endCol && row === endRow) return;
    const left = Math.min(col, endCol);
    const right = Math.max(col, endCol) + 1;
    const top = Math.min(row, endRow);
    const bottom = Math.max(row, endRow) + 1;
    if (left >= 0 && right <= size && top >= 0 && bottom <= size) {
      const lo = top * (size + 1);
      const hi = bottom * (size + 1);
      if (
        this.walls[hi + right]! - this.walls[hi + left]! ===
        this.walls[lo + right]! - this.walls[lo + left]!
      )
        return;
    }
    const dx = point.x - x;
    const dy = point.y - y;
    const sx = Math.sign(dx);
    const sy = Math.sign(dy);
    const stepX = dx === 0 ? Infinity : cell / Math.abs(dx);
    const stepY = dy === 0 ? Infinity : cell / Math.abs(dy);
    let nextX = dx === 0 ? Infinity : (origin + (col + (sx > 0 ? 1 : 0)) * cell - x) / dx;
    let nextY = dy === 0 ? Infinity : (origin + (row + (sy > 0 ? 1 : 0)) * cell - y) / dy;
    while (col !== endCol || row !== endRow) {
      const t = Math.min(col === endCol ? Infinity : nextX, row === endRow ? Infinity : nextY);
      if (col !== endCol && nextX === t) {
        col += sx;
        nextX += stepX;
      }
      if (row !== endRow && nextY === t) {
        row += sy;
        nextY += stepY;
      }
      if (
        col < 0 ||
        row < 0 ||
        col >= size ||
        row >= size ||
        cells[row * size + col] === Ground.Blocked
      ) {
        const before = Math.max(0, t - 1e-7);
        point.x = x + dx * before;
        point.y = y + dy * before;
        return;
      }
    }
  }

  /** Radii from the middle to the `n`th of `size` figures. */
  private spread(n: number, size: number): number {
    const step = Math.min(1.25, MAX_SPREAD / Math.sqrt(Math.max(1, size - 1)));
    return step * Math.sqrt(n - 1);
  }
}
