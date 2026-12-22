import * as oidc from "openid-client";
import type { ProviderConfig } from "./provider.js";

const TIMEOUT_SECONDS = 10;

export interface LoginStart {
  /** Where to send the browser. */
  readonly url: string;
  readonly state: string;
  readonly codeVerifier: string;
}

/**
 * The Authorization Code Flow with PKCE at one provider (0002 §9.3). The only
 * file that knows openid-client, so that it can be replaced (0001).
 */
export class OidcProvider {
  private settings: Promise<oidc.Configuration> | null = null;

  constructor(private readonly config: ProviderConfig) {}

  async start(redirectUri: string): Promise<LoginStart> {
    const settings = await this.discover();
    const state = oidc.randomState();
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const url = oidc.buildAuthorizationUrl(settings, {
      redirect_uri: redirectUri,
      // No e-mail address and no name: the server needs only who it is.
      scope: "openid",
      state,
      code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: "S256",
    });
    return { url: url.href, state, codeVerifier };
  }

  /**
   * Trades the code for an ID token, checks it, and returns its "sub". The
   * provider's tokens end here. `callback` is the redirect URI with the query
   * that came back.
   */
  async finish(callback: URL, start: Omit<LoginStart, "url">): Promise<string> {
    const tokens = await oidc.authorizationCodeGrant(await this.discover(), callback, {
      expectedState: start.state,
      pkceCodeVerifier: start.codeVerifier,
      idTokenExpected: true,
    });
    return tokens.claims()!.sub;
  }

  /** Reads the provider's settings on the first login. A failure is not kept. */
  private discover(): Promise<oidc.Configuration> {
    const { issuer, clientId, clientSecret } = this.config;
    // The library trusts the connection to the provider and skips the signature
    // of the ID token unless told to check it.
    const execute = [oidc.enableNonRepudiationChecks];
    if (issuer.startsWith("http://")) {
      // Only the provider of the tests; ISSUERS has none.
      execute.push(oidc.allowInsecureRequests);
    }
    this.settings ??= oidc
      .discovery(new URL(issuer), clientId, clientSecret, undefined, {
        execute,
        timeout: TIMEOUT_SECONDS,
      })
      .catch((error: unknown) => {
        this.settings = null;
        throw error;
      });
    return this.settings;
  }
}
