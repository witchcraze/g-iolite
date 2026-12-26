import type { WorkerResponse, SessionStepReport } from "@g-iolite/session";
import { expect, type Page } from "@playwright/test";
import type { Application, BitmapText, Container, Graphics, Sprite, Texture } from "pixi.js";

type Started = Extract<WorkerResponse, { type: "started" }>;
type Tick = Extract<WorkerResponse, { type: "tick" }>;

type PathValue =
  | number
  | boolean
  | number[]
  | { a: number; b: number; c: number; d: number; tx: number; ty: number }
  | null;

export interface Paint {
  action: string;
  color: number;
  alpha: number;
  width: number | null;
  paths: { action: string; data: PathValue[] }[];
}

export interface DrawnObject {
  kind: "shape" | "text" | "sprite" | "graphics" | "container";
  visible: boolean;
  renderable: boolean;
  alpha: number;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  width: number;
  height: number;
  tint: number | null;
  text: string | null;
  paint: Paint[];
  children: DrawnObject[];
}

export interface DrawnFrame {
  stage: { visible: boolean; renderable: boolean; alpha: number };
  world: {
    x: number;
    y: number;
    scale: number;
    scaleY: number;
    rotation: number;
    visible: boolean;
    renderable: boolean;
    alpha: number;
  };
  layers: DrawnObject[];
  screen: { width: number; height: number };
}

interface MaskDrawing {
  fill: { style: string; composition: string; rect: number[] };
  holes: number[][];
}

interface GroundSample {
  size: { width: number; height: number };
  scaleMode: string;
  colors: number[];
  light: MaskDrawing & { size: number };
}

interface RenderProbe {
  nowMs: number;
  frames: number;
  step(expectDraw?: boolean): Promise<void>;
  worker: Worker | null;
  started: Started | null;
  liveHit: Tick | null;
  firstForecast: Tick | null;
  read(): DrawnFrame;
  ground(points: readonly { col: number; row: number }[]): GroundSample;
}

declare global {
  interface Window {
    e2eRender: RenderProbe;
  }
}

/**
 * Executed before the built page's own application starts. Pixi 8's application
 * init hook exposes the ACTUAL stage. Observe original texture baking and sprite
 * data without screenshot/readback, fake renderer, or code in the shipped app.
 * The worker's real "started" reply supplies the terrain and first View. Only
 * subsequent tick messages are controlled, through the page's real RunClient.
 */
