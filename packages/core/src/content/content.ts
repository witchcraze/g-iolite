// Content tables for a run: jobs, abilities, in-run upgrade tree nodes,
// and enemy kinds (docs/architecture/0002-implementation-architecture.md §5.1).

export const Tag = {
  None: 0,
  Warrior: 1 << 0,
  Archer: 1 << 1,
  Mage: 1 << 2,
  Priest: 1 << 3,
  Nest: 1 << 4,
  MidBoss: 1 << 5,
  Boss: 1 << 6,
} as const;

export const TAG_END = 1 << 7;

export type TagBits = number;

export function tagHas(t: TagBits, u: TagBits): boolean {
  return (t & u) === u;
}

export function tagAny(t: TagBits, u: TagBits): boolean {
  return (t & u) !== 0;
}

export const EffectKind = {
  DamageTaken: 1,
  Speed: 2,
  Range: 3,
  DamageVsTag: 4,
  SlowOnHit: 5,
  Splash: 6,
  KillBurst: 7,
  QuickCast: 8,
  Taunt: 9,
  Heal: 10,
  GuardAura: 11,
} as const;

export const EFFECT_END = 12;

export type EffectKindValue = (typeof EffectKind)[keyof typeof EffectKind];

export const Condition = {
  Always: 0,
  Holding: 1,
  AtGuild: 2,
  OrderStart: 3,
  Running: 4,
} as const;

export const COND_END = 5;

export type ConditionValue = (typeof Condition)[keyof typeof Condition];

export interface Effect {
  readonly kind: EffectKindValue;
  readonly cond: ConditionValue;
  readonly tag: TagBits;
  readonly amount: number;
  readonly radius: number;
  readonly ticks: number;
}

/** Stable ranks; higher positive integers are available for future tiers. */
export const JobTier = {
  Bronze: 1,
  Silver: 2,
  Gold: 3,
} as const;

export interface Job {
  readonly name: string;
  readonly tier: number;
  readonly tag: TagBits;
  readonly hp: number;
  readonly attack: number;
  readonly range: number;
  readonly interval: number;
  /** Distance walked per tick (prototype-spec §5.2.1). The enemy unit is 10. */
  readonly speed: number;
  readonly effects: readonly Effect[];
}

export interface Ability {
  readonly name: string;
  readonly effects: readonly Effect[];
}

export const NodeKind = {
  Recruit: 1,
  Upgrade: 2,
  Revive: 3,
} as const;

export const NODE_END = 4;

export type NodeKindValue = (typeof NodeKind)[keyof typeof NodeKind];

export interface UpgradeNode {
  readonly name: string;
  readonly kind: NodeKindValue;
  readonly cost: number;
  readonly growth: number;
  readonly limit: number;
}

export const Role = {
  Normal: 1,
  Fortress: 2,
  Heavy: 3,
  Boss: 4,
} as const;

export const ROLE_END = 5;

export type RoleValue = (typeof Role)[keyof typeof Role];

export interface EnemyDef {
  readonly name: string;
  readonly tag: TagBits;
  readonly role: RoleValue;
  readonly hp: number;
  readonly attack: number;
  readonly range: number;
  readonly interval: number;
  readonly speed: number;
  /** Normal enemies only: a Hikui (灯喰い) pays the tuning value apex_loot by its tier (#99). */
  readonly loot?: number;
  readonly scales: boolean;
  readonly escortKind: string;
  readonly escortEvery: number;
  readonly escortCount: number;
  readonly escortMax: number;
  readonly patrol: number;
  readonly chase: number;
  readonly leash: number;
}

export interface ContentSet {
  readonly jobs: readonly Job[];
  readonly abilities: readonly Ability[];
  readonly nodes: readonly UpgradeNode[];
  readonly enemies: readonly EnemyDef[];
}

export function jobIndex(set: ContentSet, name: string): number {
  for (let i = 0; i < set.jobs.length; i++) {
    if (set.jobs[i]!.name === name) {
      return i;
    }
  }
  return -1;
}

export function abilityIndex(set: ContentSet, name: string): number {
  for (let i = 0; i < set.abilities.length; i++) {
    if (set.abilities[i]!.name === name) {
      return i;
    }
  }
  return -1;
}

export function nodeIndex(set: ContentSet, name: string): number {
  for (let i = 0; i < set.nodes.length; i++) {
    if (set.nodes[i]!.name === name) {
      return i;
    }
  }
  return -1;
}

export function nodeOfKind(set: ContentSet, kind: NodeKindValue): number {
  for (let i = 0; i < set.nodes.length; i++) {
    if (set.nodes[i]!.kind === kind) {
      return i;
    }
  }
  return -1;
}

export function enemyIndex(set: ContentSet, name: string): number {
  for (let i = 0; i < set.enemies.length; i++) {
    if (set.enemies[i]!.name === name) {
      return i;
    }
  }
  return -1;
}
