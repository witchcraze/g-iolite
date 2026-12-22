import type { IncomingMessage, ServerResponse } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { clientAddress } from "../clientAddress.js";
import {
  allowMethod,
  clearedCookie,
  cookie,
  isRead,
  readCookie,
  redirect,
  sendJson,
  type Headers,
} from "../http.js";
import { describeError } from "../log.js";
import { LOGIN_LIMIT, withinLimit } from "../rateLimit.js";
import type { ShortTermStore } from "../shortTerm/shortTermStore.js";
import type { Identity, Store } from "../store/store.js";
import { OidcProvider } from "./oidcProvider.js";
import type { ProviderConfig } from "./provider.js";
import { hashToken, newToken } from "./secrets.js";

/** 0002 §9.3, L3: 30 days after the last use. */
export const SESSION_SECONDS = 30 * 24 * 60 * 60;
/** 0002 §9.4: a login under way, and then the question about the age. */
export const LOGIN_SECONDS = 10 * 60;

const SESSION_COOKIE = "__Host-session";
const LOGIN_COOKIE = "__Host-login";
const AGE_COOKIE = "__Host-age";

/** Where a login that did not work leads. The page says so and goes on as a guest. */
const FAILED_PAGE = "/?login=failed";

/**
 * What the page shows: "confirm_age" is a login that worked, of somebody who
 * has no user yet and has to answer the question about the age first.
 */
export type LoginStatus = "guest" | "confirm_age" | "member";

export interface LoginOptions {
  /** The origin that players see, such as "https://example.com". */
  readonly publicOrigin: string;
  readonly providers: readonly ProviderConfig[];
  readonly store: Store;
  readonly shortTerm: ShortTermStore;
  /** How many proxies of our own stand in front of the server (clientAddress). */
  readonly trustedProxies: number;
}

interface PendingLogin {
  readonly provider: string;
  readonly codeVerifier: string;
  /** Hash of the cookie of the browser that started the login. */
  readonly browser: string;
}

/** Login, logout, and who is logged in (0002 §9.3). */
export class LoginApi {
  private readonly providers: ReadonlyMap<string, OidcProvider>;
  /**
   * Addresses are counted under a hash with this key, which only this process
   * knows, so that nobody who reads the short-term store finds an address there.
   */
  private readonly addressKey = randomBytes(32);

  constructor(private readonly options: LoginOptions) {
    this.providers = new Map(options.providers.map((p) => [p.name, new OidcProvider(p)]));
  }

  /** Answers the request, or returns false when the path is not about login. */
  async handle(req: IncomingMessage, res: ServerResponse, urlPath: string): Promise<boolean> {
    switch (urlPath) {
      case "/api/me":
        if (allowMethod(res, isRead(req), "GET, HEAD")) {
          await this.me(req, res);
        }
        return true;
      case "/api/login/confirm-age":
        await this.change(req, res, "login", () => this.confirmAge(req, res));
        return true;
      case "/api/login/decline-age":
        await this.change(req, res, "login", () => this.declineAge(req, res));
        return true;
      case "/api/logout":
        await this.change(req, res, "logout", () => this.logout(req, res));
        return true;
    }
    const [, name = "", callback] = /^\/api\/login\/([a-z]+)(\/callback)?$/.exec(urlPath) ?? [];
    const provider = this.providers.get(name);
    if (provider === undefined) {
      return false;
    }
    if (allowMethod(res, req.method === "GET", "GET")) {
      try {
        await (callback === undefined
          ? this.start(req, res, name, provider)
          : this.finish(req, res, name, provider));
      } catch (error) {
        console.error(`login with ${name} failed: ${describeError(error)}`);
        redirect(res, FAILED_PAGE, { "Set-Cookie": clearedCookie(LOGIN_COOKIE) });
      }
    }
    return true;
  }

  private async start(
    req: IncomingMessage,
    res: ServerResponse,
    name: string,
    provider: OidcProvider,
  ): Promise<void> {
    const address = clientAddress(req, this.options.trustedProxies);
    const who = createHmac("sha256", this.addressKey).update(address).digest("base64url");
    if (!(await withinLimit(this.options.shortTerm, LOGIN_LIMIT, who))) {
      // Not in the log, which would grow with every try. A login that this
      // browser has under way stays as it is.
      redirect(res, FAILED_PAGE);
      return;
    }
    const { url, state, codeVerifier } = await provider.start(this.callbackUrl(name));
    const browser = newToken();
    const pending: PendingLogin = { provider: name, codeVerifier, browser: hashToken(browser) };
    await this.options.shortTerm.put(
      `login:${hashToken(state)}`,
      JSON.stringify(pending),
      LOGIN_SECONDS,
    );
    redirect(res, url, { "Set-Cookie": cookie(LOGIN_COOKIE, browser, LOGIN_SECONDS) });
  }

