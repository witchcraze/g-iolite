import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultSetup, newSim, runSim, type Setup } from "@g-iolite/core";
import {
  SESSION_REJECT_ADJUTANT_ACTIVE,
  SESSION_REJECT_ADJUTANT_ULTIMATE_SCOPE,
  Session,
  adjutantKindForPreset,
  SETUP_PRESET_NAMES,
  SessionWorkerHost,
  replaySession,
  resolveSetupPreset,
  type WorkerClock,
  type WorkerMessagePort,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import {
  RunClient,
  allAdjutantsOn,
  type ClientMessagePort,
  type RunClientState,
} from "../src/client.js";
import { ControlPanel, type ControlCallbacks, type ControlUiState } from "../src/controlPanel.js";
import { DebugPanel } from "../src/debugPanel.js";
import { DEFAULT_CONTROL_BINDINGS, resolveKeyAction } from "../src/controls.js";
import { extractForecasts } from "../src/forecasts.js";
import {
  abilityTpEffectText,
  formatCentiLoot,
  formatGameTime,
  goddessLabel,
  goddessRoleLabel,
  rejectReasonInfo,
  squadPower,
} from "../src/labels.js";
import { InfoPanel, alertsOf } from "../src/infoPanel.js";
import { NoticeLog } from "../src/log.js";
import { ResultModalController } from "../src/resultModal.js";
import { debugRunSearch, generateRunSeed, parseRunUrl } from "../src/url.js";

const HERE_UI = dirname(fileURLToPath(import.meta.url));

function createStructuredClonePortPair(): {
  clientPort: ClientMessagePort;
  workerPort: WorkerMessagePort;
} {
  const clientListeners = new Set<(event: { readonly data: unknown }) => void>();
  const workerListeners = new Set<(event: { readonly data: unknown }) => void>();

  const clientPort: ClientMessagePort = {
    postMessage(message: WorkerRequest) {
      const cloned = structuredClone(message);
      for (const listener of workerListeners) {
        listener({ data: cloned });
      }
    },
    addEventListener(_type, listener) {
      clientListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      clientListeners.delete(listener);
    },
  };

  const workerPort: WorkerMessagePort = {
    postMessage(message: WorkerResponse) {
      const cloned = structuredClone(message);
      for (const listener of clientListeners) {
        listener({ data: cloned });
      }
    },
    addEventListener(_type, listener) {
      workerListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      workerListeners.delete(listener);
    },
  };

  return { clientPort, workerPort };
}

class FakeWorkerClock implements WorkerClock {
  private nowMs = 0;
  private nextId = 1;
  private readonly intervals = new Map<number, { cb: () => void; ms: number }>();
  private readonly timeouts = new Map<number, () => void>();

  now(): number {
    return this.nowMs;
  }

  setInterval(cb: () => void, ms: number): number {
    const id = this.nextId++;
    this.intervals.set(id, { cb, ms });
    return id;
  }

  clearInterval(id: unknown): void {
    this.intervals.delete(id as number);
  }

  setTimeout(cb: () => void): number {
    const id = this.nextId++;
    this.timeouts.set(id, cb);
    return id;
  }

  clearTimeout(id: unknown): void {
    this.timeouts.delete(id as number);
  }

  step(deltaMs: number): void {
    this.nowMs += deltaMs;
    for (const entry of [...this.intervals.values()]) {
      entry.cb();
    }
    while (this.timeouts.size > 0) {
      const pending = [...this.timeouts.entries()];
      this.timeouts.clear();
      for (const [, cb] of pending) {
        cb();
      }
    }
  }
}

describe("URL parsing and run seed generation", () => {
  it("defaults to normal and ignores test query fields unless debug mode is explicit", () => {
    const normal = {
      mode: "normal",
      autoStart: false,
      ignoredDebugParams: false,
      explicitSeed: null,
      setupPreset: "default",
      seedWasInvalid: false,
      setupWasInvalid: false,
      debug: false,
    };
    expect(parseRunUrl("")).toEqual(normal);
    for (const mode of [
      "",
      "mode=normal&",
      "mode=other&",
      "mode=debug&mode=normal&",
      "mode=DEBUG&",
    ]) {
      expect(parseRunUrl(`?${mode}seed=42&setup=jobs_gold&debug`)).toEqual({
        ...normal,
        ignoredDebugParams: true,
      });
    }
    const debug = {
      ...normal,
      mode: "debug",
    };
    expect(parseRunUrl("?mode=normal&seed=42&setup=jobs_gold_ultimate")).toEqual({
      ...normal,
      ignoredDebugParams: true,
    });
    expect(parseRunUrl("?mode=debug")).toEqual(debug);
    expect(parseRunUrl("?mode=debug&seed=42&setup=first_play")).toEqual({
      ...debug,
      autoStart: true,
      explicitSeed: 42,
      setupPreset: "first_play",
    });
    expect(parseRunUrl("?mode=debug&setup=first_state")).toEqual({
      ...debug,
      autoStart: true,
      setupPreset: "first_state",
    });
    expect(parseRunUrl("?mode=debug&seed=abc&setup=unknown")).toEqual({
      ...debug,
      autoStart: true,
      seedWasInvalid: true,
      setupWasInvalid: true,
    });
    expect(parseRunUrl("?mode=debug&debug")).toEqual({
      ...debug,
      autoStart: true,
      debug: true,
    });
    expect(parseRunUrl(debugRunSearch("jobs_gold", " 42 ", true))).toEqual({
      ...debug,
      autoStart: true,
      explicitSeed: 42,
      setupPreset: "jobs_gold",
      debug: true,
    });
    expect(parseRunUrl(debugRunSearch("default", "", false))).toEqual({
      ...debug,
      autoStart: true,
    });

    const generated = generateRunSeed();
    expect(Number.isSafeInteger(generated)).toBe(true);
    expect(generated).toBeGreaterThan(0);
  });

  it("ignores raw site normalization flags, only the named debug preparation opts in (#590)", () => {
    const normal = parseRunUrl("?mode=normal&setup=territory_site_strike_guild_normalized");
    expect(normal.mode).toBe("normal");
    expect(normal.setupPreset).toBe("default");
    expect(normal.ignoredDebugParams).toBe(true);
    expect(
      parseRunUrl(
        "?mode=debug&setup=territory_site_strike_trial&territory_site_strike_guild_normalized=true",
      ),
    ).toEqual(parseRunUrl("?mode=debug&setup=territory_site_strike_trial"));
    expect(
      parseRunUrl(
        "?mode=debug&setup=territory_site_strike_guild_normalized&territory_site_strike_guild_normalized=false",
      ),
    ).toEqual(parseRunUrl("?mode=debug&setup=territory_site_strike_guild_normalized"));
  });

  it.each(SETUP_PRESET_NAMES)("starts a run from ?mode=debug&setup=%s (#206)", (preset) => {
    const parsed = parseRunUrl(`?mode=debug&setup=${preset}`);
    expect(parsed).toEqual({
      mode: "debug",
      autoStart: true,
      ignoredDebugParams: false,
      explicitSeed: null,
      setupPreset: preset,
      seedWasInvalid: false,
      setupWasInvalid: false,
      debug: false,
    });
    expect(parseRunUrl(`?mode=debug&setup=${preset.toUpperCase()}`).setupPreset).toBe(preset);

    const setup = resolveSetupPreset(parsed.setupPreset);
    const { clientPort, workerPort } = createStructuredClonePortPair();
    const clock = new FakeWorkerClock();
    const host = new SessionWorkerHost(workerPort, clock);
    const client = new RunClient(clientPort, {}, adjutantKindForPreset(parsed.setupPreset));
    // Same explicit mode as main.ts; ranged candidate may never omit debug provenance.
    client.start({ seed: 1, setup, playMode: parsed.mode });
    client.setAllAdjutants(true);
    for (let i = 0; i < 100; i++) {
      clock.step(100);
    }

    const state = client.getState();
    expect(state.error).toBeNull();
    expect(state.status).toBe("running");
    expect(state.tick).toBeGreaterThan(0);
    expect(state.setup).toEqual(setup);
    expect(state.view!.squads).toHaveLength(setup.squad_jobs.length);
    expect(allAdjutantsOn(state)).toBe(true);
    client.dispose();
    host.dispose();
  });

  it("opts into the new goddess profile only with the explicit ability TP trial", () => {
    expect(
      parseRunUrl("?mode=debug&setup=ability_tp_trial&goddess=shared_ability_tp").goddessTrial,
    ).toBe("shared_ability_tp");
    expect(
      parseRunUrl("?mode=debug&setup=ability_growth_trial&goddess=shared_ability_tp"),
    ).toMatchObject({ goddessTrialWasInvalid: true });
    expect(
      parseRunUrl("?mode=normal&setup=ability_tp_trial&goddess=shared_ability_tp").goddessTrial,
    ).toBeUndefined();
  });

  it("only opts into the escort and multifront twins in explicit debug", () => {
    for (const name of [
      "shared_escort_control",
      "shared_escort",
      "shared_multifront_control",
      "shared_multifront",
    ] as const) {
      expect(
        parseRunUrl(debugRunSearch("jobs_silver_ultimate_goddess", "1", true, name)),
      ).toMatchObject({ mode: "debug", goddessTrial: name });
      const normal = parseRunUrl(`?mode=normal&goddess=${name}`);
      expect(normal.goddessTrial).toBeUndefined();
      expect(normal.ignoredDebugParams).toBe(true);
    }
  });

  it("named roster growth uses only fixed known choices in explicit debug mode", () => {
    const search = debugRunSearch("stage7_goddess_trial", "1", true, {
      id: "mica",
      growth: { capacity: 2, reaction: 1 },
    });
    expect(parseRunUrl(search)).toMatchObject({
      mode: "debug",
      rosterTrial: { id: "mica", growth: { capacity: 2, reaction: 1 } },
      setupPreset: "stage7_goddess_trial",
      debug: true,
    });
    expect(parseRunUrl("?mode=debug&goddess=iolite").rosterTrial).toEqual({
      id: "iolite",
      growth: { capacity: 0, reaction: 0 },
    });
    for (const query of [
      "goddess=unknown&capacity=1",
      "goddess=mica&capacity=4",
      "goddess=mica&reaction=-1",
      "goddess=mica&capacity=1&capacity=1",
      "goddess=mica&goddess=iolite",
      "goddess=mica&reaction=1.0",
      "goddess=split_basic&capacity=0",
      "capacity=3",
    ])
      expect(parseRunUrl(`?mode=debug&${query}`)).toMatchObject({ goddessTrialWasInvalid: true });
    const normal = parseRunUrl("?mode=normal&goddess=garnet&capacity=3&reaction=3&debug");
    expect(normal.mode).toBe("normal");
    expect(normal.ignoredDebugParams).toBe(true);
    expect(normal.rosterTrial).toBeUndefined();
    expect(normal.goddessTrial).toBeUndefined();
    expect(parseRunUrl("?mode=debug&goddess=split_basic").goddessTrial).toBe("split_basic");
  });

  it("profiled goddess trial is explicit debug-only and accepts only known unambiguous choices", () => {
    for (const search of [
      "?goddess=shared_basic",
      "?mode=normal&goddess=shared_tactical",
      "?mode=debug&mode=normal&goddess=split_basic",
    ]) {
      const parsed = parseRunUrl(search);
      expect(parsed.mode).toBe("normal");
      expect(parsed.ignoredDebugParams).toBe(true);
      expect(parsed.goddessTrial).toBeUndefined();
    }
    expect(parseRunUrl(debugRunSearch("squads_20_trial", "1", false, "split_basic"))).toMatchObject(
      { mode: "debug", goddessTrial: "split_basic", setupPreset: "squads_20_trial" },
    );
    for (const search of [
      "?mode=debug&goddess=__proto__",
      "?mode=debug&goddess=shared_basic&goddess=shared_basic",
    ])
      expect(parseRunUrl(search)).toMatchObject({ goddessTrialWasInvalid: true });
  });

  it("does not take the name of an object's built-in property for a setup (#206)", () => {
    for (const name of ["constructor", "tostring", "__proto__"]) {
      expect(parseRunUrl(`?mode=debug&setup=${name}`)).toMatchObject({
        setupPreset: "default",
        setupWasInvalid: true,
        debug: false,
      });
    }
  });
});

describe("configurable keyboard controls and leveled notice log", () => {
  it("resolves default and customized key bindings", () => {
    expect(resolveKeyAction("1")).toEqual({ kind: "select_squad", squad: 1 });
    expect(resolveKeyAction("4")).toEqual({ kind: "select_squad", squad: 4 });
    // One kind of move (#126) and purchases that are always there (#129): nothing to switch.
    for (const key of ["M", "r", "u"]) {
      expect(resolveKeyAction(key)).toBeNull();
    }
    expect(resolveKeyAction("g")).toEqual({ kind: "gather_guild" });
    expect(resolveKeyAction("a")).toEqual({ kind: "toggle_squad_adjutant" });
    expect(resolveKeyAction("A", DEFAULT_CONTROL_BINDINGS, { shiftKey: true })).toEqual({
      kind: "toggle_all_adjutants",
    });
    expect(resolveKeyAction("f")).toEqual({ kind: "next_speed" });
    expect(resolveKeyAction("z")).toBeNull();

    const custom = { ...DEFAULT_CONTROL_BINDINGS, gatherGuildKey: "x" };
    expect(resolveKeyAction("x", custom)).toEqual({ kind: "gather_guild" });
  });

  it("filters entries by log level and preserves newest-first order", () => {
    const log = new NoticeLog(10);
    log.push("info", 10, "移動指示");
    log.push("warn", 20, "TPが足りません");
    log.push("error", 30, "手数の上限に達しました");

    expect(log.visibleEntries().map((e) => e.level)).toEqual(["error", "warn", "info"]);

    log.setLevelVisible("info", false);
    expect(log.visibleEntries().map((e) => e.level)).toEqual(["error", "warn"]);

    log.toggleLevel("warn");
    expect(log.visibleEntries().map((e) => e.level)).toEqual(["error"]);
    expect(log.allEntries()).toHaveLength(3);
  });
});

describe("RunClient playable commands, rejections, forecasts, and replay determinism", () => {
  it("records move, run, and buy commands from the same ?seed= URL and reproduces identical hashes on replay", () => {
    const parsed = parseRunUrl("?mode=debug&seed=42&setup=default");
    expect(parsed.explicitSeed).toBe(42);
    const setup = resolveSetupPreset(parsed.setupPreset);

    const runWithScript = () => {
      const { clientPort, workerPort } = createStructuredClonePortPair();
      const clock = new FakeWorkerClock();
      const host = new SessionWorkerHost(workerPort, clock);
      const client = new RunClient(clientPort);

      client.start({ seed: parsed.explicitSeed!, setup, playMode: parsed.mode });
      expect(client.getState().setup).not.toBeNull();

      // Tick 0: combat move (戦闘あり移動) toward small nest
      const v0 = client.getState().view!;
      const smallNest = v0.nests.find((n) => n.small) ?? v0.nests[0]!;
      expect(client.sendCommand({ type: "move", squad: 1, point: smallNest.pos })).toBe(true);
      clock.step(100);

      // Tick 1: non-combat move (戦闘なし移動) back toward guild
      expect(client.sendCommand({ type: "run", squad: 1, point: v0.guild })).toBe(true);
      clock.step(100);

      // Wait until enough loot accumulates for recruit + upgrade, then buy from upgrade tree
      for (let i = 0; i < 400 && client.getState().status === "running"; i++) {
        clock.step(100);
      }
      expect(client.sendCommand({ type: "buy", squad: 1, node: "recruit" })).toBe(true);
      clock.step(100);
      expect(client.sendCommand({ type: "buy", squad: 1, node: "upgrade" })).toBe(true);
      clock.step(100);

      // Advance to run end
      for (let i = 0; i < 9100 && client.getState().status === "running"; i++) {
        clock.step(100);
      }

      const finalState = client.getState();
      client.dispose();
      host.dispose();
      return finalState;
    };

    const run1 = runWithScript();
    const run2 = runWithScript();

    expect(run1.status).toBe("ended");
    expect(run1.result).not.toBeNull();
    expect(run1.replay!.play_mode).toBe("debug");
    expect(run1.replay!.commands.map((c) => c.type)).toEqual(["move", "run", "buy", "buy"]);
    expect(run1.replay!.command_sources).toEqual(["player", "player", "player", "player"]);

    // Identical URL + identical commands => identical result hash
    expect(run2.result!.hash).toBe(run1.result!.hash);
    expect(run2.result!.score).toBe(run1.result!.score);
    expect(run2.replay!.commands).toEqual(run1.replay!.commands);

    // Direct @g-iolite/core replay verification matches bit-for-bit
    const replayed = runSim(
      { seed: run1.replay!.seed, setup: run1.replay!.setup },
      run1.replay!.commands,
    );
    expect(replayed.hash).toBe(run1.result!.hash);
    expect(replayed.score).toBe(run1.result!.score);
  });

  it("surfaces core command_cap rejection reason via onRejections without client-side rule math", () => {
    const { clientPort, workerPort } = createStructuredClonePortPair();
    const clock = new FakeWorkerClock();
    const host = new SessionWorkerHost(workerPort, clock);
    const seenReasons: string[] = [];

    const client = new RunClient(clientPort, {
      onRejections: (rejections) => {
        for (const r of rejections) {
          seenReasons.push(r.reason);
        }
      },
    });

    client.start({ seed: 7 });
    const guild = client.getState().view!.guild;

    // Issue 32 valid move commands in the same minute (cap is 30/min)
    for (let i = 0; i < 32; i++) {
      client.sendCommand({ type: "move", squad: 1, point: { x: guild.x + i, y: guild.y } });
    }
    clock.step(100);

    expect(seenReasons).toEqual(["command_cap", "command_cap"]);
    expect(rejectReasonInfo("command_cap").level).toBe("error");
    expect(client.getState().view!.commands_used).toBe(client.getState().view!.command_cap);

    client.dispose();
    host.dispose();
  });

  it("extracts enemy spawn, nest, and Hikui forecasts strictly before they appear", () => {
    // The guild holds until the ring widens, which is when more nests are announced.
    const setup = { ...defaultSetup(), tuning: { guild_durability: 1_000_000 } };
    const session = new Session({ seed: 1, setup });
    let sawSpawnForecast = false;
    let sawNestForecast = false;
    let sawApexForecast = false;

    for (let t = 0; t < 6000 && !session.over(); t++) {
      const report = session.stepOnce();
      const forecasts = extractForecasts(report.view);
      for (const f of forecasts) {
        if (f.kind === "spawn" && f.remainingTicks > 0) {
          sawSpawnForecast = true;
        }
        if (f.kind === "nest" && f.remainingTicks > 0) {
          sawNestForecast = true;
        }
        if (f.kind === "apex" && f.remainingTicks > 0) {
          sawApexForecast = true;
        }
      }
      if (sawSpawnForecast && sawNestForecast && sawApexForecast) {
        break;
      }
    }

    expect(sawSpawnForecast).toBe(true);
    expect(sawNestForecast).toBe(true);
    expect(sawApexForecast).toBe(true);
    expect(formatGameTime(9000)).toBe("15:00.0");
    expect(formatCentiLoot(12345)).toBe("123");
  });
});

class FakeTextNode {
  textContent: string;
  constructor(text: string) {
    this.textContent = text;
  }
}

class FakeClassList {
  private readonly classes = new Set<string>();
  private readonly owner: FakeElement;

  constructor(owner: FakeElement) {
    this.owner = owner;
  }

  syncFromString(value: string): void {
    this.classes.clear();
    for (const part of value.split(/\s+/)) {
      if (part.length > 0) {
        this.classes.add(part);
      }
    }
  }

  toggle(token: string, force?: boolean): boolean {
    const add = force ?? !this.classes.has(token);
    if (add) {
      this.classes.add(token);
    } else {
      this.classes.delete(token);
    }
    this.owner.syncClassName();
    return add;
  }

  add(token: string): void {
    this.classes.add(token);
    this.owner.syncClassName();
  }

  remove(token: string): void {
    this.classes.delete(token);
    this.owner.syncClassName();
  }

  contains(token: string): boolean {
    return this.classes.has(token);
  }

  toString(): string {
    return [...this.classes].join(" ");
  }
}

class FakeElement {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  private readonly nodes: (FakeElement | FakeTextNode)[] = [];
  readonly classList: FakeClassList;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  hidden = false;
  disabled = false;
  type = "";
  private _className = "";
  private _textContent = "";

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  get className(): string {
    return this._className;
  }

  set className(value: string) {
    this._className = value;
    this.classList.syncFromString(value);
  }

  syncClassName(): void {
    this._className = this.classList.toString();
  }

  get textContent(): string {
    if (this.nodes.length === 0) {
      return this._textContent;
    }
    return this.nodes.map((n) => n.textContent).join("");
  }

  set textContent(value: string) {
    this.nodes.length = 0;
    this.children.length = 0;
    this._textContent = value;
  }

  set innerHTML(value: string) {
    if (value === "") {
      this.nodes.length = 0;
      this.children.length = 0;
      this._textContent = "";
    }
  }

  get lastChild(): FakeElement | FakeTextNode | null {
    return this.nodes.length > 0 ? this.nodes[this.nodes.length - 1]! : null;
  }

  append(...items: (FakeElement | FakeTextNode)[]): void {
    for (const item of items) {
      this.nodes.push(item);
      if (item instanceof FakeElement) {
        this.children.push(item);
      }
    }
  }

  removeChild(child: FakeElement | FakeTextNode): void {
    const idx = this.nodes.indexOf(child);
    if (idx >= 0) {
      this.nodes.splice(idx, 1);
    }
    if (child instanceof FakeElement) {
      const cIdx = this.children.indexOf(child);
      if (cIdx >= 0) {
        this.children.splice(cIdx, 1);
      }
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  addEventListener(): void {}

  focus(): void {}

  querySelector(selector: string): FakeElement | null {
    const className = selector.startsWith(".") ? selector.slice(1) : null;
    for (const child of this.children) {
      if (className !== null && child.classList.contains(className)) {
        return child;
      }
      const nested = child.querySelector(selector);
      if (nested !== null) {
        return nested;
      }
    }
    return null;
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (predicate(this)) {
      out.push(this);
    }
    for (const child of this.children) {
      out.push(...child.findAll(predicate));
    }
    return out;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super("button");
  }
}

function withFakeDom(fn: () => void): void {
  const g = globalThis as unknown as {
    document?: unknown;
    HTMLElement?: unknown;
    HTMLButtonElement?: unknown;
  };
  const prevDoc = g.document;
  const prevHtmlEl = g.HTMLElement;
  const prevBtnEl = g.HTMLButtonElement;

  g.HTMLElement = FakeElement;
  g.HTMLButtonElement = FakeButtonElement;
  g.document = {
    activeElement: null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === "button" ? new FakeButtonElement() : new FakeElement(tag);
    },
    createTextNode(text: string): FakeTextNode {
      return new FakeTextNode(text);
    },
  };

  try {
    fn();
  } finally {
    if (prevDoc === undefined) {
      delete g.document;
    } else {
      g.document = prevDoc;
    }
    if (prevHtmlEl === undefined) {
      delete g.HTMLElement;
    } else {
      g.HTMLElement = prevHtmlEl;
    }
    if (prevBtnEl === undefined) {
      delete g.HTMLButtonElement;
    } else {
      g.HTMLButtonElement = prevBtnEl;
    }
  }
}

const NO_CONTROLS: ControlCallbacks = {
  onRestart: () => {},
  onSelectSquad: () => {},
  onBuyNode: () => {},
  onOpenResultModal: () => {},
  onNextSpeed: () => {},
  onWholeMap: () => {},
  onToggleSquadAdjutant: () => {},
  onToggleAllAdjutants: () => {},
};

/** What the page knows of a run that stands where the session does. */
function stateOf(session: Session, more: Partial<RunClientState> = {}): RunClientState {
  const view = session.view();
  return {
    status: "running",
    seed: 1,
    setup: null,
    view,
    guildMax: 10_000,
    tick: view.tick,
    adjutantSquads: [false, false, false, false],
    result: null,
    replay: null,
    error: null,
    ...more,
  };
}

/** The control panel. Call it inside withFakeDom. */
function openControls(callbacks = NO_CONTROLS) {
  const root = new FakeElement("nav");
  const panel = new ControlPanel(root as unknown as HTMLElement, callbacks);
  const byClass = (name: string) => root.findAll((el) => el.classList.contains(name));
  return {
    root,
    slots: () => byClass("control-squads")[0]!.children,
    squads: () => byClass("squad-btn"),
    buys: () => byClass("buy-btn"),
    goddess: () => byClass("goddess-btn")[0]!,
    ultimate: () => byClass("ultimate-btn")[0],
    abilityRow: () => byClass("control-abilities")[0]!,
    abilityButtons: () => byClass("ability-tp-btn"),
    deploy: () => byClass("deploy-btn")[0]!,
    show: (state: RunClientState, ui: Partial<ControlUiState> = {}) =>
      panel.update(state, { selectedSquad: 1, speed: 1, wholeMap: true, ...ui }),
  };
}

describe("selected squad ultimate control (#157)", () => {
  it("shows only opt-in skills and reads all readiness/ownership states", () => {
    withFakeDom(() => {
      const session = new Session({
        seed: 1,
        setup: resolveSetupPreset("jobs_gold_ultimate"),
        playMode: "debug",
      });
      const state = stateOf(session);
      const normal = openControls();
      normal.show(state);
      expect(normal.ultimate()).toBeUndefined();
      const controls = openControls({ ...NO_CONTROLS, onUltimate: () => {} });
      controls.show(state);
      const skill = controls.ultimate()!;
      expect(skill.disabled).toBe(true);
      expect(nameOf(skill)).toContain("準備中");
      controls.show(state, { selectedSquad: 2 });
      expect(nameOf(skill)).toContain("未出撃");
      const view = state.view!;
      const q = view.squads[0]!;
      const show = (reason: NonNullable<typeof q.ultimate>["reason"], ready: boolean, on = false) =>
        controls.show({
          ...state,
          view: {
            ...view,
            squads: [
              { ...q, ultimate: { ...q.ultimate!, reason, ready, remaining_ticks: 0 } },
              ...view.squads.slice(1),
            ],
          },
          adjutantSquads: [on, false, false, false],
        });
      for (const [reason, label] of [
        ["ultimate_no_caster", "使用者なし"],
        ["ultimate_no_target", "対象なし"],
        ["command_cap", "手数上限"],
      ] as const) {
        show(reason, false);
        expect(skill.disabled).toBe(true);
        expect(nameOf(skill)).toContain(label);
      }
      show(undefined, true);
      expect(skill.disabled).toBe(false);
      expect(nameOf(skill)).toContain("発動可");
      show(undefined, true, true);
      expect(skill.disabled).toBe(true);
      expect(nameOf(skill)).toContain("女神ON");
      controls.show({ ...state, status: "ended" });
      expect(skill.disabled).toBe(true);
    });
  });
});

describe("selected squad ability TP controls (#479)", () => {
  it("uses only the debug trial View and preserves existing ownership and readiness", () => {
    withFakeDom(() => {
      const setup = resolveSetupPreset("ability_tp_trial");
      const session = new Session({ seed: 1, setup, playMode: "debug" });
      const state = stateOf(session, { setup });
      const normal = openControls();
      normal.show(state);
      expect(normal.abilityRow().hidden).toBe(true);
      normal.show({ ...state, normalGrowthEntitled: true });
      expect(normal.abilityRow().hidden).toBe(false);
      normal.show({ ...state, normalGrowthEntitled: true, setup: null });
      expect(normal.abilityRow().hidden).toBe(true);
      const debug = openControls({ ...NO_CONTROLS, onDebugSettings: () => {} });
      debug.show({ ...state, setup: null });
      expect(debug.abilityRow().hidden).toBe(true);
      debug.show(state);
      expect(debug.abilityRow().hidden).toBe(false);
      const control = debug.abilityButtons()[0]!;
      expect(control.disabled).toBe(false);
      expect(control.textContent).toContain("特効加算 115→135%");
      const view = state.view!;
      const q = view.squads[0]!;
      const offer = q.ability_upgrades![0]!;
      expect(
        abilityTpEffectText({
          ...offer,
          effect_changes: true,
          next_effects: {
            before: [{ kind: 3, amount: 115, radius: 0 }],
            after: [{ kind: 3, amount: 135, radius: 0 }],
          },
        }),
      ).toBe("射程加算 115→135");
      expect(abilityTpEffectText({ ...offer, effect_changes: false })).toBe("次効果変化なし");
      const show = (
        row: Partial<typeof offer> = {},
        overrides: Partial<typeof q> = {},
        on = false,
      ) =>
        debug.show({
          ...state,
          view: {
            ...view,
            squads: [
              { ...q, ...overrides, ability_upgrades: [{ ...offer, ...row }] },
              ...view.squads.slice(1),
            ],
          },
          adjutantSquads: [on, false, false, false],
        });
      for (const [reason, label] of [
        ["ability_upgrade_locked", "MP育成なし"],
        ["ability_upgrade_max", "上限"],
        ["not_enough_loot", "TP不足"],
        ["command_cap", "手数上限"],
        ["not_deployed", "未出撃"],
      ] as const) {
        show({ reason, ready: false });
        expect(control.disabled).toBe(true);
        expect(control.textContent).toContain(label);
      }
      show({}, { downed: q.members });
      expect(control.disabled).toBe(false); // Deployed, fully downed is not undeployed.
      show({}, {}, true);
      expect(control.disabled).toBe(true);
      expect(control.textContent).toContain("女神ON");
      debug.show(state, { selectedSquad: 3 });
      expect(debug.abilityButtons()).toHaveLength(3);
      expect(debug.abilityButtons().every((btn) => btn.disabled)).toBe(true);
      debug.show(state);
      expect(debug.abilityButtons()[1]!.disabled).toBe(true);
      debug.show({ ...state, status: "ended" });
      expect(control.disabled).toBe(true);
      debug.show({ ...state, setup: null });
      expect(debug.abilityRow().hidden).toBe(true);
    });
  });
});

const nameOf = (el: FakeElement) => el.attributes.get("aria-label")!;

/** The purchases of a run whose squad 1 holds two warriors, with loot and commands to spare. */
function openPurchases(tuning = { start_loot: 1_000_000 }) {
  const controls = openControls();
  const setup = {
    ...resolveSetupPreset("default"),
    start: [
      { squad: 1, job: "warrior" },
      { squad: 1, job: "warrior" },
    ],
    tuning: { ...tuning, commands_per_min: 1000 },
  };
  const session = new Session({ seed: 1, setup });
  return {
    session,
    /** In order: 増員, 強化, その場の復活. */
    buys: controls.buys,
    cost: (i: number) => controls.buys()[i]!.querySelector(".control-text")!.textContent,
    /** Draws the panel for a squad from the run's View now. */
    show: (selectedSquad: 1 | 2) => controls.show(stateOf(session), { selectedSquad }),
    /** Buys for squad 1, or another one, and returns why the core refused, if it did. */
    buy(node: string, squad = 1): string[] {
      session.enqueue({ type: "buy", squad, node }, "player");
      return session.stepOnce().rejections.map((r) => r.reason);
    },
  };
}

/** The label and value pairs of a section of the result modal; none while it is hidden. */
function resultPairs(modalRoot: FakeElement, heading: string): [string, string][] {
  const section = modalRoot
    .findAll((el) => el.classList.contains("breakdown-section"))
    .find((sec) => sec.querySelector(".breakdown-heading")?.textContent === heading)!;
  if (section.hidden) {
    return [];
  }
  const grid = section.querySelector(".breakdown-grid")!;
  const pairs: [string, string][] = [];
  for (let i = 0; i < grid.children.length; i += 2) {
    pairs.push([grid.children[i]!.textContent, grid.children[i + 1]!.textContent]);
  }
  return pairs;
}

describe("ResultModalController and ControlPanel player-facing display (#106)", () => {
  it("shows 初期TP matching loot_start_centi and hides 時間獲得, 結果ハッシュ, and 準備 on the result modal", () => {
    withFakeDom(() => {
      const root = new FakeElement("div");
      const modal = new ResultModalController(root as unknown as HTMLElement, {
        onRestart: () => {},
        onOpenSave: () => {},
      });

      const res = runSim({ seed: 42 }, [{ tick: 0, type: "buy", squad: 1, node: "recruit" }]);
      modal.show(res);

      const sections = root.findAll((el) => el.classList.contains("breakdown-section"));
      const lootSection = sections.find(
        (s) => s.querySelector(".breakdown-heading")?.textContent === "TPの内訳",
      );
      expect(lootSection).toBeDefined();
      expect(lootSection!.textContent).toContain(
        "TP（灯火）：ラン中の出撃・増員・強化・その場の復活に使う。持ち越さない。",
      );

      const lootGrid = lootSection!.querySelector(".breakdown-grid");
      expect(lootGrid).not.toBeNull();
      const lootPairs: [string, string][] = [];
      for (let i = 0; i < lootGrid!.children.length; i += 2) {
        lootPairs.push([
          lootGrid!.children[i]!.textContent,
          lootGrid!.children[i + 1]!.textContent,
        ]);
      }

      expect(lootPairs[0]).toEqual(["初期TP", formatCentiLoot(res.record.loot_start_centi)]);
      expect(lootPairs[1]).toEqual(["撃破獲得", formatCentiLoot(res.record.loot_kills_centi)]);
      expect(lootPairs.some(([label]) => label === "時間獲得")).toBe(false);
      expect(lootPairs.some(([label]) => label.startsWith("増員"))).toBe(true);

      const fullText = root.textContent;
      expect(fullText).not.toContain("時間獲得");
      expect(fullText).not.toContain("結果ハッシュ");
      expect(fullText).not.toContain(res.hash);
      expect(fullText).not.toContain("準備:");
      expect(fullText).not.toContain("標準（全開放）");
      expect(fullText).not.toContain("初回状態");
    });
  });

  it("shows the final View damage breakdown without inventing data for old results (#528)", () => {
    withFakeDom(() => {
      const root = new FakeElement("div");
      const modal = new ResultModalController(root as unknown as HTMLElement, {
        onRestart: () => {},
      });
      const res = runSim({ seed: 42 });
      modal.show(res, null, null, {
        apex_pressure_per_second: 12,
        apex_loss: 123,
        intrusion_loss: 456,
        last_intrusion_tick: 98,
      });
      const pairs = resultPairs(root, "命令・戦闘記録");
      expect(pairs).toContainEqual(["灯喰い圧による耐久損失", "123"]);
      expect(pairs).toContainEqual(["侵入による耐久損失", "456"]);
      modal.show(res);
      expect(
        resultPairs(root, "命令・戦闘記録").some(([label]) => label.includes("耐久損失")),
      ).toBe(false);
    });
  });

  it("shows where the MP of a run came from, and no MP for a run that gives none", () => {
    withFakeDom(() => {
      const root = new FakeElement("div");
      const modal = new ResultModalController(root as unknown as HTMLElement, {
        onRestart: () => {},
        onOpenSave: () => {},
      });
      const res = runSim({ seed: 42 });
      modal.show(res, null, { total: 24, kills: 14, nests: 5, apexes: 5 });
      expect(root.textContent).toContain(
        "MP（メガミックポイント）：ランの結果で獲得し、編成画面で恒久開放に使う。",
      );
      expect(resultPairs(root, "MP")).toEqual([
        ["もらったMP", "+24"],
        ["敵の撃破", "+14"],
        ["闇だまりの破壊", "+5"],
        ["灯喰いの撃破", "+5"],
      ]);
      modal.show(res, null, { total: 3, kills: 1, nests: 0, apexes: 0, completion_bonus: 2 });
      expect(resultPairs(root, "MP")).toEqual([
        ["もらったMP", "+3"],
        ["敵の撃破", "+1"],
        ["闇だまりの破壊", "+0"],
        ["灯喰いの撃破", "+0"],
        ["ラン完了ボーナス", "+2"],
      ]);
      modal.show(res);
      expect(resultPairs(root, "MP")).toEqual([]);
    });
  });

  it("tells the player neither the setup nor the seed", () => {
    withFakeDom(() => {
      const info = new FakeElement("aside");
      const infoPanel = new InfoPanel(info as unknown as HTMLElement);
      const controls = openControls();
      const setup = resolveSetupPreset("first_play");
      const state = stateOf(new Session({ seed: 987654, setup }), { seed: 987654, setup });
      infoPanel.update(state, new NoticeLog());
      controls.show(state);
      for (const root of [info, controls.root]) {
        const names = root.findAll((el) => el.attributes.has("aria-label")).map(nameOf);
        for (const word of ["準備", "標準（全開放）", "初回状態", "987654"]) {
          expect(root.textContent + names.join()).not.toContain(word);
        }
      }
    });
  });

  it("names only the apprentice goddess, including when a command is rejected (#370)", () => {
    const name = goddessLabel(adjutantKindForPreset("first_state"));
    expect(name).toBe("アイオライト");
    expect(goddessLabel(adjutantKindForPreset("default"))).toBe("女神");
    expect(goddessLabel(adjutantKindForPreset("first_play"))).toBe("女神");
    expect(rejectReasonInfo(SESSION_REJECT_ADJUTANT_ACTIVE, name)).toEqual({
      label: "アイオライトが操作中の部隊には命令できません（オフにしてください）",
      level: "warn",
    });
    expect(rejectReasonInfo(SESSION_REJECT_ADJUTANT_ACTIVE)).toEqual({
      label: "女神が操作中の部隊には命令できません（女神をオフにしてください）",
      level: "warn",
    });
  });

  it("expresses all ultimate rejection reasons without exposing internal identifiers", () => {
    for (const reason of [
      SESSION_REJECT_ADJUTANT_ULTIMATE_SCOPE,
      "ultimate_invalid_payload",
      "ultimate_locked",
      "ultimate_cooldown",
      "ultimate_no_caster",
      "ultimate_no_target",
    ]) {
      expect(rejectReasonInfo(reason).label).toContain("必殺技");
      expect(rejectReasonInfo(reason).label).not.toContain(reason);
    }
  });

  it("shows only the squads the first_state setup has, and its goddess as all of them (#121)", () => {
    withFakeDom(() => {
      const { root, slots, buys, show } = openControls();
      const setup = resolveSetupPreset("first_state");
      const session = new Session({ seed: 42, setup });
      show(stateOf(session, { setup, adjutantSquads: [true, false, false, false] }));
      expect(slots().map((el) => Boolean(el.hidden))).toEqual([false, true, true, true]);
      expect(root.textContent).toContain("全女神 OFF");

      // The stylesheet must let [hidden] win over display: flex.
      const css = readFileSync(resolve(HERE_UI, "../src/styles.css"), "utf-8");
      expect(css).toMatch(/\.control-slot\[hidden\]\s*\{\s*display:\s*none;/);

      // Squad 1 already holds its one adventurer, so recruiting is shown as full.
      show(stateOf(session, { setup }));
      expect(nameOf(buys()[0]!)).toContain("部隊の人数が上限です（1/1人）");
      expect(rejectReasonInfo("squad_limit").label).toBe("部隊の人数が上限です");
    });
  });

  it("offers three purchases and no job change (#267)", () => {
    withFakeDom(() => {
      const { show, buy, buys } = openPurchases();
      show(1);
      expect(buys().map((el) => nameOf(el).split(" ")[0])).toEqual([
        "増員",
        "強化",
        "その場の復活",
      ]);
      expect(buy("job_change")).toEqual(["unknown_node"]);
    });
  });

  it("shows recruiting at the limit for all squads as unbuyable, without a cost of 0 (#199)", () => {
    withFakeDom(() => {
      const { session, show, buy, buys, cost } = openPurchases();
      show(1);
      expect(buys()[0]!.disabled).toBe(false);
      expect(cost(0)).toBe(String(session.view().recruit_cost));
      expect(buys()[0]!.querySelector(".buy-unit")?.textContent).toBe("TP");
      expect(nameOf(buys()[0]!)).toContain(`${session.view().recruit_cost} TP（灯火）`);

      // The View's recruit cost turns 0 at the limit.
      while (session.view().recruit_cost > 0) {
        expect(buy("recruit")).toEqual([]);
      }
      expect(session.view().adventurers).toHaveLength(40);
      show(1);
      expect(cost(0)).toBe("—");
      expect(buys()[0]!.disabled).toBe(true);
      expect(nameOf(buys()[0]!)).toContain("冒険者の人数が上限です（全部隊で40人）");
      expect(buy("recruit")).toEqual(["adventurer_limit"]);
    });
  });

  it("shows upgrading an empty squad and reviving nobody as unbuyable, with the reason (#249)", () => {
    withFakeDom(() => {
      const { session, show, buy, buys, cost } = openPurchases();
      const [, upgrade, revive] = buys() as [FakeElement, FakeElement, FakeElement];

      // Squad 2 has nobody.
      show(2);
      expect(upgrade.disabled).toBe(true);
      expect(nameOf(upgrade)).toContain("未出撃です（先に出撃してください）");
      expect(cost(1)).toBe("—");
      expect(buy("upgrade", 2)).toEqual(["not_deployed"]);

      // Squad 1 has two warriors, both standing.
      show(1);
      expect(upgrade.disabled).toBe(false);
      expect(nameOf(upgrade)).toContain("部隊1の全員を1Lv強化");
      expect(revive.disabled).toBe(true);
      expect(nameOf(revive)).toContain("倒れている冒険者がいません");
      expect(buy("revive")).toEqual(["nobody_downed"]);

      while (session.view().squads[0]!.downed === 0 && !session.over()) {
        session.stepOnce();
      }
      const { downed } = session.view().squads[0]!;
      expect(downed).toBeGreaterThan(0);
      show(1);
      expect(revive.disabled).toBe(false);
      expect(nameOf(revive)).toContain(`倒れている冒険者: ${downed}人`);
      expect(buy("revive")).toEqual([]);
    });
  });

  it("lights a purchase up once there is the loot for it, and keeps it pressable before (#249)", () => {
    withFakeDom(() => {
      const { session, show, buys } = openPurchases({ start_loot: 0 });
      const upgrade = buys()[1]!;
      expect(session.view().loot).toBeLessThan(session.view().squads[0]!.upgrade_cost);
      show(1);
      expect(upgrade.disabled).toBe(false);
      expect(upgrade.classList.contains("unaffordable")).toBe(true);
      expect(upgrade.classList.contains("affordable")).toBe(false);

      const rich = openPurchases();
      rich.show(1);
      expect(rich.buys().map((el) => el.classList.contains("affordable"))).toEqual([
        true,
        true,
        false, // Nobody is down.
      ]);
    });
  });
});

describe("InfoPanel and DebugPanel (#128, #129)", () => {
  it("distinguishes current pressure, forecast-only overflow, actual intrusion and unknown older data (#528)", () => {
    const session = new Session({ seed: 1, setup: resolveSetupPreset("first_state") });
    const view = session.view();
    const damage = view.guild_damage!;
    expect(damage.apex_pressure_per_second).toBe(0);
    const mixed = {
      ...view,
      tick: 100,
      guild_durability: 100,
      depth_stopped: true,
      guild_damage: {
        apex_pressure_per_second: 24,
        apex_loss: 600,
        intrusion_loss: 300,
        last_intrusion_tick: 80,
      },
    };
    expect(alertsOf(mixed, 1000)).toEqual([
      "出張所の耐久 残り10% / 灯喰い圧 24/秒（予告含む過密・深度停止） / 侵入被害あり",
    ]);
    expect(alertsOf({ ...mixed, tick: 120 }, 1000)).toEqual([
      "出張所の耐久 残り10% / 灯喰い圧 24/秒（予告含む過密・深度停止）",
    ]);
    expect(alertsOf({ ...view, depth_stopped: true }, view.guild_durability)).toEqual([
      "灯喰い圧 0/秒（予告含む過密・深度停止）",
    ]);
    const old = { ...view, tick: 100, depth_stopped: true, guild_durability: 100 };
    delete old.guild_damage;
    expect(alertsOf(old, 1000)).toEqual(["出張所の耐久 残り10% / 灯喰い過密・深度停止（圧不明）"]);
  });
  it("tells in words only of a guild in danger and of a 灯喰い that comes", () => {
    const session = new Session({ seed: 1, setup: resolveSetupPreset("first_state") });
    const view = session.view();
    expect(view.markers.length + view.nests.length).toBeGreaterThan(0);
    expect(alertsOf(view, view.guild_durability)).toEqual([]);
    expect(alertsOf({ ...view, guild_durability: 3001 }, 10_000)).toEqual([]);
    expect(alertsOf({ ...view, guild_durability: 2999 }, 10_000)).toEqual(["出張所の耐久 残り30%"]);
    expect(alertsOf({ ...view, guild_durability: -5 }, 10_000)).toEqual(["出張所の耐久 残り0%"]);

    // Without commands the first state ends before its first 灯喰い, so take the full unlock.
    const later = new Session({ seed: 1 });
    let now = later.view();
    while (now.apexes.length === 0 && !later.over()) {
      later.stepOnce();
      now = later.view();
    }
    const seconds = Math.ceil((now.apexes[0]!.appears_at - now.tick) / 10);
    expect(alertsOf(now, now.guild_durability)).toEqual([
      expect.stringMatching(new RegExp(`^灯喰いの出現予告 [東西南北]+ あと${seconds}秒$`)),
    ]);
  });

  it("answers what the player just did for a while, but leaves the log to ?debug", () => {
    withFakeDom(() => {
      const info = new FakeElement("aside");
      const infoPanel = new InfoPanel(info as unknown as HTMLElement);
      const log = new NoticeLog();
      const session = new Session({ seed: 1 });
      while (session.view().markers.length === 0) {
        session.stepOnce();
      }
      const state = stateOf(session);
      const alerts = () => info.querySelector(".info-alerts")!.textContent;
      const notice = () => info.querySelector(".info-notice")!.textContent;
      log.push("info", 0, "部隊1へ移動を指示");
      infoPanel.update(state, log);
      expect(alerts() + notice()).toBe("");
      log.push("warn", 0, rejectReasonInfo("not_enough_loot").label);
      infoPanel.update(state, log);
      expect(notice()).toBe("TPが足りません");
      // It goes away soon, so the map makes no room for it (#297).
      expect(infoPanel.lasting.textContent).not.toContain("TPが足りません");

      const debug = new FakeElement("aside");
      const debugPanel = new DebugPanel(debug as unknown as HTMLElement, log);
      debugPanel.update(state, log, 60);
      expect(debug.textContent).toContain("60 fps");
      expect(debug.textContent).toContain("部隊1へ移動を指示");
      // What comes is above what happened.
      const rows = debug.querySelector(".log-list")!.children.map((el) => el.className);
      expect(rows.findIndex((c) => c.includes("forecast"))).toBe(0);
      expect(rows.at(-1)).toContain("log-info");
    });
  });
});

describe("Per-squad goddess (adjutant) toggles, UI lock, and result breakdown (#66)", () => {
  it("toggles squad and all-squads goddesses over RunClient, blocks player commands on goddess squads, and replays deterministically", () => {
    const { clientPort, workerPort } = createStructuredClonePortPair();
    const clock = new FakeWorkerClock();
    const host = new SessionWorkerHost(workerPort, clock);
    const seenRejections: string[] = [];

    const client = new RunClient(clientPort, {
      onRejections: (rejections) => {
        for (const r of rejections) {
          seenRejections.push(r.reason);
        }
      },
    });

    client.start({ seed: 17, setup: resolveSetupPreset("default") });
    expect(client.getState().adjutantSquads).toEqual([false, false, false, false]);

    // Turn squad 1 goddess on
    expect(client.setSquadAdjutant(1, true)).toBe(true);
    expect(client.getState().adjutantSquads).toEqual([true, false, false, false]);

    // Player command to goddess-owned squad 1 is dropped with adjutant_active reason
    client.sendCommand({ type: "move", squad: 1, point: { x: 100, y: 100 } });
    // Player command to human-owned squad 2 succeeds
    client.sendCommand({ type: "buy", squad: 2, node: "deploy" });
    clock.step(100);
    expect(seenRejections).toContain(SESSION_REJECT_ADJUTANT_ACTIVE);

    // Toggle all squads on, then off later
    expect(client.setAllAdjutants(true)).toBe(true);
    expect(client.getState().adjutantSquads).toEqual([true, true, true, true]);
    for (let i = 0; i < 400 && client.getState().status === "running"; i++) {
      clock.step(100);
    }

    expect(client.setAllAdjutants(false)).toBe(true);
    expect(client.getState().adjutantSquads).toEqual([false, false, false, false]);

    for (let i = 0; i < 9100 && client.getState().status === "running"; i++) {
      clock.step(100);
    }

    const finalState = client.getState();
    expect(finalState.status).toBe("ended");
    expect(finalState.replay).not.toBeNull();
    const replay = finalState.replay!;
    const rebuilt = replaySession(replay);
    expect(rebuilt.result.hash).toBe(finalState.result!.hash);
    expect(rebuilt.replay.commands).toEqual(replay.commands);
    expect(replay.command_sources).toContain("player");
    expect(replay.command_sources).toContain("adjutant");

    client.dispose();
    host.dispose();
  });

  it("shows which squads a goddess runs, disables the purchases for selected goddess squad, and separates player/goddess command counts in ResultModal", () => {
    withFakeDom(() => {
      const { squads, buys, goddess, show } = openControls();
      const session = new Session({ seed: 42, setup: resolveSetupPreset("default") });
      const view = session.view();

      // Squad 1 goddess ON, squad 2 goddess OFF; squad 1 selected
      const state = stateOf(session, { adjutantSquads: [true, false, false, false] });
      show(state);
      expect(squads().map((el) => el.classList.contains("goddess-on"))).toEqual([
        true,
        false,
        false,
        false,
      ]);
      // Each squad button shows how strong the squad is now (#227).
      const power = squadPower(view, 1)!;
      expect(squads().map((el) => el.querySelector(".control-text")!.textContent)).toEqual([
        "Lv1",
        "出撃待",
        "未出撃",
        "未出撃",
      ]);
      expect(nameOf(squads()[0]!)).toMatch(/^部隊1・戦士 /);
      expect(nameOf(squads()[0]!)).toContain(`Lv1 ${power.stats}`);
      expect(goddess().attributes.get("aria-pressed")).toBe("true");

      // The purchases must all be disabled for goddess-owned squad 1
      expect(buys().every((b) => b.disabled)).toBe(true);
      expect(nameOf(buys()[1]!)).toContain("女神が操作中");

      // Switching selection to human-owned squad 2 re-enables the manual controls,
      // except what needs someone: the squad is empty (#199, #249)
      show(state, { selectedSquad: 2 });
      expect(goddess().attributes.get("aria-pressed")).toBe("false");
      // In order: 増員, 強化, その場の復活.
      expect(buys().map((b) => b.disabled)).toEqual([false, true, true]);
      expect(nameOf(buys()[0]!)).not.toContain("女神が操作中");

      // ResultModal shows separate 人の手数 and 女神の手数 from SessionReplay.command_sources
      const modalRoot = new FakeElement("div");
      const modal = new ResultModalController(modalRoot as unknown as HTMLElement, {
        onRestart: () => {},
        onOpenSave: () => {},
      });
      // Enqueue one accepted player command and one core-rejected player command (empty squad 3 upgrade)
      session.enqueue({ type: "buy", squad: 2, node: "deploy" }, "player");
      session.enqueue({ type: "buy", squad: 3, node: "upgrade" }, "player");
      session.setSquadAdjutant(1, { kind: "goddess" });
      for (let i = 0; i < 600 && !session.over(); i++) {
        session.stepOnce();
      }
      const res = session.result();
      const rep = session.replay();
      expect(res.record.rejected.length).toBeGreaterThan(0);
      modal.show(res, rep);

      const pairs = resultPairs(modalRoot, "命令・戦闘記録");
      // Of the two player commands, the core took only the deploy.
      expect(rep.command_sources.filter((x) => x === "player").length).toBe(2);
      const expectedPlayer = 1;
      const expectedGoddess = res.record.commands_accepted - expectedPlayer;
      expect(expectedGoddess).toBeGreaterThan(0);
      expect(pairs).toContainEqual(["人の手数", String(expectedPlayer)]);
      expect(pairs).toContainEqual(["女神の手数", String(expectedGoddess)]);
    });
  });

  it("shows a squad's levels and summed attack and health, and raises them after an upgrade (#227)", () => {
    const session = new Session({ seed: 1, setup: resolveSetupPreset("squads_2") });
    const before = session.view();
    const a = before.adventurers[0]!;
    expect(squadPower(before, 1)).toEqual({
      level: "Lv1",
      stats: `攻撃${a.attack}・体力${a.max_hp}`,
    });
    expect(squadPower(before, 2)).toBeUndefined();
    session.enqueue({ type: "buy", squad: 1, node: "upgrade" }, "player");
    session.stepOnce();
    const after = session.view();
    const b = after.adventurers[0]!;
    expect(b.attack).toBeGreaterThan(a.attack);
    expect(squadPower(after, 1)).toEqual({
      level: "Lv2",
      stats: `攻撃${b.attack}・体力${b.max_hp}`,
    });
    const mixed = { ...after, adventurers: [b, { ...b, stage: 4 }, { ...b, squad: 2, stage: 9 }] };
    expect(squadPower(mixed, 1)).toEqual({
      level: "Lv2〜4",
      stats: `攻撃${b.attack * 2}・体力${b.max_hp * 2}`,
    });
  });

  it("leaves every rejected command out of the counts per source, over many ticks (#196)", () => {
    withFakeDom(() => {
      const session = new Session({ seed: 7, setup: resolveSetupPreset("default") });
      const guild = session.view().guild;
      const upgradeEmpty = { type: "buy", squad: 3, node: "upgrade" } as const;
      const move = { type: "move", squad: 1, point: guild } as const;
      for (let tick = 0; tick < 40; tick++) {
        if (tick % 10 === 0) {
          // Rejected and accepted commands of both sources in one tick, a
          // rejection first and in the middle: 1 player and 2 agent moves pass.
          session.enqueue(upgradeEmpty, "player");
          session.enqueue(move, "player");
          session.enqueue(move, "agent");
          session.enqueue(upgradeEmpty, "agent");
          session.enqueue(move, "agent");
        }
        session.stepOnce();
      }
      const res = session.result();
      const rep = session.replay();
      expect(rep.commands.length).toBe(20);
      expect(res.record.rejected.map((r) => [r.tick, r.index])).toEqual(
        [0, 10, 20, 30].flatMap((t) => [
          [t, 0],
          [t, 3],
        ]),
      );

      const modalRoot = new FakeElement("div");
      const modal = new ResultModalController(modalRoot as unknown as HTMLElement, {
        onRestart: () => {},
        onOpenSave: () => {},
      });
      modal.show(res, rep);
      const pairs = resultPairs(modalRoot, "命令・戦闘記録");
      expect(pairs).toContainEqual(["人の手数", "4"]);
      expect(pairs).toContainEqual(["女神の手数", "0"]);
      expect(pairs).toContainEqual(["エージェントの手数", "8"]);
      expect(pairs).toContainEqual(["受け付けた命令数", "12"]);
      expect(pairs).toContainEqual(["却下された命令数", "8"]);
    });
  });

  it("ignores stale adjutant_state responses during rapid consecutive toggles", () => {
    const listeners = new Set<(event: { readonly data: unknown }) => void>();
    const mockPort: ClientMessagePort = {
      postMessage() {},
      addEventListener(_type, listener) {
        listeners.add(listener);
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener);
      },
    };
    const emit = (msg: WorkerResponse): void => {
      for (const listener of listeners) {
        listener({ data: msg });
      }
    };

    const session = new Session({ seed: 1 });
    const client = new RunClient(mockPort);
    client.start({ seed: 1 });
    emit({
      type: "started",
      tick: 0,
      setup: session.getSetup(),
      view: session.view(),
      terrain: session.terrainView(),
      events: [],
      adjutantSquads: [false, false, false, false],
    });

    // Rapidly toggle squad 1 then squad 2 before Worker responds
    client.setSquadAdjutant(1, true);
    client.setSquadAdjutant(2, true);
    expect(client.getState().adjutantSquads).toEqual([true, true, false, false]);

    // Stale first response [true, false, false, false] must not clobber squad 2
    emit({ type: "adjutant_state", adjutantSquads: [true, false, false, false] });
    expect(client.getState().adjutantSquads).toEqual([true, true, false, false]);

    // Final response [true, true, false, false] reconciles cleanly
    emit({ type: "adjutant_state", adjutantSquads: [true, true, false, false] });
    expect(client.getState().adjutantSquads).toEqual([true, true, false, false]);
  });

  it("switches on the goddess the page passes, such as the apprentice for first_state (#153)", () => {
    const sent: WorkerRequest[] = [];
    const { clientPort, workerPort } = createStructuredClonePortPair();
    const host = new SessionWorkerHost(workerPort, new FakeWorkerClock());
    const tracedPort: ClientMessagePort = {
      ...clientPort,
      postMessage(msg) {
        sent.push(msg);
        clientPort.postMessage(msg);
      },
    };
    const client = new RunClient(tracedPort, {}, adjutantKindForPreset("first_state"));
    client.start({ seed: 1, setup: resolveSetupPreset("first_state") });
    expect(client.getState().view).not.toBeNull();
    expect(client.setSquadAdjutant(1, true)).toBe(true);
    expect(client.setAllAdjutants(true)).toBe(true);
    const kinds = sent
      .filter((m) => m.type === "set_squad_adjutant" || m.type === "set_all_adjutants")
      .map((m) => ("adjutant" in m ? m.adjutant?.kind : undefined));
    expect(kinds).toEqual(["apprentice_goddess", "apprentice_goddess"]);
    client.dispose();
    host.dispose();
  });
});

it("labels the selected ordinary goddess and disables null assignments, while all ON means assigned seats only (#319)", () => {
  withFakeDom(() => {
    const controls = openControls();
    const session = new Session({ seed: 1, setup: resolveSetupPreset("default") });
    const state = stateOf(session, {
      assignedGoddessIds: ["pyrite", null, "iolite", "pyrite"],
      adjutantSquads: [true, false, true, true],
    });
    controls.show(state);
    expect(nameOf(controls.goddess())).toBe("パイライト: ON");
    expect(controls.goddess().disabled).toBe(false);
    expect(nameOf(controls.squads()[0]!)).toContain("パイライトが操作中");
    expect(allAdjutantsOn(state)).toBe(true);
    expect(
      controls.root.findAll((el) => el.tagName === "BUTTON" && el.textContent === "担当女神 OFF"),
    ).toHaveLength(1);
    controls.show(state, { selectedSquad: 2 });
    expect(nameOf(controls.goddess())).toBe("担当なし");
    expect(controls.goddess().disabled).toBe(true);
    expect(controls.buys()[0]!.disabled).toBe(false);
    controls.show(state, { selectedSquad: 3 });
    expect(nameOf(controls.goddess())).toBe("アイオライト: ON");
    expect(controls.goddess().disabled).toBe(false);
  });
});

describe("economy-free authoritative runtime display (#596)", () => {
  it("describes Citrine's non-purchase coordination only for the new economy", () => {
    expect(goddessRoleLabel("citrine", "none")).toBe("戦線調整（仮）");
    expect(goddessRoleLabel("citrine")).toBe("購入・経済");
    expect(goddessRoleLabel("iolite", "none")).toBe(goddessRoleLabel("iolite"));
  });
  const setup: Setup = {
    unlocked: { jobs: ["knight"], abilities: [] },
    squad_jobs: ["knight"],
    squad_limit: 1,
    start: [{ squad: 1, job: "knight" }],
    abilities: [],
    ultimate_jobs: ["knight"],
    territory_rules: "normalized",
    economy_rules: "none",
    no_boss: true,
    tuning: { spawn_per_window: 0, terrain_land_count: 0, start_loot: 10000 },
  };
  function stateFor(sim: ReturnType<typeof newSim>): RunClientState {
    const v = sim.view();
    return {
      status: "running",
      seed: 1,
      setup,
      view: v,
      guildMax: v.guild_durability,
      tick: v.tick,
      adjutantSquads: [false],
      result: null,
      replay: null,
      error: null,
    };
  }
  it("hides only TP HUD, buys, help and result detail; retains squad/tech/MP and restores old display", () => {
    withFakeDom(() => {
      const sim = newSim({ seed: 1, setup });
      const state = stateFor(sim);
      const controls = openControls({ ...NO_CONTROLS, onUltimate: () => {} });
      controls.show(state);
      const buySlots = controls.root.findAll(
        (el) => el.classList.contains("control-slot") && !!el.querySelector(".buy-btn"),
      );
      expect(buySlots).toHaveLength(3);
      expect(buySlots.every((el) => el.hidden)).toBe(true);
      expect(controls.buys().every((el) => el.disabled)).toBe(true);
      expect(controls.abilityRow().hidden).toBe(true);
      expect(controls.goddess().disabled).toBe(false);
      expect(controls.ultimate()).toBeDefined();
      expect(controls.squads()[0]?.querySelector(".control-text")?.textContent).toBe("");
      const help = controls.root.querySelector(".resource-help")!;
      expect(help.children[0]?.hidden).toBe(true);
      expect(help.textContent).not.toContain("TP");
      expect(help.textContent).toContain("MP");
      const infoRoot = new FakeElement("aside"),
        info = new InfoPanel(infoRoot as unknown as HTMLElement);
      info.update(state, new NoticeLog());
      expect(infoRoot.querySelector(".info-loot")?.hidden).toBe(true);
      expect(infoRoot.querySelector(".info-depth")?.hidden).toBe(false);
      const modalRoot = new FakeElement("div");
      const modal = new ResultModalController(modalRoot as unknown as HTMLElement, {
        onRestart: () => {},
        onOpenSave: () => {},
      });
      modal.show(sim.result());
      const lootSection = modalRoot
        .findAll((el) => el.classList.contains("breakdown-section"))
        .find((s) => s.querySelector(".breakdown-heading")?.textContent === "TPの内訳")!;
      expect(lootSection.hidden).toBe(true);
      expect(lootSection.querySelector(".breakdown-grid")).toBeNull();
      expect(modalRoot.textContent).not.toContain("残りTP");
      expect(modalRoot.textContent).toContain("合計スコア");
      const { economy_rules: _, ...legacy } = setup;
      void _;
      const old = newSim({ seed: 1, setup: legacy });
      controls.show(stateFor(old));
      expect(buySlots.every((el) => !el.hidden)).toBe(true);
      expect(help.children[0]?.hidden).toBe(false);
      expect(help.textContent).toContain("TP");
      info.update(stateFor(old), new NoticeLog());
      expect(infoRoot.querySelector(".info-loot")?.hidden).toBe(false);
      modal.show(old.result());
      expect(lootSection.hidden).toBe(false);
      expect(lootSection.querySelector(".breakdown-grid")).not.toBeNull();
      expect(modalRoot.textContent).toContain("残りTP");
    });
  });
  it("client stops stale buys after authoritative noTP snapshot without blocking movement or ultimate", () => {
    const { clientPort, workerPort } = createStructuredClonePortPair(),
      requests: WorkerRequest[] = [];
    workerPort.addEventListener("message", (ev) => requests.push(ev.data as WorkerRequest));
    const client = new RunClient(clientPort);
    client.start({ seed: 1 });
    const sim = newSim({ seed: 1, setup });
    workerPort.postMessage({
      type: "started",
      tick: 0,
      setup,
      view: sim.view(),
      terrain: sim.terrainView(),
      events: [],
      adjutantSquads: [false],
    });
    expect(client.getState().view?.economy_rules).toBe("none");
    expect(client.sendCommand({ type: "buy", squad: 1, node: "upgrade" })).toBe(false);
    expect(client.sendCommand({ type: "move", squad: 1, point: sim.view().guild })).toBe(true);
    expect(client.sendCommand({ type: "ultimate", squad: 1 })).toBe(true);
    expect(requests.filter((r) => r.type === "command").map((r) => r.command.type)).toEqual([
      "move",
      "ultimate",
    ]);
    const { economy_rules: _, ...legacy } = setup;
    void _;
    const old = newSim({ seed: 1, setup: legacy });
    client.start({ seed: 1 });
    workerPort.postMessage({
      type: "started",
      tick: 0,
      setup: legacy,
      view: old.view(),
      terrain: old.terrainView(),
      events: [],
      adjutantSquads: [false],
    });
    expect(client.sendCommand({ type: "buy", squad: 1, node: "upgrade" })).toBe(true);
    client.dispose();
  });
});
