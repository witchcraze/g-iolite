import { applyRunResult, writeProfile, type SavedProfile } from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import { ProfileStore, SAVE_KEY, type SaveStorage } from "../src/save.js";

const SAVE: SavedProfile = { schema_version: 1, stars: 4, opened: ["squads_2"], formation: null };
const TEXT = writeProfile(SAVE);
const NEWER = '{"schema_version":99,"stars":500}';
const earn = (profile: SavedProfile): SavedProfile => applyRunResult(profile, { depth: 3 });

class FakeStorage implements SaveStorage {
  readonly items = new Map<string, string>();
  full = false;

  constructor(text?: string) {
    if (text !== undefined) {
      this.items.set(SAVE_KEY, text);
    }
  }

  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.full) {
      throw new Error("QuotaExceededError");
    }
    this.items.set(key, value);
  }

  backups(): string[] {
    return [...this.items].filter(([key]) => key !== SAVE_KEY).map(([, value]) => value);
  }
}

describe("ProfileStore (#207)", () => {
  it("goes on from what the last page saved", () => {
    const storage = new FakeStorage(TEXT);
    expect(new ProfileStore(storage).update(earn)).toBeNull();
    expect(new ProfileStore(storage).profile()).toEqual({ ...SAVE, stars: 7 });
    expect(storage.backups()).toEqual([]);
  });

  it("has no profile and no problem before the first save", () => {
    const store = new ProfileStore(new FakeStorage());
    expect([store.profile(), store.problem(), store.exportText()]).toEqual([null, null, ""]);
  });

  it.each([
    ["damaged", "{broken"],
    ["newer_version", NEWER],
  ])("starts without a %s save, and leaves it as it is", (problem, text) => {
    const storage = new FakeStorage(text);
    const store = new ProfileStore(storage);
    expect([store.profile(), store.problem()]).toEqual([null, problem]);
    expect(store.update(earn)).toBeNull();
    expect([...storage.items]).toEqual([[SAVE_KEY, text]]);
    // The player can still copy it.
    expect(store.exportText()).toBe(text);
  });

  it("backs up a text that it would write differently before it saves", () => {
    // The formation cannot be picked any more, so it is about to be dropped.
    const old = JSON.stringify({
      ...SAVE,
      formation: { squad_jobs: ["mage"], abilities: [], goddess_squads: [] },
    });
    const storage = new FakeStorage(old);
    expect(new ProfileStore(storage).update(earn)).toBeNull();
    expect(storage.backups()).toEqual([old]);
  });

  it("adds to what another tab saved in the meantime", () => {
    const storage = new FakeStorage(TEXT);
    const [a, b] = [new ProfileStore(storage), new ProfileStore(storage)];
    a.update(earn);
    b.update(earn);
    expect(new ProfileStore(storage).profile()?.stars).toBe(10);
  });

  it("does not write over a text of another tab that it cannot read", () => {
    const storage = new FakeStorage(TEXT);
    const store = new ProfileStore(storage);
    storage.setItem(SAVE_KEY, NEWER);
    expect(store.update(earn)).toBe("newer_version");
    expect([...storage.items]).toEqual([[SAVE_KEY, NEWER]]);
  });

  it("puts the player's text in place, and keeps every text that was there", () => {
    const storage = new FakeStorage("{broken");
    const store = new ProfileStore(storage);
    expect(store.importText(TEXT)).toBeNull();
    expect(store.profile()).toEqual(SAVE);
    const other = writeProfile({ ...SAVE, stars: 9 });
    expect(store.importText(` ${other}\n`)).toBeNull();
    expect(storage.getItem(SAVE_KEY)).toBe(other);
    expect(storage.backups()).toEqual(["{broken", TEXT]);
  });

  it.each([
    ["damaged", "hello"],
    ["newer_version", NEWER],
  ])("refuses a %s text and changes nothing", (problem, text) => {
    const storage = new FakeStorage(TEXT);
    const store = new ProfileStore(storage);
    expect(store.importText(text)).toBe(problem);
    expect([...storage.items]).toEqual([[SAVE_KEY, TEXT]]);
    expect(store.profile()).toEqual(SAVE);
  });

  it("works without a storage, and says so", () => {
    const store = new ProfileStore(null);
    expect([store.profile(), store.problem(), store.exportText()]).toEqual([null, "storage", ""]);
    expect(store.importText(TEXT)).toBe("storage");
  });

  it("does not replace anything when the backup does not fit", () => {
    const storage = new FakeStorage("{broken");
    storage.full = true;
    expect(new ProfileStore(storage).importText(TEXT)).toBe("storage");
    expect([...storage.items]).toEqual([[SAVE_KEY, "{broken"]]);
  });

  it("keeps a run's stars in the page when a write fails, and saves them with the next", () => {
    const storage = new FakeStorage(TEXT);
    const store = new ProfileStore(storage);
    storage.full = true;
    expect(store.update(earn)).toBe("storage");
    storage.full = false;
    expect(store.update(earn)).toBeNull();
    expect(new ProfileStore(storage).profile()?.stars).toBe(10);
  });
});
