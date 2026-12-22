/** Names are part of the callback URLs and of the saved identities: never rename. */
export const PROVIDER_NAMES = ["google", "microsoft"] as const;

export type ProviderName = (typeof PROVIDER_NAMES)[number];

/**
 * Who signs the ID tokens. Microsoft's is the tenant of all personal accounts,
 * the one that "consumers" stands for, so work and school accounts are refused
 * (0002 §9.3, L2).
 */
export const ISSUERS: Readonly<Record<ProviderName, string>> = {
  google: "https://accounts.google.com",
  microsoft: "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0",
};

export interface ProviderConfig {
  readonly name: ProviderName;
  /** Always one of ISSUERS on a real server; tests bring their own provider. */
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
}
