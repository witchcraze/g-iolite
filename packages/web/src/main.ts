import "./styles.css";
import { DEFAULT_SEED, RunClient, type ClientMessagePort } from "./client.js";
import { HudController } from "./hud.js";
import { SnapshotInterpolator } from "./interpolator.js";
import { TopDownRenderer } from "./renderer.js";

const FPS_WINDOW_MS = 500;

async function bootstrap(): Promise<void> {
  const stageRoot = document.getElementById("stage-root");
  const hudRoot = document.getElementById("hud");
  if (stageRoot === null || hudRoot === null) {
    throw new Error("web: missing #stage-root or #hud container");
  }

  const renderer = new TopDownRenderer(stageRoot);
  await renderer.init();

  const interpolator = new SnapshotInterpolator();
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });

  let currentFps = 0;
  let fpsFrameCount = 0;
  let fpsWindowStart = performance.now();
  let rafId: number | null = null;
  let lastHudSyncAt = 0;

  const hud = new HudController(hudRoot, () => {
    interpolator.reset();
    client.restart();
  });

  const client = new RunClient(worker as unknown as ClientMessagePort, {
    onSnapshot: (view, events, ticksAdvanced) => {
      interpolator.pushSnapshot(view, events, performance.now(), ticksAdvanced);
      hud.update(client.getState(), currentFps);
      lastHudSyncAt = performance.now();
    },
    onEnded: () => {
      hud.update(client.getState(), currentFps);
    },
    onError: () => {
      hud.update(client.getState(), currentFps);
    },
  });

  worker.addEventListener("error", (event) => {
    client.reportError(event.message || "Web Worker error");
  });
  worker.addEventListener("messageerror", () => {
    client.reportError("Web Worker message deserialization error");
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
        hud.update(client.getState(), currentFps);
        lastHudSyncAt = nowMs;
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

  client.start({ seed: DEFAULT_SEED });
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
