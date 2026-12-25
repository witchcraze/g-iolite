import { describe, expect, it } from "vitest";
import {
  CommandType,
  MAX_SQUADS,
  NORMAL_MAX_SQUADS,
  NodeName,
  RejectReason,
  TICKS_PER_SECOND,
  createViewBuffer,
  defaultSetup,
  firstStateSetup,
  MEMBER_LIMITS,
  moreMembersSetup,
  moreSquadsSetup,
  newSim,
  runSim,
  squadCount,
  validateSetup,
  type Command,
  type Setup,
} from "../src/index.js";

// Squad count and per-squad limit in the run setup (#121).

function twoSquads(): Setup {
  return {
    unlocked: { jobs: ["warrior", "archer"], abilities: [] },
    squad_jobs: ["warrior", "archer"],
    squad_limit: 2,
    start: [
      { squad: 1, job: "warrior" },
      { squad: 2, job: "archer" },
    ],
    abilities: [],
  };
}

describe("squad count and per-squad limit in the setup (#121)", () => {
  it("accepts 1 to MAX_SQUADS squads and the first state", () => {
    expect(MAX_SQUADS).toBe(20);
    expect(NORMAL_MAX_SQUADS).toBe(4);
    expect(validateSetup(firstStateSetup())).toEqual([]);
    expect(squadCount(firstStateSetup())).toBe(1);
    // Jobs open at unlock step 4, so the first state has the warrior only (§4.4, #120).
    expect(firstStateSetup().unlocked.jobs).toEqual(["warrior"]);
    expect(firstStateSetup().squad_jobs).toEqual(["warrior"]);
    expect(squadCount(defaultSetup())).toBe(4);
    expect(validateSetup(twoSquads())).toEqual([]);
    const three: Setup = { ...twoSquads(), squad_jobs: ["warrior", "archer", "warrior"] };
    expect(validateSetup(three)).toEqual([]);
  });

  it("opens only the squads at unlock step 2, one more per setup, with its own values (§4.4, #143, #134)", () => {
    for (const n of [2, 3, 4]) {
      const st = moreSquadsSetup(n);
      expect(validateSetup(st), String(n)).toEqual([]);
      expect(squadCount(st)).toBe(n);
      const first = firstStateSetup();
      // Three values of its own (#134, #135, #313); the rest is the first state's.
      const upgrade_cost_growth_percent = [20, 19, 17][n - 2]!;
      expect({ ...st, squad_jobs: ["warrior"] }).toEqual({
        ...first,
        tuning: {
          ...first.tuning,
          start_loot: 300,
          spawn_per_window: 12_000,
          upgrade_cost_growth_percent,
        },
      });
      expect(st.squad_jobs.every((j) => j === "warrior")).toBe(true);
      const a = runSim({ seed: 21, setup: st });
      expect(runSim({ seed: 21, setup: st })).toEqual(a);
    }
    for (const bad of [0, 1, 5, 2.5, NaN]) {
      expect(() => moreSquadsSetup(bad), String(bad)).toThrow(RangeError);
    }
  });

  describe("squad limits and Hikui at unlock step 3 (§5.2.5, #144)", () => {
    // The guild cannot fall here, so three Hikui come in every run.
    const kindsOf = (setup: Setup): string[] => {
      const seen = new Set<string>();
      for (let seed = 1; seed <= 8; seed++) {
        const tuning = { ...setup.tuning, guild_durability: 1_000_000 };
        const s = newSim({ seed, setup: { ...setup, tuning } });
        // Nobody fights, so a Hikui stays: a look each second misses none.
        while (s.view().apexes.length < 3 && !s.over()) {
          for (let k = 0; k < TICKS_PER_SECOND && !s.over(); k++) {
            s.step([]);
          }
        }
        s.view().apexes.forEach((a) => seen.add(a.kind));
      }
      return [...seen].sort();
    };

    // Keep the eight-seed comparison for each setup, but run each setup as
    // an independent test instead of counting all 40 simulations against a
    // single test's timeout (#349).
    it("keeps fortress only at unlock step 2", () => {
      expect(kindsOf(moreSquadsSetup(4))).toEqual(["fortress"]);
    });

    it.each(MEMBER_LIMITS)(
      "raises the squad limit to %i and brings every kind of Hikui",
      (limit) => {
        const four = moreSquadsSetup(4);
        const st = moreMembersSetup(limit);
        expect(validateSetup(st), String(limit)).toEqual([]);
        expect(st).toEqual({
          ...four,
          squad_limit: limit,
          apex_kinds: ["fortress", "heavy", "boss"],
          tuning: { ...four.tuning, upgrade_member_cost_percent: limit === 5 ? 18 : 25 },
        });
        expect(kindsOf(st), String(limit)).toEqual(["boss", "fortress", "heavy"]);
      },
    );

    it("rejects invalid member limits", () => {
      for (const bad of [0, 1, 6, 2.5, NaN]) {
        expect(() => moreMembersSetup(bad), String(bad)).toThrow(RangeError);
      }
    });
  });

  it("rejects a squad count outside 1..MAX_SQUADS", () => {
    const none: Setup = { ...firstStateSetup(), squad_jobs: [] };
    expect(validateSetup(none).join("\n")).toMatch(/squad_jobs has 0 entries, want 1 to 20/);
    const tooMany: Setup = {
      ...defaultSetup(),
      squad_jobs: Array.from({ length: MAX_SQUADS + 1 }, () => "warrior"),
    };
    expect(validateSetup(tooMany).join("\n")).toMatch(/squad_jobs has 21 entries, want 1 to 20/);
  });

  it("rejects a squad_limit that is not an integer from 1 to the party limit", () => {
    for (const bad of [0, -1, 1.5, 41, Number.NaN]) {
      const st: Setup = { ...defaultSetup(), squad_limit: bad };
      expect(validateSetup(st).join("\n"), String(bad)).toMatch(/squad_limit is .*want an integer/);
    }
    expect(validateSetup({ ...defaultSetup(), squad_limit: 40 })).toEqual([]);
  });

  it("rejects starting members in a squad the setup lacks or over the limit", () => {
    const outside: Setup = { ...firstStateSetup(), start: [{ squad: 2, job: "warrior" }] };
    expect(validateSetup(outside).join("\n")).toMatch(/starting member 0: squad 2/);
    const crowded: Setup = {
      ...firstStateSetup(),
      start: [
        { squad: 1, job: "warrior" },
        { squad: 1, job: "warrior" },
      ],
    };
    expect(validateSetup(crowded).join("\n")).toMatch(
      /squad 1 starts with 2 adventurers, over squad_limit 1/,
    );
  });

  it("shows only the setup's squads and its squad_limit in the View", () => {
    const s = newSim({ seed: 1, setup: firstStateSetup() });
    const v = s.view();
    expect(v.squads.length).toBe(1);
    expect(v.squads[0]!.job).toBe("warrior");
    expect(v.squads[0]!.members).toBe(1);
    expect(v.squad_limit).toBe(1);
    expect(v.adventurers.length).toBe(1);

    const d = newSim({ seed: 1 }).view();
    expect(d.squads.length).toBe(4);
    expect("squad_limit" in d).toBe(false);
  });

  it("viewInto resizes a buffer reused across setups with other squad counts", () => {
    const buf = createViewBuffer();
    const four = newSim({ seed: 3 });
    expect(four.viewInto(buf)).toEqual(four.view());
    const one = newSim({ seed: 3, setup: firstStateSetup() });
    const got = one.viewInto(buf);
    expect(got.squads.length).toBe(1);
    expect(got).toEqual(one.view());
    const back = newSim({ seed: 3, setup: twoSquads() });
    expect(back.viewInto(buf)).toEqual(back.view());
    expect(four.viewInto(buf)).toEqual(four.view());
  });

  it("drops commands to a squad the setup lacks, with a reason and no state change", () => {
    const setup = firstStateSetup();
    const a = newSim({ seed: 5, setup });
    const b = newSim({ seed: 5, setup });
    const cmds: Command[] = [
      { tick: 0, type: CommandType.Move, squad: 2, point: { x: 100, y: 100 } },
      { tick: 0, type: CommandType.Buy, squad: 2, node: NodeName.Upgrade },
      { tick: 0, type: CommandType.Buy, squad: 4, node: NodeName.Recruit },
    ];
    a.step(cmds);
    b.step([]);
    expect(a.view()).toEqual(b.view());
    const rej = a.result().record.rejected;
    expect(rej.map((r) => r.reason)).toEqual([
      RejectReason.UnknownSquad,
      RejectReason.UnknownSquad,
      RejectReason.UnknownSquad,
    ]);
    expect(a.view().commands_used).toBe(0);
  });

  it("drops the removed in-run job change as an unknown node, with no state change (#267)", () => {
    const setup: Setup = { ...defaultSetup(), tuning: { start_loot: 1000 } };
    const a = newSim({ seed: 6, setup });
    const b = newSim({ seed: 6, setup });
    // An old log may still carry the job to change to.
    const old = { tick: 0, type: CommandType.Buy, squad: 1, node: "job_change", job: "mage" };
    a.step([old]);
    b.step([]);
    expect(a.view()).toEqual(b.view());
    expect(a.result().record.rejected.map((r) => r.reason)).toEqual([RejectReason.UnknownNode]);
  });

  it("gives a recruit or deployed member the job of the squad it joins (§4.2)", () => {
    const setup: Setup = {
      ...defaultSetup(),
      squad_jobs: ["priest", "mage", "archer", "warrior"],
      tuning: { start_loot: 1000 },
    };
    const s = newSim({ seed: 6, setup });
    const started = s.view().adventurers.length;
    s.step(
      [1, 2, 3, 4].map((squad) => ({
        tick: 0,
        type: CommandType.Buy,
        squad,
        node: squad === 1 ? NodeName.Recruit : NodeName.Deploy,
      })),
    );
    expect(
      s
        .view()
        .adventurers.slice(started)
        .map((a) => a.job),
    ).toEqual(["priest", "mage", "archer", "warrior"]);
  });

  it("drops a recruit into a squad at squad_limit, with a reason and no state change", () => {
    const setup: Setup = {
      ...firstStateSetup(),
      tuning: { ...firstStateSetup().tuning, start_loot: 1000 },
    };
    const a = newSim({ seed: 9, setup });
    const b = newSim({ seed: 9, setup });
    a.step([{ tick: 0, type: CommandType.Buy, squad: 1, node: NodeName.Recruit }]);
    b.step([]);
    expect(a.view()).toEqual(b.view());
    expect(a.view().adventurers.length).toBe(1);
    expect(a.result().record.rejected.map((r) => r.reason)).toEqual([RejectReason.SquadLimit]);
    expect(RejectReason.SquadLimit).toBe("squad_limit");
  });

  it("recruits up to squad_limit in each squad and no further", () => {
    const setup: Setup = { ...twoSquads(), tuning: { start_loot: 5000 } };
    const s = newSim({ seed: 2, setup });
    const buy = (squad: number): Command => ({
      tick: s.tick(),
      type: CommandType.Buy,
      squad,
      node: NodeName.Recruit,
    });
    s.step([buy(1), buy(2)]);
    expect(s.view().squads.map((q) => q.members)).toEqual([2, 2]);
    s.step([buy(1), buy(2)]);
    expect(s.view().squads.map((q) => q.members)).toEqual([2, 2]);
    expect(s.result().record.rejected.map((r) => r.reason)).toEqual([
      RejectReason.SquadLimit,
      RejectReason.SquadLimit,
    ]);
  });

  it("never charges an upgrade for more members than squad_limit lets a squad hold (#194)", () => {
    const party = (squads: number[], squad_limit?: number): Setup => ({
      unlocked: { jobs: ["warrior"], abilities: [] },
      squad_jobs: ["warrior", "warrior", "warrior", "warrior"],
      ...(squad_limit !== undefined ? { squad_limit } : {}),
      start: squads.map((squad) => ({ squad, job: "warrior" })),
      abilities: [],
      tuning: { start_loot: 1000 },
    });
    const costs = (st: Setup): number[] =>
      newSim({ seed: 1, setup: st })
        .view()
        .squads.map((q) => q.upgrade_cost);
    // Four squads of one: half the party is two, so without a limit each pays for two (#51).
    const ones = [1, 2, 3, 4];
    expect(costs(party(ones))).toEqual([4, 4, 4, 4]);
    expect(costs(party(ones, 2))).toEqual([4, 4, 4, 4]);
    expect(costs(party(ones, 1))).toEqual([2, 2, 2, 2]);
    // Five adventurers: half is three, cut to a limit of two.
    const five = [1, 1, 2, 3, 4];
    expect(costs(party(five))).toEqual([6, 6, 6, 6]);
    expect(costs(party(five, 2))).toEqual([4, 4, 4, 4]);

    // The price taken is the price shown.
    const s = newSim({ seed: 1, setup: party(ones, 1) });
    const before = s.view().loot;
    s.step([{ tick: 0, type: CommandType.Buy, squad: 3, node: NodeName.Upgrade }]);
    expect(before - s.view().loot).toBe(2);
    expect(s.view().squads.map((q) => q.upgrade_cost)).toEqual([2, 2, 6, 2]);
  });

  it("records the squad count and limit in the replay and the hash", () => {
    const setup = firstStateSetup();
    const s = newSim({ seed: 11, setup });
    while (!s.over()) {
      s.step([]);
    }
    const rep = s.replay();
    expect(rep.setup.squad_jobs).toEqual(["warrior"]);
    expect(rep.setup.squad_limit).toBe(1);
    const again = runSim({ seed: rep.seed, setup: rep.setup }, rep.commands);
    expect(again.hash).toBe(rep.hash);
    expect(again).toEqual(s.result());

    // The same run without the limit (never reached: no commands) hashes differently.
    const noLimit: Setup = { ...setup };
    delete (noLimit as { squad_limit?: number }).squad_limit;
    expect(runSim({ seed: 11, setup: noLimit }).hash).not.toBe(again.hash);

    // So does a two-squad setup whose second squad stays empty, against one squad.
    const one: Setup = {
      unlocked: { jobs: ["warrior"], abilities: [] },
      squad_jobs: ["warrior"],
      start: [{ squad: 1, job: "warrior" }],
      abilities: [],
    };
    const two: Setup = { ...one, squad_jobs: ["warrior", "warrior"] };
    expect(runSim({ seed: 11, setup: one }).hash).not.toBe(runSim({ seed: 11, setup: two }).hash);
  });

  it("is deterministic for the first state", () => {
    const a = runSim({ seed: 21, setup: firstStateSetup() });
    const b = runSim({ seed: 21, setup: firstStateSetup() });
    expect(a).toEqual(b);
  });
});
