package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBreakdownFlag(t *testing.T) {
	var out, errBuf bytes.Buffer
	code := run([]string{"-seed", "1", "-bot", "reactive", "-bot-seed", "1", "-breakdown"}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("code=%d stderr=%s", code, errBuf.String())
	}
	for _, want := range []string{"score:", "nests & mid-bosses destroyed", "loot (whole.centi):", "commands per minute"} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("breakdown output missing %q:\n%s", want, out.String())
		}
	}
}

func TestSearchAndStage1Subcommands(t *testing.T) {
	dir := t.TempDir()
	searchOut := filepath.Join(dir, "fixed.json")
	var out, errBuf bytes.Buffer
	code := run([]string{
		"search",
		"-train-seed-start", "100001",
		"-train-seeds", "2",
		"-search-seed", "1",
		"-budget", "6",
		"-workers", "2",
		"-out", searchOut,
	}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("search code=%d stderr=%s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "fixed-script search:") {
		t.Errorf("unexpected search output: %s", out.String())
	}

	cfgPath := filepath.Join(dir, "stage1.json")
	cfgJSON := `{"bots":["gather","gather_mix","fixed","reactive","reactive_full","reactive_no_nest","reactive_no_job_change"],"seed_start":1,"seed_count":2,"bot_seed":1}`
	if err := os.WriteFile(cfgPath, []byte(cfgJSON), 0o644); err != nil {
		t.Fatal(err)
	}

	out.Reset()
	errBuf.Reset()
	code = run([]string{
		"stage1",
		"-config", cfgPath,
		"-search-in", searchOut,
		"-memo-seed-start", "200001",
		"-memo-seeds", "2",
		"-workers", "2",
	}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("stage1 code=%d stderr=%s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "stage 1 judgment (#22):") {
		t.Errorf("unexpected stage1 output:\n%s", out.String())
	}
}
