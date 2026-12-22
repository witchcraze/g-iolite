import type { Connection, RowDataPacket } from "mysql2/promise";

/**
 * The tables, as steps from an empty database. Entry i brings the schema to
 * version i + 1. Never change or reorder an entry that is on main; add one.
 *
 * MariaDB commits every CREATE and ALTER at once, so a server that stops
 * between an entry and the note of its version runs that entry again. Each
 * entry is therefore a single statement that may run twice (IF NOT EXISTS).
 */
export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS profiles (
    user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    profile JSON NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS runs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    rules_version BIGINT UNSIGNED NOT NULL,
    score BIGINT UNSIGNED NOT NULL,
    replay JSON NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_bin`,
  // "nopad": two subjects that differ only in spaces at the end stay two users.
  `CREATE TABLE IF NOT EXISTS user_identities (
    provider VARCHAR(32) NOT NULL,
    subject VARCHAR(255) NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (provider, subject),
    FOREIGN KEY (user_id) REFERENCES users (id)
  ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_nopad_bin`,
];

const LOCK_WAIT_SECONDS = 60;

/** Brings the database to the newest version. Servers that start together take turns. */
export async function migrate(
  conn: Connection,
  migrations: readonly string[] = MIGRATIONS,
): Promise<void> {
  const [locks] = await conn.query<RowDataPacket[]>(
    "SELECT GET_LOCK(CONCAT(DATABASE(), '.schema'), ?) AS got",
    [LOCK_WAIT_SECONDS],
  );
  if (locks[0]?.["got"] !== 1) {
    throw new Error("another server is still changing the tables");
  }
  try {
    await conn.query(
      `CREATE TABLE IF NOT EXISTS schema_versions (
        version INT UNSIGNED NOT NULL PRIMARY KEY,
        applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE = InnoDB`,
    );
    const [rows] = await conn.query<RowDataPacket[]>(
      "SELECT COALESCE(MAX(version), 0) AS version FROM schema_versions",
    );
    const current = Number(rows[0]!["version"]);
    if (current > migrations.length) {
      throw new Error(
        `the database is at version ${current}, newer than this server knows (${migrations.length})`,
      );
    }
    for (let version = current + 1; version <= migrations.length; version++) {
      await conn.query(migrations[version - 1]!);
      await conn.query("INSERT INTO schema_versions (version) VALUES (?)", [version]);
    }
  } finally {
    await conn.query("SELECT RELEASE_LOCK(CONCAT(DATABASE(), '.schema'))");
  }
}
