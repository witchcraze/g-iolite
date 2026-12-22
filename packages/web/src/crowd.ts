import type { AdventurerView, Vec, View } from "@g-iolite/core";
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
    const angle = Math.PI * (0.75 + adv.squad / 2);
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

  /**
   * Moves the spot of an enemy off its neighbours, and back from the nearest of the squads
   * at `spots`. It never comes closer than touching, and how far it steps back falls to
   * nothing at twice that distance, so that it never jumps.
   */
  placeEnemy(
    id: number,
    radius: number,
    spots: readonly Readonly<Spot>[],
    point: MutablePoint,
  ): void {
    const angle = id * GOLDEN_ANGLE;
    const jitter = radius * 1.2 * Math.sqrt((id % 7) / 6);
    point.x += Math.cos(angle) * jitter;
    point.y += Math.sin(angle) * jitter;

    let nearest: Readonly<Spot> | null = null;
    // The distance against that of twice touching.
    let nearestSq = 1;
    for (const spot of spots) {
      const dx = point.x - spot.x;
      const dy = point.y - spot.y;
      const reach = 2 * (spot.radius + radius);
      const sq = (dx * dx + dy * dy) / (reach * reach);
      if (sq < nearestSq) {
        nearest = spot;
        nearestSq = sq;
      }
    }
    if (nearest === null) {
      return;
    }
    const touch = nearest.radius + radius;
    const share = Math.sqrt(nearestSq);
    const distance = share * 2 * touch;
    const back = touch * (1 - share) ** 2;
    const dx = distance > 0 ? (point.x - nearest.x) / distance : Math.cos(angle);
    const dy = distance > 0 ? (point.y - nearest.y) / distance : Math.sin(angle);
    point.x += dx * back;
    point.y += dy * back;
  }

  /** Radii from the middle to the `n`th of `size` figures. */
  private spread(n: number, size: number): number {
    const step = Math.min(1.25, MAX_SPREAD / Math.sqrt(Math.max(1, size - 1)));
    return step * Math.sqrt(n - 1);
  }
}
