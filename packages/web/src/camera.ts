import type { Vec } from "@g-iolite/core";

/** World coordinate bounds matching @g-iolite/core MAP_HALF_SIZE ([-12000, +12000]). */
export const WORLD_HALF_SIZE = 12000;
/** Room around the guild for the 闇だまり, which open 4000 away, and their marks. */
export const NEST_VIEW_RADIUS = 4900;
/** Room around the guild for the 灯喰い, which stand 7000 away, and their marks. */
export const APEX_VIEW_RADIUS = 7900;
/** How far one can zoom in, against the widest view. */
export const MAX_ZOOM = 8;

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
  private homeRadius = NEST_VIEW_RADIUS;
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
   * Sets what the home view shows: everything within `radius` of the guild. A
   * view the player chose stays as it is until they go home.
   */
  setHome(guild: Vec, radius: number): void {
    if (guild.x === this.focus.x && guild.y === this.focus.y && radius === this.homeRadius) {
      return;
    }
    this.focus = { x: guild.x, y: guild.y };
    this.homeRadius = radius;
    if (this.atHome) {
      this.goHome();
    }
  }

  /** Shows the home view, as large as the uncovered part of the screen allows. */
  goHome(): void {
    this.atHome = true;
    this.scaleValue = this.scaleFor(this.homeRadius);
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
    const min = this.scaleFor(APEX_VIEW_RADIUS);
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

  /** The scale at which a circle of `radius` just fits the uncovered part of the screen. */
  private scaleFor(radius: number): number {
    return Math.min(this.width, this.height - this.coveredBottom) / (radius * 2);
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
