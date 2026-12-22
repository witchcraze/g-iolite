import { button } from "./dom.js";
import { SAVE_PROBLEM_LABELS, type ProfileStore, type SaveProblem } from "./save.js";

const IMPORT_PROBLEMS: Readonly<Record<SaveProblem, string>> = {
  damaged: "この文字列はセーブデータとして読めません。いまのデータは変わっていません。",
  newer_version:
    "この文字列は新しい版のセーブデータです。ページを読み込み直してから試してください。いまのデータは変わっていません。",
  storage: SAVE_PROBLEM_LABELS.storage,
};

/** The save as a text: copy it, or put another in its place (0002 §4.4, P2). */
export class SaveDialog {
  private readonly dialogEl = document.createElement("dialog");
  private readonly textEl = document.createElement("textarea");
  private readonly noteEl = document.createElement("p");

  constructor(
    root: HTMLElement,
    private readonly store: ProfileStore,
    /** Starts the page again, from the text just read. */
    private readonly onImported: () => void,
  ) {
    this.dialogEl.className = "account-dialog";
    this.dialogEl.setAttribute("aria-labelledby", "save-dialog-title");
    // The keys of the game must not act behind the dialog.
    this.dialogEl.addEventListener("keydown", (event) => event.stopPropagation());
    const titleEl = document.createElement("h2");
    titleEl.id = "save-dialog-title";
    titleEl.textContent = "セーブデータ";
    const helpEl = document.createElement("p");
    helpEl.textContent =
      "この文字列をコピーしておくと、控えや別の端末への引っ越しに使えます。別の文字列に書き換えて「読み込む」を押すと、いまのデータと入れ替わり、その続きから新しいランが始まります。";
    this.textEl.className = "save-text";
    this.textEl.rows = 5;
    this.textEl.spellcheck = false;
    this.textEl.placeholder = "まだセーブデータはありません";
    this.textEl.setAttribute("aria-label", "セーブデータの文字列");
    this.noteEl.setAttribute("role", "status");
    const actionsEl = document.createElement("div");
    actionsEl.className = "account-actions";
    actionsEl.append(
      button("コピー", () => void this.copy()),
      button("読み込む", () => this.importText()),
      button("閉じる", () => this.dialogEl.close()),
    );
    this.dialogEl.append(titleEl, helpEl, this.textEl, this.noteEl, actionsEl);
    root.append(this.dialogEl);
  }

  show(): void {
    const problem = this.store.problem();
    this.textEl.value = this.store.exportText();
    this.noteEl.textContent = problem === null ? "" : SAVE_PROBLEM_LABELS[problem];
    this.dialogEl.showModal();
  }

  private async copy(): Promise<void> {
    this.textEl.select();
    try {
      await navigator.clipboard.writeText(this.textEl.value);
      this.noteEl.textContent = "コピーしました。";
    } catch {
      // No permission, or not a secure page.
      this.noteEl.textContent = "文字列を選択しました。ブラウザの操作でコピーしてください。";
    }
  }

  private importText(): void {
    const problem = this.store.importText(this.textEl.value);
    if (problem === null) {
      this.onImported();
    } else {
      this.noteEl.textContent = IMPORT_PROBLEMS[problem];
    }
  }
}
