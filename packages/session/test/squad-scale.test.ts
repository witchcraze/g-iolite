import { BotKind } from "@g-iolite/bots";
import { CommandType, NodeName } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  SESSION_REJECT_ADJUTANT_ACTIVE,
  SESSION_REJECT_ADJUTANT_DEPLOY_SCOPE,
  replaySession,
  resolveSetupPreset,
} from "../src/index.js";

const deploy = (squad: number) => ({ type: CommandType.Buy, squad, node: NodeName.Deploy });
const base = resolveSetupPreset("squads_8_trial");

describe("variable debug squads (#433)", () => {
  it("keeps ordinary sessions at four even for an otherwise valid extended setup", () => {
    expect(base.squad_jobs).toHaveLength(8);
    for (const playMode of ["normal", undefined] as const) {
      expect(
        () => new Session({ seed: 1, setup: base, ...(playMode ? { playMode } : {}) }),
      ).toThrow(/require debug play mode/);
    }
    expect(
      () =>
        new Session({
          seed: 1,
          playMode: "debug",
          setup: { ...base, squad_jobs: Array.from({ length: 21 }, () => "warrior") },
        }),
    ).toThrow(/21 entries/);
    expect(new Session({ seed: 1 }).view().squads).toHaveLength(4);
  });

  it.each([8, 12, 20])(
    "the %i-slot session deploys in order, owns its high squad, and replays the complete run",
    (n) => {
      const setup = {
        ...base,
        squad_jobs: Array.from({ length: n }, (_, i) => base.squad_jobs[i % 8]!),
        tuning: { ...base.tuning, start_loot: n === 8 ? 600 : 5000 },
      };
      const session = new Session({ seed: 1, setup, playMode: "debug" });
      expect(session.getAdjutantSquads()).toHaveLength(n);
      expect(() => session.setSquadAdjutant(n + 1, { kind: BotKind.Goddess })).toThrow(/squad/);
      for (let q = 2; q < n; q++) {
        expect(session.enqueue(deploy(q))).toMatchObject({ queued: true });
        expect(session.stepOnce().view.next_deploy_squad).toBe(q + 1);
      }
      session.setSquadAdjutant(n, { kind: BotKind.Goddess });
      expect(session.getAdjutantSquads()[n - 1]).toBe(true);
      expect(session.enqueue(deploy(n))).toMatchObject({
        queued: false,
        rejectedReason: SESSION_REJECT_ADJUTANT_ACTIVE,
      });
      for (let i = 0; i < 250 && !session.over() && !session.view().squads[n - 1]!.deployed; i++)
        session.stepOnce();
      expect(session.view().squads[n - 1]).toMatchObject({ deployed: true, members: 1 });
      session.setAllSquadAdjutants(null);
      expect(session.getAdjutantSquads()).toEqual(Array(n).fill(false));
      session.enqueue({ type: CommandType.Move, squad: n, point: session.view().guild });
      session.stepOnce();
      while (!session.over()) session.advanceBy(60_000);
      const replay = session.replay();
      expect(replay.commands.filter((c) => c.node === NodeName.Deploy).map((c) => c.squad)).toEqual(
        Array.from({ length: n - 1 }, (_, i) => i + 2),
      );
      expect(replay.play_mode).toBe("debug");
      expect(replaySession(replay)).toEqual({ result: session.result(), replay });
    },
  );

  it("rejects a goddess for an earlier squad trying to deploy the higher-numbered next slot", () => {
    const session = new Session({ seed: 1, setup: base, playMode: "debug" });
    for (let q = 2; q < 8; q++) {
      session.enqueue(deploy(q));
      session.stepOnce();
    }
    session.setCustomSquadAdjutant(7, { act: (v) => [{ ...deploy(8), tick: v.tick }] });
    expect(session.stepOnce().rejections).toContainEqual(
      expect.objectContaining({ squad: 8, reason: SESSION_REJECT_ADJUTANT_DEPLOY_SCOPE }),
    );
    expect(session.view().next_deploy_squad).toBe(8);
  });
});
