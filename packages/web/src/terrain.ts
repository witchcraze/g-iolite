import type { GroundValue, TerrainView } from "@g-iolite/core";

export interface GroundRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The cells of one ground as rectangles in world coordinates, one per
 * unbroken stretch of a row, so the map needs hundreds of shapes, not thousands.
 * Mountains are blocked ground as well.
 */
export function groundRects(terrain: TerrainView, ground: GroundValue | "mountain"): GroundRect[] {
  const { cell, size, origin, cells, mountain } = terrain;
  const rects: GroundRect[] = [];
  for (let row = 0; row < size; row++) {
    let start = -1;
    for (let col = 0; col <= size; col++) {
      const inside =
        col < size &&
        (ground === "mountain"
          ? mountain[row * size + col] === 1
          : cells[row * size + col] === ground);
      if (inside && start < 0) {
        start = col;
      } else if (!inside && start >= 0) {
        rects.push({
          x: origin + start * cell,
          y: origin + row * cell,
          width: (col - start) * cell,
          height: cell,
        });
        start = -1;
      }
    }
  }
  return rects;
}
