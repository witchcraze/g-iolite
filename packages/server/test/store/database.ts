import { createConnection, type Connection, type RowDataPacket } from "mysql2/promise";
import { readServerConfig } from "../../src/config.js";
import type { DatabaseConfig } from "../../src/store/mariaDbStore.js";

/** The database of the db-test service. Fails, rather than skips, when it is not set. */
export function testDatabase(): DatabaseConfig {
  const { database } = readServerConfig(process.env);
  if (database === null || !database.database.endsWith("_test")) {
    throw new Error("run these tests with `docker compose run --rm db-test`; they empty DB_NAME");
  }
  return database;
}

export function connect(): Promise<Connection> {
  return createConnection(testDatabase());
}

export async function dropAllTables(conn: Connection): Promise<void> {
  const [tables] = await conn.query<RowDataPacket[]>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()",
  );
  await conn.query("SET FOREIGN_KEY_CHECKS = 0");
  for (const { name } of tables) {
    await conn.query("DROP TABLE ??", [name]);
  }
  await conn.query("SET FOREIGN_KEY_CHECKS = 1");
}
