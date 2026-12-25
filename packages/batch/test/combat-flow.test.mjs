import { expect, test } from "vitest";
import {
  EV_ARRIVE,
  EV_KILL,
  EV_ULTIMATE_HIT,
  EV_ULTIMATE_HEAL,
  EV_GUILD_HIT,
} from "@g-iolite/core";
import {
  compactRecord,
  flowAccumulator,
  FLOW_PROBE,
  rate,
  ratio,
} from "../experiments/combat-flow.mjs";

test("stock and applied HP reconcile, including persistent contact, old removal, healing, and caps", () => {
  const a = flowAccumulator();
  const event = (kind, a1, b = 0, c = 0) => a.event(10, kind, a1, b, c);
  // Initialization events before open already belong to stock.
  event(FLOW_PROBE.recruited, 100);
  a.open({
    tick: 0,
    enemyHp: 100,
    enemyCount: 2,
    allyNominal: 10,
    enemyNominal: 20,
    allyHp: 120,
    guildHp: 50,
  });
  event(109, 200, 2000); // already scaled HP, not x weight again
  event(110, 50); // apex actual HP delta
  event(101, 0, 120);
  event(107, 70); // applied, not raw
  event(108, 40, 30); // burst requested/applied
  event(EV_ULTIMATE_HIT, 1, 5, 60);
  event(EV_KILL, 5);
  event(EV_ARRIVE, 9); // persistent contact only
  event(EV_GUILD_HIT, 9, 70, 25); // guild damage already capped
  event(EV_ARRIVE, 8);
  event(FLOW_PROBE.departed, 8, 90, 1000); // old remove, not kill
  event(111, 20);
  event(112, 5);
  event(FLOW_PROBE.damaged, 180, 110);
  event(106, 1, 30);
  event(FLOW_PROBE.heal, 1, 20);
  event(EV_ULTIMATE_HEAL, 1, 1, 10);
  event(FLOW_PROBE.recruited, 30);
  event(FLOW_PROBE.upgraded, 15);
  event(FLOW_PROBE.revived, 80);
  const stock = {
    tick: 19,
    enemyHp: 100,
    enemyCount: 1,
    allyNominal: 25,
    enemyNominal: 0,
    allyHp: 165,
    guildHp: 0,
  };
  const row = a.close(stock, 20);
  expect([
    row.enemyHpResidual,
    row.enemyCountResidual,
    row.allyHpResidual,
    row.guildResidual,
  ]).toEqual([0, 0, 0, 0]);
  expect(row.flow).toMatchObject({
    kills: 1,
    contacts: 2,
    departedCount: 1,
    spawnWeight: 2000,
    allyRawDamage: 180,
    allyDamage: 110,
    heal: 20,
  });
  expect(row.rates.basicDamageUse).toBe(100 / 160);
  expect(row.rates.healUse).toBe(20 / 30);
  const next = a.close({ ...stock, tick: 20, enemyHp: 99 }, 1);
  expect(next.enemyHpResidual).toBe(-1); // unknown loss stays unknown
  expect(next.rates.basicDamageUse).toBeNull();
  expect(next.rates.healUse).toBeNull();
  expect(next.flow.kills).toBe(0);
});

test("unavailable denominator is missing, actual zero rate stays zero", () => {
  expect(rate(0, 10)).toBe(0);
  expect(rate(0, 0)).toBeNull();
  expect(ratio(0, 1)).toBe(0);
  expect(ratio(0, 0)).toBeNull();
  expect(ratio(5, 0)).toBeNull();
});

test("compaction preserves every measured row and explicit no-measurement denominators", () => {
  const measured = { minute: 3, n: 1, stock: [0], flow: [1], rates: [null], rate_n: [0] };
  const absent = { minute: 5, n: 0, stock: [null], flow: [null], rates: [null], rate_n: [0] };
  const pair = [3, 1, 0, null, 2, 4];
  const original = {
    summaries: [{ timeline: [measured, absent] }],
    pairs: [{ timeline: [pair, [5, 0, null, null, null, null]] }],
    checks: { rows_sha256: "unchanged" },
  };
  const result = compactRecord(original);
  expect(result.summaries[0].timeline).toEqual([measured, { minute: 5, n: 0 }]);
  expect(result.pairs[0].timeline).toEqual([pair, [5, 0]]);
  expect(result.checks).toEqual(original.checks);
  expect(original.summaries[0].timeline[1]).toEqual(absent);
  expect(() =>
    compactRecord({ ...original, summaries: [{ timeline: [{ ...absent, stock: [0] }] }] }),
  ).toThrow();
});
