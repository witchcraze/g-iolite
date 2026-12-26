import type { GuildDamageView, Result } from "@g-iolite/core";
import type { PlayMode, RunStars, SessionReplay } from "@g-iolite/session";
import { button, resourceHelp } from "./dom.js";
import {
  apexKindLabel,
  escalationLabel,
  formatCentiLoot,
  formatGameTime,
  jobLabel,
  nodeLabel,
  rejectReasonInfo,
  RESOURCE_LABELS,
} from "./labels.js";

export interface ResultModalCallbacks {
  readonly onRestart: () => void;
  readonly onOpenSave?: () => void;
  readonly onDebugSettings?: () => void;
  readonly onNormalMode?: () => void;
  readonly playMode?: PlayMode;
  /** Left out where there is no formation screen. */
  readonly onOpenFormation?: () => void;
}

/**
 * Post-run breakdown modal displaying Result, Result.record, and outer SessionReplay source counts
 * directly without recalculating any simulation rules (0002 §3.3, Issue #65, #66).
 * Seed, result hash, and setup preset name are intentionally hidden from players.
 */
export class ResultModalController {
  private readonly root: HTMLElement;
  private readonly callbacks: ResultModalCallbacks;
  private open = false;
  private previouslyFocused: HTMLElement | null = null;
  private restartBtnEl!: HTMLButtonElement;
  private replayBtnEl?: HTMLButtonElement;
  private currentResult: Result | null = null;
  private currentReplay: SessionReplay | null = null;
  private currentStars: RunStars | null = null;
  private guildDamage: GuildDamageView | undefined;

  private backdropEl!: HTMLDivElement;
  private titleEl!: HTMLHeadingElement;
  private summaryGridEl!: HTMLDivElement;
  private starsSectionEl!: HTMLDivElement;
  private scoreGridEl!: HTMLDivElement;
  private lootSectionEl!: HTMLDivElement;
  private nestsSectionEl!: HTMLDivElement;
  private apexSectionEl!: HTMLDivElement;
  private commandSectionEl!: HTMLDivElement;

  constructor(root: HTMLElement, callbacks: ResultModalCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.mount();
  }

  /** Pass stars only when the run adds them to the profile; the section is left out otherwise. */
  show(
    result: Result,
    replay: SessionReplay | null = null,
    stars: RunStars | null = null,
    guildDamage?: GuildDamageView,
  ): void {
    if (!this.open && document.activeElement instanceof HTMLElement) {
      this.previouslyFocused = document.activeElement;
    }
    this.currentResult = result;
    this.currentReplay = replay;
    this.guildDamage = guildDamage;
    // Debug provenance never presents a normal-profile award.
    this.currentStars =
      this.callbacks.playMode === "debug" || replay?.play_mode === "debug" ? null : stars;
    this.open = true;
    this.render();
    this.backdropEl.hidden = false;
    this.restartBtnEl.focus();
  }

  hide(): void {
    const wasOpen = this.open;
    this.open = false;
    this.backdropEl.hidden = true;
    if (wasOpen && this.previouslyFocused !== null) {
      this.previouslyFocused.focus();
      this.previouslyFocused = null;
    }
  }

  isOpen(): boolean {
    return this.open;
  }

  reset(): void {
    this.currentResult = null;
    this.currentReplay = null;
    this.guildDamage = undefined;
    if (this.replayBtnEl !== undefined) this.replayBtnEl.hidden = true;
    this.currentStars = null;
    this.hide();
  }

  private mount(): void {
    this.root.innerHTML = "";

    this.backdropEl = document.createElement("div");
    this.backdropEl.className = "modal-backdrop";
    this.backdropEl.hidden = true;

    const dialog = document.createElement("div");
    dialog.className = "result-modal";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "ラン結果の内訳");

    const header = document.createElement("div");
    header.className = "modal-header";
    this.titleEl = document.createElement("h2");
    this.titleEl.className = "modal-title";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "hud-button";
    closeBtn.textContent = "地図を見る";
    closeBtn.addEventListener("click", () => {
      this.hide();
    });
    header.append(this.titleEl, closeBtn);

    const body = document.createElement("div");
    body.className = "modal-body";

    const summaryCard = this.createSection("概要");
    this.summaryGridEl = document.createElement("div");
    this.summaryGridEl.className = "breakdown-grid";
    summaryCard.append(this.summaryGridEl);

    this.starsSectionEl = this.createSection(RESOURCE_LABELS.stars.short);

