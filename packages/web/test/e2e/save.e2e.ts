import type { WorkerRequest } from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";

/** The profile in the browser: it lasts, and nothing about it stops the game (#207). */
const KEY = "g-iolite.profile";
const SAVE = {
  schema_version: 2,
  stars: 4,
  opened: ["squads_2"],
  formation: { squad_jobs: ["warrior", "warrior"], abilities: [], goddess_squads: [2] },
};

test.beforeEach(async ({ page }) => {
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
});

const squads = (page: Page) => page.getByRole("button", { name: /部隊\d・/ });
const result = (page: Page) => page.getByRole("dialog", { name: "ラン結果の内訳" });
const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), KEY);

async function start(page: Page): Promise<void> {
  await page.getByRole("button", { name: "ランを始める" }).click();
}

async function openSaveDialog(page: Page) {
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  await result(page).getByRole("button", { name: "セーブデータ" }).click();
  return page.getByRole("dialog", { name: "セーブデータ" });
}

test("a save put in as text goes on after the page is opened again, with the stars of the runs", async ({
  page,
}) => {
  await page.goto("/");
  await start(page);
  await expect(squads(page)).toHaveCount(1);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  await expect(result(page).getByRole("button", { name: "リプレイ保存" })).toHaveCount(0);
  await expect(result(page).getByText(/シード|seed/i)).toHaveCount(0);
  const dialog = await openSaveDialog(page);
  const text = dialog.getByRole("textbox");
  // The end of the first run made the first save.
  expect(JSON.parse(await text.inputValue())).toMatchObject({ schema_version: 4, opened: [] });
  await text.fill("hello");
  await dialog.getByRole("button", { name: "読み込む" }).click();
  await expect(dialog.getByRole("status")).toContainText("読めません");
  await text.fill(JSON.stringify(SAVE));
  await dialog.getByRole("button", { name: "読み込む" }).click();

  // The page starts again from the save: its squads, and its goddess on squad 2 only.
  await start(page);
  await expect(squads(page)).toHaveCount(2);
  await expect(page.locator(".squad-btn.goddess-on")).toHaveCount(1);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const after = JSON.parse((await stored(page))!) as typeof SAVE;
  expect(after.stars).toBeGreaterThan(SAVE.stars);
  expect(after).toEqual({
    ...SAVE,
    schema_version: 4,
    stars: after.stars,
    formation: { ...SAVE.formation, goddess_ids: ["iolite", "iolite"] },
  });

  await page.reload();
  await start(page);
  await expect(squads(page)).toHaveCount(2);
  const again = await openSaveDialog(page);
  const shown = JSON.parse(await again.getByRole("textbox").inputValue()) as typeof SAVE;
  expect(shown.stars).toBeGreaterThan(after.stars);

  // A run picked in the address is for tests: it neither uses the save nor adds to it.
  const before = await stored(page);
  await page.goto("/?mode=debug&seed=1&setup=first_state");
  await expect(squads(page)).toHaveCount(1);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  expect(await stored(page)).toBe(before);
});

test("a save that cannot be read is told, kept, and does not stop the run", async ({ page }) => {
  await page.goto("/");
  await page.evaluate((key) => localStorage.setItem(key, "{broken"), KEY);
  await page.reload();
  const screen = page.getByRole("dialog", { name: "編成画面" });
  await expect(screen.getByRole("status")).toContainText("元のデータは残してあります");
  await screen.getByRole("button", { name: "セーブデータ" }).click();
  const dialog = page.getByRole("dialog", { name: "セーブデータ" });
  await expect(dialog.getByRole("textbox")).toHaveValue("{broken");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await start(page);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  expect(JSON.parse((await stored(page))!)).toMatchObject({ opened: [] });
  expect(await page.evaluate((key) => localStorage.getItem(`${key}.backup.1`), KEY)).toBe(
    "{broken",
  );
});

test("a browser that refuses to store anything still plays a whole run", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("denied", "SecurityError");
      },
    });
  });
  await page.goto("/");
  await expect(page.getByRole("dialog", { name: "編成画面" })).toContainText("保存できません");
  await start(page);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});
