import "./styles.css";
import type { OrderKindName } from "@g-iolite/core";
import { resolveSetupPreset } from "@g-iolite/session";
import { RunClient, type ClientMessagePort } from "./client.js";
import { DEFAULT_CONTROL_BINDINGS, resolveKeyAction } from "./controls.js";
import { HudController, type HudUiState } from "./hud.js";
import { SnapshotInterpolator } from "./interpolator.js";
import { jobLabel, nodeLabel, orderLabel, rejectReasonInfo } from "./labels.js";
import { NoticeLog } from "./log.js";
import { TopDownRenderer } from "./renderer.js";
import { ResultModalController } from "./resultModal.js";
import { generateRunSeed, parseRunUrl } from "./url.js";

const FPS_WINDOW_MS = 500;
const EV_APEX_FORECAST_KIND = 16;
const EV_DEPTH_KIND = 21;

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
  const setup = resolveSetupPreset(parsedUrl.setupPreset);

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
    setupPreset: parsedUrl.setupPreset,
  };

  if (parsedUrl.seedWasInvalid) {
    noticeLog.push("warn", 0, "URL の seed 指定が不正なため、新しいランとして開始します。");
  }
  if (parsedUrl.setupWasInvalid) {
    noticeLog.push("warn", 0, "URL の setup 指定が不正なため、標準の準備で開始します。");
  }

  const syncHud = (): void => {
    hud.update(client.getState(), uiState, noticeLog, currentFps);
    lastHudSyncAt = performance.now();
  };

  const startNewRun = (): void => {
    const seed = parsedUrl.explicitSeed ?? generateRunSeed();
    interpolator.reset();
    resultModal.reset();
    noticeLog.clear();
    client.start({ seed, setup });
    syncHud();
  };

  const selectSquad = (squad: 1 | 2 | 3 | 4): void => {
    uiState = { ...uiState, selectedSquad: squad };
    renderer.setSelectedSquad(squad);
    syncHud();
  };

  const setOrderMode = (mode: OrderKindName): void => {
    uiState = { ...uiState, orderMode: mode };
    syncHud();
  };

  const toggleUpgrade = (): void => {
    uiState = { ...uiState, upgradeOpen: !uiState.upgradeOpen };
    syncHud();
  };

  const issueMoveCommand = (point: { readonly x: number; readonly y: number }): void => {
    const state = client.getState();
    if (state.status !== "running") {
      return;
    }
    const mode = uiState.orderMode;
    const squad = uiState.selectedSquad;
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
  });

  const hud = new HudController(
    { hudRoot, forecastRoot, commandRoot, upgradeRoot, logRoot },
    {
      onRestart: startNewRun,
      onSelectSquad: selectSquad,
      onSetOrderMode: setOrderMode,
      onGatherGuild: () => {
        const view = client.getState().view;
        if (view !== null) {
          issueMoveCommand({ x: view.guild.x, y: view.guild.y });
        }
      },
      onBuyNode: (node, job) => {
        const state = client.getState();
        if (state.status !== "running") {
          return;
        }
        const squad = uiState.selectedSquad;
        const sent = client.sendCommand({
          type: "buy",
          squad,
          node,
          ...(job !== undefined ? { job } : {}),
        });
        if (sent) {
          const detail =
            job !== undefined ? `${nodeLabel(node)}→${jobLabel(job)}` : nodeLabel(node);
          noticeLog.push("info", state.tick, `部隊${squad}: ${detail} を購入`);
          syncHud();
        }
      },
      onOpenResultModal: () => {
        const res = client.getState().result;
        if (res !== null) {
          resultModal.show(res, uiState.setupPreset);
        }
      },
      onToggleLogLevel: (level) => {
        noticeLog.toggleLevel(level);
        syncHud();
      },
    },
  );
  hud.bindUpgradeToggle(toggleUpgrade);

  const client = new RunClient(worker as unknown as ClientMessagePort, {
    onSnapshot: (view, events, ticksAdvanced) => {
      interpolator.pushSnapshot(view, events, performance.now(), ticksAdvanced);
      for (const ev of events) {
        if (ev.kind === EV_APEX_FORECAST_KIND) {
          noticeLog.push("warn", ev.tick, `灯喰いの出現予告（段${ev.v3}）`);
        } else if (ev.kind === EV_DEPTH_KIND) {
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
    onEnded: (result) => {
      syncHud();
      resultModal.show(result, uiState.setupPreset);
    },
    onError: (message) => {
      noticeLog.push("error", client.getState().tick, message);
      syncHud();
    },
  });

  worker.addEventListener("error", (event) => {
    client.reportError(event.message || "Web Worker error");
  });
  worker.addEventListener("messageerror", () => {
    client.reportError("Web Worker message deserialization error");
  });

  const canvas = renderer.getCanvas();
  if (canvas !== null) {
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || resultModal.isOpen()) {
        return;
      }
      const worldPoint = renderer.screenToWorld(event.clientX, event.clientY);
      if (worldPoint !== null) {
        issueMoveCommand(worldPoint);
      }
    });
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
    const action = resolveKeyAction(event.key, DEFAULT_CONTROL_BINDINGS);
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
      case "gather_guild": {
        const view = client.getState().view;
        if (view !== null) {
          issueMoveCommand({ x: view.guild.x, y: view.guild.y });
        }
        break;
      }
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

  window.addEventListener("resize", () => {
    renderer.resize();
  });

  window.addEventListener("beforeunload", () => {
    stopLoop();
    client.dispose();
    renderer.destroy();
  });

  renderer.setSelectedSquad(uiState.selectedSquad);
  startNewRun();
  startLoop();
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
