import { planGroupMove } from "./groupMove.js";
import type { AbilityUpgradeView, SquadView, View } from "@g-iolite/core";
import {
  allAdjutantsOn,
  hasAnyGoddessAssignment,
  hasGoddessAssignment,
  isRunCommandReady,
  SQUAD_SLOTS,
  squadCountOf,
  type RunClientState,
} from "./client.js";
import { jobPresentation, nodePresentation } from "./contentPresentation.js";
import type { Speed } from "./controls.js";
import { squadColor } from "./squadColors.js";
import { button, element, icon, resourceHelp, type IconName } from "./dom.js";
import {
  abilityLabel,
  abilityTpEffectText,
  formatRemainingSeconds,
  goddessIdentityLabel,
  jobLabel,
  nodeLabel,
  rejectReasonInfo,
  squadPower,
  RESOURCE_LABELS,
  resourceName,
  resourceExplanation,
} from "./labels.js";

export type SquadNumber = number;

/** Label the actual seat for normal play; legacy debug presets keep their name. */
export function runGoddessName(state: RunClientState, squad: number, fallback: string): string {
  if (state.assignedGoddessIds === undefined) return fallback;
  const id = state.assignedGoddessIds[squad - 1];
  return id == null ? "担当なし" : goddessIdentityLabel(id);
}

export function runAllGoddessName(state: RunClientState, fallback: string): string {
  const ids = state.assignedGoddessIds;
  if (ids === undefined) return fallback === "女神" ? "全女神" : `${fallback} 全部隊`;
  if (ids.length > 0 && ids[0] !== null && ids.every((id) => id === ids[0])) {
    return `${goddessIdentityLabel(ids[0]!)} 全部隊`;
  }
  return "担当女神";
}

const ABILITY_TP_REASONS: Readonly<Record<string, string>> = {
  ability_upgrade_locked: "MP育成なし",
  ability_upgrade_max: "上限",
  not_deployed: "未出撃",
  not_enough_loot: "TP不足",
  command_cap: "手数上限",
};

const ULTIMATE_REASONS: Readonly<Record<string, string>> = {
  ultimate_cooldown: "準備中",
  ultimate_no_caster: "使用者なし",
  ultimate_no_target: "対象なし",
  not_deployed: "未出撃",
  command_cap: "手数上限",
};

export interface ControlCallbacks {
  readonly onRestart: () => void;
  readonly onSelectSquad: (squad: SquadNumber) => void;
  readonly onToggleGroupMove?: () => void;
  readonly onBuyNode: (node: string) => void;
  readonly onOpenResultModal: () => void;
  readonly onNextSpeed: () => void;
  readonly onWholeMap: () => void;
  readonly onToggleSquadAdjutant: (squad: SquadNumber) => void;
  readonly onToggleAllAdjutants: () => void;
  readonly onUltimate?: (squad: SquadNumber) => void;
  readonly onDebugSettings?: () => void;
  readonly onNormalMode?: () => void;
}

export interface ControlUiState {
  readonly selectedSquad: SquadNumber;
  readonly groupSelection?: readonly SquadNumber[] | undefined;
  readonly groupLastSubmission?: string | undefined;
  readonly speed: Speed;
  /** Whether the map shows the view the game chooses, so that there is nothing to go back to. */
  readonly wholeMap: boolean;
}

/** What a purchase costs a squad now, whether it can be made, and what it does. */
export interface PurchaseState {
  readonly cost: string;
  readonly possible: boolean;
  readonly affordable: boolean;
  readonly text: string;
}

export const PURCHASES = ["recruit", "upgrade", "revive"] as const;
export type Purchase = (typeof PURCHASES)[number];

/** A button with a picture. Its slot carries the words, since a disabled button gets no pointer. */
interface PictureButton {
  readonly slot: HTMLElement;
  readonly btn: HTMLButtonElement;
  readonly textEl: HTMLElement;
}

