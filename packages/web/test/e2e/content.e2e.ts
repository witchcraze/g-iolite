import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { EV_ADV_HIT, EV_ADV_HIT_NEST } from "@g-iolite/core";
import type { WorkerRequest } from "@g-iolite/session";
import { expect, test } from "@playwright/test";
import { build, preview, type Plugin } from "vite";
import { EXTRA_JOB, EXTRA_JOB_PRESENTATION } from "../fixtures/extraContentRows.js";
import { drawAt, shown, startRender } from "./renderProbe.js";

/** Substitute only test data modules in a separate Vite build, including the actual worker. */
function fixtureData(root: string): Plugin {
  const coreIndex = resolve(root, "../core/dist/content/index.js");
  const webIndex = resolve(root, "src/contentPresentation.ts");
  return {
    name: "test-extra-content-rows",
    enforce: "pre",
    resolveId(source, importer) {
      if (importer === coreIndex && source === "./default.js") {
        return resolve(root, "test/fixtures/coreContent.ts");
      }
      if (importer === webIndex && source === "./presentationRows.js") {
        return resolve(root, "test/fixtures/presentationRows.ts");
      }
      return null;
    },
  };
}

test("a data-only new job runs through the actual worker, UI, texture and attack", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const root = resolve(import.meta.dirname, "../..");
  const outDir = await mkdtemp(resolve(tmpdir(), "giolite-content-test-"));
  let server: Awaited<ReturnType<typeof preview>> | undefined;
  try {
    // This isolated build cannot change the normal application's output or its content.
    await build({
      configFile: false,
      root,
      plugins: [fixtureData(root)],
      worker: { format: "es", plugins: () => [fixtureData(root)] },
      build: { outDir, emptyOutDir: true },
      logLevel: "warn",
    });
    server = await preview({
      configFile: false,
      root,
      build: { outDir },
      preview: { host: "127.0.0.1", port: 4175, strictPort: true },
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // The added row has no production unlock item; select it through the existing
    // worker start/Setup API in the separate build. No fake simulation or View.
    await page.addInitScript((job) => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
        if (message.type === "start" && message.config.setup !== undefined) {
          const setup = message.config.setup;
          post.call(this, {
            ...message,
            config: {
              ...message.config,
              speed: 10,
              setup: {
                ...setup,
                unlocked: { jobs: [job], abilities: [] },
                squad_jobs: [job],
                start: [{ squad: 1, job }],
                abilities: [],
              },
            },
          });
        } else {
          post.call(this, message);
        }
      };
    }, EXTRA_JOB.name);
    await startRender(page, "http://127.0.0.1:4175/?seed=1&setup=first_state", {
      job: EXTRA_JOB.name,
      hitKinds: [EV_ADV_HIT, EV_ADV_HIT_NEST],
    });
    const started = await page.evaluate(() => window.e2eRender.started!);
    expect(started.view.squads.map((squad) => squad.job)).toEqual([EXTRA_JOB.name]);
    expect(started.view.adventurers).toHaveLength(1);
    expect(started.view.adventurers[0]!.job).toBe(EXTRA_JOB.name);
    const squad = page.getByRole("button", {
      name: new RegExp(`部隊1・${EXTRA_JOB_PRESENTATION.label}`),
    });
    await expect(squad).toBeVisible();
    await expect(squad.locator(".icon-archer")).toHaveCount(1);
    const initial = await drawAt(page, 1000);
    expect(
      shown(initial.layers[9]!).some((shape) =>
        shape.paint.some(
          (paint) => paint.action === "fill" && paint.color === EXTRA_JOB_PRESENTATION.color,
        ),
      ),
    ).toBe(true);

    // The probe stops the real worker on the first attack by this job, after
    // delivering that unmodified event and View to the application's RunClient.
    // The render probe has intentionally paused the page's requestAnimationFrame.
    // Poll with a timer, not Playwright's default RAF polling.
    await page.waitForFunction(() => window.e2eRender.liveHit !== null, null, { polling: 50 });
    const hit = await page.evaluate(() => window.e2eRender.liveHit!);
    const adventurer = hit.view.adventurers.find((adv) => adv.job === EXTRA_JOB.name)!;
    expect(adventurer).toBeDefined();
    expect(
      hit.events.some(
        (event) =>
          (event.kind === EV_ADV_HIT || event.kind === EV_ADV_HIT_NEST) &&
          event.v1 === adventurer.id &&
          event.v3 > 0,
      ),
    ).toBe(true);
    const attack = await drawAt(page, 1070);
    // The actual ranged preset reuses the existing arrow texture and tint.
    expect(shown(attack.layers[10]!).some((shape) => shape.tint === 0xbbf7d0)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    // Do not leave a live preview or build artifact behind on CI failures.
    await page.close();
    if (server !== undefined) {
      if ("closeAllConnections" in server.httpServer) server.httpServer.closeAllConnections();
      await new Promise<void>((done) => server!.httpServer.close(() => done()));
    }
    await rm(outDir, { recursive: true, force: true });
  }
});
