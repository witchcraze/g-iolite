// Presentation-only definitions: content IDs are stable, but these names and
// presets can change without changing the simulation, save or replay (#42).
export const JOB_MARKS = ["sword", "bow", "star", "cross", "none"] as const;
export const JOB_ICONS = ["warrior", "archer", "mage", "priest"] as const;
export const NODE_ICONS = ["recruit", "upgrade", "revive"] as const;
export const ATTACK_STYLES = ["melee", "ranged", "area"] as const;
export const ENEMY_SHAPES = ["horned", "wide", "square", "diamond", "ranged"] as const;
export const HP_BAR_STYLES = ["none", "damaged", "always"] as const;

export type JobMark = (typeof JOB_MARKS)[number];
export type JobIcon = (typeof JOB_ICONS)[number];
export type NodeIcon = (typeof NODE_ICONS)[number];
export type AttackStyle = (typeof ATTACK_STYLES)[number];
export type EnemyShape = (typeof ENEMY_SHAPES)[number];
export type HpBarStyle = (typeof HP_BAR_STYLES)[number];

interface NamedPresentation {
  readonly id: string;
  readonly label: string;
}

export interface JobPresentation extends NamedPresentation {
  readonly mark: JobMark;
  /** Simple rank marks: bronze has none; higher tiers use up to three. */
  readonly rankMarks: number;
  readonly color: number;
  readonly icon: JobIcon;
  readonly attack: AttackStyle;
}

export interface AbilityPresentation extends NamedPresentation {
  /** Short player-facing explanation, if supplied. */
  readonly description?: string;
  /** No separate effect is needed for the current abilities. */
  readonly effect: "none";
}

export interface NodePresentation extends NamedPresentation {
  readonly icon: NodeIcon;
  readonly effect: "none";
}

export interface EnemyPresentation extends NamedPresentation {
  readonly shape: EnemyShape;
  readonly color: number;
  readonly rim: number;
  readonly size: { readonly world: number; readonly px: number };
  readonly fixed: boolean;
  readonly hp: HpBarStyle;
  readonly hpColor: number;
  readonly apexRing: boolean;
  readonly attack: AttackStyle;
}

export const JOB_PRESENTATIONS: readonly JobPresentation[] = [
  {
    id: "warrior",
    label: "戦士",
    mark: "sword",
    rankMarks: 0,
    color: 0x60a5fa,
    icon: "warrior",
    attack: "melee",
  },
  {
    id: "archer",
    label: "弓使い",
    mark: "bow",
    rankMarks: 0,
    color: 0x4ade80,
    icon: "archer",
    attack: "ranged",
  },
  {
    id: "mage",
    label: "魔法使い",
    mark: "star",
    rankMarks: 0,
    color: 0xa78bfa,
    icon: "mage",
    attack: "area",
  },
  {
    id: "priest",
    label: "僧侶",
    mark: "cross",
    rankMarks: 0,
    color: 0xfde047,
    icon: "priest",
    attack: "melee",
  },
  {
    id: "knight",
    label: "重騎士",
    mark: "sword",
    rankMarks: 1,
    color: 0x60a5fa,
    icon: "warrior",
    attack: "melee",
  },
  {
    id: "ranger",
    label: "狩人",
    mark: "bow",
    rankMarks: 1,
    color: 0x4ade80,
    icon: "archer",
    attack: "ranged",
  },
  {
    id: "sorcerer",
    label: "魔導士",
    mark: "star",
    rankMarks: 1,
    color: 0xa78bfa,
    icon: "mage",
    attack: "area",
  },
  {
    id: "bishop",
    label: "司祭",
    mark: "cross",
    rankMarks: 1,
    color: 0xfde047,
    icon: "priest",
    attack: "melee",
  },
  {
    id: "paladin",
    label: "聖騎士",
    mark: "sword",
    rankMarks: 2,
    color: 0x60a5fa,
    icon: "warrior",
    attack: "melee",
  },
  {
    id: "bowmaster",
    label: "弓聖",
    mark: "bow",
    rankMarks: 2,
    color: 0x4ade80,
    icon: "archer",
    attack: "ranged",
  },
  {
    id: "archmage",
    label: "大魔導士",
    mark: "star",
    rankMarks: 2,
    color: 0xa78bfa,
    icon: "mage",
    attack: "area",
  },
  {
    id: "saint",
    label: "大司祭",
    mark: "cross",
    rankMarks: 2,
    color: 0xfde047,
    icon: "priest",
    attack: "melee",
  },
];

