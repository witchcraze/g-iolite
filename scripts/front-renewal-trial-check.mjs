// #500: small actual-core comparison, not a final balance acceptance test.
// Reproduce after ordinary workspace build.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import console from "node:console";
import { RULES_VERSION, TICKS_PER_MINUTE, runSim, within } from "@g-iolite/core";
import { play, botSeed } from "@g-iolite/batch";
import { resolveSetupPreset } from "@g-iolite/session";

const bronze = resolveSetupPreset("guild_attack_trial");
assert.deepEqual(resolveSetupPreset("front_renewal_trial"), {
  ...bronze,
  front_renewal_trial: true,
});
const goldBase = resolveSetupPreset("jobs_gold");
const gold = {
  ...goldBase,
  nest_composition: true,
  guild_attack_trial: true,
  tuning: { ...goldBase.tuning, strong_max_percent: 0 },
};
const cases = [
  {
    name: "bronze",
    setup: bronze,
    groups: [
      [1, 2, 3],
      [101, 102, 103],
    ],
  },
  { name: "gold", setup: gold, groups: [[1], [101]] },
];
const roles = ["gather_mix", "skilled_human"];
const rows = [];
for (const c of cases)
  for (const group of c.groups)
    for (const role of roles)
      for (const seed of group)
        for (const on of [false, true]) {
          const setup = on ? { ...c.setup, front_renewal_trial: true } : c.setup;
          const origins = new Map(),
            gone = new Map(),
            stale = new Map();
          let oldPeak = 0,
            latestPeak = 0,
            ringPeak = 0,
            nearPeak = 0,
            livePeak = 0;
          const { run, inputs } = play(role, setup, seed, botSeed(1, role), (v) => {
            const current = new Set(v.nests.map((n) => n.id));
            for (const n of v.nests)
              if (!origins.has(n.id))
                origins.set(n.id, { ring: v.nest_ring, small: n.small, pos: { ...n.pos } });
            for (const [id, origin] of origins)
              if (!current.has(id) && !gone.has(id)) gone.set(id, origin);
            // Exact point matches are a proxy for travel toward an expired target,
            // not a claim about intent. Count only while no currently live nest
            // happens to share the old position.
            for (const [id, o] of gone) {
              if (v.nests.some((n) => n.pos.x === o.pos.x && n.pos.y === o.pos.y)) continue;
              const count = v.squads.filter(
                (q) => q.deployed && q.point.x === o.pos.x && q.point.y === o.pos.y,
              ).length;
              if (count) stale.set(id, (stale.get(id) ?? 0) + count);
            }
            ringPeak = Math.max(ringPeak, v.nest_ring);
            livePeak = Math.max(livePeak, v.nests.length);
            latestPeak = Math.max(
              latestPeak,
              v.nests.filter((n) => !n.small && origins.get(n.id).ring === v.nest_ring).length,
            );
            oldPeak = Math.max(
              oldPeak,
              v.nests.filter((n) => n.small || origins.get(n.id).ring < v.nest_ring).length,
            );
            if (v.tick % TICKS_PER_MINUTE === 0)
              nearPeak = Math.max(
                nearPeak,
                v.enemies.filter((e) => within(e.pos, v.guild, 600)).length,
              );
          });
          const { result: res } = run,
            r = res.record;
          assert.deepEqual(runSim({ seed, setup }, inputs), res);
          assert.equal(r.loot_nests_centi, undefined);
          assert.equal(livePeak <= 6, true);
          const natural = (r.nest_renewals ?? []).filter((n) => n.end_kind === "natural");
          for (const n of natural) {
            assert(n.end_tick >= n.stop_reservations_at);
            assert(!r.nests_destroyed.some((x) => x.nest === n.nest));
          }
          const gross = r.loot_time_centi + r.loot_kills_centi;
          const spent = r.loot_spent.reduce((s, x) => s + x.loot_centi, 0);
          assert.equal(Math.trunc((r.loot_start_centi + gross - spent) / 100), res.loot);
          rows.push({
            prep: c.name,
            seed,
            role,
            on,
            score: res.score,
            won: +res.won,
            end: res.end_tick,
            depth: res.depth,
            gross,
            spent,
            active: res.nests_destroyed,
            natural: natural.length,
            notices: r.nest_renewals?.length ?? 0,
            pending: r.nest_renewals?.filter((n) => n.end_kind === undefined).length ?? 0,
            natural_delay_max: Math.max(
              0,
              ...natural.map((n) => n.end_tick - n.stop_reservations_at),
            ),
            expired_target_ticks: natural.reduce((s, n) => s + (stale.get(n.nest) ?? 0), 0),
            spawned: r.spawned,
            decided: r.spawn_decided,
            drop: r.spawn_renewal_dropped ?? 0,
            livePeak,
            latestPeak,
            oldPeak,
            ringPeak,
            nearPeak,
            hash: res.hash,
          });
        }
const columns = Object.keys(rows[0]).filter(
  (x) => !["prep", "seed", "role", "on", "hash"].includes(x),
);
const groups = [];
for (const c of cases)
  for (const group of c.groups)
    for (const role of roles) {
      const a = rows.filter(
          (r) => r.prep === c.name && group.includes(r.seed) && r.role === role && !r.on,
        ),
        b = rows.filter(
          (r) => r.prep === c.name && group.includes(r.seed) && r.role === role && r.on,
        );
      assert.deepEqual(
        a.map((r) => r.seed),
        b.map((r) => r.seed),
      );
      groups.push({
        prep: c.name,
        seeds: group,
        role,
        control: columns.map((k) => a.map((r) => r[k])),
        trial: columns.map((k) => b.map((r) => r[k])),
      });
    }
console.log(
  JSON.stringify({
    rules: RULES_VERSION,
    runs: rows.length,
    rawSha: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    columns,
    groups,
  }),
);
