import { isSetupPresetName, type SetupPresetName } from "@g-iolite/session";

export interface ParsedRunUrl {
  /** Explicitly pinned seed from ?seed=<int> (for testing), or null when omitted/invalid. */
  readonly explicitSeed: number | null;
  readonly setupPreset: SetupPresetName;
  readonly seedWasInvalid: boolean;
  readonly setupWasInvalid: boolean;
  /** ?debug: the exact numbers, the log, and the enemies' routes are shown. */
  readonly debug: boolean;
}

/**
 * Generates a fresh non-negative 31-bit integer seed for a new player run.
 * Only used in packages/web (never in @g-iolite/core or @g-iolite/bots).
 */
export function generateRunSeed(): number {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj !== undefined && typeof cryptoObj.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    const v = buf[0]! & 0x7fffffff;
    return v === 0 ? 1 : v;
  }
  return Math.max(1, Math.floor(Math.random() * 0x7fffffff));
}

/**
 * Whether the address picks the seed or the setup. Such a run is for tests and
 * reproduction, so it neither starts from the saved profile nor adds to it.
 */
export function isPickedRun(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.has("seed") || params.has("setup");
}

/**
 * Parses URL query parameters (?seed=<int>&setup=<a SetupPresetName>) for testing/reproduction.
 * Normal play omits ?seed= so each run starts with a freshly generated seed.
 */
export function parseRunUrl(search: string): ParsedRunUrl {
  const params = new URLSearchParams(search);
  const rawSeed = params.get("seed");
  let explicitSeed: number | null = null;
  let seedWasInvalid = false;

  if (rawSeed !== null && rawSeed.trim() !== "") {
    const trimmed = rawSeed.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed >= 0) {
        explicitSeed = parsed;
      } else {
        seedWasInvalid = true;
      }
    } else {
      seedWasInvalid = true;
    }
  }

  const rawSetup = params.get("setup");
  let setupPreset: SetupPresetName = "default";
  let setupWasInvalid = false;

  if (rawSetup !== null && rawSetup.trim() !== "") {
    const normalized = rawSetup.trim().toLowerCase();
    if (isSetupPresetName(normalized)) {
      setupPreset = normalized;
    } else {
      setupWasInvalid = true;
    }
  }

  return {
    explicitSeed,
    setupPreset,
    seedWasInvalid,
    setupWasInvalid,
    debug: params.has("debug"),
  };
}
