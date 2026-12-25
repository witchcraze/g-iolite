import {
  MetaReason,
  formationOf,
  openForNextRun,
  runFromProfile,
  withGoddess,
  withSquadJob,
  withJobAbilityAt,
  type SavedProfile,
} from "@g-iolite/session";
import {
  chartGroups,
  chartStateText,
  chartStatusLabel,
  type ChartGroup,
  type ChartRow,
} from "./chartRows.js";
import { button, resourceHelp } from "./dom.js";
import {
  abilityChoiceLabel,
  goddessLabel,
  jobLabel,
  RESOURCE_LABELS,
  resourceName,
} from "./labels.js";
import { SAVE_PROBLEM_LABELS, type ProfileStore } from "./save.js";

/**
 * The screen between runs (prototype-spec §4.4, #168, #317): the stars, the
 * unlock chart grouped into trunk and branches, the squads of the next run with
 * their goddess, and the way into it.
 */
export class FormationScreen {
  private readonly dialogEl = document.createElement("dialog");
  private readonly starsEl = document.createElement("p");
  private readonly noteEl = document.createElement("p");
  private readonly chartEl = document.createElement("div");
  private readonly squadsEl = document.createElement("ul");
  private readonly abilitiesEl = document.createElement("div");
  private readonly startBtn: HTMLButtonElement;
  private open = false;

