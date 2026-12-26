import { describe, expect, it } from "vitest";
import {
  CommandType,
  NodeName,
  RejectReason,
  EV_KILL,
  EV_ADV_HIT_NEST,
  EV_NEST_DESTROY,
  EV_REVIVE,
  EV_ULTIMATE,
  createViewBuffer,
  abilityUpgradeNode,
  firstStateSetup,
  newSim,
  runSim,
  validateSetup,
  type ApexRecord,
  type Command,
  type Setup,
  type Vec,
} from "../src/index.js";
import { ENEMY_NORMAL, ENEMY_FORTRESS } from "../src/params.js";

const noEconomy: Setup = {
  ...firstStateSetup(),
  territory_rules: "normalized",
  economy_rules: "none",
};
const fullStart = (count: number, limit: number): Setup => ({
  ...noEconomy,
  squad_jobs: new Array<string>(count).fill("warrior"),
  squad_limit: limit,
  start: Array.from({ length: count * limit }, (_, i) => ({
    squad: Math.trunc(i / limit) + 1,
    job: "warrior",
  })),
});
const quiet: Setup = {
  ...noEconomy,
  no_boss: true,
  tuning: { terrain_land_count: 0, spawn_per_window: 0, start_loot: 10000, loot_per_tick: 100 },
};
type Adventurer = {
  id: number;
  hp: number;
  maxHP: number;
  pos: Vec;
  cooldown: number;
  downed: boolean;
  reviveAt: number;
};
type Enemy = { id: number; hp: number; tier: number; apexRec: number };
type Internal = {
  tickNum: number;
  advs: Adventurer[];
  enemies: Enemy[];
  nests: { hp: number; pos: Vec; open: boolean; destroyed: boolean }[];
  apexStanding: number;
  rec: { apexes: ApexRecord[] };
  addEnemy(kind: number, stage: number, pos: Vec): number;
};

function zeroLoot(sim: ReturnType<typeof newSim>) {
  expect(sim.view()).toMatchObject({
    economy_rules: "none",
    loot: 0,
    recruit_cost: 0,
    next_deploy_squad: 0,
    deploy_cost: 0,
    revive_cost: 0,
  });
  for (const squad of sim.view().squads) {
    expect(squad.upgrade_cost).toBe(0);
    expect(squad.ability_upgrades).toBeUndefined();
  }
  const r = sim.result();
  expect(r).toMatchObject({
    economy_rules: "none",
    loot: 0,
    record: { loot_start_centi: 0, loot_time_centi: 0, loot_kills_centi: 0 },
  });
  expect(r.record.loot_nests_centi).toBeUndefined();
  expect(r.record.loot_spent.every((x) => x.count === 0 && x.loot_centi === 0)).toBe(true);
}
const buy = (node?: string): Command => ({
  tick: 0,
  type: CommandType.Buy,
  squad: 1,
  ...(node !== undefined ? { node } : {}),
});

