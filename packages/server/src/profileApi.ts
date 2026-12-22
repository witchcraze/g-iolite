import type { IncomingMessage, ServerResponse } from "node:http";
import { checkProfile } from "@g-iolite/core/meta";
import { allowMethod, isRead, readBody, sendJson } from "./http.js";
import { describeError } from "./log.js";
import type { LoginApi } from "./login/loginApi.js";
import { PROFILE_LIMIT, withinLimit } from "./rateLimit.js";
import type { ShortTermStore } from "./shortTerm/shortTermStore.js";
import type { Store } from "./store/store.js";

/** Far more than a profile needs; the whole chart opened is a few KiB. */
const MAX_PROFILE_BYTES = 64 * 1024;

/**
 * The saved profile of whoever is logged in: GET and PUT /api/profile. The
 * browser works the profile out, and the server keeps what it gets as long as
 * it is a whole profile (0002 §9.4, D1).
 */
export class ProfileApi {
  constructor(
    private readonly login: LoginApi,
    private readonly store: Store,
    private readonly shortTerm: ShortTermStore,
  ) {}

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reading = isRead(req);
    if (!allowMethod(res, reading || req.method === "PUT", "GET, HEAD, PUT")) {
      return;
    }
    if (!reading && !this.login.isFromOwnPage(req)) {
      sendJson(res, 403, { error: "wrong_origin" });
      return;
    }
    try {
      const userId = await this.login.userOf(req);
      if (userId === null) {
        sendJson(res, 401, { error: "not_logged_in" });
      } else if (reading) {
        // null: nothing saved yet, so the browser may bring its own (#209).
        sendJson(res, 200, { profile: await this.store.loadProfile(userId) });
      } else {
        await this.save(req, res, userId);
      }
    } catch (error) {
      console.error(`profile failed: ${describeError(error)}`);
      sendJson(res, 503, { error: "unavailable" });
    }
  }

  private async save(req: IncomingMessage, res: ServerResponse, userId: number): Promise<void> {
    if (!(await withinLimit(this.shortTerm, PROFILE_LIMIT, String(userId)))) {
      const headers = { "Retry-After": String(PROFILE_LIMIT.seconds) };
      sendJson(res, 429, { error: "too_many" }, headers);
      return;
    }
    const body = await readBody(req, MAX_PROFILE_BYTES);
    if (body === null) {
      // The rest of the body is still coming; do not wait for it.
      sendJson(res, 413, { error: "too_large" }, { Connection: "close" });
      return;
    }
    const profile = parseJson(body);
    if (checkProfile(profile).length > 0) {
      sendJson(res, 400, { error: "bad_profile" });
      return;
    }
    await this.store.saveProfile(userId, profile as object);
    sendJson(res, 200, { saved: true });
  }
}

/** The value, or undefined, which is no profile either. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
