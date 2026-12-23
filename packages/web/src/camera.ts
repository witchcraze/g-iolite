import type { TerrainView, Vec, View } from "@g-iolite/core";
import { VIEW_ROOM, type MapScale } from "./mapScale.js";

/** World coordinate bounds matching @g-iolite/core MAP_HALF_SIZE ([-12000, +12000]). */
export const WORLD_HALF_SIZE = 12000;
/** How far one can zoom in, against the widest view. */
export const MAX_ZOOM = 10;
/** How long the home view takes to widen. */
export const WIDEN_MS = 1200;

/** What is kept free between the news and the places below it, in pixels. */
const NEWS_GAP = 12;

/** A part of the world. */
export interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** What the home view shows: all of the box, and (x, y) as near to the middle as that allows. */
export interface HomeFrame extends Box, Vec {
  /** The height at the top of the screen that the news covers, in pixels. */
  readonly coveredTop: number;
}

/** The screen, and the bottom edge of the news at its top, in pixels. */
export interface Screen {
  readonly width: number;
  readonly height: number;
  readonly newsBottom: number;
}

/** The nearest coordinate on the map. */
export function clampToWorld(v: number): number {
  return Math.max(-WORLD_HALF_SIZE, Math.min(WORLD_HALF_SIZE, v));
}

