// #138/#139 predeclared minimum current normal-path check, not formal balance.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import { BotKind, createBot, GODDESS_ROSTER_VERSION, resolveRosterGoddess } from "@g-iolite/bots";
import { CommandType, NodeName, RULES_VERSION, runSim, validateSetup } from "@g-iolite/core";
import {
  Session,
  applyRunResult,
  defaultChart,
  deriveAdjutantSeed,
  firstProfile,
  isCurrentNormalReplay,
  normalOriginFromProfile,
  openItem,
  readProfile,
  replaySession,
  runFromProfile,
  starsForRun,
  withAssignedGoddess,
  withGoddess,
  withJobAbilityAt,
  withSquadJob,
  writeProfile,
} from "@g-iolite/session";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";

const cache = ".cache/138-139";
mkdirSync(cache, { recursive: true });
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    "packages/batch/experiments/measurement-source.mjs",
    "scripts/stage-six-seven-smoke.mjs",
  ],
  manifest: cache + "/source-objects.txt",
}).sourceObjects();
const initialMp = 300000,
  humanSeed = 742;
const families = [
  ["warrior", "paladin", "brace", "taunt", "charge"],
  ["archer", "bowmaster", "snipe", "pin", "high_ground"],
  ["mage", "archmage", "fireball", "quick_cast", "burst"],
  ["priest", "saint", "blessing", "heal", "retreat"],
];
const groups = [
  [1, 2, 3],
  [101, 102, 103],
];
const seeds = groups.flat();
const arms = [
  ["G0-skilled", 0, "skilled", 0, 0],
  ["G1-skilled", 1, "skilled", 0, 0],
  ["G1tp-skilled", 1, "tp", 0, 0],
  ["G0-iolite", 0, "iolite", 0, 0],
  ["G1-iolite", 1, "iolite", 0, 0],
  ["G1-iolite-cap", 1, "iolite", 2, 0],
  ["G1-iolite-react", 1, "iolite", 0, 2],
  ["G1-iolite-both", 1, "iolite", 2, 2],
  ["G1-selenite", 1, "selenite", 1, 1],
  ["G1-aquamarine", 1, "aquamarine", 0, 0],
];
const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const sum = (vs) => vs.reduce((n, x) => n + x, 0);
const median = (vs) => [...vs].sort((a, b) => a - b)[Math.floor(vs.length / 2)];
const chart = defaultChart();
const byId = new Map(chart.map((it) => [it.id, it]));
const smoke = process.argv.includes("--smoke");

function purchase(profile, ids) {
  const ordered = new Set(profile.opened);
  const add = (id) => {
    if (ordered.has(id)) return;
    const row = byId.get(id);
    assert(row, id);
    row.requires.forEach(add);
    ordered.add(id);
  };
  ids.forEach(add);
  for (const id of ordered) {
    if (profile.opened.includes(id)) continue;
    const r = openItem(profile, id);
    assert(r.ok, JSON.stringify(r));
    assert.equal(profile.stars - r.value.stars, byId.get(id).price);
    profile = r.value;
  }
  assert.equal(initialMp - profile.stars, sum(profile.opened.map((id) => byId.get(id).price)));
  return profile;
}

