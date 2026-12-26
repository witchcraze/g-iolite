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

const SETUP_GROUP_LABELS = {
  standard: "標準・段1〜3の進行",
  normalStages: "段4〜5・通常由来の比較準備",
  jobs: "職・必殺技・装備の試遊",
  growth: "MP育成・TP強化の試遊",
  enemies: "敵・闇だまり・攻略報酬",
  capacity: "多部隊・女神の試遊",
} as const;
type SetupGroup = keyof typeof SETUP_GROUP_LABELS;

/** Classify existing IDs, not a second registry of play rules. */
const PRESET_LABELS: Readonly<Record<SetupPresetName, readonly [SetupGroup, string]>> = {
  default: ["standard", "標準（従来4職）"],
  first_play: ["standard", "初回の状態（比較用）"],
  jobs_bronze: ["jobs", "ブロンズ4職の試遊"],
  nest_composition_trial: ["enemies", "闇だまり別の敵構成（試遊）"],
  guild_attack_trial: ["enemies", "速敵の拠点優先・到達後も攻撃（試遊）"],
  front_renewal_trial: ["enemies", "旧内側の闇だまり更新（試遊）"],
  ranged_enemy_trial: ["enemies", "進行早送り・新種確認（試遊）"],
  ranged_early_trial: ["enemies", "遠撃ち5%早期露出・索敵の対照（段4銅・試遊）"],
  ranged_standoff_trial: ["enemies", "遠撃ち5%早期露出・射程内索敵の候補（段4銅・試遊）"],
  ranged_standoff_cancelled_wave_payout: [
    "enemies",
    "遠撃ち・射程内索敵＋確定取消波TP（段4銅・試遊）",
  ],
  jobs_silver: ["jobs", "シルバー4職の試遊"],
  jobs_gold: ["jobs", "ゴールド4職の試遊"],
  nest_reward_trial: ["enemies", "闇だまり攻略TP前倒し（ゴールド4職・試遊）"],
  territory_site_strike_guild_normalized: ["enemies", "灯喰いの本拠点射撃1/4（段4銅・試遊）"],
  territory_site_strike_trial: ["enemies", "灯喰いの灯火・本拠点攻撃（段4銅・試遊）"],
  territory_lamp_trial: ["enemies", "攻略した灯火による領域強化（段4銅・試遊）"],
  stage4_bronze_cancelled_wave_payout: ["enemies", "確定取消波TP（段4銅・試遊）"],
  stage5_slots_1_cancelled_wave_payout: ["enemies", "確定取消波TP（段5金1枠・試遊）"],
  jobs_silver_ultimate: ["jobs", "シルバー4職・必殺技（試遊準備）"],
  jobs_gold_ultimate: ["jobs", "ゴールド4職・必殺技（試遊準備）"],
  jobs_silver_ultimate_goddess: ["jobs", "シルバー4職・女神の必殺技判断（試遊）"],
  jobs_gold_ultimate_goddess: ["jobs", "ゴールド4職・女神の必殺技判断（試遊）"],
  ability_slots_trial: ["jobs", "階級別アビリティ枠（試遊）"],
  job_growth_trial: ["growth", "職基礎MP改修（試遊）"],
  ability_growth_trial: ["growth", "能力MP改修・TP上限候補（試遊）"],
  ability_tp_trial: ["growth", "部隊別能力TP強化（試遊）"],
  ultimate_growth_trial: ["growth", "必殺技個別MP育成（試遊）"],
  squads_8_trial: ["capacity", "8部隊の順次出撃（試遊）"],
  squads_20_trial: ["capacity", "20部隊の順次出撃（試遊）"],
  first_state: ["standard", "開放前（戦士1人）"],
  squads_2: ["standard", "部隊2つ"],
  squads_3: ["standard", "部隊3つ"],
  squads_4: ["standard", "部隊4つ"],
  members_2: ["standard", "部隊4つ・2人まで"],
  members_3: ["standard", "部隊4つ・3人まで"],
  members_4: ["standard", "部隊4つ・4人まで"],
  members_5: ["standard", "部隊4つ・5人まで"],
  start_loot_up_1: ["standard", "初期TP 1段目"],
  income_up_1: ["standard", "毎秒TP 1段目"],
  start_loot_up_2: ["standard", "初期TP 2段目"],
  income_up_2: ["standard", "毎秒TP 2段目"],
  stage4_bronze: ["normalStages", "段4・通常開放ブロンズ編成（比較）"],
  stage4_silver: ["normalStages", "段4・通常開放シルバー編成（比較）"],
  stage4_gold: ["normalStages", "段4・通常開放ゴールド編成（比較）"],
  stage5_slots_1: ["normalStages", "段5・ゴールド1枠装備（比較）"],
  stage5_slots_2: ["normalStages", "段5・ゴールド2枠装備（比較）"],
  stage5_slots_3: ["normalStages", "段5・ゴールド3枠装備（比較）"],
  stage7_goddess_trial: ["capacity", "段7女神試遊（段5戦力・構成、段6育成未適用）"],
};

