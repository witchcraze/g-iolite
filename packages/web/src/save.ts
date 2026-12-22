import { firstProfile, readProfile, writeProfile, type SavedProfile } from "@g-iolite/session";

export const SAVE_KEY = "g-iolite.profile";

export type SaveStorage = Pick<Storage, "getItem" | "setItem">;

/** Why a save was not read or not written. */
export type SaveProblem = "damaged" | "newer_version" | "storage";

export const SAVE_PROBLEM_LABELS: Readonly<Record<SaveProblem, string>> = {
  damaged: "セーブデータを読めませんでした。元のデータは残してあります。",
  newer_version:
    "セーブデータが新しい版のものなので読めませんでした。元のデータは残してあります。ページを読み込み直してください。",
  storage: "このブラウザの設定では、進み具合を保存できません。",
};

type ReadResult =
  | { readonly ok: true; readonly profile: SavedProfile }
  | { readonly ok: false; readonly problem: SaveProblem };

function read(text: string): ReadResult {
  const r = readProfile(text);
  if (r.ok) {
    return { ok: true, profile: r.value };
  }
  const newer = r.errors.some((e) => e.reason === "newer_version");
  return { ok: false, problem: newer ? "newer_version" : "damaged" };
}

/** Browsers may refuse even to hand out the storage. */
export function browserStorage(): SaveStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The profile in this browser (0002 §4.4). Without a save, or with one that
 * cannot be read, it is a new player's, and the first change makes the save. A
 * text that this page did not write itself is copied to a backup key before it
 * is replaced, and nothing here throws: the game goes on without saving.
 */
export class ProfileStore {
  private current = firstProfile();
  /** The text at the last read or write, to notice what another tab wrote. */
  private seen: string | null = null;
  private lastProblem: SaveProblem | null;

  constructor(private readonly storage: SaveStorage | null) {
    this.lastProblem = this.refresh();
    if (this.lastProblem === "damaged") {
      // The first change may replace it. A newer save stays, and is read again later.
      this.seen = this.stored();
    }
  }

  profile(): SavedProfile {
    return this.current;
  }

  /** What went wrong when the profile was last read or saved. */
  problem(): SaveProblem | null {
    return this.lastProblem;
  }

  /**
   * Changes the profile and saves it. The change is made on what is stored
   * now, so two tabs do not undo each other. When it cannot be saved, it still
   * counts until the page is closed.
   */
  update(change: (profile: SavedProfile) => SavedProfile): SaveProblem | null {
    this.lastProblem = this.refresh();
    this.current = change(this.current);
    if (this.lastProblem === null) {
      try {
        this.write(this.current, false);
      } catch {
        this.lastProblem = "storage";
      }
    }
    return this.lastProblem;
  }

  /** The stored text as it is, readable or not, for the player to copy. */
  exportText(): string {
    try {
      return this.stored() ?? "";
    } catch {
      return "";
    }
  }

  /** Puts the player's text in place of the stored one; on a problem nothing changes. */
  importText(text: string): SaveProblem | null {
    const r = read(text);
    if (!r.ok) {
      return r.problem;
    }
    try {
      this.write(r.profile, true);
      this.current = r.profile;
      this.lastProblem = null;
      return null;
    } catch {
      return "storage";
    }
  }

  /** Takes over what is stored, if it is not what this page read or wrote last. */
  private refresh(): SaveProblem | null {
    try {
      const text = this.stored();
      if (text === null || text === this.seen) {
        return null;
      }
      const r = read(text);
      if (!r.ok) {
        return r.problem;
      }
      this.current = r.profile;
      this.seen = text;
      return null;
    } catch {
      return "storage";
    }
  }

  private stored(): string | null {
    if (this.storage === null) {
      throw new Error("no storage");
    }
    return this.storage.getItem(SAVE_KEY);
  }

  private write(profile: SavedProfile, keepOld: boolean): void {
    const old = this.stored();
    const text = writeProfile(profile);
    if (old !== null && old !== text && (keepOld || !isOwnText(old))) {
      this.backUp(old);
    }
    this.storage!.setItem(SAVE_KEY, text);
    this.seen = text;
  }

  /** Under the first free number, so no backup replaces another. */
  private backUp(text: string): void {
    let n = 1;
    while (this.storage!.getItem(`${SAVE_KEY}.backup.${n}`) !== null) {
      n++;
    }
    this.storage!.setItem(`${SAVE_KEY}.backup.${n}`, text);
  }
}

/** Whether nothing is lost by reading the text and writing it again. */
function isOwnText(text: string): boolean {
  const r = read(text);
  return r.ok && writeProfile(r.profile) === text;
}