function prepare([name, grown, role, capacity, reaction]) {
  let profile = purchase({ ...firstProfile(), stars: initialMp }, [
    // Common trunk to tier-3 goddess prerequisite. Does not recreate old
    // stage-5 three-member record; here both stage-5-equivalent and stage-6
    // preparations are matched on this current legal five-member trunk.
    "squad_limit_up_4",
    "start_loot_up_1",
    "income_up_2",
    ...families.flatMap(([base, gold, ...abilities]) => [
      "job_" + gold,
      ...abilities.map((a) => "ability_" + a),
      `ability_slots_${base}_3`,
    ]),
  ]);
  const commonMp = initialMp - profile.stars;
  const commonOwned = [...profile.opened];
  if (grown)
    profile = purchase(
      profile,
      families.flatMap(([base, gold, ...abilities]) => [
        `job_level_${base}_1`,
        `ultimate_level_${gold}_1`,
        ...abilities.map((a) => `ability_level_${a}_1`),
      ]),
    );
  const combatMp = initialMp - profile.stars - commonMp;
  const combatOwned = profile.opened.filter((id) => !commonOwned.includes(id));
  const isGoddess = role !== "skilled" && role !== "tp";
  const id = isGoddess ? role : "iolite";
  const goddessItems = [];
  if (id !== "iolite") goddessItems.push("goddess_" + id);
  if (capacity) goddessItems.push(`goddess_level_${id}_capacity_${capacity}`);
  if (reaction) goddessItems.push(`goddess_level_${id}_reaction_${reaction}`);
  profile = purchase(profile, goddessItems);
  const goddessMp = initialMp - profile.stars - commonMp - combatMp;
  const goddessOwned = profile.opened.filter(
    (id) => !commonOwned.includes(id) && !combatOwned.includes(id),
  );
  for (let i = 0; i < families.length; i++) {
    const [, gold, ...abilities] = families[i],
      q = i + 1;
    profile = withSquadJob(profile, q, gold);
    for (const [slot, ability] of abilities.entries())
      profile = withJobAbilityAt(profile, gold, slot + 1, ability);
    profile = withAssignedGoddess(profile, q, id);
    profile = withGoddess(profile, q, isGoddess);
  }
  assert.equal(profile.schema_version, 5);
  const saved = readProfile(writeProfile(profile));
  assert(saved.ok);
  assert.deepEqual(saved.value, profile);
  const plan = runFromProfile(saved.value);
  const { setup } = plan;
  assert.deepEqual(validateSetup(setup), []);
  assert.deepEqual(
    setup.squad_jobs,
    families.map((f) => f[1]),
  );
  assert.deepEqual(setup.ultimate_jobs, setup.squad_jobs);
  assert.equal(setup.squad_limit, 5);
  assert.equal(setup.start.length, 1);
  assert.equal(setup.abilities.length, 12);
  assert.equal(setup.unlocked.abilities.length, 12);
  const expectedLevels = (ids) => (grown ? Object.fromEntries(ids.map((a) => [a, 1])) : undefined);
  assert.deepEqual(setup.job_levels, expectedLevels(families.map((f) => f[0])));
  assert.deepEqual(setup.ultimate_levels, expectedLevels(families.map((f) => f[1])));
  assert.deepEqual(setup.ability_levels, expectedLevels(families.flatMap((f) => f.slice(2))));
  assert.equal(setup.ability_tp_trial, grown ? true : undefined);
  for (const [, gold, ...abilities] of families) {
    assert.equal(setup.ability_slots[gold], 3);
    assert.deepEqual(
      setup.abilities
        .filter((a) => a.job === gold)
        .map((a) => a.ability)
        .sort(),
      [...abilities].sort(),
    );
  }
  const botSeeds = setup.squad_jobs.map((_, i) => deriveAdjutantSeed(setup, i + 1));
  const entitlement = resolveRosterGoddess(id, GODDESS_ROSTER_VERSION, { capacity, reaction });
  const resolved = [
    entitlement.profile.capacity,
    entitlement.profile.params.reactMinSeconds,
    entitlement.profile.params.reactMaxSeconds,
  ];
  const origin = normalOriginFromProfile(saved.value);
  return {
    name,
    grown,
    role,
    id,
    isGoddess,
    capacity,
    reaction,
    resolved,
    profile,
    plan,
    origin,
    botSeeds,
    wallet: {
      initialMp,
      commonMp,
      combatMp,
      goddessMp,
      remainingMp: profile.stars,
      combatOwned,
      goddessOwned,
    },
  };
}
const preparations = arms.map(prepare);
const g0 = preparations[0],
  g1 = preparations[1];
function combatBase(setup) {
  const { job_levels, ultimate_levels, ability_levels, ability_tp_trial, ...base } = setup;
  // The omitted fields are precisely the intended G0 -> G1 growth factors.
  void job_levels;
  void ultimate_levels;
  void ability_levels;
  void ability_tp_trial;
  return base;
}
for (const p of preparations) {
  assert.deepEqual(combatBase(p.plan.setup), combatBase(g0.plan.setup));
  assert.equal(p.wallet.commonMp, g0.wallet.commonMp);
  assert.equal(p.wallet.combatMp, p.grown ? g1.wallet.combatMp : 0);
  if (p.grown) {
    assert.deepEqual(p.plan.setup, g1.plan.setup);
    assert.deepEqual(p.botSeeds, g1.botSeeds);
  }
}
assert.deepEqual(preparations[2].wallet, g1.wallet);
for (const p of preparations.slice(7)) assert.deepEqual(p.resolved, [10, 1, 4]);
assert.deepEqual(preparations[4].resolved, [6, 3, 6]);
assert.deepEqual(preparations[5].resolved, [10, 3, 6]);
assert.deepEqual(preparations[6].resolved, [6, 1, 4]);

