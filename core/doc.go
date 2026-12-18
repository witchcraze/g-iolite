// Package core is the simulation core of g-iolite: the code that holds game
// state and advances it.
//
// It plays the first slice of docs/design/prototype-spec.md (Issue #18): the
// guild, nests, enemies that spawn and grow stronger, one job (warrior, no
// abilities) in up to four squads, the two moves (with and without
// fighting), loot spent in each squad's in-run upgrade tree (recruit and
// upgrade), the spawn forecasts, and the command interface. The values are
// those of §5.1.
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
// Jobs, enemy kinds, and escalations are rows of tables (jobDefs, enemyDefs,
// and the Escalation choices) rather than branches spread through the code,
// so later Issues add jobs, abilities, and the loadout as data and as fields
// of Config. Every random draw comes from one of the streams in num.go;
// adding a system adds a stream instead of drawing from an existing one.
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
