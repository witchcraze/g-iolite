import type { OrderKindName, View } from "@g-iolite/core";
import { allAdjutantsOn, squadCountOf, type RunClientState } from "./client.js";
import { extractForecasts } from "./forecasts.js";
import { formatGameTime, jobLabel, nodeLabel, orderLabel, squadPower } from "./labels.js";
import { LOG_LEVELS, type LogLevel, type NoticeLog } from "./log.js";

export { formatGameTime } from "./labels.js";

export interface HudCallbacks {
  readonly onRestart: () => void;
  readonly onSelectSquad: (squad: 1 | 2 | 3 | 4) => void;
  readonly onSetOrderMode: (mode: OrderKindName) => void;
  readonly onGatherGuild: () => void;
  readonly onBuyNode: (node: string, job?: string) => void;
  readonly onOpenResultModal: () => void;
  readonly onToggleLogLevel: (level: LogLevel) => void;
  readonly onToggleSquadAdjutant: (squad: 1 | 2 | 3 | 4) => void;
  readonly onToggleAllAdjutants: () => void;
}

export interface HudUiState {
  readonly selectedSquad: 1 | 2 | 3 | 4;
  readonly orderMode: OrderKindName;
  readonly upgradeOpen: boolean;
}

const LOG_LEVEL_LABELS: Readonly<Record<LogLevel, string>> = {
  error: "ERROR",
  warn: "WARN",
  info: "INFO",
};

const JOB_CHANGE_NOTE = "部隊の1人を選んだ職に変える";

/** How long the notice line of a phone shows a message. */
const NOTICE_MS = 4000;

/**
 * Sets a button's label with its key, which a phone does not show (styles.css, #258),
 * and returns the label's element. Change a label there: replacing the button's elements
 * under a held pointer loses the click.
 */
function setKeyedLabel(btn: HTMLButtonElement, label: string, key: string): HTMLSpanElement {
  const name = document.createElement("span");
  name.textContent = label;
  const hint = document.createElement("span");
  hint.className = "key-hint";
  hint.textContent = ` (${key})`;
  btn.textContent = "";
  btn.append(name, hint);
  return name;
}

/**
 * Whether the squad has someone who can change to the job now: standing, not
 * stopped by an earlier change, and in another job, all as the View says (#199).
 */
function hasJobChangeCandidate(view: View, squad: number, job: string): boolean {
  return view.adventurers.some(
    (a) => a.squad === squad && !a.downed && a.stopped_until === undefined && a.job !== job,
  );
}

/**
 * Overlay HUD controller managing:
 * - Corner run status (View/Result values + command cap + FPS; seed and setup preset are hidden from players)
 * - Screen-edge forecast panel (Hikui, nests, enemy spawns)
 * - Bottom squad & move-mode command bar with per-squad and all-squads goddess (adjutant) toggles (#66)
 * - Collapsible upgrade tree drawer (View costs only, zero client-side rule math)
 * - Color-coded leveled notice log with per-level visibility toggles
 *
 * On a phone held upright, styles.css stacks the panels around the map, and the
 * finer numbers and the legend wait behind 詳細 (#258).
 */
export class HudController {
  private readonly hudRoot: HTMLElement;
  private readonly forecastRoot: HTMLElement;
  private readonly commandRoot: HTMLElement;
  private readonly upgradeRoot: HTMLElement;
  private readonly logRoot: HTMLElement;
  private readonly callbacks: HudCallbacks;

  // Top-left HUD elements
  private badgeEl!: HTMLSpanElement;
  private timeEl!: HTMLSpanElement;
  private stageEl!: HTMLSpanElement;
  private lootEl!: HTMLSpanElement;
  private durabilityEl!: HTMLSpanElement;
  private killsEl!: HTMLSpanElement;
  private nestsEl!: HTMLSpanElement;
  private advEl!: HTMLSpanElement;
  private cmdCapEl!: HTMLSpanElement;
  private fpsEl!: HTMLSpanElement;
  private errorBoxEl!: HTMLDivElement;
  private showResultBtn!: HTMLButtonElement;
  private upgradeToggleBtn!: HTMLButtonElement;
  private detailsBtn!: HTMLButtonElement;
  private noticeEl!: HTMLSpanElement;
  private noticeId = 0;
  private noticeUntil = 0;

  // Forecast edge panel
  private forecastListEl!: HTMLDivElement;

