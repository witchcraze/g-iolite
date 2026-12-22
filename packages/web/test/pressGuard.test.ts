import { describe, expect, it } from "vitest";
import { PressGuard } from "../src/pressGuard.js";

function setup() {
  const guard = new PressGuard();
  const passes = (kind: "pointerDown" | "click", timeStamp: number, detail = 1, x = 100) => {
    let passed = true;
    guard[kind]({
      timeStamp,
      detail,
      clientX: detail === 0 ? 0 : x,
      clientY: 0,
      preventDefault: () => {},
      stopImmediatePropagation: () => (passed = false),
    });
    return passed;
  };
  const press = (timeStamp: number, x = 100) => [
    passes("pointerDown", timeStamp, 1, x),
    passes("click", timeStamp + 60, 1, x),
  ];
  const key = (timeStamp: number) => passes("click", timeStamp, 0);
  return { guard, press, key };
}

const PASSED = [true, true];
const HELD = [false, false];

describe("PressGuard", () => {
  it("lets every press through until one changes the screen", () => {
    const { press, key } = setup();
    expect([press(0), press(100), key(200), key(250)]).toEqual([PASSED, PASSED, true, true]);
  });

  it("holds a second press on the same place, also when it is released late", () => {
    const { guard, press } = setup();
    press(940);
    guard.hold(1000);
    expect(press(1200, 110)).toEqual(HELD);
    expect(press(1480)).toEqual(HELD);
    expect(press(1600)).toEqual(PASSED);
  });

  it("holds no press on another place, and no key after a pointer", () => {
    const { guard, press, key } = setup();
    press(940);
    guard.hold(1000);
    expect(key(1100)).toBe(true);
    expect(press(1200, 300)).toEqual(PASSED);
  });

  it("holds a key pressed twice, but no pointer after a key", () => {
    const { guard, press, key } = setup();
    key(1000);
    guard.hold(1000);
    expect([key(1150), key(1300)]).toEqual([false, false]);
    expect(press(1350)).toEqual(PASSED);
    expect(key(1600)).toBe(true);
  });
});
