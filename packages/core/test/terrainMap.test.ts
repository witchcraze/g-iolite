import { describe, expect, it } from "vitest";
import {
  CommandType,
  Ground,
  MAP_HALF_SIZE,
  apexWalk,
  bearing,
  defaultSetup,
  dist,
  nestRing,
  newSim,
  type Vec,
} from "../src/index.js";
import { Rng, STREAM_TERRAIN } from "../src/num.js";
import { Terrain, cellCenterX, cellCenterY, cellOf, type PlayArea } from "../src/terrain.js";
import { Around, MAX_DRAWS, WIDE_RING, makeMap, nestGap, type MadeMap } from "../src/terrainMap.js";
import { DEFAULT_TUNING, resolveTuning, type Tuning } from "../src/tuning.js";

// How a run's map is made (prototype-spec §3.6, #299).

/** The widest ring. */
const RING = nestRing(DEFAULT_TUNING.nest_ring_steps, DEFAULT_TUNING);
const SEEDS = Array.from({ length: 200 }, (_, i) => i + 1);

function mapOf(seed: number, t: Tuning = DEFAULT_TUNING): MadeMap {
  return makeMap(new Rng({ hi: 0, lo: seed }, STREAM_TERRAIN), t);
}
const maps = SEEDS.map((seed) => mapOf(seed));

function inside(p: Vec, a: PlayArea): boolean {
  return p.x >= a.min_x && p.x <= a.max_x && p.y >= a.min_y && p.y <= a.max_y;
}

const center = (c: number): Vec => ({ x: cellCenterX(c), y: cellCenterY(c) });

