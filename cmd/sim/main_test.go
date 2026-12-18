package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/witchcraze/g-iolite/core"
)

func TestRunEmptyLog(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run([]string{"-seed", "3"}, &out, &errOut); code != 0 {
		t.Fatalf("run() = %d, stderr %q", code, errOut.String())
	}
	var res core.Result
	if err := json.Unmarshal(out.Bytes(), &res); err != nil {
		t.Fatalf("output is not a result: %v\n%s", err, out.String())
	}
	want, err := core.Run(core.Config{Seed: 3}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.Seed != 3 || res.Hash != want.Hash || res.FellTick != want.FellTick {
		t.Errorf("result %+v, want hash %s fell %d", res, want.Hash, want.FellTick)
	}
}

func TestRunInputLog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "log.json")
	if err := os.WriteFile(path, []byte(`[{"tick":0,"type":"move","squad":9,"point":{"x":0,"y":0}}]`), 0o644); err != nil {
		t.Fatal(err)
	}
	var out, errOut bytes.Buffer
	if code := run([]string{"-seed", "1", "-inputs", path}, &out, &errOut); code != 0 {
		t.Fatalf("run() = %d, stderr %q", code, errOut.String())
	}
	var res core.Result
	if err := json.Unmarshal(out.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if len(res.Record.Rejected) != 1 || res.Record.Rejected[0].Reason != core.RejectUnknownSquad {
		t.Errorf("rejected %+v", res.Record.Rejected)
	}
}

func TestRunBadInput(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run([]string{"-inputs", filepath.Join(t.TempDir(), "missing.json")}, &out, &errOut); code != 1 {
		t.Errorf("missing file: run() = %d, want 1", code)
	}
	if code := run([]string{"-nope"}, &out, &errOut); code != 2 {
		t.Errorf("bad flag: run() = %d, want 2", code)
	}
}