interface LaunchOption {
  readonly value: string;
  readonly label: string;
}
interface LaunchGroup {
  readonly label: string;
  readonly options: readonly LaunchOption[];
}

export function setupLaunchGroups(): LaunchGroup[] {
  return Object.entries(SETUP_GROUP_LABELS).map(([group, label]) => ({
    label,
    options: SETUP_PRESET_NAMES.filter((name) => PRESET_LABELS[name][0] === group).map((value) => ({
      value,
      label: PRESET_LABELS[value][1],
    })),
  }));
}

const SETUP_NOTES: Partial<Record<SetupPresetName, string>> = {
  territory_site_strike_guild_normalized:
    "対照：灯喰いの実拠点攻撃。灯火への威力は変更せず、本拠点にだけ旧単体毎秒圧。延命で後半の敵圧を観察する仮候補。",
  territory_site_strike_trial:
    "対照：領域強化。全域圧を廃し、灯喰いの単一拠点への遠距離攻撃で灯火を失う試遊。",
  territory_lamp_trial:
    "段4銅と同準備。攻略灯火が次tickから味方の攻撃・防御・回復を強化。重複相乗、値は仮。灯喰いの従来圧は維持。",
  stage4_bronze: "通常由来の開放準備。固定試遊のブロンズ4職とは別です。",
  stage4_silver: "通常由来の開放準備。固定試遊のシルバー4職とは別です。",
  stage4_gold: "通常由来の開放準備。固定試遊のゴールド4職とは別です。",
  jobs_bronze: "固定試遊準備。段4の通常由来の開放準備とは別です。",
  jobs_silver: "固定試遊準備。段4の通常由来の開放準備とは別です。",
  jobs_gold: "固定試遊準備。段4の通常由来の開放準備とは別です。",
  guild_attack_trial: "対照：闇だまり別の敵構成。同じ戦力で速敵の拠点優先・到達後残留を試す。",
  front_renewal_trial: "対照：速敵の拠点優先・到達後も攻撃。旧内側の闇だまり更新を追加。",
  nest_reward_trial: "対照：ゴールド4職の試遊。巣撃破時のTP前倒し候補。",
  stage4_bronze_cancelled_wave_payout:
    "対照：段4・通常開放ブロンズ。闇だまり撃破時に確定済み取消波の名目TPのみ追加。次購入の早さを比較する試遊です。",
  stage5_slots_1_cancelled_wave_payout:
    "対照：段5・ゴールド1枠。確定済み取消波の名目TPのみ追加。早攻めで成績が悪化した測定例もある試遊です。",
  ranged_enemy_trial: "新種確認用の進行早送り（灯喰いなし）。通常の釣り合いではありません。",
  ranged_early_trial:
    "対照：段4銅・TP600・通常由来の戦力。深さ4から次の出現波に遠撃ち5%を混ぜる。索敵は従来のまま、通常採用前の試遊です。",
  ranged_standoff_trial:
    "対照：遠撃ち5%早期露出。遠撃ちだけ実射程まで索敵。弓で待機・前進を比較する。通常採用前の試遊です。",
  ranged_standoff_cancelled_wave_payout:
    "対照：遠撃ち5%・実射程索敵の候補。確定済み取消波の名目TPだけ追加。早攻めの得点が増えた一方、生存・被害が悪化した測定例もある試遊です。",
  jobs_silver_ultimate: "対照：シルバー4職の試遊。必殺技を追加。",
  jobs_gold_ultimate: "対照：ゴールド4職の試遊。必殺技を追加。",
  jobs_silver_ultimate_goddess: "対照：シルバー4職・必殺技。準備既定の女神が異なります。",
  jobs_gold_ultimate_goddess: "対照：ゴールド4職・必殺技。準備既定の女神が異なります。",
  ability_growth_trial: "固定MP育成。能力TP購入は無効（上限候補の比較）。",
  ability_tp_trial: "対照：能力MP改修・TP上限候補。同じ固定MP育成で部隊別TP購入を有効化。",
  ultimate_growth_trial: "対照：ゴールド4職・女神の必殺技判断。技のMP育成あり。",
  squads_8_trial: "技術試遊：8枠を順番に出撃。通常上限は4部隊。",
  squads_20_trial:
    "技術試遊：20枠・横スクロールと複数選択で一括移動。通常上限は4部隊。採用規模・実端末の動作保証ではありません。",
  stage7_goddess_trial: "段5戦力・構成で女神を比較する固定準備。段6育成なし。",
};

const GODDESS_LABELS: Readonly<Record<GoddessTrialName, string>> = {
  shared_basic: "同一ID・基本判断",
  split_basic: "2つのID・同じ基本判断",
  shared_tactical: "同一ID・相性/守備/技判断",
  shared_ability_tp: "同一ID・戦況別TP投資（部隊別能力試遊）",
  shared_escort_control: "回復同行の対照（同一ID）",
  shared_escort: "回復同行の試遊（同一ID）",
  shared_multifront_control: "多方面配備の対照（同一ID）",
  shared_multifront: "多方面配備の試遊（同一ID）",
};

