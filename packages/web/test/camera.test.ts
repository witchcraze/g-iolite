import { describe, expect, it } from "vitest";
import {
  HomeView,
  MAX_ZOOM,
  MapCamera,
  WIDEN_MS,
  WORLD_HALF_SIZE,
  type HomeContent,
} from "../src/camera.js";
import { VIEW_ROOM, mapScale } from "../src/mapScale.js";

const GUILD = { x: 1200, y: -700 };
const RADIUS = 4600;
const WIDEST = 7600;
/** The view of this radius around the guild. */
const square = (radius: number, coveredTop = 0) => ({
  left: GUILD.x - radius,
  right: GUILD.x + radius,
  top: GUILD.y - radius,
  bottom: GUILD.y + radius,
  ...GUILD,
  coveredTop,
});

function desktop(): MapCamera {
  const camera = new MapCamera();
  camera.setViewport(1280, 720, 120);
  camera.setHome(square(RADIUS), square(WIDEST));
  return camera;
}

describe("MapCamera", () => {
  it("shows the area around the guild as large as the uncovered part of the screen allows", () => {
    const camera = desktop();
    expect(camera.isHome()).toBe(true);
    expect(camera.worldToScreen(GUILD)).toEqual({ x: 640, y: 300 });
    const south = camera.worldToScreen({ x: GUILD.x, y: GUILD.y + RADIUS });
    expect(south.y).toBeCloseTo(600);
    camera.setHome(square(WIDEST), square(WIDEST));
    const north = camera.worldToScreen({ x: GUILD.x, y: GUILD.y - WIDEST });
    expect(north.y).toBeCloseTo(0);
  });

  it("leaves the news at the top free as well", () => {
    const camera = desktop();
    camera.setHome(square(RADIUS, 80), square(WIDEST));
    expect(camera.worldToScreen({ x: GUILD.x, y: GUILD.y - RADIUS }).y).toBeCloseTo(80);
    expect(camera.worldToScreen({ x: GUILD.x, y: GUILD.y + RADIUS }).y).toBeCloseTo(600);
  });

  it("goes as near to the middle it is given as the box allows", () => {
    const camera = desktop();
    camera.setHome({ ...square(RADIUS), x: GUILD.x + 1000, y: GUILD.y + 1000 }, square(WIDEST));
    // The wide screen has room at its sides only.
    expect(camera.screenToWorld(640, 300).x).toBeCloseTo(GUILD.x + 1000);
    expect(camera.screenToWorld(640, 300).y).toBeCloseTo(GUILD.y);
    camera.setHome({ ...square(RADIUS), x: GUILD.x + 99999 }, square(WIDEST));
    expect(camera.worldToScreen({ x: GUILD.x - RADIUS, y: 0 }).x).toBeCloseTo(0);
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
    camera.setHome(square(WIDEST), square(WIDEST));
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
  const PLAY = { min_x: -9000, max_x: 9000, min_y: -5400, max_y: 5400 };
  const SCALE = mapScale();
  const { firstRing, lastRing } = SCALE;
  const RINGS = [0, 1, 2, 3, 4, 5].map((k) => firstRing + ((lastRing - firstRing) * k) / 5);
  /** The guild as far from the middle as the map puts it (prototype-spec §3.6), on each side. */
  const GUILDS = [
    { x: -4050, y: -1890 },
    { x: 4050, y: -1890 },
    { x: -4050, y: 1890 },
    { x: 1350, y: 540 },
  ];
  /** The news with one alert, and what the panel leaves. */
  const NEWS = 74;
  const SCREENS = [
    ["a desktop", 1280, 720, 60],
    ["a phone held upright", 360, 640, 120],
    ["a phone held sideways", 780, 360, 60],
  ] as const;

  type Place = { x: number; y: number };
  const viewOf = (guild: Place, nest_ring: number, nests: Place[] = [], apexes: Place[] = []) =>
    ({
      guild,
      nest_ring,
      nests: nests.map((pos) => ({ pos })),
      apexes: apexes.map((pos) => ({ pos })),
    }) as unknown as HomeContent;
  const inPlay = ({ x, y }: Place) => Math.abs(x) <= PLAY.max_x && Math.abs(y) <= PLAY.max_y;
  const around = (guild: Place, radius: number) =>
    Array.from({ length: 72 }, (_, i) => ({
      x: guild.x + radius * Math.cos((i * Math.PI) / 36),
      y: guild.y + radius * Math.sin((i * Math.PI) / 36),
    })).filter(inPlay);

  /** Plays views one after another, each until the map rests, and shows the last. */
  class Shown {
    readonly camera = new MapCamera();
    readonly home = new HomeView(PLAY, SCALE);
    now = 0;
    constructor(
      readonly width: number,
      readonly height: number,
      readonly bottom: number,
      public news = NEWS,
    ) {
      this.camera.setViewport(width, height, bottom);
    }
    step(view: HomeContent, ms: number): void {
      this.now += ms;
      const { width, height, news: newsBottom } = this;
      const frame = this.home.frame(view, { width, height, newsBottom }, this.now);
      this.camera.setHome(frame, this.home.widest);
    }
    rest(view: HomeContent): void {
      this.step(view, 0);
      this.step(view, WIDEN_MS);
    }
    expectInSight(place: Place, reach = VIEW_ROOM): void {
      const { x, y } = this.camera.worldToScreen(place);
      const r = reach * this.camera.scale;
      expect(x - r).toBeGreaterThan(-0.01);
      expect(x + r).toBeLessThan(this.width + 0.01);
      expect(y - r).toBeGreaterThan(this.news);
      expect(y + r).toBeLessThan(this.height - this.bottom + 0.01);
    }
  }

  for (const [name, width, height, bottom] of SCREENS) {
    it(`shows the whole ring of every depth on ${name}, clear of the news and the panel`, () => {
      for (const guild of GUILDS) {
        const shown = new Shown(width, height, bottom);
        let last = Infinity;
        for (const ring of RINGS) {
          const places = around(guild, ring);
          shown.rest(viewOf(guild, ring));
          // Without a mark at the very edge of the play area cut off.
          places.forEach((place) => shown.expectInSight(place, 440));
          expect(shown.camera.scale).toBeLessThanOrEqual(last);
          last = shown.camera.scale;
        }
      }
    });

    it(`shows a 灯喰い on any side on ${name}, beside the news (#297)`, () => {
      for (const guild of GUILDS) {
        for (const ring of RINGS) {
          for (const apex of around(guild, ring * 1.5)) {
            const shown = new Shown(width, height, bottom);
            shown.rest(viewOf(guild, ring));
            shown.rest(viewOf(guild, ring, [], [apex]));
            shown.expectInSight(apex);
            // It stays there once the 灯喰い is gone.
            const { x, y, scale } = shown.camera;
            shown.rest(viewOf(guild, ring));
            expect([shown.camera.x, shown.camera.y, shown.camera.scale]).toEqual([x, y, scale]);
          }
        }
      }
    });
  }

  it("starts around the guild and ends with the whole play area on a wide screen", () => {
    const [guild] = GUILDS;
    const shown = new Shown(1280, 720, 60);
    shown.rest(viewOf(guild!, firstRing));
    const { x, y } = shown.camera.worldToScreen(guild!);
    expect(x).toBeCloseTo(640);
    expect(y).toBeCloseTo((NEWS + 12 + 660) / 2);
    shown.rest(viewOf(guild!, lastRing));
    for (const px of [PLAY.min_x, PLAY.max_x]) {
      for (const py of [PLAY.min_y, PLAY.max_y]) {
        shown.expectInSight({ x: px, y: py });
      }
    }
    // The middle of the play area has its place now.
    expect(shown.camera.worldToScreen({ x: 0, y: 0 }).x).toBeCloseTo(640);
    expect(shown.camera.worldToScreen(guild!).x).toBeLessThan(500);
  });

  it("goes no farther than the ring on a screen held upright", () => {
    const [guild] = GUILDS;
    const shown = new Shown(360, 640, 120);
    shown.rest(viewOf(guild!, lastRing));
    expect(360 / shown.camera.scale).toBeLessThanOrEqual(2 * (lastRing + VIEW_ROOM));
    expect(shown.camera.worldToScreen({ x: PLAY.max_x, y: 0 }).x).toBeGreaterThan(360);
    // Up and down it has the room to go to the middle.
    expect(shown.camera.worldToScreen({ x: 0, y: 0 }).y).toBeCloseTo((NEWS + 12 + 520) / 2);
  });

  for (const [name, width, height, bottom] of SCREENS) {
    it(`widens without a jump on ${name}, also when something new comes meanwhile`, () => {
      const [guild] = GUILDS;
      const shown = new Shown(width, height, bottom);
      shown.rest(viewOf(guild!, firstRing));
      const apex = { x: 2000, y: 1500 };
      let last = { scale: shown.camera.scale, ...shown.camera.worldToScreen(guild!) };
      for (let ms = 0; ms <= WIDEN_MS * 6; ms += 16) {
        const ring = RINGS[Math.min(5, 1 + Math.floor(ms / 700))]!;
        shown.news = ms > 1000 ? NEWS + 34 : NEWS;
        shown.step(viewOf(guild!, ring, [], ms > 500 ? [apex] : []), 16);
        const { scale } = shown.camera;
        const { x, y } = shown.camera.worldToScreen(guild!);
        expect(scale).toBeLessThanOrEqual(last.scale + 1e-12);
        expect(scale / last.scale).toBeGreaterThan(0.97);
        expect(Math.hypot(x - last.x, y - last.y)).toBeLessThan(6);
        // What is under a finger is what it orders to, in every frame.
        const back = shown.camera.screenToWorld(x, y);
        expect(back.x).toBeCloseTo(guild!.x);
        expect(back.y).toBeCloseTo(guild!.y);
        last = { scale, x, y };
      }
    });
  }

  it("does not move back when the news gets shorter", () => {
    const shown = new Shown(780, 360, 60);
    const view = viewOf(GUILDS[0]!, firstRing);
    shown.rest(view);
    const { scale } = shown.camera;
    shown.news = 40;
    shown.rest(view);
    expect(shown.camera.scale).toBe(scale);
  });

  it("finds its place anew, at once, on a screen of another size", () => {
    const view = viewOf(GUILDS[0]!, lastRing);
    const turned = new Shown(360, 640, 120);
    turned.rest(view);
    const fresh = new HomeView(PLAY, SCALE);
    const screen = { width: 780, height: 360, newsBottom: 40 };
    expect(turned.home.frame(view, screen, turned.now + 1)).toEqual(fresh.frame(view, screen, 0));
  });
});
