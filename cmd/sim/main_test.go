package main

import (
	"bytes"
	"testing"
)

func TestRun(t *testing.T) {
	var out bytes.Buffer
	if code := run(&out); code != 0 {
		t.Fatalf("run() = %d, want 0", code)
	}
	if got, want := out.String(), "sim: no simulation yet\n"; got != want {
		t.Errorf("output = %q, want %q", got, want)
	}
}
