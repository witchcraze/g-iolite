// #356: actual Chromium Worker vs Node, both completely uninstrumented.
// Vite and Playwright versions are pinned in the existing web workspace.
// Run serially, without other simulation tasks competing for the machine.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { cpus, platform, arch } from "node:os";
import { fileURLToPath } from "node:url";
import process from "node:process";
import console from "node:console";
import { chromium } from "playwright";
import { build } from "vite";
import { botSeedStr } from "../dist/index.js";
import { sha } from "./carry-comparison.mjs";
import { sourceObjects } from "./base-pressure.mjs";
import { simulate } from "./carry-load-worker.mjs";
const workerPath = "packages/batch/experiments/carry-load-worker.mjs";
const path = fileURLToPath(import.meta.url);
const selected = process.argv[2]?.split(",").map(Number);
const executablePath = process.argv[3];
assert(selected?.length && selected.every((n) => Number.isInteger(n) && n > 0));
const dir = ".cache/356/confirm-" + selected.join("-");
const m = JSON.parse(readFileSync(dir + "/manifest.json", "utf8"));
for (const [k, v] of Object.entries(sourceObjects())) assert.deepEqual(m.source[k], v);
const output = await build({
  configFile: false,
  logLevel: "warn",
  build: {
    write: false,
    minify: false,
    target: "esnext",
    lib: { entry: workerPath, formats: ["es"] },
  },
});
const bundles = (Array.isArray(output) ? output : [output])
  .flatMap((o) => o.output)
  .filter((o) => o.type === "chunk");
assert.equal(bundles.length, 1, "worker must be a self-contained JS module");
const source = bundles[0].code;
const server = createServer((req, res) => {
  if (req.url === "/worker.js") {
    res.setHeader("Content-Type", "text/javascript");
    res.end(source);
  } else if (req.url === "/") {
    res.setHeader("Content-Type", "text/html");
    res.end("<!doctype html><title>isolated carry benchmark</title>");
  } else {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
let browser;
try {
  browser = await chromium.launch(
    executablePath ? { executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage"] } : {},
  );
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  await page.evaluate(() => {
    globalThis.carryBenchWorker = new globalThis.Worker("/worker.js", { type: "module" });
  });
  const browserRun = (input) =>
    page.evaluate(
      (input) =>
        new Promise((ok, fail) => {
          const w = globalThis.carryBenchWorker;
          w.onmessage = ({ data }) => (data.error ? fail(Error(data.error)) : ok(data));
          w.onerror = (e) => fail(Error(e.message));
          w.postMessage(input);
        }),
      input,
    );
  const rows = [];
  const preps = ["goddess-loot150", "goddess-loot600", "goddess-loot2400"];
  const bots = ["gather_mix", "reactive", "skilled_human"];
  const caps = [0, ...selected];
  const seeds = [1, 101];
  const repeats = 7;
  const expected = new Map();
  for (const prep of preps)
    for (const cap of caps) {
      const c = m.cases.find((c) => c.prep === prep && c.cap === cap);
      assert(c);
      const data = readFileSync(dir + "/" + c.file);
      assert.equal(sha(data), c.sha256);
      for (const r of JSON.parse(data).filter(
        (r) => bots.includes(r.run.bot) && seeds.includes(r.run.seed),
      )) {
        expected.set([prep, cap, r.run.bot, r.run.seed].join(":"), r.run.result);
      }
    }
  const run = async (prep, cap, bot, seed, repeat, record) => {
    const setup = m.cases.find((c) => c.prep === prep && c.cap === cap).setup;
    const input = { setup, bot, seed, bseed: botSeedStr(1, bot) };
    const ref = expected.get([prep, cap, bot, seed].join(":"));
    assert(ref);
    // Alternate order between repeats; no simultaneous runs.
    let browserResult, nodeResult, nodeCpuUs;
    const nodeRun = () => {
      const before = process.cpuUsage();
      const result = simulate(input);
      const cpu = process.cpuUsage(before);
      nodeCpuUs = cpu.user + cpu.system;
      return result;
    };
    if (repeat % 2 === 1) {
      browserResult = await browserRun(input);
      nodeResult = nodeRun();
    } else {
      nodeResult = nodeRun();
      browserResult = await browserRun(input);
    }
    assert.deepEqual(nodeResult.result, ref);
    assert.deepEqual(browserResult.result, ref);
    assert.equal(nodeResult.steps, browserResult.steps);
    if (record)
      rows.push({
        prep,
        cap,
        bot,
        seed,
        repeat,
        steps: nodeResult.steps,
        hash: ref.hash,
        node_ms: nodeResult.ms,
        node_cpu_us: nodeCpuUs,
        browser_ms: browserResult.ms,
      });
  };
  // Warm every cap in each workload first; rotate cap order by repeat.
  // Seven rounds fixed before this measurement after a noisy three-round pilot.
  for (const prep of preps)
    for (const bot of bots) for (const cap of caps) await run(prep, cap, bot, 1, 0, false);
  for (let repeat = 0; repeat < repeats; repeat++) {
    for (const prep of preps)
      for (const bot of bots)
        for (const seed of seeds) {
          for (let i = 0; i < caps.length; i++)
            await run(prep, caps[(i + repeat) % caps.length], bot, seed, repeat, true);
        }
    console.log("repeat", repeat, "rows", rows.length);
  }
  const out = {
    source: m.source,
    confirm_directory: dir,
    measured_at: new Date().toISOString(),
    browser: browser.version(),
    browser_executable: executablePath ? "explicit local Chromium" : "Playwright pinned Chromium",
    ...(executablePath ? { browser_executable_sha256: sha(readFileSync(executablePath)) } : {}),
    runtime: process.version,
    platform: platform(),
    arch: arch(),
    cpu: cpus()[0]?.model,
    logical_cpus: cpus().length,
    bundle_sha256: sha(source),
    script_sha256: sha(readFileSync(path)),
    worker_script_sha256: sha(readFileSync(workerPath)),
    warmups: preps.length * bots.length * caps.length,
    repeats,
    rows,
  };
  writeFileSync(dir + "/load.json", JSON.stringify(out, null, 2) + "\n");
} finally {
  await browser?.close();
  server.close();
}
