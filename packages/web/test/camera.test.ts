import { describe, expect, it } from "vitest";
import { HomeView, MAX_ZOOM, MapCamera, WIDEN_MS, WORLD_HALF_SIZE } from "../src/camera.js";

const GUILD = { x: 1200, y: -700 };
const RADIUS = 4600;
const WIDEST = 7600;
const square = (radius: number) => ({ x: radius, y: radius });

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
  const settled = (home: HomeView, apexes: { pos: { x: number; y: number } }[]) => {
    home.reach(GUILD, apexes, 1000);
    return home.reach(GUILD, apexes, 1000 + WIDEN_MS);
  };
  const west = { pos: { x: GUILD.x - 7000, y: GUILD.y + 100 } };

  it("widens only in the direction a 灯喰い stands in", () => {
    const home = new HomeView(RADIUS);
    expect(home.reach(GUILD, [], 0)).toEqual(square(RADIUS));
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
    let last = home.reach(GUILD, [west], 0).x;
    expect(last).toBe(RADIUS);
    for (let ms = 50; ms <= WIDEN_MS * 3; ms += 50) {
      const farther = { pos: { x: GUILD.x + 9000, y: GUILD.y } };
      const { x } = home.reach(GUILD, ms < 600 ? [west] : [west, farther], ms);
      expect(x).toBeGreaterThanOrEqual(last);
      expect(x - last).toBeLessThan(400);
      last = x;
    }
    expect(home.reach(GUILD, [], WIDEN_MS * 4).x).toBe(last);
  });
});
