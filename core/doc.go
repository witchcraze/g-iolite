// Package core is the simulation core of g-iolite: the code that holds game
// state and advances it.
//
// It plays stage 1 of docs/design/prototype-spec.md (Issues #18 and #21):
// the guild, nests, enemies that spawn and grow stronger, two kinds of
// mid-boss, the boss with its forecast, four jobs and twelve abilities in
// up to four squads, the two moves (with and without fighting), loot spent
// in each squad's in-run upgrade tree (recruit, upgrade, job change, and
// instant revival) through one buy command, the spawn forecasts, and the
// command interface. The values are those of §5.1 and §5.2.
//
// A run is given a Config: the run seed, which only the core sees, and the
// run setup (Setup: the loadout and what is unlocked), which bots and the
// screen see too (docs/architecture/0002 §3.1).
//
// # Using the core
//
// New starts a run from a Config. Each tick, read what a player sees with
// View, then call Step with that tick's commands; Over reports the end and
// Result gives the outcome. Run does the same from a recorded input log, and
// Inputs returns the log a Sim recorded, so a run driven tick by tick
// replays exactly. Commands are the only way to change a run; bots, the
// screen, and agents all use them.
//
// # Extending
//
// Jobs, abilities, the nodes of the upgrade tree, and enemy kinds are rows
// of the tables in core/content, built from a closed set of effect and
// condition kinds (0002 §5.1). effects.go gives the kinds their meaning; a
// new row needs no code, a new kind needs code here and tests. Every random
// draw comes from one of the streams in num.go; adding a system adds a
// stream instead of drawing from an existing one.
//
// # Rules
//
// The core follows .agents/rules/02-simulation-core.md: it must build for
// GOOS=js GOARCH=wasm and must not read the wall clock, the environment, or a
// global random source. It uses integers only; cos and sin come from a
// table (trig_table.go). imports_test.go checks that its non-test code
// imports nothing but the Go standard library and packages under core/, and
// none of the standard packages that rule 02 §2 forbids in the core (such as
// time, math/rand, os, runtime, and sync) or any package under them. Other
// rules, such as no floating point and no goroutines, are checked in review.
//
// determinism_test.go plays a fixed list of seeds with recorded input logs
// and compares the results with testdata/golden.json. A change that alters
// results on purpose regenerates it with
//
//	docker compose run --rm go go test ./core/ -run TestDeterminism -update
//
// and says why in its PR.
package core
