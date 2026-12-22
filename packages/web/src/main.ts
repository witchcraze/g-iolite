import "./styles.css";
import type { OrderKindName, Result } from "@g-iolite/core";
import {
  EV_APEX_FORECAST,
  EV_DEPTH,
  adjutantKindForPreset,
  applyRunResult,
  resolveSetupPreset,
  runFromProfile,
  starsForRun,
  type ProfileRun,
  type SessionReplay,
} from "@g-iolite/session";
import { AccountController, withoutLoginFailure } from "./account.js";
import { RunClient, allAdjutantsOn, squadCountOf, type ClientMessagePort } from "./client.js";
import { DEFAULT_CONTROL_BINDINGS, nextSpeed, resolveKeyAction } from "./controls.js";
import { FormationScreen } from "./formation.js";
import { HudController, type HudUiState } from "./hud.js";
import { SnapshotInterpolator } from "./interpolator.js";
import { nodeLabel, orderLabel, rejectReasonInfo } from "./labels.js";
import { NoticeLog } from "./log.js";
import { MapGestures } from "./mapGestures.js";
import { TopDownRenderer } from "./renderer.js";
import { ResultModalController } from "./resultModal.js";
import { ProfileStore, SAVE_PROBLEM_LABELS, browserStorage } from "./save.js";
import { SaveDialog } from "./saveDialog.js";
import { generateRunSeed, isPickedRun, parseRunUrl } from "./url.js";

const FPS_WINDOW_MS = 500;

function requireElement(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (el === null) {
    throw new Error(`web: missing #${id} container`);
  }
  return el;
}

