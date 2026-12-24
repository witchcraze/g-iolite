import {
  Session,
  resolveSetupPreset,
  type CommandInput,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import type { Container, Sprite } from "pixi.js";
import { VIEW_ROOM, mapScale } from "../../src/mapScale.js";

const SEED = 1;

type Started = Extract<WorkerResponse, { type: "started" }>;

/** An observation made after a real Pixi Application.render(), not a timer. */
interface MapFrame {
  stageVisible: boolean;
  world: { visible: boolean; x: number; y: number; scale: number; scaleY: number };
  ground: {
    visible: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
    textureWidth: number;
    textureHeight: number;
  };
  figures: { x: number; y: number; scale: number }[];
}

declare global {
  interface Window {
    /** The commands the page sent to the session Worker, in order. */
    e2eCommands: CommandInput[];
    e2eMapStarted: Started | null;
    e2eMapFrame: MapFrame | null;
  }
}

function recordCommands(): void {
  window.e2eCommands = [];
  window.e2eMapStarted = null;
  window.e2eMapFrame = null;
  // The actual stage and rendered objects, as in renderProbe.ts. Keep live
  // animation frames here because these tests also drive real map gestures.
  const visible = (node: Container) => node.visible && node.renderable && node.alpha > 0;
  globalThis.__PIXI_APP_INIT__ = (candidate) => {
    if (!("stage" in candidate)) return;
    const render = candidate.render.bind(candidate);
    candidate.render = () => {
      render();
      const world = candidate.stage.children[0];
      // TopDownRenderer's ordered scene layers: ground (0), adventurers (9).
      const ground = world?.children[0] as Sprite | undefined;
      const figures = world?.children[9];
      if (
        window.e2eMapStarted === null ||
        world === undefined ||
        ground === undefined ||
        figures === undefined
      ) {
        return;
      }
      window.e2eMapFrame = {
        stageVisible: visible(candidate.stage),
        world: {
          visible: visible(world),
          x: world.x,
          y: world.y,
          scale: world.scale.x,
          scaleY: world.scale.y,
        },
        ground: {
          visible: visible(ground),
          x: ground.x,
          y: ground.y,
          width: Math.round(ground.width),
          height: Math.round(ground.height),
          textureWidth: ground.texture.width,
          textureHeight: ground.texture.height,
        },
        figures: visible(figures)
          ? figures.children
              .filter(visible)
              .map((figure) => ({ x: figure.x, y: figure.y, scale: figure.scale.x }))
          : [],
      };
    };
  };
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "command") {
      window.e2eCommands.push(message.command);
    } else if (message.type === "start") {
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        if (event.isTrusted && event.data.type === "started") window.e2eMapStarted = event.data;
      });
    }
    // The test uses the initial map and observes outbound commands, so keep
    // that View over the test's real scheduling delays.
    post.call(
      this,
      message.type === "start"
        ? { ...message, config: { ...message.config, speed: 0.001 } }
        : message,
    );
  };
}

const frame = (page: Page) => page.evaluate(() => window.e2eMapFrame);

/** Map input is ready when the actual rendered View and home transform match
 * this seed's initial scene. FPS counts a later, independently tested window.
 */
async function start(page: Page, details = true): Promise<void> {
  await page.addInitScript(recordCommands);
  await page.goto(`/?mode=debug&seed=${SEED}&setup=first_state${details ? "&debug" : ""}`);
  await expect(page.locator("#stage-root canvas")).toBeVisible();

  const setup = resolveSetupPreset("first_state");
  const session = new Session({ seed: SEED, setup });
  const { guild } = session.view();
  const { size, cell, origin } = session.terrainView();
  await expect
    .poll(() => page.evaluate(() => window.e2eMapStarted))
    .toMatchObject({ tick: 0, setup, view: session.view(), terrain: { size, cell, origin } });
  await expect
    .poll(() => frame(page))
    .toMatchObject({
      stageVisible: true,
      world: { visible: true },
      ground: {
        visible: true,
        x: origin,
        y: origin,
        width: size * cell,
        height: size * cell,
        // The real ground texture uses two image samples per terrain cell (#152).
        textureWidth: size * 2,
        textureHeight: size * 2,
      },
      figures: [
        { x: expect.any(Number), y: expect.any(Number), scale: expect.any(Number) },
        { x: expect.any(Number), y: expect.any(Number), scale: expect.any(Number) },
      ],
    });

  // The ResizeObservers and home view may settle after the first drawn
  // figure. Wait for the actual drawn transform to fit the reserved room
  // between the panels, without waiting for a wall-clock FPS sample or
  // merely guessing a delay. Check width- and height-limited views alike.
  const diameter = 2 * (mapScale(setup.tuning).firstRing + VIEW_ROOM);
  await expect
    .poll(() =>
      page.evaluate(
        ({ guild, diameter }) => {
          const world = window.e2eMapFrame!.world;
          const canvas = document.querySelector("#stage-root canvas")!.getBoundingClientRect();
          const top = document.querySelector(".info-lasting")!.getBoundingClientRect().bottom + 12;
          const bottom = document.querySelector("#control-panel")!.getBoundingClientRect().top;
          const scale = Math.min(canvas.width, bottom - top) / diameter;
          const x = canvas.left + world.x + guild.x * world.scale;
          const y = canvas.top + world.y + guild.y * world.scaleY;
          return Math.max(
            Math.abs(world.scale - scale) * diameter,
            Math.abs(world.scaleY - scale) * diameter,
            Math.abs(x - (canvas.left + canvas.width / 2)),
            Math.abs(y - (top + bottom) / 2),
          );
        },
        { guild, diameter },
      ),
    )
    .toBeLessThan(1);

  // The lone warrior is drawn beside the guild with its selected ring (#301),
  // not at its raw sim position; verify two visible real shapes at that spot.
  const [ring, warrior] = (await frame(page))!.figures;
  expect(ring).toMatchObject({ x: warrior!.x, y: warrior!.y });
  expect(warrior!.scale).toBeGreaterThan(0);
  expect(ring!.scale / warrior!.scale).toBeCloseTo(1.35);
  expect(Math.hypot(warrior!.x - guild.x, warrior!.y - guild.y)).toBeCloseTo(
    3.2 * warrior!.scale * 100,
  );
}