  // Command bar
  private readonly squadSlots: HTMLElement[] = [];
  private readonly squadButtons: HTMLButtonElement[] = [];
  private readonly squadAdjutantBadges: HTMLSpanElement[] = [];
  private readonly squadAdjutantButtons: HTMLButtonElement[] = [];
  private moveModeBtn!: HTMLButtonElement;
  private runModeBtn!: HTMLButtonElement;
  private gatherBtn!: HTMLButtonElement;
  private allAdjutantBtn!: HTMLButtonElement;
  private allAdjutantLabelEl!: HTMLSpanElement;
  private commandHintEl!: HTMLSpanElement;

  // Upgrade tree drawer
  private upgradeTitleEl!: HTMLSpanElement;
  private upgradeLootEl!: HTMLSpanElement;
  private upgradeAdjutantNoticeEl!: HTMLDivElement;
  private recruitBtn!: HTMLButtonElement;
  private recruitCostEl!: HTMLSpanElement;
  private recruitSubEl!: HTMLSpanElement;
  private upgradeBtn!: HTMLButtonElement;
  private upgradeCostEl!: HTMLSpanElement;
  private upgradeSubEl!: HTMLSpanElement;
  private reviveBtn!: HTMLButtonElement;
  private reviveCostEl!: HTMLSpanElement;
  private reviveSubEl!: HTMLSpanElement;
  private jobChangeCostEl!: HTMLSpanElement;
  private jobChangeSubEl!: HTMLSpanElement;
  private jobButtonsWrapEl!: HTMLDivElement;
  private renderedJobKey = "";

  // Notice log panel
  private readonly logFilterBtns = new Map<LogLevel, HTMLButtonElement>();
  private logListEl!: HTMLDivElement;
  private logCollapsed = false;
  private lastLogRevision = -1;
  private lastLogCollapsed = false;
  private logCollapseBtn!: HTMLButtonElement;

  constructor(
    roots: {
      readonly hudRoot: HTMLElement;
      readonly forecastRoot: HTMLElement;
      readonly commandRoot: HTMLElement;
      readonly upgradeRoot: HTMLElement;
      readonly logRoot: HTMLElement;
    },
    callbacks: HudCallbacks,
  ) {
    this.hudRoot = roots.hudRoot;
    this.forecastRoot = roots.forecastRoot;
    this.commandRoot = roots.commandRoot;
    this.upgradeRoot = roots.upgradeRoot;
    this.logRoot = roots.logRoot;
    this.callbacks = callbacks;
    this.mount();
  }

  update(state: RunClientState, ui: HudUiState, log: NoticeLog, fps: number): void {
    this.updateCornerHud(state, ui, fps);
    this.updateForecasts(state.view);
    this.updateCommandBar(state, ui);
    this.updateUpgradePanel(state, ui);
    this.updateNotice(log);
    this.updateLogPanel(log);
  }

  private updateCornerHud(state: RunClientState, ui: HudUiState, fps: number): void {
    if (state.status === "ended" && state.result !== null) {
      this.badgeEl.textContent = state.result.won ? "完走" : "敗北";
      this.badgeEl.className = state.result.won ? "hud-badge ended-win" : "hud-badge ended-loss";
    } else if (state.status === "error") {
      this.badgeEl.textContent = "エラー";
      this.badgeEl.className = "hud-badge ended-loss";
    } else if (state.status === "running") {
      this.badgeEl.textContent = "実行中";
      this.badgeEl.className = "hud-badge";
    } else {
      this.badgeEl.textContent = "待機中";
      this.badgeEl.className = "hud-badge";
    }

    this.timeEl.textContent = formatGameTime(state.tick);
    this.fpsEl.textContent = fps > 0 ? `${Math.round(fps)} fps` : "—";

    const view = state.view;
    if (view !== null) {
      this.stageEl.textContent = `${view.depth}（${view.depth_gauge}/${view.depth_need}${view.depth_stopped ? "・停止中" : ""}）`;
      this.lootEl.textContent = String(view.loot);
      this.durabilityEl.textContent = String(view.guild_durability);
      this.killsEl.textContent = String(view.kills);
      this.nestsEl.textContent = String(view.nests_destroyed);
      let alive = 0;
      for (const adv of view.adventurers) {
        if (!adv.downed) {
          alive++;
        }
      }
      this.advEl.textContent = `${alive} / ${view.adventurers.length}`;
      this.cmdCapEl.textContent = `${view.commands_used} / ${view.command_cap}`;
      this.cmdCapEl.classList.toggle("cap-reached", view.commands_used >= view.command_cap);
    } else {
      this.stageEl.textContent = "—";
      this.lootEl.textContent = "—";
      this.durabilityEl.textContent = "—";
      this.killsEl.textContent = "—";
      this.nestsEl.textContent = "—";
      this.advEl.textContent = "—";
      this.cmdCapEl.textContent = "—";
      this.cmdCapEl.classList.remove("cap-reached");
    }

    this.showResultBtn.hidden = state.result === null;
    this.upgradeToggleBtn.classList.toggle("active", ui.upgradeOpen);

    if (state.error !== null) {
      this.errorBoxEl.hidden = false;
      this.errorBoxEl.textContent = state.error;
    } else {
      this.errorBoxEl.hidden = true;
    }
  }

