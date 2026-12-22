import type { ShortTermStore } from "./shortTerm/shortTermStore.js";

/** At most `max` times in `seconds`, counted from the first one. */
export interface RateLimit {
  readonly name: string;
  readonly max: number;
  readonly seconds: number;
}

/**
 * 【仮】 Starting a login, for each address (0002 §9.4). Homes, schools, and
 * phone networks share one address, so it is far more than one player needs.
 */
export const LOGIN_LIMIT: RateLimit = { name: "login", max: 30, seconds: 10 * 60 };

/**
 * 【仮】 Saving the profile, for each user (0002 §9.4). The profile changes when
 * a run ends or an item is opened, so nobody who plays gets here.
 */
export const PROFILE_LIMIT: RateLimit = { name: "profile", max: 30, seconds: 60 };

/**
 * Counts one more try of `who`, and says whether it is still within the limit.
 * `who` becomes part of a key in the short-term store: give no address as it is.
 */
export async function withinLimit(
  shortTerm: ShortTermStore,
  limit: RateLimit,
  who: string,
): Promise<boolean> {
  return (await shortTerm.count(`limit:${limit.name}:${who}`, limit.seconds)) <= limit.max;
}
