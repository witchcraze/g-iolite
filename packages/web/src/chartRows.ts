import {
  MetaReason,
  abilityRankJob,
  growthPreview,
  type GrowthChoice,
  defaultChart,
  isAvailable,
  normalJobHasUltimate,
  openItem,
  tuningChanges,
  type Chart,
  type ChartItem,
  type MetaReasonValue,
  type SavedProfile,
  type TuningChange,
} from "@g-iolite/session";
import {
  abilityDescription,
  definedEffectText,
  abilityLabel,
  goddessIdentityLabel,
  jobLabel,
  RESOURCE_LABELS,
} from "./labels.js";

/**
 * Provisional display names for tuning items whose effect keys do not carry
 * their step number on their own 【仮】 (#177).
 */
const CHART_NAMES: Readonly<Record<string, string>> = {
  start_loot_up_1: `初期${RESOURCE_LABELS.loot.short}：1段目`,
  start_loot_up_2: `初期${RESOURCE_LABELS.loot.short}：2段目`,
  income_up_1: `毎秒の${RESOURCE_LABELS.loot.short}収入：1段目`,
  income_up_2: `毎秒の${RESOURCE_LABELS.loot.short}収入：2段目`,
};

/** Display name of a chart item 【仮】 (#177, #317). */
export function chartItemName(item: ChartItem): string {
  const custom = CHART_NAMES[item.id];
  if (custom !== undefined) {
    return custom;
  }
  const e = item.effect;
  switch (e.kind) {
    case "squads":
      return `部隊の数：${e.count}つ`;
    case "squad_limit":
      return `部隊の人数：${e.limit}人`;
    case "job":
      return `職：${jobLabel(e.job)}`;
    case "ability":
      return `アビリティ：${abilityLabel(e.ability)}`;
    case "tuning":
      return item.id;
    case "lineage_ability_slots":
      return `${jobLabel(e.lineage)}系統：アビリティ${e.slots}枠`;
    case "ability_slots":
      return `アビリティ枠：${e.slots}つ`;
    case "job_level":
      return `${jobLabel(e.job)}の強化：Lv${e.level}`;
    case "ability_level":
      return `${abilityLabel(e.ability)}の強化：Lv${e.level}`;
    case "ultimate_level":
      return `${jobLabel(e.job)}の必殺技：Lv${e.level}`;
    case "goddess_rank":
      return `女神の共通開放：${e.rank}段目`;
    case "goddess":
      return `女神：${goddessIdentityLabel(e.goddess)}`;
    case "goddess_level":
      return `${goddessIdentityLabel(e.goddess)}・${e.axis === "capacity" ? "手数" : "反応"} Lv${e.level}`;
  }
}

/** What an item changes besides its name, in words 【仮】 (#177). Add a line when an item changes another value. */
const CHANGE_TEXTS: Partial<Record<TuningChange["key"], (from: number, to: number) => string>> = {
  start_loot: (from, to) => `初期${RESOURCE_LABELS.loot.short} ${from}→${to}`,
  // From 1/100 a tick to a second of 10 ticks.
  loot_per_tick: (from, to) => `毎秒の${RESOURCE_LABELS.loot.short}収入 ${from / 10}→${to / 10}`,
  upgrade_member_cost_percent: (from, to) => `2人目からの強化の値段 ${from}%→${to}%`,
  spawn_per_window: (from, to) => `敵の数 ${to / from}倍`,
  upgrade_cost_growth_percent: (from, to) => `強化の値上がり ${from}%→${to}%`,
};

export type ChartRowStatus = "open" | "available" | "short" | "locked";

export interface ChartRow {
  readonly id: string;
  readonly name: string;
  readonly price: number;
  readonly status: ChartRowStatus;
  /** Depth inside its branch (0 for trunk items and branch roots). */
  readonly depth: number;
  /** Why the item cannot be opened now, or null when it can. */
  readonly refusal: MetaReasonValue | null;
  /** The names of the items that must be opened first. */
  readonly missing: readonly string[];
  /** What else the item changes in a run, from the core's own values. */
  readonly changes: readonly string[];
}

