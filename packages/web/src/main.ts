import "./styles.css";
import "./icons.css";
import type { GuildDamageView, Result } from "@g-iolite/core";
import {
  EV_APEX_FORECAST,
  EV_DEPTH,
  EV_NEST_RENEWAL_NOTICE,
  EV_NEST_RETIRE,
  DEFAULT_MAX_CATCH_UP_TICKS,
  resolveTuning,
  adjutantKindForPreset,
  PROFILED_GODDESS_KIND,
  debugGoddessTrialAdjutants,
  debugRosterAdjutants,
  resolveRosterGoddess,
  GODDESS_ROSTER_VERSION,
  applyNormalRunResult,
  normalOriginFromProfile,
  resolveSetupPreset,
  runFromProfile,
  normalRunStars,
  type GoddessTraceEntry,
  type NormalRunOrigin,
  type ProfileRun,
  type SessionReplay,
} from "@g-iolite/session";
import { AccountController, withoutLoginFailure } from "./account.js";
import {
  RunClient,
  allAdjutantsOn,
  hasGoddessAssignment,
  isRunCommandReady,
  squadCountOf,
  type ClientMessagePort,
} from "./client.js";
import { EV_NEST_DESTROY_KIND, EV_ULTIMATE_KIND } from "./combat.js";
import {
  ControlPanel,
  runAllGoddessName,
  runGoddessName,
  type ControlUiState,
  type SquadNumber,
} from "./controlPanel.js";
import { DEFAULT_CONTROL_BINDINGS, nextSpeed, resolveKeyAction } from "./controls.js";
import { DebugPanel } from "./debugPanel.js";
import { showDebugLaunch } from "./debugLaunch.js";
import { FormationScreen } from "./formation.js";
import { planGroupMove, toggleGroupSquad } from "./groupMove.js";
import { attachHints } from "./hints.js";
import { InfoPanel } from "./infoPanel.js";
import { SnapshotInterpolator } from "./interpolator.js";
import {
  goddessLabel,
  formatCentiLoot,
  jobLabel,
  nodeLabel,
  rejectReasonInfo,
  rosterTrialSummary,
} from "./labels.js";
import { NoticeLog } from "./log.js";
import { MapGestures } from "./mapGestures.js";
import { mapScale } from "./mapScale.js";
import { PressGuard } from "./pressGuard.js";
import { TopDownRenderer } from "./renderer.js";
import { ResultModalController } from "./resultModal.js";
import { ProfileStore, SAVE_PROBLEM_LABELS, browserStorage } from "./save.js";
import { SaveDialog } from "./saveDialog.js";
import { generateRunSeed, parseRunUrl } from "./url.js";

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
  const isDebug = parsedUrl.mode === "debug";
  const groupMoveTrial =
    isDebug &&
    (parsedUrl.setupPreset === "squads_8_trial" || parsedUrl.setupPreset === "squads_20_trial");
  const path = window.location.pathname;
  if (isDebug && !parsedUrl.autoStart) {
    // No game worker, renderer, profile or account until a trial starts.
    showDebugLaunch(modalRoot, {
      onStart: (search) => window.location.replace(path + search),
      onNormal: () => window.location.replace(path),
    });
    return;
  }
  // A debug page has no normal-profile capability at all, including import,
  // export, formation, account, or the reward path.
  const store = isDebug ? null : new ProfileStore(browserStorage());
  const nextRun: () => ProfileRun & { readonly normalOrigin?: NormalRunOrigin } =
    store === null
      ? () => {
          const setup = resolveSetupPreset(parsedUrl.setupPreset);
          const trial = parsedUrl.goddessTrial;
          const roster = parsedUrl.rosterTrial;
          return {
            setup,
            goddess:
              trial === undefined && roster === undefined
                ? adjutantKindForPreset(parsedUrl.setupPreset)
                : PROFILED_GODDESS_KIND,
            adjutants:
              roster !== undefined
                ? debugRosterAdjutants(roster, setup.squad_jobs.length)
                : trial === undefined
                  ? {}
                  : debugGoddessTrialAdjutants(trial, setup.squad_jobs.length),
          };
        }
      : () => {
          const profile = store.profile();
          return { ...runFromProfile(profile), normalOrigin: normalOriginFromProfile(profile) };
        };
  // The fallback is for debug/legacy presets; normal names follow each new run's roster.
  const initialRun = nextRun();
  const goddessKind = initialRun.goddess;
  // A normal formation can acquire a technique *after* this page opens.
  // The selected squad's live View decides whether its button is shown.
  const ultimateControl = !isDebug || (initialRun.setup.ultimate_jobs?.length ?? 0) > 0;
  const roster =
    parsedUrl.rosterTrial === undefined
      ? undefined
      : resolveRosterGoddess(
          parsedUrl.rosterTrial.id,
          GODDESS_ROSTER_VERSION,
          parsedUrl.rosterTrial.growth,
        );
  const goddessName = roster === undefined ? goddessLabel(goddessKind) : roster.entry.name;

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
  let disposed = false;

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
    uiState = { ...uiState, groupSelection: undefined, groupLastSubmission: undefined };
    renderer.setSelectedSquad(uiState.selectedSquad);
    if (uiState.selectedSquad > run.setup.squad_jobs.length) {
      uiState = { ...uiState, selectedSquad: 1 };
      renderer.setSelectedSquad(1);
    }
    interpolator.reset();
    currentFps = 0;
    fpsFrameCount = 0;
    fpsWindowStart = performance.now();
    resultModal.reset();
    noticeLog.clear();
    debugPanel?.clearGoddessDecisions();
    // Even when the tab sleeps, send at least one View during every nest forecast.
    // That leaves its location available for the streetlight after it disappears.
    const lead = resolveTuning(run.setup.tuning).tuning.nest_forecast_ticks;
    client.start({
      seed,
      playMode: parsedUrl.mode,
      ...(isDebug && parsedUrl.debug ? { traceGoddessDecisions: true } : {}),
      setup: run.setup,
      adjutants: run.adjutants,
      ...(run.normalOrigin !== undefined ? { normalOrigin: run.normalOrigin } : {}),
      maxCatchUpTicks: Math.max(1, Math.min(DEFAULT_MAX_CATCH_UP_TICKS, lead)),
    });
    syncHud();
  };
  const startByPress = (): void => {
    holdSecondPress();
    startNewRun();
  };

  const selectSquad = (squad: SquadNumber): void => {
    // The setup may have fewer squads than the numbered keys (#121, #433).
    if (!Number.isSafeInteger(squad) || squad < 1 || squad > squadCountOf(client.getState())) {
      return;
    }
    if (uiState.groupSelection !== undefined) {
      const groupSelection = toggleGroupSquad(uiState.groupSelection, squad);
      uiState = { ...uiState, groupSelection };
      renderer.setGroupSelection(groupSelection);
    } else {
      uiState = { ...uiState, selectedSquad: squad };
      renderer.setSelectedSquad(squad);
    }
    syncHud();
  };

  const toggleGroupMove = (): void => {
    if (!groupMoveTrial || !isRunCommandReady(client.getState())) return;
    if (uiState.groupSelection === undefined) {
      const groupSelection = [uiState.selectedSquad];
      uiState = { ...uiState, groupSelection, groupLastSubmission: undefined };
      renderer.setGroupSelection(groupSelection);
    } else {
      uiState = { ...uiState, groupSelection: undefined, groupLastSubmission: undefined };
      renderer.setSelectedSquad(uiState.selectedSquad);
    }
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
    if (
      uiState.groupSelection !== undefined ||
      !isRunCommandReady(state) ||
      squad > squadCountOf(state)
    ) {
      return;
    }
    if (!hasGoddessAssignment(state, squad)) {
      noticeLog.push("info", state.tick, `部隊${squad}に担当女神がいません`);
      syncHud();
      return;
    }
    const nextEnabled = !state.adjutantSquads[squad - 1];
    if (client.setSquadAdjutant(squad, nextEnabled)) {
      noticeLog.push(
        "info",
        state.tick,
        `部隊${squad}の${runGoddessName(state, squad, goddessName)}を${nextEnabled ? "オン" : "オフ"}にしました`,
      );
      syncHud();
    }
  };

  const toggleAllAdjutants = (): void => {
    const state = client.getState();
    if (uiState.groupSelection !== undefined || !isRunCommandReady(state)) {
      return;
    }
    const nextEnabled = !allAdjutantsOn(state);
    if (client.setAllAdjutants(nextEnabled)) {
      noticeLog.push(
        "info",
        state.tick,
        `${state.assignedGoddessIds === undefined ? `全部隊の${goddessName}` : runAllGoddessName(state, goddessName)}を${nextEnabled ? "オン" : "オフ"}にしました`,
      );
      syncHud();
    }
  };

  const issueMoveCommand = (point: { readonly x: number; readonly y: number }): void => {
    const state = client.getState();
    if (!isRunCommandReady(state)) {
      return;
    }
    if (uiState.groupSelection !== undefined) {
      const { targets, skipped } = planGroupMove(state, uiState.groupSelection);
      const sent = targets.filter((squad) => client.sendCommand({ type: "move", squad, point }));
      const excluded = skipped.length ? `・除外: ${skipped.join("、")}` : "";
      const groupLastSubmission = `一括移動: ${sent.length}隊へ送信（受付は別）${excluded}`;
      noticeLog.push(
        sent.length && !skipped.length ? "info" : "warn",
        state.tick,
        groupLastSubmission,
      );
      uiState = { ...uiState, groupLastSubmission };
      if (sent.length !== 0) {
        uiState = { ...uiState, groupSelection: undefined };
        renderer.setSelectedSquad(uiState.selectedSquad);
      }
      syncHud();
      return;
    }
    const squad = uiState.selectedSquad;
    if (state.adjutantSquads[squad - 1]) {
      noticeLog.push(
        "warn",
        state.tick,
        `部隊${squad}は${runGoddessName(state, squad, goddessName)}が操作中です（オフにしてください）`,
      );
      syncHud();
      return;
    }
    if (state.view.squads[squad - 1]?.deployed === false) {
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
    ...(store !== null && {
      onOpenSave: () => saveDialog?.show(),
      onOpenFormation: () => {
        formation?.show();
        holdSecondPress();
      },
    }),
    ...(isDebug && {
      onDebugSettings: () => leavePage("?mode=debug"),
      onNormalMode: () => leavePage(""),
    }),
    playMode: parsedUrl.mode,
  });
  const saveDialog = store === null ? null : new SaveDialog(modalRoot, store, () => leavePage(""));
  const formation =
    store === null || saveDialog === null
      ? null
      : new FormationScreen(modalRoot, store, {
          onStart: startByPress,
          onOpened: holdSecondPress,
          onOpenSave: () => saveDialog.show(),
          onOpenDebug: () => leavePage("?mode=debug"),
        });
  const showResult = (
    result: Result,
    replay: SessionReplay | null,
    damage: GuildDamageView | undefined,
  ): void =>
    resultModal.show(
      result,
      replay,
      store !== null && replay !== null ? normalRunStars(result, replay) : null,
      damage,
    );

  const infoPanel = new InfoPanel(infoRoot, parsedUrl.mode);
  const controlPanel = new ControlPanel(
    controlRoot,
    {
      onRestart: startByPress,
      onNextSpeed: changeSpeed,
      onSelectSquad: selectSquad,
      ...(groupMoveTrial && { onToggleGroupMove: toggleGroupMove }),
      onWholeMap: () => renderer.goHome(),
      onBuyNode: (node) => {
        const state = client.getState();
        if (
          uiState.groupSelection !== undefined ||
          !isRunCommandReady(state) ||
          state.view.economy_rules === "none"
        ) {
          return;
        }
        const squad = uiState.selectedSquad;
        if (state.adjutantSquads[squad - 1]) {
          noticeLog.push(
            "warn",
            state.tick,
            `部隊${squad}は${runGoddessName(state, squad, goddessName)}が操作中です（オフにしてください）`,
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
      ...(ultimateControl && {
        onUltimate: (squad: number) => {
          const state = client.getState();
          if (
            uiState.groupSelection === undefined &&
            isRunCommandReady(state) &&
            squad === uiState.selectedSquad &&
            !state.adjutantSquads[squad - 1] &&
            state.view.squads[squad - 1]?.ultimate?.ready
          ) {
            client.sendCommand({ type: "ultimate", squad });
          }
        },
      }),
      onOpenResultModal: () => {
        const state = client.getState();
        if (state.result !== null) {
          showResult(state.result, state.replay, state.view?.guild_damage);
        }
      },
      onToggleSquadAdjutant: toggleSquadAdjutant,
      onToggleAllAdjutants: toggleAllAdjutants,
      ...(isDebug && {
        onDebugSettings: () => leavePage("?mode=debug"),
        onNormalMode: () => leavePage(""),
      }),
    },
    goddessName,
  );
  attachHints(controlRoot);
  debugRoot.hidden = !parsedUrl.debug;
  const debugPanel = parsedUrl.debug
    ? new DebugPanel(
        debugRoot,
        noticeLog,
        roster === undefined ? undefined : rosterTrialSummary(roster),
      )
    : null;

  const client = new RunClient(
    worker as unknown as ClientMessagePort,
    {
      onTerrain: (terrain) => {
        const { guildMax, setup } = client.getState();
        interpolator.setFrontRenewalTrial(setup?.front_renewal_trial === true);
        renderer.startRun(terrain, guildMax, mapScale(setup?.tuning));
      },
      onSnapshot: (view, events, ticksAdvanced) => {
        // Read the current state even if the visibility event has not run yet.
        interpolator.setVisible(!document.hidden);
        interpolator.pushSnapshot(view, events, performance.now(), ticksAdvanced);
        for (const ev of events) {
          if (ev.kind === EV_APEX_FORECAST) {
            noticeLog.push("info", ev.tick, `灯喰いの出現予告（段${ev.v3}）`);
          } else if (ev.kind === EV_ULTIMATE_KIND) {
            noticeLog.push(
              "info",
              ev.tick,
              `部隊${ev.v1}・${jobLabel(view.squads[ev.v1 - 1]?.job ?? "")} 必殺技発動`,
            );
          } else if (ev.kind === EV_NEST_DESTROY_KIND && ev.v3 > 0) {
            noticeLog.push("info", ev.tick, `闇だまり攻略 +${formatCentiLoot(ev.v3)} TP`);
          } else if (ev.kind === EV_NEST_RENEWAL_NOTICE) {
            noticeLog.push("info", ev.tick, `闇だまり #${ev.v1} 更新予告・60秒後に新規予約停止`);
          } else if (ev.kind === EV_NEST_RETIRE) {
            noticeLog.push("info", ev.tick, `闇だまり #${ev.v1} 自然終了（攻略報酬なし）`);
          } else if (ev.kind === EV_DEPTH) {
            noticeLog.push("info", ev.tick, `夜の深さが段 ${ev.v1} に上がりました`);
          }
        }
        syncHud();
      },
      ...(debugPanel !== null
        ? {
            onGoddessDecisions: (decisions: readonly GoddessTraceEntry[]) =>
              debugPanel.appendGoddessDecisions(decisions),
          }
        : {}),
      onRejections: (rejections, tick) => {
        for (const rej of rejections) {
          const info = rejectReasonInfo(
            rej.reason,
            rej.squad === undefined
              ? goddessName
              : runGoddessName(client.getState(), rej.squad, goddessName),
          );
          noticeLog.push(info.level, rej.tick ?? tick, info.label);
        }
        syncHud();
      },
      onEnded: (result, replay, view) => {
        uiState = { ...uiState, groupSelection: undefined, groupLastSubmission: undefined };
        renderer.setSelectedSquad(uiState.selectedSquad);
        if (store !== null && normalRunStars(result, replay) !== null) {
          const problem = store.update((profile) => applyNormalRunResult(profile, result, replay));
          if (problem !== null) {
            noticeLog.push("warn", result.end_tick, SAVE_PROBLEM_LABELS[problem]);
          }
        } else if (store !== null) {
          noticeLog.push(
            "warn",
            result.end_tick,
            "通常ランとして確認できない結果はMPに加算しません。",
          );
        }
        syncHud();
        showResult(result, replay, view.guild_damage);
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
    if (event.key === "Escape" && uiState.groupSelection !== undefined) {
      event.preventDefault();
      toggleGroupMove();
      return;
    }
    const action = resolveKeyAction(event.key, DEFAULT_CONTROL_BINDINGS, {
      shiftKey: event.shiftKey,
    });
    if (
      action === null ||
      (action.kind === "select_squad" && action.squad > squadCountOf(client.getState()))
    ) {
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
    if (disposed || document.hidden) {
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
    if (!disposed && rafId === null && !document.hidden) {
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
  // Only the explicit detailed mode has this extra panel. Its size changes as
  // forecasts arrive or disappear; map labels should use the remaining space,
  // without resizing the existing canvas or measuring the panel on every RAF.
  const detailsObserver =
    debugPanel === null || nextRun().setup.nest_composition !== true
      ? null
      : new ResizeObserver(() => {
          const map = stageRoot.getBoundingClientRect();
          const details = debugRoot.getBoundingClientRect();
          renderer.setDetailsPanel({
            x: details.left - map.left,
            y: details.top - map.top,
            w: details.width,
            h: details.height,
          });
        });
  detailsObserver?.observe(debugRoot);
  detailsObserver?.observe(stageRoot);

  const disposeApp = (): void => {
    if (disposed) return;
    disposed = true;
    stopLoop();
    roomObserver.disconnect();
    newsObserver.disconnect();
    detailsObserver?.disconnect();
    client.dispose();
    renderer.destroy();
  };
  // Mode changes always create a fresh page/session. Stop the old worker
  // before navigation rather than keeping an editable mode flag on a live run.
  const leavePage = (search: string): void => {
    try {
      disposeApp();
    } finally {
      window.location.replace(path + search);
    }
  };
  window.addEventListener("beforeunload", disposeApp);
  window.addEventListener("pageshow", (event) => {
    // A browser history cache may restore a page whose worker was disposed.
    if (event.persisted && disposed) window.location.reload();
  });

  renderer.setSelectedSquad(uiState.selectedSquad);
  if (formation !== null) {
    formation.show();
    if (parsedUrl.ignoredDebugParams) {
      formation.notice(
        "通常プレイでは試遊URLの指定を使用しません。デバッグモードを選ぶと試遊できます。",
      );
    }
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
  if (parsedUrl.goddessTrialWasInvalid)
    noticeLog.push("warn", 0, "URL の goddess 指定が不正なため、従来の女神で開始します。");
  syncHud();
  startLoop();

  // Login is a normal-mode capability only; a debug run does not even
  // contact the account endpoint or offer login/logout/confirmation actions.
  if (formation !== null) {
    const account = new AccountController(controlPanel.menuRoot, modalRoot, (message) => {
      noticeLog.push("warn", client.getState().tick, message);
      syncHud();
    });
    const cleanHref = withoutLoginFailure(window.location.href);
    if (cleanHref !== null) {
      window.history.replaceState(null, "", cleanHref);
      formation.notice("ログインできませんでした。もう一度お試しください。");
    }
    void account.start();
  }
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
