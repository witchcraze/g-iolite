export interface ServerConfig {
  readonly host: string;
  readonly port: number;
}

/** Reads the settings from environment variables. An empty value counts as unset. */
export function readServerConfig(env: Readonly<Record<string, string | undefined>>): ServerConfig {
  const rawPort = env["PORT"] || "8080";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port > 65535) {
    throw new Error(`PORT is "${rawPort}", want an integer from 0 to 65535`);
  }
  return { host: env["HOST"] || "127.0.0.1", port };
}
