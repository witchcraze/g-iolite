// #374: equal-budget public View policy. Timing runs have no observations.
import { createViewBuffer, newSim } from "@g-iolite/core";

const d2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const same = (a, b) => a.x === b.x && a.y === b.y;

// Hold one squad at the guild; in squad order, assign other squads round-robin
// to open nests by ascending public ID. One changed order per 2 sim seconds,
// round robin across squad IDs; no purchases, no goddess-specific capacity.
export function simulate(input, observe = false) {
  const { setup, seed } = input,
    start = globalThis.performance.now(),
    sim = newSim({ seed, setup });
  const buf = createViewBuffer(),
    n = setup.squad_jobs.length,
    members = setup.start.length;
  let cursor = 1,
    steps = 0,
    commands = 0,
    samples = 0,
    moveSum = 0,
    movingSum = 0,
    awaySum = 0,
    downSum = 0,
    slots = 0,
    openNests = 0,
    coveredNests = 0,
    targetedNests = 0,
    marked = 0,
    coveredMarkers = 0,
    maxEnemies = 0,
    enemySum = 0;
  let prev = [];
  while (!sim.over()) {
    const v = sim.viewInto(buf);
    let cmds = [];
    if (v.tick % 20 === 0 && v.commands_used < v.command_cap) {
      const nests = v.nests.filter((x) => x.open).sort((a, b) => a.id - b.id);
      for (let i = 0; i < n - 1; i++) {
        const q = ((cursor - 1 + i) % (n - 1)) + 1,
          s = v.squads[q];
        if (s.members === 0 || s.members === s.downed) continue;
        const to = nests.length ? nests[(q - 1) % nests.length].pos : v.guild;
        if (!same(s.point, to)) {
          cmds = [{ tick: v.tick, type: "move", squad: q + 1, point: { ...to } }];
          cursor = (q % (n - 1)) + 1;
          commands++;
          break;
        }
      }
    }
    if (observe) {
      // Detect fixed-size counters in View as well as command loss; compare with
      // the complete allocation (including downed units) every sample.
      if (v.tick % 10 === 0) {
        const alive = v.adventurers.filter((a) => !a.downed);
        const active = new Set(alive.map((a) => a.squad));
        const moving = new Set(
          alive
            .filter((a) => d2(a.pos, v.squads[a.squad - 1].point) > 100 ** 2)
            .map((a) => a.squad),
        );
        const away = new Set(
          alive.filter((a) => d2(a.pos, v.guild) > 600 ** 2).map((a) => a.squad),
        );
        const counts = Array(n).fill(0),
          downs = Array(n).fill(0);
        for (const a of v.adventurers) {
          counts[a.squad - 1]++;
          if (a.downed) downs[a.squad - 1]++;
        }
        if (
          v.squads.length !== n ||
          v.adventurers.length !== members ||
          v.squads.some((s, i) => s.members !== counts[i] || s.downed !== downs[i])
        )
          throw Error("inconsistent View counter");
        for (const nest of v.nests.filter((x) => x.open)) {
          openNests++;
          if (alive.some((a) => d2(a.pos, nest.pos) <= 300 ** 2)) coveredNests++;
          if (v.squads.some((s, i) => active.has(i + 1) && same(s.point, nest.pos)))
            targetedNests++;
        }
        for (const m of v.markers) {
          marked++;
          if (alive.some((a) => d2(a.pos, m.pos) <= 300 ** 2)) coveredMarkers++;
        }
        if (prev.length)
          for (let i = 0; i < v.adventurers.length; i++) {
            const a = v.adventurers[i],
              before = prev[i];
            if (!a.downed && !before.downed) moveSum += Math.sqrt(d2(a.pos, before));
          }
        prev = v.adventurers.map((a) => ({ x: a.pos.x, y: a.pos.y, downed: a.downed }));
        samples++;
        slots += n;
        movingSum += moving.size;
        awaySum += away.size;
        downSum += n - active.size;
        maxEnemies = Math.max(maxEnemies, v.enemies.length);
        enemySum += v.enemies.length;
      }
    }
    sim.step(cmds);
    steps++;
  }
  const result = sim.result(),
    ms = globalThis.performance.now() - start;
  if (result.record.commands_accepted !== commands || result.record.rejected.length)
    throw Error("command rejected");
  return {
    result,
    steps,
    ms,
    ...(observe && {
      metrics: {
        samples,
        slots,
        moveSum: Math.round(moveSum),
        movingSum,
        awaySum,
        downSum,
        openNests,
        coveredNests,
        targetedNests,
        marked,
        coveredMarkers,
        maxEnemies,
        enemySum,
      },
    }),
  };
}
if (typeof globalThis.self === "object" && typeof globalThis.self.postMessage === "function") {
  globalThis.self.addEventListener("message", ({ data }) => {
    try {
      globalThis.self.postMessage(simulate(data.input, data.observe));
    } catch (e) {
      globalThis.self.postMessage({ error: String(e) });
    }
  });
}