async function bootstrap(): Promise<void> {
  const stageRoot = requireElement("stage-root");
  const hudRoot = requireElement("hud");
  const forecastRoot = requireElement("forecast-panel");
  const commandRoot = requireElement("command-bar");
  const upgradeRoot = requireElement("upgrade-panel");
  const logRoot = requireElement("log-panel");
  const modalRoot = requireElement("result-modal-root");

  const parsedUrl = parseRunUrl(window.location.search);
  const store = new ProfileStore(browserStorage());
  // A picked run is for tests: it neither uses the save nor shows the formation screen.
  const picked: ProfileRun | null = isPickedRun(window.location.search)
    ? {
        setup: resolveSetupPreset(parsedUrl.setupPreset),
        goddess: adjutantKindForPreset(parsedUrl.setupPreset),
        adjutants: {},
      }
    : null;
  const nextRun = (): ProfileRun => picked ?? runFromProfile(store.profile());

  const renderer = new TopDownRenderer(stageRoot);
  await renderer.init();

  const interpolator = new SnapshotInterpolator();
  const noticeLog = new NoticeLog();
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });

  let currentFps = 0;
  let fpsFrameCount = 0;
  let fpsWindowStart = performance.now();
  let rafId: number | null = null;
  let lastHudSyncAt = 0;

  let uiState: HudUiState = {
    selectedSquad: 1,
    orderMode: "move",
    upgradeOpen: false,
    speed: 1,
  };

  const syncHud = (): void => {
    hud.update(client.getState(), uiState, noticeLog, currentFps);
    lastHudSyncAt = performance.now();
  };

  const startNewRun = (): void => {
    const seed = parsedUrl.explicitSeed ?? generateRunSeed();
    const run = nextRun();
    interpolator.reset();
    resultModal.reset();
    noticeLog.clear();
    client.start({ seed, setup: run.setup, adjutants: run.adjutants });
    syncHud();
  };

  const selectSquad = (squad: 1 | 2 | 3 | 4): void => {
    // The setup may have fewer squads than the keys 1-4 (#121).
    if (squad > squadCountOf(client.getState())) {
      return;
    }
    uiState = { ...uiState, selectedSquad: squad };
    renderer.setSelectedSquad(squad);
    syncHud();
  };

  const setOrderMode = (mode: OrderKindName): void => {
    const state = client.getState();
    if (state.adjutantSquads[uiState.selectedSquad - 1]) {
      return;
    }
    uiState = { ...uiState, orderMode: mode };
    syncHud();
  };

  const toggleUpgrade = (): void => {
    uiState = { ...uiState, upgradeOpen: !uiState.upgradeOpen };
    syncHud();
  };

  const changeSpeed = (): void => {
    const speed = nextSpeed(uiState.speed);
    uiState = { ...uiState, speed };
    client.setSpeed(speed);
    interpolator.setSpeed(speed);
    syncHud();
  };

  const toggleSquadAdjutant = (squad: 1 | 2 | 3 | 4): void => {
    const state = client.getState();
    if (state.status !== "running" || squad > squadCountOf(state)) {
      return;
    }
    const nextEnabled = !state.adjutantSquads[squad - 1];
    if (client.setSquadAdjutant(squad, nextEnabled)) {
      noticeLog.push(
        "info",
        state.tick,
        `部隊${squad}の女神を${nextEnabled ? "オン" : "オフ"}にしました`,
      );
      syncHud();
    }
  };

  const toggleAllAdjutants = (): void => {
    const state = client.getState();
    if (state.status !== "running") {
      return;
    }
    const nextEnabled = !allAdjutantsOn(state);
    if (client.setAllAdjutants(nextEnabled)) {
      noticeLog.push(
        "info",
        state.tick,
        `全部隊の女神を${nextEnabled ? "オン" : "オフ"}にしました`,
      );
      syncHud();
    }
  };

  const issueMoveCommand = (point: { readonly x: number; readonly y: number }): void => {
    const state = client.getState();
    if (state.status !== "running") {
      return;
    }
    const squad = uiState.selectedSquad;
    if (state.adjutantSquads[squad - 1]) {
      noticeLog.push("warn", state.tick, `部隊${squad}は女神が操作中です（オフにしてください）`);
      syncHud();
      return;
    }
    const mode = uiState.orderMode;
    if (client.sendCommand({ type: mode, squad, point })) {
      noticeLog.push(
        "info",
        state.tick,
        `部隊${squad}へ${orderLabel(mode)}を指示 (${point.x}, ${point.y})`,
      );
      syncHud();
    }
  };

  const resultModal = new ResultModalController(modalRoot, {
    onRestart: startNewRun,
    onOpenSave: () => saveDialog.show(),
    ...(picked === null && { onOpenFormation: () => formation.show() }),
  });
  // A picked run adds nothing to the save, so it shows no stars.
  const showResult = (result: Result, replay: SessionReplay | null): void =>
    resultModal.show(result, replay, picked === null ? starsForRun(result) : null);
  // Without the query: a picked run would not start from the save.
  const saveDialog = new SaveDialog(modalRoot, store, () =>
    window.location.assign(window.location.pathname),
  );
  const formation = new FormationScreen(modalRoot, store, {
    onStart: startNewRun,
    onOpenSave: () => saveDialog.show(),
  });

  const hud = new HudController(
    { hudRoot, forecastRoot, commandRoot, upgradeRoot, logRoot },
    {
      onRestart: startNewRun,
      onNextSpeed: changeSpeed,
      onSelectSquad: selectSquad,
      onSetOrderMode: setOrderMode,
      onGatherGuild: () => {
        const view = client.getState().view;
        if (view !== null) {
          issueMoveCommand({ x: view.guild.x, y: view.guild.y });
        }
      },
      onBuyNode: (node) => {
        const state = client.getState();
        if (state.status !== "running") {
          return;
        }
        const squad = uiState.selectedSquad;
        if (state.adjutantSquads[squad - 1]) {
          noticeLog.push(
            "warn",
            state.tick,
            `部隊${squad}は女神が操作中です（オフにしてください）`,
          );
          syncHud();
          return;
        }
        const sent = client.sendCommand({
          type: "buy",
          squad,
          node,
        });
        if (sent) {
          noticeLog.push("info", state.tick, `部隊${squad}: ${nodeLabel(node)} の購入を指示`);
          syncHud();
        }
      },
      onOpenResultModal: () => {
        const state = client.getState();
        if (state.result !== null) {
          showResult(state.result, state.replay);
        }
      },
      onToggleLogLevel: (level) => {
        noticeLog.toggleLevel(level);
        syncHud();
      },
      onToggleSquadAdjutant: toggleSquadAdjutant,
      onToggleAllAdjutants: toggleAllAdjutants,
    },
  );
  hud.bindUpgradeToggle(toggleUpgrade);

  const client = new RunClient(
    worker as unknown as ClientMessagePort,
    {
      onTerrain: (terrain) => {
        renderer.setTerrain(terrain);
      },
      onSnapshot: (view, events, ticksAdvanced) => {
        interpolator.pushSnapshot(view, events, performance.now(), ticksAdvanced);
        for (const ev of events) {
          if (ev.kind === EV_APEX_FORECAST) {
            noticeLog.push("warn", ev.tick, `灯喰いの出現予告（段${ev.v3}）`);
          } else if (ev.kind === EV_DEPTH) {
            noticeLog.push("info", ev.tick, `夜の深さが段 ${ev.v1} に上がりました`);
          }
        }
        syncHud();
      },
      onRejections: (rejections, tick) => {
        for (const rej of rejections) {
          const info = rejectReasonInfo(rej.reason);
          noticeLog.push(info.level, rej.tick ?? tick, info.label);
        }
        syncHud();
      },
      onEnded: (result, replay) => {
        if (picked === null) {
          const problem = store.update((profile) => applyRunResult(profile, result));
          if (problem !== null) {
            noticeLog.push("warn", result.end_tick, SAVE_PROBLEM_LABELS[problem]);
          }
        }
        syncHud();
        showResult(result, replay);
      },
      onError: (message) => {
        noticeLog.push("error", client.getState().tick, message);
        syncHud();
      },
    },
    nextRun().goddess,
  );

  worker.addEventListener("error", (event) => {
    client.reportError(event.message || "Web Worker error");
  });
  worker.addEventListener("messageerror", () => {
    client.reportError("Web Worker message deserialization error");
  });

  const homeButton = document.createElement("button");
  homeButton.type = "button";
  homeButton.className = "hud-button map-home-btn";
  homeButton.textContent = "全体表示";
  homeButton.hidden = true;
  homeButton.addEventListener("click", () => renderer.goHome());
  stageRoot.append(homeButton);

  const canvas = renderer.getCanvas();
  if (canvas !== null) {
    const gestures = new MapGestures({
      onTap: (x, y) => {
        const worldPoint = renderer.screenToWorld(x, y);
        if (worldPoint !== null && !resultModal.isOpen()) {
          issueMoveCommand(worldPoint);
        }
      },
      onPan: (dx, dy) => renderer.panBy(dx, dy),
      onZoom: (x, y, factor) => renderer.zoomAt(x, y, factor),
    });
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || resultModal.isOpen()) {
        return;
      }
      // So that a drag goes on over the panels.
      canvas.setPointerCapture(event.pointerId);
      gestures.down(event);
    });
    canvas.addEventListener("pointermove", (event) => {
      gestures.move(event);
      canvas.classList.toggle("moving", gestures.isMoving());
    });
    canvas.addEventListener("pointerup", (event) => {
      gestures.up(event);
      canvas.classList.remove("moving");
    });
    canvas.addEventListener("pointercancel", (event) => {
      gestures.cancel(event);
      canvas.classList.remove("moving");
    });
    canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        gestures.wheel(event);
      },
      { passive: false },
    );
  }

  window.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ) {
      return;
    }
    if (event.key === "Escape" && resultModal.isOpen()) {
      resultModal.hide();
      return;
    }
    if (resultModal.isOpen()) {
      return;
    }
    const action = resolveKeyAction(event.key, DEFAULT_CONTROL_BINDINGS, {
      shiftKey: event.shiftKey,
    });
    if (action === null) {
      return;
    }
    event.preventDefault();
    switch (action.kind) {
      case "select_squad":
        selectSquad(action.squad);
        break;
      case "set_order_mode":
        setOrderMode(action.mode);
        break;
      case "toggle_upgrade":
        toggleUpgrade();
        break;
      case "next_speed":
        changeSpeed();
        break;
      case "gather_guild": {
        const view = client.getState().view;
        if (view !== null) {
          issueMoveCommand({ x: view.guild.x, y: view.guild.y });
        }
        break;
      }
      case "toggle_squad_adjutant":
        toggleSquadAdjutant(uiState.selectedSquad);
        break;
      case "toggle_all_adjutants":
        toggleAllAdjutants();
        break;
    }
  });

  const frame = (nowMs: number): void => {
    rafId = null;
    if (document.hidden) {
      return;
    }

    fpsFrameCount++;
    const elapsed = nowMs - fpsWindowStart;
    if (elapsed >= FPS_WINDOW_MS) {
      currentFps = (fpsFrameCount * 1000) / elapsed;
      fpsFrameCount = 0;
      fpsWindowStart = nowMs;
      if (nowMs - lastHudSyncAt >= FPS_WINDOW_MS) {
        syncHud();
      }
    }

    renderer.render(interpolator, nowMs);
    homeButton.hidden = renderer.isHome();
    rafId = requestAnimationFrame(frame);
  };

  const startLoop = (): void => {
    if (rafId === null && !document.hidden) {
      fpsFrameCount = 0;
      fpsWindowStart = performance.now();
      rafId = requestAnimationFrame(frame);
    }
  };

  const stopLoop = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopLoop();
    } else {
      startLoop();
    }
  });

  // The window, or on a phone also a panel that opens, changes the room for the map.
  // On a wide screen the command bar lies on the map and covers its bottom.
  const roomObserver = new ResizeObserver(() => {
    const mapBottom = stageRoot.getBoundingClientRect().bottom;
    const barTop = commandRoot.getBoundingClientRect().top;
    renderer.resize(Math.max(0, mapBottom - barTop));
  });
  roomObserver.observe(stageRoot);
  roomObserver.observe(commandRoot);

  window.addEventListener("beforeunload", () => {
    stopLoop();
    client.dispose();
    renderer.destroy();
  });

  renderer.setSelectedSquad(uiState.selectedSquad);
  if (picked === null) {
    formation.show();
  } else {
    startNewRun();
  }
  // After the start, which clears the log.
  if (parsedUrl.seedWasInvalid) {
    noticeLog.push("warn", 0, "URL の seed 指定が不正なため、新しいランとして開始します。");
  }
  if (parsedUrl.setupWasInvalid) {
    noticeLog.push("warn", 0, "URL の setup 指定が不正なため、標準の準備で開始します。");
  }
  syncHud();
  startLoop();

  // Login is an extra on the side: the run above does not wait for it.
  const account = new AccountController(hudRoot, (message) => {
    noticeLog.push("warn", client.getState().tick, message);
    syncHud();
  });
  const cleanHref = withoutLoginFailure(window.location.href);
  if (cleanHref !== null) {
    window.history.replaceState(null, "", cleanHref);
    // The way back from a login has no query, so it leads to the formation screen.
    formation.notice("ログインできませんでした。もう一度お試しください。");
  }
  void account.start();
}

bootstrap().catch((err: unknown) => {
  const hudRoot = document.getElementById("hud");
  if (hudRoot !== null) {
    const message = err instanceof Error ? err.message : String(err);
    const box = document.createElement("div");
    box.className = "hud-error";
    box.textContent = `初期化エラー: ${message}`;
    hudRoot.append(box);
  }
});
