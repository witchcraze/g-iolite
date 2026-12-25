import {
  SETUP_PRESET_NAMES,
  GODDESS_TRIAL_NAMES,
  GODDESS_ROSTER_VERSION,
  MAX_GODDESS_GROWTH_LEVEL,
  goddessRoster,
  resolveRosterGoddess,
  type RosterTrialSelection,
  isGoddessTrialName,
  type GoddessTrialName,
  isSetupPresetName,
  resolveSetupPreset,
  abilityGrowthPreview,
  type SetupPresetName,
} from "@g-iolite/session";
import { button } from "./dom.js";
import { abilityLabel, jobLabel, rosterEntryLabel, rosterTrialSummary } from "./labels.js";
import { debugRunSearch, parseRunUrl } from "./url.js";

/** Existing named setups, in the order the session exposes them. */
const PRESET_LABELS: Readonly<Record<SetupPresetName, string>> = {
  default: "標準（従来4職）",
  first_play: "初回の状態（比較用）",
  jobs_bronze: "ブロンズ4職の試遊",
  nest_composition_trial: "闇だまり別の敵構成（試遊）",
  guild_attack_trial: "速敵の拠点優先・到達後も攻撃（試遊）",
  front_renewal_trial: "旧内側の闇だまり更新（試遊）",
  ranged_enemy_trial: "進行早送り・新種確認（試遊）",
  jobs_silver: "シルバー4職の試遊",
  jobs_gold: "ゴールド4職の試遊",
  nest_reward_trial: "闇だまり攻略TP前倒し（ゴールド4職・試遊）",
  jobs_silver_ultimate: "シルバー4職・必殺技（試遊準備）",
  jobs_gold_ultimate: "ゴールド4職・必殺技（試遊準備）",
  jobs_silver_ultimate_goddess: "シルバー4職・女神の必殺技判断（試遊）",
  jobs_gold_ultimate_goddess: "ゴールド4職・女神の必殺技判断（試遊）",
  ability_slots_trial: "階級別アビリティ枠（試遊）",
  job_growth_trial: "職基礎MP改修（試遊）",
  ability_growth_trial: "能力MP改修・TP上限候補（試遊）",
  ability_tp_trial: "部隊別能力TP強化（試遊）",
  ultimate_growth_trial: "必殺技個別MP育成（試遊）",
  squads_8_trial: "8部隊の順次出撃（試遊）",
  squads_20_trial: "20部隊の順次出撃（試遊）",
  first_state: "開放前（戦士1人）",
  squads_2: "部隊2つ",
  squads_3: "部隊3つ",
  squads_4: "部隊4つ",
  members_2: "部隊4つ・2人まで",
  members_3: "部隊4つ・3人まで",
  members_4: "部隊4つ・4人まで",
  members_5: "部隊4つ・5人まで",
  start_loot_up_1: "初期TP 1段目",
  income_up_1: "毎秒TP 1段目",
  start_loot_up_2: "初期TP 2段目",
  income_up_2: "毎秒TP 2段目",
  stage4_bronze: "段4・通常開放ブロンズ編成（比較）",
  stage4_silver: "段4・通常開放シルバー編成（比較）",
  stage4_gold: "段4・通常開放ゴールド編成（比較）",
  stage5_slots_1: "段5・ゴールド1枠装備（比較）",
  stage5_slots_2: "段5・ゴールド2枠装備（比較）",
  stage5_slots_3: "段5・ゴールド3枠装備（比較）",
  stage7_goddess_trial: "段7女神試遊（段5戦力・構成、段6育成未適用）",
};

interface DebugLaunchCallbacks {
  readonly onStart: (search: string) => void;
  readonly onNormal: () => void;
}

