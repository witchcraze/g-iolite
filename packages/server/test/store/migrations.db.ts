import type { Connection, RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openMariaDbStore } from "../../src/store/mariaDbStore.js";
import { MIGRATIONS, migrate } from "../../src/store/migrations.js";
import { connect, dropAllTables, testDatabase } from "./database.js";

const ALL_VERSIONS = MIGRATIONS.map((_, i) => i + 1);

describe("the versions of the tables", () => {
  let conn: Connection;
  beforeAll(async () => {
    conn = await connect();
  });
  beforeEach(() => dropAllTables(conn));
  afterAll(() => conn?.end());

  async function versions(): Promise<number[]> {
    const [rows] = await conn.query<RowDataPacket[]>(
      "SELECT version FROM schema_versions ORDER BY version",
    );
    return rows.map((r) => r["version"] as number);
  }

  it("makes the tables once and keeps the data when the server starts again", async () => {
    const first = await openMariaDbStore(testDatabase());
    const user = await first.createUser({ provider: "google", subject: "s" });
    await first.saveProfile(user, { stars: 3, opened: [] });
    await first.close();
    expect(await versions()).toEqual(ALL_VERSIONS);

    const second = await openMariaDbStore(testDatabase());
    expect(await second.loadProfile(user)).toEqual({ stars: 3, opened: [] });
    await second.close();
    expect(await versions()).toEqual(ALL_VERSIONS);
  });

  it("brings an older database up without losing its rows", async () => {
    await migrate(conn, MIGRATIONS.slice(0, 1));
    expect(await versions()).toEqual([1]);
    await conn.query("INSERT INTO users () VALUES ()");

    const store = await openMariaDbStore(testDatabase());
    await store.saveProfile(1, { stars: 0, opened: [] });
    await store.close();
    expect(await versions()).toEqual(ALL_VERSIONS);
  });

  it("lets servers that start together take turns", async () => {
    const stores = await Promise.all([1, 2, 3].map(() => openMariaDbStore(testDatabase())));
    await Promise.all(stores.map((s) => s.close()));
    expect(await versions()).toEqual(ALL_VERSIONS);
  });

  it("goes on after a stop between a step and the note of its version", async () => {
    await migrate(conn);
    await conn.query("DELETE FROM schema_versions WHERE version = ?", [MIGRATIONS.length]);
    await migrate(conn);
    expect(await versions()).toEqual(ALL_VERSIONS);
  });

  it("stops at a failing step, and the mended step runs on the next start", async () => {
    const other = await connect();
    try {
      await expect(migrate(conn, [...MIGRATIONS, "CREATE TABLE broken ("])).rejects.toThrow();
      expect(await versions()).toEqual(ALL_VERSIONS);
      // From another connection: the failed one must not hold the lock.
      await migrate(other, [...MIGRATIONS, "CREATE TABLE IF NOT EXISTS mended (id INT)"]);
      expect(await versions()).toEqual([...ALL_VERSIONS, MIGRATIONS.length + 1]);
    } finally {
      await other.end();
    }
  });

  it("refuses a database that a newer server has changed", async () => {
    await migrate(conn);
    await conn.query("INSERT INTO schema_versions (version) VALUES (?)", [MIGRATIONS.length + 1]);
    await expect(openMariaDbStore(testDatabase())).rejects.toThrow(/newer than this server/);
  });
});

describe("connecting", () => {
  it("does not put the password in the error", async () => {
    const password = "wrong-password-in-test";
    const error: unknown = await openMariaDbStore({ ...testDatabase(), password }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(`${(error as Error).stack} ${JSON.stringify(error)}`).not.toContain(password);
  });
});
