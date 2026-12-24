import { expect, test } from "@playwright/test";

test("default: the panel offers three purchases and no job change (#267)", async ({ page }) => {
  await page.goto("/?mode=debug&seed=1&setup=default");
  await expect(page.locator(".buy-btn")).toHaveCount(3);
  const names = await page
    .locator(".buy-btn")
    .evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label")!.split(" ")[0]));
  expect(names).toEqual(["増員", "強化", "その場の復活"]);
  await expect(page.getByRole("button", { name: /転職/ })).toHaveCount(0);
});

test("squads_2: an undeployed squad cannot be upgraded or revived, and the buttons stay in place (#249, #388)", async ({
  page,
}) => {
  await page.goto("/?mode=debug&seed=1&setup=squads_2");
  const node = (name: RegExp) => page.getByRole("button", { name });
  await expect(node(/^強化/)).toBeEnabled();
  await expect(node(/^その場の復活.*倒れている冒険者がいません/)).toBeDisabled();
  const before = await node(/^増員/).boundingBox();

  await node(/部隊2・/).click();
  await expect(node(/^強化.*未出撃です/)).toBeDisabled();
  expect(await node(/^出撃/).boundingBox()).toEqual(before);
  await expect(node(/^その場の復活.*未出撃です/)).toBeDisabled();
});

test("the mouse on a picture says what it is, also on one that cannot be pressed (#130)", async ({
  page,
}) => {
  await page.goto("/?mode=debug&seed=1&setup=squads_2");
  const hint = page.getByRole("tooltip");
  const over = async (name: RegExp) => {
    const box = (await page.getByRole("button", { name }).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  };
  await expect(hint).toBeHidden();
  await over(/^強化/);
  await expect(hint).toHaveText(/^強化：部隊1の全員を1Lv強化.*費用 \d+ TP（灯火）$/);
  await over(/^その場の復活/);
  await expect(hint).toHaveText("その場の復活：倒れている冒険者がいません");
  await expect(hint).toBeInViewport({ ratio: 1 });
  await page.mouse.move(400, 200);
  await expect(hint).toBeHidden();
});