function observe(p, seed) {
  const s = new Session({
    seed,
    playMode: "normal",
    normalOrigin: p.origin,
    adjutants: p.plan.adjutants,
  });
  assert.deepEqual(s.getSetup(), p.plan.setup);
  assert.deepEqual(s.getAdjutantSquads(), Array(4).fill(p.isGoddess));
  const bot = p.isGoddess ? null : createBot(BotKind.UltimateSkilledHuman, s.getSetup(), humanSeed);
  bot?.useTerrain?.(s.terrainView());
  let submitted = 0,
    replaced = 0,
    scopeRejected = 0;
  const fields = p.plan.setup.squad_jobs.map((job) => ({
    job,
    first: null,
    max: 0,
    liveSeconds: 0,
    offerLevels: {},
  }));
  const windows = [];
  let v = s.view();
  while (!s.over()) {
    // Public View, same one-second observations and common survival times.
    if (v.tick % 10 === 0)
      for (const [i, q] of v.squads.entries()) {
        const f = fields[i];
        if (q.deployed && f.first === null) f.first = v.tick;
        f.max = Math.max(f.max, q.members);
        if (v.adventurers.some((a) => a.squad === i + 1 && !a.downed && a.job === f.job))
          f.liveSeconds++;
        if (p.grown && q.deployed) assert.equal(q.ability_upgrades?.length, 3);
        for (const a of q.ability_upgrades ?? []) {
          assert.equal(a.cap, 2);
          f.offerLevels[a.ability] = Math.max(f.offerLevels[a.ability] ?? 0, a.level);
        }
      }
    if ([600, 1800, 3000].includes(v.tick))
      windows.push({
        tick: v.tick,
        guildHp: Math.max(0, v.guild_durability),
        depth: v.depth,
        loot: v.loot,
        deployed: v.squads.filter((q) => q.deployed).length,
        enemyHp: sum(v.enemies.map((e) => e.hp)),
      });
    for (const candidate of bot?.act(v) ?? []) {
      let cmd = candidate;
      // Same #486 replacement rule, canonical offer order, no new hand;
      // never replace move/technique/deploy/revive. Normal disposition alone
      // is not the proposed optimum and may alter downstream bot choices.
      if (
        p.role === "tp" &&
        candidate.type === CommandType.Buy &&
        [NodeName.Recruit, NodeName.Upgrade].includes(candidate.node)
      ) {
        const offer = v.squads[candidate.squad - 1]?.ability_upgrades?.find(
          (a) => a.ready && a.effect_changes,
        );
        if (offer) {
          cmd = { ...candidate, node: offer.node };
          replaced++;
        }
      }
      assert(s.enqueue(cmd, "agent").queued);
      submitted++;
    }
    const report = s.stepOnce();
    scopeRejected += report.rejections.filter((r) => r.reason.startsWith("adjutant_")).length;
    v = report.view;
  }
  const result = s.result(),
    replay = s.replay();
  assert(isCurrentNormalReplay(replay));
  assert.deepEqual(replaySession(replay), { replay, result });
  assert.deepEqual(runSim({ seed, setup: p.plan.setup }, replay.commands), result);
  const reward = starsForRun(result).total;
  assert.deepEqual(applyRunResult(p.profile, result), {
    ...p.profile,
    stars: p.profile.stars + reward,
  });
  const saved = readProfile(writeProfile(applyRunResult(p.profile, result)));
  assert(saved.ok);
  assert.deepEqual(saved.value, { ...p.profile, stars: p.profile.stars + reward });
  const minutes = new Map();
  for (const c of replay.commands)
    minutes.set(Math.floor(c.tick / 600), (minutes.get(Math.floor(c.tick / 600)) ?? 0) + 1);
  const maxHands = Math.max(0, ...minutes.values());
  assert(maxHands <= (p.isGoddess ? p.resolved[0] : 30));
  assert.equal(scopeRejected, 0);
  assert.equal(replay.command_sources.length, replay.commands.length);
  if (p.isGoddess) {
    assert.equal(submitted, 0);
    assert(replay.command_sources.every((x) => x === "adjutant"));
    assert(
      replay.adjutant_log.every(
        (x) =>
          x.enabled &&
          x.goddess_id === p.id &&
          x.profile_version === GODDESS_ROSTER_VERSION &&
          x.capacity_level === p.capacity &&
          x.reaction_level === p.reaction &&
          x.bot_seed === p.botSeeds[x.squad - 1],
      ),
    );
  } else assert.equal(submitted, replay.commands.length);
  const spend = Object.fromEntries(
    result.record.loot_spent.map((x) => [x.node, { count: x.count, centi: x.loot_centi }]),
  );
  const abilityBuys = sum(
    result.record.loot_spent
      .filter((x) => x.node.startsWith("ability_upgrade:"))
      .map((x) => x.count),
  );
  if (p.role !== "tp") assert.equal(abilityBuys, 0);
  else assert(abilityBuys <= replaced);
  const tech = families.map(([, job]) => {
    const casts = (result.record.ultimates ?? []).filter((t) => t.job === job);
    return {
      job,
      count: casts.length,
      targets: sum(casts.map((t) => t.target_count)),
      effective: sum(casts.map((t) => t.effective_total)),
    };
  });
  return {
    name: p.name,
    seed,
    score: result.score,
    end: result.end_tick,
    won: result.won,
    depth: result.depth,
    nests: result.nests_destroyed,
    apex: result.apex_kills,
    kills: result.kills,
    downs: result.record.downs,
    arrivals: result.record.arrivals,
    spawned: result.record.spawned,
    reward,
    commands: replay.commands.length,
    maxHands,
    accepted: result.record.commands_accepted,
    rejected: result.record.rejected.length,
    scopeRejected,
    replaced,
    abilityBuys,
    spend,
    fields,
    tech,
    windows,
    hash: result.hash,
  };
}
const rows = [];
for (const p of preparations) {
  if (smoke && !["G0-skilled", "G1tp-skilled", "G1-aquamarine"].includes(p.name)) continue;
  for (const seed of smoke ? [1] : seeds) {
    const row = observe(p, seed);
    rows.push(row);
    console.log(
      JSON.stringify({
        name: row.name,
        seed,
        score: row.score,
        end: row.end,
        abilityBuys: row.abilityBuys,
        commands: row.commands,
        maxHands: row.maxHands,
        hash: row.hash,
      }),
    );
  }
}
assert.equal(rows.length, smoke ? 3 : 60);
const summary = [];
for (const p of preparations)
  for (const group of groups) {
    const matching = rows.filter((r) => r.name === p.name && group.includes(r.seed));
    if (!matching.length) continue;
    const compare = p.isGoddess
      ? p.name === "G1-iolite" || !p.grown
        ? "G0-iolite"
        : "G1-iolite"
      : p.role === "tp"
        ? "G1-skilled"
        : "G0-skilled";
    const paired = matching.flatMap((r) => {
      const ref = rows.find((x) => x.seed === r.seed && x.name === compare);
      return ref
        ? [
            {
              score: r.score - ref.score,
              end: r.end - ref.end,
              commands: r.commands - ref.commands,
            },
          ]
        : [];
    });
    const keys = [
      "score",
      "end",
      "depth",
      "nests",
      "apex",
      "kills",
      "downs",
      "arrivals",
      "spawned",
      "reward",
      "commands",
      "maxHands",
      "accepted",
      "rejected",
      "replaced",
      "abilityBuys",
    ];
    summary.push({
      name: p.name,
      group,
      n: matching.length,
      wins: matching.filter((r) => r.won).length,
      median: Object.fromEntries(keys.map((k) => [k, median(matching.map((r) => r[k]))])),
      spending: Object.fromEntries(
        [...new Set(matching.flatMap((r) => Object.keys(r.spend)))]
          .sort()
          .map((node) => [
            node,
            [
              sum(matching.map((r) => r.spend[node]?.count ?? 0)),
              sum(matching.map((r) => r.spend[node]?.centi ?? 0)),
            ],
          ]),
      ),
      // Per job: fielded run count, living seconds, max members, highest observed TP level per ability, realised cast/target/effect totals.
      byJob: families.map(([, job], i) => [
        job,
        matching.filter((r) => r.fields[i].first !== null).length,
        sum(matching.map((r) => r.fields[i].liveSeconds)),
        Math.max(...matching.map((r) => r.fields[i].max)),
        Object.fromEntries(
          [...new Set(matching.flatMap((r) => Object.keys(r.fields[i].offerLevels)))]
            .sort()
            .map((id) => [id, Math.max(...matching.map((r) => r.fields[i].offerLevels[id] ?? 0))]),
        ),
        sum(matching.map((r) => r.tech[i].count)),
        sum(matching.map((r) => r.tech[i].targets)),
        sum(matching.map((r) => r.tech[i].effective)),
      ]),
      windows: [600, 1800, 3000].flatMap((tick) => {
        const ws = matching.flatMap((r) => r.windows.filter((w) => w.tick === tick));
        return ws.length
          ? [
              {
                tick,
                n: ws.length,
                ...Object.fromEntries(
                  ["guildHp", "depth", "loot", "deployed", "enemyHp"].map((k) => [
                    k,
                    median(ws.map((w) => w[k])),
                  ]),
                ),
              },
            ]
          : [];
      }),
      comparedTo: compare,
      pairedN: paired.length,
      deltaMedian: paired.length
        ? Object.fromEntries(
            ["score", "end", "commands"].map((k) => [k, median(paired.map((r) => r[k]))]),
          )
        : null,
    });
  }