function pictureButton(
  name: IconName,
  className: string,
  onClick: () => void,
  unit?: string,
): PictureButton {
  const btn = button("", onClick, `control-btn ${className}`);
  const textEl = element("span", "control-text");
  const picture = icon(name);
  btn.append(
    unit === undefined
      ? picture
      : element("span", "buy-caption", [picture, element("span", "buy-unit", unit)]),
    textEl,
  );
  return { slot: element("div", "control-slot", [btn]), btn, textEl };
}

/** The name is for a screen reader; the hint for a mouse or a long press (hints.ts). */
function describe(part: PictureButton, name: string, hint = name): void {
  if (part.slot.dataset.hint !== hint) {
    part.slot.dataset.hint = hint;
  }
  part.btn.setAttribute("aria-label", name);
}

/** Reads what the purchases of a squad cost and do from the View, without any rule of its own. */
export function purchaseStates(
  view: View,
  squad: number,
): Readonly<Record<Purchase, PurchaseState>> | null {
  const sq = view.squads[squad - 1];
  if (sq === undefined || view.economy_rules === "none") {
    return null;
  }
  if (!sq.deployed) {
    const next = view.next_deploy_squad === squad;
    const possible = next && view.deploy_cost > 0;
    const affordable = possible && view.loot >= view.deploy_cost;
    const unavailable: PurchaseState = {
      possible: false,
      affordable: false,
      cost: "—",
      text: "未出撃です（先に出撃してください）",
    };
    return {
      recruit: {
        possible,
        affordable,
        cost: possible ? String(view.deploy_cost) : "—",
        text: !next
          ? `先に部隊${view.next_deploy_squad}を出撃させてください`
          : !possible
            ? "冒険者の人数が上限です"
            : `${jobLabel(sq.job)}1人を出張所に出撃${affordable ? "" : "（TP不足）"}`,
      },
      upgrade: unavailable,
      revive: unavailable,
    };
  }
  // A squad at the setup's per-squad limit cannot recruit (#121), and nobody
  // can at the limit for all squads, where the View's cost is 0 (#199).
  const squadFull = view.squad_limit !== undefined && sq.members >= view.squad_limit;
  const allFull = view.recruit_cost === 0;
  // Nobody to upgrade or to revive is not the same as too little loot (#249).
  const power = squadPower(view, squad);
  return {
    recruit: {
      cost: squadFull || allFull ? "—" : String(view.recruit_cost),
      possible: !squadFull && !allFull,
      affordable: view.loot >= view.recruit_cost,
      text: allFull
        ? `冒険者の人数が上限です（全部隊で${view.adventurers.length}人）`
        : squadFull
          ? `部隊の人数が上限です（${sq.members}/${view.squad_limit}人）`
          : `${jobLabel(sq.job)}を1人追加（現在 ${sq.members}人）`,
    },
    upgrade: {
      // The View's cost for an empty squad is 0.
      cost: sq.members === 0 ? "—" : String(sq.upgrade_cost),
      possible: sq.members > 0,
      affordable: view.loot >= sq.upgrade_cost,
      text:
        power === undefined
          ? `部隊${squad}に強化できる冒険者がいません`
          : `部隊${squad}の全員を1Lv強化（今 ${power.level}・${power.stats}）`,
    },
    revive: {
      cost: String(view.revive_cost),
      possible: sq.downed > 0,
      affordable: view.loot >= view.revive_cost,
      text: sq.downed === 0 ? "倒れている冒険者がいません" : `倒れている冒険者: ${sq.downed}人`,
    },
  };
}

/**
 * Everything to press during a run, in one block (#129): the squads, what the
 * chosen squad can buy, its goddess, and the tools of the screen. Pictures,
 * numbers and compact resource units; the words come as hints (#130).
 */
