import { checkSeconds, type ShortTermStore } from "./shortTermStore.js";

/** A short-term store for tests. They may bring their own clock (in milliseconds). */
export class MemoryShortTermStore implements ShortTermStore {
  private readonly entries = new Map<string, { readonly value: string; readonly until: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  async put(key: string, value: string, seconds: number): Promise<void> {
    checkSeconds(seconds);
    this.entries.set(key, { value, until: this.now() + seconds * 1000 });
  }

  async extend(key: string, seconds: number): Promise<string | null> {
    checkSeconds(seconds);
    const value = this.read(key);
    if (value !== null) {
      this.entries.set(key, { value, until: this.now() + seconds * 1000 });
    }
    return value;
  }

  async take(key: string): Promise<string | null> {
    const value = this.read(key);
    this.entries.delete(key);
    return value;
  }

  async remove(key: string): Promise<void> {
    this.entries.delete(key);
  }

  async close(): Promise<void> {}

  private read(key: string): string | null {
    const entry = this.entries.get(key);
    return entry === undefined || entry.until <= this.now() ? null : entry.value;
  }
}
