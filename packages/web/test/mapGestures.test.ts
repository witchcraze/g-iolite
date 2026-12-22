import { describe, expect, it } from "vitest";
import { MapGestures, type MapPointer } from "../src/mapGestures.js";

function setup(): { readonly gestures: MapGestures; readonly log: string[] } {
  const log: string[] = [];
  const gestures = new MapGestures({
    onTap: (x, y) => log.push(`tap ${x},${y}`),
    onPan: (dx, dy) => log.push(`pan ${dx},${dy}`),
    onZoom: (x, y, factor) => log.push(`zoom ${x},${y} x${factor.toFixed(2)}`),
  });
  return { gestures, log };
}

const at = (x: number, y: number, pointerId = 1, pointerType = "mouse"): MapPointer => ({
  pointerId,
  pointerType,
  clientX: x,
  clientY: y,
  buttons: 1,
});

describe("MapGestures", () => {
  it("gives an order on release, not on press", () => {
    const { gestures, log } = setup();
    gestures.down(at(100, 100));
    gestures.move(at(101, 102));
    expect(log).toEqual([]);
    gestures.up(at(101, 102));
    expect(log).toEqual(["tap 100,100"]);
  });

  it("only moves the map when the press moved, even if it comes back", () => {
    const { gestures, log } = setup();
    gestures.down(at(100, 100));
    gestures.move(at(110, 100));
    expect(gestures.isMoving()).toBe(true);
    gestures.move(at(100, 100));
    gestures.up(at(100, 100));
    expect(log).toEqual(["pan 10,0", "pan -10,0"]);
    expect(gestures.isMoving()).toBe(false);
  });

  it("allows a finger to roll more than a mouse", () => {
    const { gestures, log } = setup();
    gestures.down(at(50, 50, 1, "touch"));
    gestures.move(at(56, 55, 1, "touch"));
    gestures.up(at(56, 55, 1, "touch"));
    gestures.down(at(50, 50));
    gestures.move(at(56, 55));
    gestures.up(at(56, 55));
    expect(log).toEqual(["tap 50,50", "pan 6,5"]);
  });

  it("zooms around the middle of two fingers and never takes them for an order", () => {
    const { gestures, log } = setup();
    gestures.down(at(100, 100, 1, "touch"));
    gestures.down(at(200, 100, 2, "touch"));
    gestures.move(at(300, 100, 2, "touch"));
    gestures.up(at(300, 100, 2, "touch"));
    gestures.up(at(100, 100, 1, "touch"));
    expect(log).toEqual(["pan 50,0", "zoom 200,100 x2.00"]);
    // The next touch is an order again.
    gestures.down(at(10, 10, 3, "touch"));
    gestures.up(at(10, 10, 3, "touch"));
    expect(log.at(-1)).toBe("tap 10,10");
  });

  it("gives no order for two still fingers, or when the browser takes the pointer away", () => {
    const { gestures, log } = setup();
    gestures.down(at(100, 100, 1, "touch"));
    gestures.down(at(200, 100, 2, "touch"));
    gestures.up(at(100, 100, 1, "touch"));
    gestures.up(at(200, 100, 2, "touch"));
    gestures.down(at(10, 10, 3, "touch"));
    gestures.cancel(at(10, 10, 3, "touch"));
    gestures.up(at(10, 10, 3, "touch"));
    expect(log).toEqual([]);
  });

  it("lets go of the map when the mouse moves with no button down, and takes the next click", () => {
    const { gestures, log } = setup();
    gestures.down(at(100, 100));
    // No release came: a context menu took it.
    gestures.move({ ...at(150, 100), buttons: 0 });
    gestures.move({ ...at(200, 100), buttons: 0 });
    expect(gestures.isMoving()).toBe(false);
    gestures.down(at(200, 100));
    gestures.up(at(200, 100));
    expect(log).toEqual(["tap 200,100"]);
  });

  it("zooms in on a wheel turned up and out on one turned down, by the same amount", () => {
    const { gestures, log } = setup();
    const wheel = { clientX: 5, clientY: 6, deltaMode: 0, ctrlKey: false };
    gestures.wheel({ ...wheel, deltaY: -100 });
    gestures.wheel({ ...wheel, deltaY: 100 });
    gestures.wheel({ ...wheel, deltaY: 1e9 });
    expect(log).toEqual(["zoom 5,6 x1.20", "zoom 5,6 x0.84", "zoom 5,6 x0.58"]);
  });
});
