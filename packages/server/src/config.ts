import type { DatabaseConfig } from "./store/mariaDbStore.js";

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  /** null when no database is set: the game is served, and nothing is saved. */
  readonly database: DatabaseConfig | null;
}

type Env = Readonly<Record<string, string | undefined>>;

function readDatabaseConfig(env: Env): DatabaseConfig | null {
  const host = env["DB_HOST"];
  if (!host) {
    return null;
  }
  const need = (name: string): string => {
    const value = env[name];
    if (!value) {
      throw new Error(`DB_HOST is set, but ${name} is not`);
    }
    return value;
  };
  return {
    host,
    database: need("DB_NAME"),
    user: need("DB_USER"),
    password: need("DB_PASSWORD"),
  };
}

/** Reads the settings from environment variables. An empty value counts as unset. */
export function readServerConfig(env: Env): ServerConfig {
  const rawPort = env["PORT"] || "8080";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port > 65535) {
    throw new Error(`PORT is "${rawPort}", want an integer from 0 to 65535`);
  }
  return { host: env["HOST"] || "127.0.0.1", port, database: readDatabaseConfig(env) };
}
