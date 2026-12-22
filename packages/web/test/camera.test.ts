import { describe, expect, it } from "vitest";
import { HomeView, MAX_ZOOM, MapCamera, WIDEN_MS, WORLD_HALF_SIZE } from "../src/camera.js";

const GUILD = { x: 1200, y: -700 };
const RADIUS = 4600;
const WIDEST = 7600;
const square = (radius: number) => ({ x: radius, y: radius, shiftX: 0, shiftY: 0 });

function desktop(): MapCamera {
  const camera = new MapCamera();
  camera.setViewport(1280, 720, 120);
  camera.setHome(GUILD, square(RADIUS), WIDEST);
  return camera;
}

describe("MapCamera", () => {
  it("shows the area around the guild as large as the uncovered part of the screen allows", () => {
    const camera = desktop();
    expect(camera.isHome()).toBe(true);
    expect(camera.worldToScreen(GUILD)).toEqual({ x: 640, y: 300 });
    const south = camera.worldToScreen({ x: GUILD.x, y: GUILD.y + RADIUS });
    expect(south.y).toBeCloseTo(600);
    camera.setHome(GUILD, square(WIDEST), WIDEST);
    const north = camera.worldToScreen({ x: GUILD.x, y: GUILD.y - WIDEST });
    expect(north.y).toBeCloseTo(0);
  });

  it("maps the screen to the world and back after any mix of moves and zooms", () => {
    const camera = desktop();
    camera.zoomAt(200, 100, 2.5);
    camera.panBy(-130, 45);
    camera.zoomAt(900, 500, 0.7);
    camera.setViewport(800, 600);
    camera.panBy(33, -21);
    for (const [x, y] of [
      [0, 0],
      [800, 600],
      [123, 456],
    ] as const) {
      const back = camera.worldToScreen(camera.screenToWorld(x, y));
      expect(back.x).toBeCloseTo(x);
      expect(back.y).toBeCloseTo(y);
    }
  });

  it("keeps the place under the cursor while zooming, and moves by what was dragged", () => {
    const camera = desktop();
    const under = camera.screenToWorld(900, 200);
    camera.zoomAt(900, 200, 1.7);
    expect(camera.screenToWorld(900, 200).x).toBeCloseTo(under.x);
    expect(camera.screenToWorld(900, 200).y).toBeCloseTo(under.y);
    camera.panBy(50, -20);
    expect(camera.screenToWorld(950, 180).x).toBeCloseTo(under.x);
    expect(camera.screenToWorld(950, 180).y).toBeCloseTo(under.y);
    expect(camera.isHome()).toBe(false);
  });

  it("zooms no farther out than the widest home view, and no closer than its limit", () => {
    const camera = desktop();
    camera.zoomAt(640, 300, 1e-6);
    const widest = camera.scale;
    expect(widest).toBeCloseTo(600 / (2 * WIDEST));
    camera.zoomAt(640, 300, 1e6);
    expect(camera.scale).toBeCloseTo(widest * MAX_ZOOM);
  });

  it("never loses the map: its middle stays on the world", () => {
    const camera = desktop();
    camera.panBy(1e6, -1e6);
    const middle = camera.screenToWorld(640, 360);
    expect(middle.x).toBeCloseTo(-WORLD_HALF_SIZE);
    expect(middle.y).toBeCloseTo(WORLD_HALF_SIZE);
  });

  it("leaves a view the player chose alone until they go home", () => {
    const camera = desktop();
    camera.zoomAt(300, 300, 2);
    const middle = camera.screenToWorld(640, 360);
    const { scale } = camera;
    camera.setHome(GUILD, square(WIDEST), WIDEST);
    camera.setViewport(1000, 500, 80);
    expect(camera.scale).toBe(scale);
    expect(camera.screenToWorld(500, 250).x).toBeCloseTo(middle.x);
    expect(camera.screenToWorld(500, 250).y).toBeCloseTo(middle.y);
    camera.goHome();
    expect(camera.scale).toBeCloseTo(420 / (2 * WIDEST));
    expect(camera.worldToScreen(GUILD).y).toBeCloseTo(210);
  });
});

