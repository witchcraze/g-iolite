import { ISSUERS, PROVIDER_NAMES, type ProviderConfig } from "./login/provider.js";
import type { DatabaseConfig } from "./store/mariaDbStore.js";

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  /** null when no database is set: the game is served, and nothing is saved. */
  readonly database: DatabaseConfig | null;
  /** null when no provider is set: everybody plays as a guest. */
  readonly login: LoginConfig | null;
}

export interface LoginConfig {
  readonly publicOrigin: string;
  readonly providers: readonly ProviderConfig[];
  readonly valkeyHost: string;
  /** How many proxies of our own stand in front of the server (clientAddress.ts). */
  readonly trustedProxies: number;
}

type Env = Readonly<Record<string, string | undefined>>;

/** Reads a setting that `because` makes necessary. The error names it, never its value. */
function need(env: Env, name: string, because: string): string {
  const value = env[name];
  if (!value) {
    throw new Error(`${because} is set, but ${name} is not`);
  }
  return value;
}

function readDatabaseConfig(env: Env): DatabaseConfig | null {
  const host = env["DB_HOST"];
  return host
    ? {
        host,
        database: need(env, "DB_NAME", "DB_HOST"),
        user: need(env, "DB_USER", "DB_HOST"),
        password: need(env, "DB_PASSWORD", "DB_HOST"),
      }
    : null;
}

function readPublicOrigin(raw: string): string {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  const local = url?.hostname === "localhost" || url?.hostname === "127.0.0.1";
  // Browsers take the login's cookies only over https, or on the same machine.
  if (url === null || !(url.protocol === "https:" || (url.protocol === "http:" && local))) {
    throw new Error(`PUBLIC_URL is "${raw}", want https://<host> or http://localhost:<port>`);
  }
  if (url.href !== `${url.origin}/`) {
    throw new Error(`PUBLIC_URL is "${raw}", want it without a path: ${url.origin}`);
  }
  return url.origin;
}

function readTrustedProxies(raw: string): number {
  if (!/^\d$/.test(raw)) {
    throw new Error(`TRUSTED_PROXIES is "${raw}", want how many there are, from 0 to 9`);
  }
  return Number(raw);
}

function readLoginConfig(env: Env): LoginConfig | null {
  const providers: ProviderConfig[] = [];
  for (const name of PROVIDER_NAMES) {
    const [idName, secretName] = [
      `${name.toUpperCase()}_CLIENT_ID`,
      `${name.toUpperCase()}_CLIENT_SECRET`,
    ];
    if (env[idName] || env[secretName]) {
      providers.push({
        name,
        issuer: ISSUERS[name],
        clientId: need(env, idName, secretName),
        clientSecret: need(env, secretName, idName),
      });
    }
  }
  if (providers.length === 0) {
    return null;
  }
  const because = `${providers[0]!.name.toUpperCase()}_CLIENT_ID`;
  need(env, "DB_HOST", because);
  return {
    publicOrigin: readPublicOrigin(need(env, "PUBLIC_URL", because)),
    providers,
    valkeyHost: need(env, "VALKEY_HOST", because),
    trustedProxies: readTrustedProxies(env["TRUSTED_PROXIES"] || "0"),
  };
}

/** Reads the settings from environment variables. An empty value counts as unset. */
export function readServerConfig(env: Env): ServerConfig {
  const rawPort = env["PORT"] || "8080";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port > 65535) {
    throw new Error(`PORT is "${rawPort}", want an integer from 0 to 65535`);
  }
  return {
    host: env["HOST"] || "127.0.0.1",
    port,
    database: readDatabaseConfig(env),
    login: readLoginConfig(env),
  };
}