export function goddessLaunchGroups(): LaunchGroup[] {
  return [
    { label: "準備の既定", options: [{ value: "", label: "準備既定の女神（手動ON/OFF）" }] },
    ...(
      [
        ["shared", "共有・相性・TP判断"],
        ["twins", "同条件の対照／候補"],
      ] as const
    ).map(([group, label]) => ({
      label,
      options: GODDESS_TRIAL_NAMES.filter((name) => GODDESS_GROUPS[name] === group).map(
        (value) => ({
          value,
          label: GODDESS_LABELS[value],
        }),
      ),
    })),
    {
      label: "鉱物名の個別女神（仮性能）",
      options: goddessRoster().map((entry) => ({
        value: entry.id,
        label: rosterEntryLabel(entry),
      })),
    },
  ];
}

const GODDESS_GROUPS: Readonly<Record<GoddessTrialName, "shared" | "twins">> = {
  shared_basic: "shared",
  split_basic: "shared",
  shared_tactical: "shared",
  shared_ability_tp: "shared",
  shared_escort_control: "twins",
  shared_escort: "twins",
  shared_multifront_control: "twins",
  shared_multifront: "twins",
};

const GODDESS_NOTES: Partial<Record<GoddessTrialName, string>> = {
  split_basic: "対照：同一ID・基本判断。同じ判断で共有手数の分担だけが異なります。",
  shared_tactical: "対照：同一ID・基本判断。手数/反応を揃えて判断を比較。",
  shared_ability_tp: "対照：同一ID・基本判断。部隊別能力TP強化の準備のみ選択可。",
  shared_escort_control: "対照／候補は同じ手数と反応。準備・シードも揃えて比較。",
  shared_escort: "対照：回復同行の対照（同一ID）。通常採用は保留。",
  shared_multifront_control: "対照／候補は同じ手数と反応。準備・シードも揃えて比較。",
  shared_multifront: "対照：多方面配備の対照（同一ID）。通常採用は保留。",
};

function appendGroups(select: HTMLSelectElement, groups: readonly LaunchGroup[]): void {
  for (const group of groups) {
    const optgroup = document.createElement("optgroup");
    optgroup.label = group.label;
    for (const option of group.options) optgroup.append(new Option(option.label, option.value));
    select.append(optgroup);
  }
}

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
  appendGroups(setup, setupLaunchGroups());
  const setupSummary = document.createElement("p");
  setupSummary.id = "debug-setup-summary";
  setupSummary.className = "debug-choice-summary";
  setup.setAttribute("aria-describedby", setupSummary.id);
  const updateSetupSummary = () => {
    if (!isSetupPresetName(setup.value)) return;
    const note = SETUP_NOTES[setup.value];
    setupSummary.textContent = `準備ID：${setup.value}${note ? "。 " + note : ""}`;
  };
  setup.addEventListener("change", updateSetupSummary);
  updateSetupSummary();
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
          ? "部隊別TP強化の試遊（購入は部隊パネルから、状況別TP投資は女神の専用設定で試せます）。詠唱短縮の丸め・固有回復の埋没あり。固定準備での試遊です。通常の仮開通済みMP育成・TP強化とは別で、セーブには影響しません。"
          : "この比較準備ではTP強化なし（上限は候補）、詠唱短縮の丸め・固有回復の埋没あり。固定準備での試遊です。通常の仮開通済みMP育成・TP強化とは別で、セーブには影響しません。";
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
  appendGroups(goddess, goddessLaunchGroups());
  const goddessSummary = document.createElement("p");
  goddessSummary.id = "debug-goddess-summary";
  goddessSummary.className = "debug-choice-summary";
  goddess.setAttribute("aria-describedby", goddessSummary.id);
  const updateGoddessSummary = () => {
    if (goddess.value === "") {
      goddessSummary.textContent =
        "準備既定の判断を使用。開始時はOFF、部隊パネルからONにできます。";
      return;
    }
    const note = isGoddessTrialName(goddess.value) ? GODDESS_NOTES[goddess.value] : undefined;
    goddessSummary.textContent = `女神ID：${goddess.value}。 選択した試遊女神は開始時ON。${note ? " " + note : ""}`;
  };
  goddess.addEventListener("change", updateGoddessSummary);
  const tpOption = Array.from(goddess.options).find((opt) => opt.value === "shared_ability_tp")!;
  const updateTpChoice = () => {
    tpOption.disabled = setup.value !== "ability_tp_trial";
    if (tpOption.disabled && goddess.value === tpOption.value) goddess.value = "";
    updateGoddessSummary();
  };
  setup.addEventListener("change", updateTpChoice);
  updateTpChoice();
  const roster = goddessRoster();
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
        setup.value !== "ranged_early_trial" &&
        setup.value !== "ranged_standoff_trial" &&
        setup.value !== "ranged_standoff_cancelled_wave_payout" &&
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
    setupSummary,
    equipment,
    seedLabel,
    seed,
    goddessLabel,
    goddess,
    goddessSummary,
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