    const scoreCard = this.createSection("スコア内訳");
    this.scoreGridEl = document.createElement("div");
    this.scoreGridEl.className = "breakdown-grid";
    scoreCard.append(this.scoreGridEl);

    this.lootSectionEl = this.createSection(`${RESOURCE_LABELS.loot.short}の内訳`);
    this.nestsSectionEl = this.createSection("闇だまりの破壊履歴");
    this.apexSectionEl = this.createSection("灯喰いの記録");
    this.commandSectionEl = this.createSection("命令・戦闘記録");

    body.append(
      summaryCard,
      this.starsSectionEl,
      scoreCard,
      this.lootSectionEl,
      this.nestsSectionEl,
      this.apexSectionEl,
      this.commandSectionEl,
    );

    const footer = document.createElement("div");
    footer.className = "modal-footer";

    const actionRow = document.createElement("div");
    actionRow.className = "modal-actions";
    const restartBtn = document.createElement("button");
    this.restartBtnEl = restartBtn;
    restartBtn.type = "button";
    restartBtn.className = "hud-button primary";
    restartBtn.textContent = "もう一度遊ぶ";
    restartBtn.addEventListener("click", () => {
      this.hide();
      this.callbacks.onRestart();
    });
    if (this.callbacks.playMode === "debug") {
      this.replayBtnEl = button("リプレイ保存", () => this.downloadReplay());
      this.replayBtnEl.hidden = true;
      actionRow.append(this.replayBtnEl);
    }
    const { onOpenSave, onDebugSettings, onNormalMode } = this.callbacks;
    if (onOpenSave !== undefined) {
      actionRow.append(button("セーブデータ", onOpenSave));
    }
    if (onDebugSettings !== undefined) {
      actionRow.append(
        button("試遊の設定へ", () => {
          this.hide();
          onDebugSettings();
        }),
      );
    }
    if (onNormalMode !== undefined) {
      actionRow.append(
        button("通常プレイへ", () => {
          this.hide();
          onNormalMode();
        }),
      );
    }
    const { onOpenFormation } = this.callbacks;
    if (onOpenFormation !== undefined) {
      actionRow.append(
        button("編成画面へ", () => {
          this.hide();
          onOpenFormation();
        }),
      );
    }
    actionRow.append(restartBtn);

