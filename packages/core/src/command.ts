import { MAP_HALF_SIZE } from "./params.js";

export interface Vec {
  readonly x: number;
  readonly y: number;
}

export const CommandType = {
  Move: "move",
  Run: "run",
  Buy: "buy",
} as const;

export type CommandTypeValue = (typeof CommandType)[keyof typeof CommandType] | (string & {});

export const NodeName = {
  Recruit: "recruit",
  Upgrade: "upgrade",
  JobChange: "job_change",
  Revive: "revive",
} as const;

export interface Command {
  readonly tick: number;
  readonly type: CommandTypeValue;
  readonly squad: number;
  readonly point?: Vec;
  readonly node?: string;
  readonly job?: string;
}

export const RejectReason = {
  UnknownType: "unknown_type",
  UnknownSquad: "unknown_squad",
  EmptySquad: "empty_squad",
  MissingPoint: "missing_point",
  OutsideMap: "outside_map",
  NoLoot: "not_enough_loot",
  MaxAdventure: "adventurer_limit",
  /** A recruit into a squad already at the setup's squad_limit (#121). */
  SquadLimit: "squad_limit",
  UnknownNode: "unknown_node",
  UnknownJob: "unknown_job",
  LockedJob: "job_locked",
  NoneToChange: "nobody_to_change",
  NoneDowned: "nobody_downed",
  CommandCap: "command_cap",
} as const;

export type RejectReasonValue = (typeof RejectReason)[keyof typeof RejectReason];

export const OrderKind = {
  Move: 0,
  Run: 1,
} as const;

export type OrderKindValue = (typeof OrderKind)[keyof typeof OrderKind];
export type OrderKindName = "move" | "run";

export function orderKindName(kind: OrderKindValue): OrderKindName {
  return kind === OrderKind.Run ? "run" : "move";
}

export interface Order {
  kind: OrderKindValue;
  point: Vec;
}

export function onMap(p: Vec): boolean {
  return (
    p.x >= -MAP_HALF_SIZE && p.x <= MAP_HALF_SIZE && p.y >= -MAP_HALF_SIZE && p.y <= MAP_HALF_SIZE
  );
}
