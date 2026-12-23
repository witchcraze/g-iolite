import type { TerrainView } from "@g-iolite/core";
import { Ground, Session, type WorkerRequest, type WorkerResponse } from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import { RunClient } from "../src/client.js";
import { groundRects } from "../src/terrain.js";

describe("terrain on the map (#152)", () => {
  it("covers exactly the slow and the blocked cells of a run's terrain", () => {
    const terrain = new Session({ seed: 1 }).terrainView();
    const { cell, size, origin, cells } = terrain;
    const painted = new Uint8Array(cells.length);
    for (const ground of [Ground.Slow, Ground.Blocked]) {
      const rects = groundRects(terrain, ground);
      expect(rects.length).toBeGreaterThan(0);
      for (const r of rects) {
        expect(r.height).toBe(cell);
        const row = (r.y - origin) / cell;
        const col = (r.x - origin) / cell;
        for (let i = 0; i < r.width / cell; i++) {
          const c = row * size + col + i;
          expect(painted[c]).toBe(Ground.Open);
          painted[c] = ground;
        }
      }
    }
    expect(painted).toEqual(cells);

    const peaks = groundRects(terrain, "mountain");
    const area = peaks.reduce((sum, r) => sum + (r.width / cell) * (r.height / cell), 0);
    expect(area).toBe(terrain.mountain.reduce((sum, m) => sum + m, 0));
    expect(area).toBeGreaterThan(0);
    for (const r of peaks) {
      const c = ((r.y - origin) / cell) * size + (r.x - origin) / cell;
      expect(terrain.mountain[c]).toBe(1);
      expect(cells[c]).toBe(Ground.Blocked);
    }
  });

  it("draws nothing on a map without terrain, and closes a stretch at the map's edge", () => {
    const flat = new Session({
      seed: 1,
      setup: {
        ...new Session({ seed: 1 }).getSetup(),
        tuning: { terrain_land_count: 0 },
      },
    }).terrainView();
    expect(groundRects(flat, Ground.Slow)).toEqual([]);
    expect(groundRects(flat, Ground.Blocked)).toEqual([]);

    const cells = flat.cells.slice();
    cells[flat.size - 1] = Ground.Blocked;
    cells[flat.size] = Ground.Blocked;
    const { cell, size, origin } = flat;
    expect(groundRects({ ...flat, cells }, Ground.Blocked)).toEqual([
      { x: origin + (size - 1) * cell, y: origin, width: cell, height: cell },
      { x: origin, y: origin + cell, width: cell, height: cell },
    ]);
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