  private updateForecasts(view: View | null): void {
    if (view === null) {
      this.forecastRoot.hidden = true;
      return;
    }
    const items = extractForecasts(view);
    if (items.length === 0) {
      this.forecastRoot.hidden = true;
      return;
    }
    this.forecastRoot.hidden = false;
    this.forecastListEl.innerHTML = "";
    for (const item of items) {
      const row = document.createElement("div");
      row.className = `forecast-item forecast-${item.kind}`;
      const head = document.createElement("div");
      head.className = "forecast-head";
      const title = document.createElement("span");
      title.className = "forecast-title";
      title.textContent = item.title;
      const countdown = document.createElement("span");
      countdown.className = "forecast-time";
      countdown.textContent = `あと ${item.remainingLabel}`;
      head.append(title, countdown);

      const detail = document.createElement("div");
      detail.className = "forecast-detail";
      detail.textContent = item.detail;
      row.append(head, detail);
      this.forecastListEl.append(row);
    }
  }

  private updateCommandBar(state: RunClientState, ui: HudUiState): void {
    const view = state.view;
    const isRunning = state.status === "running";
    const adjutantSquads = state.adjutantSquads;
    const selectedAdjutantOn = Boolean(adjutantSquads[ui.selectedSquad - 1]);
    const canControlSelected = isRunning && !selectedAdjutantOn;

    // Only the squads the run's setup has are shown (#121).
    const squads = squadCountOf(state);
    for (let i = 0; i < this.squadButtons.length; i++) {
      const btn = this.squadButtons[i]!;
      this.squadSlots[i]!.hidden = i >= squads;
      const badge = this.squadAdjutantBadges[i]!;
      const toggleBtn = this.squadAdjutantButtons[i]!;
      const squadNum = i + 1;
      const adjOn = Boolean(adjutantSquads[i]);

      btn.classList.toggle("selected", ui.selectedSquad === squadNum);
      btn.classList.toggle("adjutant-on", adjOn);
      badge.hidden = !adjOn;

      toggleBtn.disabled = !isRunning;
      toggleBtn.classList.toggle("active", adjOn);
      toggleBtn.setAttribute("aria-pressed", adjOn ? "true" : "false");
      toggleBtn.textContent = adjOn ? "女神: ON" : "女神: OFF";

      const sq = view?.squads[i];
      const titleEl = btn.querySelector(".squad-btn-name");
      const metaEl = btn.querySelector(".squad-btn-meta");
      const levelEl = btn.querySelector(".squad-btn-level");
      const statsEl = btn.querySelector(".squad-btn-stats");
      const power = view !== null ? squadPower(view, squadNum) : undefined;
      if (levelEl && statsEl) {
        levelEl.textContent = power?.level ?? "—";
        statsEl.textContent = power?.stats ?? "—";
      }
      if (titleEl && metaEl) {
        if (sq) {
          titleEl.textContent = `部隊${squadNum}・${jobLabel(sq.job)}`;
          const downedPart = sq.downed > 0 ? ` (倒${sq.downed})` : "";
          metaEl.textContent = `${sq.members}人${downedPart}・${sq.order === "run" ? "戦闘なし" : "戦闘あり"}`;
        } else {
          titleEl.textContent = `部隊${squadNum}`;
          metaEl.textContent = "—";
        }
      }
    }

    const allOn = allAdjutantsOn(state);
    this.allAdjutantBtn.disabled = !isRunning;
    this.allAdjutantBtn.classList.toggle("active", allOn);
    this.allAdjutantBtn.setAttribute("aria-pressed", allOn ? "true" : "false");
    this.allAdjutantLabelEl.textContent = allOn ? "全女神 OFF" : "全女神 ON";

    this.moveModeBtn.classList.toggle("active", ui.orderMode === "move");
    this.runModeBtn.classList.toggle("active", ui.orderMode === "run");
    this.moveModeBtn.disabled = !canControlSelected;
    this.runModeBtn.disabled = !canControlSelected;
    this.gatherBtn.disabled = !canControlSelected;

    this.commandHintEl.textContent = selectedAdjutantOn
      ? "女神が操作中（A またはスイッチでオフにすると手動操作できます）"
      : "マップをクリックして行き先を指定";
    this.commandHintEl.classList.toggle("adjutant-locked", selectedAdjutantOn);
  }

