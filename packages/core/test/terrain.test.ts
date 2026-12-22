import { describe, expect, it } from "vitest";
import {
  CommandType,
  Ground,
  TERRAIN_SIZE,
  defaultSetup,
  newSim,
  routeToGuild,
  walkToGuild,
  type Command,
  type Setup,
  type TerrainView,
  type Vec,
} from "../src/index.js";
import { Rng, STREAM_TERRAIN, isqrt } from "../src/num.js";
import { Field, Terrain, cellCenterX, cellCenterY, cellOf } from "../src/terrain.js";
import { DEFAULT_TUNING, validateTuningOverrides } from "../src/tuning.js";

// Terrain and routes (prototype-spec §3.5, #124, #150).

const FLAT: Setup = {
  ...defaultSetup(),
  tuning: { terrain_blocked_count: 0, terrain_slow_count: 0 },
};

function ground(t: TerrainView, p: Vec): number {
  return t.cells[cellOf(p.x, p.y)]!;
}

function dist(a: Vec, b: Vec): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return isqrt(dx * dx + dy * dy);
}

describe("terrain (prototype-spec §3.5)", () => {
  it("builds blocked and slow ground from the seed, clear around the guild", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const s = newSim({ seed });
      const t = s.terrainView();
      const g = s.view().guild;
      let blocked = 0;
      let slow = 0;
      for (let c = 0; c < t.cells.length; c++) {
        if (t.cells[c] === Ground.Blocked) blocked++;
        else if (t.cells[c] === Ground.Slow) slow++;
      }
      expect(blocked, `seed ${seed}`).toBeGreaterThan(0);
      expect(slow, `seed ${seed}`).toBeGreaterThan(0);
      // Nothing within the clear radius of the guild (cell centers).
      const r = DEFAULT_TUNING.terrain_clear_radius;
      for (let c = 0; c < t.cells.length; c++) {
        const p = {
          x: t.origin + (c % t.size) * t.cell + t.cell / 2,
          y: t.origin + Math.trunc(c / t.size) * t.cell + t.cell / 2,
        };
        const dx = p.x - g.x;
        const dy = p.y - g.y;
        if (dx * dx + dy * dy <= r * r)
          expect(t.cells[c], `seed ${seed} cell ${c}`).toBe(Ground.Open);
      }
    }
  });

  it("is the same for the same seed and differs between seeds", () => {
    const a = newSim({ seed: 7 }).terrainView();
    const b = newSim({ seed: 7 }).terrainView();
    const c = newSim({ seed: 8 }).terrainView();
    expect(Array.from(a.cells)).toEqual(Array.from(b.cells));
    expect(Array.from(a.cells)).not.toEqual(Array.from(c.cells));
  });

  it("gives every open cell a way to the guild", () => {
    for (let seed = 1; seed <= 10; seed++) {
      const s = newSim({ seed });
      const t = s.terrainView();
      const g = s.view().guild;
      const target = cellOf(g.x, g.y);
      for (let c = 0; c < t.cells.length; c++) {
        if (t.cells[c] === Ground.Blocked || c === target) continue;
        expect(t.route[c]! >= 0 || t.direct[c] === 1, `seed ${seed} cell ${c}`).toBe(true);
      }
      // A route ends at the guild and steps one cell at a time through open ground.
      const n = s.view().nests[0]!;
      const line = routeToGuild(t, g, n.pos);
      expect(line[line.length - 1]).toEqual(g);
      for (let i = 1; i < line.length - 1; i++) {
        expect(ground(t, line[i]!)).not.toBe(Ground.Blocked);
        expect(dist(line[i - 1]!, line[i]!)).toBeLessThanOrEqual(t.cell * 2);
      }
    }
  });

  it("puts nests, the small nest and Hikui at their walking time from the guild", () => {
    const cases: [number, number][] = [
      [DEFAULT_TUNING.nest_ring_radius, 0],
      [DEFAULT_TUNING.small_nest_radius, 0],
      [DEFAULT_TUNING.apex_radius, 0],
      [DEFAULT_TUNING.detour_radius, 0],
    ];
    for (let seed = 1; seed <= 20; seed++) {
      const g = { x: ((seed * 37) % 2000) - 1000, y: ((seed * 91) % 2000) - 1000 };
      const t = Terrain.generate(new Rng({ hi: 0, lo: seed }, STREAM_TERRAIN), g, DEFAULT_TUNING);
      for (let a = 0; a < 360; a += 15) {
        for (const [r] of cases) {
          const p = t.onWalk(g, r, a);
          expect(t.blocked(p.x, p.y)).toBe(false);
          expect(
            Math.abs(t.costToGuild(g, p) - r),
            `seed ${seed} r ${r} angle ${a}`,
          ).toBeLessThanOrEqual(150);
        }
      }
    }
  });

  it("is a flat map with straight walks when both blob counts are 0", () => {
    const s = newSim({ seed: 3, setup: FLAT });
    const t = s.terrainView();
    expect(t.cells.every((c) => c === Ground.Open)).toBe(true);
    expect(t.route.length).toBe(0);
    const v = s.view();
    for (const n of v.nests) {
      const want = n.small ? DEFAULT_TUNING.small_nest_radius : DEFAULT_TUNING.nest_ring_radius;
      expect(Math.abs(dist(n.pos, v.guild) - want)).toBeLessThanOrEqual(2);
    }
  });

  it("moves an order into blocked ground to the nearest open cell", () => {
    const s = newSim({ seed: 2 });
    const t = s.terrainView();
    let c = 0;
    while (t.cells[c] !== Ground.Blocked) c++;
    const p = {
      x: t.origin + (c % t.size) * t.cell + t.cell / 2,
      y: t.origin + Math.trunc(c / t.size) * t.cell + t.cell / 2,
    };
    s.step([{ tick: 0, type: CommandType.Move, squad: 1, point: p }]);
    const got = s.view().squads[0]!.point;
    expect(ground(t, got)).not.toBe(Ground.Blocked);
    expect(dist(got, p)).toBeLessThanOrEqual(t.cell * TERRAIN_SIZE);
  });

  it("never ends a step in blocked ground", () => {
    for (let seed = 1; seed <= 3; seed++) {
      const s = newSim({ seed });
      const t = s.terrainView();
      let k = 0;
      while (!s.over() && s.tick() < 4000) {
        const v = s.view();
        const cmds: Command[] = [];
        // Send squad 1 around the open nests and home again, so it crosses the terrain.
        if (v.tick % 300 === 0 && v.nests.length > 0) {
          const n = v.nests[k++ % (v.nests.length + 1)];
          cmds.push({ tick: v.tick, type: CommandType.Run, squad: 1, point: n?.pos ?? v.guild });
        }
        s.step(cmds);
        const w = s.view();
        for (const a of w.adventurers) {
          expect(ground(t, a.pos), `seed ${seed} tick ${w.tick} adventurer ${a.id}`).not.toBe(
            Ground.Blocked,
          );
        }
        for (const e of w.enemies) {
          expect(ground(t, e.pos), `seed ${seed} tick ${w.tick} enemy ${e.id}`).not.toBe(
            Ground.Blocked,
          );
        }
      }
    }
  });

  it("halves speed in slow ground and keeps a walker moving", () => {
    const cells = new Uint8Array(TERRAIN_SIZE * TERRAIN_SIZE);
    cells[0] = Ground.Slow;
    const t = new Terrain(cells, 50);
    expect(t.speedIn(0, 14)).toBe(7);
    expect(t.speedIn(0, 1)).toBe(1);
    expect(t.speedIn(1, 14)).toBe(14);
  });

  it("records a terrain override in the result like any tuning value", () => {
    const flat = newSim({ seed: 1, setup: FLAT });
    while (!flat.over()) flat.step();
    const def = newSim({ seed: 1 });
    while (!def.over()) def.step();
    expect(flat.result().content_hash).not.toBe("");
    expect(def.result().content_hash ?? "").toBe("");
  });
});

