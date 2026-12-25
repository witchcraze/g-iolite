import type { NestProfile, Vec } from "@g-iolite/core";
import type { Graphics } from "pixi.js";

/*
 * The pictures of the places on the map, in world units around their middle.
 * They are provisional and only have to be told apart: to change one, or to
 * use an image, change it here only.
 */

const ROOF = 0x38bdf8;
const WALL = 0xcbd5e1;
const DOOR = 0x475569;
const LAMP = 0xfde68a;
const PIT = 0x05010d;
const PIT_WALL = 0x2e1065;
const PIT_EDGE = 0xc084fc;
const PIT_HAZE = 0xa855f7;
const SPAWN_LIGHT = 0xf43f5e;
const PROFILE_MARK = 0xffefd1;

/** How many times as wide as an adventurer the guild's house is, and its least width on the screen. */
const HOUSE_FIGURES = 2.2;
const HOUSE_MIN_PX = 34;

/**
 * Half the width of the guild's house on the map, from the drawn radius of an adventurer
 * and the pixels a world unit takes, so that the house stays in proportion to the people (#301).
 */
export function houseSize(figureRadius: number, scale: number): number {
  return Math.max(figureRadius * HOUSE_FIGURES, HOUSE_MIN_PX / 2 / scale);
}

/** 出張所: a house with lit windows, `u` wide to each side. */
export function drawGuild(g: Graphics, at: Vec, u: number, pulse: number): void {
  const { x, y } = at;
  g.circle(x, y, u * 1.5).fill({ color: LAMP, alpha: 0.08 + pulse * 0.05 });
  g.rect(x - u * 0.75, y - u * 0.25, u * 1.5, u * 1.05).fill({ color: WALL });
  g.poly([x - u, y - u * 0.2, x, y - u * 1.05, x + u, y - u * 0.2], true).fill({ color: ROOF });
  g.rect(x - u * 0.2, y + u * 0.2, u * 0.4, u * 0.6).fill({ color: DOOR });
  g.rect(x - u * 0.57, y + u * 0.1, u * 0.25, u * 0.25)
    .rect(x + u * 0.32, y + u * 0.1, u * 0.25, u * 0.25)
    .fill({ color: LAMP });
}

/** 闇だまり: a dark pit in the ground. Before it opens, only its haze gathers. */
export function drawNest(g: Graphics, at: Vec, radius: number, open: boolean, pulse: number): void {
  const { x, y } = at;
  if (!open) {
    const r = radius * (1 + pulse * 0.5);
    g.ellipse(x, y, r, r * 0.72)
      .fill({ color: PIT_HAZE, alpha: 0.2 })
      .stroke({ color: PIT_EDGE, width: 32, alpha: 0.75 - pulse * 0.45 });
    return;
  }
  g.ellipse(x, y, radius * 1.25, radius * 0.95).fill({ color: PIT_HAZE, alpha: 0.35 });
  g.ellipse(x, y, radius, radius * 0.72)
    .fill({ color: PIT_WALL })
    .stroke({ color: PIT_EDGE, width: 45 });
  g.ellipse(x, y + radius * 0.1, radius * 0.65, radius * 0.4).fill({ color: PIT });
}

/** The three fixed tendencies use different silhouettes, even in monochrome.
 * A small badge at the pit's center, not a different terrain or enemy sprite. */
export function drawNestProfile(g: Graphics, at: Vec, profile: NestProfile, scale: number): void {
  const { x, y } = at;
  // Keep the badge legible at the widest zoom, but don't enlarge it with the pit.
  const u = 7 / scale;
  g.circle(x, y, u * 1.35).fill({ color: PIT, alpha: 0.9 });
  switch (profile) {
    case "group":
      g.circle(x, y - u * 0.53, u * 0.36)
        .circle(x - u * 0.53, y + u * 0.35, u * 0.36)
        .circle(x + u * 0.53, y + u * 0.35, u * 0.36);
      break;
    case "strong":
      g.rect(x - u * 0.7, y - u * 0.7, u * 1.4, u * 1.4);
      break;
    case "fast":
      g.poly(
        [x - u * 0.78, y - u * 0.7, x + u, y, x - u * 0.78, y + u * 0.7, x - u * 0.2, y],
        true,
      );
      break;
  }
  g.fill({ color: PROFILE_MARK });
}

/** Warning ring around an origin preparing to retire; remains when the label cannot fit. */
export function drawNestRenewal(g: Graphics, at: Vec, scale: number): void {
  const u = 12 / scale;
  g.circle(at.x, at.y, u).stroke({ color: LAMP, width: 2 / scale });
}

/** Where enemies come out next (prototype-spec §5.1.7): a glow, larger for a swarm. */
export function drawSpawnLight(g: Graphics, at: Vec, swarm: boolean, pulse: number): void {
  g.circle(at.x, at.y, (swarm ? 600 : 340) + pulse * 120).fill({
    color: SPAWN_LIGHT,
    alpha: 0.18 + pulse * 0.2,
  });
}