  constructor(
    root: HTMLElement,
    private readonly store: ProfileStore,
    private readonly callbacks: {
      readonly onStart: () => void;
      readonly onOpenSave: () => void;
      readonly onOpenDebug: () => void;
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
    const modeChoice = document.createElement("div");
    modeChoice.className = "mode-choice";
    const normalLabel = document.createElement("span");
    normalLabel.textContent = "通常プレイ";
    modeChoice.append(normalLabel, button("デバッグモードへ", callbacks.onOpenDebug));
    this.starsEl.setAttribute("role", "group");
    this.starsEl.setAttribute("aria-label", resourceName("stars"));
    this.starsEl.setAttribute("aria-description", RESOURCE_LABELS.stars.use);
    this.noteEl.setAttribute("role", "status");
    const chartTitleEl = document.createElement("h3");
    chartTitleEl.textContent = "開放チャート";
    this.chartEl.className = "chart-groups";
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
      modeChoice,
      this.starsEl,
      resourceHelp("stars", "loot"),
      this.noteEl,
      chartTitleEl,
      this.chartEl,
      squadsTitleEl,
      this.squadsEl,
      this.abilitiesEl,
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
    this.starsEl.textContent = `${RESOURCE_LABELS.stars.short}：${profile.stars}`;
    this.noteEl.textContent = problem === null ? "" : SAVE_PROBLEM_LABELS[problem];

    const groups = chartGroups(profile);
    const trunk = groups.filter((group) => group.kind === "trunk");
    const branches = groups.filter((group) => group.kind === "branch");
    const nodes: HTMLElement[] = trunk.map((group) => this.chartGroup(group));
    if (branches.length > 0) {
      const branchesEl = document.createElement("div");
      branchesEl.className = "chart-branches";
      branchesEl.append(...branches.map((group) => this.chartGroup(group)));
      nodes.push(branchesEl);
    }
    this.chartEl.replaceChildren(...nodes);

    const { squad_jobs, goddess_squads, abilities } = formationOf(profile);
    const {
      setup: { unlocked, ability_slots },
      goddess,
    } = runFromProfile(profile);
    this.squadsEl.replaceChildren(
      ...squad_jobs.map((job, i) =>
        this.squadItem(
          i + 1,
          job,
          goddess_squads.includes(i + 1),
          unlocked.jobs,
          goddessLabel(goddess),
        ),
      ),
    );
    this.abilitiesEl.replaceChildren();
    if (unlocked.abilities.length > 0) {
      const heading = document.createElement("h3");
      heading.textContent = "職ごとのアビリティ";
      this.abilitiesEl.append(heading);
      for (const job of unlocked.jobs) {
        const selected = abilities.filter((pick) => pick.job === job).map((pick) => pick.ability);
        const cap = ability_slots?.[job] ?? 1;
        for (let slot = 1; slot <= Math.min(cap, selected.length + 1); slot++) {
          const current = selected[slot - 1] ?? "";
          this.abilitiesEl.append(
            this.picker(
              slot === 1 ? `formation-ability-${job}` : `formation-ability-${job}-${slot}`,
              `${jobLabel(job)}のアビリティ${cap === 1 ? "" : ` ${slot}/${cap}`}`,
              current,
              ["", ...unlocked.abilities.filter((id) => id === current || !selected.includes(id))],
              (id) => (id === "" ? "なし" : abilityChoiceLabel(id)),
              (next, value) => withJobAbilityAt(next, job, slot, value === "" ? null : value),
            ),
          );
        }
      }
    }
  }

  /** Re-read the profile at the time of the change, and keep keyboard focus after the redraw. */
  private picker(
    id: string,
    name: string,
    selected: string,
    values: readonly string[],
    text: (value: string) => string,
    change: (profile: SavedProfile, value: string) => SavedProfile,
  ): HTMLLabelElement {
    const label = document.createElement("label");
    label.className = "formation-picker";
    label.htmlFor = id;
    label.textContent = name;
    const select = document.createElement("select");
    select.id = id;
    for (const value of values) {
      select.add(new Option(text(value), value));
    }
    select.value = selected;
    select.addEventListener("change", () => {
      this.store.update((profile) => change(profile, select.value));
      this.render();
      document.getElementById(id)?.focus();
    });
    label.append(select);
    return label;
  }

  private chartGroup(group: ChartGroup): HTMLElement {
    const sectionEl = document.createElement("section");
    sectionEl.className = `chart-group chart-${group.kind}`;
    sectionEl.dataset["group"] = group.id;

    const headerEl = document.createElement("div");
    headerEl.className = "chart-group-header";
    const headingEl = document.createElement("h4");
    headingEl.textContent = group.title;
    headerEl.append(headingEl);
    if (group.from !== null) {
      const fromEl = document.createElement("span");
      fromEl.className = "chart-group-from";
      fromEl.textContent = `「${group.from}」から`;
      headerEl.append(fromEl);
    }

    const listEl = document.createElement("ul");
    listEl.className = "formation-list";
    listEl.append(...group.rows.map((row) => this.chartItem(row)));

    sectionEl.append(headerEl, listEl);
    return sectionEl;
  }

  private squadItem(
    squad: number,
    job: string,
    goddessOn: boolean,
    jobs: readonly string[],
    goddessName: string,
  ): HTMLLIElement {
    const itemEl = document.createElement("li");
    if (jobs.length > 1) {
      itemEl.append(
        this.picker(
          `formation-job-${squad}`,
          `部隊${squad}の職`,
          job,
          jobs,
          jobLabel,
          (next, value) => withSquadJob(next, squad, value),
        ),
      );
    } else {
      itemEl.append(`部隊${squad}・${jobLabel(job)}`);
    }
    const goddessBtn = button(`${goddessName}: ${goddessOn ? "ON" : "OFF"}`, () => {
      this.store.update((profile) => withGoddess(profile, squad, !goddessOn));
      this.render();
      // The list was made anew.
      this.squadsEl.querySelectorAll("button")[squad - 1]?.focus();
    });
    goddessBtn.classList.toggle("active", goddessOn);
    goddessBtn.setAttribute("aria-pressed", String(goddessOn));
    goddessBtn.setAttribute("aria-label", `部隊${squad}の女神 ${goddessName}`);
    itemEl.append(goddessBtn);
    return itemEl;
  }

  private chartItem(row: ChartRow): HTMLLIElement {
    const itemEl = document.createElement("li");
    itemEl.dataset["item"] = row.id;
    itemEl.dataset["status"] = row.status;
    itemEl.className = `chart-item chart-status-${row.status}`;
    if (row.depth > 0) {
      itemEl.style.setProperty("--chart-depth", String(Math.min(row.depth, 3)));
    }
    itemEl.tabIndex = -1;

    const textEl = document.createElement("span");
    textEl.className = "chart-item-text";

    const headEl = document.createElement("span");
    headEl.className = "chart-item-head";
    const nameEl = document.createElement("span");
    nameEl.className = "chart-item-name";
    nameEl.textContent = row.name;
    const badgeEl = document.createElement("span");
    badgeEl.className = `chart-badge chart-badge-${row.status}`;
    badgeEl.textContent = chartStatusLabel(row.status);
    headEl.append(nameEl, badgeEl);
    textEl.append(headEl);

    for (const change of row.changes) {
      const changeEl = document.createElement("span");
      changeEl.className = "formation-change";
      changeEl.textContent = change;
      textEl.append(changeEl);
    }

    const stateEl = document.createElement("span");
    stateEl.className = "formation-state";
    stateEl.id = `chart-state-${row.id}`;
    stateEl.textContent = chartStateText(row);
    textEl.append(stateEl);
    itemEl.append(textEl);

    if (row.refusal !== MetaReason.AlreadyOpen) {
      const openBtn = button(
        "開ける",
        () => {
          this.store.update((profile) => openForNextRun(profile, row.id));
          this.render();
          this.callbacks.onOpened();
          // The button is gone. Not to the start of a run, which the same key would press.
          this.chartEl.querySelector<HTMLElement>(`[data-item="${row.id}"]`)?.focus();
        },
        row.status === "available" ? "hud-button primary" : "hud-button",
      );
      openBtn.setAttribute("aria-label", `${row.name} を開ける`);
      openBtn.setAttribute("aria-describedby", stateEl.id);
      openBtn.disabled = row.refusal !== null;
      itemEl.append(openBtn);
    }
    return itemEl;
  }
}
