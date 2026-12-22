import { describe, expect, it } from "vitest";
import {
  APEX_VIEW_RADIUS,
  MAX_ZOOM,
  MapCamera,
  NEST_VIEW_RADIUS,
  WORLD_HALF_SIZE,
} from "../src/camera.js";

const GUILD = { x: 1200, y: -700 };

function desktop(): MapCamera {
  const camera = new MapCamera();
  camera.setViewport(1280, 720, 120);
  camera.setHome(GUILD, NEST_VIEW_RADIUS);
  return camera;
}

describe("MapCamera", () => {
  it("shows the area around the guild as large as the uncovered part of the screen allows", () => {
    const camera = desktop();
    expect(camera.isHome()).toBe(true);
    expect(camera.worldToScreen(GUILD)).toEqual({ x: 640, y: 300 });
    const south = camera.worldToScreen({ x: GUILD.x, y: GUILD.y + NEST_VIEW_RADIUS });
    expect(south.y).toBeCloseTo(600);
    camera.setHome(GUILD, APEX_VIEW_RADIUS);
    const north = camera.worldToScreen({ x: GUILD.x, y: GUILD.y - APEX_VIEW_RADIUS });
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
    expect(widest).toBeCloseTo(600 / (2 * APEX_VIEW_RADIUS));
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
    camera.setHome(GUILD, APEX_VIEW_RADIUS);
    camera.setViewport(1000, 500, 80);
    expect(camera.scale).toBe(scale);
    expect(camera.screenToWorld(500, 250).x).toBeCloseTo(middle.x);
    expect(camera.screenToWorld(500, 250).y).toBeCloseTo(middle.y);
    camera.goHome();
    expect(camera.scale).toBeCloseTo(420 / (2 * APEX_VIEW_RADIUS));
    expect(camera.worldToScreen(GUILD).y).toBeCloseTo(210);
  });
});
