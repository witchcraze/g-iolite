import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { isRead, send, sendJson } from "./http.js";
import { describeError } from "./log.js";
import type { LoginApi } from "./login/loginApi.js";
import type { ProfileApi } from "./profileApi.js";
import type { StaticFiles } from "./staticFiles.js";

/** What a server with login answers besides the game. */
export interface Apis {
  readonly login: LoginApi;
  readonly profile: ProfileApi;
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  urlPath: string,
  apis: Apis | null,
): Promise<void> {
  if (urlPath === "/api/health") {
    if (isRead(req)) {
      sendJson(res, 200, { status: "ok" });
    } else {
      sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD" });
    }
  } else if (apis === null && urlPath === "/api/me" && isRead(req)) {
    sendJson(res, 200, { status: "guest", providers: [] });
  } else if (apis !== null && urlPath === "/api/profile") {
    await apis.profile.handle(req, res);
  } else if (!(await apis?.login.handle(req, res, urlPath))) {
    sendJson(res, 404, { error: "not_found" });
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

/**
 * Answers /api/ itself and everything else from the built client (0002 §9.5).
 * Without `apis`, there is nothing to log in to and everybody is a guest.
 */
export function createRequestListener(
  files: StaticFiles,
  apis: Apis | null = null,
): RequestListener {
  return (req, res) => {
    const urlPath = (req.url ?? "/").split("?", 1)[0]!;
    if (urlPath === "/api" || urlPath.startsWith("/api/")) {
      handleApi(req, res, urlPath, apis).catch((error: unknown) => {
        console.error(`${urlPath} failed: ${describeError(error)}`);
        if (!res.headersSent) {
          sendJson(res, 500, { error: "internal" });
        } else {
          res.destroy();
        }
      });
    } else {
      handleStatic(req, res, urlPath, files);
    }
  };
}
