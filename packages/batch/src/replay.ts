import {
  FORMAT_VERSION,
  RULES_VERSION,
  RUN_TICKS,
  newSim,
  type Command,
  type Result,
  type Setup,
  type TickCheckpoint,
} from "@g-iolite/core";

type Data = Record<string, unknown>;

function object(v: unknown): v is Data {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function integer(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v);
}

function hash(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{16}$/.test(v);
}

interface VersionMismatch {
  readonly status: "unverified";
  readonly reason: "format_version" | "rules_version";
  readonly recorded: number;
  readonly expected: number;
}

interface ReplayResult {
  readonly status: "match" | "mismatch";
  readonly expected_hash: string;
  readonly actual_hash: string;
  readonly differences: readonly string[];
  readonly result: Result;
}

/** Only the core replay fields are used. Session replays contain every submitted core command,
 * including goddess commands: rerunning their bots would be unnecessary for a finished run. */
export function verifyReplay(value: unknown): {
  readonly report: VersionMismatch | ReplayResult;
  readonly commands: readonly Command[];
} {
  if (!object(value) || !integer(value.format_version) || !integer(value.rules_version)) {
    throw new Error("replay: missing or invalid format_version/rules_version");
  }
  for (const [key, expected] of [
    ["format_version", FORMAT_VERSION],
    ["rules_version", RULES_VERSION],
  ] as const) {
    const recorded = value[key] as number;
    if (recorded !== expected) {
      return { report: { status: "unverified", reason: key, recorded, expected }, commands: [] };
    }
  }
  if (
    !integer(value.seed) ||
    value.seed < 0 ||
    !object(value.setup) ||
    !hash(value.hash) ||
    (value.content_hash !== undefined && !hash(value.content_hash)) ||
    !Array.isArray(value.commands) ||
    !Array.isArray(value.checkpoints)
  ) {
    throw new Error("replay: invalid seed, setup, hash, commands or checkpoints");
  }

  const commands: Command[] = [];
  let lastTick = -1;
  for (const c of value.commands as unknown[]) {
    if (
      !object(c) ||
      !integer(c.tick) ||
      c.tick < 0 ||
      c.tick >= RUN_TICKS ||
      c.tick < lastTick ||
      typeof c.type !== "string" ||
      !integer(c.squad) ||
      (c.node !== undefined && typeof c.node !== "string") ||
      (c.point !== undefined && (!object(c.point) || !integer(c.point.x) || !integer(c.point.y)))
    ) {
      throw new Error(`replay: invalid command at index ${commands.length}`);
    }
    // Unknown operation/squad/node, missing point and other game-invalid commands are still
    // valid log entries. The core must reject them in the same way it did in the run.
    commands.push({
      tick: c.tick,
      type: c.type,
      squad: c.squad,
      ...(c.node !== undefined ? { node: c.node } : {}),
      ...(c.point !== undefined
        ? { point: { x: c.point.x as number, y: c.point.y as number } }
        : {}),
    });
    lastTick = c.tick;
  }

  const checkpoints: TickCheckpoint[] = [];
  lastTick = -1;
  for (const c of value.checkpoints as unknown[]) {
    if (
      !object(c) ||
      !integer(c.tick) ||
      c.tick <= lastTick ||
      c.tick > RUN_TICKS ||
      !hash(c.hash)
    ) {
      throw new Error(`replay: invalid checkpoint at index ${checkpoints.length}`);
    }
    checkpoints.push({ tick: c.tick, hash: c.hash });
    lastTick = c.tick;
  }
  if (checkpoints[0]?.tick !== 0) throw new Error("replay: missing initial checkpoint");

  // Sim validates the setup, including optional trial settings. Never substitute defaultSetup.
  const sim = newSim({ seed: value.seed, setup: value.setup as unknown as Setup });
  let i = 0;
  while (!sim.over()) {
    let j = i;
    while (j < commands.length && commands[j]!.tick === sim.tick()) j++;
    sim.step(i === j ? [] : commands.slice(i, j));
    i = j;
  }
  const result = sim.result();
  const actual = sim.checkpoints();
  const differences: string[] = [];
  if (i !== commands.length) differences.push(`unconsumed commands: ${commands.length - i}`);
  if (value.hash !== result.hash) differences.push("result hash differs");
  if (value.content_hash !== result.content_hash) differences.push("content_hash differs");
  const mismatch = checkpoints.findIndex((c, k) => {
    const a = actual[k];
    return a === undefined || c.tick !== a.tick || c.hash !== a.hash;
  });
  if (mismatch >= 0) differences.push(`checkpoint differs at tick ${checkpoints[mismatch]!.tick}`);
  else if (actual.length !== checkpoints.length) differences.push("checkpoint count differs");
  return {
    report: {
      status: differences.length === 0 ? "match" : "mismatch",
      expected_hash: value.hash,
      actual_hash: result.hash,
      differences,
      result,
    },
    commands: commands.slice(0, i),
  };
}
