---
name: Simulation Core and Determinism
description: Module boundary of the simulation core, determinism rules, and verification by bots.
---

# Simulation Core and Determinism

The game is a deterministic simulation. The same version, seed, and input sequence MUST always produce the same result. Browser play, server-side replay verification, and bot balance testing all depend on this.

## 1. Module boundary
- The **simulation core** is the set of modules that hold game state and advance it: the TypeScript workspace package `packages/core` and, while the Go implementation remains during the migration to TypeScript (#41), the Go package `core/` (`github.com/witchcraze/g-iolite/core`) and every package under it ([docs/architecture/0001](../../docs/architecture/0001-language-and-software.md)). Non-test code in `packages/core` MUST NOT import Node built-in modules or third-party packages; in Go, `core/imports_test.go` fails when non-test code under `core/` imports anything other than the Go standard library and `core/` itself.
- The core MUST NOT know about rendering, network, storage, wall-clock time, or the process environment. Its non-test code MUST NOT depend on network, file system, OS, rendering or UI, or database libraries.
- Everything else (browser client, server, bots, CLI tools) depends on the core through its public API. The core never depends on them.
- Bots act only through the same input API a player uses. A bot MUST NOT read or modify core internals.
- Imports between the packages listed in the table in [docs/architecture/0002](../../docs/architecture/0002-implementation-architecture.md) §2 MUST follow it: a package imports only what its row allows, and never a package that depends on it. A PR that adds a package that no row covers adds its row in the same PR. Changing what an existing row allows is a rule change (AGENTS.md "Changing skills and rules").
- The run seed stays inside the core. A bot (code under `packages/bots` or, while the Go implementation remains, `bots/`, including the in-game adjutant) receives only the bot's kind and settings, the run setup (0002 §3.1), its own bot seed, and the views the core shows a player. Bot constructors and interfaces MUST NOT take the run seed, and code that drives a bot MUST NOT pass it, directly or inside another value, so that a bot cannot know what has not been announced.

## 2. Determinism
- **Calculation priority**: keep computation load and storage cost low; coarse precision is acceptable. The same input MUST always produce the same result. Integer or fixed-point arithmetic is one way to get this across environments; any approach that keeps results identical is acceptable. Both the TypeScript and Go cores use integer arithmetic (see TypeScript specifics and Go specifics below).
- **Time** is a simulation tick count. The core MUST NOT read the wall clock, use timers, or sleep.
- **Randomness** comes only from a seeded generator passed into the core. No global or unseeded random sources in the core. Derive independent streams from the seed explicitly; do not share one stream between unrelated systems if that makes results depend on call order elsewhere.
- **Inputs** are an ordered, serializable log applied at specific ticks. Nothing else may change state.
- **Iteration order**: results MUST NOT depend on hash-map or set iteration order. Sort keys or use ordered structures wherever iteration affects state, events, or output.
- **Concurrency**: the core advances state on a single thread of control. Results MUST NOT depend on thread, task, or event-loop scheduling.
- Adding a new source of nondeterminism, or loosening one of these rules, requires a `status/needs-spec` Issue first.

### TypeScript specifics
The TypeScript core (`packages/core`) runs in both the browser (Web Worker) and Node.js. In core code:
- **Safe integers only**: every value that affects state, events, or output MUST be an integer within JavaScript's exact safe-integer range (`Number.isSafeInteger`, i.e., `|x| < 2^53`). Truncate integer division toward zero with `Math.trunc`.
- **64-bit arithmetic**: 64-bit arithmetic is limited to project-owned helper functions built from pairs of 32-bit integers (`uint32` hi/lo) for the RNG (SplitMix64 and `Mul64` high bits) and result hashing (FNV-1a 64-bit). Do not use `BigInt` in per-tick simulation code (heap allocation hurts batch throughput); `BigInt` is permitted only in the 64-bit helper module's one-time boundary conversions (such as parsing a 64-bit seed string at run setup or formatting a hash at run end) and in tests.
- **Allowed `Math` functions**: only engine-invariant, integer-domain `Math` functions may be used: `Math.trunc`, `Math.floor`, `Math.ceil`, `Math.abs`, `Math.min`, `Math.max`, `Math.sign`, `Math.imul`, and `Math.clz32`. Do not use transcendental, floating-point, or random `Math` functions (such as `Math.sin`, `Math.cos`, `Math.pow`, `Math.log`, `Math.exp`, `Math.sqrt`, `Math.random`).
- **Iteration order**: although JavaScript `Map` and `Set` iterate in insertion order, never rely on incidental insertion order when it affects state, events, or output; use arrays in canonical order or sort keys explicitly.
- **Sorting**: never call `Array.prototype.sort()` without a comparator (it sorts as strings). Always pass an explicit comparator, and when order affects state, events, or output, use a comparator that never reports two different elements as equal.
- **Random numbers**: come only from a generator implemented in the core (SplitMix64 via the 64-bit helper) and seeded explicitly. Never use `Math.random` or `crypto`.
- **Forbidden APIs and imports**: non-test code in `packages/core` and `packages/bots` (see Bots below) MUST NOT import Node built-in modules (`node:*` or bare names such as `fs`, `path`, `os`, `crypto`, `worker_threads`) or third-party packages, and MUST NOT use:
  - wall clock and timers: `Date`, `performance`, `setTimeout`, `setInterval`, `setImmediate`, `clearTimeout`, `clearInterval`, `clearImmediate`, `queueMicrotask`, `requestAnimationFrame`;
  - unseeded or global random: `Math.random`, `crypto`;
  - concurrency and async: `Promise`, `async`, `await`, `Worker`, `SharedArrayBuffer`, `Atomics`;
  - environment, DOM, network, and storage: `process`, `console`, `fetch`, `XMLHttpRequest`, `WebSocket`, `window`, `document`, `localStorage`, `sessionStorage`, `indexedDB`.
  All other packages (`packages/batch`, `packages/session`, `packages/web`, `packages/server`) may use them as their role requires.

### Go specifics
Applies to the Go implementation while it remains during the migration to TypeScript (#41). The Go core runs natively (bots, server) and as WebAssembly (browser). In Go core code:
- **No floating point** in state or in any calculation that affects state, events, or output. The Go compiler may fuse `x*y+z` into one instruction on some architectures and not others, so float results can differ between machines. Use integers or fixed-point.
- **Sized integers** (`int32`, `int64`, `uint32`, ...) for anything stored, serialized, or hashed, so that its range does not depend on the platform's `int`.
- **Maps**: Go randomizes map iteration order. Never let `range` over a map affect state, events, or output; collect and sort the keys, or use slices.
- **No goroutines, channels, or `select`** in the simulation step.
- **Random numbers** come from a generator implemented in the core and seeded explicitly. Do not use `math/rand` or `math/rand/v2` in the core: a generator the project owns can be reimplemented exactly if the language changes, and recorded replays stay valid.
- **Sorting**: `sort.Slice` and `slices.SortFunc` are not stable, and the order of equal elements can change between Go versions. When order affects state, events, or output, use `slices.SortStableFunc` or a comparator that never reports two different elements as equal.
- **Forbidden standard packages.** Non-test code in the Go core and under `bots/` (see Bots below) MUST NOT directly import these packages or any package under them, so a test can check it. The list is what the test checks; §1 still forbids any other environment access. All other packages (`cmd/`, `batch/`, `session/`, `server/`, the web client) may use them.
  - wall clock and timers: `time`;
  - unseeded or global random: `math/rand`, `math/rand/v2`, `crypto/rand`, `hash/maphash`;
  - process environment, files, and logging: `os`, `io/ioutil`, `syscall` (including `syscall/js`), `runtime`, `log`;
  - network and storage: `net`, `database/sql`;
  - concurrency: `sync`.

### Bots
Bots under `packages/bots` (and `bots/` while the Go implementation remains) also run in the browser as the adjutant, and the adjutant is rebuilt by replay when a run resumes (0002 §4.1). So:
- A bot's commands MUST depend only on the bot's kind and settings, the run setup, its bot seed, and the views it has received. In TypeScript, bot code MUST produce identical commands in the browser (Web Worker) and in Node.js. While the Go implementation remains, Go bot code MUST produce identical commands natively and in WebAssembly and MUST build for `js/wasm`.
- In bot code that decides commands, the TypeScript specifics above (safe integers, no per-tick `BigInt`, allowed `Math` functions, iteration order, sorting, forbidden APIs and imports) — and for Go code, the Go specifics above (floating point, maps, sorting, goroutines, channels, and `select`) — apply as in the core.
- Randomness in a bot comes only from a project-owned generator seeded from the bot seed (exported from the core, or under `packages/bots` / `bots/`).
- Non-test bot code follows the forbidden APIs, imports, and standard packages lists above.

## 3. Verification by bots
- Every simulation change keeps a determinism test: running the same seed and input log twice (or against a recorded hash) gives identical state or event-log hashes.
- Game-behavior acceptance is expressed as bot results: which bot(s), which seeds (fixed list or range), which metric, and the threshold or comparison baseline. Record seeds so any failure can be replayed.
- Until the bot needed for a metric exists (for example in the Issues that build the first simulation skeleton and bots), determinism and unit tests stand in, and the Issue says so.
- New or rebalanced jobs, abilities, or unlocks MUST NOT become a strict upgrade of an existing option **within the same tier** (for example, Basic, Advanced, or Super-Advanced once 3-tier jobs are introduced in #52). For categories that do not have tiers (such as untiered abilities), compare against all existing options in that category as before. A change that adds or rebalances them updates a test that shows each option in the comparison group still has a situation where it is the better choice.
- Higher-tier options MAY be stronger than lower-tier options. Instead of the strict-upgrade check, bot judgment metrics (#53) MUST verify the intended progression gradient across tiers, that lower-tier options still retain a reason to be chosen, and that situational decision-making outperforms idle or fixed-script play at every tier.
- No exemptions are permitted from these checks (joke or gag jobs and abilities are held to the exact same balance and strict-upgrade criteria as standard options; #42).
- Do not tune production values to make one bot run pass; state the metric across the seed set.
