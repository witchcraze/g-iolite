import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  TICKS_PER_MINUTE,
  JobTier,
  defaultSetup,
  firstStateSetup,
  MEMBER_LIMITS,
  moreMembersSetup,
  moreSquadsSetup,
  type Setup,
} from "@g-iolite/core";
import { setupUpTo, stage4JobSetup, stage5AbilitySetup } from "@g-iolite/core/meta";
import { BOT_KINDS, BotKind } from "@g-iolite/bots";
import {
  buildBreakdown,
  execute,
  executeSync,
  formatBreakdown,
  formatJudgment,
  formatStage1Judgment,
  judge,
  judgeStage1,
  longestGap,
  parseConfigJson,
  play,
  purchaseTicks,
  runCli,
  summarize,
  formatTable,
  runMemorization,
  searchFixed,
  validateBatchConfig,
  validateSearchConfig,
  type BatchConfig,
  type Run,
} from "../src/index.js";

describe("@g-iolite/batch", () => {
  it("keeps the unlock step configs equal to the built-in setups (#143)", () => {
    const setupOf = (name: string): unknown =>
      parseConfigJson(readFileSync(new URL(`../configs/${name}`, import.meta.url), "utf8")).setup;
    expect(setupOf("first-state.json")).toEqual(firstStateSetup());
    for (const n of [2, 3, 4]) {
      expect(setupOf(`squads-${n}.json`)).toEqual(moreSquadsSetup(n));
    }
    for (const n of MEMBER_LIMITS) {
      expect(setupOf(`members-${n}.json`)).toEqual(moreMembersSetup(n));
    }
    for (const id of ["start_loot_up_1", "income_up_1", "start_loot_up_2", "income_up_2"]) {
      expect(setupOf(`${id.replaceAll("_", "-")}.json`), id).toEqual(setupUpTo(id));
    }
  });

  it.each([
    ["bronze", JobTier.Bronze],
    ["silver", JobTier.Silver],
    ["gold", JobTier.Gold],
  ] as const)(
    "keeps the stage-4 %s batch condition equal to the normal chart-derived setup (#173)",
    (name, tier) => {
      const config = parseConfigJson(
        readFileSync(new URL(`../configs/stage4-${name}.json`, import.meta.url), "utf8"),
      );
      expect(config.setup).toEqual(stage4JobSetup(tier));
      expect(config.bots).toEqual([BotKind.Gather, BotKind.Reactive, BotKind.ApprenticeAll]);
    },
  );

  it.each([1, 2, 3] as const)(
    "keeps the stage-5 slots-%i batch condition equal to the normal chart-derived setup (#174)",
    (slots) => {
      const config = parseConfigJson(
        readFileSync(new URL(`../configs/stage5-slots-${slots}.json`, import.meta.url), "utf8"),
      );
      expect(config.setup).toEqual(stage5AbilitySetup(slots));
      expect(config.bots).toEqual([BotKind.Gather, BotKind.Reactive, BotKind.ApprenticeAll]);
      expect(config).toMatchObject({ seed_start: 1, seed_count: 100, bot_seed: 1 });
    },
  );

  it("parses the explicit nest composition opt-in and uses the real batch game (#413)", () => {
    const setup = { ...defaultSetup(), nest_composition: true };
    const config = { bots: [BotKind.GatherMix], seed_start: 1, seed_count: 1, bot_seed: 1, setup };
    expect(parseConfigJson(JSON.stringify(config)).setup).toEqual(setup);
    expect(() =>
      parseConfigJson(JSON.stringify({ ...config, setup: { ...setup, nest_composition: "true" } })),
    ).toThrow(/nest_composition/);
    const { run } = play(BotKind.GatherMix, setup, 1, 1);
    expect(run.result.end_tick).toBeGreaterThan(0);
    expect(run.result.hash).not.toBe(play(BotKind.GatherMix, defaultSetup(), 1, 1).run.result.hash);
  });

  it("allows general batch play with multiple slots and rejects it in the one-slot search (#184)", () => {
    const setup = {
      ...defaultSetup(),
      ability_slots: { warrior: 2 },
      abilities: [...defaultSetup().abilities, { job: "warrior", ability: "pin" }],
    };
    const config = { bots: [BotKind.GatherMix], seed_start: 1, seed_count: 1, bot_seed: 1, setup };
    expect(parseConfigJson(JSON.stringify(config)).setup).toEqual(setup);
    expect(play(BotKind.GatherMix, setup, 1, 1)).toEqual(
      play(BotKind.GatherMix, { ...setup, abilities: [...setup.abilities].reverse() }, 1, 1),
    );
    expect(() =>
      validateSearchConfig({
        setup,
        train_seed_start: 1,
        train_seed_count: 1,
        search_seed: 1,
        budget: 1,
      }),
    ).toThrow(/one-slot search/);
  });

  it("counts early falls and enemies at each minute, and sums them apart from the bot summary (#122)", () => {
    const { run } = play(BotKind.ApprenticeAll, firstStateSetup(), 4, 1);
    expect(run.downs_first_3min).toBeGreaterThan(0);
    expect(run.downs_first_3min).toBeLessThanOrEqual(run.result.record.downs);
    expect(run.enemies_per_minute.length).toBe(
      Math.trunc((run.result.end_tick - 1) / TICKS_PER_MINUTE),
    );
    expect(run.enemies_per_minute.every((n) => n > 0)).toBe(true);
    const cfg: BatchConfig = {
      bots: [BotKind.ApprenticeAll],
      seed_start: 4,
      seed_count: 1,
      bot_seed: 1,
    };
    const sum = summarize({ config: cfg, code_version: "" }, [run]);
    expect(Object.keys(sum.bots[0]!)).not.toContain("downs_first_3min");
    expect(sum.growth[0]!.downs_first_3min.p50).toBe(run.downs_first_3min);
    expect(sum.growth[0]!.enemies_per_minute.p50).toEqual(run.enemies_per_minute);
    expect(sum.growth[0]!.enemies_per_minute.n.every((n) => n === 1)).toBe(true);
    const table = formatTable(sum);
    expect(table).toMatch(/downs <3:00/);
    expect(table).toContain(`enemies at 1:00..${run.enemies_per_minute.length}:00 median`);
  });

  it("counts no falls after 3:00 as early falls (#122)", () => {
    // Nobody falls before the first enemies arrive, so with enemies that only
    // start after 3:00 every fall is late.
    const setup = {
      ...firstStateSetup(),
      tuning: { ...firstStateSetup().tuning, first_window_start: 4 * TICKS_PER_MINUTE },
    };
    const { run } = play(BotKind.ApprenticeAll, setup, 3, 1);
    expect(run.result.record.downs).toBeGreaterThan(0);
    expect(run.downs_first_3min).toBe(0);
  });

  it("finds the longest stretch without a reward (#133)", () => {
    expect(longestGap([], 50)).toBe(50);
    expect(longestGap([30, 10], 35)).toBe(20);
    expect(longestGap([10], 50)).toBe(40);

    const { run } = play(BotKind.RaidOnce, firstStateSetup(), 1, 1);
    const rec = run.result.record;
    expect(run.purchase_ticks.length).toBe(rec.loot_spent.reduce((n, s) => n + s.count, 0));
    expect(run.attack_per_minute.length).toBe(
      Math.trunc((run.result.end_tick - 1) / TICKS_PER_MINUTE) + 1,
    );
    expect(run.longest_quiet).toBeLessThanOrEqual(run.longest_milestone_gap);
    const marks = [rec.nests_destroyed[0]!.tick, ...rec.depth_ticks];
    expect(run.longest_milestone_gap).toBe(longestGap(marks, run.result.end_tick));

    // A refused purchase is not a reward. index counts within one tick.
    const cmds = [
      { tick: 5, type: "move", squad: 1, point: { x: 0, y: 0 } },
      { tick: 5, type: "buy", squad: 1, node: "upgrade" },
      { tick: 5, type: "buy", squad: 2, node: "upgrade" },
      { tick: 9, type: "buy", squad: 1, node: "upgrade" },
      { tick: 9, type: "buy", squad: 1, node: "upgrade" },
    ] as const;
    const refusing = (rejected: { tick: number; index: number }[]) =>
      purchaseTicks(cmds, { ...run.result, record: { ...rec, rejected } } as never);
    expect(refusing([])).toEqual([5, 5, 9, 9]);
    expect(refusing([{ tick: 5, index: 1 }])).toEqual([5, 9, 9]);
    expect(
      refusing([
        { tick: 5, index: 1 },
        { tick: 5, index: 2 },
        { tick: 9, index: 1 },
      ]),
    ).toEqual([9]);

    const cfg: BatchConfig = {
      bots: [BotKind.RaidOnce],
      seed_start: 1,
      seed_count: 1,
      bot_seed: 1,
    };
    const sum = summarize({ config: cfg, code_version: "" }, [run]);
    expect(Object.keys(sum.bots[0]!)).not.toContain("longest_quiet");
    expect(sum.growth[0]!.longest_quiet.p50).toBe(run.longest_quiet);
    expect(sum.growth[0]!.attack_per_minute.p50).toEqual(run.attack_per_minute);
    expect(sum.growth[0]!.purchase_interval.n).toBe(
      Math.max(0, run.purchase_ticks.filter((t) => t >= TICKS_PER_MINUTE).length - 1),
    );
    expect(formatTable(sum)).toMatch(/longest quiet/);
  });

  it("rejects unknown fields in config JSON", () => {
    expect(() =>
      parseConfigJson(
        JSON.stringify({
          bots: ["gather"],
          seed_start: 1,
          seed_count: 1,
          bot_seed: 1,
          extra: true,
        }),
      ),
    ).toThrow(/unknown field/);
  });

  describe("config checks before the runs (#197)", () => {
    const base = { bots: ["gather"], seed_start: 1, seed_count: 1, bot_seed: 1 };
    const setup = defaultSetup();
    const parse = (over: object): BatchConfig =>
      parseConfigJson(JSON.stringify({ ...base, ...over }));

    it("reads every batch config in configs/", () => {
      const dir = new URL("../configs/", import.meta.url);
      const names = readdirSync(dir).filter((n) => !/^(diversity|pace)/.test(n));
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) {
        expect(() => parseConfigJson(readFileSync(new URL(name, dir), "utf8")), name).not.toThrow();
      }
    });

    it("reports every setup error the core finds", () => {
      expect(() => parse({ setup: { ...setup, squad_limit: 99 } })).toThrow(/squad_limit is 99/);
      expect(() => parse({ fixed_setup: { ...setup, squad_jobs: ["nobody"] } })).toThrow(
        /fixed_setup: .*unknown job "nobody"/,
      );
      const both = { ...setup, squad_limit: 99, squad_jobs: ["nobody"], squad_limt: 1 };
      expect(() => parse({ setup: both })).toThrow(
        /unknown field "squad_limt".*unknown job "nobody".*squad_limit is 99/,
      );
    });

    it.each(["setup", "fixed_setup"])("rejects unknown fields anywhere in %s", (field) => {
      const cases: [object, string][] = [
        [{ squad_limt: 1 }, 'unknown field "squad_limt"'],
        [{ unlocked: { ...setup.unlocked, job: [] } }, 'unlocked: unknown field "job"'],
        [{ start: [{ squad: 1, job: "warrior", n: 2 }] }, 'start 0: unknown field "n"'],
        [
          { abilities: [{ job: "warrior", ability: "brace", rank: 1 }] },
          'abilities 0: unknown field "rank"',
        ],
        [{ tuning: { start_lot: 1 } }, 'unknown field "start_lot"'],
      ];
      for (const [over, want] of cases) {
        expect(() => parse({ [field]: { ...setup, ...over } }), want).toThrow(want);
      }
    });

    it("rejects values of the wrong type instead of replacing or ignoring them", () => {
      expect(() => parse({ bot_seed: "5" })).toThrow('bot_seed must be a number, got "5"');
      expect(() => parse({ seed_start: "5" })).toThrow('seed_start must be a number, got "5"');
      expect(() => parse({ seed_count: null })).toThrow("seed_count must be a number, got null");
      expect(() => parse({ bot_seed: 1.5 })).toThrow(
        /bot_seed must be a non-negative safe integer/,
      );
      expect(() => parse({ setup: null })).toThrow(/config: setup: must be an object/);
      expect(() => parse({ fixed_setup: null })).toThrow(/config: fixed_setup: must be an object/);
      const cases: [object, string][] = [
        [{ unlocked: undefined }, "unlocked must be an object"],
        [{ unlocked: { jobs: "warrior", abilities: [] } }, "unlocked: jobs must be a list"],
        [{ squad_jobs: "warrior" }, "squad_jobs must be a list"],
        [{ start: [1] }, "start 0 must be an object"],
        [{ no_boss: "true" }, "no_boss must be true or false"],
        [{ squad_limit: "1" }, "squad_limit is 1, want an integer"],
        [{ start: [{ squad: "1", job: "warrior" }] }, "starting member 0: squad 1"],
        [{ tuning: { start_loot: "150" } }, "start_loot: must be a safe integer"],
      ];
      for (const [over, want] of cases) {
        expect(() => parse({ setup: { ...setup, ...over } }), want).toThrow(want);
      }
    });

    it("checks setups given without a config file too", async () => {
      const bad = { ...setup, squad_limit: 99 };
      const want = /squad_limit is 99/;
      expect(() => validateBatchConfig({ ...base, bots: [BotKind.Gather], setup: bad })).toThrow(
        want,
      );
      const memo = {
        source_seed_start: 1,
        source_seed_count: 2,
        bot_seed: 1,
        search_seed: 1,
        per_seed_budget: 0,
        setup: bad,
      };
      await expect(runMemorization(memo)).rejects.toThrow(
        /memorization: setup: .*squad_limit is 99/,
      );
    });
  });

  it("produces identical runs with workers=1 and workers=2 (worker_threads)", async () => {
    const cfg: BatchConfig = {
      bots: [BotKind.Gather, BotKind.Reactive],
      seed_start: 1,
      seed_count: 4,
      bot_seed: 1,
    };
    const serial = executeSync(cfg);
    const parallel = await execute(cfg, 2);
    expect(parallel).toEqual(serial);
  }, 60_000);

  it("searchFixed is deterministic across worker counts", async () => {
    const cfg = {
      setup: defaultSetup(),
      train_seed_start: 100001,
      train_seed_count: 2,
      search_seed: 1,
      budget: 6,
    };
    const r1 = await searchFixed(cfg, 1);
    const r2 = await searchFixed(cfg, 2);
    expect(r2).toEqual(r1);
    expect(r1.evaluated).toBe(6);
  }, 60_000);

  describe("fixed-script search under the setup's own conditions (#198)", () => {
    const flat = { terrain_land_count: 0 };
    const search = { train_seed_start: 100001, train_seed_count: 1, search_seed: 1, budget: 24 };

    it("keeps the overrides and limits of the setup it searches for", async () => {
      const setup: Setup = {
        ...moreSquadsSetup(2),
        tuning: { ...moreSquadsSetup(2).tuning, ...flat },
        enemy_kinds: ["normal"],
        no_boss: true,
      };
      const { best_setup, best_script } = await searchFixed({ ...search, setup }, 2);
      expect({ ...best_setup, squad_jobs: setup.squad_jobs, abilities: setup.abilities }).toEqual(
        setup,
      );
      expect(best_setup.squad_jobs.length).toBe(2);
      expect(best_script.buys!.length).toBeGreaterThan(0);
    }, 60_000);

    it("stops on a setup that is not valid", async () => {
      const setup = { ...defaultSetup(), squad_limit: 99 };
      await expect(searchFixed({ ...search, setup })).rejects.toThrow(/squad_limit is 99/);
    });

    it("searches per seed for the memorization check under the same conditions", async () => {
      // Nothing spawns, nests do not break and no Hikui comes, so no run under
      // this setup scores.
      const setup: Setup = {
        ...defaultSetup(),
        tuning: {
          spawn_per_window: 0,
          nest_base_hp: 100_000_000,
          small_nest_hp: 100_000_000,
          depth_per_second: 0,
        },
      };
      const memo = await runMemorization({
        source_seed_start: 200001,
        source_seed_count: 2,
        bot_seed: 1,
        search_seed: 1,
        per_seed_budget: 2,
        setup,
      });
      expect(memo.orig_score.p90).toBe(0);
    }, 60_000);

    it("stage1 plays every bot under one content_hash, and stops on a search made for another setup", async () => {
      const dir = mkdtempSync(join(tmpdir(), "stage1-"));
      try {
        const at = (name: string): string => join(dir, name);
        const config = { bots: BOT_KINDS, seed_start: 1, seed_count: 1, bot_seed: 1 };
        const plain = { ...config, setup: defaultSetup() };
        const over = { ...config, setup: { ...defaultSetup(), tuning: flat } };
        writeFileSync(at("plain.json"), JSON.stringify(plain));
        writeFileSync(at("over.json"), JSON.stringify(over));
        const stage1 = async (...args: string[]): Promise<{ code: number; err: string }> => {
          let err = "";
          const small = ["-train-seeds", "1", "-budget", "4", "-memo-seeds", "2", "-workers", "2"];
          const code = await runCli(["stage1", ...small, ...args], {
            stdout: () => {},
            stderr: (s) => {
              err += s;
            },
          });
          return { code, err };
        };

        const files = ["-search-out", at("search.json"), "-runs", at("runs.jsonl")];
        expect(await stage1("-config", at("over.json"), ...files)).toEqual({ code: 0, err: "" });
        const hashes = readFileSync(at("runs.jsonl"), "utf8")
          .trim()
          .split("\n")
          .slice(1)
          .map((line) => (JSON.parse(line) as Run).result.content_hash);
        expect(hashes.length).toBe(BOT_KINDS.length);
        expect(hashes[0]).toMatch(/^[0-9a-f]{16}$/);
        expect(new Set(hashes).size).toBe(1);

        const saved = ["-search-in", at("search.json")];
        expect((await stage1("-config", at("over.json"), ...saved)).code).toBe(0);
        const other = await stage1("-config", at("plain.json"), ...saved);
        expect(other.code).toBe(1);
        expect(other.err).toMatch(/search\.json.*other conditions.*: tuning/);
      } finally {
        rmSync(dir, { recursive: true });
      }
    }, 120_000);
  });

  it("computes breakdown, two-bot judge, memorization, and stage1 judgment", async () => {
    const cfg: BatchConfig = {
      bots: [...BOT_KINDS],
      seed_start: 1,
      seed_count: 2,
      bot_seed: 1,
    };
    const runs = await execute(cfg, 2);
    const j2 = judge(cfg, runs);
    expect(formatJudgment(j2)).toContain("judgment (#20 and #21");

    const memo = await runMemorization(
      {
        source_seed_start: 200001,
        source_seed_count: 2,
        bot_seed: 1,
        search_seed: 1,
        per_seed_budget: 0,
      },
      2,
    );
    expect(memo.replay_pairs).toBe(2);

    const s1 = judgeStage1(cfg, runs, memo);
    expect(s1.bot_metrics.length).toBe(6);
    expect(formatStage1Judgment(s1)).toContain("stage 1 judgment (#22):");

    const { run } = play(BotKind.Reactive, defaultSetup(), 1, 1);
    const bd = buildBreakdown(run);
    expect(bd.score.total).toBe(run.result.score);
    expect(formatBreakdown(bd)).toContain("commands per minute");
  }, 60_000);

  it("CLI runs single run with --breakdown and batch with -workers", async () => {
    let out = "";
    let err = "";
    const code1 = await runCli(["-seed", "1", "-bot", "gather", "-breakdown"], {
      stdout: (s) => {
        out += s;
      },
      stderr: (s) => {
        err += s;
      },
    });
    expect(code1).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("run: bot=gather seed=1");

    let out2 = "";
    let err2 = "";
    const code2 = await runCli(
      [
        "batch",
        "--bots",
        "gather,reactive",
        "--seed-start",
        "1",
        "--seeds",
        "2",
        "--workers",
        "2",
        "--judge",
      ],
      {
        stdout: (s) => {
          out2 += s;
        },
        stderr: (s) => {
          err2 += s;
        },
      },
    );
    expect(code2).toBe(0);
    expect(err2).toBe("");
    expect(out2).toContain("judgment (#20 and #21");
  }, 60_000);

  it("CLI rejects conflicting/unknown flags and handles -- end-of-flags with exit code 2", async () => {
    const run = async (args: string[]) => {
      let err = "";
      const code = await runCli(args, {
        stdout: () => {},
        stderr: (s) => {
          err += s;
        },
      });
      return { code, err };
    };

    expect((await run(["batch", "-config", "a.json", "-bots", "gather"])).code).toBe(2);
    expect((await run(["-bot", "gather", "-inputs", "x.json"])).code).toBe(2);
    expect((await run(["--unknown-flag", "1"])).code).toBe(2);
    expect((await run(["-seed", "not-an-int"])).code).toBe(2);
    expect((await run(["--", "extra-arg"])).code).toBe(2);
  });
});
