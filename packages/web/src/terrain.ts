import type { TerrainView } from "@g-iolite/core";
import { Ground } from "@g-iolite/session";
import { WORLD_HALF_SIZE } from "./camera.js";

/** The picture of the ground has this many pixels along each side of a cell, for a smooth darkness. */
const PX_PER_CELL = 2;

export interface GroundColors {
  readonly open: number;
  readonly slow: number;
  readonly blocked: number;
  readonly mountain: number;
  /** What the ground fades to beyond the play area. */
  readonly dark: number;
}

export interface GroundPicture {
  /** The width and the height in pixels. */
  readonly size: number;
  /** RGBA. */
  readonly data: Uint8ClampedArray<ArrayBuffer>;
}

/**
 * How dark the ground is at a place, from 0 in the play area to 1 at the edge of the map
 * (prototype-spec §3.7), so that nothing shows where the map ends.
 */
export function darknessAt(play: TerrainView["play"], x: number, y: number): number {
  const past = (v: number, min: number, max: number): number => {
    const [out, room] =
      v > max ? [v - max, WORLD_HALF_SIZE - max] : [min - v, min + WORLD_HALF_SIZE];
    // All dark a little before the edge.
    return out <= 0 ? 0 : Math.min(1, out / Math.max(1, room * 0.95));
  };
  // Rounded at the corners of the play area, and slow at first, so that no line shows.
  const across = past(x, play.min_x, play.max_x);
  const down = past(y, play.min_y, play.max_y);
  const t = Math.min(1, Math.hypot(across, down));
  return t * t * (3 - 2 * t);
}

/**
 * The ground of the whole map as one small picture with the darkness in it. One opaque
 * picture costs less to draw than the shapes of the cells with a darkness on top.
 */
export function groundPicture(terrain: TerrainView, colors: GroundColors): GroundPicture {
  const { cells, mountain, play } = terrain;
  const size = terrain.size * PX_PER_CELL;
  const unit = terrain.cell / PX_PER_CELL;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const cell = Math.trunc(row / PX_PER_CELL) * terrain.size + Math.trunc(col / PX_PER_CELL);
      const ground = cells[cell];
      // Mountains are blocked ground as well.
      const color =
        mountain[cell] === 1
          ? colors.mountain
          : ground === Ground.Blocked
            ? colors.blocked
            : ground === Ground.Slow
              ? colors.slow
              : colors.open;
      const x = terrain.origin + (col + 0.5) * unit;
      const y = terrain.origin + (row + 0.5) * unit;
      const dark = darknessAt(play, x, y);
      const at = (row * size + col) * 4;
      for (const [i, shift] of [16, 8, 0].entries()) {
        const from = (color >> shift) & 0xff;
        data[at + i] = from + (((colors.dark >> shift) & 0xff) - from) * dark;
      }
      data[at + 3] = 255;
    }
  }
  return { size, data };
}
