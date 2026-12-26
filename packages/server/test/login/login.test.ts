import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { format } from "node:util";
import { defaultChart, isAvailable } from "@g-iolite/core/meta";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequestListener } from "../../src/app.js";
import { LOGIN_SECONDS, LoginApi, SESSION_SECONDS } from "../../src/login/loginApi.js";
import { describeError } from "../../src/log.js";
import type { ProviderConfig } from "../../src/login/provider.js";
import { ProfileApi } from "../../src/profileApi.js";
import { LOGIN_LIMIT, PROFILE_LIMIT } from "../../src/rateLimit.js";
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

function listenerWith(providers: readonly ProviderConfig[], trustedProxies = 0): RequestListener {
  const options = { publicOrigin: origin, providers, store, shortTerm, trustedProxies };
  const login = new LoginApi(options);
  return createRequestListener(FILES, { login, profile: new ProfileApi(login, store, shortTerm) });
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
  const listener = listenerWith([provider.config("google"), provider.config("microsoft")]);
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

describe("the saved profile", () => {
  // The first items of the chart that a player can open one after the other.
  const opened: string[] = [];
  for (const item of defaultChart()) {
    if (opened.length < 2 && isAvailable(item) && item.requires.every((r) => opened.includes(r))) {
      opened.push(item.id);
    }
  }
  const PROFILE = { schema_version: 6, stars: 7, opened, formation: null };

  const read = async (browser: Browser): Promise<unknown> => {
    const res = await browser.send(`${origin}/api/profile`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { profile: unknown }).profile;
  };
  const save = (browser: Browser, body: string, headers = {}): Promise<Response> =>
    browser.send(`${origin}/api/profile`, {
      method: "PUT",
      body,
      headers: { Origin: origin, "Content-Type": "application/json", ...headers },
    });

  it("is the same in another browser of the same user, and nobody else's", async () => {
    const browser = new Browser();
    await browser.signUp();
    expect(await read(browser)).toBeNull();
    expect((await save(browser, JSON.stringify(PROFILE))).status).toBe(200);

    const elsewhere = new Browser();
    await elsewhere.login();
    expect(PROFILE.opened).toHaveLength(2);
    expect(await read(elsewhere)).toEqual(PROFILE);

    provider.subject = "subject-2";
    const stranger = new Browser();
    await stranger.signUp();
    expect(await read(stranger)).toBeNull();
  });

  it("is only for users, and is still there after logging in again", async () => {
    const browser = new Browser();
    const guest = async (): Promise<void> => {
      expect((await browser.send(`${origin}/api/profile`)).status).toBe(401);
      expect((await save(browser, JSON.stringify(PROFILE))).status).toBe(401);
    };
    await guest();
    await browser.login();
    // The question about the age is still open.
    await guest();
    await browser.post("/api/login/confirm-age");
    await save(browser, JSON.stringify(PROFILE));
    await browser.post("/api/logout");
    await guest();
    await browser.login();
    expect(await read(browser)).toEqual(PROFILE);
  });

  it("keeps the last good profile when something else is sent", async () => {
    const browser = new Browser();
    await browser.signUp();
    await save(browser, JSON.stringify(PROFILE));
    for (const bad of [
      "",
      "{",
      "null",
      "[]",
      JSON.stringify({ ...PROFILE, stars: -1 }),
      JSON.stringify({ ...PROFILE, opened: ["no_such_item"] }),
    ]) {
      expect((await save(browser, bad)).status, bad).toBe(400);
    }
    const huge = JSON.stringify({ ...PROFILE, note: "x".repeat(1024 * 1024) });
    expect((await save(browser, huge)).status).toBe(413);
    for (const wrong of [{ Origin: "https://evil.example" }, { Origin: "" }]) {
      expect((await save(browser, JSON.stringify(PROFILE), wrong)).status).toBe(403);
    }
    expect((await browser.post("/api/profile")).status).toBe(405);
    expect(await read(browser)).toEqual(PROFILE);
  });

  it("decodes legacy stored ownership without mutating it and saves canonical v6 once", async () => {
    const browser = new Browser();
    await browser.signUp();
    const old = {
      stars: 7,
      opened: ["squads_2", "squads_3", "squads_4", "start_loot_up_1", "income_up_1"],
    };
    const expected = {
      schema_version: 6,
      stars: 1307,
      opened: old.opened.slice(0, 3),
      formation: null,
    };
    vi.spyOn(store, "loadProfile").mockResolvedValueOnce(old);
    const write = vi.spyOn(store, "saveProfile");
    expect(await read(browser)).toEqual(expected);
    expect(write).not.toHaveBeenCalled();
    for (const payload of [old, { ...old, schema_version: 5, formation: null }, expected]) {
      expect((await save(browser, JSON.stringify(payload))).status).toBe(200);
      expect(await read(browser)).toEqual(expected);
    }
    expect(write).toHaveBeenLastCalledWith(expect.any(Number), expected);
    for (const damaged of [
      { ...old, opened: [...old.opened, "income_up_1"] },
      { ...expected, opened: old.opened },
      { ...expected, schema_version: 7 },
      {
        ...expected,
        formation: {
          squad_jobs: ["warrior"],
          abilities: [{ job: "warrior", ability: "brace" }],
          goddess_squads: [],
          goddess_ids: ["iolite"],
        },
      },
    ])
      expect((await save(browser, JSON.stringify(damaged))).status).toBe(400);
    expect(await read(browser)).toEqual(expected);
  });

  it("says so when the store is down, instead of looking empty", async () => {
    const browser = new Browser();
    await browser.signUp();
    vi.spyOn(store, "loadProfile").mockRejectedValue(new Error("connection lost"));
    expect((await browser.send(`${origin}/api/profile`)).status).toBe(503);
  });
});

describe("too many tries (#261)", () => {
  const start = (headers: Record<string, string> = {}): Promise<Response> =>
    new Browser().send(`${origin}/api/login/google`, { headers });
  const started = (res: Response): boolean => res.headers.get("location") !== "/?login=failed";

  it("starts no more logins from one address until the time is over", async () => {
    const early = new Browser();
    const callback = await early.go("/api/login/google");
    for (let i = 1; i < LOGIN_LIMIT.max; i++) {
      expect(started(await start()), String(i)).toBe(true);
    }
    const put = vi.spyOn(shortTerm, "put");
    // The browser that is under way is refused as well, and keeps what it has.
    const refused = await early.send(`${origin}/api/login/google`);
    expect(refused.status).toBe(303);
    expect(started(refused)).toBe(false);
    expect(put).not.toHaveBeenCalled();

    // The game, guests, and a login already under way go on.
    expect(started(await start())).toBe(false);
    expect((await early.send(`${origin}/`)).status).toBe(200);
    expect(await new Browser().status()).toBe("guest");
    expect((await early.send(callback)).headers.get("location")).toBe("/");
    expect(await early.status()).toBe("confirm_age");

    now += LOGIN_LIMIT.seconds * 1000;
    expect(started(await start())).toBe(true);
    expect(logged).toEqual([]);
  });

  it("counts by the address that our own proxy saw, not by what the player wrote", async () => {
    server.removeAllListeners("request");
    server.on("request", listenerWith([provider.config("google")], 1));
    const count = vi.spyOn(shortTerm, "count");
    const from = (address: string, made = "192.0.2.9") =>
      start({ "X-Forwarded-For": `${made}, ${address}` });
    for (let i = 0; i < LOGIN_LIMIT.max; i++) {
      expect(started(await from("198.51.100.7", `192.0.2.${i}`))).toBe(true);
    }
    expect(started(await from("198.51.100.7"))).toBe(false);
    expect(started(await from("198.51.100.8"))).toBe(true);

    const keys = count.mock.calls.map(([key]) => key);
    expect(new Set(keys).size).toBe(2);
    expect(keys.join("\n")).not.toMatch(/198\.51|192\.0/);
    expect(logged).toEqual([]);
  });

  it("saves no more profiles of one user until the time is over, and keeps the last", async () => {
    const save = (browser: Browser, stars: number): Promise<Response> =>
      browser.send(`${origin}/api/profile`, {
        method: "PUT",
        body: JSON.stringify({ stars, opened: [] }),
        headers: { Origin: origin },
      });
    const browser = new Browser();
    await browser.signUp();
    for (let i = 1; i <= PROFILE_LIMIT.max; i++) {
      expect((await save(browser, i)).status).toBe(200);
    }
    const write = vi.spyOn(store, "saveProfile");
    const refused = await save(browser, 999);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe(String(PROFILE_LIMIT.seconds));
    expect(write).not.toHaveBeenCalled();
    const kept = await browser.send(`${origin}/api/profile`);
    expect(await kept.json()).toEqual({
      profile: { schema_version: 6, stars: PROFILE_LIMIT.max, opened: [], formation: null },
    });

    provider.subject = "subject-2";
    const other = new Browser();
    await other.signUp();
    expect((await save(other, 1)).status).toBe(200);

    now += PROFILE_LIMIT.seconds * 1000;
    expect((await save(browser, 999)).status).toBe(200);
    expect(logged).toEqual([]);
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
    for (const method of ["put", "extend", "take", "remove", "count"] as const) {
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
    server.removeAllListeners("request");
    server.on("request", listenerWith([config]));
    for (let i = 0; i < 2; i++) {
      const res = await new Browser().send(`${origin}/api/login/google`);
      expect(res.headers.get("location")).toBe("/?login=failed");
    }
    expect(logged).toHaveLength(2);
  });
});