    footer.append(actionRow);
    dialog.append(header, body, footer);
    this.backdropEl.append(dialog);
    this.root.append(this.backdropEl);
  }

  private createSection(headingText: string): HTMLDivElement {
    const section = document.createElement("div");
    section.className = "breakdown-section";
    const h3 = document.createElement("h3");
    h3.className = "breakdown-heading";
    h3.textContent = headingText;
    section.append(h3);
    return section;
  }

  private addKeyValue(parent: HTMLElement, label: string, value: string): void {
    const l = document.createElement("span");
    l.className = "hud-label";
    l.textContent = label;
    const v = document.createElement("span");
    v.className = "hud-value";
    v.textContent = value;
    parent.append(l, v);
  }

  private resetSectionContent(section: HTMLDivElement): void {
    while (section.children.length > 1) {
      section.removeChild(section.lastChild!);
    }
  }

  private downloadReplay(): void {
    const replay = this.currentReplay;
    if (!this.open || this.callbacks.playMode !== "debug" || replay?.play_mode !== "debug") return;
    // Only the session replay, never the profile or a new storage/network path.
    const data: SessionReplay = {
      format_version: replay.format_version,
      rules_version: replay.rules_version,
      seed: replay.seed,
      setup: replay.setup,
      commands: replay.commands,
      hash: replay.hash,
      ...(replay.content_hash !== undefined ? { content_hash: replay.content_hash } : {}),
      checkpoints: replay.checkpoints,
      command_sources: replay.command_sources,
      adjutant_log: replay.adjutant_log,
      play_mode: replay.play_mode,
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "g-iolite-replay.json";
    document.body.append(link);
    link.click();
    link.remove();
    // Let the browser start the download before releasing its URL.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  private render(): void {
    if (this.replayBtnEl !== undefined) {
      this.replayBtnEl.hidden = this.currentReplay?.play_mode !== "debug";
    }
    const res = this.currentResult;
    if (res === null) {
      return;
    }

    this.titleEl.textContent = res.won ? "完走（15:00 到達）" : "敗北（出張所陥落）";
    this.titleEl.className = res.won ? "modal-title win" : "modal-title loss";

    // Summary
    this.summaryGridEl.innerHTML = "";
    if (this.callbacks.playMode === "debug" || this.currentReplay?.play_mode === "debug") {
      this.addKeyValue(this.summaryGridEl, "ランの種別", "デバッグ（MP・保存なし）");
    }
    this.addKeyValue(this.summaryGridEl, "終了時刻", formatGameTime(res.end_tick));
    this.addKeyValue(
      this.summaryGridEl,
      "陥落時刻",
      res.fell_tick >= 0 ? formatGameTime(res.fell_tick) : "陥落なし",
    );
    this.addKeyValue(this.summaryGridEl, "到達した夜の深さ（段）", String(res.depth));
    this.addKeyValue(this.summaryGridEl, "撃破した敵", String(res.kills));
    this.addKeyValue(this.summaryGridEl, "破壊した闇だまり", String(res.nests_destroyed));
    this.addKeyValue(this.summaryGridEl, "倒した灯喰い", String(res.apex_kills));
    this.addKeyValue(this.summaryGridEl, "最終冒険者数", String(res.adventurers));
    const economy = res.economy_rules !== "none";
    if (economy)
      this.addKeyValue(this.summaryGridEl, `残り${RESOURCE_LABELS.loot.short}`, String(res.loot));

    // Stars earned, by source
    this.resetSectionContent(this.starsSectionEl);
    this.starsSectionEl.hidden = this.currentStars === null;
    if (this.currentStars !== null) {
      const { total, kills, nests, apexes, completion_bonus } = this.currentStars;
      const starsGrid = document.createElement("div");
      starsGrid.className = "breakdown-grid";
      this.addKeyValue(starsGrid, `もらった${RESOURCE_LABELS.stars.short}`, `+${total}`);
      this.addKeyValue(starsGrid, "敵の撃破", `+${kills}`);
      this.addKeyValue(starsGrid, "闇だまりの破壊", `+${nests}`);
      this.addKeyValue(starsGrid, "灯喰いの撃破", `+${apexes}`);
      if (completion_bonus !== undefined && completion_bonus > 0) {
        this.addKeyValue(starsGrid, "ラン完了ボーナス", `+${completion_bonus}`);
      }
      this.starsSectionEl.append(resourceHelp("stars"), starsGrid);
    }

    // Score breakdown
    this.scoreGridEl.innerHTML = "";
    this.addKeyValue(this.scoreGridEl, "合計スコア", String(res.score));
    this.addKeyValue(this.scoreGridEl, "撃破スコア", String(res.score_kills));
    this.addKeyValue(this.scoreGridEl, "闇だまり破壊スコア", String(res.score_nests));
    this.addKeyValue(this.scoreGridEl, "灯喰い撃破スコア", String(res.score_apex));

    // Loot breakdown
    this.resetSectionContent(this.lootSectionEl);
    this.lootSectionEl.hidden = !economy;
    if (economy) {
      const lootGrid = document.createElement("div");
      lootGrid.className = "breakdown-grid";
      this.addKeyValue(
        lootGrid,
        `初期${RESOURCE_LABELS.loot.short}`,
        formatCentiLoot(res.record.loot_start_centi),
      );
      this.addKeyValue(lootGrid, "撃破獲得", formatCentiLoot(res.record.loot_kills_centi));
      if (res.record.loot_nests_centi !== undefined) {
        this.addKeyValue(
          lootGrid,
          "闇だまり攻略獲得",
          formatCentiLoot(res.record.loot_nests_centi),
        );
      }
      for (const sp of res.record.loot_spent) {
        this.addKeyValue(
          lootGrid,
          `${nodeLabel(sp.node)}（${sp.count}回）`,
          `${formatCentiLoot(sp.loot_centi)} 消費`,
        );
      }
      this.lootSectionEl.append(resourceHelp("loot"), lootGrid);
    }

    // Nests destroyed history
    this.resetSectionContent(this.nestsSectionEl);
    if (res.record.nests_destroyed.length === 0) {
      const empty = document.createElement("div");
      empty.className = "breakdown-empty";
      empty.textContent = "破壊した闇だまりはありません";
      this.nestsSectionEl.append(empty);
    } else {
      const list = document.createElement("ul");
      list.className = "breakdown-list";
      for (const n of res.record.nests_destroyed) {
        const li = document.createElement("li");
        li.textContent = `${formatGameTime(n.tick)} — 闇だまり #${n.nest}（${escalationLabel(n.escalation)}）`;
        list.append(li);
      }
      this.nestsSectionEl.append(list);
    }

    // Apex (Hikui) history
    this.resetSectionContent(this.apexSectionEl);
    if (res.record.apexes.length === 0) {
      const empty = document.createElement("div");
      empty.className = "breakdown-empty";
      empty.textContent = "出現予告された灯喰いはありません";
      this.apexSectionEl.append(empty);
    } else {
      const list = document.createElement("ul");
      list.className = "breakdown-list";
      for (const a of res.record.apexes) {
        const li = document.createElement("li");
        const appear = a.appear_tick >= 0 ? formatGameTime(a.appear_tick) : "未出現";
        const kill = a.kill_tick >= 0 ? `撃破 ${formatGameTime(a.kill_tick)}` : "未撃破";
        li.textContent = `段${a.tier} ${apexKindLabel(a.kind)} — 予告 ${formatGameTime(a.forecast_tick)} / 出現 ${appear} / ${kill}`;
        list.append(li);
      }
      this.apexSectionEl.append(list);
    }

    // Command & combat record
    this.resetSectionContent(this.commandSectionEl);
    const cmdGrid = document.createElement("div");
    cmdGrid.className = "breakdown-grid";
    this.addKeyValue(cmdGrid, "受け付けた命令数", String(res.record.commands_accepted));
    if (this.currentReplay !== null) {
      // Rejection.index counts from 0 within its tick, so match by tick and index.
      const rejected = new Set<string>();
      for (const rej of res.record.rejected) {
        rejected.add(`${rej.tick}:${rej.index}`);
      }
      const { commands, command_sources: sources } = this.currentReplay;
      let playerCount = 0;
      let adjutantCount = 0;
      let agentCount = 0;
      let index = 0;
      for (let i = 0; i < commands.length; i++) {
        const tick = commands[i]!.tick;
        index = i > 0 && commands[i - 1]!.tick === tick ? index + 1 : 0;
        if (rejected.has(`${tick}:${index}`)) {
          continue;
        }
        const src = sources[i];
        if (src === "player") {
          playerCount++;
        } else if (src === "adjutant") {
          adjutantCount++;
        } else if (src === "agent") {
          agentCount++;
        }
      }
      this.addKeyValue(cmdGrid, "人の手数", String(playerCount));
      this.addKeyValue(cmdGrid, "女神の手数", String(adjutantCount));
      if (agentCount > 0) {
        this.addKeyValue(cmdGrid, "エージェントの手数", String(agentCount));
      }
    }
    this.addKeyValue(cmdGrid, "却下された命令数", String(res.record.rejected.length));
    this.addKeyValue(cmdGrid, "冒険者のダウン回数", String(res.record.downs));
    this.addKeyValue(cmdGrid, "出張所に到達した敵", String(res.record.arrivals));
    if (this.guildDamage !== undefined) {
      this.addKeyValue(
        cmdGrid,
        this.currentReplay?.setup.territory_rules === "normalized"
          ? "灯喰い拠点攻撃による耐久損失"
          : "灯喰い圧による耐久損失",
        String(this.guildDamage.apex_loss),
      );
      this.addKeyValue(cmdGrid, "侵入による耐久損失", String(this.guildDamage.intrusion_loss));
    }
    this.addKeyValue(cmdGrid, "出現した敵の総数", String(res.record.spawned));
    if ((this.currentReplay?.setup.ultimate_jobs?.length ?? 0) > 0) {
      const casts = res.record.ultimates ?? [];
      this.addKeyValue(cmdGrid, "必殺技の発動回数", String(casts.length));
      if (casts.length > 0) {
        const counts = new Map<string, number>();
        for (const cast of casts) counts.set(cast.job, (counts.get(cast.job) ?? 0) + 1);
        for (const [job, count] of counts) {
          this.addKeyValue(cmdGrid, `${jobLabel(job)}の必殺技`, String(count));
        }
      }
    }
    this.commandSectionEl.append(cmdGrid);

    if (res.record.rejected.length > 0) {
      const counts = new Map<string, number>();
      for (const r of res.record.rejected) {
        counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
      }
      const list = document.createElement("ul");
      list.className = "breakdown-list";
      for (const [reason, count] of counts.entries()) {
        const li = document.createElement("li");
        li.textContent = `${rejectReasonInfo(reason).label}: ${count}回`;
        list.append(li);
      }
      this.commandSectionEl.append(list);
    }
  }
}
