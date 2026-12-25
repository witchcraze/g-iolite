import { describe, expect, it } from "vitest";
import {
  CommandType,
  NodeName,
  RejectReason,
  MAX_SQUADS,
  createViewBuffer,
  defaultSetup,
  firstStateSetup,
  newSim,
  runSim,
  validateSetup,
  type Setup,
} from "../src/index.js";

function trial(count: number): Setup {
  const base = defaultSetup();
  return {
    ...base,
    squad_jobs: Array.from({ length: count }, (_, i) => base.squad_jobs[i % 4]!),
    tuning: { start_loot: 5000 },
  };
}

describe("technical variable-squad limit (#433)", () => {
  it.each([8, 12, 20])(
    "deploys up to %i squads with unchanged global command and population limits",
    (count) => {
      const setup = trial(count);
      expect(validateSetup(setup)).toEqual([]);
      const s = newSim({ seed: 1, setup });
      const buf = createViewBuffer();
      const buy = (squad: number, node: string) => ({
        tick: s.tick(),
        type: CommandType.Buy,
        squad,
        node,
      });
      const invalid = s.view().loot;
      s.step([buy(count + 1, NodeName.Deploy), buy(count, NodeName.Deploy)]);
      expect(s.result().record.rejected.map((r) => r.reason)).toEqual([
        RejectReason.UnknownSquad,
        RejectReason.DeployOrder,
      ]);
      expect(s.view().loot).toBe(invalid);
      for (let q = 2; q <= count; q++) {
        const before = s.view();
        expect(before.next_deploy_squad).toBe(q);
        s.step([buy(q, NodeName.Deploy)]);
        const view = s.view();
        expect(view.loot).toBe(before.loot - before.deploy_cost);
        expect(view.squads[q - 1]).toMatchObject({ deployed: true, members: 1 });
        expect(s.viewInto(buf)).toEqual(view);
      }
      expect(s.view().next_deploy_squad).toBe(0);
      expect(s.view().command_cap).toBe(30);
      // Commands to the high-numbered deployed squad share the same global budget.
      const moves = Array.from({ length: 31 }, () => ({
        tick: s.tick(),
        type: CommandType.Move,
        squad: count,
        point: s.view().guild,
      }));
      s.step(moves);
      expect(s.view().commands_used).toBe(30);
      expect(s.result().record.commands_accepted).toBe(30);
      expect(s.result().record.rejected.at(-1)?.reason).toBe(RejectReason.CommandCap);
      const inputs = s.inputs();
      while (!s.over()) s.step([]);
      expect(runSim({ seed: 1, setup }, inputs)).toEqual(s.result());
      // All of the 40 existing party slots, not extra population for a larger setup.
      const full = newSim({
        seed: 1,
        setup: {
          ...setup,
          start: Array.from({ length: 40 }, (_, i) => ({ squad: (i % count) + 1, job: "warrior" })),
        },
      });
      full.step([{ tick: 0, type: CommandType.Buy, squad: count, node: NodeName.Recruit }]);
      expect(full.result().record.rejected.at(-1)?.reason).toBe(RejectReason.MaxAdventure);
    },
  );

  it("resizes a reused ViewBuffer in both directions and rejects a high invalid start squad", () => {
    const buf = createViewBuffer();
    for (const n of [20, 4, 12, 1, 8, 20]) {
      const setup = n === 1 ? firstStateSetup() : trial(n);
      const s = newSim({ seed: 2, setup });
      expect(s.viewInto(buf)).toEqual(s.view());
      expect(buf.view.squads).toHaveLength(n);
      expect(
        buf.view.squads.every(
          (q) => Number.isSafeInteger(q.members) && Number.isSafeInteger(q.downed),
        ),
      ).toBe(true);
    }
    expect(
      validateSetup({
        ...trial(MAX_SQUADS),
        start: [{ squad: MAX_SQUADS + 1, job: "warrior" }],
      }).join("\n"),
    ).toMatch(/starting member 0: squad 21/);
  });
});
