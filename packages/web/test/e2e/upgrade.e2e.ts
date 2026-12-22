import { expect, test } from "@playwright/test";

test("default: the panel offers three purchases and no job change (#267)", async ({ page }) => {
  await page.goto("/?seed=1&setup=default");
  await page.getByRole("button", { name: "強化ツリー (U)" }).click();
  const panel = page.getByLabel("強化ツリー", { exact: true });
  await expect(panel.getByRole("button")).toHaveText([/^増員/, /^強化/, /^その場の復活/]);
  await expect(panel.getByText("転職")).toHaveCount(0);
});

test("squads_2: an empty squad cannot be upgraded or revived, and the buttons stay in place (#249)", async ({
  page,
}) => {
  await page.goto("/?seed=1&setup=squads_2");
  await page.getByRole("button", { name: "強化ツリー (U)" }).click();
  const panel = page.getByLabel("強化ツリー", { exact: true });
  const node = (name: RegExp) => panel.getByRole("button", { name });
  await expect(node(/^強化/)).toBeEnabled();
  await expect(node(/^その場の復活/)).toBeDisabled();
  await expect(panel.getByText("倒れている冒険者がいません")).toBeVisible();
  const before = await node(/^増員/).boundingBox();

  await page.getByRole("button", { name: /部隊2・/ }).click();
  await expect(node(/^強化/)).toBeDisabled();
  await expect(panel.getByText("部隊2に強化できる冒険者がいません")).toBeVisible();
  expect(await node(/^増員/).boundingBox()).toEqual(before);
});
