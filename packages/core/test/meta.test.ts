import { describe, expect, it } from "vitest";
import {
  JobTier,
  defaultContent,
  defaultSetup,
  firstStateSetup,
  MEMBER_LIMITS,
  moreMembersSetup,
  moreSquadsSetup,
  resolveTuning,
  runSim,
  validateSetup,
} from "../src/index.js";
import {
  MetaReason,
  applyRunResult,
  checkChart as historicalCheckChart,
  checkProfile as historicalCheckProfile,
  legacyChartV5 as defaultChart,
  isAvailable,
  newProfile,
  openItem as historicalOpenItem,
  openRange as historicalOpenRange,
  planRun,
  setupUpTo,
  stage4JobSetup,
  starsForRun,
  type Chart,
  type ChartItem,
  type Formation,
  type MetaReasonValue,
  type MetaResult,
  type Profile,
  type RunPlan,
} from "../src/meta/index.js";

const checkChart = (chart: Parameters<typeof historicalCheckChart>[0]) =>
  historicalCheckChart(chart, true);
const checkProfile = (
  profile: Parameters<typeof historicalCheckProfile>[0],
  chart = defaultChart(),
) => historicalCheckProfile(profile, chart);
const openItem = (
  profile: Parameters<typeof historicalOpenItem>[0],
  id: string,
  chart = defaultChart(),
) => historicalOpenItem(profile, id, chart);
const openRange = (profile: Parameters<typeof historicalOpenRange>[0], chart = defaultChart()) =>
  historicalOpenRange(profile, chart);

// The unlock chart and the way from a profile to a run setup (#167).

const LAST_OPEN_STAGE = 5;

/** The profile that has opened everything available up to a stage. */
function upToStage(stage: number): Profile {
  return {
    stars: 0,
    opened: defaultChart()
      .filter((i) => i.stage <= stage && isAvailable(i))
      .map((i) => i.id),
  };
}

const ONE_WARRIOR: Formation = { squad_jobs: ["warrior"], abilities: [], goddess_squads: [1] };

function value<T>(r: MetaResult<T>): T {
  if (!r.ok) {
    throw new Error(JSON.stringify(r.errors));
  }
  return r.value;
}

function reasons(r: MetaResult<unknown>): MetaReasonValue[] {
  return r.ok ? [] : r.errors.map((e) => e.reason);
}

/** The default chart with one item changed. */
function withItem(id: string, change: Partial<ChartItem>): Chart {
  return defaultChart().map((i) => (i.id === id ? { ...i, ...change } : i));
}