export class ControlPanel {
  private readonly squads: { readonly part: PictureButton; readonly countEl: HTMLElement }[] = [];
  private readonly squadRow = element("div", "control-group control-squads");
  private readonly buys = new Map<Purchase, PictureButton>();
  private readonly deploy: PictureButton;
  private readonly abilityRow = element("div", "control-group control-abilities");
  private readonly abilityButtons: {
    readonly part: PictureButton;
    readonly caption: HTMLElement;
    readonly effect: HTMLElement;
    readonly reason: HTMLElement;
    node: string;
  }[] = [];
  private readonly goddess: PictureButton;
  private readonly goddessNameEl = element("span", "goddess-name");
  private readonly ultimate: PictureButton | null;
  private readonly ultimateReason = element("span", "ultimate-reason");
  private readonly groupMove: HTMLButtonElement | null;
  private readonly groupDetail: HTMLElement | null;
  private readonly speed: PictureButton;
  private readonly wholeMap: PictureButton;
  private readonly menu: PictureButton;
  private readonly menuEl = element("div", "control-menu");
  private readonly resourceHelpEl: HTMLElement;
  private readonly allGoddessBtn: HTMLButtonElement;
  private readonly resultBtn: HTMLButtonElement;
  private selectedSquad: SquadNumber = 1;
  private recruitIntent: "deploy" | "recruit" = "recruit";
  private readonly recruitLabel = element("span", "buy-action", "増員");

  constructor(
    private readonly root: HTMLElement,
    private readonly callbacks: ControlCallbacks,
    private readonly goddessName = "女神",
  ) {
    this.ensureSquads(SQUAD_SLOTS);
    this.groupMove =
      callbacks.onToggleGroupMove === undefined
        ? null
        : button("複数選択", callbacks.onToggleGroupMove, "hud-button group-move-toggle");
    this.groupDetail = this.groupMove === null ? null : element("span", "group-move-detail");

    this.deploy = pictureButton(
      "recruit",
      "deploy-btn",
      () => {
        if (!this.deploy.slot.hidden && !this.deploy.btn.disabled) callbacks.onBuyNode("deploy");
      },
      "TP",
    );
    this.deploy.btn
      .querySelector(".buy-caption .icon")
      ?.replaceWith(element("span", "buy-action", "出撃"));
    this.deploy.slot.hidden = true;
    this.deploy.btn.disabled = true;
    this.abilityRow.hidden = true;
    const buyRow = element("div", "control-group control-buys");
    for (const node of PURCHASES) {
      const part = pictureButton(
        nodePresentation(node)?.icon ?? node,
        "buy-btn",
        () => {
          if (!part.slot.hidden && !part.btn.disabled)
            callbacks.onBuyNode(node === "recruit" ? this.recruitIntent : node);
        },
        RESOURCE_LABELS.loot.short,
      );
      if (node === "recruit")
        part.btn.querySelector(".buy-caption .icon")?.replaceWith(this.recruitLabel);
      this.buys.set(node, part);
      buyRow.append(part.slot);
    }
    this.goddess = pictureButton("goddess", "goddess-btn", () =>
      callbacks.onToggleSquadAdjutant(this.selectedSquad),
    );
    this.goddessNameEl.textContent = goddessName;
    this.goddessNameEl.hidden = goddessName === "女神";
    this.goddess.btn.classList.toggle("named-goddess", goddessName !== "女神");
    this.goddess.btn.removeChild(this.goddess.textEl);
    this.goddess.btn.append(this.goddessNameEl, this.goddess.textEl);
    buyRow.append(this.goddess.slot);
    this.ultimate =
      callbacks.onUltimate === undefined
        ? null
        : pictureButton(
            "warrior",
            "ultimate-btn",
            () => callbacks.onUltimate?.(this.selectedSquad),
            "必殺技",
          );
    if (this.ultimate !== null) {
      this.ultimate.btn.append(this.ultimateReason);
      this.ultimate.slot.hidden = true;
      buyRow.append(this.ultimate.slot);
    }

    this.speed = pictureButton("speed", "tool-btn", callbacks.onNextSpeed);
    this.wholeMap = pictureButton("whole-map", "tool-btn", callbacks.onWholeMap);
    describe(this.wholeMap, "全体表示");
    this.menu = pictureButton("menu", "tool-btn", () => this.toggleMenu());
    describe(this.menu, "メニュー");
    this.menu.btn.setAttribute("aria-expanded", "false");
    const toolRow = element("div", "control-group control-tools", [
      this.speed.slot,
      this.wholeMap.slot,
      this.menu.slot,
    ]);

    this.allGoddessBtn = button("全女神 ON", callbacks.onToggleAllAdjutants);
    this.menuEl.hidden = true;
    this.resourceHelpEl =
      callbacks.onNormalMode === undefined ? resourceHelp("loot", "stars") : resourceHelp("loot");
    this.menuEl.append(
      this.allGoddessBtn,
      button("新しいラン", () => {
        this.toggleMenu(false);
        callbacks.onRestart();
      }),
      groundLegend(),
      this.resourceHelpEl,
    );
    if (callbacks.onDebugSettings !== undefined) {
      this.menuEl.append(button("試遊の設定へ", callbacks.onDebugSettings));
    }
    if (callbacks.onNormalMode !== undefined) {
      this.menuEl.append(button("通常プレイへ", callbacks.onNormalMode));
    }
    // Only after a run, when the result was closed to look at the map.
    this.resultBtn = button("結果内訳", callbacks.onOpenResultModal, "hud-button primary");
    this.resultBtn.hidden = true;
    root.append(
      this.menuEl,
      this.resultBtn,
      this.abilityRow,
      this.squadRow,
      ...(this.groupMove === null
        ? []
        : [element("div", "group-move-row", [this.groupMove, this.groupDetail!])]),
      this.deploy.slot,
      buyRow,
      toolRow,
    );
  }

