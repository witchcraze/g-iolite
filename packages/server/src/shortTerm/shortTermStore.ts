/**
 * What the server keeps only for a while (0002 §9.4): login sessions, logins
 * under way, how often somebody did something, and later the runs under way. Everything here may be gone at any
 * time, so nothing that a player could not get back belongs here.
 */
export interface ShortTermStore {
  /** Keeps the value for this many seconds, in place of the one before. */
  put(key: string, value: string, seconds: number): Promise<void>;

  /** The value, kept for this many seconds from now on, or null when there is none. */
  extend(key: string, seconds: number): Promise<string | null>;

  /** The value, or null. Removes it: of several callers, only one gets it. */
  take(key: string): Promise<string | null>;

  remove(key: string): Promise<void>;

  /**
   * How many times this key was counted, this time included. The count is
   * forgotten this many seconds after the first time; later ones do not move that.
   */
  count(key: string, seconds: number): Promise<number>;

  close(): Promise<void>;
}

/** Refuses a time that would mean "gone at once" or "kept for good" somewhere. */
export function checkSeconds(seconds: number): void {
  if (!Number.isSafeInteger(seconds) || seconds < 1) {
    throw new RangeError(`cannot keep a value for ${seconds} seconds`);
  }
}