export interface ChartGroup {
  readonly id: string;
  readonly kind: "trunk" | "branch" | "goddess" | "growth";
  readonly title: string;
  /** Name of the trunk item this branch forks from, or null for the trunk / merged tail. */
  readonly from: string | null;
  readonly rows: readonly ChartRow[];
}

const cachedChanges = new Map<string, readonly string[]>();
// Kept in legacy preparations for replay, but irrelevant to an economy-free
// initial party. Never advertise a change in a disabled purchase or resource.
const LEGACY_ECONOMY_KEYS = new Set<string>([
  "start_loot",
  "loot_per_tick",
  "kill_loot_percent",
  "apex_loot",
  "nest_loot_bonus",
  "upgrade_step_percent",
  "upgrade_growth_percent",
  "upgrade_cost_growth_percent",
  "upgrade_member_cost_percent",
  "recruit_base_count",
  "recruit_stage_percent",
]);

function changesFor(id: string, isDefault: boolean): readonly string[] {
  if (!isDefault) {
    return [];
  }
  const hit = cachedChanges.get(id);
  if (hit !== undefined) {
    return hit;
  }
  const lines = tuningChanges(id)
    .filter(({ key }) => !LEGACY_ECONOMY_KEYS.has(key))
    .map(({ key, from, to }) => CHANGE_TEXTS[key]?.(from, to) ?? `${key} ${from}→${to}`);
  cachedChanges.set(id, lines);
  return lines;
}

function statusOf(refusal: MetaReasonValue | null): ChartRowStatus {
  switch (refusal) {
    case null:
      return "available";
    case MetaReason.AlreadyOpen:
      return "open";
    case MetaReason.NotEnoughStars:
      return "short";
    default:
      return "locked";
  }
}

function branchTitle(root: ChartItem): string {
  const e = root.effect;
  if (e.kind === "job") {
    return `${jobLabel(e.job)}の枝`;
  }
  if (e.kind === "ability") {
    return `${abilityLabel(e.ability)}の枝`;
  }
  const name = chartItemName(root);
  const head = name.split("：")[0] ?? name;
  return `${head}の枝`;
}

/**
 * Groups the playable items of the unlock chart into the trunk and its branches
 * purely from each item's `requires` links (#317). Items whose effects are still
 * waiting (`!isAvailable`) are left out.
 */