  /** Keep the four legacy placeholders and create more numbered controls only when used. */
  private ensureSquads(count: number): void {
    for (let squad = this.squads.length + 1; squad <= count; squad++) {
      const part = pictureButton("warrior", `squad-btn squad-color-${squad}`, () =>
        this.callbacks.onSelectSquad(squad),
      );
      // The same palette is used for map order lines and unit rings.
      if (squad > SQUAD_SLOTS) {
        part.btn.style.setProperty(
          "--squad-color",
          `#${squadColor(squad).toString(16).padStart(6, "0")}`,
        );
      }
      const countEl = element("span", "squad-count");
      const badge = icon("goddess");
      badge.classList.add("squad-goddess");
      part.btn.append(element("span", "squad-key", String(squad)), countEl, badge);
      this.squads.push({ part, countEl });
      this.squadRow.append(part.slot);
    }
  }

  /** Where the login puts its line (account.ts). */
  get menuRoot(): HTMLElement {
    return this.menuEl;
  }

  update(state: RunClientState, ui: ControlUiState): void {
    const { view, adjutantSquads } = state;
    const economy = view?.economy_rules !== "none";
    const lootHelp = this.resourceHelpEl.children[0] as HTMLElement | undefined;
    if (lootHelp !== undefined) {
      lootHelp.hidden = !economy;
      lootHelp.textContent = economy ? resourceExplanation("loot") : "";
    }
    const running = isRunCommandReady(state);
    const grouping = ui.groupSelection !== undefined;
    const canSingle = running && !grouping;
    const selectionChanged = this.selectedSquad !== ui.selectedSquad;
    this.selectedSquad = ui.selectedSquad;

    // Only the squads the run's setup has are shown (#121).
    const count = squadCountOf(state);
    this.ensureSquads(count);
    this.root.classList.toggle("many-squads", count > SQUAD_SLOTS);
    this.squads.forEach(({ part, countEl }, i) => {
      const squad = i + 1;
      const goddessOn = Boolean(adjutantSquads[i]);
      part.slot.hidden = squad > count;
      const selected = ui.groupSelection?.includes(squad) ?? ui.selectedSquad === squad;
      part.btn.classList.toggle("selected", selected);
      part.btn.classList.toggle("goddess-on", goddessOn);
      part.btn.setAttribute("aria-pressed", String(selected));
      const sq = view?.squads[i];
      if (view === null || sq === undefined) {
        part.textEl.textContent = "—";
        describe(part, `部隊${squad}`);
        return;
      }
      const power = squadPower(view, squad);
      const next = view.next_deploy_squad === squad;
      part.textEl.textContent = sq.deployed
        ? economy
          ? (power?.level ?? "—")
          : ""
        : next
          ? "出撃待"
          : "未出撃";
      part.btn.classList.toggle("next-deploy", next);
      countEl.textContent = sq.members > 1 ? `×${sq.members}` : "";
      part.btn.classList.toggle("all-down", sq.members > 0 && sq.downed >= sq.members);
      const recruit = purchaseStates(view, squad)?.recruit;
      const canFill = running && !goddessOn && !sq.deployed && next;
      part.btn.classList.toggle(
        "can-fill",
        canFill && recruit?.possible === true && recruit.affordable,
      );
      setJob(part.btn, sq.job);
      describe(
        part,
        squadText(
          squad,
          sq,
          power,
          goddessOn ? runGoddessName(state, squad, this.goddessName) : null,
          next,
          economy,
        ),
      );
    });

    if (selectionChanged && count > SQUAD_SLOTS) {
      this.squads[ui.selectedSquad - 1]?.part.btn.scrollIntoView({
        block: "nearest",
        inline: "nearest",
      });
    }
    if (this.groupMove !== null && this.groupDetail !== null) {
      this.groupMove.disabled = !running;
      this.groupMove.setAttribute("aria-pressed", String(grouping));
      this.groupMove.textContent = grouping ? "解除" : "複数選択";
      this.groupMove.setAttribute("aria-label", grouping ? "複数選択を解除" : "複数選択");
      const plan = planGroupMove(state, ui.groupSelection ?? []);
      this.groupDetail.textContent = grouping
        ? `選択 ${ui.groupSelection!.length}・送信候補 ${plan.targets.length}・残り枠目安 ${Math.max(0, (view?.command_cap ?? 0) - (view?.commands_used ?? 0))}${plan.skipped.length ? `｜除外: ${plan.skipped.join("、")}` : ""}｜地図で移動、個別操作は解除後`
        : (ui.groupLastSubmission ?? "移動先を一括指定");
    }
    const goddessOn = Boolean(adjutantSquads[ui.selectedSquad - 1]);
    const goddessName = runGoddessName(state, ui.selectedSquad, this.goddessName);
    const assigned = hasGoddessAssignment(state, ui.selectedSquad);
    const states = view === null ? null : purchaseStates(view, ui.selectedSquad);
    const sq = view?.squads[ui.selectedSquad - 1];
    // Ordinary entitlement is set only by an accepted Worker launch; debug
    // still needs the explicit trial and actual Worker View.
    const trial =
      economy &&
      (this.callbacks.onDebugSettings !== undefined || state.normalGrowthEntitled === true) &&
      state.setup?.ability_tp_trial === true &&
      sq?.ability_upgrades !== undefined;
    this.root.classList.toggle("ability-tp-trial", trial);
    this.updateAbilities(trial ? sq.ability_upgrades! : [], state, goddessName, goddessOn);
    this.deploy.slot.hidden = !trial || sq?.deployed !== false;
    this.deploy.btn.disabled = true;
    if (!this.deploy.slot.hidden && states !== null) {
      this.deploy.textEl.textContent = states.recruit.cost;
      this.deploy.btn.disabled = !canSingle || goddessOn || !states.recruit.possible;
      this.deploy.btn.classList.toggle(
        "affordable",
        !this.deploy.btn.disabled && states.recruit.affordable,
      );
      this.deploy.btn.classList.toggle("unaffordable", !states.recruit.affordable);
      const detail = goddessOn
        ? `${goddessName}が操作中（オフにしてください）`
        : states.recruit.text;
      describe(this.deploy, `出撃 ${states.recruit.cost} TP ${detail}`);
    }
    // Retain the intention displayed by this button until the next UI update:
    // an already-deployed response must not turn a stale deploy click into a recruit.
    this.recruitIntent = sq?.deployed === false && !trial ? "deploy" : "recruit";
    this.recruitLabel.textContent = nodeLabel(this.recruitIntent);
    for (const [node, part] of this.buys) {
      part.slot.hidden = !economy;
      const buy =
        trial && node === "recruit" && sq?.deployed === false
          ? states?.upgrade // The separate deploy button owns this intent in the trial.
          : states?.[node];
      const label = nodeLabel(node === "recruit" ? this.recruitIntent : node);
      part.textEl.textContent = buy?.cost ?? "—";
      part.btn.disabled = !canSingle || goddessOn || buy === undefined || !buy.possible;
      part.btn.classList.toggle("affordable", !part.btn.disabled && buy!.affordable);
      part.btn.classList.toggle("unaffordable", buy !== undefined && !buy.affordable);
      const text = goddessOn
        ? `${goddessName}が操作中（オフにすると手動で購入できます）`
        : (buy?.text ?? "");
      const namedCost =
        buy === undefined || buy.cost === "—" ? "" : `${buy.cost} ${resourceName("loot")}`;
      const hintCost = buy?.possible && namedCost !== "" ? `・費用 ${namedCost}` : "";
      describe(
        part,
        [label, namedCost, text].filter(Boolean).join(" "),
        `${label}：${text}${hintCost}`,
      );
    }

    if (this.ultimate !== null) {
      const part = this.ultimate;
      const skill = view?.squads[ui.selectedSquad - 1]?.ultimate;
      part.slot.hidden = skill === undefined;
      part.btn.disabled = !canSingle || goddessOn || !skill?.ready;
      part.btn.classList.toggle("active", !part.btn.disabled);
      if (skill !== undefined) {
        setJob(part.btn, skill.job);
        const cd = formatRemainingSeconds(skill.remaining_ticks, 0);
        const reason = !running
          ? "終了"
          : goddessOn
            ? "女神ON"
            : skill.ready
              ? "発動可"
              : (ULTIMATE_REASONS[skill.reason ?? ""] ?? "使用不可");
        part.textEl.textContent = cd;
        this.ultimateReason.textContent = reason;
        const detail = skill.reason ? rejectReasonInfo(skill.reason, goddessName).label : "";
        describe(
          part,
          `必殺技 部隊${ui.selectedSquad}・${jobLabel(skill.job)} 残り${cd} ${reason}`,
          `${jobLabel(skill.job)}の必殺技：残り${cd}・${reason}${detail ? `（${detail}）` : ""}`,
        );
      }
    }

    const waiting = state.status === "running" && view === null;
    const onOff = assigned ? (waiting ? "開始待ち" : goddessOn ? "ON" : "OFF") : "—";
    this.goddess.textEl.textContent = onOff;
    this.goddessNameEl.textContent = goddessName;
    this.goddessNameEl.hidden = goddessName === "女神";
    this.goddess.btn.classList.toggle("named-goddess", goddessName !== "女神");
    this.goddess.btn.disabled = !canSingle || !assigned;
    this.goddess.btn.classList.toggle("active", goddessOn);
    this.goddess.btn.setAttribute("aria-pressed", String(goddessOn));
    describe(
      this.goddess,
      assigned ? `${goddessName}: ${onOff}` : "担当なし",
      !assigned
        ? `部隊${ui.selectedSquad}には編成で女神を割り当ててください`
        : waiting
          ? "開始応答を待っています"
          : goddessOn
            ? `部隊${ui.selectedSquad}は${goddessName}が操作中（押すと自分で操作）`
            : `部隊${ui.selectedSquad}を${goddessName}に任せる`,
    );

    const allOn = allAdjutantsOn(state);
    this.allGoddessBtn.disabled = !canSingle || !hasAnyGoddessAssignment(state);
    this.allGoddessBtn.classList.toggle("active", allOn);
    this.allGoddessBtn.setAttribute("aria-pressed", String(allOn));
    const allLabel = runAllGoddessName(state, this.goddessName);
    this.allGoddessBtn.textContent = `${allLabel} ${waiting ? "開始待ち" : allOn ? "OFF" : "ON"}`;

    this.speed.textEl.textContent = `${ui.speed}倍`;
    this.speed.btn.classList.toggle("active", ui.speed !== 1);
    describe(this.speed, `速さ ${ui.speed}倍`);
    this.wholeMap.btn.disabled = ui.wholeMap;
    this.resultBtn.hidden = state.result === null;
  }