const N = TERRAIN_SIZE;
function at(x: number, y: number): number {
  return y * N + x;
}

describe("route fields (prototype-spec §3.5)", () => {
  it("costs a cell step 200, more into slow ground (the average of both cells)", () => {
    const cells = new Uint8Array(N * N);
    cells[at(11, 10)] = Ground.Slow;
    cells[at(12, 10)] = Ground.Slow;
    const f = new Field(new Terrain(cells, 50), at(10, 10));
    expect(f.cost[at(10, 11)]).toBe(200);
    expect(f.cost[at(11, 11)]).toBe(283);
    expect(f.cost[at(11, 10)]).toBe(300);
    expect(f.cost[at(12, 10)]).toBe(700);
  });

  it("does not cut the corner of blocked ground", () => {
    const cells = new Uint8Array(N * N);
    cells[at(11, 10)] = Ground.Blocked;
    const f = new Field(new Terrain(cells, 50), at(10, 10));
    expect(f.next[at(11, 11)]).not.toBe(at(10, 10));
    expect(f.cost[at(11, 11)]).toBe(400);
  });

  it("routes around a wall through its gap and never through blocked ground", () => {
    const cells = new Uint8Array(N * N);
    for (let y = 20; y <= 60; y++) if (y !== 58) cells[at(40, y)] = Ground.Blocked;
    const t = new Terrain(cells, 50);
    const f = new Field(t, at(30, 40));
    expect(f.isDirect(at(50, 40))).toBe(false);
    let c = at(50, 40);
    let viaGap = false;
    for (let guard = 0; guard < N * N && c !== f.target; guard++) {
      expect(cells[c]).not.toBe(Ground.Blocked);
      if (c === at(40, 58)) viaGap = true;
      if (f.isDirect(c)) break;
      c = f.next[c]!;
    }
    expect(viaGap).toBe(true);
  });

  it("covers the cells it is asked for and stops short of the rest of the map", () => {
    const t = new Terrain(new Uint8Array(N * N), 50);
    const need = [at(20, 20), at(25, 22)];
    const f = new Field(t, at(30, 30), need);
    expect(f.covers(need)).toBe(true);
    expect(f.reachable(at(100, 100))).toBe(false);
    expect(t.fieldTo(cellCenterX(at(30, 30)), cellCenterY(at(30, 30)), need).covers(need)).toBe(
      true,
    );
  });

  it("moves a blocked point to the nearest open cell", () => {
    const cells = new Uint8Array(N * N);
    for (let y = 30; y <= 50; y++) for (let x = 30; x <= 46; x++) cells[at(x, y)] = Ground.Blocked;
    const t = new Terrain(cells, 50);
    const p = { x: cellCenterX(at(37, 40)) + 37, y: cellCenterY(at(37, 40)) - 11 };
    const got = t.nearestOpen(p);
    let best = Infinity;
    for (let c = 0; c < N * N; c++) {
      if (cells[c] === Ground.Blocked) continue;
      const dx = cellCenterX(c) - p.x;
      const dy = cellCenterY(c) - p.y;
      best = Math.min(best, dx * dx + dy * dy);
    }
    const dx = got.x - p.x;
    const dy = got.y - p.y;
    expect(dx * dx + dy * dy).toBe(best);
  });
});

