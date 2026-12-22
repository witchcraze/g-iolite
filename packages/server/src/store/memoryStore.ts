import type { Replay } from "@g-iolite/core";
import { UnknownUserError, checkRun, type NewRun, type Store, type StoredRun } from "./store.js";

/**
 * A store for tests: everything is gone when it is. Keeps JSON text, so values
 * come back as they would from the database and never share objects.
 */
export class MemoryStore implements Store {
  private users = 0;
  private readonly profiles = new Map<number, string>();
  private readonly runs: {
    readonly userId: number;
    readonly score: number;
    readonly replay: string;
  }[] = [];

  async createUser(): Promise<number> {
    this.users++;
    return this.users;
  }

  async loadProfile(userId: number): Promise<unknown> {
    const json = this.profiles.get(userId);
    return json === undefined ? null : (JSON.parse(json) as unknown);
  }

  async saveProfile(userId: number, profile: object): Promise<void> {
    this.checkUser(userId);
    this.profiles.set(userId, JSON.stringify(profile));
  }

  async addRun(userId: number, run: NewRun): Promise<number> {
    checkRun(run);
    this.checkUser(userId);
    return this.runs.push({ userId, score: run.score, replay: JSON.stringify(run.replay) });
  }

  async loadRun(runId: number): Promise<StoredRun | null> {
    const run = this.runs[runId - 1];
    return run === undefined ? null : { ...run, replay: JSON.parse(run.replay) as Replay };
  }

  async close(): Promise<void> {}

  private checkUser(userId: number): void {
    if (!Number.isInteger(userId) || userId < 1 || userId > this.users) {
      throw new UnknownUserError(userId);
    }
  }
}
