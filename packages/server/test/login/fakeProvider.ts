import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { ProviderConfig, ProviderName } from "../../src/login/provider.js";

/**
 * Stands in for Google and Microsoft in the tests (#209): an OIDC provider that
 * lets everybody in at once as `subject`, and is strict about the rest. Nothing
 * in it is real, and it listens only inside the test's container.
 */
export interface FakeProvider {
  /** Who the next login is. */
  subject: string;
  /** What is wrong with the next ID tokens. */
  fault: "none" | "signature" | "issuer" | "audience" | "expired";
  /** Everything secret it has given out or been sent. */
  readonly secrets: string[];
  config(name: ProviderName): ProviderConfig;
  close(): Promise<void>;
}

interface Grant {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly subject: string;
}

const CLIENT_SECRET = "client-secret-of-the-tests";

function base64Json(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signJwt(claims: unknown, key: KeyObject): string {
  const body = `${base64Json({ alg: "RS256", typ: "JWT", kid: "test" })}.${base64Json(claims)}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += String(chunk);
  }
  return new URLSearchParams(body);
}

export async function startFakeProvider(): Promise<FakeProvider> {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const grants = new Map<string, Grant>();
  const secrets: string[] = [CLIENT_SECRET];
  let issuer = "";

  function secret(): string {
    const value = randomBytes(24).toString("base64url");
    secrets.push(value);
    return value;
  }

  function json(res: ServerResponse, status: number, value: unknown): void {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  }

  function authorize(query: URLSearchParams, res: ServerResponse): void {
    const redirectUri = query.get("redirect_uri") ?? "";
    if (
      query.get("response_type") !== "code" ||
      query.get("scope") !== "openid" ||
      query.get("code_challenge_method") !== "S256" ||
      !query.get("code_challenge") ||
      !URL.canParse(redirectUri)
    ) {
      json(res, 400, { error: "invalid_request" });
      return;
    }
    const code = secret();
    secrets.push(provider.subject);
    grants.set(code, {
      clientId: query.get("client_id") ?? "",
      redirectUri,
      challenge: query.get("code_challenge")!,
      subject: provider.subject,
    });
    const back = new URL(redirectUri);
    back.searchParams.set("code", code);
    back.searchParams.set("state", query.get("state") ?? "");
    res.writeHead(302, { Location: back.href });
    res.end();
  }

  async function token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = await readForm(req);
    const verifier = form.get("code_verifier") ?? "";
    secrets.push(verifier);
    if (form.get("client_secret") !== CLIENT_SECRET) {
      json(res, 401, { error: "invalid_client" });
      return;
    }
    const code = form.get("code") ?? "";
    const grant = grants.get(code);
    grants.delete(code);
    if (
      grant === undefined ||
      form.get("grant_type") !== "authorization_code" ||
      form.get("client_id") !== grant.clientId ||
      form.get("redirect_uri") !== grant.redirectUri ||
      createHash("sha256").update(verifier).digest("base64url") !== grant.challenge
    ) {
      json(res, 400, { error: "invalid_grant" });
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    const { fault } = provider;
    const idToken = signJwt(
      {
        iss: fault === "issuer" ? "https://somebody-else.example" : issuer,
        aud: fault === "audience" ? "another-client" : grant.clientId,
        sub: grant.subject,
        iat: fault === "expired" ? now - 7200 : now,
        exp: fault === "expired" ? now - 3600 : now + 3600,
      },
      (fault === "signature" ? otherKeys : keys).privateKey,
    );
    secrets.push(idToken);
    json(res, 200, {
      access_token: secret(),
      token_type: "Bearer",
      expires_in: 3600,
      id_token: idToken,
    });
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url!, issuer);
    switch (url.pathname) {
      case "/.well-known/openid-configuration":
        json(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
        });
        break;
      case "/jwks":
        json(res, 200, {
          keys: [
            { ...keys.publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256", use: "sig" },
          ],
        });
        break;
      case "/authorize":
        authorize(url.searchParams, res);
        break;
      case "/token":
        void token(req, res);
        break;
      default:
        json(res, 404, {});
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const provider: FakeProvider = {
    subject: "subject-1",
    fault: "none",
    secrets,
    config: (name) => ({
      name,
      issuer,
      clientId: `client-of-${name}`,
      clientSecret: CLIENT_SECRET,
    }),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return provider;
}
