import type { GoddessTraceEntry } from "@g-iolite/session";
import type { View } from "@g-iolite/core";
import type { RunClientState } from "./client.js";
import { button, element } from "./dom.js";
import { extractForecasts } from "./forecasts.js";
import { formatGameTime, goddessTraceKindLabel } from "./labels.js";
import { LOG_LEVELS, type LogLevel, type NoticeLog } from "./log.js";

const LOG_LEVEL_LABELS: Readonly<Record<LogLevel, string>> = {
  error: "ERROR",
  warn: "WARN",
  info: "INFO",
};
const LOG_ROWS = 12;
const GODDESS_ROWS = 12;
const GODDESS_LIMIT = 60;

const PURPOSE_LABELS: Readonly<Record<GoddessTraceEntry["purpose"], string>> = {
  unknown: "目的不明",
  guard_danger: "脅威が大きいため守備",
  guard_strength: "出撃条件未達（人数・守備）",
  guard_no_target: "有効な攻略目標なし",
  target_gone: "目標消失",
  return_danger: "脅威のため帰還",
  return_losses: "生存者不足のため帰還",
  return_risky: "攻略先の危険のため帰還",
  return_no_target: "次の攻略目標なし・帰還",
  raid_nest: "闇だまり攻略",
  raid_disperse: "既に戦力のある巣を避け、別方面へ",
  raid_hikui: "灯喰い攻略",
  raid_continue: "攻略継続",
  escort_heal: "攻略隊の回復支援へ同行",
  escort_continue: "同行継続",
  escort_return: "同行終了・帰還",
  local_intercept: "遠撃ちへの局所前進",
  local_return_gone: "迎撃対象消失・帰還",
  local_return_moved: "迎撃対象移動・帰還",
  local_return_guard: "守備・生存条件低下・帰還",
  local_return_time: "局所前進の時間上限・帰還",
  local_hold: "局所迎撃中・新規攻略見送り",
  track_hikui: "灯喰い追跡",
  not_deployed: "未出撃",
  reaction_wait: "反応待ち",
  command_capacity: "手数不足",
  shared_capacity: "女神の共有手数不足",
  purchase_interval: "購入間隔待ち",
  no_purchase: "購入候補なし",
  tp_reserve: "TP購入条件不足",
  shared_tp: "担当内TP予約待ち",
  buy_cheapest: "最安購入候補",
  buy_utility: "戦況別TP投資候補",
  ultimate_cooldown: "必殺技準備中",
  ultimate_unavailable: "必殺技・出撃/生存条件不足",
  ultimate_no_offer: "必殺技・有効対象なし",
  ultimate_not_ready: "必殺技・使用不可",
  ultimate_wait_effect: "必殺技・効果待ち",
  ultimate_immediate: "必殺技・即時",
  ultimate_worthwhile: "必殺技・効果条件達成",
  ultimate_waited: "必殺技・待機上限",
  ultimate_ending: "必殺技・終盤",
};

const OUTCOME_LABELS: Readonly<Record<GoddessTraceEntry["outcome"], string>> = {
  waiting: "見送り",
  accepted: "受理",
  rejected: "core拒否",
  scope_rejected: "担当外拒否",
  bot_arbitration: "bot内調停で未提出",
  session_arbitration: "Session調停で未提出",
  unknown: "受付不明",
};

function goddessRow(entry: GoddessTraceEntry): HTMLElement {
  const command = entry.command;
  const action =
    command === undefined
      ? entry.phase
      : `${command.type}${command.node === undefined ? "" : ":" + command.node}`;
  const target = entry.target?.nest
    ? ` 巣${entry.target.nest}`
    : entry.target?.enemy
      ? ` 敵${entry.target.enemy}`
      : command?.point
        ? ` (${command.point.x},${command.point.y})`
        : "";
  const index = entry.index === undefined ? "" : ` #${entry.index}`;
  const decision =
    entry.decidedTick !== undefined && entry.decidedTick !== entry.tick
      ? ` 判断tick${entry.decidedTick}`
      : "";
  const squad =
    command !== undefined && command.squad !== entry.seat ? `→部隊${command.squad}` : "";
  return element("div", "log-row goddess-decision-row", [
    element("span", "log-time", `${formatGameTime(entry.tick)} (tick${entry.tick})`),
    element(
      "span",
      "log-msg",
      `${goddessTraceKindLabel(entry.kind)} 部隊${entry.seat}${squad} ${action}${target} ${PURPOSE_LABELS[entry.purpose]}${decision} [${OUTCOME_LABELS[entry.outcome]}${index}${entry.rejection === undefined ? "" : " " + entry.rejection}]`,
    ),
  ]);
}

/**
 * What only testing needs, shown with ?debug: the exact numbers, the frame
 * rate, and one list of what comes (every forecast) and what happened (#129).
 */
export class DebugPanel {
  private readonly values = new Map<string, HTMLElement>();
  private readonly rowsEl = element("div", "log-list");
  private readonly goddessRowsEl = element("div", "log-list");
  private readonly goddessRows: GoddessTraceEntry[] = [];
  private readonly filterBtns = new Map<LogLevel, HTMLButtonElement>();

  constructor(root: HTMLElement, log: NoticeLog, rosterSummary?: string) {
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
    this.goddessRowsEl.setAttribute("aria-label", "女神の判断ログ");
    if (rosterSummary !== undefined) root.append(element("div", "hud-label", rosterSummary));
    root.append(
      grid,
      filters,
      this.rowsEl,
      element("div", "hud-label", "女神の判断（最新）"),
      this.goddessRowsEl,
    );
  }

  appendGoddessDecisions(decisions: readonly GoddessTraceEntry[]): void {
    this.goddessRows.push(...decisions.slice(-GODDESS_LIMIT));
    if (this.goddessRows.length > GODDESS_LIMIT) {
      this.goddessRows.splice(0, this.goddessRows.length - GODDESS_LIMIT);
    }
    this.goddessRowsEl.replaceChildren(
      ...this.goddessRows.slice(-GODDESS_ROWS).reverse().map(goddessRow),
    );
  }

  clearGoddessDecisions(): void {
    this.goddessRows.length = 0;
    this.goddessRowsEl.replaceChildren();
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
