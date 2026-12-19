package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/witchcraze/g-iolite/batch"
	"github.com/witchcraze/g-iolite/bots"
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

// TestRunBotMatchesBatchLine plays one bot run and compares its line with
// the same run in a batch's runs output.
func TestRunBotMatchesBatchLine(t *testing.T) {
	dir := t.TempDir()
	runsPath := filepath.Join(dir, "runs.jsonl")
	summaryPath := filepath.Join(dir, "summary.json")
	var out, errOut bytes.Buffer
	args := []string{"batch", "-bots", "gather,reactive", "-seed-start", "4", "-seeds", "3", "-bot-seed", "9",
		"-runs", runsPath, "-summary", summaryPath, "-code-version", "abc", "-workers", "2"}
	if code := run(args, &out, &errOut); code != 0 {
		t.Fatalf("batch: run() = %d, stderr %q", code, errOut.String())
	}
	if !strings.Contains(out.String(), "reactive") || !strings.Contains(out.String(), "median") {
		t.Errorf("table:\n%s", out.String())
	}
	b, err := os.ReadFile(runsPath)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(lines) != 7 || !strings.Contains(lines[0], `"code_version":"abc"`) {
		t.Fatalf("runs output:\n%s", b)
	}
	var r batch.Run
	if err := json.Unmarshal([]byte(lines[4]), &r); err != nil {
		t.Fatal(err)
	}
	if r.Bot != bots.KindReactive || r.Seed != 5 {
		t.Fatalf("line 4 is %s seed %d", r.Bot, r.Seed)
	}
	out.Reset()
	if code := run([]string{"-seed", "5", "-bot", "reactive", "-bot-seed", strconv.FormatUint(r.BotSeed, 10)}, &out, &errOut); code != 0 {
		t.Fatalf("single: run() = %d, stderr %q", code, errOut.String())
	}
	if got := strings.TrimSpace(out.String()); got != lines[4] {
		t.Errorf("single run line differs:\n%s\n%s", got, lines[4])
	}
	s, err := os.ReadFile(summaryPath)
	if err != nil {
		t.Fatal(err)
	}
	var sum batch.Summary
	if err := json.Unmarshal(s, &sum); err != nil || len(sum.Bots) != 2 || sum.Bots[1].Runs != 3 {
		t.Errorf("summary %+v (%v)", sum, err)
	}
}

func TestRunBatchConfigFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cfg.json")
	if err := os.WriteFile(path, []byte(`{"bots":["gather"],"seed_start":1,"seed_count":2,"bot_seed":1,"loadout":{}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	var out, errOut bytes.Buffer
	if code := run([]string{"batch", "-config", path}, &out, &errOut); code != 0 {
		t.Fatalf("run() = %d, stderr %q", code, errOut.String())
	}
	if !strings.Contains(out.String(), "seeds 1..2") {
		t.Errorf("table:\n%s", out.String())
	}
	if code := run([]string{"batch", "-config", path, "-seeds", "5"}, &out, &errOut); code != 2 {
		t.Errorf("-config with -seeds: run() = %d, want 2", code)
	}
}

func TestRunBadBotArgs(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run([]string{"-bot", "reactive", "-inputs", "x.json"}, &out, &errOut); code != 2 {
		t.Errorf("-bot with -inputs: run() = %d, want 2", code)
	}
	if code := run([]string{"-bot", "nope"}, &out, &errOut); code != 1 {
		t.Errorf("unknown bot: run() = %d, want 1", code)
	}
	if code := run([]string{"batch", "-bots", "nope", "-seeds", "2"}, &out, &errOut); code != 2 {
		t.Errorf("unknown batch bot: run() = %d, want 2", code)
	}
	if code := run([]string{"batch", "-seeds", "0"}, &out, &errOut); code != 2 {
		t.Errorf("no seeds: run() = %d, want 2", code)
	}
}

func TestRunBatchJudge(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run([]string{"batch", "-seeds", "4", "-judge"}, &out, &errOut); code != 0 {
		t.Fatalf("run() = %d, stderr %q", code, errOut.String())
	}
	for _, want := range []string{"seeds 1..4", "median fall", "over spread", "judgment (#20"} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("output lacks %q:\n%s", want, out.String())
		}
	}
	out.Reset()
	if code := run([]string{"batch", "-bots", "gather", "-seeds", "2", "-judge"}, &out, &errOut); code != 1 {
		t.Errorf("-judge without the reactive bot: run() = %d, want 1", code)
	}
}