  private updateAbilities(
    offers: readonly AbilityUpgradeView[],
    state: RunClientState,
    goddessName: string,
    goddessOn: boolean,
  ): void {
    this.abilityRow.hidden = offers.length === 0;
    // Reuse slots across snapshots (and selections) rather than rebuild the
    // interactive elements each tick. A hidden slot never sends a command.
    while (this.abilityButtons.length < offers.length) {
      const part = pictureButton("upgrade", "ability-tp-btn", () => {
        if (!part.slot.hidden && !part.btn.disabled) this.callbacks.onBuyNode(entry.node);
      });
      const caption = element("span", "ability-tp-caption");
      const effect = element("span", "ability-tp-effect");
      const reason = element("span", "ability-tp-reason");
      part.btn.textContent = "";
      part.btn.append(caption, part.textEl, effect, reason);
      const entry = { part, caption, effect, reason, node: "" };
      this.abilityButtons.push(entry);
      this.abilityRow.append(part.slot);
    }
    for (const [i, entry] of this.abilityButtons.entries()) {
      const offer = offers[i];
      const { part, caption, effect, reason } = entry;
      part.slot.hidden = offer === undefined;
      entry.node = offer?.node ?? "";
      if (offer === undefined) {
        part.btn.disabled = true;
        continue;
      }
      const label = abilityLabel(offer.ability);
      const status = !isRunCommandReady(state)
        ? "終了"
        : goddessOn
          ? "女神ON"
          : offer.ready
            ? "購入可"
            : (ABILITY_TP_REASONS[offer.reason ?? ""] ?? "購入不可");
      caption.textContent = label;
      part.textEl.textContent = `Lv${offer.level}/${offer.cap}・${offer.next_cost === 0 ? "—" : offer.next_cost + " TP"}`;
      effect.textContent = abilityTpEffectText(offer);
      reason.textContent = status;
      part.btn.disabled = !isRunCommandReady(state) || goddessOn || !offer.ready;
      part.btn.classList.toggle("affordable", !part.btn.disabled);
      const detail = goddessOn
        ? `${goddessName}が操作中（オフにしてください）`
        : offer.reason
          ? rejectReasonInfo(offer.reason, goddessName).label
          : "";
      describe(
        part,
        `${label} TP強化 部隊${this.selectedSquad} ${part.textEl.textContent} ${effect.textContent} ${status}`,
        [
          label,
          part.textEl.textContent,
          effect.textContent,
          "定義上の次効果（実効は状況による）",
          status,
          detail,
        ]
          .filter(Boolean)
          .join("・"),
      );
    }
  }

