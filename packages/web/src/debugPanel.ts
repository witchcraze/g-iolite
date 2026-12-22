import type { View } from "@g-iolite/core";
import type { RunClientState } from "./client.js";
import { button, element } from "./dom.js";
import { extractForecasts } from "./forecasts.js";
import { formatGameTime } from "./labels.js";
import { LOG_LEVELS, type LogLevel, type NoticeLog } from "./log.js";

const LOG_LEVEL_LABELS: Readonly<Record<LogLevel, string>> = {
  error: "ERROR",
  warn: "WARN",
  info: "INFO",
};
const LOG_ROWS = 12;

/**
 * What only testing needs, shown with ?debug: the exact numbers, the frame
 * rate, and one list of what comes (every forecast) and what happened (#129).
 */
export class DebugPanel {
  private readonly values = new Map<string, HTMLElement>();
  private readonly rowsEl = element("div", "log-list");
  private readonly filterBtns = new Map<LogLevel, HTMLButtonElement>();

  constructor(root: HTMLElement, log: NoticeLog) {
    const grid = element("div", "hud-grid");
    for (const label of [
      "経過時間",
      "夜の深さ（段）",
      "出張所耐久",
      "撃破数",
      "破壊した闇だまり",
      "冒険者（生存/計）",
      "手数（今分/上限）",
      "描画",
    ]) {
      const value = element("span", "hud-value", "—");
      this.values.set(label, value);
      grid.append(element("span", "hud-label", label), value);
    }
    const filters = element("div", "log-filters");
    for (const level of LOG_LEVELS) {
      const btn = button(
        LOG_LEVEL_LABELS[level],
        () => log.toggleLevel(level),
        `log-filter-btn log-filter-${level}`,
      );
      this.filterBtns.set(level, btn);
      filters.append(btn);
    }
    root.append(grid, filters, this.rowsEl);
  }

  update(state: RunClientState, log: NoticeLog, fps: number): void {
    const { view } = state;
    this.set("経過時間", formatGameTime(state.tick));
    this.set("描画", fps > 0 ? `${Math.round(fps)} fps` : "—");
    if (view !== null) {
      const stopped = view.depth_stopped ? "・停止中" : "";
      const alive = view.adventurers.filter((a) => !a.downed).length;
      this.set(
        "夜の深さ（段）",
        `${view.depth}（${view.depth_gauge}/${view.depth_need}${stopped}）`,
      );
      this.set("出張所耐久", String(view.guild_durability));
      this.set("撃破数", String(view.kills));
      this.set("破壊した闇だまり", String(view.nests_destroyed));
      this.set("冒険者（生存/計）", `${alive} / ${view.adventurers.length}`);
      this.set("手数（今分/上限）", `${view.commands_used} / ${view.command_cap}`);
    }
    for (const [level, btn] of this.filterBtns) {
      btn.classList.toggle("active", log.isLevelVisible(level));
    }
    this.rowsEl.innerHTML = "";
    this.rowsEl.append(...forecastRows(view), ...logRows(log));
  }

  private set(label: string, text: string): void {
    this.values.get(label)!.textContent = text;
  }
}

/** What comes, the last first, so that the list runs from the future down to the past. */
function forecastRows(view: View | null): HTMLElement[] {
  return (view === null ? [] : extractForecasts(view))
    .map((item) =>
      element("div", `log-row forecast-${item.kind}`, [
        element("span", "log-time", formatGameTime(item.targetTick)),
        element("span", "log-msg", `${item.title} ${item.detail} あと ${item.remainingLabel}`),
      ]),
    )
    .reverse();
}

function logRows(log: NoticeLog): HTMLElement[] {
  return log
    .visibleEntries()
    .slice(0, LOG_ROWS)
    .map((entry) =>
      element("div", `log-row log-${entry.level}`, [
        element("span", "log-time", formatGameTime(entry.tick)),
        element("span", `log-tag log-tag-${entry.level}`, LOG_LEVEL_LABELS[entry.level]),
        element("span", "log-msg", entry.message),
      ]),
    );
}
