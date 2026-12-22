import type { Vec } from "@g-iolite/core";
import { VIEW_ROOM } from "./mapScale.js";

/** World coordinate bounds matching @g-iolite/core MAP_HALF_SIZE ([-12000, +12000]). */
export const WORLD_HALF_SIZE = 12000;
/** How far one can zoom in, against the widest view. */
export const MAX_ZOOM = 8;
/** How long the home view takes to widen. */
export const WIDEN_MS = 1200;

/** How far the marks of a 灯喰い reach from its middle (`drawApexMarks` in renderer.ts). */
const APEX_REACH = 920;
/** What is kept free between the news and a 灯喰い, in pixels, so that longer news rarely moves the map again. */
const NEWS_GAP = 12;

/** How far a view reaches from its middle to each side, and up and down. */
export interface Reach {
  readonly x: number;
  readonly y: number;
}

/** What the home view shows: how far it reaches, and how far it is moved, in pixels. */
export interface HomeFrame extends Reach {
  readonly shiftX: number;
  readonly shiftY: number;
}

/** The part of the screen left for the map, and the news in its top left corner, in pixels. */
export interface Room {
  readonly width: number;
  readonly height: number;
  /** The right and the bottom edge of the news. */
  readonly news: Reach;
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
  private home: HomeFrame = { x: WORLD_HALF_SIZE, y: WORLD_HALF_SIZE, shiftX: 0, shiftY: 0 };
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

  /** The size of the uncovered part of the screen. */
  get roomWidth(): number {
    return this.width;
  }