export function chartGroups(profile: SavedProfile, chart: Chart = defaultChart()): ChartGroup[] {
  const isDefault = chart === defaultChart();
  const playable = chart.filter(isAvailable);
  const goddessItems = playable.filter(
    (it) =>
      it.effect.kind === "goddess" ||
      it.effect.kind === "goddess_level" ||
      it.effect.kind === "goddess_rank",
  );
  const goddessIds = new Set(goddessItems.map((it) => it.id));
  const growthItems = playable.filter((it) =>
    ["job_level", "ability_level", "ultimate_level"].includes(it.effect.kind),
  );
  const growthIds = new Set(growthItems.map((it) => it.id));
  const visible = playable.filter((it) => !goddessIds.has(it.id) && !growthIds.has(it.id));
  const byId = new Map(playable.map((it) => [it.id, it]));
  const nameOf = (id: string): string => {
    const it = byId.get(id) ?? chart.find((c) => c.id === id);
    return it === undefined ? id : chartItemName(it);
  };

  const toRow = (item: ChartItem, depth: number): ChartRow => {
    const opened = openItem(profile, item.id, chart);
    const refusal = opened.ok ? null : opened.errors[0]!.reason;
    const description =
      item.effect.kind === "ability"
        ? abilityDescription(item.effect.ability)
        : item.effect.kind === "job" && normalJobHasUltimate(item.effect.job)
          ? "必殺技も開放（追加購入なし）"
          : item.effect.kind === "lineage_ability_slots"
            ? item.effect.slots === 2
              ? "同系統のシルバー・ゴールドで共有"
              : "同系統のゴールドのみ"
            : undefined;
    return {
      id: item.id,
      name: chartItemName(item),
      price: item.price,
      status: statusOf(refusal),
      depth,
      refusal,
      missing:
        statusOf(refusal) === "open"
          ? []
          : item.requires.filter((need) => !profile.opened.includes(need)).map(nameOf),
      changes: [
        ...changesFor(item.id, isDefault && !goddessIds.has(item.id) && !growthIds.has(item.id)),
        ...(description === undefined ? [] : [description]),
        ...(item.effect.kind === "ability" && abilityRankJob(item.effect.ability) !== undefined
          ? [
              `取得条件：${jobLabel(abilityRankJob(item.effect.ability)!)}・同系統の上位職にも常時有効`,
            ]
          : []),
        ...(item.effect.kind === "goddess_rank"
          ? ["対象の女神を個別にMPで開放できるようになる"]
          : item.effect.kind === "goddess"
            ? ["編成で担当に選べる"]
            : item.effect.kind === "goddess_level"
              ? [
                  item.effect.axis === "capacity"
                    ? "同じ女神の担当部隊で共有する手数が増える"
                    : "判断への反応が速くなる（最低時間あり）",
                ]
              : []),
        ...(profile.legacy_abilities?.includes(item.id)
          ? ["旧購入済み（取得条件の経過措置）"]
          : []),
      ],
    };
  };

  // Count downstream descendants so trunk selection prefers fork hubs over leaf
  // side branches even if a cheaper branch appears earlier in chart order.
  const descendantCount = (startId: string): number => {
    const seen = new Set<string>([startId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const candidate of visible) {
        if (!seen.has(candidate.id) && candidate.requires.some((req) => seen.has(req))) {
          seen.add(candidate.id);
          grew = true;
        }
      }
    }
    return seen.size - 1;
  };

  // Build the trunk from the first root: at each step prefer a single-parent
  // child continuing the same effect kind, else the one with the most
  // descendants (fork hub), breaking ties by chart order.
  const trunk: ChartItem[] = [];
  const assigned = new Set<string>();
  const root = visible.find((it) => it.requires.length === 0);
  if (root !== undefined) {
    let cur: ChartItem | undefined = root;
    while (cur !== undefined && !assigned.has(cur.id)) {
      trunk.push(cur);
      assigned.add(cur.id);
      const curId: string = cur.id;
      const curKind: ChartItem["effect"]["kind"] = cur.effect.kind;
      const children = visible.filter(
        (it) => !assigned.has(it.id) && it.requires.length === 1 && it.requires[0] === curId,
      );
      if (children.length === 0) {
        cur = undefined;
      } else {
        const sameKind: ChartItem | undefined = children.find((it) => it.effect.kind === curKind);
        cur =
          sameKind ??
          children.reduce((best, it) =>
            descendantCount(it.id) > descendantCount(best.id) ? it : best,
          );
      }
    }
  }

  const groups: ChartGroup[] = [];
  if (trunk.length > 0) {
    groups.push({
      id: "trunk",
      kind: "trunk",
      title: "幹（基本）",
      from: null,
      rows: trunk.map((it) => toRow(it, 0)),
    });
  }

  // For each trunk item, every non-trunk child starts a branch whose items stay
  // in chart order (so requirements always come first).
  for (const parent of [null, ...trunk]) {
    const branchRoots = visible.filter(
      (it) =>
        !assigned.has(it.id) &&
        (parent === null
          ? it.requires.length === 0
          : it.requires.length === 1 && it.requires[0] === parent.id),
    );
    for (const branchRoot of branchRoots) {
      const members = new Set<string>([branchRoot.id]);
      const depthOf = new Map<string, number>([[branchRoot.id, 0]]);
      const items: ChartItem[] = [branchRoot];
      assigned.add(branchRoot.id);

      let grew = true;
      while (grew) {
        grew = false;
        for (const candidate of visible) {
          if (assigned.has(candidate.id) || candidate.requires.length === 0) {
            continue;
          }
          if (candidate.requires.every((req) => members.has(req))) {
            const parentDepth = Math.max(...candidate.requires.map((req) => depthOf.get(req) ?? 0));
            members.add(candidate.id);
            depthOf.set(candidate.id, parentDepth + 1);
            items.push(candidate);
            assigned.add(candidate.id);
            grew = true;
          }
        }
      }

      groups.push({
        id: `branch:${branchRoot.id}`,
        kind: "branch",
        title: branchTitle(branchRoot),
        from: parent === null ? null : chartItemName(parent),
        rows: items.map((it) => toRow(it, depthOf.get(it.id) ?? 0)),
      });
    }
  }

  // Any remaining items (for example future multi-branch joins) stay visible in chart order.
  const remaining = visible.filter((it) => !assigned.has(it.id));
  if (remaining.length > 0) {
    groups.push({
      id: "branch:other",
      kind: "branch",
      title: "合流・その他",
      from: null,
      rows: remaining.map((it) => toRow(it, 0)),
    });
  }

  if (growthItems.length > 0) {
    groups.push({
      id: "growth",
      kind: "growth",
      title: "職・能力・必殺技の育成",
      from: null,
      rows: growthItems.map((it) => toRow(it, 0)),
    });
  }
  if (goddessItems.length > 0) {
    groups.push({
      id: "goddesses",
      kind: "goddess",
      title: "女神の開放・育成",
      from: null,
      rows: goddessItems.map((it) => toRow(it, 0)),
    });
  }
  return groups;
}

