import type { TerrainView } from "@g-iolite/core";
import { Ground, Session, type WorkerRequest, type WorkerResponse } from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import { RunClient } from "../src/client.js";
import { darknessAt, groundPicture } from "../src/terrain.js";

describe("terrain on the map (#152)", () => {
  const COLORS = { open: 0x102030, slow: 0x405060, blocked: 0x708090, mountain: 0xa0b0c0, dark: 0 };

  it("shows the ground of every cell in the play area, and only darkness at the map's edge", () => {
    const terrain = new Session({ seed: 1 }).terrainView();
    const { cell, size: width, origin, cells, mountain, play } = terrain;
    const { size, data } = groundPicture(terrain, COLORS);
    const seen = new Set<number>();
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const at = (row * size + col) * 4;
        const color = (data[at]! << 16) | (data[at + 1]! << 8) | data[at + 2]!;
        expect(data[at + 3]).toBe(255);
        const x = origin + ((col + 0.5) * width * cell) / size;
        const y = origin + ((row + 0.5) * width * cell) / size;
        if (x > play.min_x && x < play.max_x && y > play.min_y && y < play.max_y) {
          const c = Math.floor((y - origin) / cell) * width + Math.floor((x - origin) / cell);
          const { open, slow, blocked } = COLORS;
          const ground: Record<number, number> = {
            [Ground.Open]: open,
            [Ground.Slow]: slow,
            [Ground.Blocked]: blocked,
          };
          expect(color).toBe(mountain[c] === 1 ? COLORS.mountain : ground[cells[c]!]);
          seen.add(color);
        } else if (row === 0 || col === 0 || row === size - 1 || col === size - 1) {
          expect(color).toBe(COLORS.dark);
        }
      }
    }
    expect(seen.size).toBe(4);
  });

  it("hands each run's terrain to the page once, before the run's first snapshot", () => {
    let emit: (message: WorkerResponse) => void = () => {};
    const seen: (string | TerrainView)[] = [];
    const client = new RunClient(
      {
        postMessage: (message: WorkerRequest) => {
          if (message.type !== "start") {
            return;
          }
          const session = new Session(message.config);
          emit({
            type: "started",
            tick: session.tick(),
            setup: session.getSetup(),
            view: session.view(),
            terrain: session.terrainView(),
            events: session.drainEvents(),
            adjutantSquads: session.getAdjutantSquads(),
          });
          const report = session.stepOnce();
          emit({ type: "tick", ...report });
        },
        addEventListener: (_type, listener) => {
          emit = (data) => listener({ data });
        },
        removeEventListener: () => {},
      },
      {
        onTerrain: (terrain) => seen.push(terrain),
        onSnapshot: () => seen.push("snapshot"),
      },
    );
    client.start({ seed: 1 });
    client.start({ seed: 2 });
    expect(seen).toEqual([
      new Session({ seed: 1 }).terrainView(),
      "snapshot",
      "snapshot",
      new Session({ seed: 2 }).terrainView(),
      "snapshot",
      "snapshot",
    ]);
  });
});

describe("darknessAt", () => {
  const play = { min_x: -9000, max_x: 9000, min_y: -5400, max_y: 5400 };

  it("leaves the play area alone, and hides the ground before the map ends", () => {
    for (const [x, y] of [
      [0, 0],
      [9000, 5400],
      [-9000, -5400],
    ] as const) {
      expect(darknessAt(play, x, y)).toBe(0);
    }
    for (const [x, y] of [
      [12000, 0],
      [-12000, 0],
      [0, 12000],
      [0, -12000],
      [12400, 12400],
    ] as const) {
      expect(darknessAt(play, x, y)).toBe(1);
    }
    // A play area as large as the map leaves nothing to darken.
    const whole = { min_x: -12000, max_x: 12000, min_y: -12000, max_y: 12000 };
    expect(darknessAt(whole, 11999, -11999)).toBe(0);
  });

  it("gets darker outwards without a step", () => {
    let last = 0;
    for (let y = 5400; y <= 12000; y += 50) {
      const dark = darknessAt(play, 3000, -y);
      expect(dark).toBeGreaterThanOrEqual(last);
      expect(dark - last).toBeLessThan(0.02);
      last = dark;
    }
  });
});