describe("the map of a run (prototype-spec §3.6)", () => {
  it("has room for the nests and the Hikui of the widest ring on every map", () => {
    for (const [i, { guild, terrain, roomy }] of maps.entries()) {
      expect(roomy, `seed ${SEEDS[i]}`).toBe(true);
      const rng = new Rng({ hi: 0, lo: SEEDS[i]! }, 1);
      for (const [n, walk] of [
        [WIDE_RING.nests, RING],
        [WIDE_RING.apexes, apexWalk(RING, DEFAULT_TUNING)],
      ] as const) {
        for (let k = 0; k < n; k++) {
          const p = terrain.placeAt(guild, walk, 0, [], rng);
          expect(inside(p, terrain.play)).toBe(true);
          expect(terrain.blocked(p.x, p.y)).toBe(false);
          expect(Math.abs(terrain.costToGuild(guild, p) - walk)).toBeLessThanOrEqual(150);
        }
      }
    }
  });

  it("has places for every ring on the way out, and for the small nest", () => {
    const t = DEFAULT_TUNING;
    const rings = Array.from({ length: t.nest_ring_steps + 1 }, (_, k) => nestRing(k, t));
    const walks = new Set([t.small_nest_radius, ...rings, ...rings.map((r) => apexWalk(r, t))]);
    for (const [i, { guild, terrain }] of maps.entries()) {
      for (const walk of walks) {
        for (const c of terrain.walkCells(guild, walk)) {
          const off = Math.abs(terrain.costToGuild(guild, center(c)) - walk);
          if (off > 150) expect.fail(`seed ${SEEDS[i]}: walk ${walk} is ${off} off`);
        }
      }
    }
  });

  it("puts the guild off the middle, in each of the four surroundings", () => {
    const count = [0, 0, 0, 0];
    for (const { guild, around, terrain } of maps) {
      count[around]!++;
      expect(Math.abs(guild.x)).toBeGreaterThanOrEqual(1350);
      expect(Math.abs(guild.x)).toBeLessThanOrEqual(4050);
      expect(Math.abs(guild.y)).toBeGreaterThanOrEqual(540);
      expect(Math.abs(guild.y)).toBeLessThanOrEqual(1890);
      // The surroundings show within 17 seconds of the guild.
      let cells = 0;
      let slow = 0;
      let trees = 0;
      let peaks = 0;
      for (let c = 0; c < terrain.cells.length; c++) {
        if (dist(center(c), guild) > 1700) continue;
        cells++;
        if (terrain.mountain[c] === 1) peaks++;
        else if (terrain.cells[c] === Ground.Blocked) trees++;
        else if (terrain.cells[c] === Ground.Slow) slow++;
      }
      if (around === Around.MountainFoot) expect(peaks).toBeGreaterThan(0);
      if (around === Around.Waterside) expect(slow / cells).toBeGreaterThan(0.1);
      if (around === Around.Wood) expect(trees / cells).toBeGreaterThan(0.1);
    }
    for (const n of count) expect(n).toBeGreaterThanOrEqual(30);
  });

  it("seldom leaves half of the horizon without enemies", () => {
    let oneSided = 0;
    for (const { guild, terrain } of maps) {
      const from = new Set<number>();
      for (let c = 0; c < terrain.cells.length; c++) {
        const p = center(c);
        if (terrain.cells[c] === Ground.Blocked || !inside(p, terrain.play)) continue;
        if (Math.abs(terrain.costToGuild(guild, p) - RING) <= 150) {
          from.add(bearing(guild, p));
        }
      }
      let widest = 0;
      for (let d = 0, quiet = 0; d < 720; d++) {
        quiet = from.has(d % 360) ? 0 : quiet + 1;
        widest = Math.max(widest, quiet);
      }
      if (widest >= 180) oneSided++;
    }
    expect(oneSided).toBeLessThanOrEqual(20);
  });

  it("goes on past the play area without a wall around it", () => {
    for (const { guild, terrain } of maps) {
      let open = 0;
      let all = 0;
      let reached = 0;
      for (let c = 0; c < terrain.cells.length; c++) {
        const p = center(c);
        if (inside(p, terrain.play)) continue;
        all++;
        if (terrain.cells[c] === Ground.Blocked) continue;
        open++;
        if (terrain.guildField(guild).reachable(c)) reached++;
      }
      expect(open / all).toBeGreaterThan(0.2);
      expect(reached).toBe(open);
    }
  });

  it("marks mountains as blocked ground", () => {
    for (const { terrain } of maps) {
      let peaks = 0;
      for (let c = 0; c < terrain.cells.length; c++) {
        if (terrain.mountain[c] === 0) continue;
        peaks++;
        expect(terrain.cells[c]).toBe(Ground.Blocked);
      }
      expect(peaks).toBeGreaterThan(200);
    }
    const none = mapOf(1, resolveTuning({ terrain_ridge_count: 0 }).tuning).terrain;
    expect(none.mountain.some((m) => m === 1)).toBe(false);
    expect(none.cells.some((c) => c === Ground.Blocked)).toBe(true);
  });

  it("stops drawing at the limit and takes the ground with the most room", () => {
    // No play area this small has room for a ring of 25 seconds.
    const small = resolveTuning({
      play_half_width: 2500,
      play_half_height: 1000,
      nest_ring_start: 1200,
      nest_ring_step: 260,
      apex_ring_percent: 100,
      detour_ring_percent: 100,
    });
    expect(small.errors).toEqual([]);
    const made = mapOf(2, small.tuning);
    expect(made.draws).toBe(MAX_DRAWS);
    expect(made.roomy).toBe(false);
    const again = mapOf(2, small.tuning);
    expect(Array.from(again.terrain.cells)).toEqual(Array.from(made.terrain.cells));
    // A place is still found: the one whose walk comes closest.
    const p = made.terrain.placeAt(made.guild, 7500, 0, [], new Rng({ hi: 0, lo: 1 }, 1));
    expect(inside(p, made.terrain.play)).toBe(true);
    expect(made.terrain.blocked(p.x, p.y)).toBe(false);
  });
});