describe("canonical economy-free core foundation (#595)", () => {
  it.each([
    [1, 1],
    [4, 5],
    [20, 2],
  ])("validates full initial party %i × %i", (count, limit) => {
    const setup = fullStart(count, limit);
    expect(validateSetup(setup)).toEqual([]);
    const sim = newSim({ seed: 1, setup });
    expect(sim.view().squads.map((s) => [s.members, s.deployed])).toEqual(
      Array.from({ length: count }, () => [limit, true]),
    );
    expect(sim.view().adventurers).toHaveLength(count * limit);
    expect(sim.view().adventurers.every((a) => a.stage === 1 && a.hp === a.max_hp)).toBe(true);
    zeroLoot(sim);
  });
  it("rejects invalid identifiers, mixed trials, empty or partially filled parties, mismatched jobs and excess population", () => {
    for (const patch of [
      { economy_rules: "other" },
      { economy_rules: false },
      { territory_rules: undefined },
      { ability_tp_trial: false },
      { ability_tp_trial: true },
      { nest_reward_trial: true },
      { cancelled_wave_payout_trial: true },
      { territory_lamp_trial: false },
      { squad_limit: undefined },
      { squad_limit: 2 },
      { squad_jobs: ["warrior", "warrior"] },
      {
        unlocked: { jobs: ["warrior", "archer"], abilities: [] },
        start: [{ squad: 1, job: "archer" }],
      },
    ])
      expect(validateSetup({ ...noEconomy, ...patch } as unknown as Setup)).not.toEqual([]);
    expect(validateSetup(fullStart(20, 5))).not.toEqual([]);
    // The same old preparation is not silently made full or TP-free.
    const old = { ...firstStateSetup(), squad_jobs: ["warrior", "warrior"] };
    expect(validateSetup(old)).toEqual([]);
    expect(newSim({ seed: 1, setup: old }).view().squads[1]?.deployed).toBe(false);
  });
  it("all purchase forms reject without command budget consumption; reusable View clears new fields and normal costs survive", () => {
    const sim = newSim({ seed: 1, setup: quiet });
    const cmds = [
      NodeName.Deploy,
      NodeName.Recruit,
      NodeName.Upgrade,
      NodeName.Revive,
      abilityUpgradeNode("snipe"),
      "not_a_node",
      undefined,
    ].map(buy);
    const point = sim.view().guild;
    sim.step([...cmds, { tick: 0, type: CommandType.Move, squad: 1, point }]);
    expect(sim.result().record.rejected.map((x) => x.reason)).toEqual(
      cmds.map(() => RejectReason.EconomyDisabled),
    );
    expect(sim.result().record.commands_accepted).toBe(1);
    expect(sim.view().commands_used).toBe(1);
    zeroLoot(sim);
    const buffer = createViewBuffer();
    expect(sim.viewInto(buffer)).toEqual(sim.view());
    const { economy_rules: _, ...old } = quiet;
    void _;
    const legacy = newSim({ seed: 1, setup: old });
    expect(legacy.viewInto(buffer)).toEqual(legacy.view());
    expect(legacy.view().economy_rules).toBeUndefined();
    expect(legacy.view().loot).toBe(10000);
    expect(legacy.view().revive_cost).toBeGreaterThan(0);
    expect(sim.viewInto(buffer)).toEqual(sim.view());
    expect(sim.stateHashHex()).not.toBe(legacy.stateHashHex());
    expect(sim.replay().setup.economy_rules).toBe("none");
  });
  it("ordinary and Hikui kills, conquered lamp, and natural revival go through the existing tick path without TP", () => {
    const events: number[][] = [];
    const sim = newSim({ seed: 1, setup: quiet }, (...event) => events.push(event));
    const c = sim as unknown as Internal,
      g = sim.view().guild;
    const adv = c.advs[0]!;
    const origin = { x: g.x + 10, y: g.y };
    const enemy = c.enemies[c.addEnemy(ENEMY_NORMAL, 0, origin)]!;
    enemy.hp = 1;
    sim.step();
    expect(events.find((e) => e[1] === EV_KILL && e[2] === enemy.id)?.[3]).toBe(0);
    expect(sim.result().score_kills).toBeGreaterThan(0);
    const fortress = c.enemies[c.addEnemy(ENEMY_FORTRESS, 0, origin)]!;
    fortress.hp = 1;
    fortress.tier = 1;
    fortress.apexRec = c.rec.apexes.length;
    c.rec.apexes.push({
      tier: 1,
      kind: "fortress",
      forecast_tick: sim.tick(),
      appear_tick: sim.tick(),
      kill_tick: -1,
    });
    c.apexStanding++;
    adv.cooldown = 0;
    sim.step();
    expect(events.find((e) => e[1] === EV_KILL && e[2] === fortress.id)?.[3]).toBe(0);
    expect(sim.result().score_apex).toBeGreaterThan(0);
    // Separate engagement with no surviving escorts competing for targeting.
    const lampSim = newSim({ seed: 1, setup: quiet }, (...e) => events.push(e));
    const lc = lampSim as unknown as Internal,
      a = lc.advs[0]!;
    const lampGuild = lampSim.view().guild,
      n = lc.nests[0]!;
    n.pos = { x: lampGuild.x + 10, y: lampGuild.y };
    n.hp = 1;
    lampSim.step();
    expect(events.some((e) => e[1] === EV_NEST_DESTROY && e[4] === 0)).toBe(true);
    expect(lampSim.result().score_nests).toBeGreaterThan(0);
    expect(lampSim.view().territory_lamps?.length).toBeGreaterThan(0);
    // Exact natural revival boundary independent of the removed paid revive command.
    a.downed = true;
    a.hp = 0;
    a.reviveAt = lampSim.tick();
    lampSim.step([buy(NodeName.Revive)]);
    expect(events.some((e) => e[1] === EV_REVIVE && e[2] === a.id && e[3] === 0)).toBe(true);
    expect(lampSim.view().adventurers[0]?.hp).toBe(a.maxHP);
    expect(lampSim.view().adventurers[0]?.downed).toBe(false);
    expect(lampSim.result().record.rejected.at(-1)?.reason).toBe(RejectReason.EconomyDisabled);
    zeroLoot(lampSim);
    expect(sim.result().depth > 1 || sim.view().depth_gauge > 0).toBe(true);
    zeroLoot(sim);
  });
  it("retains initial MP ability and technique effects without TP; full core replay exact", () => {
    const setup: Setup = {
      ...quiet,
      unlocked: { jobs: ["ranger"], abilities: ["snipe"] },
      squad_jobs: ["ranger"],
      start: [{ squad: 1, job: "ranger" }],
      abilities: [{ job: "ranger", ability: "snipe" }],
      ability_levels: { snipe: 3 },
      ultimate_jobs: ["ranger"],
      ultimate_levels: { ranger: 2 },
    };
    expect(validateSetup(setup)).toEqual([]);
    const events: number[][] = [];
    const sim = newSim({ seed: 1, setup }, (...e) => events.push(e));
    const c = sim as unknown as Internal,
      g = sim.view().guild;
    const n = c.nests[0]!;
    n.pos = { x: g.x + 10, y: g.y };
    n.hp = 100000;
    c.tickNum = 600;
    expect(sim.view().squads[0]?.ultimate?.ready).toBe(true);
    sim.step([{ tick: 600, type: CommandType.Ultimate, squad: 1 }]);
    expect(events.some((e) => e[1] === EV_ULTIMATE)).toBe(true);
    expect(sim.result().record.ultimates?.length).toBe(1);
    const grown = sim.result().record.ultimates?.[0]?.effective_total;
    const plain = newSim({ seed: 1, setup: { ...setup, ultimate_levels: { ranger: 0 } } });
    const plainCore = plain as unknown as Internal,
      plainGuild = plain.view().guild;
    plainCore.nests[0]!.pos = { x: plainGuild.x + 10, y: plainGuild.y };
    plainCore.nests[0]!.hp = 100000;
    plainCore.tickNum = 600;
    plain.step([{ tick: 600, type: CommandType.Ultimate, squad: 1 }]);
    expect(grown).toBeGreaterThan(plain.result().record.ultimates?.[0]?.effective_total ?? 0);
    zeroLoot(sim);
    const actualHit = (level: number) => {
      const raw = { ...setup, ability_levels: { snipe: level } };
      const hits: number[] = [];
      const s = newSim({ seed: 1, setup: raw }, (_tick, kind, _attacker, _target, damage) => {
        if (kind === EV_ADV_HIT_NEST) hits.push(damage);
      });
      const c = s as unknown as Internal,
        g = s.view().guild;
      c.nests[0]!.pos = { x: g.x + 100, y: g.y };
      c.nests[0]!.hp = 100000;
      s.step();
      expect(hits.length).toBeGreaterThan(0);
      zeroLoot(s);
      return hits[0]!;
    };
    expect(actualHit(3)).toBeGreaterThan(actualHit(0));
    // Separate non-injected replay: exercise actual complete simulation inputs.
    const real = newSim({ seed: 1, setup });
    real.step([
      buy(NodeName.Upgrade),
      { tick: 0, type: CommandType.Move, squad: 1, point: real.view().guild },
    ]);
    while (!real.over()) real.step();
    const replay = real.replay();
    expect(runSim({ seed: replay.seed, setup: replay.setup }, replay.commands)).toEqual(
      real.result(),
    );
    zeroLoot(real);
  });
});
