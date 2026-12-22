import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ShortTermStore } from "../../src/shortTerm/shortTermStore.js";

/**
 * What every short-term store must do. Each implementation runs all of it
 * (#209). `pass` lets this many seconds go by.
 */
export function describeShortTermStore(
  name: string,
  open: () => Promise<ShortTermStore>,
  pass: (seconds: number) => Promise<void>,
): void {
  describe(`${name}: the short-term store contract`, () => {
    let store: ShortTermStore;
    beforeAll(async () => {
      store = await open();
    });
    afterAll(async () => {
      await store?.close();
    });

    it("keeps the last value under each key", async () => {
      const [a, b] = [randomUUID(), randomUUID()];
      await store.put(a, "1", 60);
      await store.put(a, "灯 🔥", 60);
      expect(await store.extend(a, 60)).toBe("灯 🔥");
      expect(await store.extend(b, 60)).toBeNull();
    });

    it("gives a value to only one of several takers", async () => {
      const key = randomUUID();
      await store.put(key, "once", 60);
      const taken = await Promise.all([store.take(key), store.take(key), store.take(key)]);
      expect(taken.toSorted()).toEqual(["once", null, null].toSorted());
      expect(await store.extend(key, 60)).toBeNull();
    });

    it("forgets a removed value, and removing nothing is fine", async () => {
      const key = randomUUID();
      await store.put(key, "x", 60);
      await store.remove(key);
      await store.remove(key);
      expect(await store.take(key)).toBeNull();
    });

    it("forgets a value when its time is over", async () => {
      const [read, taken] = [randomUUID(), randomUUID()];
      await store.put(read, "x", 1);
      await store.put(taken, "x", 1);
      await pass(1.1);
      expect(await store.extend(read, 60)).toBeNull();
      expect(await store.take(taken)).toBeNull();
    });

    it("counts the time anew when a value is extended", async () => {
      const key = randomUUID();
      await store.put(key, "x", 1);
      expect(await store.extend(key, 3)).toBe("x");
      await pass(1.1);
      expect(await store.extend(key, 1)).toBe("x");
      await pass(1.1);
      expect(await store.extend(key, 1)).toBeNull();
    });

    it("counts every caller once, and starts anew when the time is over", async () => {
      const [a, b] = [randomUUID(), randomUUID()];
      const counts = await Promise.all([1, 2, 3].map(() => store.count(a, 2)));
      expect(counts.toSorted()).toEqual([1, 2, 3]);
      expect(await store.count(b, 60)).toBe(1);
      await pass(1.1);
      // Counting again does not put the end off.
      expect(await store.count(a, 2)).toBe(4);
      await pass(1.1);
      expect(await store.count(a, 2)).toBe(1);
    });

    it("refuses a time that is not a whole number of seconds from 1 up", async () => {
      const key = randomUUID();
      for (const seconds of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await expect(store.put(key, "x", seconds)).rejects.toThrow(RangeError);
        await expect(store.extend(key, seconds)).rejects.toThrow(RangeError);
        await expect(store.count(key, seconds)).rejects.toThrow(RangeError);
      }
    });
  });
}