describe("unlock chart checks (#167)", () => {
  it("passes on the default chart", () => {
    expect(checkChart(defaultChart())).toEqual([]);
  });

  it("opens the stages in the order of prototype-spec §4.4", () => {
    const kinds: string[] = [];
    for (const i of defaultChart()) {
      const k = `${i.stage} ${i.effect.kind}`;
      if (!kinds.includes(k)) {
        kinds.push(k);
      }
    }
    expect(kinds).toEqual([
      "2 squads",
      "3 squad_limit",
      "3 tuning",
      "4 job",
      "5 ability",
      "5 lineage_ability_slots",
      "5 ability_slots",
      "6 job_level",
      "6 ability_level",
      "6 ultimate_level",
      "7 goddess_rank",
      "7 goddess_level",
      "7 goddess",
    ]);
  });

  // The first state is still 【仮】 (#122). If one of its values reaches or passes
  // a step here, a player would pay for nothing, or for less than before.
  it("makes the next run better with every item, starting from the first state", () => {
    const amounts = (opened: readonly string[]): number[] => {
      const r = value(openRange({ stars: 0, opened }));
      const { start_loot, loot_per_tick } = resolveTuning(r.tuning).tuning;
      return [
        r.squads,
        r.squadLimit,
        r.jobs.length,
        r.abilities.length,
        start_loot,
        loot_per_tick,
        Object.values(r.abilitySlots).reduce((sum, cap) => sum + cap, 0),
        Object.values(r.jobLevels).reduce((sum, n) => sum + n, 0),
        Object.values(r.abilityLevels).reduce((sum, n) => sum + n, 0),
        Object.values(r.ultimateLevels).reduce((sum, n) => sum + n, 0),
        r.goddessRank,
        r.goddesses.length,
        r.goddesses.reduce((sum, g) => sum + g.capacity + g.reaction, 0),
      ];
    };
    const opened: string[] = [];
    for (const i of defaultChart().filter(isAvailable)) {
      const before = amounts(opened);
      opened.push(i.id);
      const after = amounts(opened);
      expect(
        after.every((x, n) => x >= before[n]!),
        i.id,
      ).toBe(true);
      expect(
        after.some((x, n) => x > before[n]!),
        i.id,
      ).toBe(true);
    }
  });

  const bad: readonly (readonly [string, Chart, RegExp])[] = [
    [
      "a requirement that does not exist",
      withItem("squads_3", { requires: ["squads_x"] }),
      /item "squads_3": requires "squads_x", which does not exist/,
    ],
    [
      "a cycle",
      withItem("squads_2", { requires: ["squads_4"] }),
      /item "squads_2": requires itself \(cycle\)/,
    ],
    [
      "an item that requires itself",
      withItem("squads_2", { requires: ["squads_2"] }),
      /item "squads_2": requires itself \(cycle\)/,
    ],
    ["a price of 0", withItem("squads_2", { price: 0 }), /item "squads_2": price 0/],
    [
      "a price not above the item before it",
      withItem("squads_3", { price: 3 }),
      /item "squads_3": price 3 is not above 3/,
    ],
    ["a negative price", withItem("squads_2", { price: -5 }), /item "squads_2": price -5/],
    ["a fractional price", withItem("squads_2", { price: 1.5 }), /item "squads_2": price 1.5/],
    ["a repeated id", [...defaultChart(), defaultChart()[0]!], /item "squads_2": repeated id/],
    [
      "an unknown job",
      withItem("job_mage", { effect: { kind: "job", job: "ninja" } }),
      /item "job_mage": unknown job "ninja"/,
    ],
    [
      "an unknown ability",
      withItem("ability_pin", { effect: { kind: "ability", ability: "fly" } }),
      /item "ability_pin": unknown ability "fly"/,
    ],
    [
      "a skipped stage",
      withItem("job_mage", { requires: ["squads_4"] }),
      /item "job_mage": requires no item of stage 3/,
    ],
    [
      "an ability requiring another job's ability",
      withItem("ability_pin", { requires: ["ability_brace"] }),
      /item "ability_pin": requires ability "brace" of another job/,
    ],
    [
      "an ability requiring another job",
      withItem("ability_snipe", { requires: ["job_mage"] }),
      /item "ability_snipe": does not require job "archer"/,
    ],
    [
      "a starter-job ability without a stage 3 squad_limit requirement",
      withItem("ability_brace", { requires: ["squads_4"] }),
      /item "ability_brace": requires no stage 3 squad_limit item/,
    ],
    [
      "an ability level not requiring its own ability",
      withItem("ability_level_snipe_1", { requires: ["ability_fireball"] }),
      /item "ability_level_snipe_1": does not require ability "snipe"/,
    ],
    [
      "a job level missing the independent common gate",
      withItem("job_level_archer_1", { requires: ["ability_snipe"] }),
      /item "job_level_archer_1": invalid growth gate, identity or progression dependency/,
    ],
    [
      "a requirement of a later stage",
      withItem("squad_limit_up_3", { stage: 4 }),
      /item "squad_limit_up_4": requires an item of a later stage/,
    ],
    [
      "an open item behind one that is not available yet",
      withItem("ability_pin", { stage: 6, requires: ["ability_slots_2"] }),
      /item "ability_pin": requires an item that is not available yet/,
    ],
    [
      "two items that open the same job",
      withItem("job_mage", { effect: { kind: "job", job: "archer" } }),
      /item "job_mage": opens the same thing as "job_archer"/,
    ],
    [
      "a step that does not go further",
      withItem("squads_4", { effect: { kind: "squads", count: 3 } }),
      /item "squads_4": does not raise squads above "squads_3"/,
    ],
    [
      "steps of one line that do not follow each other",
      withItem("income_up_2", { requires: ["squads_4"] }),
      /item "income_up_2": sets tuning loot_per_tick like "income_up_1" but does not require it/,
    ],
    [
      "more squads than the core takes",
      withItem("squads_4", { effect: { kind: "squads", count: 5 } }),
      /item "squads_4": .*squad_jobs has 5 entries/,
    ],
    [
      "a tuning value the core refuses",
      withItem("income_up_2", { effect: { kind: "tuning", key: "loot_per_tick", value: -1 } }),
      /item "income_up_2": .*loot_per_tick/,
    ],
  ];
  for (const [name, chart, want] of bad) {
    it(`rejects ${name}`, () => {
      expect(checkChart(chart).join("\n")).toMatch(want);
    });
  }
});

