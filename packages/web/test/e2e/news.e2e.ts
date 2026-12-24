import { EV_APEX_FORECAST } from "@g-iolite/core";
import { Session, resolveSetupPreset, type SessionStepReport } from "@g-iolite/session";
import { expect, test } from "@playwright/test";
import { drawAt, onScreen, startRender, tickMessage } from "./renderProbe.js";

const SEED = 17;
const FORECAST_TICK = 521;
/** The home camera keeps 600 world units of room around a forecast (mapScale.ts). */
const MARK_ROOM = 600;
const GODDESS = { kind: "apprentice_goddess" } as const;

function forecast(): { previous: SessionStepReport; current: SessionStepReport } {
  const session = new Session({
    seed: SEED,
    setup: resolveSetupPreset("squads_4"),
    adjutants: { 1: GODDESS, 2: GODDESS, 3: GODDESS, 4: GODDESS },
  });
  let previous = session.stepOnce();
  while (previous.tick < FORECAST_TICK) {
    const current = session.stepOnce();
    if (current.tick === FORECAST_TICK) return { previous, current };
    previous = current;
  }
  throw new Error("forecast fixture did not reach its tick");
}

test.use({ viewport: { width: 780, height: 360 } });

test("a phone held sideways draws the announced 灯喰い outside the news and control panels (#297)", async ({
  page,
}) => {
  const { previous, current } = forecast();
  expect(previous.view.apexes).toEqual([]);
  expect(current.events.some((event) => event.kind === EV_APEX_FORECAST)).toBe(true);
  const apex = current.view.apexes[0]!;
  expect(apex.present).toBe(false);
  await startRender(page, `/?mode=debug&seed=${SEED}&setup=squads_4`);

  await drawAt(page, 2000, tickMessage(previous, true));
  const before = await drawAt(page, 3200);
  const beforeNews = (await page.locator(".info-lasting").boundingBox())!;
  const beforeAt = onScreen(before, apex.pos);
  // With the wider map the old seed-4 fixture no longer puts the forecast
  // above the guild. Seed 17 makes the unadjusted camera hide it under the top
  // of the screen/news, so the test exercises a real camera adjustment.
  expect(beforeAt.y - MARK_ROOM * before.world.scale).toBeLessThan(
    beforeNews.y + beforeNews.height + 12,
  );

  await drawAt(page, 3300, tickMessage(current));
  // The forecast also changes the HTML news. Give its ResizeObserver a fixed
  // frame before advancing the 1,200ms camera transition.
  await drawAt(page, 3300);
  const frame = await drawAt(page, 4500);
  const marks = frame.layers[6]!;
  expect(marks.kind).toBe("graphics");
  expect(marks.visible && marks.renderable).toBe(true);
  const forecastFill = marks.paint.find(
    (paint) => paint.action === "fill" && paint.color === 0xfef08a,
  );
  const circle = forecastFill?.paths.find((path) => path.action === "circle");
  expect(circle?.data).toEqual([apex.pos.x, apex.pos.y, 680, null]);
  expect(marks.paint.some((paint) => paint.action === "stroke" && paint.color === 0xfacc15)).toBe(
    true,
  );

  // Project the center actually supplied to the renderer, not a value inferred
  // by sending commands and waiting an arbitrary two real seconds.
  const at = onScreen(frame, { x: circle!.data[0] as number, y: circle!.data[1] as number });
  const afterNews = (await page.locator("#info-panel").boundingBox())!;
  const control = (await page.locator("#control-panel").boundingBox())!;
  const lasting = (await page.locator(".info-lasting").boundingBox())!;
  const freeTop = Math.min(lasting.y + lasting.height + 12, control.y / 2);
  const margin = MARK_ROOM * frame.world.scale;
  // A center alone could still be visible to the right of the news even if
  // the home camera forgot to include the apex's box. Require the reserved
  // space around the mark to fit as well, within half a CSS pixel of rounding.
  expect(at.y - margin).toBeGreaterThanOrEqual(freeTop - 0.5);
  expect(at.y + margin).toBeLessThanOrEqual(control.y + 0.5);
  expect(at.x - margin).toBeGreaterThanOrEqual(-0.5);
  expect(at.x + margin).toBeLessThanOrEqual(frame.screen.width + 0.5);
  expect(at.x > afterNews.x + afterNews.width || at.y > afterNews.y + afterNews.height).toBe(true);
  expect(at.x).toBeGreaterThan(0);
  expect(at.x).toBeLessThan(frame.screen.width);
  expect(at.y).toBeGreaterThan(0);
  expect(at.y).toBeLessThan(control.y);
});
