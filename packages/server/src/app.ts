import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import type { StaticFiles } from "./staticFiles.js";

function send(
  res: ServerResponse,
  status: number,
  body: Buffer | string,
  headers: Readonly<Record<string, string>>,
): void {
  res.writeHead(status, {
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  // Node.js leaves the body out of the answer to a HEAD request.
  res.end(body);
}

function sendJson(
  res: ServerResponse,
  status: number,
  value: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  send(res, status, JSON.stringify(value), {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
}

function isRead(req: IncomingMessage): boolean {
  return req.method === "GET" || req.method === "HEAD";
}

function handleApi(req: IncomingMessage, res: ServerResponse, urlPath: string): void {
  if (urlPath !== "/api/health") {
    sendJson(res, 404, { error: "not_found" });
  } else if (!isRead(req)) {
    sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD" });
  } else {
    sendJson(res, 200, { status: "ok" });
  }
}

function handleStatic(
  req: IncomingMessage,
  res: ServerResponse,
  urlPath: string,
  files: StaticFiles,
): void {
  const file = files.get(urlPath === "/" ? "/index.html" : urlPath);
  if (file === undefined) {
    send(res, 404, "Not Found\n", { "Content-Type": "text/plain; charset=utf-8" });
  } else if (!isRead(req)) {
    send(res, 405, "Method Not Allowed\n", {
      "Content-Type": "text/plain; charset=utf-8",
      Allow: "GET, HEAD",
    });
  } else {
    send(res, 200, file.body, {
      "Content-Type": file.contentType,
      "Cache-Control": file.cacheControl,
    });
  }
}

/** Answers /api/ itself and everything else from the built client (0002 §9.5). */
export function createRequestListener(files: StaticFiles): RequestListener {
  return (req, res) => {
    const urlPath = (req.url ?? "/").split("?", 1)[0]!;
    if (urlPath === "/api" || urlPath.startsWith("/api/")) {
      handleApi(req, res, urlPath);
    } else {
      handleStatic(req, res, urlPath, files);
    }
  };
}
