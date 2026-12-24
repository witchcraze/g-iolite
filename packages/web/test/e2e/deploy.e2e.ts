import type { CommandInput, WorkerRequest, WorkerResponse } from "@g-iolite/session";
import { expect, test } from "@playwright/test";

/** Hooks real Worker messages to check the exact intention and resulting state. */
declare global {
  interface Window {
    e2eDeployCommands: CommandInput[];
    e2eDeployState: Extract<WorkerResponse, { type: "started" | "tick" }> | null;
  }
}

function traceDeployment(): void {
  window.e2eDeployCommands = [];
  window.e2eDeployState = null;
  const send = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "start") {
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        if (event.data.type === "started" || event.data.type === "tick") {
          window.e2eDeployState = event.data;
        }
      });
      send.call(this, { ...message, config: { ...message.config, speed: 4 } });
      return;
    }
    if (message.type === "command") window.e2eDeployCommands.push(message.command);
    send.call(this, message);
  };
}

test("one purchase button deploys then recruits; the assigned goddess can deploy next (#388)", async ({
  page,
}) => {
  await page.addInitScript(traceDeployment);
  await page.goto("/?seed=2&setup=members_2");
  const squad = (id: number) => page.getByRole("button", { name: new RegExp(`^部隊${id}・`) });
  const purchase = () => page.locator(".buy-btn").first();
  await expect(squad(2)).toHaveAccessibleName(/未出撃.*次に出撃可/);
  await squad(3).click();
  await expect(purchase()).toBeDisabled();
  await squad(2).click();
  await expect(purchase()).toHaveAccessibleName(/^出撃/);
  await expect(purchase().getByText("出撃", { exact: true })).toBeVisible();
  const initialBox = await purchase().boundingBox();
  await purchase().click();
  await expect(squad(2)).toHaveAccessibleName(/戦士 1人/);
  await expect(purchase()).toHaveAccessibleName(/^増員/);
  await expect(purchase()).toBeEnabled();
  expect(await purchase().boundingBox()).toEqual(initialBox);
  await purchase().click();
  await expect(squad(2)).toHaveAccessibleName(/戦士 2人/);
  expect(await page.evaluate(() => window.e2eDeployCommands)).toEqual([
    { type: "buy", squad: 2, node: "deploy" },
    { type: "buy", squad: 2, node: "recruit" },
  ]);
  await squad(3).click();
  await expect(purchase()).toHaveAccessibleName(/^出撃/);
  await page
    .getByRole("button", { name: /^アイオライト: OFF/ })
    .first()
    .click();
  await expect(purchase()).toBeDisabled();
  await expect(purchase()).toHaveAccessibleName(/操作中/);
  // The actual Worker advances and the assigned goddess purchases its first member.
  await expect(squad(3)).toHaveAccessibleName(/戦士 1人/, { timeout: 10_000 });
  await expect(squad(4)).toHaveAccessibleName(/次に出撃可/);
  await expect(purchase()).toHaveAccessibleName(/^増員/);
  await expect(purchase()).toBeDisabled();
  expect(
    await page.evaluate(() => window.e2eDeployState?.view.squads.map((s) => s.deployed)),
  ).toEqual([true, true, true, false]);
  expect(await page.evaluate(() => window.e2eDeployCommands)).toHaveLength(2);
});
