import type { Replay } from "@g-iolite/core";

/** A run the server keeps (0002 §9.4). What puts one here is decided in #210. */
export interface NewRun {
  readonly score: number;
  /** Kept as given, with the fields around it that the core does not read (0002 §4.1). */
  readonly replay: Replay;
}

export interface StoredRun extends NewRun {
  readonly userId: number;
}

/**
 * Everything the server keeps for good (0002 §9.2, §9.4). The store keeps and
 * returns values; it knows no game rules.
 */
export interface Store {
  /** Adds a user and returns the ID. How users are recognized comes with login (#209). */
  createUser(): Promise<number>;

  /**
   * The user's saved profile, or null when there is none. The store does not
   * know its form (#48), so callers check what they get, for example with
   * checkProfile() of @g-iolite/core/meta.
   */
  loadProfile(userId: number): Promise<unknown>;

  /** Saves the profile in place of the one before; of two saves, the later one stays. */
  saveProfile(userId: number, profile: object): Promise<void>;

  /** Adds a run and returns its ID. */
  addRun(userId: number, run: NewRun): Promise<number>;

  /** The run, or null when there is none. */
  loadRun(runId: number): Promise<StoredRun | null>;

  close(): Promise<void>;
}

/** Something was to be saved for a user that does not exist. */
export class UnknownUserError extends Error {
  override readonly name = "UnknownUserError";

  constructor(userId: number) {
    super(`no user ${userId}`);
  }
}

/** Refuses values that a database would round or cut without a word. */
export function checkRun(run: NewRun): void {
  for (const [name, value] of [
    ["score", run.score],
    ["rules_version", run.replay.rules_version],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`${name} is ${value}, want an integer of 0 or more`);
    }
  }
}
