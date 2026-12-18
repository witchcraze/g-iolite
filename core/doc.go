// Package core is the simulation core of g-iolite: the code that holds game
// state and advances it.
//
// The core follows .agents/rules/02-simulation-core.md. Its non-test code
// imports only the Go standard library (checked by imports_test.go), builds
// for GOOS=js GOARCH=wasm, and never reads the wall clock, the environment,
// or a global random source.
//
// It holds no game rules yet; the first simulation code is added by a later
// Issue of milestone M1.
package core