describe("terrain hand-off and tuning", () => {
  it("hands out a copy of the cells", () => {
    const s = newSim({ seed: 4 });
    const t = s.terrainView();
    const before = Array.from(t.cells);
    (t.cells as Uint8Array).fill(Ground.Blocked);
    expect(Array.from(s.terrainView().cells)).toEqual(Array.from(t.cells));
    const fresh = newSim({ seed: 4 }).terrainView();
    expect(Array.from(fresh.cells)).toEqual(before);
  });

  it("rejects an outer radius inside the clear radius", () => {
    expect(
      validateTuningOverrides({ terrain_clear_radius: 2000, terrain_outer_radius: 1000 }),
    ).toHaveLength(1);
    expect(
      validateTuningOverrides({ terrain_min_radius: 900, terrain_max_radius: 800 }),
    ).toHaveLength(1);
  });
});

describe("walkToGuild (#151)", () => {
  it("matches the sim's walking cost on every open cell", () => {
    const g = { x: 300, y: -700 };
    const t = Terrain.generate(new Rng({ hi: 0, lo: 9 }, STREAM_TERRAIN), g, DEFAULT_TUNING);
    const v = t.view(g);
    for (let c = 0; c < v.cells.length; c++) {
      if (v.cells[c] === Ground.Blocked) continue;
      const p = { x: cellCenterX(c), y: cellCenterY(c) };
      expect(walkToGuild(v, g, p), `cell ${c}`).toBe(t.costToGuild(g, p));
    }
  });
});

describe("line of sight (#200)", () => {
  it("samples the same points as dividing at every step", () => {
    const g = { x: -400, y: 900 };
    const t = Terrain.generate(new Rng({ hi: 0, lo: 11 }, STREAM_TERRAIN), g, DEFAULT_TUNING);
    const naive = (a: number, b: number): boolean => {
      const ax = cellCenterX(a);
      const ay = cellCenterY(a);
      const dx = cellCenterX(b) - ax;
      const dy = cellCenterY(b) - ay;
      const steps = Math.trunc(isqrt(dx * dx + dy * dy) / 100);
      for (let k = 1; k < steps; k++) {
        const s = cellOf(ax + Math.trunc((dx * k) / steps), ay + Math.trunc((dy * k) / steps));
        const gr = t.cells[s]!;
        if (gr === Ground.Blocked) return false;
        if (gr === Ground.Slow && s !== a && s !== b) return false;
      }
      return true;
    };
    for (const target of [cellOf(g.x, g.y), 120 * 30 + 90, 120 * 100 + 5]) {
      const f = new Field(t, target);
      for (let c = 0; c < t.cells.length; c += 7) {
        expect(f.isDirect(c), `target ${target} cell ${c}`).toBe(naive(c, target));
      }
    }
  });
});
