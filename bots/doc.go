// Package bots holds the bots that play a run through the same command
// interface as a player (.agents/rules/02-simulation-core.md §1,
// docs/design/prototype-spec.md §6.1).
//
// A bot is built by New from its kind, the run setup (core.Setup: the
// loadout and what is unlocked), and its own bot seed, never the run seed.
// Each tick it receives the View at the start of that tick and returns the
// commands for that same tick
// (docs/architecture/0002-implementation-architecture.md §7.3). Code that
// drives a bot gives the returned commands to core.Sim.Step for that tick.
//
// The bots of this package are:
//
//   - KindGather ("gather", 常に集結): keeps every adventurer at the guild
//     and only buys. See gather.go.
//   - KindReactive ("reactive", 反応型): keeps squad 1 at the guild and
//     sends squad 2 to nests, mid-bosses, and the boss and back by simple
//     rules that read the forecasts and its own state, reacting 1–2 s
//     late. See reactive.go.
//
// Bots also run in the browser as the adjutant, and are rebuilt by replay
// when a run resumes, so a bot's commands depend only on its kind, the
// run setup, its bot seed, and the views it received: bot code uses no clock,
// environment, or shared random source, no floating point, no map whose
// iteration order could matter, and no goroutines, and it builds for
// js/wasm (rule 02 §2 "Bots"). Its randomness comes from rng in rand.go.
//
// A bot must not keep a View after Act returns: the caller may reuse it
// (0002 §3.3).
package bots
