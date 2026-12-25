import {
  type WorkerRequest,
  type WorkerResponse,
  type SessionConfig,
  type GoddessTraceEntry,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import { installFixedWorkerClock } from "./fixedWorkerClock.js";

type Ended = Extract<WorkerResponse, { type: "ended" }>;
declare global {
  interface Window {
    trace451: {
      starts: SessionConfig[];
      started: number;
      adjutants?: readonly boolean[];
      reports: { tick: number; rows?: readonly GoddessTraceEntry[] }[];
      ends: Ended[];
      advance?: (ms: number) => void;
    };
  }
}

function hook(): void {
  const trace: Window["trace451"] = (window.trace451 = {
    starts: [],
    started: 0,
    reports: [],
    ends: [],
  });
  const hooked = new WeakSet<Worker>();
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (!hooked.has(this)) {
      hooked.add(this);
      this.addEventListener("message", (ev: MessageEvent<WorkerResponse>) => {
        const m = ev.data;
        if (m.type === "started") trace.started++;
        if (m.type === "adjutant_state") trace.adjutants = m.adjutantSquads;
        if (m.type === "tick" || m.type === "ended")
          trace.reports.push({
            tick: m.tick,
            ...(m.goddessDecisions !== undefined ? { rows: m.goddessDecisions } : {}),
          });
        if (m.type === "ended") trace.ends.push(m);
      });
    }
    if (message.type === "start") {
      trace.starts.push(structuredClone(message.config));
      trace.advance = (ms) => {
        post.call(this, { type: "e2e_clock_advance", ms } as unknown as WorkerRequest);
        post.call(this, { type: "set_speed", speed: 1 });
      };
    }
    post.call(this, message);
  };
}

async function launch(page: Page, preset: string, details: boolean, count: number): Promise<Ended> {
  await page.goto(`/?mode=debug&seed=1&setup=${preset}${details ? "&debug" : ""}`);
  await expect.poll(() => page.evaluate(() => window.trace451.started)).toBe(1);
  const cfg = (await page.evaluate(() => window.trace451.starts))[0]!;
  expect(cfg.traceGoddessDecisions).toBe(details ? true : undefined);
  const menu = page.getByRole("button", { name: "メニュー" });
  await menu.click();
  await page.getByRole("button", { name: "全女神 ON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.trace451.adjutants))
    .toEqual(Array(count).fill(true));
  await menu.click();
  await page.evaluate(() => window.trace451.advance!(1_000_000));
  await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible({
    timeout: 30_000,
  });
  const trace = await page.evaluate(() => ({
    reports: window.trace451.reports,
    ends: window.trace451.ends,
  }));
  expect(trace.ends).toHaveLength(1);
  const rows = trace.reports.flatMap((r) => r.rows ?? []);
  if (details) {
    expect(
      rows.some(
        (r) =>
          r.command !== undefined &&
          r.outcome === "accepted" &&
          r.index !== undefined &&
          r.purpose !== "unknown",
      ),
    ).toBe(true);
    expect(trace.reports.every((r) => (r.rows?.length ?? 0) <= 128)).toBe(true);
    const panel = page.locator('[aria-label="女神の判断ログ"]');
    const count = await panel.locator(".goddess-decision-row").count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(12);
    await expect(panel).toContainText("部隊");
    await expect(panel).toContainText("tick");
    if (preset === "jobs_silver_ultimate_goddess")
      expect(rows.some((r) => r.phase === "ultimate" && r.outcome === "accepted")).toBe(true);
    await page
      .getByRole("dialog", { name: "ラン結果の内訳" })
      .getByRole("button", { name: "もう一度遊ぶ" })
      .click();
    await expect.poll(() => page.evaluate(() => window.trace451.started)).toBe(2);
    await expect(panel.locator(".goddess-decision-row")).toHaveCount(0);
  } else {
    expect(trace.reports.every((r) => r.rows === undefined)).toBe(true);
    expect(rows).toEqual([]);
    await expect(page.locator('[aria-label="女神の判断ログ"]')).toHaveCount(0);
  }
  expect(trace.ends[0]!.replay).not.toHaveProperty("goddessDecisions");
  return trace.ends[0]!;
}

for (const [preset, count] of [
  ["jobs_silver_ultimate_goddess", 4],
  ["squads_8_trial", 8],
] as const) {
  test(`${count} squads: actual Worker goddess diagnostics and debug-only parity (#451)`, async ({
    page,
  }) => {
    await installFixedWorkerClock(page);
    await page.addInitScript(hook);
    const on = await launch(page, preset, true, count);
    const off = await launch(page, preset, false, count);
    expect(on.result).toEqual(off.result);
    expect(on.replay).toEqual(off.replay);
  });
}

test("normal URL ignores the debug request and never enables the trace (#451)", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.addInitScript(hook);
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await page.goto("/?mode=normal&debug");
  await page
    .getByRole("dialog", { name: "編成画面" })
    .getByRole("button", { name: "ランを始める" })
    .click();
  await expect.poll(() => page.evaluate(() => window.trace451.started)).toBe(1);
  expect(
    (await page.evaluate(() => window.trace451.starts))[0]!.traceGoddessDecisions,
  ).toBeUndefined();
  await expect(page.locator('[aria-label="女神の判断ログ"]')).toHaveCount(0);
  await page.evaluate(() => window.trace451.advance!(1000));
  await expect.poll(() => page.evaluate(() => window.trace451.reports.length)).toBeGreaterThan(0);
  expect(
    await page.evaluate(() => window.trace451.reports.every((r) => r.rows === undefined)),
  ).toBe(true);
});