  private toggleMenu(open = Boolean(this.menuEl.hidden)): void {
    this.menuEl.hidden = !open;
    this.menu.btn.setAttribute("aria-expanded", String(open));
    this.menu.btn.classList.toggle("active", open);
  }
}

/** Shows the squad's job as its picture; one that has none yet keeps the last. */
function setJob(btn: HTMLElement, job: string): void {
  const picture = btn.querySelector(".icon");
  const preset = jobPresentation(job);
  if (picture !== null && preset !== undefined) {
    picture.className = `icon icon-${preset.icon}`;
  }
}

function squadText(
  squad: number,
  sq: SquadView,
  power: ReturnType<typeof squadPower>,
  goddessName: string | null,
  next: boolean,
  economy: boolean,
): string {
  const parts = [
    `部隊${squad}・${jobLabel(sq.job)}`,
    sq.deployed ? `${sq.members}人` : next ? "未出撃・次に出撃可" : "未出撃",
  ];
  if (sq.downed > 0) {
    parts.push(`倒れている冒険者: ${sq.downed}人`);
  }
  if (power !== undefined) {
    if (economy) parts.push(power.level);
    parts.push(power.stats);
  }
  if (goddessName !== null) {
    parts.push(`${goddessName}が操作中`);
  }
  return parts.join(" ");
}

/** The two kinds of ground, the only marks on the map whose shape does not tell what they are. */
function groundLegend(): HTMLElement {
  return element(
    "div",
    "ground-legend",
    (
      [
        ["blocked", "通れない所"],
        ["slow", "遅くなる所"],
      ] as const
    ).map(([kind, label]) =>
      element("span", "legend-item", [
        element("span", `legend-swatch legend-${kind}`),
        element("span", "", label),
      ]),
    ),
  );
}
