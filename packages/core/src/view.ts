import type { OrderKindName, Vec } from "./command.js";

export interface NestView {
  readonly id: number;
  readonly small: boolean;
  readonly pos: Vec;
  readonly open: boolean;
  readonly opens_at: number;
  readonly hp: number;
  readonly max_hp: number;
}

export interface MarkerView {
  readonly tick: number;
  readonly nest: number;
  readonly pos: Vec;
  readonly swarm: boolean;
  readonly count: number;
}

export interface EnemyView {
  readonly id: number;
  readonly kind: string;
  readonly stage: number;
  readonly pos: Vec;
  readonly hp: number;
  readonly max_hp: number;
  readonly owner?: number;
}

export interface AdventurerView {
  readonly id: number;
  readonly job: string;
  readonly squad: number;
  readonly stage: number;
  readonly pos: Vec;
  readonly hp: number;
  readonly max_hp: number;
  readonly attack: number;
  readonly range: number;
  readonly interval: number;
  readonly downed: boolean;
  readonly revive_at?: number;
  readonly stopped_until?: number;
}

export interface SquadView {
  readonly order: OrderKindName;
  readonly point: Vec;
  readonly job: string;
  readonly members: number;
  readonly downed: number;
  readonly upgrade_cost: number;
}

export interface BossView {
  readonly pos: Vec;
  readonly appears_at: number;
  readonly present: boolean;
  readonly hp: number;
  readonly max_hp: number;
}

export interface View {
  readonly tick: number;
  readonly stage: number;
  readonly loot: number;
  readonly guild: Vec;
  readonly guild_durability: number;
  readonly nests: NestView[];
  readonly markers: MarkerView[];
  readonly enemies: EnemyView[];
  readonly adventurers: AdventurerView[];
  readonly squads: [SquadView, SquadView, SquadView, SquadView];
  readonly boss?: BossView;
  readonly recruit_cost: number;
  readonly job_change_cost: number;
  readonly revive_cost: number;
  readonly commands_used: number;
  readonly command_cap: number;
  readonly kills: number;
  readonly nests_destroyed: number;
}
