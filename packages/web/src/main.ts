import "./styles.css";
import "./icons.css";
import type { Result } from "@g-iolite/core";
import {
  EV_APEX_FORECAST,
  EV_DEPTH,
  DEFAULT_MAX_CATCH_UP_TICKS,
  resolveTuning,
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
import { ControlPanel, type ControlUiState, type SquadNumber } from "./controlPanel.js";
import { DEFAULT_CONTROL_BINDINGS, nextSpeed, resolveKeyAction } from "./controls.js";
import { DebugPanel } from "./debugPanel.js";
import { FormationScreen } from "./formation.js";
import { attachHints } from "./hints.js";
import { InfoPanel } from "./infoPanel.js";
import { SnapshotInterpolator } from "./interpolator.js";
import { goddessLabel, nodeLabel, rejectReasonInfo } from "./labels.js";
import { NoticeLog } from "./log.js";
import { MapGestures } from "./mapGestures.js";
import { mapScale } from "./mapScale.js";
import { PressGuard } from "./pressGuard.js";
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
  const infoRoot = requireElement("info-panel");
  const debugRoot = requireElement("debug-panel");
  const controlRoot = requireElement("control-panel");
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
  // The current profile has only one goddess kind; picked runs can use the old unnamed bot.
  const goddessKind = nextRun().goddess;
  const goddessName = goddessLabel(goddessKind);

  const renderer = new TopDownRenderer(stageRoot, parsedUrl.debug);
  await renderer.init();

  const interpolator = new SnapshotInterpolator();
  const noticeLog = new NoticeLog();
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });

  let currentFps = 0;
  let fpsFrameCount = 0;
  let fpsWindowStart = performance.now();
  let rafId: number | null = null;
  let lastHudSyncAt = 0;

  let uiState: ControlUiState = { selectedSquad: 1, speed: 1, wholeMap: true };

  const syncHud = (): void => {
    const state = client.getState();
    infoPanel.update(state, noticeLog);
    controlPanel.update(state, uiState);
    debugPanel?.update(state, noticeLog, currentFps);
    lastHudSyncAt = performance.now();
  };

  const pressGuard = new PressGuard();
  const holdSecondPress = (): void => pressGuard.hold(performance.now());
  window.addEventListener("pointerdown", (event) => pressGuard.pointerDown(event), true);
  window.addEventListener("click", (event) => pressGuard.click(event), true);

  const startNewRun = (): void => {
    const seed = parsedUrl.explicitSeed ?? generateRunSeed();
    const run = nextRun();
    interpolator.reset();
    currentFps = 0;
    fpsFrameCount = 0;
    fpsWindowStart = performance.now();
    resultModal.reset();
    noticeLog.clear();
    // Even when the tab sleeps, send at least one View during every nest forecast.
    // That leaves its location available for the streetlight after it disappears.
    const lead = resolveTuning(run.setup.tuning).tuning.nest_forecast_ticks;
    client.start({
      seed,
      setup: run.setup,
      adjutants: run.adjutants,
      maxCatchUpTicks: Math.max(1, Math.min(DEFAULT_MAX_CATCH_UP_TICKS, lead)),
    });
    syncHud();
  };
  const startByPress = (): void => {
    holdSecondPress();
    startNewRun();
  };

  const selectSquad = (squad: SquadNumber): void => {
    // The setup may have fewer squads than the keys 1-4 (#121).
    if (squad > squadCountOf(client.getState())) {
      return;
    }
    uiState = { ...uiState, selectedSquad: squad };
    renderer.setSelectedSquad(squad);
    syncHud();
  };

  const changeSpeed = (): void => {
    const speed = nextSpeed(uiState.speed);
    uiState = { ...uiState, speed };
    client.setSpeed(speed);
    interpolator.setSpeed(speed);
    syncHud();
  };

  const toggleSquadAdjutant = (squad: SquadNumber): void => {
    const state = client.getState();
    if (state.status !== "running" || squad > squadCountOf(state)) {
      return;
    }
    const nextEnabled = !state.adjutantSquads[squad - 1];
    if (client.setSquadAdjutant(squad, nextEnabled)) {
      noticeLog.push(
        "info",
        state.tick,
        `部隊${squad}の${goddessName}を${nextEnabled ? "オン" : "オフ"}にしました`,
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
        `全部隊の${goddessName}を${nextEnabled ? "オン" : "オフ"}にしました`,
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
      noticeLog.push(
        "warn",
        state.tick,
        `部隊${squad}は${goddessName}が操作中です（オフにしてください）`,
      );
      syncHud();
      return;
    }
    if (state.view?.squads[squad - 1]?.deployed === false) {
      noticeLog.push("warn", state.tick, `部隊${squad}は未出撃です（先に出撃してください）`);
      syncHud();
      return;
    }
    if (client.sendCommand({ type: "move", squad, point })) {
      noticeLog.push("info", state.tick, `部隊${squad}へ移動を指示 (${point.x}, ${point.y})`);
      syncHud();
    }
  };

  const resultModal = new ResultModalController(modalRoot, {
    onRestart: startByPress,
    onOpenSave: () => saveDialog.show(),
    ...(picked === null && {
      onOpenFormation: () => {
        formation.show();
        holdSecondPress();
      },
    }),
  });
  // A picked run adds nothing to the save, so it shows no stars.
  const showResult = (result: Result, replay: SessionReplay | null): void =>
    resultModal.show(result, replay, picked === null ? starsForRun(result) : null);
  // Without the query: a picked run would not start from the save.
  const saveDialog = new SaveDialog(modalRoot, store, () =>
    window.location.assign(window.location.pathname),
  );
  const formation = new FormationScreen(modalRoot, store, {
    onStart: startByPress,
    onOpened: holdSecondPress,
    onOpenSave: () => saveDialog.show(),
  });

  const infoPanel = new InfoPanel(infoRoot);
  const controlPanel = new ControlPanel(
    controlRoot,
    {
      onRestart: startByPress,
      onNextSpeed: changeSpeed,
      onSelectSquad: selectSquad,
      onWholeMap: () => renderer.goHome(),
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
            `部隊${squad}は${goddessName}が操作中です（オフにしてください）`,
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
      onToggleSquadAdjutant: toggleSquadAdjutant,
      onToggleAllAdjutants: toggleAllAdjutants,
    },
    goddessName,
  );
  attachHints(controlRoot);
  debugRoot.hidden = !parsedUrl.debug;
  const debugPanel = parsedUrl.debug ? new DebugPanel(debugRoot, noticeLog) : null;

  const client = new RunClient(
    worker as unknown as ClientMessagePort,
    {
      onTerrain: (terrain) => {
        const { guildMax, setup } = client.getState();
        renderer.startRun(terrain, guildMax, mapScale(setup?.tuning));
      },
      onSnapshot: (view, events, ticksAdvanced) => {
        // Read the current state even if the visibility event has not run yet.
        interpolator.setVisible(!document.hidden);
        interpolator.pushSnapshot(view, events, performance.now(), ticksAdvanced);
        for (const ev of events) {
          if (ev.kind === EV_APEX_FORECAST) {
            noticeLog.push("info", ev.tick, `灯喰いの出現予告（段${ev.v3}）`);
          } else if (ev.kind === EV_DEPTH) {
            noticeLog.push("info", ev.tick, `夜の深さが段 ${ev.v1} に上がりました`);
          }
        }
        syncHud();
      },
      onRejections: (rejections, tick) => {
        for (const rej of rejections) {
          const info = rejectReasonInfo(rej.reason, goddessName);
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
    goddessKind,
  );

  worker.addEventListener("error", (event) => {
    client.reportError(event.message || "Web Worker error");
  });
  worker.addEventListener("messageerror", () => {
    client.reportError("Web Worker message deserialization error");
  });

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

    renderer.render(interpolator, nowMs);
    // Count real game frames, not the blank canvas while the worker starts.
    if (interpolator.getCurrentView() === null) {
      fpsWindowStart = nowMs;
    } else {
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
    }

    if (renderer.isHome() !== uiState.wholeMap) {
      uiState = { ...uiState, wholeMap: renderer.isHome() };
      syncHud();
    }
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
    interpolator.setVisible(!document.hidden);
    if (document.hidden) {
      stopLoop();
    } else {
      startLoop();
    }
  });

  // The window changes the room for the map.
  // The control panel lies on the map and covers its bottom.
  const roomObserver = new ResizeObserver(() => {
    const mapBottom = stageRoot.getBoundingClientRect().bottom;
    const barTop = controlRoot.getBoundingClientRect().top;
    renderer.resize(Math.max(0, mapBottom - barTop));
  });
  // The news lies on its top.
  const newsObserver = new ResizeObserver(() => {
    const map = stageRoot.getBoundingClientRect();
    const news = infoPanel.lasting.getBoundingClientRect();
    renderer.setNews(news.bottom - map.top);
  });
  newsObserver.observe(infoPanel.lasting);
  roomObserver.observe(stageRoot);
  roomObserver.observe(controlRoot);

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
  const account = new AccountController(controlPanel.menuRoot, modalRoot, (message) => {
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
  const infoRoot = document.getElementById("info-panel");
  if (infoRoot !== null) {
    const message = err instanceof Error ? err.message : String(err);
    const box = document.createElement("div");
    box.className = "info-error";
    box.textContent = `初期化エラー: ${message}`;
    infoRoot.append(box);
  }
});
