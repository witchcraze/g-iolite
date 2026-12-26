import {
  MetaReason,
  growthChoices,
  type GrowthChoice,
  formationOf,
  openForNextRun,
  openGoddesses,
  goddessRoster,
  withAssignedGoddess,
  type GoddessId,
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
  goddessVisibleRows,
  goddessChoiceStatus,
  goddessReadyCount,
  growthChoiceStatus,
  growthNextRow,
  readyCount,
  growthVisibleRow,
  type ChartGroup,
  type ChartRow,
} from "./chartRows.js";
import { button, resourceHelp } from "./dom.js";
import { preferredJobChoices, visibleJobChoices } from "./formationJobs.js";
import {
  abilityChoiceLabel,
  abilityLabel,
  goddessIdentityLabel,
  goddessRoleLabel,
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
  private readonly lowerJobsBtn: HTMLButtonElement;
  private showLowerJobs = false;
  private readonly abilitiesEl = document.createElement("div");
  private readonly startBtn: HTMLButtonElement;
  private open = false;
  private growthChartOpen = false;
  private growthChartId = "job_level:warrior";
  private goddessChartOpen = false;
  private goddessChartId: GoddessId = "iolite";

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
    const assignmentHelp = document.createElement("p");
    assignmentHelp.className = "formation-change";
    assignmentHelp.textContent = "同じ女神を複数部隊に担当させると、手数を共有します。";
    this.squadsEl.className = "formation-list";
    this.squadsEl.id = "formation-squads";
    this.lowerJobsBtn = button("下位職も表示", () => {
      this.showLowerJobs = !this.showLowerJobs;
      this.render();
      this.lowerJobsBtn.focus({ preventScroll: true });
    });
    this.lowerJobsBtn.id = "formation-lower-jobs";
    this.lowerJobsBtn.setAttribute("aria-controls", this.squadsEl.id);
    this.lowerJobsBtn.setAttribute("aria-pressed", "false");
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
    const resources = resourceHelp("stars", "loot");
    const territoryHelp = document.createElement("span");
    territoryHelp.textContent =
      "闇だまりを攻略すると灯火圏で味方が強くなり、灯喰いの攻撃で灯火が狭まり、消える。";
    resources.append(territoryHelp);
    this.dialogEl.append(
      titleEl,
      modeChoice,
      this.starsEl,
      resources,
      this.noteEl,
      chartTitleEl,
      this.chartEl,
      squadsTitleEl,
      assignmentHelp,
      this.lowerJobsBtn,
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
    const growthGroup = groups.find((group) => group.kind === "growth");
    if (growthGroup !== undefined) nodes.push(this.growthChart(growthGroup, profile));
    const goddessGroup = groups.find((group) => group.kind === "goddess");
    const goddesses = openGoddesses(profile);
    if (goddessGroup !== undefined)
      nodes.push(this.goddessChart(goddessGroup, goddesses, profile.stars));
    this.chartEl.replaceChildren(...nodes);

    const { squad_jobs, goddess_squads, goddess_ids, abilities } = formationOf(profile);
    const {
      setup: { unlocked, ability_slots },
    } = runFromProfile(profile);
    const preferred = preferredJobChoices(unlocked.jobs);
    this.lowerJobsBtn.hidden = preferred.length === unlocked.jobs.length;
    if (this.lowerJobsBtn.hidden) this.showLowerJobs = false;
    this.lowerJobsBtn.classList.toggle("active", this.showLowerJobs);
    this.lowerJobsBtn.setAttribute("aria-pressed", String(this.showLowerJobs));
    this.squadsEl.replaceChildren(
      ...squad_jobs.map((job, i) =>
        this.squadItem(
          i + 1,
          job,
          goddess_squads.includes(i + 1),
          unlocked.jobs,
          visibleJobChoices(unlocked.jobs, preferred, job, this.showLowerJobs),
          goddess_ids[i] ?? null,
          goddesses.map(({ id }) => id),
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

  private growthChart(group: ChartGroup, profile: SavedProfile): HTMLElement {
    const details = document.createElement("details");
    details.className = "chart-group growth-chart";
    details.open = this.growthChartOpen;
    const summary = document.createElement("summary");
    summary.id = "formation-growth-disclosure";
    const choices = growthChoices(profile);
    const available = readyCount(choices.map((choice) => growthNextRow(group, choice)));
    summary.textContent = `職・アビリティ・必殺技の育成（購入可 ${available}件）`;
    details.append(summary);
    details.addEventListener("toggle", () => {
      if (!details.isConnected || details.open === this.growthChartOpen) return;
      this.growthChartOpen = details.open;
      this.render();
      document.getElementById(summary.id)?.focus();
    });
    if (!this.growthChartOpen) return details;
    const key = (choice: GrowthChoice) => `${choice.kind}:${choice.id}`;
    const current = choices.find((choice) => key(choice) === this.growthChartId) ?? choices[0];
    if (current === undefined) return details;
    this.growthChartId = key(current);
    const label = document.createElement("label");
    label.className = "formation-picker";
    label.textContent = "育成する対象";
    const select = document.createElement("select");
    select.id = "formation-growth-chart";
    label.htmlFor = select.id;
    for (const [kind, name] of [
      ["job_level", "職業"],
      ["ability_level", "アビリティ"],
      ["ultimate_level", "必殺技"],
    ] as const) {
      const owned = choices.filter((choice) => choice.kind === kind);
      if (owned.length === 0) continue;
      const options = document.createElement("optgroup");
      options.label = name;
      for (const choice of owned) {
        const title = kind === "ability_level" ? abilityLabel(choice.id) : jobLabel(choice.id);
        options.append(
          new Option(
            `${title} Lv${choice.level}/${choice.cap}・${growthChoiceStatus(group, choice, profile.stars)}`,
            key(choice),
          ),
        );
      }
      select.append(options);
    }
    select.value = this.growthChartId;
    select.addEventListener("change", () => {
      if (!choices.some((choice) => key(choice) === select.value)) return;
      this.growthChartId = select.value;
      this.render();
      document.getElementById(select.id)?.focus();
    });
    label.append(select);
    const help = document.createElement("p");
    help.className = "formation-change";
    help.textContent =
      "共通条件を満たせば取得済みの対象だけを個別に育成できます。職業の効果は同系統で共有します。アビリティはMP育成後にラン中TPで強化できます。効果・価格は仮の値です。";
    const level = document.createElement("p");
    level.className = "formation-change";
    level.textContent = `Lv${current.level}/${current.cap}${current.level === current.cap ? "（上限）" : ""}`;
    details.append(label, level, help);
    const row = growthVisibleRow(profile, group, current);
    if (row !== undefined) {
      const list = document.createElement("ul");
      list.className = "formation-list";
      list.append(this.chartItem(row));
      details.append(list);
    }
    return details;
  }

  private goddessChart(
    group: ChartGroup,
    goddesses: ReturnType<typeof openGoddesses>,
    stars: number,
  ): HTMLElement {
    const details = document.createElement("details");
    details.className = "chart-group goddess-chart";
    details.open = this.goddessChartOpen;
    const summary = document.createElement("summary");
    summary.id = "formation-goddess-disclosure";
    const roster = goddessRoster();
    const available = goddessReadyCount(
      group,
      roster.map((entry) => entry.id),
    );
    summary.textContent = `女神の開放・育成（${goddesses.length}/${roster.length}人・購入可 ${available.total}件${available.shared ? `・共通${available.shared}含む` : ""}）`;
    details.append(summary);
    details.addEventListener("toggle", () => {
      // Ignore a queued toggle from the previous redraw or initial setting.
      if (!details.isConnected || details.open === this.goddessChartOpen) return;
      this.goddessChartOpen = details.open;
      this.render();
      document.getElementById(summary.id)?.focus();
    });
    // Keep unopened roster details out of the DOM as well as offscreen.
    if (!this.goddessChartOpen) return details;
    const label = document.createElement("label");
    label.className = "formation-picker";
    label.textContent = "育成する女神";
    const select = document.createElement("select");
    select.id = "formation-goddess-chart";
    label.htmlFor = select.id;
    for (const entry of roster) {
      select.add(
        new Option(
          `${goddessIdentityLabel(entry.id)}・${goddessRoleLabel(entry.id)}・${goddessChoiceStatus(group, entry.id, stars)}`,
          entry.id,
        ),
      );
    }
    select.value = this.goddessChartId;
    select.addEventListener("change", () => {
      const chosen = goddessRoster().find((entry) => entry.id === select.value);
      if (chosen === undefined) return;
      this.goddessChartId = chosen.id;
      this.goddessChartOpen = true;
      this.render();
      document.getElementById(select.id)?.focus();
    });
    label.append(select);
    const help = document.createElement("p");
    help.className = "formation-change";
    help.textContent =
      "手数は同じ女神の担当部隊で共有します。反応と手数を個別にMPで育成できます。判断の個性や戦闘力を直接強化するものではありません。";
    const entitlement = goddesses.find((g) => g.id === this.goddessChartId);
    const level = document.createElement("p");
    level.className = "formation-change";
    level.textContent =
      entitlement === undefined
        ? "未開放"
        : `手数 Lv${entitlement.capacity}/3・反応 Lv${entitlement.reaction}/3`;
    const list = document.createElement("ul");
    list.className = "formation-list";
    list.append(
      ...goddessVisibleRows(group, this.goddessChartId).map((row) => this.chartItem(row)),
    );
    details.append(label, level, help, list);
    return details;
  }

  private squadItem(
    squad: number,
    job: string,
    goddessOn: boolean,
    jobs: readonly string[],
    visibleJobs: readonly string[],
    goddessId: GoddessId | null,
    goddessIds: readonly GoddessId[],
  ): HTMLLIElement {
    const itemEl = document.createElement("li");
    itemEl.className = "formation-squad";
    if (jobs.length > 1) {
      itemEl.append(
        this.picker(
          `formation-job-${squad}`,
          `部隊${squad}の職`,
          job,
          visibleJobs,
          jobLabel,
          (next, value) => withSquadJob(next, squad, value),
        ),
      );
    } else {
      itemEl.append(`部隊${squad}・${jobLabel(job)}`);
    }
    itemEl.append(
      this.picker(
        `formation-goddess-${squad}`,
        `部隊${squad}の担当女神`,
        goddessId ?? "",
        ["", ...goddessIds],
        (id) => (id === "" ? "担当なし" : goddessIdentityLabel(id)),
        (next, value) => {
          const id = goddessIds.find((candidate) => candidate === value);
          return withAssignedGoddess(next, squad, id ?? null);
        },
      ),
    );
    const goddessName = goddessId === null ? "担当なし" : goddessIdentityLabel(goddessId);
    const goddessBtn = button(
      goddessId === null ? "担当なし" : `${goddessName}: ${goddessOn ? "ON" : "OFF"}`,
      () => {
        this.store.update((profile) => withGoddess(profile, squad, !goddessOn));
        this.render();
        // The list was made anew.
        document.getElementById(`formation-goddess-toggle-${squad}`)?.focus();
      },
    );
    goddessBtn.id = `formation-goddess-toggle-${squad}`;
    goddessBtn.disabled = goddessId === null;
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
          const updated = this.chartEl.querySelector<HTMLElement>(`[data-item="${row.id}"]`);
          if (updated !== null) updated.focus();
          else
            document
              .getElementById(
                row.id.startsWith("goddess_")
                  ? "formation-goddess-chart"
                  : "formation-growth-chart",
              )
              ?.focus();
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
