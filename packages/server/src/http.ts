import type { IncomingMessage, ServerResponse } from "node:http";

export type Headers = Readonly<Record<string, string | readonly string[]>>;

export function send(
  res: ServerResponse,
  status: number,
  body: Buffer | string,
  headers: Headers,
): void {
  res.writeHead(status, {
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
    ...(headers as Record<string, string | string[]>),
  });
  // Node.js leaves the body out of the answer to a HEAD request.
  res.end(body);
}

export function sendJson(
  res: ServerResponse,
  status: number,
  value: unknown,
  headers: Headers = {},
): void {
  send(res, status, JSON.stringify(value), {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
}

export function isRead(req: IncomingMessage): boolean {
  return req.method === "GET" || req.method === "HEAD";
}

/** Sends the browser on. The page it reaches is not told where it came from. */
export function redirect(res: ServerResponse, location: string, headers: Headers = {}): void {
  send(res, 303, "", {
    Location: location,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    ...headers,
  });
}

/** The value of one cookie of the request, or null. */
export function readCookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) {
      return part.slice(at + 1).trim() || null;
    }
  }
  return null;
}

/**
 * A cookie as 0002 §9.3 wants it. Its name must start with "__Host-": browsers
 * then take it only from this very host, over https (or on localhost).
 */
export function cookie(name: `__Host-${string}`, value: string, seconds: number): string {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearedCookie(name: `__Host-${string}`): string {
  return cookie(name, "", 0);
}
