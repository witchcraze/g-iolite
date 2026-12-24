import { BotKind } from "@g-iolite/bots";
import { CommandType, NodeName, RULES_VERSION, moreMembersSetup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  SESSION_REJECT_ADJUTANT_ACTIVE,
  SESSION_REJECT_ADJUTANT_DEPLOY_SCOPE,
  replaySession,
} from "../src/index.js";

const setup = moreMembersSetup(2);
const deploy = (squad: number) => ({ type: CommandType.Buy, squad, node: NodeName.Deploy });

describe("deployment ownership and replay (#388)", () => {
  it("uses existing player ownership at receipt and application, and existing external agent permission", () => {
    const session = new Session({ seed: 1, setup });
    session.setCustomSquadAdjutant(2, { act: () => [] });
    expect(session.enqueue(deploy(2))).toMatchObject({
      queued: false,
      rejectedReason: SESSION_REJECT_ADJUTANT_ACTIVE,
    });
    expect(session.stepOnce().view.squads[1]!.deployed).toBe(false);
    session.setSquadAdjutant(2, null);
    expect(session.enqueue(deploy(2))).toMatchObject({ queued: true });
    session.setCustomSquadAdjutant(2, { act: () => [] });
    const blocked = session.stepOnce();
    expect(blocked.rejections).toMatchObject([{ reason: SESSION_REJECT_ADJUTANT_ACTIVE }]);
    expect(blocked.view.commands_used).toBe(0);
    expect(blocked.view.squads[1]!.deployed).toBe(false);

    // External agent's existing authority is not changed by goddess assignment.
    expect(session.enqueue(deploy(2), "agent")).toMatchObject({ queued: true });
    expect(session.enqueue(deploy(3))).toMatchObject({ queued: true });
    const accepted = session.stepOnce();
    expect(accepted.rejections).toEqual([]);
    expect(accepted.view.squads.map((s) => s.deployed)).toEqual([true, true, true, false]);
    expect(accepted.view.commands_used).toBe(2);
    expect(session.replay().command_sources).toEqual(["agent", "player"]);
  });

  it("rejects a custom goddess's deployment of a different squad without spending TP", () => {
    const session = new Session({ seed: 1, setup });
    session.setCustomSquadAdjutant(1, { act: (v) => [{ ...deploy(2), tick: v.tick }] });
    const step = session.stepOnce();
    expect(step.rejections).toMatchObject([
      { reason: SESSION_REJECT_ADJUTANT_DEPLOY_SCOPE, node: NodeName.Deploy, squad: 2 },
    ]);
    expect(step.view.commands_used).toBe(0);
    expect(step.view.next_deploy_squad).toBe(2);
    expect(session.result().record.loot_spent.some((s) => s.node === NodeName.Deploy)).toBe(false);
    expect(session.replay().commands).toEqual([]);
  });

  it("a real goddess uses the same next-slot order, observes readiness, and can reproduce her purchases", () => {
    const session = new Session({
      seed: 2,
      setup: { ...setup, tuning: { ...setup.tuning, start_loot: 1000 } },
      adjutants: { 2: { kind: BotKind.ApprenticeGoddess }, 3: { kind: BotKind.ApprenticeGoddess } },
    });
    for (let i = 0; i < 250 && !session.view().squads[2]!.deployed && !session.over(); i++) {
      session.stepOnce();
    }
    expect(session.view().squads.map((s) => s.deployed)).toEqual([true, true, true, false]);
    const purchases = session.replay().commands.filter((c) => c.node === NodeName.Deploy);
    expect(purchases.map((c) => c.squad)).toEqual([2, 3]);
    // She cannot foresee a deployment that only happens later in the same tick.
    expect(purchases[1]!.tick).toBeGreaterThan(purchases[0]!.tick);
    expect(session.replay().command_sources.every((source) => source === "adjutant")).toBe(true);
    session.setAllSquadAdjutants(null);
    expect(session.enqueue(deploy(4))).toMatchObject({ queued: true });
    expect(session.stepOnce().view.next_deploy_squad).toBe(0);
    while (!session.over()) session.advanceBy(60_000);
    const recorded = session.replay();
    expect(recorded.rules_version).toBe(RULES_VERSION);
    const replayed = replaySession(recorded);
    expect(replayed.result).toEqual(session.result());
    expect(replayed.replay).toEqual(recorded);
    // Old records are not silently treated as new deploy commands.
    expect(() => replaySession({ ...recorded, rules_version: RULES_VERSION - 1 })).toThrow(
      /rules version/,
    );
  });
});
