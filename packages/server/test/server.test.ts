import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import {
  createServer,
  request,
  type IncomingHttpHeaders,
  type RequestOptions,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequestListener } from "../src/app.js";
import { readServerConfig } from "../src/config.js";
import { loadStaticFiles } from "../src/staticFiles.js";

interface Answer {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

let root: string;
let server: Server;

/** Sends the path as written; fetch() would tidy up "..". */
function ask(urlPath: string, options: RequestOptions = {}): Promise<Answer> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: urlPath, ...options }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "g-iolite-server-"));
  const app = path.join(root, "app");
  mkdirSync(path.join(app, "assets"), { recursive: true });
  writeFileSync(path.join(app, "index.html"), "<title>ギルド</title>");
  writeFileSync(path.join(app, "assets", "index-abc123.js"), "export {};");
  writeFileSync(path.join(app, "assets", "data.unknown"), "x");
  writeFileSync(path.join(root, "secret.txt"), "secret");
  symlinkSync(path.join(root, "secret.txt"), path.join(app, "link.txt"));
  server = createServer(createRequestListener(loadStaticFiles(app)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

describe("static files", () => {
  it("serves index.html at / and ignores the query", async () => {
    for (const urlPath of ["/", "/index.html", "/?seed=1&setup=first_state"]) {
      const res = await ask(urlPath);
      expect(res.status).toBe(200);
      expect(res.body).toBe("<title>ギルド</title>");
      expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(res.headers["cache-control"]).toBe("no-cache");
    }
  });

  it("serves the hashed assets as scripts that browsers may keep", async () => {
    const res = await ask("/assets/index-abc123.js");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(res.headers["cache-control"]).toContain("immutable");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("serves an unknown kind of file as plain bytes", async () => {
    const res = await ask("/assets/data.unknown");
    expect(res.headers["content-type"]).toBe("application/octet-stream");
  });

  it("does not serve anything outside the client folder", async () => {
    for (const urlPath of [
      "/../secret.txt",
      "/assets/../../secret.txt",
      "/%2e%2e/secret.txt",
      "/..%2fsecret.txt",
      "//secret.txt",
      "/link.txt",
      "/missing.js",
      "/%",
    ]) {
      const res = await ask(urlPath);
      expect(res.status, urlPath).toBe(404);
      expect(res.body, urlPath).not.toContain("secret");
    }
  });

  it("answers HEAD without a body and refuses other methods", async () => {
    const head = await ask("/", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
    expect(head.headers["content-length"]).toBe(String(Buffer.byteLength("<title>ギルド</title>")));

    const post = await ask("/", { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers["allow"]).toBe("GET, HEAD");
  });

  it("refuses to start without a built client", () => {
    expect(() => loadStaticFiles(path.join(root, "app", "assets"))).toThrow(/no index\.html/);
  });
});

describe("API", () => {
  it("reports that the server is up", async () => {
    const res = await ask("/api/health");
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: "ok" });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect((await ask("/api/health", { method: "POST" })).status).toBe(405);
  });

  it("answers unknown API paths as JSON, not with a page", async () => {
    for (const urlPath of ["/api", "/api/", "/api/nothing"]) {
      const res = await ask(urlPath);
      expect(res.status).toBe(404);
      expect(JSON.parse(res.body)).toEqual({ error: "not_found" });
    }
  });
});

describe("a server without login", () => {
  it("tells the page that everybody is a guest", async () => {
    const res = await ask("/api/me");
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: "guest", providers: [] });
    expect((await ask("/api/login/google")).status).toBe(404);
  });
});

describe("settings", () => {
  it("listens only on this machine unless told otherwise", () => {
    expect(readServerConfig({})).toMatchObject({ host: "127.0.0.1", port: 8080 });
    expect(readServerConfig({ HOST: "", PORT: "" })).toMatchObject({
      host: "127.0.0.1",
      port: 8080,
    });
    expect(readServerConfig({ HOST: "0.0.0.0", PORT: "3000" })).toMatchObject({
      host: "0.0.0.0",
      port: 3000,
    });
  });

  it("runs without a database, but not with half of its settings", () => {
    expect(readServerConfig({}).database).toBeNull();
    const env = { DB_HOST: "db", DB_NAME: "n", DB_USER: "u", DB_PASSWORD: "p" };
    expect(readServerConfig(env).database).toEqual({
      host: "db",
      database: "n",
      user: "u",
      password: "p",
    });
    for (const name of ["DB_NAME", "DB_USER", "DB_PASSWORD"]) {
      expect(() => readServerConfig({ ...env, [name]: "" })).toThrow(name);
    }
  });

  it("runs without login, but not with half of its settings", () => {
    expect(readServerConfig({}).login).toBeNull();
    // compose.yaml passes the variables that are not set as empty ones.
    expect(readServerConfig({ GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" }).login).toBeNull();
    const env = {
      DB_HOST: "db",
      DB_NAME: "n",
      DB_USER: "u",
      DB_PASSWORD: "p",
      VALKEY_HOST: "valkey",
      PUBLIC_URL: "https://game.example/",
      MICROSOFT_CLIENT_ID: "id",
      MICROSOFT_CLIENT_SECRET: "hush",
    };
    expect(readServerConfig(env).login).toEqual({
      publicOrigin: "https://game.example",
      valkeyHost: "valkey",
      trustedProxies: 0,
      providers: [
        {
          name: "microsoft",
          issuer: "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0",
          clientId: "id",
          clientSecret: "hush",
        },
      ],
    });
    for (const name of [
      "DB_HOST",
      "VALKEY_HOST",
      "PUBLIC_URL",
      "MICROSOFT_CLIENT_ID",
      "MICROSOFT_CLIENT_SECRET",
    ]) {
      expect(() => readServerConfig({ ...env, [name]: "" })).toThrow(new RegExp(`${name} is not`));
    }
  });

  it("takes the number of proxies in front, and nothing else", () => {
    const env = {
      DB_HOST: "db",
      DB_NAME: "n",
      DB_USER: "u",
      DB_PASSWORD: "p",
      VALKEY_HOST: "valkey",
      PUBLIC_URL: "https://game.example",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "hush",
    };
    const read = (TRUSTED_PROXIES: string) => readServerConfig({ ...env, TRUSTED_PROXIES }).login;
    expect(read("")!.trustedProxies).toBe(0);
    expect(read("2")!.trustedProxies).toBe(2);
    for (const bad of ["-1", "1.5", "true", "10.0.0.1"]) {
      expect(() => read(bad), bad).toThrow(/TRUSTED_PROXIES/);
    }
  });

  it("takes a public URL only where browsers keep the login's cookies", () => {
    const env = {
      DB_HOST: "db",
      DB_NAME: "n",
      DB_USER: "u",
      DB_PASSWORD: "p",
      VALKEY_HOST: "valkey",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "hush",
    };
    const origin = (PUBLIC_URL: string) => readServerConfig({ ...env, PUBLIC_URL }).login;
    expect(origin("http://localhost:8080")?.publicOrigin).toBe("http://localhost:8080");
    for (const bad of ["game.example", "http://game.example", "https://game.example/path", "x:y"]) {
      expect(() => origin(bad), bad).toThrow(/PUBLIC_URL/);
    }
  });

  it("refuses a port that is not one", () => {
    for (const PORT of ["http", "-1", "80.5", "65536", "1e3"]) {
      expect(() => readServerConfig({ PORT })).toThrow(/PORT/);
    }
  });
});