  private async finish(
    req: IncomingMessage,
    res: ServerResponse,
    name: string,
    provider: OidcProvider,
  ): Promise<void> {
    const { store, shortTerm } = this.options;
    const callback = new URL(this.callbackUrl(name));
    callback.search = /\?.*$/.exec(req.url!)?.[0] ?? "";

    const state = callback.searchParams.get("state") ?? "";
    const kept = await shortTerm.take(`login:${hashToken(state)}`);
    const browser = readCookie(req, LOGIN_COOKIE);
    const pending = kept === null ? null : (JSON.parse(kept) as PendingLogin);
    if (
      pending === null ||
      pending.provider !== name ||
      browser === null ||
      pending.browser !== hashToken(browser)
    ) {
      console.error(`login with ${name} refused: not a login that this browser has under way`);
      redirect(res, FAILED_PAGE, { "Set-Cookie": clearedCookie(LOGIN_COOKIE) });
      return;
    }

    const subject = await provider.finish(callback, { state, codeVerifier: pending.codeVerifier });
    const identity: Identity = { provider: name, subject };
    const userId = await store.findUser(identity);
    let next: string;
    if (userId === null) {
      const token = newToken();
      await shortTerm.put(`age:${hashToken(token)}`, JSON.stringify(identity), LOGIN_SECONDS);
      next = cookie(AGE_COOKIE, token, LOGIN_SECONDS);
    } else {
      next = await this.openSession(req, userId);
    }
    redirect(res, "/", { "Set-Cookie": [clearedCookie(LOGIN_COOKIE), next] });
  }

  private async me(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let status: LoginStatus = "guest";
    let headers: Headers = {};
    try {
      const session = readCookie(req, SESSION_COOKIE);
      const age = readCookie(req, AGE_COOKIE);
      if (session !== null && (await this.userOf(req)) !== null) {
        status = "member";
        // The cookie's 30 days start anew together with the session's.
        headers = { "Set-Cookie": cookie(SESSION_COOKIE, session, SESSION_SECONDS) };
      } else if (
        age !== null &&
        (await this.options.shortTerm.extend(`age:${hashToken(age)}`, LOGIN_SECONDS)) !== null
      ) {
        status = "confirm_age";
      }
    } catch (error) {
      // Without the short-term store nobody can be recognized; the game goes on (0002 §9.4).
      console.error(`cannot tell who is logged in: ${describeError(error)}`);
    }
    sendJson(res, 200, { status, providers: [...this.providers.keys()] }, headers);
  }

  /** The user of the request's session, whose time starts anew, or null. */
  async userOf(req: IncomingMessage): Promise<number | null> {
    const token = readCookie(req, SESSION_COOKIE);
    if (token === null) {
      return null;
    }
    const kept = await this.options.shortTerm.extend(
      `session:${hashToken(token)}`,
      SESSION_SECONDS,
    );
    return kept === null ? null : Number(kept);
  }

  /** "Yes, 13 or older": only now is anything kept for good (0002 §9.3, L4). */
  private async confirmAge(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const kept = await this.takeAge(req);
    if (kept === null) {
      sendJson(res, 409, { error: "no_login" }, { "Set-Cookie": clearedCookie(AGE_COOKIE) });
      return;
    }
    const userId = await this.options.store.createUser(JSON.parse(kept) as Identity);
    const session = await this.openSession(req, userId);
    sendJson(
      res,
      200,
      { status: "member" satisfies LoginStatus },
      { "Set-Cookie": [clearedCookie(AGE_COOKIE), session] },
    );
  }

  private async declineAge(req: IncomingMessage, res: ServerResponse): Promise<void> {
    await this.takeAge(req);
    sendJson(
      res,
      200,
      { status: "guest" satisfies LoginStatus },
      { "Set-Cookie": clearedCookie(AGE_COOKIE) },
    );
  }

  private async takeAge(req: IncomingMessage): Promise<string | null> {
    const token = readCookie(req, AGE_COOKIE);
    return token === null ? null : this.options.shortTerm.take(`age:${hashToken(token)}`);
  }

  private async logout(req: IncomingMessage, res: ServerResponse): Promise<void> {
    await this.closeSession(req);
    sendJson(
      res,
      200,
      { status: "guest" satisfies LoginStatus },
      { "Set-Cookie": clearedCookie(SESSION_COOKIE) },
    );
  }

  /** Starts a session in place of the browser's old one, and returns its cookie. */
  private async openSession(req: IncomingMessage, userId: number): Promise<string> {
    await this.closeSession(req);
    const token = newToken();
    await this.options.shortTerm.put(
      `session:${hashToken(token)}`,
      String(userId),
      SESSION_SECONDS,
    );
    return cookie(SESSION_COOKIE, token, SESSION_SECONDS);
  }

  private async closeSession(req: IncomingMessage): Promise<void> {
    const token = readCookie(req, SESSION_COOKIE);
    if (token !== null) {
      await this.options.shortTerm.remove(`session:${hashToken(token)}`);
    }
  }

  /** Runs a request that changes something: only as a POST from our own page. */
  private async change(
    req: IncomingMessage,
    res: ServerResponse,
    what: string,
    run: () => Promise<void>,
  ): Promise<void> {
    if (!allowMethod(res, req.method === "POST", "POST")) {
      return;
    }
    if (!this.isFromOwnPage(req)) {
      sendJson(res, 403, { error: "wrong_origin" });
      return;
    }
    try {
      await run();
    } catch (error) {
      console.error(`${what} failed: ${describeError(error)}`);
      sendJson(res, 503, { error: "unavailable" });
    }
  }

  /**
   * Whether our own page sent a request that changes something. Browsers send
   * Origin with every one of those, and pages cannot forge it.
   */
  isFromOwnPage(req: IncomingMessage): boolean {
    return req.headers.origin === this.options.publicOrigin;
  }

  private callbackUrl(name: string): string {
    return `${this.options.publicOrigin}/api/login/${name}/callback`;
  }
}