export const ABILITY_PRESENTATIONS: readonly AbilityPresentation[] = [
  { id: "brace", label: "踏ん張り", effect: "none" },
  { id: "charge", label: "突撃", effect: "none" },
  { id: "taunt", label: "挑発", effect: "none" },
  {
    id: "snipe",
    label: "狙い撃ち",
    description: "闇だまり・灯喰い全型へのダメージ2倍",
    effect: "none",
  },
  { id: "pin", label: "牽制", effect: "none" },
  { id: "high_ground", label: "高所", effect: "none" },
  { id: "fireball", label: "火球", effect: "none" },
  { id: "burst", label: "爆散", effect: "none" },
  { id: "quick_cast", label: "詠唱短縮", effect: "none" },
  { id: "blessing", label: "加護", effect: "none" },
  { id: "heal", label: "癒し", effect: "none" },
  { id: "retreat", label: "離脱", effect: "none" },
];

export const NODE_PRESENTATIONS: readonly NodePresentation[] = [
  { id: "recruit", label: "増員", icon: "recruit", effect: "none" },
  { id: "upgrade", label: "強化", icon: "upgrade", effect: "none" },
  { id: "revive", label: "その場の復活", icon: "revive", effect: "none" },
];

export const ENEMY_PRESENTATIONS: readonly EnemyPresentation[] = [
  {
    id: "normal",
    label: "ふつうの敵",
    shape: "horned",
    color: 0x3d202e,
    rim: 0xf87171,
    size: { world: 145, px: 7.5 },
    fixed: false,
    hp: "none",
    hpColor: 0xf87171,
    apexRing: false,
    attack: "melee",
  },
  {
    id: "strong",
    label: "強い敵",
    shape: "horned",
    color: 0x571d38,
    rim: 0xfecaca,
    size: { world: 210, px: 9 },
    fixed: false,
    hp: "damaged",
    hpColor: 0xf87171,
    apexRing: false,
    attack: "melee",
  },
  {
    id: "fast",
    label: "速い敵",
    shape: "wide",
    color: 0x3d202e,
    rim: 0xf87171,
    size: { world: 145, px: 7.5 },
    fixed: false,
    hp: "none",
    hpColor: 0xf87171,
    apexRing: false,
    attack: "melee",
  },
  {
    id: "fortress",
    label: "守りの固い巣",
    shape: "square",
    color: 0xea580c,
    rim: 0xffedd5,
    size: { world: 460, px: 13 },
    fixed: true,
    hp: "always",
    hpColor: 0xea580c,
    apexRing: false,
    attack: "melee",
  },
  {
    id: "heavy",
    label: "重装の種族",
    shape: "diamond",
    color: 0xfb923c,
    rim: 0xffedd5,
    size: { world: 420, px: 14 },
    fixed: false,
    hp: "always",
    hpColor: 0xfb923c,
    apexRing: false,
    attack: "melee",
  },
  {
    id: "boss",
    label: "灯喰い（主）",
    shape: "diamond",
    color: 0xfacc15,
    rim: 0xfef9c3,
    size: { world: 680, px: 19 },
    fixed: true,
    hp: "always",
    hpColor: 0xfacc15,
    apexRing: true,
    attack: "melee",
  },
  {
    id: "ranged",
    label: "遠距離の強敵",
    shape: "ranged",
    color: 0x682c70,
    rim: 0xf0abfc,
    size: { world: 210, px: 9 },
    fixed: false,
    hp: "damaged",
    hpColor: 0xf87171,
    apexRing: false,
    attack: "ranged",
  },
];
