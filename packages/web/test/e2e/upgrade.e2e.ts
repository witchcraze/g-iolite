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