describe("profile (#167)", () => {
  it("opens an item for its price without changing the given profile", () => {
    const price = defaultChart()[0]!.price;
    const p: Profile = { stars: price + 15, opened: [] };
    const next = value(openItem(p, "squads_2"));
    expect(next).toEqual({ stars: 15, opened: ["squads_2"] });
    expect(p).toEqual({ stars: price + 15, opened: [] });
  });

  it("refuses with a reason and gives no profile", () => {
    const rich: Profile = { stars: 1000, opened: ["squads_2"] };
    expect(reasons(openItem(rich, "squads_9"))).toEqual([MetaReason.UnknownItem]);
    expect(reasons(openItem(rich, "squads_2"))).toEqual([MetaReason.AlreadyOpen]);
    expect(reasons(openItem(rich, "squads_4"))).toEqual([MetaReason.MissingRequirement]);
    const price = defaultChart()[0]!.price;
    expect(reasons(openItem({ stars: price - 1, opened: [] }, "squads_2"))).toEqual([
      MetaReason.NotEnoughStars,
    ]);
    expect(reasons(openItem({ stars: 5, opened: ["squads_3"] }, "squads_2"))).toEqual([
      MetaReason.BadProfile,
    ]);
  });

  it("does not sell items whose content is undecided, even with everything before them", () => {
    const all: Profile = { ...upToStage(LAST_OPEN_STAGE), stars: 1_000_000 };
    const waiting = defaultChart().filter((i) => !isAvailable(i));
    expect(waiting.length).toBeGreaterThan(0);
    for (const i of waiting) {
      expect(reasons(openItem(all, i.id)), i.id).toEqual([MetaReason.NotAvailable]);
      expect(checkProfile({ stars: 0, opened: [...all.opened, i.id] }).length).toBeGreaterThan(0);
    }
  });

  it("opens all three jobs and warrior's first ability at 3 adventurers per squad (#316)", () => {
    const trunk: Profile = {
      stars: 20_000,
      opened: ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"],
    };
    for (const id of ["job_archer", "job_mage", "job_priest", "ability_brace"]) {
      const next = value(openItem(trunk, id));
      expect(next.opened, id).toContain(id);
    }
    expect(reasons(openItem(trunk, "ability_charge"))).toEqual([MetaReason.MissingRequirement]);
    expect(reasons(openItem(trunk, "ability_snipe"))).toEqual([MetaReason.MissingRequirement]);
  });

  it("opens only the opened job's abilities and refuses other jobs' abilities (#316)", () => {
    const trunk: Profile = {
      stars: 20_000,
      opened: ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"],
    };
    const withArcher = value(openItem(trunk, "job_archer"));
    const withSnipe = value(openItem(withArcher, "ability_snipe"));
    expect(reasons(openItem(withSnipe, "ability_pin"))).toEqual([MetaReason.MissingRequirement]);
    const ranger = value(openItem(withSnipe, "job_ranger"));
    expect(value(openItem(ranger, "ability_pin")).opened).toContain("ability_pin");
    expect(reasons(openItem(ranger, "ability_high_ground"))).toEqual([
      MetaReason.MissingRequirement,
    ]);
    const bowmaster = value(openItem(ranger, "job_bowmaster"));
    expect(value(openItem(bowmaster, "ability_high_ground")).opened).toContain(
      "ability_high_ground",
    );
    for (const locked of [
      "ability_fireball",
      "ability_blessing",
      "ability_burst",
      "ability_heal",
    ]) {
      expect(reasons(openItem(withSnipe, locked)), locked).toEqual([MetaReason.MissingRequirement]);
    }
  });

  it("gives the same profile and run plan whatever order branches are opened in (#316)", () => {
    const start: Profile = {
      stars: 20_000,
      opened: ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"],
    };
    const open = (ids: string[]): Profile => ids.reduce((p, id) => value(openItem(p, id)), start);
    const a = open([
      "job_mage",
      "ability_fireball",
      "ability_brace",
      "job_archer",
      "ability_snipe",
    ]);
    const b = open([
      "ability_brace",
      "job_archer",
      "ability_snipe",
      "job_mage",
      "ability_fireball",
    ]);
    expect(a).toEqual(b);
    const formation: Formation = {
      squad_jobs: ["warrior", "archer", "mage", "warrior"],
      abilities: [
        { job: "archer", ability: "snipe" },
        { job: "mage", ability: "fireball" },
      ],
      goddess_squads: [1],
    };
    expect(value(planRun(a, formation))).toEqual(value(planRun(b, formation)));
  });

  it("can open every available item one by one from a new profile", () => {
    const items = defaultChart().filter(isAvailable);
    let p: Profile = { ...newProfile(), stars: items.reduce((sum, i) => sum + i.price, 0) };
    for (const i of items) {
      p = value(openItem(p, i.id));
    }
    expect(p).toEqual(upToStage(7));
  });

  it("reports damaged data instead of throwing", () => {
    for (const damaged of [
      null,
      undefined,
      "x",
      {},
      { stars: -1, opened: [] },
      { stars: 1.5, opened: [] },
      { stars: "3", opened: [] },
      { stars: 0, opened: "squads_2" },
      { stars: 0, opened: [null] },
      { stars: 0, opened: ["squads_2", "squads_2"] },
      { stars: 0, opened: ["squads_3"] },
    ]) {
      const errs = checkProfile(damaged);
      expect(errs.length, JSON.stringify(damaged)).toBeGreaterThan(0);
      expect(errs.every((e) => e.reason === MetaReason.BadProfile)).toBe(true);
    }
    expect(checkProfile(newProfile())).toEqual([]);
  });

  it("adds the 星章 of a run without changing the given profile", () => {
    const result = runSim({ seed: 1, setup: firstStateSetup() });
    const earned = starsForRun(result).total;
    const p: Profile = { stars: 3, opened: ["squads_2"] };
    expect(applyRunResult(p, result)).toEqual({ stars: 3 + earned, opened: ["squads_2"] });
    expect(p.stars).toBe(3);
  });

  it("gives one 星章 for every 10 points, split by where the points came from", () => {
    expect(starsForRun({ score: 0, score_nests: 0, score_apex: 0 })).toEqual({
      total: 0,
      kills: 0,
      nests: 0,
      apexes: 0,
    });
    // 199 + 105 + 157 points: the parts still add up to the total.
    expect(starsForRun({ score: 461, score_nests: 105, score_apex: 157 })).toEqual({
      total: 46,
      kills: 21,
      nests: 10,
      apexes: 15,
    });
  });
});