export function installRenderProbe(
  live?:
    | { readonly job: string; readonly hitKinds: readonly number[] }
    | { readonly forecast: true }
    | { readonly forecastThenSpawn: number },
): void {
  let app: Application | null = null;
  let inFrame = false;
  let paused = false;
  let nextFrame = 1;
  let scheduled = false;
  const nativeFrame = requestAnimationFrame.bind(window);
  const callbacks = new Map<number, FrameRequestCallback>();
  const flush = (): void => {
    const batch = [...callbacks.values()];
    callbacks.clear();
    inFrame = true;
    try {
      for (const callback of batch) callback(probe.nowMs);
    } finally {
      inFrame = false;
    }
  };
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    nativeFrame(() => {
      scheduled = false;
      if (!paused) flush();
    });
  };
  const shapes = new WeakMap<Texture, Paint[]>();
  const images = new WeakMap<HTMLCanvasElement, ImageData>();
  const masks = new WeakMap<HTMLCanvasElement, MaskDrawing>();
  const pathValue = (v: unknown): PathValue => {
    if (typeof v === "number" || typeof v === "boolean") return v;
    if (Array.isArray(v) && v.every((n) => typeof n === "number")) return [...v] as number[];
    if (
      v !== null &&
      typeof v === "object" &&
      "a" in v &&
      "b" in v &&
      "c" in v &&
      "d" in v &&
      "tx" in v &&
      "ty" in v &&
      typeof v.a === "number" &&
      typeof v.b === "number" &&
      typeof v.c === "number" &&
      typeof v.d === "number" &&
      typeof v.tx === "number" &&
      typeof v.ty === "number"
    ) {
      // An omitted transform and an exact identity transform draw the same
      // geometry. Retain every non-identity transform in the expectation.
      if (v.a === 1 && v.b === 0 && v.c === 0 && v.d === 1 && v.tx === 0 && v.ty === 0) return null;
      return { a: v.a, b: v.b, c: v.c, d: v.d, tx: v.tx, ty: v.ty };
    }
    return null;
  };
  const paints = (g: Graphics, limit = Infinity): Paint[] =>
    g.context.instructions.flatMap((i) => {
      if (i.action === "texture") return [];
      const { style, path } = i.data;
      return [
        {
          action: i.action,
          color: style.color,
          alpha: style.alpha,
          width: "width" in style ? style.width : null,
          paths: path.instructions.slice(0, limit).map((p) => ({
            action: p.action,
            data: p.data.map(pathValue),
          })),
        },
      ];
    });

  const describe = (item: Container, pathLimit = Infinity): DrawnObject => {
    const result: DrawnObject = {
      kind: "container",
      visible: item.visible,
      renderable: item.renderable,
      alpha: item.alpha,
      x: item.x,
      y: item.y,
      scaleX: item.scale.x,
      scaleY: item.scale.y,
      rotation: item.rotation,
      width: 0,
      height: 0,
      tint: null,
      text: null,
      paint: [],
      children: [],
    };
    if ("text" in item) {
      const text = item as BitmapText;
      result.kind = "text";
      result.text = text.text;
      result.tint = text.tint as number;
      result.width = text.width;
      result.height = text.height;
    } else if ("context" in item) {
      const g = item as Graphics;
      result.kind = "graphics";
      result.paint = paints(g, pathLimit);
    } else if ("texture" in item) {
      const sprite = item as Sprite;
      const paint = shapes.get(sprite.texture);
      result.kind = paint === undefined ? "sprite" : "shape";
      result.paint = paint ?? [];
      result.tint = sprite.tint as number;
      result.width = sprite.width;
      result.height = sprite.height;
    } else {
      result.children = item.children.map((child) => describe(child));
    }
    return result;
  };

  const world = (): Container => {
    if (app === null || app.stage.children.length !== 1) {
      throw new Error("the game has not rendered its world");
    }
    return app.stage.children[0]!;
  };

  const probe: RenderProbe = (window.e2eRender = {
    nowMs: 1000,
    frames: 0,
    step: (expectDraw = true) =>
      new Promise<void>((resolve, reject) => {
        nativeFrame(() => {
          try {
            const before = probe.frames;
            flush();
            if (probe.frames > before !== expectDraw) {
              throw new Error(
                expectDraw ? "the app did not draw a frame" : "the hidden app drew a frame",
              );
            }
            resolve();
          } catch (error) {
            reject(error);
          }
        });
      }),
    worker: null,
    started: null,
    liveHit: null,
    firstForecast: null,
    read: () => {
      const w = world();
      return {
        stage: {
          visible: app!.stage.visible,
          renderable: app!.stage.renderable,
          alpha: app!.stage.alpha,
        },
        world: {
          x: w.x,
          y: w.y,
          scale: w.scale.x,
          scaleY: w.scale.y,
          rotation: w.rotation,
          visible: w.visible,
          renderable: w.renderable,
          alpha: w.alpha,
        },
        // The grid has many paths; the figures, marks, and all other layers keep
        // their actual drawing instructions. Do not infer layers from expected colors.
        layers: w.children.map((child, i) => describe(child, i === 1 ? 1 : Infinity)),
        screen: { width: app!.screen.width, height: app!.screen.height },
      };
    },
    ground: (points) => {
      const sprite = world().children[0] as Sprite;
      const resource = sprite.texture.source.resource;
      if (!(resource instanceof HTMLCanvasElement))
        throw new Error("ground is not a canvas texture");
      const picture = images.get(resource);
      if (picture === undefined) throw new Error("no ground drawing data was uploaded");
      const light = (world().children[2] as Sprite).texture.source.resource;
      if (!(light instanceof HTMLCanvasElement))
        throw new Error("light mask is not a canvas texture");
      const mask = masks.get(light);
      if (mask === undefined) throw new Error("no darkness drawing data was uploaded");
      return {
        light: { ...mask, size: light.width },
        size: { width: picture.width, height: picture.height },
        scaleMode: sprite.texture.source.scaleMode,
        colors: points.map(({ col, row }) => {
          if (col < 0 || col >= picture.width || row < 0 || row >= picture.height) {
            throw new RangeError("sample outside ground data");
          }
          const at = (row * picture.width + col) * 4;
          return (
            ((picture.data[at]! << 24) |
              (picture.data[at + 1]! << 16) |
              (picture.data[at + 2]! << 8) |
              picture.data[at + 3]!) >>>
            0
          );
        }),
      };
    },
  });

  // Observe the generated RGBA input to the actual terrain texture, never read
  // pixels back from a screen or canvas.
  const put = CanvasRenderingContext2D.prototype.putImageData;
  CanvasRenderingContext2D.prototype.putImageData = function (
    data: ImageData,
    dx: number,
    dy: number,
    ...dirty: number[]
  ): void {
    images.set(
      this.canvas,
      new ImageData(new Uint8ClampedArray(data.data), data.width, data.height),
    );
    Reflect.apply(put, this, [data, dx, dy, ...dirty]);
  };

  // The darkness over the ground is a second actual canvas texture. Record
  // the mask fill and the real subtractive light discs, not rendered pixels.
  const fill = CanvasRenderingContext2D.prototype.fillRect;
  CanvasRenderingContext2D.prototype.fillRect = function (x, y, width, height): void {
    if (typeof this.fillStyle === "string") {
      masks.set(this.canvas, {
        fill: {
          style: this.fillStyle,
          composition: this.globalCompositeOperation,
          rect: [x, y, width, height],
        },
        holes: [],
      });
    }
    fill.call(this, x, y, width, height);
  };
  const image = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (
    source: CanvasImageSource,
    ...coords: number[]
  ): void {
    if (this.globalCompositeOperation === "destination-out")
      masks.get(this.canvas)?.holes.push(coords);
    Reflect.apply(image, this, [source, ...coords]);
  };

  globalThis.__PIXI_APP_INIT__ = (candidate) => {
    if (!("stage" in candidate)) return;
    app = candidate;
    const generate = app.renderer.generateTexture.bind(app.renderer);
    app.renderer.generateTexture = (options) => {
      const target = "target" in options ? options.target : options;
      const paint = "context" in target ? paints(target as Graphics) : undefined;
      const texture = generate(options);
      if (paint !== undefined) shapes.set(texture, paint);
      return texture;
    };
    const render = app.render.bind(app);
    app.render = () => {
      render();
      if (inFrame) {
        probe.frames++;
      }
    };
  };

  // Before the real start, normal RAF batches can run. Afterwards the test
  // releases exactly one queued RAF batch per logical timestamp. This also
  // fixes the number of renderer calls, not just their clock readings.
  Object.defineProperty(performance, "now", { value: () => probe.nowMs });
  window.requestAnimationFrame = (callback) => {
    const id = nextFrame++;
    callbacks.set(id, callback);
    if (!paused) schedule();
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    callbacks.delete(id);
  };

  const RealWorker = Worker;
  window.Worker = class extends RealWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      probe.worker = this;
      // Registered before RunClient. Let the actual first snapshot reach it,
      // then stop the uncontrolled worker clock. Synthetic fixed tick messages
      // below still go through all the real client listeners and render loop.
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        if (!event.isTrusted) return;
        if (event.data.type === "started") {
          probe.started = event.data;
          paused = true;
          if (live === undefined) this.postMessage({ type: "stop" });
        } else if (live !== undefined && event.data.type === "tick" && probe.liveHit === null) {
          // Let real Worker ticks reach the real client until the requested
          // first attack (extra content) or published composition forecast.
          const tick = event.data;
          if (
            "forecastThenSpawn" in live &&
            probe.firstForecast === null &&
            tick.view.markers.some((marker) => marker.kind_counts !== undefined)
          )
            probe.firstForecast = tick;
          const reached =
            "forecast" in live
              ? tick.view.markers.some((marker) => marker.kind_counts !== undefined)
              : "forecastThenSpawn" in live
                ? probe.firstForecast !== null &&
                  tick.events.some((ev) => ev.kind === live.forecastThenSpawn)
                : tick.events.some(
                    (ev) =>
                      live.hitKinds.includes(ev.kind) &&
                      tick.view.adventurers.some((adv) => adv.job === live.job && adv.id === ev.v1),
                  );
          if (reached) {
            probe.liveHit = event.data;
            this.postMessage({ type: "stop" });
          }
        } else if (event.data.type !== "error") {
          event.stopImmediatePropagation();
        }
      });
    }
  };
}

