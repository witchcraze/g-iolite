import { createHash, randomBytes } from "node:crypto";

/** A value for a cookie that nobody can guess. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * What the server keeps instead of the token, so reading its store is not
 * enough to log in. The tokens are random, so no salt or slow hash is needed.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}