const commands = (page: Page): Promise<CommandInput[]> => page.evaluate(() => window.e2eCommands);

test("a drag moves the map without an order, and a click orders to the place shown there", async ({
  page,
}) => {
  await start(page);
  const setup = resolveSetupPreset("first_state");
  const { guild } = new Session({ seed: SEED, setup }).view();
  const { width } = page.viewportSize()!;
  const bottom = (await page.locator("#control-panel").boundingBox())!.y;
  const news = (await page.locator(".info-lasting").boundingBox())!;
  // The map leaves 12 px free below the news.
  const top = news.y + news.height + 12;
  const home = page.getByRole("button", { name: "全体表示" });
  await expect(home).toBeDisabled();

  // The guild is in the middle of the room between the news and the control panel.
  const at = { x: width / 2, y: (top + bottom) / 2 };
  const scale = (bottom - top) / ((mapScale(setup.tuning).firstRing + VIEW_ROOM) * 2);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 40, at.y + 20, { steps: 4 });
  await page.mouse.move(at.x + 90, at.y - 60, { steps: 4 });
  await page.mouse.up();
  await expect(home).toBeEnabled();
  expect(await commands(page)).toEqual([]);

  // The guild went along. Zooming in there keeps it under the cursor.
  const beforeZoom = (await frame(page))!.world.scale;
  await page.mouse.wheel(0, -200);
  await expect.poll(async () => (await frame(page))!.world.scale).toBeGreaterThan(beforeZoom);
  await page.mouse.down();
  expect(await commands(page)).toEqual([]);
  await page.mouse.up();
  await page.mouse.click(at.x + 90 + 100, at.y - 60);
  await expect.poll(() => commands(page)).toHaveLength(2);
  const [onGuild, beside] = await commands(page);
  expect(onGuild).toMatchObject({ type: "move", squad: 1 });
  const px = 1 / scale;
  expect(Math.abs(onGuild!.point!.x - guild.x)).toBeLessThan(2 * px);
  expect(Math.abs(onGuild!.point!.y - guild.y)).toBeLessThan(2 * px);
  // 100 px are less of the world now than they were.
  const distance = beside!.point!.x - onGuild!.point!.x;
  expect(distance).toBeGreaterThan(60 * px);
  expect(distance).toBeLessThan(80 * px);

  await home.click();
  await expect(home).toBeDisabled();
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => commands(page)).toHaveLength(3);
  const back = (await commands(page))[2]!.point!;
  expect(Math.abs(back.x - guild.x)).toBeLessThan(2 * px);
  expect(Math.abs(back.y - guild.y)).toBeLessThan(2 * px);
});

test("map preparation works when the detailed FPS panel is absent (#403)", async ({ page }) => {
  await start(page, false);
  await expect(page.locator("#debug-panel")).toBeHidden();
  expect(await commands(page)).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });

  test("two fingers zoom the map without an order", async ({ page }) => {
    await start(page);
    const beforePinch = (await frame(page))!.world.scale;
    const { x, y, width, height } = (await page.locator("#stage-root").boundingBox())!;
    const cx = x + width / 2;
    const cy = y + height / 2;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", half: number): Promise<unknown> =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints:
          type === "touchEnd"
            ? []
            : [
                { x: cx - half, y: cy, id: 0 },
                { x: cx + half, y: cy, id: 1 },
              ],
      });
    await touch("touchStart", 40);
    for (const half of [55, 70, 85, 100]) {
      await touch("touchMove", half);
    }
    await touch("touchEnd", 0);
    await expect.poll(async () => (await frame(page))!.world.scale).toBeGreaterThan(beforePinch);
    await expect(page.getByRole("button", { name: "全体表示" })).toBeEnabled();
    expect(await commands(page)).toEqual([]);
    // The browser itself did not zoom the page.
    expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1);
  });
});
