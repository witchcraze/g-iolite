---
name: Simulation Core and Determinism
description: Package boundary of the simulation core, determinism rules, and verification by bots.
---

# Simulation Core and Determinism

The game is a deterministic simulation. The same version, seed, and input sequence MUST always produce the same result. Browser play, server-side replay verification, and bot balance testing all depend on this.

## 1. Package boundary
- The **simulation core** is the set of packages that hold game state and advance it. The first PR that adds simulation code names these packages here; that one edit to this rule is allowed inside that feature PR.
- The core MUST NOT know about rendering, HTTP, WebSocket, storage, wall-clock time, or the process environment. Its non-test files MUST NOT import `net/...`, `os`, `syscall`, rendering or UI packages, or database drivers.
- Everything else (browser client, server, bots, CLI tools) depends on the core through its public API. The core never imports them.
- Bots act only through the same input API a player uses. A bot MUST NOT read or modify core internals.

## 2. Determinism
- **Time** is a simulation tick count. The core MUST NOT call `time.Now`, timers, or sleep.
- **Randomness** comes only from a seeded generator passed into the core. No global `math/rand`, `crypto/rand`, or unseeded sources in the core. Derive independent streams from the seed explicitly; do not share one stream between unrelated systems if that makes results depend on call order elsewhere.
- **Inputs** are an ordered, serializable log applied at specific ticks. Nothing else may change state.
- **Iteration order**: results MUST NOT depend on Go map iteration order. Sort keys or use ordered structures wherever iteration affects state, events, or output.
- **Concurrency**: the core advances state on one goroutine. Results MUST NOT depend on scheduling.
- **Numbers**: state that affects outcomes uses integers (fixed-point where fractions are needed). Floating point is allowed only for presentation.
- Adding a new source of nondeterminism, or loosening one of these rules, requires a `status/needs-spec` Issue first.

## 3. Verification by bots
- Every simulation change keeps a determinism test: running the same seed and input log twice (or against a recorded hash) gives identical state or event-log hashes.
- Game-behavior acceptance is expressed as bot results: which bot(s), which seeds (fixed list or range), which metric, and the threshold or comparison baseline. Record seeds so any failure can be replayed.
- Until the bot needed for a metric exists (for example in the Issues that build the first simulation skeleton and bots), determinism and unit tests stand in, and the Issue says so.
- New jobs, abilities, or unlocks MUST NOT become a strict upgrade of an existing option. A change that adds or rebalances them updates a test that shows each option still has a situation where it is the better choice.
- Do not tune production values to make one bot run pass; state the metric across the seed set.
