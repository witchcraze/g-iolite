// Package core is the simulation core of g-iolite: the code that holds game
// state and advances it.
//
// The core follows .agents/rules/02-simulation-core.md: it must build for
// GOOS=js GOARCH=wasm and must not read the wall clock, the environment, or a
// global random source. imports_test.go checks that its non-test code imports
// nothing but the Go standard library and packages under core/, and none of
// the standard packages that rule 02 §2 forbids in the core (such as time,
// math/rand, os, runtime, and sync) or any package under them. Other rules,
// such as no floating point and no goroutines, are checked in review.
//
// It holds no game rules yet; the first simulation code is added by a later
// Issue of milestone M1.
package core
