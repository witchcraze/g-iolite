import assert from "node:assert/strict";
import test from "node:test";
import { formatMeasurementRecord, survivingSnapshot } from "./carry-comparison-summary.mjs";

test("minute survival excludes exact-boundary loss and never includes terminal View", () => {
  const r = {
    run: { result: { end_tick: 600, won: false } },
    snapshots: [
      [1, 10, 100],
      [2, 20, 1],
    ],
  };
  assert.equal(survivingSnapshot(r, 1), undefined);
  assert.deepEqual(survivingSnapshot(r, 0), [1, 10, 100]);
  r.run.result.end_tick++;
  assert.deepEqual(survivingSnapshot(r, 1), [2, 20, 1]);
  r.run.result.end_tick = 9000;
  r.run.result.won = true;
  assert.equal(survivingSnapshot(r, 15), undefined);
});

test("compact measurement table formatting preserves JSON values and rows", () => {
  const value = {
    metrics: [
      ["reactive", [100, 1, 2, 4], null],
      ["gather", [0, null, null, null], false],
    ],
    note: "測定",
    extra: {},
  };
  const formatted = formatMeasurementRecord(value);
  assert.deepEqual(JSON.parse(formatted), value);
  assert(formatted.includes('["reactive",[100,1,2,4],null]'));
});
