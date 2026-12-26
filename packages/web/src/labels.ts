import type { AbilityUpgradeView, RejectReasonValue, View } from "@g-iolite/core";
import type { EffectKindValue } from "@g-iolite/core/content";
import {
  MS_PER_TICK,
  goddessRoster,
  type AdjutantConfig,
  type GoddessRosterEntry,
  type ResolvedRosterGoddess,
  type GoddessTier,
  type GoddessRole,
} from "@g-iolite/session";
import type { LogLevel } from "./log.js";
import {
  abilityPresentation,
  enemyLabel,
  jobPresentation,
  nodePresentation,
} from "./contentPresentation.js";

export const TICKS_PER_SECOND = 1000 / MS_PER_TICK;

/** The two player-facing resources (#97, #365); their code and save keys stay unchanged. */
export const RESOURCE_LABELS = {
  loot: {
    short: "TP",
    full: "灯火",
    use: "ラン中の出撃・増員・強化・その場の復活に使う。持ち越さない。",
  },
  stars: {
    short: "MP",
    full: "メガミックポイント",
    use: "ランの結果で獲得し、編成画面で恒久開放に使う。",
  },
} as const;

export type ResourceName = keyof typeof RESOURCE_LABELS;

/** Keep the visible abbreviation in accessible names, followed by the full name. */
export function resourceName(resource: ResourceName): string {
  const { short, full } = RESOURCE_LABELS[resource];
  return `${short}（${full}）`;
}

export function resourceExplanation(resource: ResourceName): string {
  return `${resourceName(resource)}：${RESOURCE_LABELS[resource].use}`;
}

/** #370: only the initial goddess has a confirmed identity in the current game.
 * The older, unnamed test-preset bot must not be given that person's name.
 */
const GODDESS_LABELS: Readonly<Partial<Record<AdjutantConfig["kind"], string>>> = {
  apprentice_goddess: "アイオライト",
};

export function goddessLabel(kind: AdjutantConfig["kind"]): string {
  return GODDESS_LABELS[kind] ?? "女神";
}
const TRIAL_TIER_LABELS: Readonly<Record<GoddessTier, string>> = {
  apprentice: "見習い",
  upper: "上位",
  supreme: "超上位",
};
const TRIAL_ROLE_LABELS: Readonly<Record<GoddessRole, string>> = {
  generalist: "基本汎用",
  offense: "攻め",
  defense: "守り",
  hikui: "灯喰い狩り",
  economy: "購入・経済",
  composition: "構成・相性",
  multifront: "複数方面",
  cooperative_attack: "協同攻撃",
  crisis_support: "危機対応",
};
/** Ordinary assignments use the character name, not its internal tier. */
export function goddessIdentityLabel(id: string): string {
  const entry = goddessRoster().find((candidate) => candidate.id === id);
  return entry === undefined ? "女神" : `${entry.name}${entry.proposedName ? "【仮名】" : ""}`;
}
export function goddessRoleLabel(id: string, economyRules?: "none"): string {
  const entry = goddessRoster().find((candidate) => candidate.id === id);
  if (entry === undefined) return "";
  // Citrine retains the existing coordinated, short-raid judgment, but her
  // purchase specialization does not describe an economy-free normal run.
  if (economyRules === "none" && entry.role === "economy") return "戦線調整（仮）";
  return TRIAL_ROLE_LABELS[entry.role];
}
export function rosterEntryLabel(entry: GoddessRosterEntry): string {
  return `${entry.name}${entry.proposedName ? "【仮名】" : ""}（${TRIAL_TIER_LABELS[entry.tier]}・${TRIAL_ROLE_LABELS[entry.role]}）`;
}
const ROSTER_LABELS = new Map<string, string>(
  goddessRoster().map((entry) => [entry.id, rosterEntryLabel(entry)]),
);
export function goddessTraceKindLabel(id: string): string {
  const label = ROSTER_LABELS.get(id);
  return label === undefined ? id : `${label} [${id}]`;
}
export function rosterTrialSummary(resolved: ResolvedRosterGoddess): string {
  const p = resolved.profile;
  return `${rosterEntryLabel(resolved.entry)}・仮性能：手数 ${p.capacity}/分（Lv${resolved.growth.capacity}）、反応 ${p.params.reactMinSeconds}〜${p.params.reactMaxSeconds}秒（Lv${resolved.growth.reaction}）`;
}

