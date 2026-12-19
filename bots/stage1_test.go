package bots

import (
	"reflect"
	"testing"

	"github.com/witchcraze/g-iolite/core"
)

func TestGatherMixRecruitsAllSquads(t *testing.T) {
	b, err := New(KindGatherMix, core.DefaultSetup(), 0)
	if err != nil {
		t.Fatal(err)
	}
	v := &core.View{Loot: 100, RecruitCost: 30, CommandCap: 30}
	v.Squads[0] = core.SquadView{Members: 2, UpgradeCost: 60}
	v.Squads[1] = core.SquadView{Members: 1, UpgradeCost: 30}
	v.Squads[2] = core.SquadView{Members: 0, UpgradeCost: 0}
	v.Squads[3] = core.SquadView{Members: 0, UpgradeCost: 0}
	// Squad 3 has fewest members (0, lower index than squad 4); recruit (30) ties squad 2 upgrade (30), recruit wins.
	want := []core.Command{{Type: core.CmdBuy, Squad: 3, Node: core.NodeRecruit}}
	if got := b.Act(v); !reflect.DeepEqual(got, want) {
		t.Errorf("Act = %+v, want %+v", got, want)
	}
	// Make squad 2 upgrade cheaper than recruit: buys squad 2 upgrade.
	v.Squads[1].UpgradeCost = 10
	want = []core.Command{{Type: core.CmdBuy, Squad: 2, Node: core.NodeUpgrade}}
	if got := b.Act(v); !reflect.DeepEqual(got, want) {
		t.Errorf("Act = %+v, want %+v", got, want)
	}
}

func TestFixedScriptMovesAndBuysInOrder(t *testing.T) {
	pt := core.Vec{X: 3000, Y: -2000}
	script := FixedScript{
		Moves: []ScriptMove{
			{Tick: 100, Squad: 2, Type: core.CmdRun, Point: pt},
		},
		Buys: []ScriptBuy{
			{Squad: 1, Node: core.NodeRecruit},
			{Squad: 1, Node: core.NodeUpgrade},
		},
	}
	b := NewFixed(core.DefaultSetup(), script)

	// Tick 100: sends move + first buy (recruit).
	v := &core.View{Tick: 100, Loot: 50, RecruitCost: 30, CommandCap: 30}
	v.Squads[0] = core.SquadView{Members: 2, UpgradeCost: 6}
	got := b.Act(v)
	want := []core.Command{
		{Type: core.CmdRun, Squad: 2, Point: &pt},
		{Type: core.CmdBuy, Squad: 1, Node: core.NodeRecruit},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("tick 100 Act = %+v, want %+v", got, want)
	}

	// Tick 101: next step in buy list is upgrade; not enough loot -> waits.
	v.Tick = 101
	v.Loot = 5
	if got := b.Act(v); len(got) != 0 {
		t.Fatalf("tick 101 Act = %+v, want nil while waiting for loot", got)
	}

	// Tick 102: enough loot -> buys upgrade and wraps back to recruit.
	v.Tick = 102
	v.Loot = 10
	got = b.Act(v)
	want = []core.Command{{Type: core.CmdBuy, Squad: 1, Node: core.NodeUpgrade}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("tick 102 Act = %+v, want %+v", got, want)
	}
}

func TestReactiveFullHasNoDelay(t *testing.T) {
	b, err := New(KindReactiveFull, core.DefaultSetup(), 1)
	if err != nil {
		t.Fatal(err)
	}
	v := raidView(100)
	v.Loot = 100
	v.RecruitCost = 30
	cmds := b.Act(v)
	if len(runsIn(cmds)) != 1 {
		t.Fatalf("reactive_full did not send move on the same tick: %+v", cmds)
	}
	hasBuy := false
	for _, c := range cmds {
		if c.Type == core.CmdBuy {
			hasBuy = true
		}
	}
	if !hasBuy {
		t.Fatalf("reactive_full did not buy on the same tick: %+v", cmds)
	}
}

func TestReactiveNoNestNeverTargetsNests(t *testing.T) {
	b, err := New(KindReactiveNoNest, core.DefaultSetup(), 1)
	if err != nil {
		t.Fatal(err)
	}
	for tick := int32(100); tick < 200; tick++ {
		if cmds := runsIn(b.Act(raidView(tick))); len(cmds) > 0 {
			t.Fatalf("tick %d: reactive_no_nest left for nest: %+v", tick, cmds)
		}
	}
}

func TestReactiveJobChangeAndNoJobChangeVariant(t *testing.T) {
	_, inputsReactive := play(t, KindReactive, 1, 1)
	_, inputsNoJob := play(t, KindReactiveNoJobChange, 1, 1)

	var reactiveChanges, noJobChanges int
	for _, c := range inputsReactive {
		if c.Type == core.CmdBuy && c.Node == core.NodeJobChange {
			reactiveChanges++
		}
	}
	for _, c := range inputsNoJob {
		if c.Type == core.CmdBuy && c.Node == core.NodeJobChange {
			noJobChanges++
		}
	}
	if reactiveChanges == 0 {
		t.Errorf("reactive made 0 job changes under DefaultSetup, want > 0")
	}
	if noJobChanges != 0 {
		t.Errorf("reactive_no_job_change made %d job changes, want 0", noJobChanges)
	}

	// Under FirstPlaySetup (mage locked), reactive must not emit invalid job changes.
	b, err := New(KindReactive, core.FirstPlaySetup(), 1)
	if err != nil {
		t.Fatal(err)
	}
	s := core.New(core.Config{Seed: 1, Setup: ptrSetup(core.FirstPlaySetup())})
	for !s.Over() {
		v := s.View()
		s.Step(b.Act(&v))
	}
	res := s.Result()
	if len(res.Record.Rejected) != 0 {
		t.Errorf("reactive under FirstPlaySetup had rejected commands: %+v", res.Record.Rejected[0])
	}
}

func ptrSetup(s core.Setup) *core.Setup { return &s }
