package batch

import (
	"bufio"
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/witchcraze/g-iolite/bots"
	"github.com/witchcraze/g-iolite/core"
)

var update = flag.Bool("update", false, "rewrite testdata/golden.json from the current code")

func smallConfig(n int) Config {
	return Config{Bots: bots.Kinds(), SeedStart: 1, SeedCount: n, BotSeed: 1}
}

// output renders everything a batch writes.
func output(t *testing.T, cfg Config, runs []Run) []byte {
	t.Helper()
	var buf bytes.Buffer
	h := Header{Config: cfg, CodeVersion: "test"}
	if err := WriteRuns(&buf, h, runs); err != nil {
		t.Fatal(err)
	}
	sum := Summarize(h, runs)
	if err := WriteSummary(&buf, sum); err != nil {
		t.Fatal(err)
	}
	if err := WriteTable(&buf, sum); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// TestOutputIsReproducible runs the same batch twice, with one worker and
// with several, and compares every byte written.
func TestOutputIsReproducible(t *testing.T) {
	cfg := smallConfig(24)
	a, err := Execute(cfg, 1)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Execute(cfg, 7)
	if err != nil {
		t.Fatal(err)
	}
	if oa, ob := output(t, cfg, a), output(t, cfg, b); !bytes.Equal(oa, ob) {
		t.Errorf("outputs differ:\n%s\n---\n%s", oa, ob)
	}
	for i, r := range a {
		wantSeed := cfg.SeedStart + uint64(i/len(cfg.Bots))
		if r.Seed != wantSeed || r.Bot != cfg.Bots[i%len(cfg.Bots)] {
			t.Fatalf("run %d is %s seed %d, want %s seed %d", i, r.Bot, r.Seed, cfg.Bots[i%len(cfg.Bots)], wantSeed)
		}
	}
}

// TestReplayOfOneRun replays one line of the runs output from its seed,
// bot, and bot seed, and from its recorded input log.
func TestReplayOfOneRun(t *testing.T) {
	cfg := smallConfig(6)
	runs, err := Execute(cfg, 3)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	if err := WriteRuns(&buf, Header{Config: cfg}, runs); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != len(runs)+1 {
		t.Fatalf("%d lines for %d runs", len(lines), len(runs))
	}
	var head struct {
		Type   string `json:"type"`
		Header Header `json:"header"`
	}
	if err := json.Unmarshal([]byte(lines[0]), &head); err != nil || head.Type != "header" || !reflect.DeepEqual(head.Header.Config, cfg) {
		t.Fatalf("header line %s (%v)", lines[0], err)
	}
	for _, i := range []int{4, 9} { // a gather and a reactive run
		line := lines[i+1]
		var r Run
		if err := json.Unmarshal([]byte(line), &r); err != nil {
			t.Fatal(err)
		}
		again, inputs, err := Play(r.Bot, cfg.Loadout, r.Seed, r.BotSeed)
		if err != nil {
			t.Fatal(err)
		}
		b, err := MarshalRun(again)
		if err != nil {
			t.Fatal(err)
		}
		if string(b) != line {
			t.Errorf("replayed line differs:\n%s\n%s", b, line)
		}
		res, err := core.Run(core.Config{Seed: r.Seed}, inputs)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(res, again.Result) {
			t.Errorf("%s seed %d: the input log replays to another result", r.Bot, r.Seed)
		}
	}
}

// TestCommandsWithinCap checks that no bot run went over the command cap
// in any minute or had a command discarded for it.
func TestCommandsWithinCap(t *testing.T) {
	runs, err := Execute(smallConfig(40), 4)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range runs {
		if r.MaxCommandsPerMinute > core.CommandsPerMin || r.CapRejections != 0 {
			t.Errorf("%s seed %d: max %d commands a minute, %d cap rejections", r.Bot, r.Seed, r.MaxCommandsPerMinute, r.CapRejections)
		}
		var sum int32
		for _, n := range r.CommandsPerMinute {
			sum += n
		}
		if sum != r.Result.Record.CommandsAccepted {
			t.Errorf("%s seed %d: %d commands per minute in total, the core accepted %d", r.Bot, r.Seed, sum, r.Result.Record.CommandsAccepted)
		}
		if want := int(r.Result.FellTick/600) + 1; len(r.CommandsPerMinute) != min(want, 15) {
			t.Errorf("%s seed %d: %d minutes counted, fell at %d", r.Bot, r.Seed, len(r.CommandsPerMinute), r.Result.FellTick)
		}
	}
}

func TestCommandsPerMinute(t *testing.T) {
	inputs := []core.Command{{Tick: 0}, {Tick: 599}, {Tick: 600}, {Tick: 600}, {Tick: 1300}}
	res := core.Result{FellTick: 1350, Record: core.Record{Rejected: []core.Rejection{
		{Tick: 600, Reason: core.RejectNoLoot}, {Tick: 1300, Reason: core.RejectCommandCap},
	}}}
	per, capped := commandsPerMinute(inputs, res)
	if !reflect.DeepEqual(per, []int32{2, 1, 0}) || capped != 1 {
		t.Errorf("per minute %v, capped %d", per, capped)
	}
	per, _ = commandsPerMinute(nil, core.Result{FellTick: core.RunTicks})
	if len(per) != 15 {
		t.Errorf("a run to 15:00 counts %d minutes, want 15", len(per))
	}
}

func TestBotSeed(t *testing.T) {
	seen := map[uint64]bool{}
	for base := uint64(0); base < 50; base++ {
		for _, k := range bots.Kinds() {
			s := BotSeed(base, k)
			if seen[s] {
				t.Fatalf("BotSeed(%d, %s) = %d repeats", base, k, s)
			}
			seen[s] = true
		}
	}
	runs, err := Execute(smallConfig(3), 2)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range runs {
		if r.BotSeed != BotSeed(1, r.Bot) {
			t.Errorf("%s seed %d: bot seed %d depends on the run", r.Bot, r.Seed, r.BotSeed)
		}
	}
}

func TestDist(t *testing.T) {
	if got := distOf(nil); got != (Dist{}) {
		t.Errorf("distOf(nil) = %+v", got)
	}
	got := distOf([]int64{5, 1, 4, 2, 3, 10, 9, 8, 7, 6})
	want := Dist{N: 10, Min: 1, P10: 1, P25: 3, P50: 5, P75: 8, P90: 9, Max: 10}
	if got != want {
		t.Errorf("distOf(1..10) = %+v, want %+v", got, want)
	}
	if got := distOf([]int64{7}); got.P10 != 7 || got.P90 != 7 {
		t.Errorf("distOf(7) = %+v", got)
	}
}

func TestConfig(t *testing.T) {
	bad := []string{
		`{"bots":["gather"],"seed_start":1,"seed_count":0}`,
		`{"bots":[],"seed_start":1,"seed_count":5}`,
		`{"bots":["nope"],"seed_start":1,"seed_count":5}`,
		`{"bots":["gather","gather"],"seed_start":1,"seed_count":5}`,
		`{"bots":["gather"],"seed_start":18446744073709551615,"seed_count":2}`,
		`{"bots":["gather"],"seed_start":1,"seed_count":5,"seeds":9}`,
		`{"bots":["gather"],"seed_start":1,"seed_count":5,"loadout":{"jobs":1}}`,
		`{"bots":["gather"],"seed_start":1,"seed_count":5} {}`,
	}
	for _, s := range bad {
		if _, err := ReadConfig(strings.NewReader(s)); err == nil {
			t.Errorf("ReadConfig(%s) accepted", s)
		}
	}
	c, err := ReadConfig(strings.NewReader(`{"bots":["reactive","gather"],"seed_start":18446744073709551614,"seed_count":2,"bot_seed":3,"loadout":{}}`))
	if err != nil || c.SeedCount != 2 || c.Bots[0] != bots.KindReactive {
		t.Errorf("ReadConfig = %+v, %v", c, err)
	}
}

// TestCheckedInConfigs checks the configuration files people and CI use.
func TestCheckedInConfigs(t *testing.T) {
	paths, err := filepath.Glob(filepath.Join("configs", "*.json"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("no configs (%v)", err)
	}
	for _, p := range paths {
		f, err := os.Open(p)
		if err != nil {
			t.Fatal(err)
		}
		c, err := ReadConfig(f)
		f.Close()
		if err != nil {
			t.Errorf("%s: %v", p, err)
		}
		if filepath.Base(p) == "m1-two-bots.json" && c.SeedCount < 2000 {
			t.Errorf("%s: %d seeds, #19 asks for at least 2000", p, c.SeedCount)
		}
	}
}

type golden struct {
	Bot      bots.Kind `json:"bot"`
	Seed     uint64    `json:"seed"`
	BotSeed  uint64    `json:"bot_seed"`
	FellTick int32     `json:"fell_tick"`
	Score    int64     `json:"score"`
	Hash     string    `json:"hash"`
}

// TestGolden plays seeds 1–10 with both bots and compares each run with
// testdata/golden.json, so a change to a bot's behaviour shows in its PR.
// A bot that changes on purpose regenerates it with
//
//	docker compose run --rm go go test ./batch/ -run TestGolden -update
func TestGolden(t *testing.T) {
	runs, err := Execute(smallConfig(10), 4)
	if err != nil {
		t.Fatal(err)
	}
	var got []golden
	for _, r := range runs {
		got = append(got, golden{Bot: r.Bot, Seed: r.Seed, BotSeed: r.BotSeed, FellTick: r.Result.FellTick, Score: r.Result.Score, Hash: r.Result.Hash})
	}
	path := filepath.Join("testdata", "golden.json")
	if *update {
		var buf bytes.Buffer
		buf.WriteString("[\n")
		for i, g := range got {
			b, err := json.Marshal(g)
			if err != nil {
				t.Fatal(err)
			}
			buf.WriteString("  ")
			buf.Write(b)
			if i < len(got)-1 {
				buf.WriteByte(',')
			}
			buf.WriteByte('\n')
		}
		buf.WriteString("]\n")
		if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var want []golden
	if err := json.NewDecoder(bufio.NewReader(f)).Decode(&want); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		for i := range min(len(got), len(want)) {
			if got[i] != want[i] {
				t.Errorf("changed (rerun with -update if intended):\n got %+v\nwant %+v", got[i], want[i])
			}
		}
		if len(got) != len(want) {
			t.Errorf("%d runs, golden.json has %d", len(got), len(want))
		}
	}
}
