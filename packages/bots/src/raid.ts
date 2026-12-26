import { CommandType, dist, type Command, type NestView, type View } from "@g-iolite/core";
import { buyCheapest, commandsLeft, recruit, upgrade, type Bot } from "./types.js";

/** When squad 1 first heads out (0:03): a person needs a moment to pick a nest. */
const FIRST_RAID_TICK = 30;

/**
 * Raid sends squad 1 out to break nests one after another, then holds the
 * guild like "always gather" (prototype-spec §7.4, #133). It never judges
 * whether heading out is safe, so with one squad, where every other bot only
 * guards, it shows what breaking nests is worth. `count` is how many nests to
 * break before going home for good.
 */
export function createRaid(count: number): Bot {
  let target = 0; // the nest id squad 1 is sent to, 0 for the guild
  return {
    act(v: View): Command[] {
      const cmds: Command[] = [];
      let left = commandsLeft(v);
      const nest =
        v.tick >= FIRST_RAID_TICK && v.nests_destroyed < count ? pickNest(v, target) : undefined;
      const id = nest?.id ?? 0;
      if (id !== target && left > 0) {
        target = id;
        const p = nest?.pos ?? v.guild;
        cmds.push({ tick: v.tick, type: CommandType.Move, squad: 1, point: { x: p.x, y: p.y } });
        left--;
      }
      if (v.economy_rules === "none") return cmds;
      const buy = buyCheapest(v, left, [recruit(v, 1), upgrade(v, 1)]);
      if (buy !== undefined) {
        cmds.push(buy);
      }
      return cmds;
    },
  };
}

/** The nest squad 1 is already sent to while it stands, else the nearest open one. */
function pickNest(v: View, target: number): NestView | undefined {
  const lead = v.adventurers.find((a) => a.squad === 1);
  if (lead === undefined) {
    return undefined;
  }
  let best: NestView | undefined;
  let bestDist = 0;
  for (const n of v.nests) {
    if (!n.open) {
      continue;
    }
    if (n.id === target) {
      return n;
    }
    const d = dist(lead.pos, n.pos);
    if (best === undefined || d < bestDist) {
      best = n;
      bestDist = d;
    }
  }
  return best;
}
