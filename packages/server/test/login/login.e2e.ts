import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createRequestListener } from "../../src/app.js";
import { LoginApi } from "../../src/login/loginApi.js";
import { ProfileApi } from "../../src/profileApi.js";
import { MemoryShortTermStore } from "../../src/shortTerm/memoryShortTermStore.js";
import { loadStaticFiles } from "../../src/staticFiles.js";
import { MemoryStore } from "../../src/store/memoryStore.js";
import { startFakeProvider, type FakeProvider } from "./fakeProvider.js";

const CLIENT_DIR = fileURLToPath(new URL("../../../web/dist/app", import.meta.url));

/** Login in a real browser: its cookies, redirects, and the page (#209). */
let provider: FakeProvider;
let server: Server;
let origin: string;

test.beforeEach(async () => {
  provider = await startFakeProvider();
  server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  const store = new MemoryStore();
  const login = new LoginApi({
    publicOrigin: origin,
    providers: [provider.config("google"), provider.config("microsoft")],
    store,
    shortTerm: new MemoryShortTermStore(),
  });
  server.on(
    "request",
    createRequestListener(loadStaticFiles(CLIENT_DIR), {
      login,
      profile: new ProfileApi(login, store),
    }),
  );
});

test.afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await provider.close();
});

const loginButton = (page: Page) => page.getByRole("button", { name: "ログイン", exact: true });
const logoutButton = (page: Page) => page.getByRole("button", { name: "ログアウト" });

/** Leaves the formation screen, which every visit starts with (#168). */
async function startRun(page: Page): Promise<void> {
  await page.getByRole("button", { name: "ランを始める" }).click();
}

async function goThroughProvider(page: Page, name = "Google"): Promise<void> {
  await loginButton(page).click();
  await page.getByRole("link", { name: `${name} でログイン` }).click();
}

/** The game is there and a run goes on, whatever happened to the login. */
async function expectRunning(page: Page): Promise<void> {
  await expect(page.locator("#stage-root canvas")).toBeVisible();
  await expect(page.locator("#hud")).toContainText(/0?0:0[1-9]/);
}

test("a new player logs in, is asked about the age once, and logs out", async ({
  page,
  browser,
}) => {
  await page.goto(origin);
  await startRun(page);
  await goThroughProvider(page);
  const question = page.getByRole("dialog", { name: "13歳以上ですか？" });
  await question.getByRole("button", { name: "はい、13歳以上です" }).click();
  await expect(logoutButton(page)).toBeVisible();
  await page.reload();
  await expect(logoutButton(page)).toBeVisible();
  await expect(question).toBeHidden();

  const elsewhere = await browser.newPage();
  await elsewhere.goto(origin);
  await startRun(elsewhere);
  await goThroughProvider(elsewhere);
  await expect(logoutButton(elsewhere)).toBeVisible();
  await elsewhere.close();

  await startRun(page);
  await logoutButton(page).click();
  await expect(loginButton(page)).toBeVisible();
  await expectRunning(page);
});

test("a player who says no goes on as a guest", async ({ page }) => {
  await page.goto(origin);
  await startRun(page);
  await goThroughProvider(page, "Microsoft");
  await page.getByRole("button", { name: "いいえ" }).click();
  await expect(loginButton(page)).toBeVisible();
  await startRun(page);
  await expectRunning(page);
});

test("a failed login is told once, and the game goes on", async ({ page }) => {
  await page.goto(origin);
  await startRun(page);
  provider.fault = "signature";
  await goThroughProvider(page);
  await expect(page.getByRole("dialog", { name: "編成画面" })).toContainText(
    "ログインできませんでした",
  );
  expect(new URL(page.url()).search).toBe("");
  await startRun(page);
  await expect(loginButton(page)).toBeVisible();
  await expectRunning(page);
});

test("a session that ended does not stop the page", async ({ page, context }) => {
  await page.goto(origin);
  await startRun(page);
  await goThroughProvider(page);
  await page.getByRole("button", { name: "はい、13歳以上です" }).click();
  await expect(logoutButton(page)).toBeVisible();
  await context.clearCookies();
  await startRun(page);
  await expectRunning(page);
  await logoutButton(page).click();
  await expect(loginButton(page)).toBeVisible();
});

test("the keys of the game do nothing behind the dialog", async ({ page }) => {
  await page.goto(origin);
  await startRun(page);
  await loginButton(page).click();
  const dialog = page.getByRole("dialog", { name: "ログイン" });
  await page.keyboard.press("u");
  await expect(page.locator("#upgrade-panel")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("u");
  await expect(page.locator("#upgrade-panel")).toBeVisible();
});
