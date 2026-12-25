import { describe, expect, it } from "vitest";
import {
  CommandType,
  MAX_SQUADS,
  NodeName,
  RejectReason,
  TERRAIN_CELL,
  TERRAIN_ORIGIN,
  TERRAIN_SIZE,
  TICKS_PER_SECOND,
  defaultSetup,
  dist,
  firstStateSetup,
  moreMembersSetup,
  moreSquadsSetup,
  newSim,
  walkToGuild,
  type Command,
  type Setup,
  type TerrainView,
  type View,
} from "@g-iolite/core";
import {
  APPRENTICE_GODDESS,
  BOT_KINDS,
  BotKind,
  DEFAULT_GODDESS,
  GODDESS_KINDS,
  PLACE_KINDS,
  RAID_KINDS,
  createBot,
  createRunBot,
  createFixed,
  createGoddess,
  createGatherMix,
  defaultFixedScript,
  withGoddesses,
  type Bot,
  type BotKindValue,
} from "../src/index.js";
import { mayHeadOut } from "../src/reactive.js";
import { busiestPlace, placesToHold } from "../src/roads.js";

describe("@g-iolite/bots", () => {
  it("lists the M1 bots and, apart from them, the goddess bots in fixed order", () => {
    expect(BOT_KINDS).toEqual([
      "gather",
      "gather_mix",
      "fixed",
      "reactive",
      "reactive_full",
      "reactive_no_nest",
    ]);
    expect(GODDESS_KINDS).toEqual([
      "goddess",
      "gather_mix_goddess",
      "goddess_all",
      "skilled_mix",
      "skilled_human",
      "apprentice_goddess",
      "apprentice_all",
    ]);
  });

  it("raid_once breaks one nest and goes home, raid_always keeps breaking them (#133)", () => {
    const setup = firstStateSetup();
    const runOf = (kind: BotKindValue) => {
      const s = newSim({ seed: 1, setup });
      const b = createRunBot(kind, setup, 1);
      while (!s.over()) {
        s.step(b.act(s.view()));
      }
      return { res: s.result(), moves: s.inputs().filter((c) => c.type === "move") };
    };
    const once = runOf(BotKind.RaidOnce);
    expect(once.res.nests_destroyed).toBe(1);
    expect(once.moves.length).toBe(2);
    expect(once.moves[0]!.tick).toBe(30);
    expect(once.moves[1]!.point).toEqual(newSim({ seed: 1, setup }).view().guild);
    expect(runOf(BotKind.RaidAlways).res.nests_destroyed).toBeGreaterThan(1);
  });

  it("throws on unknown bot kind", () => {
    expect(() => createBot("unknown_bot", defaultSetup(), 1)).toThrow(/unknown bot kind/);
  });

  it("is deterministic for the same bot seed and run seed", () => {
    const setup = defaultSetup();
    for (const kind of [...BOT_KINDS, ...GODDESS_KINDS, ...RAID_KINDS, ...PLACE_KINDS]) {
      const runOnce = () => {
        const s = newSim({ seed: 7, setup });
        const b = createRunBot(kind, setup, "16371180224515968467");
        b.useTerrain?.(s.terrainView());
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
    // Every kind twice over terrain runs: about 22 s alone on a 4-core machine.
  }, 90_000);

  it("executes custom fixed script moves and buys in tick order", () => {
    const base = defaultSetup();
    const setup: Setup = { ...base, start: [...base.start, { squad: 2, job: "archer" }] };
    const bot = createFixed({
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

  it("reactive_no_nest never targets nests", () => {
    const setup = defaultSetup();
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

  describe("goddess (#107)", () => {
    const TPS = TICKS_PER_SECOND;

    function play(
      bot: Bot,
      seed: number,
      onAct: (
        v: ReturnType<ReturnType<typeof newSim>["view"]>,
        cmds: ReturnType<Bot["act"]>,
      ) => void,
      setup: Setup = defaultSetup(),
    ): void {
      const s = newSim({ seed, setup });
      while (!s.over()) {
        const v = s.view();
        const cmds = bot.act(v);
        onAct(v, cmds);
        s.step(cmds);
      }
    }

    it("commands only her own squad", () => {
      const base = defaultSetup();
      const setup: Setup = {
        ...base,
        start: base.squad_jobs.map((job, i) => ({ job, squad: i + 1 })),
      };
      for (const squad of [1, 2, 3, 4]) {
        const bot = createGoddess(5, { ...DEFAULT_GODDESS, squad });
        let n = 0;
        play(
          bot,
          11,
          (_v, cmds) => {
            for (const c of cmds) {
              expect(c.squad).toBe(squad);
              n++;
            }
          },
          setup,
        );
        expect(n).toBeGreaterThan(0);
      }
    }, 30_000);

    it("buys sparingly: once per interval and only with ともしび to spare", () => {
      const bot = createGoddess(9);
      const interval = DEFAULT_GODDESS.buyIntervalSeconds * TPS;
      let lastBuy = -interval;
      let buys = 0;
      play(bot, 3, (v, cmds) => {
        for (const c of cmds) {
          if (c.type !== CommandType.Buy) {
            continue;
          }
          buys++;
          expect(v.tick - lastBuy).toBeGreaterThanOrEqual(interval);
          lastBuy = v.tick;
          const cost =
            c.node === NodeName.Recruit
              ? v.recruit_cost
              : c.node === NodeName.Deploy
                ? v.deploy_cost
                : v.squads[c.squad - 1]!.upgrade_cost;
          expect(v.loot * 100).toBeGreaterThanOrEqual(cost * DEFAULT_GODDESS.buyReservePct);
        }
      });
      expect(buys).toBeGreaterThan(0);
    }, 30_000);

    it("waits her reaction time before acting", () => {
      const bot = createGoddess(3, {
        ...DEFAULT_GODDESS,
        reactMinSeconds: 10,
        reactMaxSeconds: 10,
      });
      let first = -1;
      play(bot, 5, (v, cmds) => {
        if (first < 0 && cmds.length > 0) {
          first = v.tick;
        }
      });
      expect(first).toBeGreaterThanOrEqual(10 * TICKS_PER_SECOND);
    }, 30_000);

    it("scores below a person who acts and buys at once, as the apprentice (#153)", () => {
      expect(APPRENTICE_GODDESS.squad).toBe(1);
      const setup = firstStateSetup();
      const total = (kind: string): number => {
        let sum = 0;
        for (let seed = 1; seed <= 20; seed++) {
          const s = newSim({ seed, setup });
          const bot = createRunBot(kind, setup, seed);
          while (!s.over()) {
            s.step(bot.act(s.view()));
          }
          sum += s.result().score;
        }
        return sum;
      };
      expect(total(BotKind.ApprenticeAll)).toBeLessThan(total(BotKind.RaidOnce));
    }, 60_000);

    it("plays the apprentice goddess the same from the same seeds (#153)", () => {
      const run = (): string => {
        const setup = firstStateSetup();
        const s = newSim({ seed: 7, setup });
        const bot = createRunBot(BotKind.ApprenticeAll, setup, 3);
        while (!s.over()) {
          s.step(bot.act(s.view()));
        }
        return s.result().hash;
      };
      expect(run()).toBe(run());
      const single = createBot(BotKind.ApprenticeGoddess, firstStateSetup(), 3);
      const s = newSim({ seed: 7, setup: firstStateSetup() });
      let n = 0;
      while (!s.over()) {
        const cmds = single.act(s.view());
        for (const c of cmds) {
          expect(c.squad).toBe(1);
          n++;
        }
        s.step(cmds);
      }
      expect(n).toBeGreaterThan(0);
    }, 30_000);

    it("cannot build the judge pairing as a single bot (an adjutant)", () => {
      for (const kind of ["gather_mix_goddess", "goddess_all", "skilled_mix", "apprentice_all"]) {
        expect(() => createBot(kind, defaultSetup(), 1)).toThrow(/judge pairing/);
        expect(() => createRunBot(kind, defaultSetup(), 1)).not.toThrow();
      }
    });

    it("counts only other squads near the guild as its guard", () => {
      // Squad 1 (the starters) is sent far away; it must not count as holding
      // the guild, so the goddess on squad 2 only heads out while the squads
      // still near the guild can hold it.
      const r = 1500;
      const near = (p: { x: number; y: number }, g: { x: number; y: number }): boolean =>
        (p.x - g.x) * (p.x - g.x) + (p.y - g.y) * (p.y - g.y) <= r * r;
      // Nests far enough out that the guild is clear at times: with nobody to
      // hold it, one enemy near it keeps her home.
      const tuning = { nest_ring_start: 2500, nest_ring_step: 0, small_nest_radius: 1200 };
      const s = newSim({ seed: 4, setup: { ...defaultSetup(), tuning } });
      const goddess = createGoddess(6, {
        ...DEFAULT_GODDESS,
        reactMinSeconds: 1,
        reactMaxSeconds: 2,
      });
      let checked = 0;
      while (!s.over()) {
        const v = s.view();
        const cmds = [];
        if (v.tick === 0) {
          cmds.push({
            tick: 0,
            type: CommandType.Move,
            squad: 1,
            point: { x: v.guild.x + 4000, y: v.guild.y },
          });
        }
        for (const c of goddess.act(v)) {
          if (
            c.type === CommandType.Run &&
            (c.point!.x !== v.guild.x || c.point!.y !== v.guild.y)
          ) {
            let threat = 0;
            for (const e of v.enemies) {
              if (near(e.pos, v.guild)) {
                threat += e.hp;
              }
            }
            let guard = 0;
            for (const a of v.adventurers) {
              if (!a.downed && a.squad !== 2 && near(a.pos, v.guild)) {
                guard += a.attack;
              }
            }
            expect(threat).toBeLessThanOrEqual(guard * DEFAULT_GODDESS.dangerSeconds);
            checked++;
          }
          cmds.push(c);
        }
        s.step(cmds);
      }
      expect(checked).toBeGreaterThan(0);
    }, 30_000);

    it("rejects an invalid squad number and negative settings, but accepts the technical trial boundary", () => {
      expect(() => createGoddess(1, { ...DEFAULT_GODDESS, squad: 0 })).toThrow(RangeError);
      expect(() => createGoddess(1, { ...DEFAULT_GODDESS, squad: MAX_SQUADS + 1 })).toThrow(
        RangeError,
      );
      const high = createGoddess(1, { ...DEFAULT_GODDESS, squad: MAX_SQUADS });
      expect(high.act(newSim({ seed: 1 }).view())).toEqual([]);
      expect(() => createGoddess(1, { ...DEFAULT_GODDESS, buyReservePct: -1 })).toThrow(RangeError);
      expect(() =>
        createGoddess(1, { ...DEFAULT_GODDESS, reactMinSeconds: 5, reactMaxSeconds: 4 }),
      ).toThrow(RangeError);
    });

    it("drops the person's commands for the goddess's squad and puts hers after", () => {
      const person: Bot = {
        act: (v) => [
          { tick: v.tick, type: CommandType.Run, squad: 1, point: { x: 0, y: 0 } },
          { tick: v.tick, type: CommandType.Run, squad: 2, point: { x: 0, y: 0 } },
        ],
      };
      const goddess: Bot = {
        act: (v) => [{ tick: v.tick, type: CommandType.Move, squad: 2, point: { x: 1, y: 1 } }],
      };
      const s = newSim({ seed: 1, setup: defaultSetup() });
      const cmds = withGoddesses(person, [{ bot: goddess, squad: 2 }]).act(s.view());
      expect(cmds.map((c) => [c.squad, c.type])).toEqual([
        [1, CommandType.Run],
        [2, CommandType.Move],
      ]);
      expect(() =>
        withGoddesses(null, [
          { bot: goddess, squad: 2 },
          { bot: goddess, squad: 2 },
        ]),
      ).toThrow(RangeError);
    });
  });

  describe("setups with fewer squads and a per-squad limit (#121)", () => {
    const fewer: readonly { name: string; setup: Setup }[] = [
      { name: "first_state", setup: firstStateSetup() },
      { name: "squads_2", setup: moreSquadsSetup(2) },
      { name: "squads_3", setup: moreSquadsSetup(3) },
      { name: "squads_4", setup: moreSquadsSetup(4) },
      { name: "members_2", setup: moreMembersSetup(2) },
      { name: "members_3", setup: moreMembersSetup(3) },
      { name: "members_4", setup: moreMembersSetup(4) },
      { name: "members_5", setup: moreMembersSetup(5) },
      {
        name: "two squads, 2 each",
        setup: {
          ...firstStateSetup(),
          unlocked: { jobs: ["warrior", "archer"], abilities: [] },
          squad_jobs: ["warrior", "archer"],
          squad_limit: 2,
        },
      },
      {
        name: "three squads, no limit",
        setup: {
          unlocked: { jobs: ["warrior", "archer"], abilities: [] },
          squad_jobs: ["warrior", "archer", "warrior"],
          start: [
            { squad: 1, job: "warrior" },
            { squad: 1, job: "archer" },
          ],
          abilities: [],
        },
      },
    ];
    for (const { name, setup } of fewer) {
      it(`every bot plays a ${name} run to the end without commands the setup cannot take`, () => {
        for (const kind of [...BOT_KINDS, ...GODDESS_KINDS, ...RAID_KINDS, ...PLACE_KINDS]) {
          for (const seed of [1, 2]) {
            const s = newSim({ seed, setup });
            const b = createRunBot(kind, setup, seed);
            b.useTerrain?.(s.terrainView());
            while (!s.over()) {
              s.step(b.act(s.view()));
            }
            const res = s.result();
            expect(res.end_tick, `${kind} seed ${seed}`).toBeGreaterThan(0);
            const bad = res.record.rejected.filter(
              (r) => r.reason === RejectReason.UnknownSquad || r.reason === RejectReason.SquadLimit,
            );
            expect(bad, `${kind} seed ${seed}`).toEqual([]);
          }
        }
      }, 60_000);
    }

    it("sends a full squad of one out only while another squad holds the guild (#143)", () => {
      const v = (squad_limit?: number): View =>
        ({ ...(squad_limit !== undefined ? { squad_limit } : {}) }) as View;
      expect(mayHeadOut(v(1), 1, 1, 90)).toBe(true);
      expect(mayHeadOut(v(1), 1, 1, 0)).toBe(false);
      expect(mayHeadOut(v(1), 0, 0, 90)).toBe(false);
      expect(mayHeadOut(v(1), 0, 1, 90)).toBe(false);
      // Two or more allowed, or no limit: two members as before, whoever holds the guild.
      for (const limit of [undefined, 2, 5]) {
        expect(mayHeadOut(v(limit), 1, 1, 90), String(limit)).toBe(false);
        expect(mayHeadOut(v(limit), 2, 2, 0), String(limit)).toBe(true);
        expect(mayHeadOut(v(limit), 2, 3, 90), String(limit)).toBe(false);
      }
    });

    it.each([
      ["one adventurer each", moreSquadsSetup(4), [1, 2, 3, 4, 5, 6, 7, 8]],
      ["two each (#144)", moreMembersSetup(2), [1, 2, 3, 4]],
      ["five each (#144)", moreMembersSetup(5), [1, 2, 3, 4]],
    ])(
      "keeps a squad at the guild, not only near it, with %s (#143)",
      (_, setup, seeds) => {
        let headOuts = 0;
        for (const seed of seeds) {
          const s = newSim({ seed, setup });
          const bot = createRunBot(BotKind.ApprenticeAll, setup, seed);
          while (!s.over()) {
            const v = s.view();
            const holds = (p: { x: number; y: number }): boolean =>
              Math.max(Math.abs(p.x - v.guild.x), Math.abs(p.y - v.guild.y)) <= 300;
            const cmds = bot.act(v);
            for (const c of cmds) {
              if (c.point === undefined || holds(c.point) || !holds(v.squads[c.squad - 1]!.point)) {
                continue;
              }
              // While no other squad has anyone, she is on her own.
              if (v.adventurers.every((a) => a.squad === c.squad)) {
                continue;
              }
              headOuts++;
              const guarded = v.adventurers.some(
                (a) => !a.downed && a.squad !== c.squad && holds(v.squads[a.squad - 1]!.point),
              );
              expect(guarded, `seed ${seed} tick ${v.tick} squad ${c.squad}`).toBe(true);
            }
            s.step(cmds);
          }
        }
        expect(headOuts).toBeGreaterThan(0);
      },
      60_000,
    );

    it("raids at unlock step 2, and alone only as the apprentice, close to the guild (#143, #133)", () => {
      const away = (kind: string, setup: Setup): number => {
        let n = 0;
        for (const seed of [1, 2, 3, 4, 5, 6]) {
          const s = newSim({ seed, setup });
          const bot = createRunBot(kind, setup, seed);
          let left = false;
          while (!s.over()) {
            const v = s.view();
            const cmds = bot.act(v);
            for (const c of cmds) {
              if (c.point !== undefined && (c.point.x !== v.guild.x || c.point.y !== v.guild.y)) {
                n++;
                // The first order leaves from the guild, so its distance can be read here.
                if (setup.squad_jobs.length === 1 && !left) {
                  left = true;
                  expect(dist(c.point, v.guild)).toBeLessThanOrEqual(
                    APPRENTICE_GODDESS.alone!.maxTravel,
                  );
                }
              }
            }
            s.step(cmds);
          }
        }
        return n;
      };
      for (const kind of [BotKind.Reactive, BotKind.SkilledMix]) {
        expect(away(kind, firstStateSetup()), kind).toBe(0);
        expect(away(kind, moreSquadsSetup(2)), kind).toBeGreaterThan(0);
      }
      expect(away(BotKind.ApprenticeAll, firstStateSetup())).toBeGreaterThan(0);
      expect(away(BotKind.ApprenticeAll, moreSquadsSetup(4))).toBeGreaterThan(0);
    }, 60_000);

    it("does not offer a recruit into a squad at the limit", () => {
      const setup: Setup = {
        ...firstStateSetup(),
        unlocked: { jobs: ["warrior", "archer"], abilities: [] },
        squad_jobs: ["warrior", "archer"],
        squad_limit: 1,
        start: [{ squad: 1, job: "warrior" }],
        tuning: { ...firstStateSetup().tuning, start_loot: 5000 },
      };
      const s = newSim({ seed: 4, setup });
      const v: View = s.view();
      // Squad 1 is full, so neither bot recruits into it; gather_mix may still
      // deploy squad 2 or upgrade, whichever is cheaper.
      const gm = createRunBot(BotKind.GatherMix, setup, 1).act(v);
      expect(gm.length).toBe(1);
      expect(gm[0]!.node === NodeName.Recruit && gm[0]!.squad === 1).toBe(false);
      const g = createRunBot(BotKind.Gather, setup, 1).act(v);
      expect(g).toEqual([{ tick: 0, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade }]);
    });
  });
});

describe("owned purchase candidates for mixed goddess evaluations (#405)", () => {
  it.each([BotKind.GatherMixGoddess, BotKind.SkilledMix])(
    "%s deploys the next person-controlled slot instead of discarding the unowned cheapest upgrade",
    (kind) => {
      const setup = moreSquadsSetup(4);
      const s = newSim({ seed: 1, setup });
      const v = s.view();
      const expected = { tick: v.tick, type: CommandType.Buy, squad: 2, node: NodeName.Deploy };
      expect(v.next_deploy_squad).toBe(2);
      expect(v.loot).toBeGreaterThanOrEqual(v.deploy_cost);
      expect(v.squads[0]!.upgrade_cost).toBeLessThan(v.deploy_cost);
      // The independent human strategy can buy the cheap squad-1 upgrade.
      // In these pairings that squad belongs to the goddess, not the person.
      expect(createRunBot(BotKind.GatherMix, setup, 1).act(v)).toEqual([
        { tick: v.tick, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade },
      ]);
      const cmds = createRunBot(kind, setup, 1).act(v);
      expect(cmds[0]).toEqual(expected);
      expect(cmds.slice(1).every((c) => c.squad === 1)).toBe(true);
      expect(createRunBot(kind, setup, 1).act(v)).toEqual(cmds);
      s.step(cmds);
      expect(s.view().squads[1]!.deployed).toBe(true);
      expect(s.view().next_deploy_squad).toBe(3);
      expect(s.result().record.rejected).toEqual([]);
      expect(s.result().record.loot_spent).toContainEqual({
        node: NodeName.Deploy,
        count: 1,
        loot_centi: v.deploy_cost * 100,
      });
    },
  );

  it("respects the public TP, command cap, and next-slot deployment offers for the owned squads", () => {
    const s = newSim({ seed: 1, setup: moreSquadsSetup(4) });
    const v = s.view();
    const buyer = createGatherMix([1]);
    const deploy = { tick: v.tick, type: CommandType.Buy, squad: 2, node: NodeName.Deploy };
    expect(buyer.act(v)).toEqual([deploy]);
    expect(buyer.act({ ...v, loot: v.deploy_cost - 1 })).toEqual([]);
    expect(buyer.act({ ...v, commands_used: v.command_cap })).toEqual([]);
    // The next slot is not ours either. We cannot skip over it to deploy 3.
    const laterBuyer = createGatherMix([1, 2]);
    expect(laterBuyer.act(v)).toEqual([]);
    s.step([deploy]);
    const next = s.view();
    expect(next.next_deploy_squad).toBe(3);
    expect(laterBuyer.act(next)).toEqual([
      { tick: next.tick, type: CommandType.Buy, squad: 3, node: NodeName.Deploy },
    ]);
  });

  it("keeps the existing cheapest and equal-member tie order among permitted upgrades and recruits", () => {
    const setup: Setup = {
      ...moreMembersSetup(2),
      squad_jobs: ["warrior", "warrior"],
      start: [
        { squad: 1, job: "warrior" },
        { squad: 2, job: "warrior" },
      ],
    };
    const v = newSim({ seed: 1, setup }).view();
    const restricted = createGatherMix([1]);
    expect(v.squads[0]!.upgrade_cost).toBe(v.squads[1]!.upgrade_cost);
    expect(createGatherMix().act(v)).toEqual([
      { tick: v.tick, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade },
    ]);
    expect(restricted.act(v)).toEqual([
      { tick: v.tick, type: CommandType.Buy, squad: 2, node: NodeName.Upgrade },
    ]);
    // Isolate the recruit offer by making upgrades unavailable in this public
    // View. Both squads have the same members, so the first permitted one wins.
    const recruits: View = {
      ...v,
      loot: Math.max(v.loot, v.recruit_cost),
      squads: v.squads.map((sq) => ({ ...sq, upgrade_cost: 0 })),
    };
    expect(createGatherMix().act(recruits)).toEqual([
      { tick: v.tick, type: CommandType.Buy, squad: 1, node: NodeName.Recruit },
    ]);
    expect(restricted.act(recruits)).toEqual([
      { tick: v.tick, type: CommandType.Buy, squad: 2, node: NodeName.Recruit },
    ]);
    expect(createGatherMix([1, 2]).act(recruits)).toEqual([]);
  });

  it.each([BotKind.GatherMixGoddess, BotKind.SkilledMix])(
    "%s gives the same command sequence on the same public Views and bot seed",
    (kind) => {
      const setup = moreSquadsSetup(4);
      const s = newSim({ seed: 1, setup });
      const a = createRunBot(kind, setup, 9);
      const b = createRunBot(kind, setup, 9);
      a.useTerrain?.(s.terrainView());
      b.useTerrain?.(s.terrainView());
      for (let i = 0; i < 300 && !s.over(); i++) {
        const v = s.view();
        const cmds = a.act(v);
        expect(b.act(v)).toEqual(cmds);
        s.step(cmds);
      }
    },
  );
});

describe("raid estimates use each job's speed (#125)", () => {
  it("reads job speeds from the content table and takes a squad's slowest", async () => {
    const { jobSpeed, slowest } = await import("../src/reactive.js");
    const { defaultContent } = await import("@g-iolite/core");
    for (const j of defaultContent().jobs) {
      expect(jobSpeed(j.name), j.name).toBe(j.speed);
    }
    expect(jobSpeed("no_such_job")).toBe(14);
    let s = 0;
    for (const job of ["archer", "warrior", "mage"]) {
      s = slowest(s, job);
    }
    expect(s).toBe(jobSpeed("mage"));
  });
});

describe("bots read walking distance on the terrain (#151, prototype-spec §3.5)", () => {
  // A terrain where every cell walks to the guild in `walk`, nothing is in plain sight.
  function terrainOf(walk: (c: number) => number): TerrainView {
    const size = TERRAIN_SIZE;
    const w = new Int32Array(size * size);
    for (let c = 0; c < w.length; c++) w[c] = walk(c);
    return {
      cell: TERRAIN_CELL,
      size,
      origin: TERRAIN_ORIGIN,
      slow_percent: 50,
      cells: new Uint8Array(size * size),
      mountain: new Uint8Array(size * size),
      play: { min_x: -12000, max_x: 12000, min_y: -12000, max_y: 12000 },
      route: new Int16Array(size * size).fill(-1),
      direct: new Uint8Array(size * size),
      walk: w,
    };
  }
  function cell(p: { x: number; y: number }): number {
    const cx = Math.trunc((p.x - TERRAIN_ORIGIN) / TERRAIN_CELL);
    const cy = Math.trunc((p.y - TERRAIN_ORIGIN) / TERRAIN_CELL);
    return cy * TERRAIN_SIZE + cx;
  }

  it("picks the nest that is nearer on foot, not in a straight line", async () => {
    const { bestTarget, travel } = await import("../src/reactive.js");
    const v0 = newSim({ seed: 1 }).view();
    // Only the ring nests, which share one HP, so walking distance decides.
    const ring = v0.nests.filter((n) => !n.small && n.open);
    const v: View = { ...v0, nests: ring };
    expect(ring.length).toBeGreaterThanOrEqual(2);
    const from = v.guild;
    const d = (p: { x: number; y: number }): number => Math.hypot(p.x - from.x, p.y - from.y);
    ring.sort((a, b) => d(a.pos) - d(b.pos));
    const near = ring[0]!;
    const far = ring[1]!;
    const flat = bestTarget(v, from, 40, 100_000, 60, true, 14);
    expect(flat.nest).toBe(near.id);
    // Blocked ground in front of the near nest: its walk is three times the far one's.
    const t = terrainOf((c) => (c === cell(near.pos) ? Math.trunc(d(far.pos) * 3) : 0));
    expect(travel(v, t, from, near.pos)).toBeGreaterThan(travel(v, t, from, far.pos));
    const withTerrain = bestTarget(v, from, 40, 100_000, 60, true, 14, t);
    expect(withTerrain.nest).not.toBe(near.id);
  });

  it("measures straight from a point in blocked ground", async () => {
    const { travel } = await import("../src/reactive.js");
    const { walkToGuild } = await import("@g-iolite/core");
    const s = newSim({ seed: 2 });
    const v = s.view();
    const t = s.terrainView();
    let c = 0;
    while (t.cells[c] !== 2) c++;
    const p = {
      x: t.origin + (c % t.size) * t.cell + t.cell / 2,
      y: t.origin + Math.trunc(c / t.size) * t.cell + t.cell / 2,
    };
    expect(walkToGuild(t, v.guild, p)).toBe(
      Math.trunc(Math.hypot(p.x - v.guild.x, p.y - v.guild.y)),
    );
    const n = v.nests[0]!;
    expect(travel(v, t, p, n.pos)).toBeLessThan(1_000_000);
  });

  it("hands the terrain to the person and every goddess of a pairing", () => {
    const seen: number[] = [];
    const mk = (id: number): Bot => ({
      act: () => [],
      useTerrain: () => {
        seen.push(id);
      },
    });
    const b = withGoddesses(mk(0), [
      { bot: mk(1), squad: 1 },
      { bot: mk(2), squad: 2 },
    ]);
    b.useTerrain!(newSim({ seed: 1 }).terrainView());
    expect(seen).toEqual([0, 1, 2]);
  });
});

describe("hold_roads (#304)", () => {
  const isMove = (c: Command): boolean => c.type !== CommandType.Buy;

  it("is gather_mix with one squad", () => {
    const setup = firstStateSetup();
    const hashOf = (kind: BotKindValue): string => {
      const s = newSim({ seed: 3, setup });
      const bot = createRunBot(kind, setup, 1);
      bot.useTerrain!(s.terrainView());
      while (!s.over()) {
        s.step(bot.act(s.view()));
      }
      return s.result().hash;
    };
    const mix = newSim({ seed: 3, setup });
    const bot = createRunBot(BotKind.GatherMix, setup, 1);
    while (!mix.over()) {
      mix.step(bot.act(mix.view()));
    }
    expect(hashOf(BotKind.HoldRoads)).toBe(mix.result().hash);
  });

  it.each([
    ["terrain", {}],
    ["a flat map", { terrain_land_count: 0 }],
  ])(
    "leaves squad 1 home and moves the others only when the open nests change, on %s",
    (_, tuning) => {
      const base = moreSquadsSetup(3);
      const setup: Setup = { ...base, tuning: { ...base.tuning, ...tuning } };
      let held = 0;
      for (const seed of [1, 2, 3]) {
        const s = newSim({ seed, setup });
        const t = s.terrainView();
        const bot = createRunBot(BotKind.HoldRoads, setup, 1);
        const buyer = createRunBot(BotKind.GatherMix, setup, 1);
        bot.useTerrain!(t);
        let nests = "";
        let changes = 0;
        const moved = [0, 0, 0];
        while (!s.over()) {
          const v = s.view();
          const cmds = bot.act(v);
          // The same purchases as gather_mix, one squad at home, the others in the band.
          expect(cmds.filter((c) => !isMove(c))).toEqual(buyer.act(v));
          const open = v.nests
            .filter((n) => n.open)
            .map((n) => n.id)
            .join();
          if (open !== nests) {
            nests = open;
            changes++;
          }
          for (const c of cmds.filter(isMove)) {
            moved[c.squad - 1]!++;
            if (c.point!.x === v.guild.x && c.point!.y === v.guild.y) {
              continue;
            }
            held++;
            const walk = walkToGuild(t, v.guild, c.point!);
            expect(walk).toBeGreaterThanOrEqual(900);
            expect(walk).toBeLessThanOrEqual(1900);
          }
          s.step(cmds);
        }
        expect(moved[0]).toBe(0);
        expect(Math.max(...moved)).toBeLessThanOrEqual(changes);
      }
      expect(held).toBeGreaterThan(0);
    },
    60_000,
  );

  it("picks the place that most roads pass", () => {
    const p = (x: number, y: number) => ({ x, y });
    const a = [p(0, 1900), p(0, 1500), p(0, 1000)];
    const b = [p(900, 1500), p(100, 1000)];
    const c = [p(-1900, 0), p(-1000, 0)];
    expect(busiestPlace([a, b, c])).toEqual(p(0, 1000));
    expect(busiestPlace([c, [], []])).toEqual(p(-1900, 0));
    expect(busiestPlace([[], []])).toBeUndefined();
  });

  it("gives each squad a place on roads that no other squad holds, while there are any", () => {
    const p = (x: number, y: number) => ({ x, y });
    const a = [p(0, 1900), p(0, 1500), p(0, 1000)];
    const b = [p(900, 1500), p(100, 1000)];
    const c = [p(-1900, 0), p(-1000, 0)];
    expect(placesToHold([a, b, c], 1)).toEqual([p(0, 1000)]);
    expect(placesToHold([a, b, c], 3)).toEqual([p(0, 1000), p(-1900, 0)]);
    expect(placesToHold([[], []], 3)).toEqual([]);
  });
});
