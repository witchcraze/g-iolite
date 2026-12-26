import type { PlayMode } from "@g-iolite/session";
import type { View } from "@g-iolite/core";
import type { RunClientState } from "./client.js";
import { element, icon } from "./dom.js";
import { extractForecasts } from "./forecasts.js";
import { formatGameTime, RESOURCE_LABELS, resourceName } from "./labels.js";
import type { NoticeLog } from "./log.js";

/** Below this share of its full durability the guild is said to be in danger. */
export const GUILD_DANGER_PERCENT = 30;
/** How long the answer to what the player just did stays. */
const NOTICE_MS = 4000;
/** Four simulated seconds, so the source remains legible even at 4x speed. */
const RECENT_INTRUSION_TICKS = 40;

/** What a player must hear of even when it is not on the screen; empty most of the time. */
export function alertsOf(view: View, guildMax: number): string[] {
  const out: string[] = [];
  const percent = Math.max(0, Math.ceil((view.guild_durability * 100) / Math.max(1, guildMax)));
  const causes: string[] = [];
  if (percent <= GUILD_DANGER_PERCENT) causes.push(`出張所の耐久 残り${percent}%`);
  const damage = view.guild_damage;
  if (damage !== undefined) {
    if (view.site_strikes !== undefined) {
      if (view.apexes.some((a) => a.present) || view.depth_stopped) {
        causes.push(
          `灯喰い拠点攻撃：消灯${view.site_strikes.extinguished} / 本拠点被害${damage.apex_loss}${view.depth_stopped ? "（過密・深度停止）" : ""}`,
        );
      }
    } else if (damage.apex_pressure_per_second > 0 || view.depth_stopped) {
      const overflow = view.depth_stopped ? "（予告含む過密・深度停止）" : "";
      causes.push(`灯喰い圧 ${damage.apex_pressure_per_second}/秒${overflow}`);
    }
    if (
      damage.last_intrusion_tick >= 0 &&
      view.tick - damage.last_intrusion_tick < RECENT_INTRUSION_TICKS
    ) {
      causes.push("侵入被害あり");
    }
  } else if (view.depth_stopped) {
    causes.push("灯喰い過密・深度停止（圧不明）");
  } else if (view.apexes.some((apex) => apex.present)) {
    causes.push("灯喰い圧 不明");
  }
  if (causes.length > 0) out.push(causes.join(" / "));
  const apex = extractForecasts(view).find((item) => item.kind === "apex");
  if (apex !== undefined) {
    out.push(`灯喰いの出現予告 ${apex.direction} あと${Math.ceil(apex.remainingTicks / 10)}秒`);
  }
  return out;
}

/**
 * Everything the game tells the player in words and numbers, in one block
 * (#128, #130): what cannot be seen on the map, and nothing to press.
 */
export class InfoPanel {
  private readonly lootEl = element("span", "info-value");
  private readonly lootItem: HTMLElement;
  private readonly depthEl = element("span", "info-value");
  private readonly gaugeEl = element("span", "info-gauge-fill");
  private readonly timeEl = element("span", "info-value");
  private readonly alertsEl = element("div", "info-alerts");
  private readonly noticeEl = element("div", "info-notice");
  /** The part that stays, without the short answers to what the player did. */
  readonly lasting: HTMLElement;
  private readonly errorEl = element("div", "info-error");
  private alertText = "";
  private noticeText = "";
  private noticeId = 0;
  private noticeUntil = 0;

  constructor(root: HTMLElement, mode: PlayMode = "normal") {
    const item = (label: string, name: Parameters<typeof icon>[0], ...rest: HTMLElement[]) => {
      const el = element("div", `info-item info-${name}`, [icon(name), ...rest]);
      el.setAttribute("role", "group");
      el.setAttribute("aria-label", label);
      return el;
    };
    this.lootItem = item(
      resourceName("loot"),
      "loot",
      element("span", "info-unit", RESOURCE_LABELS.loot.short),
      this.lootEl,
    );
    this.lootItem.setAttribute("aria-description", RESOURCE_LABELS.loot.use);
    this.errorEl.hidden = true;
    this.alertsEl.setAttribute("role", "status");
    this.noticeEl.setAttribute("role", "status");
    this.lasting = element("div", "info-lasting", [
      element("div", "info-row", [
        this.lootItem,
        item("夜の深さ", "depth", this.depthEl, element("span", "info-gauge", [this.gaugeEl])),
        item("経過時間", "time", this.timeEl),
        ...(mode === "debug"
          ? [element("span", "info-item debug-mode-badge", "デバッグ・MPなし")]
          : []),
      ]),
      this.alertsEl,
    ]);
    root.append(this.lasting, this.noticeEl, this.errorEl);
  }

  update(state: RunClientState, log: NoticeLog): void {
    const { view } = state;
    this.lootItem.hidden = view?.economy_rules === "none";
    this.lootEl.textContent = this.lootItem.hidden ? "" : view === null ? "—" : String(view.loot);
    this.depthEl.textContent = view === null ? "—" : String(view.depth);
    const filled = view === null ? 0 : view.depth_gauge / Math.max(1, view.depth_need);
    this.gaugeEl.style.width = `${Math.min(100, Math.round(filled * 100))}%`;
    this.timeEl.textContent = formatGameTime(state.tick).slice(0, 5);

    const alerts =
      view !== null && state.status === "running" ? alertsOf(view, state.guildMax) : [];
    const notice = this.noticeNow(log);
    this.alertText = showLines(this.alertsEl, alerts, this.alertText);
    this.noticeText = showLines(this.noticeEl, notice === null ? [] : [notice], this.noticeText);

    this.errorEl.hidden = state.error === null;
    this.errorEl.textContent = state.error ?? "";
  }

  /** The newest warning or error, such as why an order did nothing, for a while (#258). */
  private noticeNow(log: NoticeLog): string | null {
    const newest = log.allEntries().find((entry) => entry.level !== "info");
    const now = performance.now();
    if (newest !== undefined && newest.id !== this.noticeId) {
      this.noticeId = newest.id;
      this.noticeUntil = now + NOTICE_MS;
    }
    return newest !== undefined && now < this.noticeUntil ? newest.message : null;
  }
}

/** Shows one line for each of `lines`, unless it did so before (`shown`), and returns their text. */
function showLines(root: HTMLElement, lines: readonly string[], shown: string): string {
  const text = lines.join("\n");
  if (text !== shown) {
    root.innerHTML = "";
    for (const line of lines) {
      root.append(element("div", "info-alert", [icon("alert"), element("span", "", line)]));
    }
  }
  return text;
}
