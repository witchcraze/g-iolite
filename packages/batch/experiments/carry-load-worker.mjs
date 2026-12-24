// Uninstrumented shared core+bot loop for #356. Run in Node or a real browser
// Web Worker; no UI/VFX/timer scheduling, no per-tick observers or eventSink.
import { createViewBuffer, newSim } from "@g-iolite/core";
import { createRunBot } from "@g-iolite/bots";

export function simulate({ setup, bot, seed, bseed }) {
  const start = globalThis.performance.now();
  const sim = newSim({ seed, setup });
  const driver = createRunBot(bot, setup, bseed);
  driver.useTerrain?.(sim.terrainView());
  const buffer = createViewBuffer();
  let steps = 0;
  while (!sim.over()) {
    sim.step(driver.act(sim.viewInto(buffer)));
    steps++;
  }
  const result = sim.result();
  return { result, steps, ms: globalThis.performance.now() - start };
}
if (typeof globalThis.self === "object" && typeof globalThis.self.postMessage === "function") {
  globalThis.self.addEventListener("message", ({ data }) => {
    try {
      globalThis.self.postMessage(simulate(data));
    } catch (e) {
      globalThis.self.postMessage({ error: String(e) });
    }
  });
}