export async function startRender(
  page: Page,
  url: string,
  live?: Parameters<typeof installRenderProbe>[0],
): Promise<void> {
  await page.addInitScript(installRenderProbe, live);
  await page.goto(url);
  await waitForRender(page);
}

/** The chooser can also start the real renderer through a navigation. */
export async function waitForRender(page: Page): Promise<void> {
  await expect(page.locator("#stage-root canvas")).toBeVisible();
  await page.waitForFunction(
    () => window.e2eRender?.started !== null && window.e2eRender?.worker,
    null,
    { polling: 50 },
  );
  // Let the first View and the real panel ResizeObservers settle with a fixed
  // number of frames before asking for a scene at a later logical time.
  await page.evaluate(async () => {
    await window.e2eRender.step();
    await window.e2eRender.step();
  });
}

/** Drive a real rendered frame by logical time, not an elapsed wall-clock wait. */
export async function drawAt(page: Page, nowMs: number, tick?: Tick): Promise<DrawnFrame> {
  const frame = await page.evaluate(
    async ({ nowMs, tick }) => {
      const probe = window.e2eRender;
      probe.nowMs = nowMs;
      if (tick !== undefined) {
        probe.worker!.dispatchEvent(new MessageEvent("message", { data: tick }));
      }
      await probe.step();
      return probe.read();
    },
    { nowMs, tick },
  );
  // A visible child is not visible on the map if its stage or world is hidden.
  expect(frame.stage).toEqual({ visible: true, renderable: true, alpha: 1 });
  expect(frame.world).toMatchObject({ visible: true, renderable: true, alpha: 1, rotation: 0 });
  expect(frame.world.scale).toBeGreaterThan(0);
  expect(frame.world.scaleY).toBe(frame.world.scale);
  return frame;
}

/** Package a real Node Session step as precisely the browser's worker protocol. */
export function tickMessage(report: SessionStepReport, catchUp = false): Tick {
  return {
    type: "tick",
    tick: report.tick,
    ticksAdvanced: catchUp ? report.tick : report.ticksAdvanced,
    remainingTicks: report.remainingTicks,
    view: report.view,
    events: catchUp ? [] : report.events,
    rejections: report.rejections,
  };
}

export function shown(layer: DrawnObject): DrawnObject[] {
  return layer.children.filter((node) => node.visible && node.renderable && node.alpha > 0);
}

export function onScreen(frame: DrawnFrame, p: { x: number; y: number }): { x: number; y: number } {
  return {
    x: frame.world.x + p.x * frame.world.scale,
    y: frame.world.y + p.y * frame.world.scale,
  };
}
