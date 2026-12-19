package core_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/witchcraze/g-iolite/core"
)

type coreConformanceFile struct {
	FormatVersion int                   `json:"format_version"`
	Cases         []coreConformanceCase `json:"cases"`
}

type coreConformanceCase struct {
	Name     string         `json:"name"`
	Seed     uint64         `json:"seed"`
	Config   core.Config    `json:"config"`
	Inputs   []core.Command `json:"inputs"`
	Expected core.Result    `json:"expected"`
}

type coreSamplesFile struct {
	FormatVersion  int              `json:"format_version"`
	DefaultSetup   core.Setup       `json:"default_setup"`
	FirstPlaySetup core.Setup       `json:"first_play_setup"`
	Config         core.Config      `json:"config"`
	Commands       []core.Command   `json:"commands"`
	Views          []core.View      `json:"views"`
	Checkpoints    []tickCheckpoint `json:"checkpoints"`
	Result         core.Result      `json:"result"`
}

type tickCheckpoint struct {
	Tick int32  `json:"tick"`
	Hash string `json:"hash"`
}

func buildCoreConformance(t *testing.T) coreConformanceFile {
	t.Helper()
	logs := inputLogs(t)
	var cases []coreConformanceCase
	for _, name := range []string{"empty", "scripted", "gather", "attack", "assault", "mixed"} {
		for _, seed := range goldenSeeds {
			cfg := configFor(seed, name)
			log := logs[name]
			switch name {
			case "gather", "attack", "assault", "mixed":
				log = policyInputs(seed, name)
			}
			inputs := make([]core.Command, len(log))
			copy(inputs, log)
			res, err := core.Run(cfg, inputs)
			if err != nil {
				t.Fatalf("seed %d (%s): %v", seed, name, err)
			}
			cases = append(cases, coreConformanceCase{
				Name:     name,
				Seed:     seed,
				Config:   cfg,
				Inputs:   inputs,
				Expected: res,
			})
		}
	}
	return coreConformanceFile{
		FormatVersion: core.FormatVersion,
		Cases:         cases,
	}
}

func buildCoreSamples(t *testing.T) coreSamplesFile {
	t.Helper()
	// "gather" seed 1 reaches boss forecast (5700) and boss spawn (6000),
	// so the sampled views cover start, mid-game, boss forecast, and boss present.
	cfg := configFor(1, "gather")
	inputs := policyInputs(1, "gather")

	sim := core.New(cfg)
	var views []core.View
	var checkpoints []tickCheckpoint
	recordedForecast := false
	recordedBoss := false
	idx := 0
	for !sim.Over() {
		v := sim.View()
		if v.Tick == 0 || v.Tick == 3600 {
			views = append(views, v)
		} else if !recordedForecast && v.Boss != nil && !v.Boss.Present {
			views = append(views, v)
			recordedForecast = true
		} else if !recordedBoss && v.Boss != nil && v.Boss.Present {
			views = append(views, v)
			recordedBoss = true
		}
		if v.Tick%600 == 0 {
			checkpoints = append(checkpoints, tickCheckpoint{
				Tick: v.Tick,
				Hash: fmt.Sprintf("%016x", sim.StateHash()),
			})
		}
		start := idx
		for idx < len(inputs) && inputs[idx].Tick == v.Tick {
			idx++
		}
		sim.Step(inputs[start:idx])
	}
	res := sim.Result()
	checkpoints = append(checkpoints, tickCheckpoint{
		Tick: res.EndTick,
		Hash: res.Hash,
	})

	pMove := core.Vec{X: 1200, Y: -800}
	pRun := core.Vec{X: 0, Y: 0}
	sampleCmds := []core.Command{
		{Tick: 0, Type: core.CmdMove, Squad: 1, Point: &pMove},
		{Tick: 10, Type: core.CmdRun, Squad: 2, Point: &pRun},
		{Tick: 20, Type: core.CmdBuy, Squad: 1, Node: core.NodeRecruit},
		{Tick: 30, Type: core.CmdBuy, Squad: 1, Node: core.NodeUpgrade},
		{Tick: 40, Type: core.CmdBuy, Squad: 1, Node: core.NodeJobChange, Job: "priest"},
		{Tick: 50, Type: core.CmdBuy, Squad: 2, Node: core.NodeRevive},
	}

	return coreSamplesFile{
		FormatVersion:  core.FormatVersion,
		DefaultSetup:   core.DefaultSetup(),
		FirstPlaySetup: core.FirstPlaySetup(),
		Config:         cfg,
		Commands:       sampleCmds,
		Views:          views,
		Checkpoints:    checkpoints,
		Result:         res,
	}
}

