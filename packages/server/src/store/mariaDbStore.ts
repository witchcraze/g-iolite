import type { Replay } from "@g-iolite/core";
import { createPool, type Pool, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { migrate } from "./migrations.js";
import { UnknownUserError, checkRun, type NewRun, type Store, type StoredRun } from "./store.js";

export interface DatabaseConfig {
  readonly host: string;
  readonly database: string;
  readonly user: string;
  readonly password: string;
}

/** MariaDB's error for a row that points to a missing row of another table. */
const NO_REFERENCED_ROW = "ER_NO_REFERENCED_ROW_2";

function unknownUserOr(error: unknown, userId: number): unknown {
  return error instanceof Error && "code" in error && error.code === NO_REFERENCED_ROW
    ? new UnknownUserError(userId)
    : error;
}

class MariaDbStore implements Store {
  constructor(private readonly pool: Pool) {}

  async createUser(): Promise<number> {
    const [res] = await this.pool.execute<ResultSetHeader>("INSERT INTO users () VALUES ()");
    return res.insertId;
  }

  async loadProfile(userId: number): Promise<unknown> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT profile FROM profiles WHERE user_id = ?",
      [userId],
    );
    const row = rows[0];
    return row === undefined ? null : (JSON.parse(row["profile"] as string) as unknown);
  }

  async saveProfile(userId: number, profile: object): Promise<void> {
    try {
      await this.pool.execute(
        `INSERT INTO profiles (user_id, profile) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE profile = VALUES(profile)`,
        [userId, JSON.stringify(profile)],
      );
    } catch (error) {
      throw unknownUserOr(error, userId);
    }
  }

  async addRun(userId: number, run: NewRun): Promise<number> {
    checkRun(run);
    try {
      const [res] = await this.pool.execute<ResultSetHeader>(
        "INSERT INTO runs (user_id, rules_version, score, replay) VALUES (?, ?, ?, ?)",
        [userId, run.replay.rules_version, run.score, JSON.stringify(run.replay)],
      );
      return res.insertId;
    } catch (error) {
      throw unknownUserOr(error, userId);
    }
  }

  async loadRun(runId: number): Promise<StoredRun | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT user_id, score, replay FROM runs WHERE id = ?",
      [runId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          userId: row["user_id"] as number,
          score: row["score"] as number,
          replay: JSON.parse(row["replay"] as string) as Replay,
        };
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

/** Connects, and brings the tables to the newest version before the first use. */
export async function openMariaDbStore(config: DatabaseConfig): Promise<Store> {
  // jsonStrings: this file parses JSON itself, whatever the driver makes of MariaDB's JSON type.
  const pool = createPool({ ...config, charset: "utf8mb4", jsonStrings: true });
  try {
    const conn = await pool.getConnection();
    try {
      await migrate(conn);
    } finally {
      conn.release();
    }
  } catch (error) {
    await pool.end();
    throw error;
  }
  return new MariaDbStore(pool);
}
