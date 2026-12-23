import type { TerrainView } from "@g-iolite/core";
import { EV_ENEMY_HIT } from "@g-iolite/core";
import { Ground, Session, resolveSetupPreset } from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import { Crowd } from "../src/crowd.js";

const terrain: TerrainView = new Session({ seed: 1 }).terrainView();
const { size, cell, origin } = terrain;
const rowOf = (y: number) => Math.floor((y - origin) / cell);
const at = (x: number, y: number) => rowOf(y) * size + rowOf(x);

function walk(cells: Uint8Array, x: number, y: number) {
  const crowd = new Crowd();
  crowd.setTerrain({ ...terrain, cells });
  return Array.from({ length: 256 }, (_, id) => {
    const point = { x, y };
    crowd.placeEnemy(id, 40, [], point);
    return point;
  });
}

describe("a walking crowd (#302)", () => {
  it("fills at least half a forest road in either direction, without stepping onto blocked ground", () => {
    // A three-cell (600-unit) road. Its real route follows the middle of a cell.
    for (const vertical of [false, true]) {
      const cells = new Uint8Array(size * size).fill(Ground.Blocked);
      for (let i = 0; i < cells.length; i++) {
        const cross = vertical ? i % size : Math.floor(i / size);
        if (Math.abs(cross - rowOf(100)) <= 1) cells[i] = Ground.Slow;
      }
      // Include a route on the edge, where a wide disc would enter the trees.
      for (const offset of [100, 280]) {
        const x = vertical ? offset : 100;
        const y = vertical ? 100 : offset;
        const points = walk(cells, x, y);
        const across = points.map((p) => (vertical ? p.x : p.y));
        expect(Math.max(...across) - Math.min(...across)).toBeGreaterThanOrEqual(1.5 * cell);
        expect(points.every((p) => cells[at(p.x, p.y)] === Ground.Slow)).toBe(true);
        expect(walk(cells, x, y)).toEqual(points);
      }
    }
  });

  it("never spreads wider than 600 in open grass and tapers to contact at a squad or an unguarded house", () => {
    const cells = new Uint8Array(size * size);
    const grass = walk(cells, 0, 0);
    expect(Math.max(...grass.map((p) => Math.hypot(p.x, p.y)))).toBeCloseTo(300);
    const spot = { x: 0, y: 0, radius: 120 };
    for (const house of [false, true]) {
      const crowd = new Crowd();
      crowd.setTerrain({ ...terrain, cells });
      if (house) crowd.setHouse(spot, spot.radius);
      for (const id of [1, 3, 11, 52, 123]) {
        const point = { x: 0, y: 0 };
        crowd.placeEnemy(id, 40, house ? [] : [spot], point);
        expect(Math.hypot(point.x, point.y)).toBeCloseTo(160);
        const near = { x: 300, y: 0 };
        crowd.placeEnemy(id, 40, house ? [] : [spot], near);
        expect(Math.abs(near.y)).toBeLessThan(Math.abs(grass[id]!.y));
      }
    }
  });

  it("reaches the actual guard on a hit, even when the house is nearer than the guard's picture", () => {
    const session = new Session({ seed: 1, setup: resolveSetupPreset("first_state") });
    const crowd = new Crowd();
    crowd.setTerrain(session.terrainView());
    for (let tick = 0; tick < 200; tick++) {
      const { view, events } = session.stepOnce();
      const hit = events.find((e) => e.kind === EV_ENEMY_HIT);
      if (hit === undefined) continue;
      const enemy = view.enemies.find((one) => one.id === hit.v1)!;
      const guard = view.adventurers.find((one) => one.id === hit.v2)!;
      expect(guard.pos).toEqual(view.guild);
      const memberRadius = 100;
      const enemyRadius = 72;
      crowd.update(view);
      crowd.setHouse(view.guild, 220);
      const spot = { ...guard.pos, radius: 0 };
      crowd.placeSquad(guard, memberRadius, spot);
      const target = { x: spot.x, y: spot.y };
      crowd.placeMember(guard, memberRadius, target);
      const point = { ...enemy.pos };
      crowd.placeEnemy(enemy.id, enemyRadius, [spot], point);
      const gap = () => Math.hypot(point.x - target.x, point.y - target.y);
      // The ordinary one-radius lunge could not even bring the edges together.
      expect(gap()).toBeGreaterThan(2 * memberRadius + enemyRadius);
      const start = { ...point };
      crowd.strikeMember(point, target, enemyRadius, memberRadius, 0);
      expect(point).toEqual(start);
      crowd.strikeMember(point, target, enemyRadius, memberRadius, 1);
      // Still in reach even if the guard lunges one radius in the other direction.
      expect(gap()).toBeLessThanOrEqual(enemyRadius + 1e-6);
      return;
    }
    throw new Error("no guard hit on the selected seed");
  });

  it("stops at the first wall, not a passable tile beyond it, including at map edges", () => {
    const cells = new Uint8Array(size * size);
    const crowd = new Crowd();
    cells[at(100, 100)] = Ground.Blocked;
    crowd.setTerrain({ ...terrain, cells });
    // A diagonal interpolation between passable snapshots can graze a blocked corner.
    const corner = { x: 10, y: 10 };
    crowd.keepOnRoad(40, -5, corner);
    expect(cells[at(corner.x, corner.y)]).toBe(Ground.Open);
    crowd.placeEnemy(7, 40, [], corner);
    expect(cells[at(corner.x, corner.y)]).toBe(Ground.Open);
    for (const [x, end, boundary] of [
      [-20, 230, 0],
      [220, -20, 200],
      [origin + 70, origin - 60, origin],
    ] as const) {
      const point = { x: end, y: 100 };
      crowd.keepOnRoad(x, 100, point);
      expect(point.x).toBeCloseTo(boundary, 3);
      expect(cells[at(point.x, point.y)]).toBe(Ground.Open);
    }
  });
});
