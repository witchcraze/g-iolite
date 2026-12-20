import { describe, expect, it } from "vitest";
import { CommandType, NodeName, defaultSetup, newSim } from "@g-iolite/core";
import { BOT_KINDS, BotKind, createBot, createFixed, defaultFixedScript } from "../src/index.js";

describe("@g-iolite/bots", () => {
  it("lists all 7 M1 bots in fixed order", () => {
    expect(BOT_KINDS).toEqual([
      "gather",
      "gather_mix",
      "fixed",
      "reactive",
      "reactive_full",
      "reactive_no_nest",
      "reactive_no_job_change",
    ]);
  });

  it("throws on unknown bot kind", () => {
    expect(() => createBot("unknown_bot", defaultSetup(), 1)).toThrow(/unknown bot kind/);
  });

  it("is deterministic for the same bot seed and run seed", () => {
    const setup = defaultSetup();
    for (const kind of BOT_KINDS) {
      const runOnce = () => {
        const s = newSim({ seed: 7, setup });
        const b = createBot(kind, setup, "16371180224515968467");
        while (!s.over()) {
          s.step(b.act(s.view()));
        }
        return s.result();
      };
      const r1 = runOnce();
      const r2 = runOnce();
      expect(r1.hash).toBe(r2.hash);
      expect(r1.score).toBe(r2.score);
    }
  }, 30_000);

  it("executes custom fixed script moves and buys in tick order", () => {
    const setup = defaultSetup();
    const bot = createFixed(setup, {
      moves: [
        { tick: 20, squad: 2, type: CommandType.Run, point: { x: 1000, y: 0 } },
        { tick: 10, squad: 2, type: CommandType.Move, point: { x: 500, y: 500 } },
      ],
      buys: [
        { squad: 1, node: NodeName.Recruit },
        { squad: 1, node: NodeName.Upgrade },
      ],
    });
    const s = newSim({ seed: 1, setup });
    const seenTicks: number[] = [];
    for (let t = 0; t <= 25 && !s.over(); t++) {
      const cmds = bot.act(s.view());
      for (const c of cmds) {
        if (c.type === CommandType.Move || c.type === CommandType.Run) {
          seenTicks.push(c.tick);
        }
      }
      s.step(cmds);
    }
    expect(seenTicks).toEqual([10, 20]);
    expect(defaultFixedScript().buys?.length).toBe(8);
  });

  it("reactive_no_nest never targets nests and reactive_no_job_change never changes jobs", () => {
    const setup = defaultSetup();
    const s1 = newSim({ seed: 1, setup });
    const b1 = createBot(BotKind.ReactiveNoJobChange, setup, 123);
    while (!s1.over()) {
      s1.step(b1.act(s1.view()));
    }
    const jc = s1.result().record.loot_spent.find((x) => x.node === NodeName.JobChange);
    expect(jc?.count ?? 0).toBe(0);

    const s2 = newSim({ seed: 1, setup });
    const b2 = createBot(BotKind.ReactiveNoNest, setup, 123);
    while (!s2.over()) {
      const v = s2.view();
      const cmds = b2.act(v);
      for (const c of cmds) {
        if ((c.type === CommandType.Move || c.type === CommandType.Run) && c.point !== undefined) {
          for (const n of v.nests) {
            expect(c.point.x === n.pos.x && c.point.y === n.pos.y).toBe(false);
          }
        }
      }
      s2.step(cmds);
    }
    expect(s2.result().nests_destroyed).toBe(0);
  }, 15_000);
});