describe("where nests and Hikui come (prototype-spec §3.6)", () => {
  it("keeps a sixth of the ring's room between nests, from 20 to 50 seconds of it", () => {
    expect([800, 1200, 2500, 4000, 5000].map((r) => nestGap(r, DEFAULT_TUNING))).toEqual([
      333, 333, 666, 833, 833,
    ]);
  });

  it("shrinks the gap by a third at a time when there is no place left", () => {
    const { guild, terrain } = mapOf(3);
    const rng = new Rng({ hi: 0, lo: 3 }, 1);
    const first = terrain.placeAt(guild, 5000, 0, [], rng);
    // So far off that no place of the ring is outside it.
    const gap = 40000;
    const second = terrain.placeAt(guild, 5000, gap, [first], rng);
    let farthest = 0;
    for (let k = 0; k < 2000; k++) {
      farthest = Math.max(farthest, dist(first, terrain.placeAt(guild, 5000, 0, [], rng)));
    }
    let used = gap;
    while (used > farthest) used = Math.trunc((used * 2) / 3);
    expect(dist(first, second)).toBeGreaterThanOrEqual(used);
  });

  it("keeps open nests and standing Hikui apart through whole runs", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const setup = {
        ...defaultSetup(),
        apex_kinds: ["fortress", "boss"],
        tuning: { depth_need: 600, depth_need_step_percent: 5 },
      };
      const s = newSim({ seed, setup });
      const play = s.terrainView().play;
      const terrain = (s as unknown as { terrain: Terrain }).terrain;
      const room = DEFAULT_TUNING.apex_min_gap;
      let apexes = 0;
      // Two of different rings keep the gap of the one that came later.
      const born = new Map<number, number>();
      let most = 0;
      while (!s.over()) {
        const v = s.view();
        most = Math.max(most, v.apexes.length);
        // Nobody fights, so Hikui are only added: look at the one that just came.
        for (; apexes < v.apexes.length; apexes++) {
          const p = v.apexes[apexes]!.pos;
          expect(inside(p, play)).toBe(true);
          const others = v.apexes.slice(0, apexes).map((a) => a.pos);
          const apart = (at: Vec): boolean => others.every((q) => dist(at, q) >= room);
          if (apart(p)) continue;
          // It may stand closer only when no place of its walk keeps the gap.
          const walk = apexWalk(v.nest_ring, DEFAULT_TUNING);
          const left = terrain.walkCells(v.guild, walk).some((c) => apart(center(c)));
          expect(left, `seed ${seed} tick ${v.tick}`).toBe(false);
        }
        v.nests.forEach((n, i) => {
          if (!born.has(n.id)) born.set(n.id, n.small ? 0 : v.nest_ring);
          const gap = nestGap(born.get(n.id)!, DEFAULT_TUNING);
          expect(inside(n.pos, play)).toBe(true);
          for (const o of v.nests.slice(0, i)) {
            expect(dist(n.pos, o.pos), `seed ${seed} tick ${v.tick}`).toBeGreaterThanOrEqual(gap);
          }
        });
        s.step();
      }
      expect(most).toBeGreaterThan(1);
    }
  });
});

describe("orders and the play area (prototype-spec §3.6)", () => {
  it("leads an order outside to the nearest open place inside", () => {
    const s = newSim({ seed: 6 });
    const t = s.terrainView();
    const places: Vec[] = [
      { x: MAP_HALF_SIZE, y: MAP_HALF_SIZE },
      { x: -MAP_HALF_SIZE, y: 300 },
      { x: 2000, y: -MAP_HALF_SIZE },
      { x: 9400, y: -5500 },
    ];
    for (const [i, p] of places.entries()) {
      s.step([{ tick: i, type: CommandType.Move, squad: 1, point: p }]);
      const got = s.view().squads[0]!.point;
      expect(inside(got, t.play)).toBe(true);
      expect(t.cells[cellOf(got.x, got.y)]).not.toBe(Ground.Blocked);
      for (let c = 0; c < t.cells.length; c++) {
        if (t.cells[c] === Ground.Blocked || !inside(center(c), t.play)) continue;
        expect(dist(got, p)).toBeLessThanOrEqual(dist(center(c), p));
      }
    }
  });

  it("lets walkers take a way around outside the play area", () => {
    // A wall across the whole play area, with its only gaps beyond the edges.
    const size = 120;
    const cells = new Uint8Array(size * size);
    for (let y = 20; y < 100; y++) cells[y * size + 60] = Ground.Blocked;
    const play = { min_x: -9000, max_x: 9000, min_y: -5400, max_y: 5400 };
    const t = new Terrain(cells, 50, { play });
    const guild = { x: -3000, y: 0 };
    const f = t.guildField(guild);
    let c = cellOf(3000, 0);
    let outside = false;
    while (c !== f.target) {
      outside ||= !inside(center(c), play);
      c = f.next[c]!;
      expect(c).toBeGreaterThanOrEqual(0);
    }
    expect(outside).toBe(true);
  });
});