const WORLD: Box = {
  left: -WORLD_HALF_SIZE,
  right: WORLD_HALF_SIZE,
  top: -WORLD_HALF_SIZE,
  bottom: WORLD_HALF_SIZE,
};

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
  private home: HomeFrame = { ...WORLD, x: 0, y: 0, coveredTop: 0 };
  private widest: Box = WORLD;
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
   * Sets what the home view shows. Zooming out ends where all of `widest` shows. A view the
   * player chose stays as it is until they go home.
   */
  setHome(home: HomeFrame, widest: Box): void {
    this.home = home;
    this.widest = widest;
    if (this.atHome) {
      this.goHome();
    }
  }

  /** Shows the home view, as large as the uncovered part of the screen allows. */
  goHome(): void {
    this.atHome = true;
    const { left, right, top, bottom, x, y } = this.home;
    const scale = this.scaleFor(this.home);
    const halfWidth = this.width / 2 / scale;
    const halfHeight = this.roomHeight / 2 / scale;
    this.scaleValue = scale;
    this.offsetX = this.width / 2 - between(right - halfWidth, x, left + halfWidth) * scale;
    this.offsetY =
      this.coveredTop +
      this.roomHeight / 2 -
      between(bottom - halfHeight, y, top + halfHeight) * scale;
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
    const min = this.scaleFor(this.widest);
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

  /** The height at the top that the news covers, but never most of the screen. */
  private get coveredTop(): number {
    return Math.min(this.home.coveredTop, (this.height - this.coveredBottom) / 2);
  }

  /** The height of the uncovered part of the screen. */
  private get roomHeight(): number {
    return this.height - this.coveredBottom - this.coveredTop;
  }

  /** The scale at which a box just fits the uncovered part of the screen. */
  private scaleFor({ left, right, top, bottom }: Box): number {
    return Math.min(this.width / (right - left), this.roomHeight / (bottom - top));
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

/** `v`, or the nearer end of the range it is outside of. */
function between(low: number, v: number, high: number): number {
  return Math.max(low, Math.min(high, v));
}

/** The parts of a view that decide what the home view shows. */
export type HomeContent = Pick<View, "guild" | "nest_ring" | "nests" | "apexes">;

/**
 * What the home view of a run shows (prototype-spec §3.7, #300). It starts with the ring of the
 * 闇だまり around the guild and widens, smoothly, each time the ring does: up to the whole play
 * area, or on a screen held upright only as far as the ring needs. Its middle goes from the
 * guild to the middle of the play area meanwhile. A 灯喰い that would be out of sight widens it
 * too. It never narrows during a run, so that the map moves as little as possible.
 */
export class HomeView {
  /** The play area with room for the marks at its edge, which no home view goes beyond. */
  readonly widest: Box;
  /** All the places of 闇だまり and 灯喰い so far. */
  private places: Box | null = null;
  private from: HomeFrame | null = null;
  private to: HomeFrame | null = null;
  private sinceMs = 0;
  private width = 0;
  private height = 0;
  private coveredTop = 0;

  constructor(
    play: TerrainView["play"],
    private readonly scale: Pick<MapScale, "firstRing" | "lastRing">,
  ) {
    this.widest = {
      left: play.min_x - VIEW_ROOM,
      right: play.max_x + VIEW_ROOM,
      top: play.min_y - VIEW_ROOM,
      bottom: play.max_y + VIEW_ROOM,
    };
  }

  frame(view: HomeContent, screen: Screen, nowMs: number): HomeFrame {
    const covered = screen.newsBottom + NEWS_GAP;
    const resized = screen.width !== this.width || screen.height !== this.height;
    this.width = screen.width;
    this.height = screen.height;
    // News that gets shorter again does not move the map.
    this.coveredTop = resized ? covered : Math.max(covered, this.coveredTop);
    for (const places of [view.nests, view.apexes]) {
      for (const { pos } of places) {
        const place = this.around(pos, 0);
        this.places = this.places === null ? place : union(this.places, place);
      }
    }

    const to = this.target(view);
    if (this.from === null || this.to === null || resized) {
      // On another screen it is found anew, at once like the rest of the page.
      this.from = this.to = to;
    } else if (!sameFrame(to, this.to)) {
      this.from = this.at(this.from, this.to, nowMs);
      this.to = to;
      this.sinceMs = nowMs;
    }
    return this.at(this.from, this.to, nowMs);
  }

  /** What to show once the view has come to rest. */
  private target({ guild, nest_ring }: HomeContent): HomeFrame {
    const { firstRing, lastRing } = this.scale;
    const { widest } = this;
    const grown = lastRing > firstRing ? (nest_ring - firstRing) / (lastRing - firstRing) : 0;
    const t = between(0, grown, 1);
    let box = this.around(guild, nest_ring);
    if (this.width >= this.height) {
      box = union(box, mixBox(this.around(guild, firstRing), widest, t));
    }
    if (this.places !== null) {
      box = union(box, this.places);
    }
    return {
      ...box,
      x: mix(guild.x, (widest.left + widest.right) / 2, t),
      y: mix(guild.y, (widest.top + widest.bottom) / 2, t),
      coveredTop: this.coveredTop,
    };
  }

  /** Everything within `radius` of a place, with room for marks, as far as it is in the play area. */
  private around({ x, y }: Vec, radius: number): Box {
    const reach = radius + VIEW_ROOM;
    const { left, right, top, bottom } = this.widest;
    return {
      left: Math.max(left, x - reach),
      right: Math.min(right, x + reach),
      top: Math.max(top, y - reach),
      bottom: Math.min(bottom, y + reach),
    };
  }

  private at(from: HomeFrame, to: HomeFrame, nowMs: number): HomeFrame {
    const t = between(0, (nowMs - this.sinceMs) / WIDEN_MS, 1);
    if (t === 1 || from === to) {
      return to;
    }
    const eased = t * t * (3 - 2 * t);
    return {
      ...mixBox(from, to, eased),
      x: mix(from.x, to.x, eased),
      y: mix(from.y, to.y, eased),
      coveredTop: mix(from.coveredTop, to.coveredTop, eased),
    };
  }
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixBox(a: Box, b: Box, t: number): Box {
  return {
    left: mix(a.left, b.left, t),
    right: mix(a.right, b.right, t),
    top: mix(a.top, b.top, t),
    bottom: mix(a.bottom, b.bottom, t),
  };
}

function union(a: Box, b: Box): Box {
  return {
    left: Math.min(a.left, b.left),
    right: Math.max(a.right, b.right),
    top: Math.min(a.top, b.top),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

function sameFrame(a: HomeFrame, b: HomeFrame): boolean {
  return (
    a.left === b.left &&
    a.right === b.right &&
    a.top === b.top &&
    a.bottom === b.bottom &&
    a.x === b.x &&
    a.y === b.y &&
    a.coveredTop === b.coveredTop
  );
}
