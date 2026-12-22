import { readProfile, writeProfile, type SavedProfile } from "@g-iolite/session";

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
 * The profile in this browser (0002 §4.4). A text that this page did not write
 * itself is copied to a backup key before it is replaced, and nothing here
 * throws: the game goes on without saving.
 */
export class ProfileStore {
  private current: SavedProfile | null = null;
  /** The text at the last read or write, to notice what another tab wrote. */
  private seen: string | null = null;
  private loadProblem: SaveProblem | null = null;

  constructor(private readonly storage: SaveStorage | null) {
    try {
      this.seen = this.stored();
    } catch {
      this.loadProblem = "storage";
    }
    if (this.seen !== null) {
      const r = read(this.seen);
      if (r.ok) {
        this.current = r.profile;
      } else {
        this.loadProblem = r.problem;
      }
    }
  }

  /** The profile, or null when there is none or it cannot be read. */
  profile(): SavedProfile | null {
    return this.current;
  }

  /** What went wrong when the page opened. */
  problem(): SaveProblem | null {
    return this.loadProblem;
  }

  /**
   * Changes the profile and saves it. The change is made on what is stored
   * now, so two tabs do not undo each other.
   */
  update(change: (profile: SavedProfile) => SavedProfile): SaveProblem | null {
    if (this.current === null) {
      return null; // No profile to add to.
    }
    try {
      const text = this.stored();
      if (text !== null && text !== this.seen) {
        const r = read(text);
        if (!r.ok) {
          return r.problem;
        }
        this.current = r.profile;
      }
      this.current = change(this.current);
      this.write(this.current, false);
      return null;
    } catch {
      return "storage";
    }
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
