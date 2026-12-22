import { expect, test } from "@playwright/test";

test("first_state: the panel shows that nobody can become a warrior, and why (#199)", async ({
  page,
}) => {
  await page.goto("/?seed=1&setup=first_state");
  await page.getByRole("button", { name: "強化ツリー (U)" }).click();
  const panel = page.getByLabel("強化ツリー", { exact: true });
  await expect(panel.getByRole("button", { name: "戦士", exact: true })).toBeDisabled();
  await expect(panel.getByText("戦士に転職できる冒険者がいません")).toBeVisible();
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