const ESCALATION_LABELS: Readonly<Record<string, string>> = {
  count: "出現数 +15%",
  interval: "出現間隔短縮",
  strong: "強い敵の割合増",
};

const REJECT_REASON_META: Readonly<
  Record<string, { readonly label: string; readonly level: LogLevel }>
> = {
  ability_upgrade_locked: { label: "MPで育成していない能力です", level: "warn" },
  ability_upgrade_max: { label: "能力のTP強化上限に達しています", level: "warn" },
  ability_upgrade_not_equipped: { label: "装備していない能力です", level: "warn" },
  ability_upgrade_invalid_payload: { label: "能力強化には余分な指定ができません", level: "warn" },
  adjutant_active: {
    label: "女神が操作中の部隊には命令できません（女神をオフにしてください）",
    level: "warn",
  },
  adjutant_deploy_scope: { label: "担当外の部隊は出撃できません", level: "warn" },
  adjutant_ultimate_scope: { label: "担当外の部隊の必殺技は発動できません", level: "warn" },
  ultimate_invalid_payload: { label: "必殺技には余分な指定ができません", level: "warn" },
  ultimate_locked: { label: "この部隊の必殺技は使用できません", level: "warn" },
  ultimate_cooldown: { label: "必殺技の準備中です", level: "warn" },
  ultimate_no_caster: { label: "必殺技を使える冒険者がいません", level: "warn" },
  ultimate_no_target: { label: "必殺技の対象がいません", level: "warn" },
  not_deployed: { label: "未出撃の部隊です（先に出撃してください）", level: "warn" },
  already_deployed: { label: "すでに出撃済みの部隊です", level: "warn" },
  deploy_order: { label: "先に前の部隊を出撃させてください", level: "warn" },
  command_cap: {
    label: "手数の上限に達しました（毎分の上限超過）",
    level: "error",
  },
  economy_disabled: { label: "ラン中の購入はできません", level: "warn" },
  not_enough_loot: {
    label: `${RESOURCE_LABELS.loot.short}が足りません`,
    level: "warn",
  },
  empty_squad: {
    label: "部隊に冒険者がいません",
    level: "warn",
  },
  adventurer_limit: {
    label: "冒険者の人数上限に達しています",
    level: "warn",
  },
  nobody_downed: {
    label: "倒れている冒険者がいません",
    level: "warn",
  },
  outside_map: {
    label: "マップ外の座標です",
    level: "warn",
  },
  missing_point: {
    label: "行き先が指定されていません",
    level: "warn",
  },
  unknown_squad: {
    label: "存在しない部隊です",
    level: "warn",
  },
  squad_limit: {
    label: "部隊の人数が上限です",
    level: "warn",
  },
  unknown_node: {
    label: "存在しない強化項目です",
    level: "warn",
  },
  unknown_type: {
    label: "不明な命令です",
    level: "warn",
  },
};

export function jobLabel(job: string): string {
  return jobPresentation(job)?.label ?? job;
}

export function abilityLabel(ability: string): string {
  return abilityPresentation(ability)?.label ?? ability;
}

export function abilityDescription(ability: string): string | undefined {
  return abilityPresentation(ability)?.description;
}

export function abilityChoiceLabel(ability: string): string {
  const label = abilityLabel(ability);
  const description = abilityDescription(ability);
  return description === undefined ? label : `${label}（${description}）`;
}

// The core defines the trial values. These names describe effect fields, not
// game rules: in particular, a changed row is not a promise of realized utility.
const TP_EFFECT_LABELS: Readonly<Record<EffectKindValue, string>> = {
  1: "被ダメージ軽減",
  2: "移動速度",
  3: "射程加算",
  4: "特効加算",
  5: "減速",
  6: "範囲攻撃",
  7: "撃破時爆散",
  8: "詠唱短縮",
  9: "挑発範囲",
  10: "回復係数",
  11: "加護軽減",
};

export function abilityTpEffectText(offer: AbilityUpgradeView): string {
  if (offer.next_effects === undefined) return "次効果なし";
  const { before, after } = offer.next_effects;
  if (!offer.effect_changes) return "次効果変化なし";
  return definedEffectText(before, after);
}

