import { newSim, type Replay } from "@g-iolite/core";
import { newProfile } from "@g-iolite/core/meta";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UnknownUserError, type Store } from "../../src/store/store.js";

const NO_USER = 999_999_999;

function playRun(seed: number): Replay {
  const sim = newSim({ seed });
  while (!sim.over()) {
    sim.step([]);
  }
  return sim.replay();
}

/**
 * What every store must do. Each implementation runs all of it (#208). The
 * tests make their own users, so a store that already holds data will do.
 */
export function describeStore(name: string, open: () => Promise<Store>): void {
  describe(`${name}: the store contract`, () => {
    let store: Store;
    beforeAll(async () => {
      store = await open();
    });
    afterAll(async () => {
      await store?.close();
    });

    it("gives every user another ID", async () => {
      const ids = await Promise.all([store.createUser(), store.createUser(), store.createUser()]);
      expect(new Set(ids).size).toBe(3);
      expect(ids.every((id) => Number.isSafeInteger(id) && id > 0)).toBe(true);
    });

    it("returns the profile that was saved last, for each user", async () => {
      const [a, b] = [await store.createUser(), await store.createUser()];
      expect(await store.loadProfile(a)).toBeNull();

      await store.saveProfile(a, newProfile());
      expect(await store.loadProfile(a)).toEqual({ stars: 0, opened: [] });

      const later = { stars: Number.MAX_SAFE_INTEGER, opened: ["b", "a"], note: "灯 🔥 \\ ' \"" };
      await store.saveProfile(a, later);
      expect(await store.loadProfile(a)).toEqual(later);
      expect(await store.loadProfile(b)).toBeNull();
    });

    it("keeps one whole profile when saves come at the same time", async () => {
      const user = await store.createUser();
      const profiles = Array.from({ length: 8 }, (_, stars) => ({ stars, opened: [`i${stars}`] }));
      await Promise.all(profiles.map((p) => store.saveProfile(user, p)));
      expect(profiles).toContainEqual(await store.loadProfile(user));
    });

    it("does not follow later changes to a saved or returned object", async () => {
      const user = await store.createUser();
      const saved = { stars: 1, opened: ["a"] };
      await store.saveProfile(user, saved);
      saved.opened.push("b");
      const loaded = (await store.loadProfile(user)) as typeof saved;
      loaded.stars = 99;
      expect(await store.loadProfile(user)).toEqual({ stars: 1, opened: ["a"] });
    });

    it("returns a run with its replay as given, outer fields included", async () => {
      const user = await store.createUser();
      const replay = { ...playRun(1), command_sources: ["player"], adjutant_log: [] };
      const id = await store.addRun(user, { score: 187, replay });
      expect(await store.loadRun(id)).toEqual({ userId: user, score: 187, replay });
    });

    it("keeps every run, the same one sent twice included", async () => {
      const user = await store.createUser();
      const replay = playRun(2);
      const first = await store.addRun(user, { score: 0, replay });
      const second = await store.addRun(user, { score: Number.MAX_SAFE_INTEGER, replay });
      expect(second).not.toBe(first);
      expect((await store.loadRun(first))?.score).toBe(0);
      expect((await store.loadRun(second))?.score).toBe(Number.MAX_SAFE_INTEGER);
    });

    it("returns null for a run that does not exist", async () => {
      expect(await store.loadRun(NO_USER)).toBeNull();
    });

    it("refuses to save for a user that does not exist", async () => {
      await expect(store.saveProfile(NO_USER, newProfile())).rejects.toThrow(UnknownUserError);
      await expect(store.addRun(NO_USER, { score: 1, replay: playRun(3) })).rejects.toThrow(
        UnknownUserError,
      );
      expect(await store.loadProfile(NO_USER)).toBeNull();
    });

    it("refuses numbers it could not return unchanged", async () => {
      const user = await store.createUser();
      const replay = playRun(4);
      for (const score of [1.5, -1, Number.NaN, 2 ** 53]) {
        await expect(store.addRun(user, { score, replay })).rejects.toThrow(RangeError);
      }
      await expect(
        store.addRun(user, { score: 1, replay: { ...replay, rules_version: 0.5 } }),
      ).rejects.toThrow(RangeError);
    });
  });
}
