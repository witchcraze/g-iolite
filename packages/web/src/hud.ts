import { MS_PER_TICK } from "@g-iolite/session";
import type { RunClientState } from "./client.js";

const TICKS_PER_SECOND = 1000 / MS_PER_TICK;

/** Formats simulation ticks (10 ticks/s) as MM:SS.t without recalculating game rules. */
export function formatGameTime(tick: number): string {
  const safeTick = Math.max(0, Math.trunc(tick));
  const totalTenths = Math.trunc((safeTick * 10) / TICKS_PER_SECOND);
  const tenths = totalTenths % 10;
  const totalSeconds = Math.trunc(totalTenths / 10);
  const seconds = totalSeconds % 60;
  const minutes = Math.trunc(totalSeconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

/**
 * Minimal corner overlay displaying only View/Result fields and FPS.
 * Does not perform any game rule calculations (0002 §9.1).
 */
export class HudController {
  private readonly root: HTMLElement;
  private readonly onRestart: () => void;

  private badgeEl!: HTMLSpanElement;
  private seedEl!: HTMLSpanElement;
  private timeEl!: HTMLSpanElement;
  private stageEl!: HTMLSpanElement;
  private lootEl!: HTMLSpanElement;
  private durabilityEl!: HTMLSpanElement;
  private killsEl!: HTMLSpanElement;
  private nestsEl!: HTMLSpanElement;
  private advEl!: HTMLSpanElement;
  private fpsEl!: HTMLSpanElement;
  private resultBoxEl!: HTMLDivElement;
  private outcomeEl!: HTMLSpanElement;
  private scoreEl!: HTMLSpanElement;
  private hashEl!: HTMLSpanElement;
  private errorBoxEl!: HTMLDivElement;

  constructor(root: HTMLElement, onRestart: () => void) {
    this.root = root;
    this.onRestart = onRestart;
    this.mount();
  }

  update(state: RunClientState, fps: number): void {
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

    this.seedEl.textContent = String(state.seed);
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
    } else {
      this.stageEl.textContent = "—";
      this.lootEl.textContent = "—";
      this.durabilityEl.textContent = "—";
      this.killsEl.textContent = "—";
      this.nestsEl.textContent = "—";
      this.advEl.textContent = "—";
    }

    if (state.result !== null) {
      this.resultBoxEl.hidden = false;
      this.outcomeEl.textContent = `${state.result.won ? "完走（15分）" : "敗北"}・夜の深さ ${state.result.depth}・灯喰い ${state.result.apex_kills}体`;
      this.scoreEl.textContent = String(state.result.score);
      this.hashEl.textContent = state.result.hash;
    } else {
      this.resultBoxEl.hidden = true;
    }

    if (state.error !== null) {
      this.errorBoxEl.hidden = false;
      this.errorBoxEl.textContent = state.error;
    } else {
      this.errorBoxEl.hidden = true;
    }
  }

  private mount(): void {
    this.root.innerHTML = "";

    const header = document.createElement("div");
    header.className = "hud-header";
    const title = document.createElement("span");
    title.className = "hud-title";
    title.textContent = "g-iolite (最小試作)";
    this.badgeEl = document.createElement("span");
    this.badgeEl.className = "hud-badge";
    this.badgeEl.textContent = "待機中";
    header.append(title, this.badgeEl);

    const grid = document.createElement("div");
    grid.className = "hud-grid";
    this.seedEl = this.addRow(grid, "シード");
    this.timeEl = this.addRow(grid, "経過時間");
    this.stageEl = this.addRow(grid, "夜の深さ（段）");
    this.lootEl = this.addRow(grid, "戦利品");
    this.durabilityEl = this.addRow(grid, "出張所耐久");
    this.killsEl = this.addRow(grid, "撃破数");
    this.nestsEl = this.addRow(grid, "破壊した闇だまり");
    this.advEl = this.addRow(grid, "冒険者（生存/計）");
    this.fpsEl = this.addRow(grid, "描画");

    this.resultBoxEl = document.createElement("div");
    this.resultBoxEl.className = "hud-result";
    this.resultBoxEl.hidden = true;
    const resultGrid = document.createElement("div");
    resultGrid.className = "hud-grid";
    this.outcomeEl = this.addRow(resultGrid, "結果");
    this.scoreEl = this.addRow(resultGrid, "スコア");
    this.hashEl = this.addRow(resultGrid, "結果ハッシュ");
    this.hashEl.classList.add("hud-hash");
    this.resultBoxEl.append(resultGrid);

    this.errorBoxEl = document.createElement("div");
    this.errorBoxEl.className = "hud-error";
    this.errorBoxEl.hidden = true;

    const actions = document.createElement("div");
    actions.className = "hud-actions";
    const restartBtn = document.createElement("button");
    restartBtn.type = "button";
    restartBtn.className = "hud-button";
    restartBtn.textContent = "再実行（同じシード）";
    restartBtn.addEventListener("click", () => {
      this.onRestart();
    });
    actions.append(restartBtn);

    const legend = document.createElement("div");
    legend.className = "hud-legend";
    const legendItems: readonly (readonly [string, string])[] = [
      ["#38bdf8", "出張所"],
      ["#c084fc", "闇だまり"],
      ["#f87171", "敵"],
      ["#fb923c", "灯喰い(下段)"],
      ["#facc15", "灯喰い"],
      ["#4ade80", "冒険者"],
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

    this.root.append(header, grid, this.resultBoxEl, this.errorBoxEl, actions, legend);
  }

  private addRow(parent: HTMLElement, labelText: string): HTMLSpanElement {
    const label = document.createElement("span");
    label.className = "hud-label";
    label.textContent = labelText;
    const value = document.createElement("span");
    value.className = "hud-value";
    value.textContent = "—";
    parent.append(label, value);
    return value;
  }
}