describe("HomeView", () => {
  const NO_NEWS = { x: 0, y: 0 };
  const ROOM = { width: 1280, height: 600, news: NO_NEWS };
  const settled = (home: HomeView, apexes: { pos: { x: number; y: number } }[], room = ROOM) => {
    home.frame(GUILD, apexes, room, 1000);
    return home.frame(GUILD, apexes, room, 1000 + WIDEN_MS);
  };
  const west = { pos: { x: GUILD.x - 7000, y: GUILD.y + 100 } };

  it("widens only in the direction a 灯喰い stands in", () => {
    const home = new HomeView(RADIUS);
    expect(home.frame(GUILD, [], ROOM, 0)).toEqual(square(RADIUS));
    const reach = settled(home, [west]);
    expect(reach.x).toBeGreaterThan(7000);
    expect(reach.y).toBe(RADIUS);
    // A wide screen has the room already, so nothing gets smaller.
    const camera = desktop();
    camera.setViewport(1800, 720, 120);
    const { scale } = camera;
    camera.setHome(GUILD, reach, WIDEST);
    expect(camera.scale).toBeGreaterThan(scale * 0.98);
    expect(camera.worldToScreen(west.pos).x).toBeGreaterThan(0);
  });

  it("widens smoothly, starts anew from where it is, and never narrows", () => {
    const home = new HomeView(RADIUS);
    let last = home.frame(GUILD, [west], ROOM, 0).x;
    expect(last).toBe(RADIUS);
    for (let ms = 50; ms <= WIDEN_MS * 3; ms += 50) {
      const farther = { pos: { x: GUILD.x + 9000, y: GUILD.y } };
      const { x } = home.frame(GUILD, ms < 600 ? [west] : [west, farther], ROOM, ms);
      expect(x).toBeGreaterThanOrEqual(last);
      expect(x - last).toBeLessThan(400);
      last = x;
    }
    expect(home.frame(GUILD, [], ROOM, WIDEN_MS * 4).x).toBe(last);
  });

  // The sizes of the first unlock steps: 闇だまり at 2500, 灯喰い at 4500.
  const NESTS = 3100;
  const APEX = 4500;
  /** The news as wide and high as it is while a 灯喰い is announced, and what the panel leaves. */
  const NEWS = { x: 295, y: 74 };
  const around = Array.from({ length: 72 }, (_, i) => {
    const angle = (i * Math.PI) / 36;
    return { pos: { x: GUILD.x + APEX * Math.cos(angle), y: GUILD.y + APEX * Math.sin(angle) } };
  });

  for (const [name, width, height, bottom, leastScale] of [
    ["a phone held sideways", 780, 360, 60, 1],
    ["a desktop", 1280, 720, 60, 1],
    ["a phone held upright", 360, 640, 120, 0.94],
    // Hardly any room on any side, so that it has to get smaller.
    ["a small window", 420, 360, 60, 0.65],
  ] as const) {
    it(`shows a 灯喰い on any side beside the news on ${name} (#297)`, () => {
      for (const apex of around) {
        const shown = (news: { x: number; y: number }) => {
          const camera = new MapCamera();
          camera.setViewport(width, height, bottom);
          const home = new HomeView(NESTS);
          const room = { width, height: height - bottom, news };
          const frame = settled(home, [apex], room);
          // It stays there, also once the 灯喰い is gone.
          expect(home.frame(GUILD, [apex], room, 9000)).toEqual(frame);
          expect(home.frame(GUILD, [], room, 9999)).toEqual(frame);
          camera.setHome(GUILD, frame, WIDEST);
          return camera;
        };
        const camera = shown(NEWS);
        const { x, y } = camera.worldToScreen(apex.pos);
        const reach = 600 * camera.scale;
        expect(x - reach >= NEWS.x || y - reach >= NEWS.y).toBe(true);
        expect(x - reach).toBeGreaterThan(-1);
        expect(x + reach).toBeLessThan(width + 1);
        expect(y - reach).toBeGreaterThan(-1);
        expect(y + reach).toBeLessThan(height - bottom + 1);
        // As large as without the news, or nearly so where the screen has no room to spare.
        expect(camera.scale).toBeGreaterThanOrEqual(shown(NO_NEWS).scale * leastScale - 1e-9);
      }
    });
  }

  it("keeps two 灯喰い on opposite sides in sight, one of them where the news lies (#297)", () => {
    const room = { width: 780, height: 300, news: NEWS };
    const home = new HomeView(NESTS);
    const [northWest, east] = [around[45]!, around[0]!];
    const first = settled(home, [northWest], room);
    const camera = new MapCamera();
    camera.setViewport(780, 360, 60);
    for (const apexes of [[northWest], [northWest, east]]) {
      home.frame(GUILD, apexes, room, 5000);
      camera.setHome(GUILD, home.frame(GUILD, apexes, room, 9000), WIDEST);
      const { x, y } = camera.worldToScreen(northWest.pos);
      expect(x > NEWS.x || y > NEWS.y).toBe(true);
    }
    expect(first.shiftX).toBeGreaterThan(0);
    expect(camera.worldToScreen(east.pos).x + 600 * camera.scale).toBeLessThan(781);
  });

  it("finds its place anew on a screen of another size (#297)", () => {
    const home = new HomeView(NESTS);
    const northWest = [around[45]!];
    expect(settled(home, northWest, { width: 780, height: 300, news: NEWS }).shiftX).not.toBe(0);
    const { shiftX, shiftY } = home.frame(
      GUILD,
      northWest,
      { ...ROOM, width: 1800, news: NEWS },
      5000,
    );
    expect([shiftX, shiftY]).toEqual([0, 0]);
  });
});