writeFileSync(
  cache + (smoke ? "/smoke.json" : "/record.json"),
  JSON.stringify(
    {
      source,
      rules: RULES_VERSION,
      node: process.version,
      smoke,
      groups,
      humanSeed,
      initialMp,
      purpose: {
        stage6:
          "same legal three-slot mixed Gold setup at growth zero vs MP growth and TP replacement; common five-member/income2 trunk differs from historical #137",
        stage7:
          "same grown Setup, normal per-seat derived seed, Iolite axis contrasts and matched 10 hands/min 1–4 sec cross-tier identities; independent skilled reference uses global limit30",
      },
      preparations: preparations.map((p) => ({
        name: p.name,
        role: p.role,
        identity: p.id,
        capacity: p.capacity,
        reaction: p.reaction,
        resolved: p.resolved,
        botSeeds: p.botSeeds,
        wallet: p.wallet,
        setupHash: sha(p.plan.setup),
      })),
      setup0: g0.plan.setup,
      setup1: g1.plan.setup,
      notes: [
        "Fielded living seconds and ability offer levels measure exposure and TP use, not every passive ability's realized combat effect. Technique record is realized target count/effect. MP effectiveness and enemy pressure remain open.",
        "All arms genuine profile purchases and normal mode. Comparison run mode has no human playtest; MP reward arithmetic is checked separately from existing Worker UI evidence.",
        "Ordinary goddess AI does not buy ability TP yet: #478 explicit debug comparison remains independent. TP arm substitutes same hand; actual command counts and spending may differ.",
        "No final value or human-superiority adoption. Existing #137/#486/#53/#154/#512 rows retained in their original rules and preparations.",
      ],
      rowsSha: sha(rows),
      summary,
      aggregateColumns: {
        spending: ["count", "TP_centi"],
        byJob: [
          "job",
          "fielded_runs",
          "living_seconds",
          "max_members",
          "max_TP_level_by_ability",
          "cast_count",
          "targets",
          "effective_total",
        ],
      },
      compactRowsColumns: [
        "name",
        "seed",
        "score",
        "end",
        "won",
        "depth",
        "nests",
        "commands",
        "accepted",
        "rejected",
        "replaced",
        "abilityBuys",
        "maxHands",
        "scopeRejected",
        "reward",
        "hash",
      ],
      compactRows: rows.map((r) => [
        r.name,
        r.seed,
        r.score,
        r.end,
        r.won,
        r.depth,
        r.nests,
        r.commands,
        r.accepted,
        r.rejected,
        r.replaced,
        r.abilityBuys,
        r.maxHands,
        r.scopeRejected,
        r.reward,
        r.hash,
      ]),
    },
    null,
    2,
  ) + "\n",
);