export function definedEffectText(
  before: NonNullable<AbilityUpgradeView["next_effects"]>["before"],
  after: NonNullable<AbilityUpgradeView["next_effects"]>["after"],
): string {
  const changes = after.flatMap((effect, i) => {
    const old = before[i]!;
    const label = TP_EFFECT_LABELS[effect.kind];
    return [
      ...(effect.amount !== old.amount
        ? [`${label} ${old.amount}→${effect.amount}${effect.kind === 3 ? "" : "%"}`]
        : []),
      ...(effect.radius !== old.radius ? [`${label} ${old.radius}→${effect.radius}`] : []),
    ];
  });
  if (changes.length === 0) return "次効果変化なし";
  // The current candidate has integer-rounding and intrinsic/max-composition
  // limitations; do not describe these as a guaranteed power increase.
  const caveat = after.some((e) => e.kind === 8)
    ? "（丸め・上限あり）"
    : after.some((e) => e.kind === 10 || e.kind === 11)
      ? "（固有効果等で埋没あり）"
      : "";
  return `${changes.join(" / ")}${caveat}`;
}

export function nodeLabel(node: string): string {
  // Deploy is a purchase intent using the recruit content row, not a new content node.
  if (node === "deploy") return "出撃";
  if (node.startsWith("ability_upgrade:"))
    return `${abilityLabel(node.slice("ability_upgrade:".length))} TP強化`;
  return nodePresentation(node)?.label ?? node;
}

export function escalationLabel(escalation: string): string {
  return ESCALATION_LABELS[escalation] ?? escalation;
}

export function apexKindLabel(kind: string): string {
  return enemyLabel(kind);
}

export function rejectReasonInfo(
  reason: RejectReasonValue | string,
  goddessName = "女神",
): {
  readonly label: string;
  readonly level: LogLevel;
} {
  if (reason === "adjutant_active" && goddessName !== "女神") {
    return {
      label: `${goddessName}が操作中の部隊には命令できません（オフにしてください）`,
      level: REJECT_REASON_META.adjutant_active!.level,
    };
  }
  return REJECT_REASON_META[reason] ?? { label: `命令が却下されました (${reason})`, level: "warn" };
}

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

/** Formats remaining ticks until a scheduled tick as seconds (e.g. "12.5秒"). */
export function formatRemainingSeconds(targetTick: number, currentTick: number): string {
  const diff = Math.max(0, targetTick - currentTick);
  const sec = diff / TICKS_PER_SECOND;
  return `${sec.toFixed(1)}秒`;
}

/** Formats internal centi-loot (1/100 unit) from Result.record as whole loot units. */
export function formatCentiLoot(centi: number): string {
  return String(Math.trunc(centi / 100));
}

/**
 * How strong a squad is now (#227): its members' upgrade levels, and the sums
 * of their attack and full health, downed ones included, as the View gives
 * them. Undefined for an empty squad. Where recruits start at level 1
 * (recruit_stage_percent), levels can be a range.
 */
export function squadPower(
  view: View,
  squad: number,
): { readonly level: string; readonly stats: string } | undefined {
  let low = 0;
  let high = 0;
  let attack = 0;
  let hp = 0;
  for (const a of view.adventurers) {
    if (a.squad !== squad) {
      continue;
    }
    low = high === 0 ? a.stage : Math.min(low, a.stage);
    high = Math.max(high, a.stage);
    attack += a.attack;
    hp += a.max_hp;
  }
  if (high === 0) {
    return undefined;
  }
  return {
    level: low === high ? `Lv${low}` : `Lv${low}〜${high}`,
    stats: `攻撃${attack}・体力${hp}`,
  };
}

const DIRECTIONS_8 = ["東", "南東", "南", "南西", "西", "北西", "北", "北東"] as const;

/** Returns an 8-way compass label from origin (guild) to target position. */
export function compassDirection(dx: number, dy: number): string {
  if (dx === 0 && dy === 0) {
    return "中央";
  }
  const rad = Math.atan2(dy, dx);
  const octant = Math.round((rad / (Math.PI * 2)) * 8);
  const index = ((octant % 8) + 8) % 8;
  return DIRECTIONS_8[index]!;
}
