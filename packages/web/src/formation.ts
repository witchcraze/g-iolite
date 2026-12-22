import { MetaReason, formationOf, openForNextRun, withGoddess } from "@g-iolite/session";
import { chartRows, chartStateText, type ChartRow } from "./chartRows.js";
import { button } from "./dom.js";
import { jobLabel } from "./labels.js";
import { SAVE_PROBLEM_LABELS, type ProfileStore } from "./save.js";

/**
 * The screen between runs (prototype-spec §4.4, #168): the stars, the unlock
 * chart, the squads of the next run with their goddess, and the way into it.
 */
export class FormationScreen {
  private readonly dialogEl = document.createElement("dialog");
  private readonly starsEl = document.createElement("p");
  private readonly noteEl = document.createElement("p");
  private readonly chartEl = document.createElement("ul");
  private readonly squadsEl = document.createElement("ul");
  private readonly startBtn: HTMLButtonElement;
  private open = false;

  constructor(
    root: HTMLElement,
    private readonly store: ProfileStore,
    private readonly callbacks: {
      readonly onStart: () => void;
      readonly onOpenSave: () => void;
      /** An item has opened, and the list was made anew under the pointer. */
      readonly onOpened: () => void;
    },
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
    const squadsTitleEl = document.createElement("h3");
    squadsTitleEl.textContent = "編成";
    this.squadsEl.className = "formation-list";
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
    this.dialogEl.append(
      titleEl,
      this.starsEl,
      this.noteEl,
      chartTitleEl,
      this.chartEl,
      squadsTitleEl,
      this.squadsEl,
      actionsEl,
    );
    root.append(this.dialogEl);
  }

  show(): void {
    this.open = true;
    this.render();
    this.dialogEl.showModal();
    this.startBtn.focus({ preventScroll: true });
    this.dialogEl.scrollTop = 0;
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
    const { squad_jobs, goddess_squads } = formationOf(profile);
    this.squadsEl.replaceChildren(
      ...squad_jobs.map((job, i) => this.squadItem(i + 1, job, goddess_squads.includes(i + 1))),
    );
  }

  private squadItem(squad: number, job: string, goddessOn: boolean): HTMLLIElement {
    const itemEl = document.createElement("li");
    const textEl = document.createElement("span");
    textEl.textContent = `部隊${squad}・${jobLabel(job)}`;
    const goddessBtn = button(`女神: ${goddessOn ? "ON" : "OFF"}`, () => {
      this.store.update((profile) => withGoddess(profile, squad, !goddessOn));
      this.render();
      // The list was made anew.
      this.squadsEl.querySelectorAll("button")[squad - 1]?.focus();
    });
    goddessBtn.classList.toggle("active", goddessOn);
    goddessBtn.setAttribute("aria-pressed", String(goddessOn));
    goddessBtn.setAttribute("aria-label", `部隊${squad}の女神`);
    itemEl.append(textEl, goddessBtn);
    return itemEl;
  }

  private chartItem(row: ChartRow): HTMLLIElement {
    const itemEl = document.createElement("li");
    itemEl.dataset["item"] = row.id;
    itemEl.tabIndex = -1;
    const textEl = document.createElement("span");
    const stateEl = document.createElement("span");
    stateEl.className = "formation-state";
    stateEl.textContent = chartStateText(row);
    textEl.append(row.name);
    for (const change of row.changes) {
      const changeEl = document.createElement("span");
      changeEl.className = "formation-change";
      changeEl.textContent = change;
      textEl.append(changeEl);
    }
    textEl.append(stateEl);
    itemEl.append(textEl);
    if (row.refusal !== MetaReason.AlreadyOpen) {
      const openBtn = button("開ける", () => {
        this.store.update((profile) => openForNextRun(profile, row.id));
        this.render();
        this.callbacks.onOpened();
        // The button is gone. Not to the start of a run, which the same key would press.
        this.chartEl.querySelector<HTMLElement>(`[data-item="${row.id}"]`)?.focus();
      });
      openBtn.setAttribute("aria-label", `${row.name} を開ける`);
      openBtn.disabled = row.refusal !== null;
      itemEl.append(openBtn);
    }
    return itemEl;
  }
}