  private updateUpgradePanel(state: RunClientState, ui: HudUiState): void {
    this.upgradeRoot.hidden = !ui.upgradeOpen;
    if (!ui.upgradeOpen) {
      return;
    }

    const view = state.view;
    const isRunning = state.status === "running";
    const selectedAdjutantOn = Boolean(state.adjutantSquads[ui.selectedSquad - 1]);
    const canControlSelected = isRunning && !selectedAdjutantOn;
    const sq = view?.squads[ui.selectedSquad - 1] ?? null;

    this.upgradeTitleEl.textContent = `強化ツリー — 部隊${ui.selectedSquad}`;
    this.upgradeLootEl.textContent = view !== null ? `ともしび: ${view.loot}` : "ともしび: —";
    this.upgradeAdjutantNoticeEl.hidden = !selectedAdjutantOn;

    if (view !== null && sq !== null) {
      // A squad at the setup's per-squad limit cannot recruit (#121), and nobody
      // can at the limit for all squads, where the View's cost is 0 (#199).
      const squadFull = view.squad_limit !== undefined && sq.members >= view.squad_limit;
      const allFull = view.recruit_cost === 0;
      this.recruitCostEl.textContent = squadFull || allFull ? "—" : String(view.recruit_cost);
      this.recruitSubEl.textContent = allFull
        ? `冒険者の人数が上限です（全部隊で${view.adventurers.length}人）`
        : squadFull
          ? `部隊の人数が上限です（${sq.members}/${view.squad_limit}人）`
          : `${jobLabel(sq.job)}を1人追加（現在 ${sq.members}人）`;
      this.recruitBtn.disabled = !canControlSelected || squadFull || allFull;
      this.recruitBtn.classList.toggle("unaffordable", view.loot < view.recruit_cost);

      // Nobody to upgrade or to revive is not the same as too little loot (#249).
      // The View's cost for an empty squad is 0.
      this.upgradeCostEl.textContent = sq.members === 0 ? "—" : String(sq.upgrade_cost);
      const power = squadPower(view, ui.selectedSquad);
      this.upgradeSubEl.textContent =
        power === undefined
          ? `部隊${ui.selectedSquad}に強化できる冒険者がいません`
          : `部隊${ui.selectedSquad}の全員を1Lv強化（今 ${power.level}・${power.stats}）`;
      this.upgradeBtn.disabled = !canControlSelected || sq.members === 0;
      this.upgradeBtn.classList.toggle("unaffordable", view.loot < sq.upgrade_cost);

      this.reviveCostEl.textContent = String(view.revive_cost);
      this.reviveSubEl.textContent =
        sq.downed === 0 ? "倒れている冒険者がいません" : `倒れている冒険者: ${sq.downed}人`;
      this.reviveBtn.disabled = !canControlSelected || sq.downed === 0;
      this.reviveBtn.classList.toggle("unaffordable", view.loot < view.revive_cost);

      this.jobChangeCostEl.textContent = String(view.job_change_cost);

      const unlockedJobs = state.setup?.unlocked.jobs ?? ["warrior", "archer", "mage", "priest"];
      const key = unlockedJobs.join(",");
      if (key !== this.renderedJobKey) {
        this.renderedJobKey = key;
        this.jobButtonsWrapEl.innerHTML = "";
        for (const job of unlockedJobs) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "job-change-btn";
          btn.dataset.job = job;
          btn.textContent = jobLabel(job);
          btn.addEventListener("click", () => {
            this.callbacks.onBuyNode("job_change", job);
          });
          this.jobButtonsWrapEl.append(btn);
        }
      }

      const unaffordableJob = view.loot < view.job_change_cost;
      const noCandidate: string[] = [];
      for (const child of Array.from(this.jobButtonsWrapEl.children)) {
        if (child instanceof HTMLButtonElement) {
          const job = child.dataset.job ?? "";
          const nobody = !hasJobChangeCandidate(view, ui.selectedSquad, job);
          if (nobody) {
            noCandidate.push(jobLabel(job));
          }
          child.disabled = !canControlSelected || nobody;
          child.classList.toggle("unaffordable", unaffordableJob);
        }
      }
      // Always one line: the panel grows upward, so a line that comes and goes
      // would move the buttons above it under the pointer.
      this.jobChangeSubEl.textContent =
        noCandidate.length === 0
          ? JOB_CHANGE_NOTE
          : noCandidate.length === 1
            ? `${noCandidate[0]}に転職できる冒険者がいません`
            : "転職できる冒険者がいません";
    } else {
      this.recruitCostEl.textContent = "—";
      this.upgradeCostEl.textContent = "—";
      this.upgradeSubEl.textContent = `部隊${ui.selectedSquad}の全員を1Lv強化`;
      this.reviveCostEl.textContent = "—";
      this.jobChangeCostEl.textContent = "—";
      this.jobChangeSubEl.textContent = JOB_CHANGE_NOTE;
      this.recruitBtn.disabled = true;
      this.upgradeBtn.disabled = true;
      this.reviveBtn.disabled = true;
      for (const child of Array.from(this.jobButtonsWrapEl.children)) {
        if (child instanceof HTMLButtonElement) {
          child.disabled = true;
          child.classList.remove("unaffordable");
        }
      }
    }
  }

  /** Shows the newest warning or error for a while where a phone has no log (styles.css, #258). */
  private updateNotice(log: NoticeLog): void {
    const newest = log.allEntries().find((entry) => entry.level !== "info");
    const now = performance.now();
    if (newest !== undefined && newest.id !== this.noticeId) {
      this.noticeId = newest.id;
      this.noticeUntil = now + NOTICE_MS;
    }
    this.noticeEl.textContent =
      newest !== undefined && now < this.noticeUntil ? newest.message : "";
  }

  private updateLogPanel(log: NoticeLog): void {
    const rev = log.version();
    if (rev === this.lastLogRevision && this.logCollapsed === this.lastLogCollapsed) {
      return;
    }
    this.lastLogRevision = rev;
    this.lastLogCollapsed = this.logCollapsed;

    for (const level of LOG_LEVELS) {
      const btn = this.logFilterBtns.get(level);
      if (btn) {
        btn.classList.toggle("active", log.isLevelVisible(level));
      }
    }

    this.logListEl.hidden = this.logCollapsed;
    this.logCollapseBtn.textContent = this.logCollapsed ? "開く" : "畳む";
    if (this.logCollapsed) {
      return;
    }

    const entries = log.visibleEntries().slice(0, 12);
    this.logListEl.innerHTML = "";
    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "log-empty";
      empty.textContent = "表示中のログはありません";
      this.logListEl.append(empty);
      return;
    }
    for (const entry of entries) {
      const row = document.createElement("div");
      row.className = `log-row log-${entry.level}`;
      const time = document.createElement("span");
      time.className = "log-time";
      time.textContent = formatGameTime(entry.tick);
      const tag = document.createElement("span");
      tag.className = `log-tag log-tag-${entry.level}`;
      tag.textContent = LOG_LEVEL_LABELS[entry.level];
      const msg = document.createElement("span");
      msg.className = "log-msg";
      msg.textContent = entry.message;
      row.append(time, tag, msg);
      this.logListEl.append(row);
    }
  }

  private mount(): void {
    this.mountCornerHud();
    this.mountForecastPanel();
    this.mountCommandBar();
    this.mountUpgradePanel();
    this.mountLogPanel();
  }

  private mountCornerHud(): void {
    this.hudRoot.innerHTML = "";

    const header = document.createElement("div");
    header.className = "hud-header";
    const title = document.createElement("span");
    title.className = "hud-title";
    title.textContent = "g-iolite (試作)";
    this.badgeEl = document.createElement("span");
    this.badgeEl.className = "hud-badge";
    this.badgeEl.textContent = "待機中";
    header.append(title, this.badgeEl);

    const grid = document.createElement("div");
    grid.className = "hud-grid";
    this.timeEl = this.addRow(grid, "経過時間");
    this.stageEl = this.addRow(grid, "夜の深さ（段）");
    this.lootEl = this.addRow(grid, "ともしび");
    this.durabilityEl = this.addRow(grid, "出張所耐久");
    this.killsEl = this.addRow(grid, "撃破数", true);
    this.nestsEl = this.addRow(grid, "破壊した闇だまり", true);
    this.advEl = this.addRow(grid, "冒険者（生存/計）", true);
    this.cmdCapEl = this.addRow(grid, "手数（今分/上限）", true);
    this.fpsEl = this.addRow(grid, "描画", true);

    this.errorBoxEl = document.createElement("div");
    this.errorBoxEl.className = "hud-error";
    this.errorBoxEl.hidden = true;

    const actions = document.createElement("div");
    actions.className = "hud-actions";

    this.upgradeToggleBtn = document.createElement("button");
    this.upgradeToggleBtn.type = "button";
    this.upgradeToggleBtn.className = "hud-button";
    setKeyedLabel(this.upgradeToggleBtn, "強化ツリー", "U");

    const restartBtn = document.createElement("button");
    restartBtn.type = "button";
    restartBtn.className = "hud-button hud-detail";
    restartBtn.textContent = "新しいラン";
    restartBtn.addEventListener("click", () => {
      this.callbacks.onRestart();
    });

    this.showResultBtn = document.createElement("button");
    this.showResultBtn.type = "button";
    this.showResultBtn.className = "hud-button primary";
    this.showResultBtn.textContent = "結果内訳";
    this.showResultBtn.hidden = true;
    this.showResultBtn.addEventListener("click", () => {
      this.callbacks.onOpenResultModal();
    });

    this.detailsBtn = document.createElement("button");
    this.detailsBtn.type = "button";
    this.detailsBtn.className = "hud-button hud-details-btn";
    this.detailsBtn.textContent = "詳細";
    this.detailsBtn.setAttribute("aria-expanded", "false");
    this.detailsBtn.addEventListener("click", () => {
      const open = this.hudRoot.classList.toggle("details-open");
      this.detailsBtn.classList.toggle("active", open);
      this.detailsBtn.setAttribute("aria-expanded", String(open));
    });

    this.noticeEl = document.createElement("span");
    this.noticeEl.className = "hud-notice";

    actions.append(
      this.upgradeToggleBtn,
      this.detailsBtn,
      restartBtn,
      this.showResultBtn,
      this.noticeEl,
    );

    const legend = document.createElement("div");
    legend.className = "hud-legend";
    const legendItems: readonly (readonly [string, string])[] = [
      ["#38bdf8", "出張所"],
      ["#c084fc", "闇だまり"],
      ["#f87171", "敵"],
      ["#fb923c", "灯喰い(下段)"],
      ["#facc15", "灯喰い"],
      ["#4ade80", "冒険者"],
      ["#64748b", "通れない所"],
      ["#3f3a24", "遅くなる所"],
      ["#7f3b45", "敵の道筋"],
    ];
    for (const [color, label] of legendItems) {
      const item = document.createElement("span");
      item.className = "legend-item";
      const swatch = document.createElement("span");
      swatch.className = "legend-swatch";
      swatch.style.backgroundColor = color;
      item.append(swatch, document.createTextNode(label));
      legend.append(item);
    }

    this.hudRoot.append(header, grid, this.errorBoxEl, actions, legend);
  }

  bindUpgradeToggle(onToggle: () => void): void {
    this.upgradeToggleBtn.addEventListener("click", onToggle);
  }

  private mountForecastPanel(): void {
    this.forecastRoot.innerHTML = "";
    this.forecastRoot.hidden = true;

    const header = document.createElement("div");
    header.className = "panel-header";
    header.textContent = "出現予告";

    this.forecastListEl = document.createElement("div");
    this.forecastListEl.className = "forecast-list";
    this.forecastRoot.append(header, this.forecastListEl);
  }

  private mountCommandBar(): void {
    this.commandRoot.innerHTML = "";

    const squadRow = document.createElement("div");
    squadRow.className = "squad-row";
    for (let q = 1 as 1 | 2 | 3 | 4; q <= 4; q = (q + 1) as 1 | 2 | 3 | 4) {
      const squadNum = q;
      const slot = document.createElement("div");
      slot.className = "squad-slot";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `squad-btn squad-color-${squadNum}`;
      btn.dataset.squad = String(squadNum);

      const head = document.createElement("div");
      head.className = "squad-btn-head";
      const title = document.createElement("span");
      title.className = "squad-btn-title";
      const key = document.createElement("span");
      key.className = "key-hint";
      key.textContent = `[${squadNum}] `;
      const name = document.createElement("span");
      name.className = "squad-btn-name";
      name.textContent = `部隊${squadNum}`;
      title.append(key, name);
      const adjBadge = document.createElement("span");
      adjBadge.className = "squad-adjutant-badge";
      adjBadge.textContent = "女神";
      adjBadge.hidden = true;
      head.append(title, adjBadge);

      const meta = document.createElement("span");
      meta.className = "squad-btn-meta";
      meta.textContent = "—";
      const level = document.createElement("span");
      level.className = "squad-btn-level";
      level.textContent = "—";
      const stats = document.createElement("span");
      stats.className = "squad-btn-stats";
      stats.textContent = "—";
      btn.append(head, meta, level, stats);
      btn.addEventListener("click", () => {
        this.callbacks.onSelectSquad(squadNum);
      });

      const adjBtn = document.createElement("button");
      adjBtn.type = "button";
      adjBtn.className = "squad-adjutant-btn";
      adjBtn.dataset.squad = String(squadNum);
      adjBtn.textContent = "女神: OFF";
      adjBtn.setAttribute("aria-pressed", "false");
      adjBtn.addEventListener("click", () => {
        this.callbacks.onToggleSquadAdjutant(squadNum);
      });

      this.squadSlots.push(slot);
      this.squadButtons.push(btn);
      this.squadAdjutantBadges.push(adjBadge);
      this.squadAdjutantButtons.push(adjBtn);
      slot.append(btn, adjBtn);
      squadRow.append(slot);
    }

    const modeRow = document.createElement("div");
    modeRow.className = "mode-row";

    this.moveModeBtn = document.createElement("button");
    this.moveModeBtn.type = "button";
    this.moveModeBtn.className = "mode-btn active";
    setKeyedLabel(this.moveModeBtn, orderLabel("move"), "M");
    this.moveModeBtn.addEventListener("click", () => {
      this.callbacks.onSetOrderMode("move");
    });

    this.runModeBtn = document.createElement("button");
    this.runModeBtn.type = "button";
    this.runModeBtn.className = "mode-btn";
    setKeyedLabel(this.runModeBtn, orderLabel("run"), "R");
    this.runModeBtn.addEventListener("click", () => {
      this.callbacks.onSetOrderMode("run");
    });

    this.gatherBtn = document.createElement("button");
    this.gatherBtn.type = "button";
    this.gatherBtn.className = "mode-btn";
    setKeyedLabel(this.gatherBtn, "出張所へ集結", "G");
    this.gatherBtn.addEventListener("click", () => {
      this.callbacks.onGatherGuild();
    });

    this.allAdjutantBtn = document.createElement("button");
    this.allAdjutantBtn.type = "button";
    this.allAdjutantBtn.className = "mode-btn all-adjutant-btn";
    this.allAdjutantLabelEl = setKeyedLabel(this.allAdjutantBtn, "全女神 ON", "Shift+A");
    this.allAdjutantBtn.setAttribute("aria-pressed", "false");
    this.allAdjutantBtn.addEventListener("click", () => {
      this.callbacks.onToggleAllAdjutants();
    });

    this.commandHintEl = document.createElement("span");
    this.commandHintEl.className = "command-hint";
    this.commandHintEl.textContent = "マップをクリックして行き先を指定";

    modeRow.append(
      this.moveModeBtn,
      this.runModeBtn,
      this.gatherBtn,
      this.allAdjutantBtn,
      this.commandHintEl,
    );
    this.commandRoot.append(squadRow, modeRow);
  }

  private mountUpgradePanel(): void {
    this.upgradeRoot.innerHTML = "";
    this.upgradeRoot.hidden = true;

    const header = document.createElement("div");
    header.className = "panel-header upgrade-header";
    this.upgradeTitleEl = document.createElement("span");
    this.upgradeTitleEl.textContent = "強化ツリー";
    this.upgradeLootEl = document.createElement("span");
    this.upgradeLootEl.className = "upgrade-loot";
    this.upgradeLootEl.textContent = "ともしび: —";
    header.append(this.upgradeTitleEl, this.upgradeLootEl);

    this.upgradeAdjutantNoticeEl = document.createElement("div");
    this.upgradeAdjutantNoticeEl.className = "upgrade-adjutant-notice";
    this.upgradeAdjutantNoticeEl.textContent = "女神が操作中（オフにすると手動で購入できます）";
    this.upgradeAdjutantNoticeEl.hidden = true;

    const list = document.createElement("div");
    list.className = "upgrade-list";

    const recruitCard = this.createNodeButton(nodeLabel("recruit"), () => {
      this.callbacks.onBuyNode("recruit");
    });
    this.recruitBtn = recruitCard.btn;
    this.recruitCostEl = recruitCard.costEl;
    this.recruitSubEl = recruitCard.subEl;

    const upgradeCard = this.createNodeButton(nodeLabel("upgrade"), () => {
      this.callbacks.onBuyNode("upgrade");
    });
    this.upgradeBtn = upgradeCard.btn;
    this.upgradeCostEl = upgradeCard.costEl;
    this.upgradeSubEl = upgradeCard.subEl;
    this.upgradeSubEl.className = "upgrade-node-sub two-lines";

    const reviveCard = this.createNodeButton(nodeLabel("revive"), () => {
      this.callbacks.onBuyNode("revive");
    });
    this.reviveBtn = reviveCard.btn;
    this.reviveCostEl = reviveCard.costEl;
    this.reviveSubEl = reviveCard.subEl;

    const jobBox = document.createElement("div");
    jobBox.className = "upgrade-job-box";
    const jobHead = document.createElement("div");
    jobHead.className = "upgrade-node-head";
    const jobName = document.createElement("span");
    jobName.className = "upgrade-node-name";
    jobName.textContent = nodeLabel("job_change");
    this.jobChangeCostEl = document.createElement("span");
    this.jobChangeCostEl.className = "upgrade-node-cost";
    this.jobChangeCostEl.textContent = "—";
    jobHead.append(jobName, this.jobChangeCostEl);
    this.jobChangeSubEl = document.createElement("span");
    this.jobChangeSubEl.className = "upgrade-node-sub";
    this.jobChangeSubEl.textContent = JOB_CHANGE_NOTE;

    this.jobButtonsWrapEl = document.createElement("div");
    this.jobButtonsWrapEl.className = "job-buttons-wrap";
    jobBox.append(jobHead, this.jobChangeSubEl, this.jobButtonsWrapEl);

    list.append(this.recruitBtn, this.upgradeBtn, jobBox, this.reviveBtn);
    this.upgradeRoot.append(header, this.upgradeAdjutantNoticeEl, list);
  }

  private createNodeButton(
    name: string,
    onClick: () => void,
  ): {
    btn: HTMLButtonElement;
    costEl: HTMLSpanElement;
    subEl: HTMLSpanElement;
  } {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "upgrade-node-btn";
    const head = document.createElement("div");
    head.className = "upgrade-node-head";
    const nameEl = document.createElement("span");
    nameEl.className = "upgrade-node-name";
    nameEl.textContent = name;
    const costEl = document.createElement("span");
    costEl.className = "upgrade-node-cost";
    costEl.textContent = "—";
    head.append(nameEl, costEl);

    const subEl = document.createElement("span");
    subEl.className = "upgrade-node-sub";
    subEl.textContent = "";
    btn.append(head, subEl);
    btn.addEventListener("click", onClick);
    return { btn, costEl, subEl };
  }

  private mountLogPanel(): void {
    this.logRoot.innerHTML = "";

    const header = document.createElement("div");
    header.className = "log-header";
    const title = document.createElement("span");
    title.className = "panel-header-inline";
    title.textContent = "ログ";

    const filters = document.createElement("div");
    filters.className = "log-filters";
    for (const level of LOG_LEVELS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `log-filter-btn log-filter-${level} active`;
      btn.textContent = LOG_LEVEL_LABELS[level];
      btn.addEventListener("click", () => {
        this.callbacks.onToggleLogLevel(level);
      });
      this.logFilterBtns.set(level, btn);
      filters.append(btn);
    }

    this.logCollapseBtn = document.createElement("button");
    this.logCollapseBtn.type = "button";
    this.logCollapseBtn.className = "log-collapse-btn";
    this.logCollapseBtn.textContent = "畳む";
    this.logCollapseBtn.addEventListener("click", () => {
      this.logCollapsed = !this.logCollapsed;
      this.logListEl.hidden = this.logCollapsed;
      this.logCollapseBtn.textContent = this.logCollapsed ? "開く" : "畳む";
    });

    header.append(title, filters, this.logCollapseBtn);

    this.logListEl = document.createElement("div");
    this.logListEl.className = "log-list";
    this.logRoot.append(header, this.logListEl);
  }

  /** Adds a label and its value. A phone shows a `detail` only behind 詳細. */
  private addRow(parent: HTMLElement, labelText: string, detail = false): HTMLSpanElement {
    const extra = detail ? " hud-detail" : "";
    const label = document.createElement("span");
    label.className = `hud-label${extra}`;
    label.textContent = labelText;
    const value = document.createElement("span");
    value.className = `hud-value${extra}`;
    value.textContent = "—";
    parent.append(label, value);
    return value;
  }
}