/** The debug launch has no ProfileStore, MP chart, account or game worker. */
export function showDebugLaunch(root: HTMLElement, callbacks: DebugLaunchCallbacks): void {
  const dialog = document.createElement("dialog");
  dialog.className = "account-dialog debug-launch";
  dialog.setAttribute("aria-labelledby", "debug-launch-title");
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
  });

  const title = document.createElement("h2");
  title.id = "debug-launch-title";
  title.textContent = "デバッグモード";
  const note = document.createElement("p");
  note.textContent = "比較・再現用の試遊です。MPは獲得せず、通常のセーブや開放には影響しません。";
  const form = document.createElement("form");
  const setupLabel = document.createElement("label");
  setupLabel.htmlFor = "debug-setup";
  setupLabel.textContent = "試遊する準備";
  const setup = document.createElement("select");
  setup.id = setupLabel.htmlFor;
  for (const name of SETUP_PRESET_NAMES) {
    setup.add(new Option(PRESET_LABELS[name] + " (" + name + ")", name));
  }
  const equipment = document.createElement("ul");
  equipment.hidden = true;
  const showEquipment = (): void => {
    equipment.replaceChildren();
    equipment.hidden =
      setup.value !== "ability_slots_trial" &&
      setup.value !== "ability_growth_trial" &&
      setup.value !== "ability_tp_trial";
    if (equipment.hidden) return;
    const trial = resolveSetupPreset(
      setup.value === "ability_tp_trial"
        ? "ability_tp_trial"
        : setup.value === "ability_growth_trial"
          ? "ability_growth_trial"
          : "ability_slots_trial",
    );
    const growth = abilityGrowthPreview(trial);
    for (const job of trial.squad_jobs) {
      const line = document.createElement("li");
      const names = trial.abilities
        .filter((a) => a.job === job)
        .map((a) => {
          const row = growth.find((entry) => entry.ability === a.ability);
          if (row === undefined) return abilityLabel(a.ability);
          return `${abilityLabel(a.ability)} MP Lv${row.level}（TP上限候補 ${row.tpCap}）`;
        });
      line.textContent = `${jobLabel(job)}（${trial.ability_slots?.[job] ?? 1}枠）：${names.join("、")}`;
      equipment.append(line);
    }
    if (setup.value === "ability_growth_trial" || setup.value === "ability_tp_trial") {
      const notice = document.createElement("li");
      notice.textContent =
        setup.value === "ability_tp_trial"
          ? "部隊別TP強化の試遊（購入は部隊パネルから、状況別TP投資は女神の専用設定で試せます）。詠唱短縮の丸め・固有回復の埋没あり。通常販売なし。"
          : "この比較準備ではTP強化なし（上限は候補）、詠唱短縮の丸め・固有回復の埋没あり。通常販売なし。";
      equipment.append(notice);
    }
  };
  setup.addEventListener("change", showEquipment);
  const seedLabel = document.createElement("label");
  seedLabel.htmlFor = "debug-seed";
  seedLabel.textContent = "シード（任意、未入力ならランごとに生成）";
  const seed = document.createElement("input");
  seed.id = seedLabel.htmlFor;
  seed.type = "text";
  seed.inputMode = "numeric";
  seed.autocomplete = "off";
  const goddessLabel = document.createElement("label");
  goddessLabel.htmlFor = "debug-goddess";
  goddessLabel.textContent = "女神の試遊設定（仮性能）";
  const goddess = document.createElement("select");
  goddess.id = goddessLabel.htmlFor;
  goddess.add(new Option("従来の女神（通常比較）", ""));
  const goddessLabels: Readonly<Record<GoddessTrialName, string>> = {
    shared_basic: "同一ID・基本判断",
    split_basic: "2つのID・同じ基本判断",
    shared_tactical: "同一ID・相性/守備/技判断",
    shared_ability_tp: "同一ID・戦況別TP投資（部隊別能力試遊）",
    shared_escort_control: "回復同行の対照（同一ID）",
    shared_escort: "回復同行の試遊（同一ID）",
    shared_multifront_control: "多方面配備の対照（同一ID）",
    shared_multifront: "多方面配備の試遊（同一ID）",
  };
  for (const name of GODDESS_TRIAL_NAMES) goddess.add(new Option(goddessLabels[name], name));
  const tpOption = Array.from(goddess.options).find((opt) => opt.value === "shared_ability_tp")!;
  const updateTpChoice = () => {
    tpOption.disabled = setup.value !== "ability_tp_trial";
    if (tpOption.disabled && goddess.value === tpOption.value) goddess.value = "";
  };
  setup.addEventListener("change", updateTpChoice);
  updateTpChoice();
  const roster = goddessRoster();
  for (const entry of roster) goddess.add(new Option(rosterEntryLabel(entry), entry.id));
  const growthFields = document.createElement("div");
  growthFields.hidden = true;
  const makeLevel = (id: string, name: string) => {
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = name;
    const select = document.createElement("select");
    select.id = id;
    for (let level = 0; level <= MAX_GODDESS_GROWTH_LEVEL; level++)
      select.add(new Option(`Lv${level}`, String(level)));
    growthFields.append(label, select);
    return select;
  };
  const capacity = makeLevel("debug-goddess-capacity", "共有手数の強化（仮）");
  const reaction = makeLevel("debug-goddess-reaction", "反応時間の強化（仮）");
  const summary = document.createElement("p");
  growthFields.append(summary);
  const rosterSelection = (): RosterTrialSelection | undefined =>
    roster.some((entry) => entry.id === goddess.value)
      ? {
          id: goddess.value,
          growth: { capacity: Number(capacity.value), reaction: Number(reaction.value) },
        }
      : undefined;
  const updateGrowth = () => {
    const selection = rosterSelection();
    growthFields.hidden = selection === undefined;
    summary.textContent =
      selection === undefined
        ? ""
        : rosterTrialSummary(
            resolveRosterGoddess(selection.id, GODDESS_ROSTER_VERSION, selection.growth),
          );
  };
  goddess.addEventListener("change", updateGrowth);
  capacity.addEventListener("change", updateGrowth);
  reaction.addEventListener("change", updateGrowth);

  const detailsLabel = document.createElement("label");
  detailsLabel.className = "debug-details";
  const details = document.createElement("input");
  details.type = "checkbox";
  details.checked = true;
  // The composition trial already puts its forecast on the map. On a small
  // screen the detailed log would cover much of it. Leave an explicit user
  // choice alone when the preparation changes, and keep the old default for
  // every other preparation.
  let detailsChosen = false;
  details.addEventListener("change", () => {
    detailsChosen = true;
  });
  setup.addEventListener("change", () => {
    if (!detailsChosen)
      details.checked =
        setup.value !== "nest_composition_trial" &&
        setup.value !== "guild_attack_trial" &&
        setup.value !== "front_renewal_trial" &&
        setup.value !== "ranged_enemy_trial" &&
        setup.value !== "squads_8_trial" &&
        setup.value !== "squads_20_trial";
  });
  detailsLabel.append(details, "詳細デバッグ表示（数値・ログ・敵の道筋）");
  const problem = document.createElement("p");
  problem.setAttribute("role", "status");
  const actions = document.createElement("div");
  actions.className = "account-actions";
  const start = document.createElement("button");
  start.type = "submit";
  start.className = "hud-button primary";
  start.textContent = "試遊を始める";
  actions.append(button("通常プレイへ", callbacks.onNormal), start);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = setup.value;
    if (!isSetupPresetName(name)) {
      problem.textContent = "試遊する準備を選んでください。";
      return;
    }
    const search = debugRunSearch(
      name,
      seed.value,
      details.checked,
      isGoddessTrialName(goddess.value) ? goddess.value : rosterSelection(),
    );
    if (parseRunUrl(search).seedWasInvalid) {
      problem.textContent = "シードは0以上の安全な範囲の整数を入力してください。";
      seed.focus();
      return;
    }
    callbacks.onStart(search);
  });
  form.append(
    setupLabel,
    setup,
    equipment,
    seedLabel,
    seed,
    goddessLabel,
    goddess,
    growthFields,
    detailsLabel,
    problem,
    actions,
  );
  dialog.append(title, note, form);
  root.append(dialog);
  dialog.showModal();
  setup.focus({ preventScroll: true });
}
