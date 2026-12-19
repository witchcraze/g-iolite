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
// escalations after 5:00, the sixth nest, mid-bosses, and the boss. It is a
// test fixture, not one of the bots of prototype-spec §6.1, which live in
// bots/. Its gather rule is the same as the gather bot's, so
// batch/testdata/golden.json repeats these gather results.
//
// "gather" only gathers and buys, which keeps the guild until about 12
// minutes. "attack" also recruits into squad 2 and, from 3:00, runs squad 2
// to the weakest open nest whenever its destination is not an open nest.
// "assault" plays like "attack", but its squad 2 goes for the weakest
// target among open nests and mid-bosses, it changes one member of squad 1
// to a priest at 2:00 and revives squad 2 when it can, and once the boss is
// on the map every squad runs to it.
func policyInputs(seed uint64, mode string) []core.Command {
	attack := mode != "gather"
	assault := mode == "assault"
	s := core.New(core.Config{Seed: seed})
	for !s.Over() {
		v := s.View()
		var cmds []core.Command
		if attack && v.Tick >= 3*600 && v.Squads[1].Members > 0 && (v.Boss == nil || !v.Boss.Present || !assault) {
			type target struct {
				pos core.Vec
				hp  int64
			}
			var best *target
			onTarget := false
			for _, n := range v.Nests {
				if !n.Open {
					continue
				}
				if n.Pos == v.Squads[1].Point {
					onTarget = true
				}
				if best == nil || n.HP < best.hp {
					best = &target{n.Pos, n.HP}
				}
			}
			if assault {
				for _, e := range v.Enemies {
					if e.Kind != core.EnemyFortress && e.Kind != core.EnemyHeavy {
						continue
					}
					if e.Pos == v.Squads[1].Point {
						onTarget = true
					}
					if best == nil || e.HP < best.hp {
						best = &target{e.Pos, e.HP}
					}
				}
			}
			if !onTarget && best != nil {
				p := best.pos
				cmds = append(cmds, core.Command{Type: core.CmdRun, Squad: 2, Point: &p})
			}
		}
		if assault && v.Boss != nil && v.Boss.Present {
			for q := int32(1); q <= core.SquadCount; q++ {
				if v.Squads[q-1].Members > 0 && v.Squads[q-1].Point != v.Boss.Pos {
					p := v.Boss.Pos
					cmds = append(cmds, core.Command{Type: core.CmdRun, Squad: q, Point: &p})
				}
			}
		}
		if assault && v.Tick == 2*600 {
			cmds = append(cmds, core.Command{Type: core.CmdBuy, Squad: 1, Node: core.NodeJobChange, Job: "priest"})
		}
		if assault && v.Squads[1].Downed > 0 && v.Loot >= v.ReviveCost {
			cmds = append(cmds, core.Command{Type: core.CmdBuy, Squad: 2, Node: core.NodeRevive})
		}
		q := int32(1)
		if attack {
			q = int32(1 + (v.Tick/600)%2)
		}
		up := v.Squads[q-1].UpgradeCost
		if rc := v.RecruitCost; rc > 0 && (up == 0 || rc <= up) && v.Loot >= rc {
			cmds = append(cmds, core.Command{Type: core.CmdBuy, Squad: q, Node: core.NodeRecruit})
		} else if up > 0 && v.Loot >= up {
			cmds = append(cmds, core.Command{Type: core.CmdBuy, Squad: q, Node: core.NodeUpgrade})
		}
		s.Step(cmds)
	}
	return s.Inputs()
}

// TestDeterminism plays every golden seed with the empty log, the recorded
// scripted log, and the three logs of policyInputs, each twice, and compares both runs with each other and with the recorded
// result. A PR that changes the results on purpose reruns the test with
// -update and says why in the PR (prototype-spec §6.3).
func TestDeterminism(t *testing.T) {
	logs := inputLogs(t)
	var got []golden
	for _, name := range []string{"empty", "scripted", "gather", "attack", "assault"} {
		for _, seed := range goldenSeeds {
			cfg := core.Config{Seed: seed}
			log := logs[name]
			switch name {
			case "gather", "attack", "assault":
				log = policyInputs(seed, name)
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
				cmds = append(cmds, core.Command{Type: core.CmdBuy, Squad: int32(1 + v.Tick%2), Node: core.NodeRecruit})
			}
			if v.Squads[0].Members > 0 && v.Loot >= v.Squads[0].UpgradeCost {
				cmds = append(cmds, core.Command{Type: core.CmdBuy, Squad: 1, Node: core.NodeUpgrade})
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
		{{Tick: 5, Type: core.CmdBuy, Squad: 1, Node: core.NodeUpgrade}, {Tick: 4, Type: core.CmdBuy, Squad: 1, Node: core.NodeUpgrade}},
		{{Tick: -1, Type: core.CmdBuy, Squad: 1, Node: core.NodeUpgrade}},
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
	fmt.Println(res.Won, res.FellTick > 0, res.Score == res.ScoreKills+res.ScoreNests+res.ScoreBoss)
	// Output: false true true
}