func marshalIndented(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	return append(b, '\n')
}

// TestCoreConformance verifies the language-independent conformance fixtures
// in testdata/conformance/ against the current Go core implementation.
// Regenerate only when rules intentionally change with:
//
//	go test ./core/ -run TestCoreConformance -update
func TestCoreConformance(t *testing.T) {
	dir := filepath.Join("..", "testdata", "conformance")
	runsPath := filepath.Join(dir, "core-runs.json")
	samplesPath := filepath.Join(dir, "samples.json")

	gotRuns := buildCoreConformance(t)
	gotSamples := buildCoreSamples(t)

	if *update {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(runsPath, marshalIndented(t, gotRuns), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(samplesPath, marshalIndented(t, gotSamples), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}

	// 1. Verify core-runs.json matches live Go output and replays identically
	// from the deserialized JSON fixture itself.
	rawRuns, err := os.ReadFile(runsPath)
	if err != nil {
		t.Fatalf("read %s: %v", runsPath, err)
	}
	var wantRuns coreConformanceFile
	if err := json.Unmarshal(rawRuns, &wantRuns); err != nil {
		t.Fatalf("unmarshal %s: %v", runsPath, err)
	}
	if wantRuns.FormatVersion != core.FormatVersion {
		t.Fatalf("format_version = %d, want %d", wantRuns.FormatVersion, core.FormatVersion)
	}
	if len(wantRuns.Cases) != len(gotRuns.Cases) {
		t.Fatalf("core-runs.json has %d cases, got %d", len(wantRuns.Cases), len(gotRuns.Cases))
	}
	for i, c := range wantRuns.Cases {
		replayed, err := core.Run(c.Config, c.Inputs)
		if err != nil {
			t.Fatalf("case %d (%s seed %d): Run error: %v", i, c.Name, c.Seed, err)
		}
		if !reflect.DeepEqual(replayed, c.Expected) {
			t.Errorf("case %d (%s seed %d): replayed result differs from expected", i, c.Name, c.Seed)
		}
	}
	if !bytes.Equal(marshalIndented(t, gotRuns), rawRuns) {
		t.Errorf("%s is out of date (rerun with -update if rules changed intentionally)", runsPath)
	}

	// 2. Verify samples.json parses cleanly (EnemyKind/JobID/OrderKind have no
	// UnmarshalText, so validate the envelope and boss view states via raw JSON)
	// and matches live Go output byte-for-byte.
	rawSamples, err := os.ReadFile(samplesPath)
	if err != nil {
		t.Fatalf("read %s: %v", samplesPath, err)
	}
	var sampleHeader struct {
		FormatVersion int `json:"format_version"`
		Views         []struct {
			Tick int32 `json:"tick"`
			Boss *struct {
				Present bool `json:"present"`
			} `json:"boss"`
		} `json:"views"`
	}
	if err := json.Unmarshal(rawSamples, &sampleHeader); err != nil {
		t.Fatalf("unmarshal %s: %v", samplesPath, err)
	}
	if sampleHeader.FormatVersion != core.FormatVersion {
		t.Fatalf("samples format_version = %d, want %d", sampleHeader.FormatVersion, core.FormatVersion)
	}
	hasForecast, hasPresent := false, false
	for _, v := range sampleHeader.Views {
		if v.Boss != nil && !v.Boss.Present {
			hasForecast = true
		}
		if v.Boss != nil && v.Boss.Present {
			hasPresent = true
		}
	}
	if !hasForecast || !hasPresent {
		t.Errorf("samples.json views must include both boss forecast (%v) and present (%v)", hasForecast, hasPresent)
	}
	if !bytes.Equal(marshalIndented(t, gotSamples), rawSamples) {
		t.Errorf("%s is out of date (rerun with -update if rules changed intentionally)", samplesPath)
	}
}
