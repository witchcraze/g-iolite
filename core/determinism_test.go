package core_test

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/witchcraze/g-iolite/core"
)

var update = flag.Bool("update", false, "rewrite testdata/golden.json from the current code")

// goldenSeeds is the fixed seed list of the determinism test
// (.agents/rules/02-simulation-core.md §3, prototype-spec §6.3 "毎回のCI").
var goldenSeeds = []uint64{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}

type golden struct {
	Seed     uint64 `json:"seed"`
	Inputs   string `json:"inputs"`
	FellTick int32  `json:"fell_tick"`
	Score    int64  `json:"score"`
	Hash     string `json:"hash"`
}

// inputLogs are the recorded input logs every golden seed is played with.
func inputLogs(t *testing.T) map[string][]core.Command {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "scripted-inputs.json"))
	if err != nil {
		t.Fatal(err)
	}
	var scripted []core.Command
	if err := json.Unmarshal(b, &scripted); err != nil {
		t.Fatal(err)
	}
	return map[string][]core.Command{"empty": nil, "scripted": scripted}
}

// policyInputs drives a run with a fixed reactive rule and returns the input
// log it produced, so that the golden runs also reach the late minutes,
// escalations after 5:00, and the sixth nest. It is a test fixture, not one
// of the bots of prototype-spec §6.1, which live in bots/. Its gather rule is
// the same as the gather bot's, so batch/testdata/golden.json repeats these
// gather results.
// With attack false the rule only gathers and buys, which keeps the guild
// until about 12 minutes; with attack true it also recruits into squad 2
// and, from 3:00, runs squad 2 to the weakest open nest whenever its
// destination is not an open nest.
func policyInputs(seed uint64, attack bool) []core.Command {
	s := core.New(core.Config{Seed: seed})
	for !s.Over() {
		v := s.View()
		var cmds []core.Command
		if attack && v.Tick >= 3*600 && v.Squads[1].Members > 0 {
			var best core.NestView
			onTarget := false
			for _, n := range v.Nests {
				if !n.Open {
					continue
				}
				if n.Pos == v.Squads[1].Point {
					onTarget = true
				}
				if best.ID == 0 || n.HP < best.HP {
					best = n
				}
			}
			if !onTarget && best.ID != 0 {
				cmds = append(cmds, core.Command{Type: core.CmdRun, Squad: 2, Point: &best.Pos})
			}
		}
		q := int32(1)
		if attack {
			q = int32(1 + (v.Tick/600)%2)
		}
		up := v.Squads[q-1].UpgradeCost
		if rc := v.RecruitCost; rc > 0 && (up == 0 || rc <= up) && v.Loot >= rc {
			cmds = append(cmds, core.Command{Type: core.CmdRecruit, Squad: q})
		} else if up > 0 && v.Loot >= up {
			cmds = append(cmds, core.Command{Type: core.CmdUpgrade, Squad: q})
		}
		s.Step(cmds)
	}
	return s.Inputs()
}

// TestDeterminism plays every golden seed with the empty log, the recorded
// scripted log, and the two logs of policyInputs, each twice, and compares both runs with each other and with the recorded
// result. A PR that changes the results on purpose reruns the test with
// -update and says why in the PR (prototype-spec §6.3).
func TestDeterminism(t *testing.T) {
	logs := inputLogs(t)
	var got []golden
	for _, name := range []string{"empty", "scripted", "gather", "attack"} {
		for _, seed := range goldenSeeds {
			cfg := core.Config{Seed: seed}
			log := logs[name]
			switch name {
			case "gather":
				log = policyInputs(seed, false)
			case "attack":
				log = policyInputs(seed, true)
			}
			a, err := core.Run(cfg, log)
			if err != nil {
				t.Fatal(err)
			}
			b, err := core.Run(cfg, log)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(a, b) {
				t.Errorf("seed %d, %s inputs: two runs differ:\n%+v\n%+v", seed, name, a, b)
			}
			got = append(got, golden{Seed: seed, Inputs: name, FellTick: a.FellTick, Score: a.Score, Hash: a.Hash})
		}
	}

	path := filepath.Join("testdata", "golden.json")
	if *update {
		var out []byte
		out = append(out, "[\n"...)
		for i, g := range got {
			line, err := json.Marshal(g)
			if err != nil {
				t.Fatal(err)
			}
			out = append(out, "  "...)
			out = append(out, line...)
			if i < len(got)-1 {
				out = append(out, ',')
			}
			out = append(out, '\n')
		}
		out = append(out, "]\n"...)
		if err := os.WriteFile(path, out, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var want []golden
	if err := json.Unmarshal(b, &want); err != nil {
		t.Fatal(err)
	}
	if len(want) != len(got) {
		t.Fatalf("golden.json has %d entries, the test produced %d (rerun with -update if intended)", len(want), len(got))
	}
	for i := range got {
		if got[i] != want[i] {
			t.Errorf("result changed (rerun with -update if intended):\n got %+v\nwant %+v", got[i], want[i])
		}
	}
}

// TestReplayOfInteractiveRun checks that the log a Sim records while it is
// driven tick by tick, as a bot will, replays to the same result.
func TestReplayOfInteractiveRun(t *testing.T) {
	for _, seed := range goldenSeeds[:3] {
		s := core.New(core.Config{Seed: seed})
		for !s.Over() {
			v := s.View()
			var cmds []core.Command
			if v.Tick%600 == 100 && len(v.Nests) > 0 {
				p := v.Nests[0].Pos
				cmds = append(cmds, core.Command{Type: core.CmdMove, Squad: 2, Point: &p})
			}
			if v.RecruitCost > 0 && v.Loot >= v.RecruitCost {
				cmds = append(cmds, core.Command{Type: core.CmdRecruit, Squad: int32(1 + v.Tick%2)})
			}
			if v.Squads[0].Members > 0 && v.Loot >= v.Squads[0].UpgradeCost {
				cmds = append(cmds, core.Command{Type: core.CmdUpgrade, Squad: 1})
			}
			s.Step(cmds)
		}
		live := s.Result()
		replayed, err := core.Run(core.Config{Seed: seed}, s.Inputs())
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(live, replayed) {
			t.Errorf("seed %d: replay differs:\n%+v\n%+v", seed, live, replayed)
		}
	}
}

func TestRunRejectsUnorderedLog(t *testing.T) {
	for _, log := range [][]core.Command{
		{{Tick: 5, Type: core.CmdUpgrade, Squad: 1}, {Tick: 4, Type: core.CmdUpgrade, Squad: 1}},
		{{Tick: -1, Type: core.CmdUpgrade, Squad: 1}},
	} {
		if _, err := core.Run(core.Config{Seed: 1}, log); err != core.ErrInputOrder {
			t.Errorf("Run(%v) error = %v, want ErrInputOrder", log, err)
		}
	}
}

// ExampleRun plays one seed with no commands.
func ExampleRun() {
	res, err := core.Run(core.Config{Seed: 1}, nil)
	if err != nil {
		panic(err)
	}
	fmt.Println(res.Won, res.FellTick > 0, res.Score == res.ScoreKills+res.ScoreNests)
	// Output: false true true
}
