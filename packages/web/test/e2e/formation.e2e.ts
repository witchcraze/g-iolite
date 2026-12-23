import type { WorkerRequest } from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import { CHART_NAMES } from "../../src/chartRows.js";

const SQUADS_2_PRICE = 3;
const ITEMS = Object.keys(CHART_NAMES).length;

declare global {
  interface Window {
    /** The types of the messages the page sent to its Worker, in order. */
    e2eSent: string[];
  }
}

/** From the first visit to the second squad, with the stars of real runs (#168). */
const screen = (page: Page) => page.getByRole("dialog", { name: "編成画面" });
const squads = (page: Page) => page.getByRole("button", { name: /部隊\d・/ });
const openSquads2 = (page: Page) => screen(page).getByRole("button", { name: "部隊の数：2つ" });
const goddess = (page: Page, squad: number) =>
  screen(page).getByRole("button", { name: `部隊${squad}の女神` });

async function stars(page: Page): Promise<number> {
  const text = await screen(page)
    .getByText(/^星章：\d+$/)
    .textContent();
  return Number(text!.replace("星章：", ""));
}

test("a new player earns stars from the first state until the second squad opens", async ({
  page,
}) => {
  test.setTimeout(180_000);
  // Speeds the runs up, as in run.e2e.ts, and fixes their seed: some runs with only the
  // goddess playing score under 10, which gives no star.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
      const fast =
        message.type === "start"
          ? { ...message, config: { ...message.config, speed: 60, seed: 2 } }
          : message;
      post.call(this, fast);
    };
  });
  await page.goto("/");
  // The items, and one squad.
  await expect(screen(page).getByRole("listitem")).toHaveCount(ITEMS + 1);
  await expect(screen(page).getByRole("listitem").first()).toBeInViewport({ ratio: 1 });
  expect(await stars(page)).toBe(0);

  // Escape does not leave the player without a run and without the screen.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeVisible();

  // With the goddess of squad 1 on, since a run without any command gives next to nothing.
  await goddess(page, 1).click();
  let before = 0;
  while (before < SQUADS_2_PRICE) {
    await expect(openSquads2(page)).toBeDisabled();
    await screen(page).getByRole("button", { name: "ランを始める" }).click();
    await expect(squads(page)).toHaveCount(1);
    const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
    await expect(result).toBeVisible({ timeout: 30_000 });
    const earned = await result.getByText("もらった星章").locator("+ *").textContent();
    await result.getByRole("button", { name: "編成画面へ" }).click();
    const after = await stars(page);
    expect(after).toBeGreaterThan(before);
    expect(`+${after - before}`).toBe(earned);
    before = after;
  }

  // The goddess picked for squad 1 stays on when squad 2 comes, across a reload.
  await openSquads2(page).click();
  await expect(screen(page).getByRole("listitem").first()).toContainText("開いている");
  expect(await stars(page)).toBe(before - SQUADS_2_PRICE);
  await page.reload();
  expect(await stars(page)).toBe(before - SQUADS_2_PRICE);
  await expect(goddess(page, 1)).toHaveAttribute("aria-pressed", "true");
  await expect(goddess(page, 2)).toHaveAttribute("aria-pressed", "false");
  await screen(page).getByRole("button", { name: "ランを始める" }).click();
  await expect(squads(page)).toHaveCount(2);
  await expect(page.locator(".squad-btn.goddess-on")).toHaveAccessibleName(/部隊1/);
});

for (const width of [360, 412]) {
  test(`the screen fits a phone ${width}px wide, with buttons for a finger`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    // Both kinds of buttons: three squads, and items that are still to open.
    await page.addInitScript(() => {
      const formation = {
        squad_jobs: ["warrior", "warrior", "warrior"],
        abilities: [],
        goddess_squads: [],
      };
      const save = { schema_version: 1, stars: 0, opened: ["squads_2", "squads_3"], formation };
      localStorage.setItem("g-iolite.profile", JSON.stringify(save));
    });
    await page.goto("/");
    const box = (await screen(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await screen(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    // However long the list is, the way into a run is in sight.
    const start = screen(page).getByRole("button", { name: "ランを始める" });
    await expect(start).toBeInViewport({ ratio: 1 });
    const buttons = await screen(page).getByRole("button").all();
    // Two items are open; the squads have three buttons, and the actions two.
    expect(buttons).toHaveLength(ITEMS - 2 + 3 + 2);
    for (const button of buttons) {
      await button.scrollIntoViewIfNeeded();
      const b = (await button.boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(40);
      expect(b.x + b.width).toBeLessThanOrEqual(width);
    }
  });
}

test("the second of two quick presses does nothing on what the first brought up (#289)", async ({
  page,
}) => {
  // Tall, so that the map and not the panel at the bottom lies behind the button of the long list.
  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.addInitScript(() => {
    const formation = { squad_jobs: ["warrior"], abilities: [], goddess_squads: [] };
    const save = { schema_version: 1, stars: 1000, opened: [], formation };
    localStorage.setItem("g-iolite.profile", JSON.stringify(save));
    window.e2eSent = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
      window.e2eSent.push(message.type);
      post.call(this, message);
    };
  });
  await page.goto("/");
  const sent = () => page.evaluate(() => window.e2eSent);

  // Neither right away nor later does the key that opened an item start a run.
  await openSquads2(page).press("Enter");
  await expect(screen(page).getByRole("listitem").first()).toContainText("開いている");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await expect(screen(page)).toBeVisible();
  expect(await sent()).toEqual([]);

  // The map lies behind the button that starts a run.
  const start = (await screen(page).getByRole("button", { name: "ランを始める" }).boundingBox())!;
  const at = [start.x + start.width / 2, start.y + start.height / 2] as const;
  await page.mouse.click(...at);
  await page.waitForTimeout(250);
  const behind = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, at);
  expect(behind).toBe("CANVAS");
  await page.mouse.click(...at);
  await page.waitForTimeout(600);
  expect(await sent()).toEqual(["start"]);
  // A press of its own gives the order.
  await page.mouse.click(...at);
  await expect.poll(sent).toEqual(["start", "command"]);
});
