package batch

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/witchcraze/g-iolite/bots"
	"github.com/witchcraze/g-iolite/core"
)

type batchConformanceFile struct {
	FormatVersion int                   `json:"format_version"`
	Config        Config                `json:"config"`
	BotSeeds      []botSeedConformance  `json:"bot_seeds"`
	Runs          []batchRunConformance `json:"runs"`
	Summary       Summary               `json:"summary"`
}

type botSeedConformance struct {
	Bot         bots.Kind `json:"bot"`
	BotSeedBase uint64    `json:"bot_seed_base"`
	// BotSeedStr preserves exact 64-bit unsigned integer precision for
	// languages whose JSON number type is IEEE-754 float64 (such as JS/TS).
	BotSeedStr string `json:"bot_seed_str"`
}

type batchRunConformance struct {
	Bot                  bots.Kind   `json:"bot"`
	Seed                 uint64      `json:"seed"`
	BotSeedStr           string      `json:"bot_seed_str"`
	CommandsPerMinute    []int32     `json:"commands_per_minute"`
	MaxCommandsPerMinute int32       `json:"max_commands_per_minute"`
	CapRejections        int32       `json:"cap_rejections"`
	Result               core.Result `json:"result"`
}

func buildBatchConformance(t *testing.T) batchConformanceFile {
	t.Helper()
	cfg := smallConfig(10)
	runs, err := Execute(cfg, 4)
	if err != nil {
		t.Fatal(err)
	}
	var seeds []botSeedConformance
	for _, k := range cfg.Bots {
		seeds = append(seeds, botSeedConformance{
			Bot:         k,
			BotSeedBase: cfg.BotSeed,
			BotSeedStr:  strconv.FormatUint(BotSeed(cfg.BotSeed, k), 10),
		})
	}
	outRuns := make([]batchRunConformance, 0, len(runs))
	for _, r := range runs {
		cpm := make([]int32, len(r.CommandsPerMinute))
		copy(cpm, r.CommandsPerMinute)
		outRuns = append(outRuns, batchRunConformance{
			Bot:                  r.Bot,
			Seed:                 r.Seed,
			BotSeedStr:           strconv.FormatUint(r.BotSeed, 10),
			CommandsPerMinute:    cpm,
			MaxCommandsPerMinute: r.MaxCommandsPerMinute,
			CapRejections:        r.CapRejections,
			Result:               r.Result,
		})
	}
	sum := Summarize(Header{Config: cfg, CodeVersion: "conformance"}, runs)
	return batchConformanceFile{
		FormatVersion: core.FormatVersion,
		Config:        cfg,
		BotSeeds:      seeds,
		Runs:          outRuns,
		Summary:       sum,
	}
}

// TestBatchConformance verifies the language-independent batch conformance
// fixture in testdata/conformance/batch-runs.json against the current Go
// implementation. Regenerate only when bots or rules intentionally change:
//
//	go test ./batch/ -run TestBatchConformance -update
func TestBatchConformance(t *testing.T) {
	dir := filepath.Join("..", "testdata", "conformance")
	path := filepath.Join(dir, "batch-runs.json")

	got := buildBatchConformance(t)
	gotJSON, err := json.MarshalIndent(got, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	gotJSON = append(gotJSON, '\n')

	if *update {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, gotJSON, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}

	wantJSON, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	var want batchConformanceFile
	if err := json.Unmarshal(wantJSON, &want); err != nil {
		t.Fatalf("unmarshal %s: %v", path, err)
	}
	if want.FormatVersion != core.FormatVersion {
		t.Fatalf("format_version = %d, want %d", want.FormatVersion, core.FormatVersion)
	}
	for _, bs := range want.BotSeeds {
		if gotSeed := strconv.FormatUint(BotSeed(want.Config.BotSeed, bs.Bot), 10); gotSeed != bs.BotSeedStr {
			t.Errorf("bot_seed_str for %s = %q, want %q", bs.Bot, bs.BotSeedStr, gotSeed)
		}
	}
	if !bytes.Equal(gotJSON, wantJSON) {
		t.Errorf("%s is out of date (rerun with -update if bots or rules changed intentionally)", path)
	}
}
