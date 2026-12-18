// Package core is the simulation core of g-iolite: the code that holds game
// state and advances it.
//
// The core follows .agents/rules/02-simulation-core.md: it must build for
// GOOS=js GOARCH=wasm and must not read the wall clock, the environment, or a
// global random source. imports_test.go checks only that its non-test code
// imports nothing but the Go standard library and packages under core/.
//
// It holds no game rules yet; the first simulation code is added by a later
// Issue of milestone M1.
package core