describe("run plan from a profile and a formation (#167)", () => {
  const promotionRows = [
    ["warrior", "knight", "paladin"],
    ["archer", "ranger", "bowmaster"],
    ["mage", "sorcerer", "archmage"],
    ["priest", "bishop", "saint"],
  ] as const;
  const upperIds = promotionRows.flatMap((row) => row.slice(1).map((job) => `job_${job}`));
  const legacy = (): Profile => ({
    ...upToStage(LAST_OPEN_STAGE),
    opened: upToStage(LAST_OPEN_STAGE).opened.filter(
      (id) => !upperIds.includes(id) && !id.startsWith("ability_slots_"),
    ),
    legacy_abilities: [
      "ability_charge",
      "ability_taunt",
      "ability_pin",
      "ability_high_ground",
      "ability_burst",
      "ability_quick_cast",
      "ability_heal",
      "ability_retreat",
    ],
  });

  it("keeps previous profiles and implicit default locked until each upper job is actually opened", () => {
    const profile = legacy();
    expect(value(openRange(profile)).jobs).toEqual(["warrior", "archer", "mage", "priest"]);
    for (const [, silver, gold] of promotionRows) {
      for (const job of [silver, gold]) {
        expect(reasons(planRun(profile, { ...ONE_WARRIOR, squad_jobs: [job] }))).toContain(
          MetaReason.LockedJob,
        );
        const setup = { ...defaultSetup(), squad_jobs: [job] };
        expect(validateSetup(setup).join("\n")).toContain("not unlocked");
      }
    }
    expect(setupUpTo("ability_retreat").unlocked.jobs).toEqual(defaultSetup().unlocked.jobs);
    expect(setupUpTo("ability_retreat").unlocked.abilities).toEqual(
      defaultSetup().unlocked.abilities,
    );
  });

  it.each(promotionRows)(
    "opens %s → %s → %s only in its own branch, with fixed trial costs",
    (basic, silver, gold) => {
      const trunk: Profile = {
        stars: 20_000,
        opened: ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"],
      };
      const find = (job: string) => defaultChart().find((it) => it.id === `job_${job}`)!;
      expect(find(silver)).toMatchObject({
        stage: 4,
        price: 2400,
        requires: [basic === "warrior" ? "squad_limit_up_2" : `job_${basic}`],
      });
      expect(find(gold)).toMatchObject({ stage: 4, price: 4800, requires: [`job_${silver}`] });
      expect(reasons(openItem(trunk, `job_${gold}`))).toContain(MetaReason.MissingRequirement);
      if (basic !== "warrior")
        expect(reasons(openItem(trunk, `job_${silver}`))).toContain(MetaReason.MissingRequirement);
      const base = basic === "warrior" ? trunk : value(openItem(trunk, `job_${basic}`));
      const pSilver = value(openItem(base, `job_${silver}`));
      expect(pSilver.stars).toBe(base.stars - 2400);
      expect(reasons(planRun(pSilver, { ...ONE_WARRIOR, squad_jobs: [gold] }))).toContain(
        MetaReason.LockedJob,
      );
      expect(value(openRange(pSilver)).jobs).toEqual(
        basic === "warrior" ? ["warrior", silver] : ["warrior", basic, silver],
      );
      const pGold = value(openItem(pSilver, `job_${gold}`));
      expect(pGold.stars).toBe(pSilver.stars - 4800);
      const plan = value(
        planRun(pGold, {
          squad_jobs: [gold, silver, basic, "warrior"],
          abilities: [],
          goddess_squads: [],
        }),
      );
      expect(plan.setup).toMatchObject({
        squad_jobs: [gold, silver, basic, "warrior"],
        start: [{ squad: 1, job: gold }],
      });
      expect(plan.setup.unlocked.abilities).toEqual([]);
      expect(plan.setup.ability_slots).toBeUndefined();
      expect(plan.setup.ultimate_jobs).toEqual([silver, gold]);
      // Buying a job without selecting it leaves the old bronze-only run unchanged.
      expect(value(planRun(pGold, ONE_WARRIOR)).setup.ultimate_jobs).toBeUndefined();
      expect(validateSetup(plan.setup)).toEqual([]);
      expect(reasons(openItem({ ...pSilver, stars: 4799 }, `job_${gold}`))).toContain(
        MetaReason.NotEnoughStars,
      );
      expect(
        checkChart(withItem(`job_${gold}`, { requires: [`job_${basic}`] })).join("\n"),
      ).toContain("promotion requires");
    },
  );

  it("keeps the old waiting global slot prerequisites and previous ability rows", () => {
    expect(defaultChart().find((i) => i.id === "ability_slots_2")).toMatchObject({
      price: 6000,
      requires: ["job_archer", "job_mage", "job_priest"],
    });
    expect(defaultChart().filter((i) => i.effect.kind === "job")).toHaveLength(11);
    expect(
      defaultChart().filter((i) => i.effect.kind === "ability" && isAvailable(i)),
    ).toHaveLength(12);
  });

  it.each([JobTier.Bronze, JobTier.Silver, JobTier.Gold])(
    "builds the tier %i representative via genuine profile prerequisites and selected jobs",
    (tier) => {
      const setup = stage4JobSetup(tier);
      const common = [
        "squads_2",
        "squads_3",
        "squads_4",
        "squad_limit_up_1",
        "squad_limit_up_2",
        "start_loot_up_1",
        "income_up_1",
      ];
      const jobs = promotionRows.map((row) => row[tier - 1]!);
      const buyIds = [
        ...common,
        "job_archer",
        "job_mage",
        "job_priest",
        ...promotionRows.flatMap((row) => row.slice(1, tier).map((job) => `job_${job}`)),
      ];
      let p: Profile = { stars: 100_000, opened: [] };
      for (const id of buyIds) p = value(openItem(p, id));
      const plan = value(planRun(p, { squad_jobs: jobs, abilities: [], goddess_squads: [] }));
      expect(plan.setup).toEqual(
        tier === JobTier.Bronze ? setup : { ...setup, ultimate_jobs: jobs },
      );
      expect(setup.start).toEqual([{ squad: 1, job: jobs[0] }]);
      expect(setup.unlocked.jobs).toHaveLength(4 * tier);
      expect(setup.tuning).toEqual(setupUpTo("income_up_1").tuning);
      expect(setup.ability_slots).toBeUndefined();
      expect(setup.ultimate_jobs).toBeUndefined();
      expect(setup.unlocked.abilities).toEqual([]);
      expect(validateSetup(setup)).toEqual([]);
    },
  );

  // Add a row when a step gets its named setup (#143-#145, #173, #174).
  it("equals the named setup of each step that has one", () => {
    const named = [
      { opened: [], setup: firstStateSetup(), formation: ONE_WARRIOR },
      ...[2, 3, 4].map((n) => ({
        opened: ["squads_2", "squads_3", "squads_4"].slice(0, n - 1),
        setup: moreSquadsSetup(n),
        formation: { ...ONE_WARRIOR, squad_jobs: new Array<string>(n).fill("warrior") },
      })),
      ...MEMBER_LIMITS.map((limit, i) => ({
        opened: [
          ...["squads_2", "squads_3", "squads_4"],
          ...MEMBER_LIMITS.slice(0, i + 1).map((_, k) => `squad_limit_up_${k + 1}`),
        ],
        setup: moreMembersSetup(limit),
        formation: { ...ONE_WARRIOR, squad_jobs: new Array<string>(4).fill("warrior") },
      })),
    ];
    for (const n of named) {
      const plan = value(planRun({ stars: 0, opened: n.opened }, n.formation));
      expect(plan.setup, n.opened.join()).toEqual(n.setup);
      for (const seed of [1, 2, 3]) {
        expect(runSim({ seed, setup: plan.setup })).toEqual(runSim({ seed, setup: n.setup }));
      }
    }
  });

  it("names the setup in which every item up to one is open (#145)", () => {
    expect(setupUpTo("squads_4")).toEqual(moreSquadsSetup(4));
    expect(setupUpTo("squad_limit_up_1")).toEqual(moreMembersSetup(2));
    // Each amount shows in the setup of its item, on top of the limits opened before it.
    const picked = (id: string) => {
      const { squad_limit, tuning } = setupUpTo(id);
      return [squad_limit, tuning!.start_loot, tuning!.loot_per_tick];
    };
    expect(picked("start_loot_up_1")).toEqual([2, 600, undefined]);
    expect(picked("income_up_1")).toEqual([3, 600, 50]);
    expect(picked("start_loot_up_2")).toEqual([4, 1000, 50]);
    expect(picked("income_up_2")).toEqual([5, 1000, 100]);
    expect(() => setupUpTo("no_such_item")).toThrow(RangeError);
    expect(() => setupUpTo("ability_slots_2")).toThrow(RangeError);
  });

  it("gives the same setup for the same profile and picks, in any order", () => {
    const p = upToStage(LAST_OPEN_STAGE);
    const f: Formation = {
      squad_jobs: ["priest", "archer", "mage"],
      abilities: [
        { job: "mage", ability: "fireball" },
        { job: "archer", ability: "snipe" },
      ],
      goddess_squads: [3, 1],
    };
    const a = value(planRun(p, f));
    const b = value(
      planRun(
        { ...p, opened: [...p.opened].reverse() },
        { ...f, abilities: [...f.abilities].reverse(), goddess_squads: [1, 3] },
      ),
    );
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(runSim({ seed: 7, setup: a.setup })).toEqual(runSim({ seed: 7, setup: b.setup }));
    expect(a.setup.squad_jobs).toEqual(["priest", "archer", "mage"]);
    expect(a.setup.start).toEqual([{ squad: 1, job: "priest" }]);
    expect(a.goddess).toEqual({
      rank: 1,
      squads: [1, 3],
      assignments: Array(3).fill({ id: "iolite", capacity: 0, reaction: 0 }),
    });
  });

  it("puts each opened step into the setup, and the core accepts it", () => {
    const setupAt = (stage: number, f: Formation): RunPlan["setup"] =>
      value(planRun(upToStage(stage), f)).setup;
    const four: Formation = {
      ...ONE_WARRIOR,
      squad_jobs: ["warrior", "warrior", "warrior", "warrior"],
    };
    expect(setupAt(2, four).squad_jobs.length).toBe(4);
    expect(setupAt(2, four).squad_limit).toBe(1);
    const s3 = setupAt(3, four);
    expect(s3.squad_limit).toBe(5);
    // Step 3 replaces the starting ともしび of step 2 and keeps the rest (#134).
    expect(s3.tuning).toEqual({
      ...moreMembersSetup(5).tuning,
      start_loot: 1000,
      loot_per_tick: 100,
    });
    expect(s3.unlocked.jobs).toEqual(["warrior"]);
    expect(setupAt(4, four).unlocked.jobs).toEqual(defaultContent().jobs.map((j) => j.name));
    for (let stage = 1; stage <= LAST_OPEN_STAGE; stage++) {
      expect(validateSetup(setupAt(stage, ONE_WARRIOR)), `stage ${stage}`).toEqual([]);
    }
  });

  // With all items open, only what no Issue has placed in a stage yet differs
  // from the full-unlock setup. When this fails because content was added,
  // give it a chart item; when a difference is settled, take it off the list.
  it("keeps the legacy full-unlock setup distinct from the available normal chart", () => {
    const full = defaultSetup();
    const { setup } = value(
      planRun(upToStage(LAST_OPEN_STAGE), {
        squad_jobs: full.squad_jobs,
        abilities: full.abilities,
        goddess_squads: [],
      }),
    );
    const { squad_limit, start, apex_kinds, tuning, unlocked, ability_slots, ...rest } = setup;
    expect(ability_slots).toEqual({
      knight: 2,
      ranger: 2,
      sorcerer: 2,
      bishop: 2,
      paladin: 3,
      bowmaster: 3,
      archmage: 3,
      saint: 3,
    });
    const { start: fullStart, unlocked: fullUnlocked, ...fullRest } = full;
    expect(unlocked.jobs).toEqual(defaultContent().jobs.map((j) => j.name));
    expect(unlocked.abilities).toEqual(fullUnlocked.abilities);
    expect(rest).toEqual(fullRest);
    expect(squad_limit).toBe(5);
    expect(start).not.toEqual(fullStart);
    // Every kind, as when the list is left out.
    expect(apex_kinds).toEqual(["fortress", "heavy", "boss"]);
    // The values of step 1 stay; only the starting ともしび and the income are placed.
    expect(Object.keys(tuning!)).toEqual([
      ...Object.keys(firstStateSetup().tuning!),
      "loot_per_tick",
    ]);
  });

  it("refuses picks that are not open, with a reason and no plan", () => {
    const cases: readonly (readonly [string, Profile, Partial<Formation>, MetaReasonValue[]])[] = [
      ["no squad", newProfile(), { squad_jobs: [], goddess_squads: [] }, [MetaReason.SquadCount]],
      ["squad", newProfile(), { squad_jobs: ["warrior", "warrior"] }, [MetaReason.LockedSquad]],
      ["job", upToStage(3), { squad_jobs: ["archer"] }, [MetaReason.LockedJob]],
      ["unknown job", upToStage(5), { squad_jobs: ["ninja"] }, [MetaReason.LockedJob]],
      [
        "ability",
        upToStage(4),
        { abilities: [{ job: "warrior", ability: "brace" }] },
        [MetaReason.LockedAbility],
      ],
      [
        "ability of a locked job",
        newProfile(),
        { abilities: [{ job: "mage", ability: "fireball" }] },
        [MetaReason.LockedJob, MetaReason.LockedAbility],
      ],
      [
        "second ability of a job",
        upToStage(5),
        {
          abilities: [
            { job: "warrior", ability: "brace" },
            { job: "warrior", ability: "taunt" },
          ],
        },
        [MetaReason.AbilitySlots],
      ],
      ["goddess squad", upToStage(2), { goddess_squads: [2] }, [MetaReason.LockedSquad]],
      ["goddess squad twice", newProfile(), { goddess_squads: [1, 1] }, [MetaReason.RepeatedSquad]],
      ["bad profile", { stars: 0, opened: ["squads_3"] }, {}, [MetaReason.BadProfile]],
    ];
    for (const [name, profile, pick, want] of cases) {
      const r = planRun(profile, { ...ONE_WARRIOR, ...pick });
      expect(reasons(r), name).toEqual(want);
      expect("value" in r, name).toBe(false);
    }
  });

  it("does not share state between plans", () => {
    const before = JSON.stringify(openRange(upToStage(3)));
    const plan = value(planRun(upToStage(3), ONE_WARRIOR));
    (plan.setup.tuning as { start_loot?: number }).start_loot = 1;
    (plan.setup.squad_jobs as string[]).push("mage");
    expect(JSON.stringify(openRange(upToStage(3)))).toBe(before);
    expect(value(planRun(newProfile(), ONE_WARRIOR)).setup).toEqual(firstStateSetup());
  });
});
