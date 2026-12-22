import { MetaReason, openForNextRun } from "@g-iolite/session";
import { chartRows, chartStateText, type ChartRow } from "./chartRows.js";
import { button } from "./dom.js";
import { SAVE_PROBLEM_LABELS, type ProfileStore } from "./save.js";

/**
 * The screen between runs (prototype-spec §4.4, #168): the stars, the unlock
 * chart, and the way into the next run.
 */
export class FormationScreen {
  private readonly dialogEl = document.createElement("dialog");
  private readonly starsEl = document.createElement("p");
  private readonly noteEl = document.createElement("p");
  private readonly chartEl = document.createElement("ul");
  private readonly startBtn: HTMLButtonElement;
  private open = false;

  constructor(
    root: HTMLElement,
    private readonly store: ProfileStore,
    callbacks: { readonly onStart: () => void; readonly onOpenSave: () => void },
  ) {
    this.dialogEl.className = "account-dialog formation-screen";
    this.dialogEl.setAttribute("aria-labelledby", "formation-title");
    // The keys of the game must not act behind the screen.
    this.dialogEl.addEventListener("keydown", (event) => event.stopPropagation());
    // Escape closes a dialog, but there is no run behind this one to go back to.
    this.dialogEl.addEventListener("close", () => {
      if (this.open) {
        this.show();
      }
    });

    const titleEl = document.createElement("h2");
    titleEl.id = "formation-title";
    titleEl.textContent = "編成画面";
    this.noteEl.setAttribute("role", "status");
    const chartTitleEl = document.createElement("h3");
    chartTitleEl.textContent = "開放チャート";
    this.chartEl.className = "formation-list";
    this.startBtn = button(
      "ランを始める",
      () => {
        this.open = false;
        this.dialogEl.close();
        callbacks.onStart();
      },
      "hud-button primary",
    );
    const actionsEl = document.createElement("div");
    actionsEl.className = "account-actions";
    actionsEl.append(button("セーブデータ", callbacks.onOpenSave), this.startBtn);
    this.dialogEl.append(titleEl, this.starsEl, this.noteEl, chartTitleEl, this.chartEl, actionsEl);
    root.append(this.dialogEl);
  }

  show(): void {
    this.open = true;
    this.render();
    this.dialogEl.showModal();
    this.startBtn.focus();
  }

  /** Says one thing that happened before the screen opened. */
  notice(message: string): void {
    this.noteEl.textContent = message;
  }

  private render(): void {
    const profile = this.store.profile();
    const problem = this.store.problem();
    this.starsEl.textContent = `星章：${profile.stars}`;
    this.noteEl.textContent = problem === null ? "" : SAVE_PROBLEM_LABELS[problem];
    this.chartEl.replaceChildren(...chartRows(profile).map((row) => this.chartItem(row)));
  }

  private chartItem(row: ChartRow): HTMLLIElement {
    const itemEl = document.createElement("li");
    const textEl = document.createElement("span");
    const stateEl = document.createElement("span");
    stateEl.className = "formation-state";
    stateEl.textContent = chartStateText(row);
    textEl.append(row.name, stateEl);
    itemEl.append(textEl);
    if (row.refusal !== MetaReason.AlreadyOpen) {
      const openBtn = button("開ける", () => {
        this.store.update((profile) => openForNextRun(profile, row.id));
        this.render();
        // The button is gone.
        this.startBtn.focus();
      });
      openBtn.setAttribute("aria-label", `${row.name} を開ける`);
      openBtn.disabled = row.refusal !== null;
      itemEl.append(openBtn);
    }
    return itemEl;
  }
}
