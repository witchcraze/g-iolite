import type {
  CommandInput,
  WorkerRequest,
  WorkerResponse,
  SessionRejection,
} from "@g-iolite/session";
import { expect, test } from "@playwright/test";

type State = Extract<WorkerResponse, { type: "started" | "tick" }>;
type Ack = Extract<WorkerResponse, { type: "command_ack" }>;

/** Hooks real Worker messages to check the exact intention and resulting state. */
declare global {
  interface Window {
    e2eDeploy: {
      commands: CommandInput[];
      acks: Ack[];
      rejections: SessionRejection[];
      state: State | null;
      pauses: number[];
      ended: boolean;
    };
  }
}

/**
 * Let the real Worker run only while waiting for a purchase to take effect.
 * An unassisted members_2 run at 4x can end in about 13 seconds of wall time;
 * slow headless UI actions must not advance it to the end before the next buy.
 * This changes only the test's clock speed, not any production setup/commands.
 */
function traceDeployment(): void {
  const trace: Window["e2eDeploy"] = (window.e2eDeploy = {
    commands: [],
    acks: [],
    rejections: [],
    state: null,
    pauses: [],
    ended: false,
  });
  const send = Worker.prototype.postMessage;
  let goal: { squad: number; members: number } | null = null;
  const speed = (worker: Worker, value: number) =>
    send.call(worker, { type: "set_speed", speed: value } satisfies WorkerRequest);
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "start") {
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        const data = event.data;
        if (data.type === "command_ack") trace.acks.push(data);
        if (data.type === "ended") trace.ended = true;
        if (data.type === "tick" || data.type === "ended") {
          trace.rejections.push(...(data.rejections ?? []));
        }
        if (data.type === "started" || data.type === "tick") {
          trace.state = data;
          if (goal !== null && data.view.squads[goal.squad - 1]!.members >= goal.members) {
            goal = null;
            trace.pauses.push(data.tick);
            speed(this, 0.001);
          }
        }
      });
      send.call(this, { ...message, config: { ...message.config, speed: 0.001 } });
      return;
    }
    // Forward the actual UI command before advancing the clock. The Worker
    // itself accepts, spends TP, deploys/recruits and emits the new View.
    send.call(this, message);
    if (message.type === "command") {
      const cmd = message.command;
      trace.commands.push(cmd);
      if (cmd.type === "buy" && (cmd.node === "deploy" || cmd.node === "recruit")) {
        goal = {
          squad: cmd.squad,
          members: (trace.state?.view.squads[cmd.squad - 1]?.members ?? 0) + 1,
        };
        speed(this, 1);
      }
    }
    if (message.type === "set_squad_adjutant" && message.adjutant !== null) {
      goal = { squad: message.squad, members: 1 };
      speed(this, 1);
    }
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
  const initial = await page.evaluate(() => window.e2eDeploy.state!.view);
  expect(initial.loot).toBe(300);
  expect(initial.squads.map((s) => s.members)).toEqual([1, 0, 0, 0]);
  await squad(3).click();
  await expect(purchase()).toBeDisabled();
  await squad(2).click();
  await expect(purchase()).toHaveAccessibleName(/^出撃/);
  await expect(purchase().getByText("出撃", { exact: true })).toBeVisible();
  const initialBox = await purchase().boundingBox();
  await purchase().click();
  await expect
    .poll(() => page.evaluate(() => window.e2eDeploy.acks))
    .toMatchObject([{ queued: true }]);
  await expect(squad(2)).toHaveAccessibleName(/戦士 1人/);
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(1);
  const deployed = await page.evaluate(() => window.e2eDeploy.state!.view);
  expect(deployed.squads.map((s) => s.members)).toEqual([1, 1, 0, 0]);
  expect(deployed.loot).toBe(initial.loot - initial.deploy_cost);
  await expect(purchase()).toHaveAccessibleName(/^増員/);
  await expect(purchase()).toBeEnabled();
  expect(await purchase().boundingBox()).toEqual(initialBox);
  await purchase().click();
  await expect
    .poll(() => page.evaluate(() => window.e2eDeploy.acks))
    .toMatchObject([{ queued: true }, { queued: true }]);
  await expect(squad(2)).toHaveAccessibleName(/戦士 2人/);
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(2);
  const recruited = await page.evaluate(() => window.e2eDeploy.state!.view);
  expect(recruited.squads.map((s) => s.members)).toEqual([1, 2, 0, 0]);
  expect(recruited.loot).toBe(deployed.loot - deployed.recruit_cost);
  expect(await page.evaluate(() => window.e2eDeploy.commands)).toEqual([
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
  const trace = await page.evaluate(() => window.e2eDeploy);
  expect(trace.state?.view.squads.map((s) => s.deployed)).toEqual([true, true, true, false]);
  expect(trace.state?.view.squads.map((s) => s.members)).toEqual([1, 2, 1, 0]);
  expect(trace.state?.view.loot).toBe(recruited.loot - recruited.deploy_cost);
  expect(trace.pauses).toHaveLength(3);
  expect(trace.commands).toHaveLength(2);
  expect(trace.rejections).toEqual([]);
  expect(trace.ended).toBe(false);
});
