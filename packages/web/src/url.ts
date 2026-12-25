import {
  isSetupPresetName,
  isGoddessTrialName,
  goddessRoster,
  MAX_GODDESS_GROWTH_LEVEL,
  type RosterTrialSelection,
  type GoddessTrialName,
  type PlayMode,
  type SetupPresetName,
} from "@g-iolite/session";

export interface ParsedRunUrl {
  /** Only an explicit, unique mode=debug opts into test play (#397). */
  readonly mode: PlayMode;
  /** A debug URL with settings starts immediately, otherwise opens the trial chooser. */
  readonly autoStart: boolean;
  /** Test query fields were present but ignored in normal play. */
  readonly ignoredDebugParams: boolean;
  /** Explicitly pinned seed from ?seed=<int> (for testing), or null when omitted/invalid. */
  readonly explicitSeed: number | null;
  readonly setupPreset: SetupPresetName;
  readonly seedWasInvalid: boolean;
  readonly setupWasInvalid: boolean;
  /** ?debug: the exact numbers, the log, and the enemies' routes are shown. */
  readonly debug: boolean;
  readonly goddessTrial?: GoddessTrialName;
  readonly rosterTrial?: RosterTrialSelection;
  readonly goddessTrialWasInvalid?: true;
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

/** Normal mode always ignores test query parameters, even malformed ones. */
export function parseRunUrl(search: string): ParsedRunUrl {
  const params = new URLSearchParams(search);
  const modes = params.getAll("mode");
  const mode = modes.length === 1 && modes[0] === "debug" ? "debug" : "normal";
  const hasSettings =
    params.has("seed") ||
    params.has("setup") ||
    params.has("debug") ||
    params.has("goddess") ||
    params.has("capacity") ||
    params.has("reaction");
  if (mode === "normal") {
    return {
      mode,
      autoStart: false,
      ignoredDebugParams: hasSettings,
      explicitSeed: null,
      setupPreset: "default",
      seedWasInvalid: false,
      setupWasInvalid: false,
      debug: false,
    };
  }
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

  const goddess = params.getAll("goddess");
  const hasGrowth = params.has("capacity") || params.has("reaction");
  const goddessTrial =
    goddess.length === 1 &&
    !hasGrowth &&
    isGoddessTrialName(goddess[0]!) &&
    (goddess[0] !== "shared_ability_tp" || setupPreset === "ability_tp_trial") &&
    (goddess[0] !== "shared_local_intercept" || setupPreset === "ranged_standoff_trial")
      ? (goddess[0] as GoddessTrialName)
      : undefined;
  // Only named roster entries and fixed integer levels are accepted in debug.
  const level = (key: string): number | undefined => {
    const values = params.getAll(key);
    if (values.length === 0) return 0;
    if (values.length !== 1 || !/^\d$/.test(values[0]!)) return undefined;
    const n = Number(values[0]);
    return n <= MAX_GODDESS_GROWTH_LEVEL ? n : undefined;
  };
  const cap = level("capacity"),
    reaction = level("reaction");
  const rosterTrial =
    goddess.length === 1 &&
    goddessRoster().some((entry) => entry.id === goddess[0]) &&
    cap !== undefined &&
    reaction !== undefined
      ? { id: goddess[0]!, growth: { capacity: cap, reaction } }
      : undefined;
  return {
    mode,
    autoStart: hasSettings,
    ignoredDebugParams: false,
    explicitSeed,
    setupPreset,
    seedWasInvalid,
    setupWasInvalid,
    debug: params.has("debug"),
    ...(goddessTrial !== undefined
      ? { goddessTrial }
      : rosterTrial !== undefined
        ? { rosterTrial }
        : goddess.length > 0 || hasGrowth
          ? { goddessTrialWasInvalid: true as const }
          : {}),
  };
}

/** The settings screen uses the same explicit launch URL as test scripts. */
export function debugRunSearch(
  setup: SetupPresetName,
  seed: string,
  showDetails: boolean,
  goddessTrial?: GoddessTrialName | RosterTrialSelection,
): string {
  const params = new URLSearchParams({ mode: "debug", setup });
  if (seed.trim() !== "") {
    params.set("seed", seed.trim());
  }
  if (typeof goddessTrial === "string") params.set("goddess", goddessTrial);
  else if (goddessTrial !== undefined) {
    params.set("goddess", goddessTrial.id);
    params.set("capacity", String(goddessTrial.growth.capacity));
    params.set("reaction", String(goddessTrial.growth.reaction));
  }
  if (showDetails) {
    params.set("debug", "");
  }
  return "?" + params.toString();
}
