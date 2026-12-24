import { describe, expect, it } from "vitest";
import {
  CommandType,
  NodeName,
  RejectReason,
  createViewBuffer,
  defaultSetup,
  moreSquadsSetup,
  newSim,
  type Command,
  type Sim,
  type Setup,
} from "../src/index.js";
import { recruitCost } from "../src/params.js";

const buy = (s: Sim, squad: number, node: string): Command => ({
  tick: s.tick(),
  type: CommandType.Buy,
  squad,
  node,
});
const move = (s: Sim, squad: number): Command => ({
  tick: s.tick(),
  type: CommandType.Move,
  squad,
  point: s.view().guild,
});
function setup(): Setup {
  const base = moreSquadsSetup(4);
  return {
    ...base,
    squad_limit: 2,
    tuning: { ...base.tuning, start_loot: 10000 },
  };
}

describe("sequential deployment (#388)", () => {
  it("shows the next slot and current recruit price; rejects ordinary commands before deployment", () => {
    const s = newSim({ seed: 1, setup: setup() });
    const before = s.view();
    expect(before.squads.map((sq) => sq.deployed)).toEqual([true, false, false, false]);
    expect(before.next_deploy_squad).toBe(2);
    expect(before.deploy_cost).toBe(before.recruit_cost);
    expect(s.viewInto(createViewBuffer())).toEqual(before);
    s.step([
      move(s, 2),
      { ...move(s, 2), type: CommandType.Run },
      buy(s, 2, NodeName.Recruit),
      buy(s, 2, NodeName.Upgrade),
      buy(s, 2, NodeName.Revive),
      buy(s, 3, NodeName.Deploy),
      buy(s, 1, NodeName.Deploy),
    ]);
    const r = s.result().record;
    expect(r.rejected.map((x) => x.reason)).toEqual([
      RejectReason.Undeployed,
      RejectReason.Undeployed,
      RejectReason.Undeployed,
      RejectReason.Undeployed,
      RejectReason.Undeployed,
      RejectReason.DeployOrder,
      RejectReason.AlreadyDeployed,
    ]);
    expect(r.commands_accepted).toBe(0);
    expect(r.loot_spent.every((x) => x.count === 0)).toBe(true);
    expect(s.view().next_deploy_squad).toBe(2);
    expect(s.view().adventurers).toHaveLength(1);
  });

  it("processes same-tick deployments, duplicate and ordinary orders in their actual order", () => {
    const st = setup();
    const s = newSim({ seed: 2, setup: st });
    const initial = s.view();
    const before = initial.deploy_cost;
    const second = recruitCost(2, st.tuning?.recruit_base_count);
    const third = recruitCost(3, st.tuning?.recruit_base_count);
    const cmds = [
      buy(s, 3, NodeName.Deploy), // not yet the next slot
      buy(s, 2, NodeName.Deploy),
      buy(s, 2, NodeName.Deploy), // duplicate
      buy(s, 3, NodeName.Deploy), // next in the same tick
      buy(s, 3, NodeName.Recruit), // normal purchase now allowed
      move(s, 3),
    ];
    s.step(cmds);
    const v = s.view();
    const r = s.result().record;
    expect(r.rejected.map((x) => x.reason)).toEqual([
      RejectReason.DeployOrder,
      RejectReason.AlreadyDeployed,
    ]);
    expect(r.commands_accepted).toBe(4);
    expect(v.squads.map((sq) => sq.members)).toEqual([1, 1, 2, 0]);
    expect(v.next_deploy_squad).toBe(4);
    expect(v.adventurers.find((a) => a.squad === 2)).toMatchObject({
      job: st.squad_jobs[1],
      stage: 1,
      pos: v.guild,
    });
    expect(r.loot_spent.find((x) => x.node === NodeName.Deploy)).toEqual({
      node: NodeName.Deploy,
      count: 2,
      loot_centi: (before + second) * 100,
    });
    expect(r.loot_spent.find((x) => x.node === NodeName.Recruit)).toEqual({
      node: NodeName.Recruit,
      count: 1,
      loot_centi: third * 100,
    });
    expect(s.viewInto(createViewBuffer())).toEqual(v);
    const replay = newSim({ seed: 2, setup: st });
    replay.step(cmds);
    expect(replay.result()).toEqual(s.result());
  });

  it("does not consume money or commands on unaffordable deployment, and shares the command cap", () => {
    const st = setup();
    const poor = newSim({ seed: 1, setup: { ...st, tuning: { ...st.tuning, start_loot: 0 } } });
    poor.step([buy(poor, 2, NodeName.Deploy)]);
    expect(poor.result().record.rejected[0]?.reason).toBe(RejectReason.NoLoot);
    expect(poor.result().record.commands_accepted).toBe(0);
    expect(poor.view().next_deploy_squad).toBe(2);
    const capped = newSim({
      seed: 1,
      setup: { ...st, tuning: { ...st.tuning, commands_per_min: 1 } },
    });
    capped.step([buy(capped, 2, NodeName.Deploy), buy(capped, 3, NodeName.Deploy)]);
    expect(capped.view().next_deploy_squad).toBe(3);
    expect(capped.result().record.rejected[0]?.reason).toBe(RejectReason.CommandCap);
    expect(capped.result().record.commands_accepted).toBe(1);
  });

  it("counts the existing total player limit for deployments too", () => {
    const st = setup();
    const full = newSim({
      seed: 1,
      setup: {
        ...st,
        squad_limit: 40,
        start: Array.from({ length: 40 }, () => ({ squad: 1, job: "warrior" })),
      },
    });
    expect(full.view()).toMatchObject({ next_deploy_squad: 2, deploy_cost: 0 });
    full.step([buy(full, 2, NodeName.Deploy)]);
    expect(full.result().record.rejected.at(-1)?.reason).toBe(RejectReason.MaxAdventure);
    expect(full.view().squads[1]!.deployed).toBe(false);
  });

  it("preserves explicit special starts and fills the first hole without skipping", () => {
    const base = defaultSetup();
    const st: Setup = {
      ...base,
      start: [{ squad: 3, job: "mage" }],
      tuning: { start_loot: 10000 },
    };
    const s = newSim({ seed: 1, setup: st });
    expect(s.view().squads.map((sq) => sq.deployed)).toEqual([false, false, true, false]);
    expect(s.view().next_deploy_squad).toBe(1);
    s.step([buy(s, 2, NodeName.Deploy), buy(s, 1, NodeName.Deploy), buy(s, 2, NodeName.Deploy)]);
    expect(s.result().record.rejected.map((x) => x.reason)).toEqual([RejectReason.DeployOrder]);
    expect(s.view().squads.map((sq) => sq.members)).toEqual([1, 1, 1, 0]);
    expect(s.view().next_deploy_squad).toBe(4);
  });

  it("counts downed members as deployed and retains the next slot when a squad is wiped out", () => {
    const st = setup();
    const s = newSim({
      seed: 1,
      setup: {
        ...st,
        tuning: {
          ...st.tuning,
          adventurer_hp_percent: 1,
          revive_ticks: 1000,
          guild_durability: 1000000,
        },
      },
    });
    s.step([buy(s, 2, NodeName.Deploy)]);
    for (let i = 0; i < 800 && s.view().squads[1]!.downed === 0 && !s.over(); i++) s.step([]);
    expect(s.view().squads[1]).toMatchObject({ members: 1, downed: 1, deployed: true });
    expect(s.view().next_deploy_squad).toBe(3);
    s.step([buy(s, 2, NodeName.Deploy), buy(s, 2, NodeName.Revive), buy(s, 3, NodeName.Deploy)]);
    expect(s.result().record.rejected.at(-1)?.reason).toBe(RejectReason.AlreadyDeployed);
    expect(s.view().squads[1]!.deployed).toBe(true);
    expect(s.view().squads[2]!.deployed).toBe(true);
    expect(s.view().next_deploy_squad).toBe(4);
  });
});
