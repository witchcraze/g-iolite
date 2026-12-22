import {
  MetaReason,
  defaultChart,
  openItem,
  tuningChanges,
  type MetaReasonValue,
  type SavedProfile,
  type TuningChange,
} from "@g-iolite/session";

/**
 * The chart items a player can see and open, in this order, with their names
 * 【仮】 (#177). The core's chart also holds the later unlock steps, which cannot
 * be played yet: add a row here when one can.
 */
export const CHART_NAMES: Readonly<Record<string, string>> = {
  squads_2: "部隊の数：2つ",
  squads_3: "部隊の数：3つ",
  squads_4: "部隊の数：4つ",
};

/** What an item changes besides its name, in words 【仮】 (#177). Add a line when an item changes another value. */
const CHANGE_TEXTS: Partial<Record<TuningChange["key"], (from: number, to: number) => string>> = {
  start_loot: (from, to) => `最初のともしび ${from}→${to}`,
  nest_loot_bonus: (from, to) => `闇だまりを1つ壊すごとに、撃破のともしび +${from}%→+${to}%`,
};

export interface ChartRow {
  readonly id: string;
  readonly name: string;
  readonly price: number;
  /** Why the item cannot be opened now, or null when it can. */
  readonly refusal: MetaReasonValue | null;
  /** The names of the items that must be opened first. */
  readonly missing: readonly string[];
  /** What else the item changes in a run, from the core's own values. */
  readonly changes: readonly string[];
}

/** What the chart shows for a profile. The core judges what can be opened. */
export function chartRows(profile: SavedProfile): ChartRow[] {
  const chart = defaultChart();
  return Object.entries(CHART_NAMES).map(([id, name]) => {
    const item = chart.find((it) => it.id === id)!;
    const opened = openItem(profile, id);
    return {
      id,
      name,
      price: item.price,
      refusal: opened.ok ? null : opened.errors[0]!.reason,
      missing: item.requires
        .filter((need) => !profile.opened.includes(need))
        .map((need) => CHART_NAMES[need]!),
      changes: tuningChanges(id).map(
        ({ key, from, to }) => CHANGE_TEXTS[key]?.(from, to) ?? `${key} ${from}→${to}`,
      ),
    };
  });
}

/** One line on where an item stands. */
export function chartStateText(row: ChartRow): string {
  switch (row.refusal) {
    case null:
      return `星章 ${row.price} で開けられる`;
    case MetaReason.AlreadyOpen:
      return "開いている";
    case MetaReason.MissingRequirement:
      return `星章 ${row.price}・先に「${row.missing.join("」「")}」が要る`;
    case MetaReason.NotEnoughStars:
      return `星章 ${row.price}・星章が足りない`;
    default:
      return "まだ開けられない";
  }
}
