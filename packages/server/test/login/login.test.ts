import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { format } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequestListener } from "../../src/app.js";
import { LOGIN_SECONDS, LoginApi, SESSION_SECONDS } from "../../src/login/loginApi.js";
import { describeError } from "../../src/log.js";
import { MemoryShortTermStore } from "../../src/shortTerm/memoryShortTermStore.js";
import type { StaticFiles } from "../../src/staticFiles.js";
import { MemoryStore } from "../../src/store/memoryStore.js";
import { startFakeProvider, type FakeProvider } from "./fakeProvider.js";

const FILES: StaticFiles = new Map([
  [
    "/index.html",
    { body: Buffer.from("page"), contentType: "text/html", cacheControl: "no-cache" },
  ],
]);

let provider: FakeProvider;
let store: MemoryStore;
let shortTerm: MemoryShortTermStore;
let now: number;
let server: Server;
let origin: string;
let logged: string[];
/** Every cookie value that any browser of the test was given. */
let cookieValues: string[];

/** As much of a browser as login needs: it keeps cookies and follows nothing by itself. */
class Browser {
  readonly cookies = new Map<string, string>();

  async send(url: string, init: RequestInit = {}): Promise<Response> {
    const own = url.startsWith(origin);
    const headers = new Headers(init.headers);
    if (own && this.cookies.size > 0) {
      headers.set("Cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    }
    const res = await fetch(url, { ...init, headers, redirect: "manual" });
    for (const line of res.headers.getSetCookie()) {
      const [, name, value, attributes] = /^([^=]+)=([^;]*); (.*)$/.exec(line)!;
      expect(attributes).toMatch(/^Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/);
      if (attributes!.includes("Max-Age=0;")) {
        this.cookies.delete(name!);
      } else {
        this.cookies.set(name!, value!);
        cookieValues.push(value!);
      }
    }
    return res;
  }

  /** Follows one redirect target after another, and returns the last one. */
  async go(path: string, name = "google"): Promise<string> {
    const start = await this.send(`${origin}${path}`);
    const back = await this.send(start.headers.get("location")!);
    const callback = back.headers.get("location")!;
    expect(callback).toContain(`${origin}/api/login/${name}/callback?`);
    return callback;
  }

  /** The whole way to the provider and back. Returns where the browser lands. */
  async login(name = "google"): Promise<string | null> {
    const res = await this.send(await this.go(`/api/login/${name}`, name));
    expect(res.status).toBe(303);
    return res.headers.get("location");
  }

  async status(): Promise<string> {
    const res = await this.send(`${origin}/api/me`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { status: string }).status;
  }

  post(path: string, headers: Record<string, string> = { Origin: origin }): Promise<Response> {
    return this.send(`${origin}${path}`, { method: "POST", headers });
  }

  async signUp(name = "google"): Promise<void> {
    expect(await this.login(name)).toBe("/");
    expect((await this.post("/api/login/confirm-age")).status).toBe(200);
    expect(await this.status()).toBe("member");
  }
}

beforeAll(async () => {
  provider = await startFakeProvider();
});
afterAll(() => provider.close());

beforeEach(async () => {
  provider.subject = "subject-1";
  provider.fault = "none";
  now = 1_000_000;
  cookieValues = [];
  logged = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void logged.push(format(...args)));
  }
  store = new MemoryStore();
  shortTerm = new MemoryShortTermStore(() => now);
  server = createServer((req, res) => listener(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const listener = createRequestListener(
    FILES,
    new LoginApi({
      publicOrigin: origin,
      providers: [provider.config("google"), provider.config("microsoft")],
      store,
      shortTerm,
    }),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
  // Whatever a test did, no secret may be in the log (#209).
  for (const secret of [...provider.secrets, ...cookieValues]) {
    expect(logged.join("\n")).not.toContain(secret);
  }
});

const google = (subject: string) => ({ provider: "google", subject });

describe("logging in", () => {
  it("asks a new user about the age once, and keeps nothing for good before the yes", async () => {
    const browser = new Browser();
    expect(await browser.status()).toBe("guest");

    expect(await browser.login()).toBe("/");
    expect(await browser.status()).toBe("confirm_age");
    expect(await store.findUser(google("subject-1"))).toBeNull();

    const res = await browser.post("/api/login/confirm-age");
    expect(await res.json()).toEqual({ status: "member" });
    expect(await browser.status()).toBe("member");
    expect(await store.findUser(google("subject-1"))).toBe(1);

    // The same person elsewhere is the same user, and is not asked again.
    const other = new Browser();
    await other.login();
    expect(await other.status()).toBe("member");
  });

  it("stays a guest after a no, and nothing is left to say yes to", async () => {
    const browser = new Browser();
    await browser.login();
    const age = browser.cookies.get("__Host-age")!;
    expect((await browser.post("/api/login/decline-age")).status).toBe(200);
    expect(await browser.status()).toBe("guest");

    browser.cookies.set("__Host-age", age);
    expect((await browser.post("/api/login/confirm-age")).status).toBe(409);
    expect(await store.findUser(google("subject-1"))).toBeNull();
  });

  it("forgets an unanswered question after its time", async () => {
    const browser = new Browser();
    await browser.login();
    now += LOGIN_SECONDS * 1000 + 1;
    expect(await browser.status()).toBe("guest");
    expect((await browser.post("/api/login/confirm-age")).status).toBe(409);
  });

  it("keeps the two providers apart, even for the same subject", async () => {
    await new Browser().signUp("google");
    await new Browser().signUp("microsoft");
    expect(await store.findUser(google("subject-1"))).toBe(1);
    expect(await store.findUser({ provider: "microsoft", subject: "subject-1" })).toBe(2);
  });

  it("offers the providers that are set up, and knows no others", async () => {
    const res = await fetch(`${origin}/api/me`);
    expect(await res.json()).toEqual({ status: "guest", providers: ["google", "microsoft"] });
    expect(res.headers.get("cache-control")).toBe("no-store");
    for (const path of ["/api/login", "/api/login/", "/api/login/other", "/api/login/google/x"]) {
      expect((await fetch(`${origin}${path}`)).status, path).toBe(404);
    }
  });
});

describe("a login that is not right", () => {
  const FAILED = "/?login=failed";

  async function expectRefused(browser: Browser, callback: string): Promise<void> {
    const res = await browser.send(callback);
    expect(res.headers.get("location")).toBe(FAILED);
    expect(await browser.status()).toBe("guest");
    expect(await store.findUser(google("subject-1"))).toBeNull();
    expect(logged).not.toEqual([]);
  }

  it("is refused with a wrong or missing state", async () => {
    for (const change of [
      (url: URL) => url.searchParams.set("state", "made-up"),
      (url: URL) => url.searchParams.delete("state"),
      (url: URL) => (url.search = ""),
    ]) {
      const browser = new Browser();
      const callback = new URL(await browser.go("/api/login/google"));
      change(callback);
      await expectRefused(browser, callback.href);
    }
  });

  it("is refused in a browser that did not start it", async () => {
    const callback = await new Browser().go("/api/login/google");
    await expectRefused(new Browser(), callback);

    // Nor does it help that the other browser has a login of its own under way.
    const other = new Browser();
    await other.go("/api/login/google");
    await expectRefused(other, await new Browser().go("/api/login/google"));
  });

  it("is refused the second time", async () => {
    const browser = new Browser();
    const callback = await browser.go("/api/login/google");
    const cookies = new Map(browser.cookies);
    expect((await browser.send(callback)).headers.get("location")).toBe("/");

    const again = new Browser();
    cookies.forEach((value, name) => again.cookies.set(name, value));
    await expectRefused(again, callback);
  });

  it("is refused after its time, and at the other provider", async () => {
    const late = new Browser();
    const callback = await late.go("/api/login/google");
    now += LOGIN_SECONDS * 1000 + 1;
    await expectRefused(late, callback);

    const mixed = new Browser();
    const toGoogle = await mixed.go("/api/login/google");
    await expectRefused(mixed, toGoogle.replace("/google/", "/microsoft/"));
    expect(logged.at(-1)).toContain("not a login that this browser has under way");
  });

  it("is refused with a code from another login (PKCE)", async () => {
    const stolen = new URL(await new Browser().go("/api/login/google"));
    const browser = new Browser();
    const callback = new URL(await browser.go("/api/login/google"));
    callback.searchParams.set("code", stolen.searchParams.get("code")!);
    await expectRefused(browser, callback.href);
    expect(logged.join()).toContain("invalid_grant");
  });

  it("is refused when the provider says no", async () => {
    const browser = new Browser();
    const callback = new URL(await browser.go("/api/login/google"));
    callback.searchParams.delete("code");
    callback.searchParams.set("error", "access_denied");
    await expectRefused(browser, callback.href);
  });

  it.each(["signature", "issuer", "audience", "expired"] as const)(
    "is refused with a bad ID token: %s",
    async (fault) => {
      const browser = new Browser();
      const callback = await browser.go("/api/login/google");
      provider.fault = fault;
      await expectRefused(browser, callback);
    },
  );
});

describe("a session", () => {
  it("ends on the server at logout, not only in the browser", async () => {
    const browser = new Browser();
    await browser.signUp();
    const session = browser.cookies.get("__Host-session")!;
    expect((await browser.post("/api/logout")).status).toBe(200);
    expect(await browser.status()).toBe("guest");

    browser.cookies.set("__Host-session", session);
    expect(await browser.status()).toBe("guest");
  });

  it("lasts 30 days from the last use", async () => {
    const browser = new Browser();
    await browser.signUp();
    for (let i = 0; i < 3; i++) {
      now += (SESSION_SECONDS - 1) * 1000;
      expect(await browser.status()).toBe("member");
    }
    now += SESSION_SECONDS * 1000;
    expect(await browser.status()).toBe("guest");
    expect((await browser.send(`${origin}/`)).status).toBe(200);
  });

  it("is replaced by the next login in the same browser", async () => {
    const browser = new Browser();
    await browser.signUp();
    const old = new Browser();
    old.cookies.set("__Host-session", browser.cookies.get("__Host-session")!);
    await browser.login();
    expect(await browser.status()).toBe("member");
    expect(await old.status()).toBe("guest");
  });

  it("does not take a made-up token", async () => {
    const browser = new Browser();
    for (const value of ["", "x", "1", "__proto__"]) {
      browser.cookies.set("__Host-session", value);
      expect(await browser.status()).toBe("guest");
    }
  });

  it("is kept without anything that would let a reader of the store log in", async () => {
    const put = vi.spyOn(shortTerm, "put");
    await new Browser().signUp();
    const kept = JSON.stringify(put.mock.calls);
    expect(put).toHaveBeenCalledTimes(3);
    for (const value of cookieValues) {
      expect(kept).not.toContain(value);
    }
  });
});

describe("requests that change something", () => {
  const PATHS = ["/api/login/confirm-age", "/api/login/decline-age", "/api/logout"];

  it("work only as a POST from our own page", async () => {
    const browser = new Browser();
    await browser.signUp();
    for (const path of PATHS) {
      expect((await browser.send(`${origin}${path}`)).status).toBe(405);
      expect((await browser.post(path, {})).status).toBe(403);
      expect((await browser.post(path, { Origin: "https://evil.example" })).status).toBe(403);
    }
    expect(await browser.status()).toBe("member");
  });
});

describe("the log", () => {
  it("names the kind of an error, not what it says", () => {
    const secret = "eyJhbGciOiJSUzI1NiJ9.e30.c2ln";
    const cause = { body: { id_token: secret }, code: "ENOTFOUND" };
    const error = Object.assign(new Error(`bad token ${secret}`, { cause }), {
      code: "ER_DUP_ENTRY",
    });
    expect(describeError(error)).toBe("Error ER_DUP_ENTRY ENOTFOUND");
    expect(describeError(Object.assign(error, { code: secret, error: "invalid_client" }))).toBe(
      "Error invalid_client ENOTFOUND",
    );
    expect(describeError(Object.assign(error, { code: "ENOTFOUND", error: "" }))).toBe(
      "Error ENOTFOUND",
    );
    expect(describeError(secret)).toBe("unknown error");
  });
});

describe("when something is down", () => {
  it("serves the game to guests without the short-term store", async () => {
    const browser = new Browser();
    await browser.signUp();
    for (const method of ["put", "extend", "take", "remove"] as const) {
      vi.spyOn(shortTerm, method).mockRejectedValue(new Error("connection lost"));
    }
    expect((await browser.send(`${origin}/`)).status).toBe(200);
    expect(await browser.status()).toBe("guest");
    const start = await browser.send(`${origin}/api/login/google`);
    expect(start.headers.get("location")).toBe("/?login=failed");
    expect((await browser.post("/api/logout")).status).toBe(503);
  });

  it("sends the player back when the provider cannot be reached, and tries anew later", async () => {
    const gone = await startFakeProvider();
    const config = gone.config("google");
    await gone.close();
    const api = new LoginApi({ publicOrigin: origin, providers: [config], store, shortTerm });
    server.removeAllListeners("request");
    server.on("request", createRequestListener(FILES, api));
    for (let i = 0; i < 2; i++) {
      const res = await new Browser().send(`${origin}/api/login/google`);
      expect(res.headers.get("location")).toBe("/?login=failed");
    }
    expect(logged).toHaveLength(2);
  });
});
