/** The server's answer to GET /api/me (0002 §9.3). */
export interface Account {
  /** "confirm_age": the login worked, and the question about the age is still open. */
  readonly status: "guest" | "confirm_age" | "member";
  /** The providers this server is set up for; none means that there is no login. */
  readonly providers: readonly string[];
}

const NO_LOGIN: Account = { status: "guest", providers: [] };
const TIMEOUT_MS = 5_000;

const PROVIDER_LABELS: ReadonlyMap<string, string> = new Map([
  ["google", "Google"],
  ["microsoft", "Microsoft"],
]);

/**
 * Asks the server who is logged in. The game is also served as plain files, so
 * no server, an error, or an answer of another kind all mean: no login here.
 */
export async function fetchAccount(fetcher: typeof fetch = fetch): Promise<Account> {
  try {
    const res = await fetcher("/api/me", { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = (res.ok ? await res.json() : null) as Partial<Account> | null;
    const { status, providers } = body ?? {};
    if (
      (status === "guest" || status === "confirm_age" || status === "member") &&
      Array.isArray(providers)
    ) {
      return { status, providers: providers.filter((p) => PROVIDER_LABELS.has(p)) };
    }
  } catch {
    // Offline, too slow, or a page instead of JSON.
  }
  return NO_LOGIN;
}

/**
 * Takes the mark of a failed login out of the address, so that a reload does
 * not tell of it again. Returns null when there is none.
 */
export function withoutLoginFailure(href: string): string | null {
  const url = new URL(href);
  if (url.searchParams.get("login") !== "failed") {
    return null;
  }
  url.searchParams.delete("login");
  return url.href;
}

function button(label: string, onClick: () => void, className = "hud-button"): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.textContent = label;
  el.addEventListener("click", onClick);
  return el;
}

/**
 * The way in and out of login: one line below the run status, and one dialog.
 * Shows nothing where there is no login, and never stands between a guest and
 * the game.
 */
export class AccountController {
  private readonly lineEl = document.createElement("div");
  private readonly dialogEl = document.createElement("dialog");
  private account: Account = NO_LOGIN;

  constructor(
    root: HTMLElement,
    private readonly onProblem: (message: string) => void,
  ) {
    this.lineEl.className = "account-line";
    this.dialogEl.className = "account-dialog";
    this.dialogEl.setAttribute("aria-labelledby", "account-dialog-title");
    // The keys of the game must not act behind the dialog.
    this.dialogEl.addEventListener("keydown", (event) => event.stopPropagation());
    root.append(this.lineEl, this.dialogEl);
  }

  async start(): Promise<void> {
    await this.refresh();
    if (this.account.status === "confirm_age") {
      this.askAge();
    }
  }

  private async refresh(): Promise<void> {
    this.account = await fetchAccount();
    const { status, providers } = this.account;
    if (status === "member") {
      const label = document.createElement("span");
      label.textContent = "ログイン中";
      this.lineEl.replaceChildren(
        label,
        button("ログアウト", () => void this.post("/api/logout", "ログアウトできませんでした。")),
      );
    } else if (status === "confirm_age") {
      this.lineEl.replaceChildren(button("ログインを続ける", () => this.askAge()));
    } else if (providers.length > 0) {
      this.lineEl.replaceChildren(button("ログイン", () => this.chooseProvider()));
    } else {
      this.lineEl.replaceChildren();
    }
  }

  private chooseProvider(): void {
    const links = this.account.providers.map((name) => {
      const link = document.createElement("a");
      link.className = "hud-button primary";
      link.href = `/api/login/${name}`;
      link.textContent = `${PROVIDER_LABELS.get(name)} でログイン`;
      return link;
    });
    this.open(
      "ログイン",
      "ログインしなくても、このまま最後まで遊べます。ログインに進むと、いまのランは終わります。",
      [...links, button("やめる", () => this.dialogEl.close())],
    );
  }

  private askAge(): void {
    const answer = (path: string) => (): void => {
      this.dialogEl.close();
      void this.post(path, "ログインできませんでした。もう一度ログインしてください。");
    };
    this.open(
      "13歳以上ですか？",
      "ログインできるのは13歳以上の人です。遊ぶだけなら年齢は問いません。",
      [
        button("はい、13歳以上です", answer("/api/login/confirm-age"), "hud-button primary"),
        button("いいえ", answer("/api/login/decline-age")),
      ],
    );
  }

  private open(title: string, text: string, actions: readonly HTMLElement[]): void {
    const titleEl = document.createElement("h2");
    titleEl.id = "account-dialog-title";
    titleEl.textContent = title;
    const textEl = document.createElement("p");
    textEl.textContent = text;
    const actionsEl = document.createElement("div");
    actionsEl.className = "account-actions";
    actionsEl.append(...actions);
    this.dialogEl.replaceChildren(titleEl, textEl, actionsEl);
    this.dialogEl.showModal();
  }

  private async post(path: string, problem: string): Promise<void> {
    const ok = await fetch(path, { method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS) }).then(
      (res) => res.ok,
      () => false,
    );
    if (!ok) {
      this.onProblem(problem);
    }
    await this.refresh();
  }
}