/** The same next row used by the selected subject's detailed card. */
export function growthNextRow(group: ChartGroup, selected: GrowthChoice): ChartRow | undefined {
  return group.rows.find((it) => it.id === `${selected.kind}_${selected.id}_${selected.level + 1}`);
}

/** Status of one existing, individually judged purchase; no ordering or recommendation. */
function nextPurchaseText(row: ChartRow | undefined, stars: number, compact = false): string {
  if (row === undefined) return "上限";
  switch (row.status) {
    case "available":
      return compact ? "購入可" : `次 MP ${row.price}・購入可`;
    case "short":
      return `あとMP ${Math.max(0, row.price - stars)}`;
    case "locked":
      return "前提あり";
    case "open":
      return "取得済み";
  }
}

/** Each item is affordable against the current balance, not a basket purchase. */
export function readyCount(rows: readonly (ChartRow | undefined)[]): number {
  return new Set(rows.filter((row) => row?.status === "available").map((row) => row!.id)).size;
}

export function growthChoiceStatus(
  group: ChartGroup,
  selected: GrowthChoice,
  stars: number,
): string {
  const row = growthNextRow(group, selected);
  return row === undefined && selected.level < selected.cap
    ? "対象なし"
    : nextPurchaseText(row, stars);
}

/** One selected acquired item's next level. Definition values use the same core
 * resolvers as the actual Setup; never estimate live battle utility in Web. */
export function growthVisibleRow(
  profile: SavedProfile,
  group: ChartGroup,
  selected: GrowthChoice,
): ChartRow | undefined {
  const row = growthNextRow(group, selected);
  if (row === undefined) return undefined;
  const preview = growthPreview(profile, selected.kind, selected.id);
  if (preview === undefined) return undefined;
  const changes =
    preview.kind === "job_level"
      ? [
          `基礎HP ${preview.before.hp}→${preview.after.hp}・攻撃力 ${preview.before.attack}→${preview.after.attack}`,
          "同系統の全階級に共有",
        ]
      : preview.kind === "ability_level"
        ? [`初期効果：${definedEffectText(preview.before, preview.after)}`, "次のランから常時有効"]
        : [
            `必殺技係数 ${preview.before}→${preview.after}%`,
            "範囲・対象上限・クールダウンは変わらない",
          ];
  return { ...row, changes };
}

