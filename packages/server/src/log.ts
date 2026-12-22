/**
 * What may be said about an error in the log: its kind, and short codes such as
 * "ECONNREFUSED" or "invalid_client", its own or its cause's. Never a message:
 * those of the login library and the database can hold tokens and subjects (#209).
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) {
    return "unknown error";
  }
  const { code, error: oauthError } = error as { code?: unknown; error?: unknown };
  const causeCode = (error.cause as { code?: unknown } | null | undefined)?.code;
  const codes = [code, oauthError, causeCode].filter(
    (c): c is string => typeof c === "string" && /^[A-Za-z_]{1,64}\d?$/.test(c),
  );
  return [error.name, ...new Set(codes)].join(" ");
}
