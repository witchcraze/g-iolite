import type { Vec } from "@g-iolite/core";
import { VIEW_ROOM } from "./mapScale.js";

/** World coordinate bounds matching @g-iolite/core MAP_HALF_SIZE ([-12000, +12000]). */
export const WORLD_HALF_SIZE = 12000;
/** How far one can zoom in, against the widest view. */
export const MAX_ZOOM = 8;
/** How long the home view takes to widen. */
export const WIDEN_MS = 1200;

/** How far a view reaches from its middle to each side, and up and down. */
export interface Reach {
  readonly x: number;
  readonly y: number;
}

/** The nearest coordinate on the map. */
export function clampToWorld(v: number): number {
  return Math.max(-WORLD_HALF_SIZE, Math.min(WORLD_HALF_SIZE, v));
}

/**
 * Which part of the world the screen shows. All positions on the screen are in
 * CSS pixels from the canvas's top left corner. No DOM and no PixiJS here, so
 * that the mapping between the screen and the world has plain unit tests.
 */
export class MapCamera {
  private width = 1;
  private height = 1;
  /** The height at the bottom that a panel covers. */
  private coveredBottom = 0;
  private focus: Vec = { x: 0, y: 0 };
  private homeReach: Reach = { x: WORLD_HALF_SIZE, y: WORLD_HALF_SIZE };
  private widestRadius = WORLD_HALF_SIZE;
  private atHome = true;
  private scaleValue = 1;
  /** Where the world's (0, 0) is on the screen. */
  private offsetX = 0;
  private offsetY = 0;

  get scale(): number {
    return this.scaleValue;
  }

  get x(): number {
    return this.offsetX;
  }

  get y(): number {
    return this.offsetY;
  }

  /** Whether the view is the game's own choice, not one the player moved or zoomed to. */
  isHome(): boolean {
    return this.atHome;
  }

  /** Sets the size of the screen. A view the player chose keeps its middle and its scale. */
  setViewport(width: number, height: number, coveredBottom = 0): void {
    const middle = this.screenToWorld(this.width / 2, this.height / 2);
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.coveredBottom = Math.max(0, Math.min(coveredBottom, this.height / 2));
    if (this.atHome) {
      this.goHome();
    } else {
      this.place(this.scaleValue, middle, this.width / 2, this.height / 2);
    }
  }

  /**
   * Sets what the home view shows: everything within `reach` of the guild. Zooming out
   * ends where everything within `widest` shows. A view the player chose stays as it is
   * until they go home.
   */
  setHome(guild: Vec, reach: Reach, widest: number): void {
    this.widestRadius = widest;
    const { x, y } = this.homeReach;
    if (guild.x === this.focus.x && guild.y === this.focus.y && reach.x === x && reach.y === y) {
      return;
    }
    this.focus = { x: guild.x, y: guild.y };
    this.homeReach = { x: reach.x, y: reach.y };
    if (this.atHome) {
      this.goHome();
    }
  }

  /** Shows the home view, as large as the uncovered part of the screen allows. */
  goHome(): void {
    this.atHome = true;
    this.scaleValue = this.scaleFor(this.homeReach.x, this.homeReach.y);
    this.offsetX = this.width / 2 - this.focus.x * this.scaleValue;
    this.offsetY = (this.height - this.coveredBottom) / 2 - this.focus.y * this.scaleValue;
  }

  /** Moves the map by a distance on the screen. */
  panBy(dx: number, dy: number): void {
    if (dx === 0 && dy === 0) {
      return;
    }
    const middle = this.screenToWorld(this.width / 2 - dx, this.height / 2 - dy);
    this.atHome = false;
    this.place(this.scaleValue, middle, this.width / 2, this.height / 2);
  }

  /** Zooms by `factor`, keeping the point of the world under (sx, sy) in its place. */
  zoomAt(sx: number, sy: number, factor: number): void {
    const min = this.scaleFor(this.widestRadius, this.widestRadius);
    const scale = Math.max(min, Math.min(min * MAX_ZOOM, this.scaleValue * factor));
    if (scale === this.scaleValue) {
      return;
    }
    const under = this.screenToWorld(sx, sy);
    this.atHome = false;
    this.place(scale, under, sx, sy);
  }

  screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.offsetX) / this.scaleValue,
      y: (sy - this.offsetY) / this.scaleValue,
    };
  }

  worldToScreen(p: Vec): { x: number; y: number } {
    return {
      x: p.x * this.scaleValue + this.offsetX,
      y: p.y * this.scaleValue + this.offsetY,
    };
  }

  /** The scale at which a view that reaches this far just fits the uncovered part of the screen. */
  private scaleFor(x: number, y: number): number {
    return Math.min(this.width / x, (this.height - this.coveredBottom) / y) / 2;
  }

  /** Puts a point of the world at (sx, sy), but never the whole world out of sight. */
  private place(scale: number, point: Vec, sx: number, sy: number): void {
    // The middle of the screen stays on the map.
    const middleX = clampToWorld(point.x + (this.width / 2 - sx) / scale);
    const middleY = clampToWorld(point.y + (this.height / 2 - sy) / scale);
    this.scaleValue = scale;
    this.offsetX = this.width / 2 - middleX * scale;
    this.offsetY = this.height / 2 - middleY * scale;
  }
}

/**
 * How far the home view of a run reaches. It starts with the ring of the 闇だまり and
 * widens, once and smoothly, for each 灯喰い that would be out of sight, and only in the
 * direction it needs: a wide screen has room at its sides, a phone above and below. It
 * never narrows during a run, so that the map moves as little as possible.
 */
export class HomeView {
  private from: Reach;
  private to: Reach;
  private sinceMs = 0;

  constructor(radius: number) {
    this.from = this.to = { x: radius, y: radius };
  }

  reach(guild: Vec, apexes: readonly { readonly pos: Vec }[], nowMs: number): Reach {
    let { x, y } = this.to;
    for (const { pos } of apexes) {
      x = Math.max(x, Math.abs(pos.x - guild.x) + VIEW_ROOM);
      y = Math.max(y, Math.abs(pos.y - guild.y) + VIEW_ROOM);
    }
    if (x > this.to.x || y > this.to.y) {
      this.from = this.at(nowMs);
      this.to = { x, y };
      this.sinceMs = nowMs;
    }
    return this.at(nowMs);
  }

  private at(nowMs: number): Reach {
    const t = Math.max(0, Math.min(1, (nowMs - this.sinceMs) / WIDEN_MS));
    const eased = t * t * (3 - 2 * t);
    const { from, to } = this;
    return { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
  }
}