/** Same shared gates and individual unlock/next axes for the card and picker. */
function goddessSelection(group: ChartGroup, id: string) {
  const effects = new Map(defaultChart().map((item) => [item.id, item.effect]));
  const shared = group.rows.filter((row) => effects.get(row.id)?.kind === "goddess_rank");
  const selected = group.rows.filter((row) => {
    const effect = effects.get(row.id);
    return (
      (effect?.kind === "goddess" || effect?.kind === "goddess_level") && effect.goddess === id
    );
  });
  const unlock = selected.find((row) => effects.get(row.id)?.kind === "goddess");
  const axisRow = (axis: "capacity" | "reaction") =>
    selected.find((candidate) => {
      const effect = effects.get(candidate.id);
      return (
        effect?.kind === "goddess_level" && effect.axis === axis && candidate.status !== "open"
      );
    });
  const capacity = axisRow("capacity");
  const reaction = axisRow("reaction");
  return { shared, unlock, capacity, reaction };
}

/** Keep the complete chart available for diagnostics and prerequisites, while
 * the formation renders only shared gates and one selected person's next steps. */
export function goddessVisibleRows(group: ChartGroup, id: string): ChartRow[] {
  const { shared, unlock, capacity, reaction } = goddessSelection(group, id);
  if (unlock !== undefined && unlock.status !== "open") return [...shared, unlock];
  return [
    ...shared,
    ...[unlock, capacity, reaction].filter((row): row is ChartRow => row !== undefined),
  ];
}

/** Individual choices only: a shared gate never makes a locked person's
 * option say purchaseable. Each owned person's two axes remain independent. */
export function goddessChoiceStatus(group: ChartGroup, id: string, stars: number): string {
  const { unlock, capacity, reaction } = goddessSelection(group, id);
  if (unlock !== undefined && unlock.status !== "open") {
    return `未開放・${nextPurchaseText(unlock, stars)}`;
  }
  return `手数:${nextPurchaseText(capacity, stars, true)}／反応:${nextPurchaseText(reaction, stars, true)}`;
}

/** Shared rank gates are represented once, even though every person's card
 * includes them. A locked person contributes their unlock, not later axes. */
export function goddessReadyCount(
  group: ChartGroup,
  ids: readonly string[],
): {
  readonly total: number;
  readonly shared: number;
} {
  const rows = ids.flatMap((id) => goddessVisibleRows(group, id));
  const first = ids[0];
  return {
    total: readyCount(rows),
    shared: first === undefined ? 0 : readyCount(goddessSelection(group, first).shared),
  };
}

/** Playable items of the chart, in chart order. */
export function availableChartItems(chart: Chart = defaultChart()): ChartItem[] {
  return chart.filter(isAvailable);
}

/** What the chart shows for a profile, flattened in group order. The core judges what can be opened. */
export function chartRows(profile: SavedProfile, chart: Chart = defaultChart()): ChartRow[] {
  return chartGroups(profile, chart).flatMap((group) => group.rows);
}

/** Short badge label for the four states of a chart item (#317). */
export function chartStatusLabel(status: ChartRowStatus): string {
  switch (status) {
    case "open":
      return "開いている";
    case "available":
      return "開けられる";
    case "short":
      return `${RESOURCE_LABELS.stars.short}が足りない`;
    case "locked":
      return "先に要るものがある";
  }
}

/** One line on where an item stands. */
export function chartStateText(row: ChartRow): string {
  switch (row.refusal) {
    case null:
      return `${RESOURCE_LABELS.stars.short} ${row.price} で開けられる`;
    case MetaReason.AlreadyOpen:
      return "開いている";
    case MetaReason.MissingRequirement:
      return `${RESOURCE_LABELS.stars.short} ${row.price}・先に「${row.missing.join("」「")}」が要る`;
    case MetaReason.NotEnoughStars:
      return `${RESOURCE_LABELS.stars.short} ${row.price}・${RESOURCE_LABELS.stars.short}が足りない`;
    default:
      return "まだ開けられない";
  }
}
