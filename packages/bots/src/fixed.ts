import {
  CommandType,
  MAP_HALF_SIZE,
  NodeName,
  type Command,
  type CommandTypeValue,
  type Vec,
  type View,
} from "@g-iolite/core";
import { commandsLeft, recruit, type Bot } from "./types.js";

export interface ScriptMove {
  readonly tick: number;
  readonly squad: number;
  readonly type: CommandTypeValue;
  readonly point: Vec;
}

export interface ScriptBuy {
  readonly squad: number;
  readonly node: string;
}

export interface FixedScript {
  readonly moves?: readonly ScriptMove[];
  readonly buys?: readonly ScriptBuy[];
}

export function defaultFixedScript(): FixedScript {
  return {
    moves: [],
    buys: [
      { squad: 1, node: NodeName.Recruit },
      { squad: 1, node: NodeName.Upgrade },
      { squad: 2, node: NodeName.Recruit },
      { squad: 2, node: NodeName.Upgrade },
      { squad: 3, node: NodeName.Recruit },
      { squad: 3, node: NodeName.Upgrade },
      { squad: 4, node: NodeName.Recruit },
      { squad: 4, node: NodeName.Upgrade },
    ],
  };
}

const enum BuyStatus {
  Wait = 0,
  Ready = 1,
  Skip = 2,
}

export function createFixed(script: FixedScript): Bot {
  const rawMoves = script.moves ?? [];
  const indexedMoves = rawMoves.map((m, i) => ({
    idx: i,
    move: {
      tick: m.tick,
      squad: m.squad,
      type: m.type,
      point: { x: m.point.x, y: m.point.y },
    },
  }));
  // Explicit total-order comparator (rule 02 §2).
  indexedMoves.sort((a, b) => a.move.tick - b.move.tick || a.idx - b.idx);
  const moves: ScriptMove[] = indexedMoves.map((item) => item.move);
  const buys: ScriptBuy[] = (script.buys ?? []).map((b) => ({ squad: b.squad, node: b.node }));

  let moveIdx = 0;
  let buyIdx = 0;

  function tryBuy(v: View, step: ScriptBuy): { cmd?: Command; status: BuyStatus } {
    // Steps for a squad the setup does not have are skipped (#121).
    if (step.squad < 1 || step.squad > v.squads.length) {
      return { status: BuyStatus.Skip };
    }
    switch (step.node) {
      case NodeName.Recruit:
      case NodeName.Deploy: {
        // A recruit entry in a bot strategy means to buy one member. Generate
        // the explicit deployment command from the current View, never by
        // reinterpreting a recorded core command.
        const offer = recruit(v, step.squad);
        if (
          offer.cost <= 0 ||
          (step.node === NodeName.Deploy && offer.cmd.node !== NodeName.Deploy)
        ) {
          return { status: BuyStatus.Skip };
        }
        if (v.loot < offer.cost) {
          return { status: BuyStatus.Wait };
        }
        return { cmd: offer.cmd, status: BuyStatus.Ready };
      }
      case NodeName.Upgrade: {
        const cost = v.squads[step.squad - 1]!.upgrade_cost;
        if (cost <= 0) {
          return { status: BuyStatus.Skip };
        }
        if (v.loot < cost) {
          return { status: BuyStatus.Wait };
        }
        return {
          cmd: { tick: v.tick, type: CommandType.Buy, squad: step.squad, node: NodeName.Upgrade },
          status: BuyStatus.Ready,
        };
      }
      default:
        return { status: BuyStatus.Skip };
    }
  }

  return {
    act(v: View): Command[] {
      const cmds: Command[] = [];
      let left = commandsLeft(v);

      while (moveIdx < moves.length && moves[moveIdx]!.tick < v.tick) {
        moveIdx++;
      }
      while (moveIdx < moves.length && moves[moveIdx]!.tick === v.tick) {
        const m = moves[moveIdx]!;
        moveIdx++;
        if (left <= 0) {
          continue;
        }
        if (m.squad < 1 || !v.squads[m.squad - 1]?.deployed) {
          continue;
        }
        if (m.type !== CommandType.Move && m.type !== CommandType.Run) {
          continue;
        }
        if (
          m.point.x < -MAP_HALF_SIZE ||
          m.point.x > MAP_HALF_SIZE ||
          m.point.y < -MAP_HALF_SIZE ||
          m.point.y > MAP_HALF_SIZE
        ) {
          continue;
        }
        cmds.push({
          tick: v.tick,
          type: m.type,
          squad: m.squad,
          point: { x: m.point.x, y: m.point.y },
        });
        left--;
      }

      if (v.economy_rules !== "none" && left > 0 && buys.length > 0) {
        for (let tried = 0; tried < buys.length; tried++) {
          const step = buys[buyIdx]!;
          const res = tryBuy(v, step);
          if (res.status === BuyStatus.Ready && res.cmd !== undefined) {
            cmds.push(res.cmd);
            buyIdx = (buyIdx + 1) % buys.length;
            return cmds;
          }
          if (res.status === BuyStatus.Wait) {
            return cmds;
          }
          buyIdx = (buyIdx + 1) % buys.length;
        }
      }
      return cmds;
    },
  };
}
