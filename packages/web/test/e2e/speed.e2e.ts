import { expect, test, type Page } from "@playwright/test";

/** The fast-forward (#132), on a desktop and on a phone held upright. */
const speedButton = (page: Page) => page.getByRole("button", { name: /^速さ \d倍/ });

/** Game seconds that pass while the test waits `ms`. */
async function secondsIn(page: Page, ms: number): Promise<number> {
  const read = async () => {
    const text = await page
      .locator('.hud-label:text-is("経過時間") + .hud-value')
      .evaluate((el) => [el.textContent, performance.now()] as const);
    const [minutes, seconds] = text[0]!.split(":");
    return { game: Number(minutes) * 60 + Number(seconds), real: text[1] };
  };
  const from = await read();
  await page.waitForTimeout(ms);
  const to = await read();
  return ((to.game - from.game) * ms) / (to.real - from.real);
}

for (const [name, viewport] of [
  ["desktop", { width: 1280, height: 720 }],
  ["phone", { width: 360, height: 640 }],
] as const) {
  test(`${name}: the speed button makes the run faster, and orders still work`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    // A run that lasts: the first steps' guild falls in under a minute if nobody guards it (#133).
    await page.goto("/?seed=1&setup=default&debug");
    await expect(page.locator("#stage-root canvas")).toBeVisible();
    await expect(speedButton(page)).toHaveAccessibleName(/^速さ 1倍/);
    await expect(speedButton(page)).toBeInViewport({ ratio: 1 });
    expect(await secondsIn(page, 2000)).toBeLessThan(3);

    await speedButton(page).click();
    await expect(speedButton(page)).toHaveAccessibleName(/^速さ 2倍/);
    await page.keyboard.press("f");
    await expect(speedButton(page)).toHaveAccessibleName(/^速さ 4倍/);
    expect(await secondsIn(page, 2000)).toBeGreaterThan(6);

    // At the right edge, which the debug panel never covers, however many forecasts it lists.
    await page.locator("#stage-root").click({ position: { x: viewport.width - 20, y: 200 } });
    await expect(page.getByText("部隊1へ移動を指示")).toBeVisible();
    await page
      .getByRole("button", { name: /^女神: OFF/ })
      .first()
      .click();
    await expect(page.locator(".squad-btn.goddess-on")).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath(`speed-${name}.png`) });

    await speedButton(page).click();
    await expect(speedButton(page)).toHaveAccessibleName(/^速さ 1倍/);
    expect(await secondsIn(page, 2000)).toBeLessThan(3);
  });
}