  get roomHeight(): number {
    return this.height - this.coveredBottom;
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
   * Sets what the home view shows: everything within the reach of `home` from the guild,
   * moved by its shift. Zooming out ends where everything within `widest` shows. A view the
   * player chose stays as it is until they go home.
   */
  setHome(guild: Vec, home: HomeFrame, widest: number): void {
    this.widestRadius = widest;
    const { x, y, shiftX, shiftY } = this.home;
    if (
      guild.x === this.focus.x &&
      guild.y === this.focus.y &&
      home.x === x &&
      home.y === y &&
      home.shiftX === shiftX &&
      home.shiftY === shiftY
    ) {
      return;
    }
    this.focus = { x: guild.x, y: guild.y };
    this.home = home;
    if (this.atHome) {
      this.goHome();
    }
  }

  /** Shows the home view, as large as the uncovered part of the screen allows. */
  goHome(): void {
    this.atHome = true;
    this.scaleValue = this.scaleFor(this.home.x, this.home.y);
    this.offsetX = this.width / 2 + this.home.shiftX - this.focus.x * this.scaleValue;
    this.offsetY = this.roomHeight / 2 + this.home.shiftY - this.focus.y * this.scaleValue;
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
    return scaleToFit(this.width, this.roomHeight, { x, y });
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

/** The scale at which a view that reaches this far just fits. */
function scaleToFit(width: number, height: number, reach: Reach): number {
  return Math.min(width / reach.x, height / reach.y) / 2;
}

/**
 * How far the home view of a run reaches. It starts with the ring of the 闇だまり and
 * widens, once and smoothly, for each 灯喰い that would be out of sight, and only in the
 * direction it needs: a wide screen has room at its sides, a phone above and below. One
 * that would lie under the news moves the view aside into such room (#297), and only
 * without any makes it smaller. It never narrows or moves back during a run, so that the
 * map moves as little as possible.
 */
export class HomeView {
  private content: Content;
  private from: HomeFrame;
  private to: HomeFrame;
  private sinceMs = 0;
  private width = 0;
  private height = 0;

  constructor(radius: number) {
    this.content = { x: radius, y: radius, right: radius, down: radius };
    this.from = this.to = unmoved(this.content);
  }

  frame(
    guild: Vec,
    apexes: readonly { readonly pos: Vec }[],
    room: Room,
    nowMs: number,
  ): HomeFrame {
    if (room.width !== this.width || room.height !== this.height) {
      this.width = room.width;
      this.height = room.height;
      if (this.to.shiftX !== 0 || this.to.shiftY !== 0) {
        // What was moved for another screen is found anew, at once like the rest of it.
        this.from = this.to = clearOfNews(this.to, this.content, guild, apexes, room, true);
      }
    }
    let { x, y, right, down } = this.content;
    for (const { pos } of apexes) {
      const dx = pos.x - guild.x;
      const dy = pos.y - guild.y;
      x = Math.max(x, Math.abs(dx) + VIEW_ROOM);
      y = Math.max(y, Math.abs(dy) + VIEW_ROOM);
      right = Math.max(right, dx + VIEW_ROOM);
      down = Math.max(down, dy + VIEW_ROOM);
    }
    this.content = { x, y, right, down };
    const last = this.to;
    const wide = { ...last, x: Math.max(x, last.x), y: Math.max(y, last.y) };
    const to = clearOfNews(wide, this.content, guild, apexes, room);
    if (
      to.x !== last.x ||
      to.y !== last.y ||
      to.shiftX !== last.shiftX ||
      to.shiftY !== last.shiftY
    ) {
      this.from = this.at(nowMs);
      this.to = to;
      this.sinceMs = nowMs;
    }
    return this.at(nowMs);
  }

  private at(nowMs: number): HomeFrame {
    const t = Math.max(0, Math.min(1, (nowMs - this.sinceMs) / WIDEN_MS));
    const eased = t * t * (3 - 2 * t);
    const { from, to } = this;
    const between = (a: number, b: number): number => a + (b - a) * eased;
    return {
      x: between(from.x, to.x),
      y: between(from.y, to.y),
      shiftX: between(from.shiftX, to.shiftX),
      shiftY: between(from.shiftY, to.shiftY),
    };
  }
}

/** All that the home view has to hold: its reach, and how much of it lies right of and below the guild. */
interface Content extends Reach {
  readonly right: number;
  readonly down: number;
}

function unmoved({ x, y }: Reach): HomeFrame {
  return { x, y, shiftX: 0, shiftY: 0 };
}

/**
 * The view `home`, changed as little as it takes to show the content and every 灯喰い
 * beside the news. It starts from the middle again if `anew`, or if the content has
 * outgrown the shift.
 */
function clearOfNews(
  home: HomeFrame,
  content: Content,
  guild: Vec,
  apexes: readonly { readonly pos: Vec }[],
  { width, height, news }: Room,
  anew = false,
): HomeFrame {
  const fits = ({ x, y, shiftX, shiftY }: HomeFrame): boolean => {
    const scale = scaleToFit(width, height, { x, y });
    return (
      (shiftX === 0 || shiftX <= width / 2 - content.right * scale + 1e-6) &&
      (shiftY === 0 || shiftY <= height / 2 - content.down * scale + 1e-6)
    );
  };
  const start = anew || !fits(home) ? unmoved(content) : home;
  const scale = scaleToFit(width, height, start);
  const clearX = news.x + NEWS_GAP;
  const clearY = news.y + NEWS_GAP;
  let hidden = false;
  // How far the view would have to move to the right, or down, for all of them.
  let right = 0;
  let down = 0;
  // How far they reach to the left of the guild, and above it.
  let west = content.x;
  let north = content.y;
  for (const { pos } of apexes) {
    const dx = pos.x - guild.x - APEX_REACH;
    const dy = pos.y - guild.y - APEX_REACH;
    const left = width / 2 + start.shiftX + dx * scale;
    const top = height / 2 + start.shiftY + dy * scale;
    hidden ||= left < news.x && top < news.y;
    if (top < clearY) {
      right = Math.max(right, clearX - left);
    }
    if (left < clearX) {
      down = Math.max(down, clearY - top);
    }
    west = Math.max(west, -dx);
    north = Math.max(north, -dy);
  }
  if (!hidden) {
    return start;
  }
  const moves = [
    { ...start, shiftX: start.shiftX + right },
    { ...start, shiftY: start.shiftY + down },
  ];
  const [nearer] = (right <= down ? moves : moves.reverse()).filter(fits);
  if (nearer !== undefined) {
    return nearer;
  }
  // No room as it is: smaller, until everything goes to the right of the news or below it.
  const beside = Math.max(0, width - clearX) / (content.right + west);
  const below = Math.max(0, height - clearY) / (content.down + north);
  const smaller = Math.min(scale, Math.max(beside, below));
  const reach = { x: width / 2 / smaller, y: height / 2 / smaller };
  return beside > below
    ? { ...reach, shiftX: width / 2 - content.right * smaller, shiftY: 0 }
    : { ...reach, shiftX: 0, shiftY: height / 2 - content.down * smaller };
}
