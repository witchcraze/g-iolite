package bots

import (
	"reflect"
	"testing"

	"github.com/witchcraze/g-iolite/core"
)

// play drives one run with a bot the way the batch runner does.
func play(t *testing.T, kind Kind, runSeed, botSeed uint64) (core.Result, []core.Command) {
	t.Helper()
	b, err := New(kind, core.DefaultSetup(), botSeed)
	if err != nil {
		t.Fatal(err)
	}
	s := core.New(core.Config{Seed: runSeed})
	for !s.Over() {
		v := s.View()
		s.Step(b.Act(&v))
	}
	return s.Result(), s.Inputs()
}

func TestNewUnknownKind(t *testing.T) {
	if _, err := New("nope", core.DefaultSetup(), 1); err != ErrUnknownKind {
		t.Errorf("New(nope) error = %v, want ErrUnknownKind", err)
	}
	for _, k := range Kinds() {
		if _, err := New(k, core.DefaultSetup(), 1); err != nil {
			t.Errorf("New(%s) error = %v", k, err)
		}
	}
}

// TestBotsFinishWithValidCommands plays both bots on ordinary and extreme
// seeds: every run ends, and the core discards none of their commands, so
// they act only through valid commands of the command interface.
func TestBotsFinishWithValidCommands(t *testing.T) {
	seeds := []uint64{0, 1, 2, 3, 17, 999, 1 << 32, ^uint64(0)}
	for _, k := range Kinds() {
		for _, seed := range seeds {
			res, inputs := play(t, k, seed, seed^0xabcdef)
			if res.EndTick <= 0 || res.EndTick > core.RunTicks || (res.Won != (res.FellTick < 0)) {
				t.Errorf("%s seed %d: end tick %d, fell tick %d, won %v", k, seed, res.EndTick, res.FellTick, res.Won)
			}
			if k == KindGather && res.Won {
				t.Errorf("gather seed %d: won without leaving the guild", seed)
			}
			if len(res.Record.Rejected) != 0 {
				t.Errorf("%s seed %d: %d commands rejected, first %+v", k, seed, len(res.Record.Rejected), res.Record.Rejected[0])
			}
			if len(inputs) == 0 {
				t.Errorf("%s seed %d: no commands", k, seed)
			}
		}
	}
}

// TestBotsAreDeterministic checks that the same run seed and bot seed give
// the same commands, and that the reactive bot's delays come from its bot
// seed.
func TestBotsAreDeterministic(t *testing.T) {
	for _, k := range Kinds() {
		a, ia := play(t, k, 5, 11)
		b, ib := play(t, k, 5, 11)
		if !reflect.DeepEqual(a, b) || !reflect.DeepEqual(ia, ib) {
			t.Errorf("%s: two runs differ", k)
		}
	}
	differs := false
	_, base := play(t, KindReactive, 5, 11)
	for bs := uint64(12); bs < 20 && !differs; bs++ {
		_, other := play(t, KindReactive, 5, bs)
		differs = !reflect.DeepEqual(base, other)
	}
	if !differs {
		t.Error("reactive: other bot seeds never changed the commands")
	}
}

func TestGatherBuysCheapestFirst(t *testing.T) {
	g, _ := New(KindGather, core.DefaultSetup(), 0)
	view := func(loot, recruit, upgrade int64, used int32) *core.View {
		v := &core.View{Loot: loot, RecruitCost: recruit, CommandCap: 30, CommandsUsed: used}
		v.Squads[0] = core.SquadView{Members: 2, UpgradeCost: upgrade}
		return v
	}
	tests := []struct {
		name string
		v    *core.View
		want []core.Command
	}{
		{"upgrade cheaper", view(10, 30, 6, 0), []core.Command{{Type: core.CmdBuy, Squad: 1, Node: core.NodeUpgrade}}},
		{"recruit cheaper", view(40, 30, 33, 0), []core.Command{{Type: core.CmdBuy, Squad: 1, Node: core.NodeRecruit}}},
		{"tie recruits", view(40, 30, 30, 0), []core.Command{{Type: core.CmdBuy, Squad: 1, Node: core.NodeRecruit}}},
		{"waits for the cheaper", view(20, 30, 21, 0), nil},
		{"recruit limit", view(100, 0, 90, 0), []core.Command{{Type: core.CmdBuy, Squad: 1, Node: core.NodeUpgrade}}},
		{"cap used", view(100, 30, 6, 30), nil},
	}
	for _, tt := range tests {
		if got := g.Act(tt.v); !reflect.DeepEqual(got, tt.want) {
			t.Errorf("%s: Act = %+v, want %+v", tt.name, got, tt.want)
		}
	}
}

// raidView is a quiet map: the guild at the centre, one open nest that two
// raiders can destroy, two guards, and two raiders at the guild.
func raidView(tick int32) *core.View {
	v := &core.View{Tick: tick, CommandCap: 30}
	v.Nests = []core.NestView{{ID: 3, Pos: core.Vec{X: 4000}, Open: true, HP: 5000, MaxHP: 5000}}
	for i := int32(1); i <= 4; i++ {
		sq := int32(1)
		if i > 2 {
			sq = 2
		}
		v.Adventurers = append(v.Adventurers, core.AdventurerView{ID: i, Squad: sq, Stage: 1, HP: 900, MaxHP: 900, Attack: 90})
	}
	v.Squads[0] = core.SquadView{Members: 2, UpgradeCost: 6}
	v.Squads[1] = core.SquadView{Members: 2, UpgradeCost: 6}
	return v
}

func runsIn(cmds []core.Command) []core.Command {
	var out []core.Command
	for _, c := range cmds {
		if c.Type == core.CmdRun {
			out = append(out, c)
		}
	}
	return out
}

// TestReactiveDelay checks that squad 2 leaves for the nest 1–2 s after the
// decision, for many bot seeds, and that both delays occur.
func TestReactiveDelay(t *testing.T) {
	seen := map[int32]bool{}
	for seed := uint64(0); seed < 200; seed++ {
		b, _ := New(KindReactive, core.DefaultSetup(), seed)
		sent := int32(-1)
		for tick := int32(100); tick <= 130 && sent < 0; tick++ {
			cmds := runsIn(b.Act(raidView(tick)))
			if len(cmds) == 0 {
				continue
			}
			want := core.Command{Type: core.CmdRun, Squad: 2, Point: &core.Vec{X: 4000}}
			if !reflect.DeepEqual(cmds, []core.Command{want}) {
				t.Fatalf("seed %d: run commands %+v", seed, cmds)
			}
			sent = tick
		}
		d := sent - 100
		if d < 10 || d > 20 {
			t.Fatalf("seed %d: sent after %d ticks, want 10..20", seed, d)
		}
		seen[d] = true
	}
	if !seen[10] || !seen[20] {
		t.Errorf("delays seen %v, want both 10 and 20", seen)
	}
}

// TestReactiveGoesHomeInDanger sends squad 2 out, then crowds the guild with
// enemies: squad 2 is ordered home after the delay.
func TestReactiveGoesHomeInDanger(t *testing.T) {
	b, _ := New(KindReactive, core.DefaultSetup(), 1)
	tick := int32(100)
	for ; len(runsIn(b.Act(raidView(tick)))) == 0; tick++ {
		if tick > 200 {
			t.Fatal("squad 2 never left")
		}
	}
	// Guards' attack 180/s; 10 s worth is 1800 hit points. Put 2000 near
	// the guild.
	danger := tick + 1
	for tick = danger; tick < 300; tick++ {
		v := raidView(tick)
		v.Enemies = []core.EnemyView{{ID: 1, Pos: core.Vec{X: 500}, HP: 1000}, {ID: 2, Pos: core.Vec{Y: -500}, HP: 1000}}
		if cmds := runsIn(b.Act(v)); len(cmds) > 0 {
			if *cmds[0].Point != v.Guild {
				t.Fatalf("ordered to %+v, want the guild", *cmds[0].Point)
			}
			if d := tick - danger; d < 10 || d > 20 {
				t.Errorf("sent after %d ticks, want 10..20", d)
			}
			return
		}
	}
	t.Fatal("squad 2 never went home")
}

// TestReactiveAvoidsLargeSwarm checks that a large swarm forecast at the
// only nest keeps squad 2 home.
func TestReactiveAvoidsLargeSwarm(t *testing.T) {
	b, _ := New(KindReactive, core.DefaultSetup(), 1)
	for tick := int32(100); tick < 200; tick++ {
		v := raidView(tick)
		v.Markers = []core.MarkerView{{Tick: tick + 30, Nest: 3, Swarm: true, Count: 7}}
		if cmds := runsIn(b.Act(v)); len(cmds) > 0 {
			t.Fatalf("tick %d: squad 2 left for a nest with a swarm of 7: %+v", tick, cmds)
		}
	}
}

func TestReactiveRespectsCap(t *testing.T) {
	b, _ := New(KindReactive, core.DefaultSetup(), 1)
	for tick := int32(100); tick < 200; tick++ {
		v := raidView(tick)
		v.Loot = 1000
		v.CommandsUsed = v.CommandCap
		if cmds := b.Act(v); len(cmds) != 0 {
			t.Fatalf("tick %d: %+v with the cap used up", tick, cmds)
		}
	}
	// One command left: the move goes first and nothing is bought.
	b, _ = New(KindReactive, core.DefaultSetup(), 1)
	for tick := int32(100); tick < 200; tick++ {
		v := raidView(tick)
		v.Loot = 1000
		v.CommandsUsed = v.CommandCap - 1
		cmds := b.Act(v)
		if len(cmds) > 1 {
			t.Fatalf("tick %d: %d commands with one left", tick, len(cmds))
		}
		if len(runsIn(cmds)) == 1 {
			return
		}
	}
	t.Fatal("squad 2 never left")
}

// firstBuy drives b with views from mk from tick from until it sends a
// purchase, and returns the tick and the purchases sent then.
func firstBuy(b Bot, from, until int32, mk func(int32) *core.View) (int32, []core.Command) {
	for tick := from; tick <= until; tick++ {
		var buys []core.Command
		for _, c := range b.Act(mk(tick)) {
			if c.Type == core.CmdBuy {
				buys = append(buys, c)
			}
		}
		if len(buys) > 0 {
			return tick, buys
		}
	}
	return -1, nil
}

func TestReactivePurchases(t *testing.T) {
	cheapUpgrade := func(tick int32) *core.View {
		v := raidView(tick)
		v.Adventurers, v.Nests = v.Adventurers[:2], nil // squad 2 stays home
		v.Squads[1] = core.SquadView{}
		v.Loot = 100
		v.RecruitCost = 30
		v.Squads[0].UpgradeCost = 12
		return v
	}
	b, _ := New(KindReactive, core.DefaultSetup(), 1)
	tick, got := firstBuy(b, 0, 100, cheapUpgrade)
	if !reflect.DeepEqual(got, []core.Command{{Type: core.CmdBuy, Squad: 1, Node: core.NodeUpgrade}}) {
		t.Errorf("bought %+v at tick %d, want upgrade squad 1", got, tick)
	}
	recruitOnly := func(tick int32) *core.View {
		v := cheapUpgrade(tick)
		v.Squads[0].UpgradeCost = 40
		return v
	}
	b, _ = New(KindReactive, core.DefaultSetup(), 1)
	// Squad 2 is empty, so it is the smaller squad and gets the recruit.
	if tick, got := firstBuy(b, 0, 100, recruitOnly); !reflect.DeepEqual(got, []core.Command{{Type: core.CmdBuy, Squad: 2, Node: core.NodeRecruit}}) {
		t.Errorf("bought %+v at tick %d, want recruit into squad 2", got, tick)
	}
}

// TestReactivePurchaseDelay checks that a purchase is sent 1–2 s after the
// bot can first afford it, for many bot seeds, that both delays occur, and
// that the wait is dropped when the loot no longer covers anything.
func TestReactivePurchaseDelay(t *testing.T) {
	mk := func(loot int64) func(int32) *core.View {
		return func(tick int32) *core.View {
			v := raidView(tick)
			v.Adventurers, v.Nests = v.Adventurers[:2], nil
			v.Squads[1] = core.SquadView{}
			v.Loot, v.RecruitCost, v.Squads[0].UpgradeCost = loot, 50, 12
			return v
		}
	}
	seen := map[int32]bool{}
	for seed := uint64(0); seed < 200; seed++ {
		b, _ := New(KindReactive, core.DefaultSetup(), seed)
		if tick, _ := firstBuy(b, 0, 99, mk(5)); tick >= 0 {
			t.Fatalf("seed %d: bought at tick %d with 5 loot", seed, tick)
		}
		tick, _ := firstBuy(b, 100, 130, mk(20))
		d := tick - 100
		if d < 10 || d > 20 {
			t.Fatalf("seed %d: bought after %d ticks, want 10..20", seed, d)
		}
		seen[d] = true
	}
	if !seen[10] || !seen[20] {
		t.Errorf("delays seen %v, want both 10 and 20", seen)
	}
	// What is bought is the cheapest at the end of the wait, not at its
	// start: the recruit becomes cheaper than the upgrade while waiting.
	b0, _ := New(KindReactive, core.DefaultSetup(), 3)
	swap := func(tick int32) *core.View {
		v := mk(60)(tick)
		if tick >= 105 {
			v.RecruitCost = 8
		}
		return v
	}
	if tick, got := firstBuy(b0, 100, 130, swap); !reflect.DeepEqual(got, []core.Command{{Type: core.CmdBuy, Squad: 2, Node: core.NodeRecruit}}) || tick < 110 {
		t.Errorf("bought %+v at tick %d, want recruit into squad 2 at 110 or later", got, tick)
	}
	// Affordable for 5 ticks, then not: the wait is dropped, and a new
	// delay starts when it becomes affordable again.
	b := newReactiveWith(defaultReactive, 7)
	for tick := int32(0); tick < 5; tick++ {
		b.Act(mk(20)(tick))
	}
	if !b.buyWaiting {
		t.Fatal("not waiting to buy while it can afford an upgrade")
	}
	b.Act(mk(5)(5))
	if b.buyWaiting {
		t.Fatal("still waiting to buy when it can no longer afford anything")
	}
	if tick, _ := firstBuy(b, 6, 40, mk(20)); tick-6 < 10 || tick-6 > 20 {
		t.Errorf("bought at tick %d after affording again at 6, want 16..26", tick)
	}
}

// sendOut drives b with views from mk until squad 2 is ordered out, and
// returns the next tick.
func sendOut(t *testing.T, b Bot, mk func(int32) *core.View) int32 {
	t.Helper()
	for tick := int32(100); tick < 200; tick++ {
		if len(runsIn(b.Act(mk(tick)))) > 0 {
			return tick + 1
		}
	}
	t.Fatal("squad 2 never left")
	return 0
}

// firstRun drives b from tick from with views from mk and returns the tick
// and point of the first run command, or -1 when none comes before until.
func firstRun(b Bot, from, until int32, mk func(int32) *core.View) (int32, core.Vec) {
	for tick := from; tick < until; tick++ {
		if cmds := runsIn(b.Act(mk(tick))); len(cmds) > 0 {
			return tick, *cmds[0].Point
		}
	}
	return -1, core.Vec{}
}

// near puts enemies with the given total hit points near the guild.
func near(v *core.View, hp int64) *core.View {
	v.Enemies = []core.EnemyView{{ID: 1, Pos: core.Vec{X: 500}, HP: hp}}
	return v
}

// TestReactiveAfterNestDestroyed checks that squad 2 goes straight on to
// the next nest when the guild is safe, and home when it is not.
func TestReactiveAfterNestDestroyed(t *testing.T) {
	twoNests := func(tick int32) *core.View {
		v := raidView(tick)
		v.Nests = append(v.Nests, core.NestView{ID: 4, Pos: core.Vec{Y: 5000}, Open: true, HP: 5000, MaxHP: 5000})
		return v
	}
	destroyed := func(threat int64) func(int32) *core.View {
		return func(tick int32) *core.View {
			v := twoNests(tick)
			v.Nests = v.Nests[1:]
			if threat > 0 {
				near(v, threat)
			}
			return v
		}
	}
	tests := []struct {
		name   string
		threat int64 // guards destroy 180 hit points a second
		want   core.Vec
	}{
		{"safe", 0, core.Vec{Y: 5000}},
		{"not safe", 1200, core.Vec{}},
	}
	for _, tt := range tests {
		b, _ := New(KindReactive, core.DefaultSetup(), 3)
		start := sendOut(t, b, twoNests)
		tick, p := firstRun(b, start, start+50, destroyed(tt.threat))
		if tick < 0 || p != tt.want {
			t.Errorf("%s: ordered to %+v at %d, want %+v", tt.name, p, tick, tt.want)
		}
		if d := tick - start; d < 10 || d > 20 {
			t.Errorf("%s: sent after %d ticks, want 10..20", tt.name, d)
		}
	}
}

// TestReactiveGoesHomeWhenHalfAreDown checks the losses rule with four
// raiders: two down keeps squad 2 out, three down sends it home.
func TestReactiveGoesHomeWhenHalfAreDown(t *testing.T) {
	fourRaiders := func(down int) func(int32) *core.View {
		return func(tick int32) *core.View {
			v := raidView(tick)
			for i := int32(5); i <= 6; i++ {
				v.Adventurers = append(v.Adventurers, core.AdventurerView{ID: i, Squad: 2, Stage: 1, HP: 900, MaxHP: 900, Attack: 90})
			}
			v.Squads[1].Members = 4
			n := 0
			for i := range v.Adventurers {
				if v.Adventurers[i].Squad == 2 && n < down {
					v.Adventurers[i].Downed = true
					n++
				}
			}
			return v
		}
	}
	for _, tt := range []struct {
		down int
		home bool
	}{{2, false}, {3, true}} {
		b, _ := New(KindReactive, core.DefaultSetup(), 5)
		start := sendOut(t, b, fourRaiders(0))
		tick, p := firstRun(b, start, start+100, fourRaiders(tt.down))
		if got := tick >= 0 && p == (core.Vec{}); got != tt.home {
			t.Errorf("%d of 4 down: run at %d to %+v, want home %v", tt.down, tick, p, tt.home)
		}
	}
}

// TestReactiveKeepsStateBetweenSafeAndDanger checks that a threat between
// the safe and the danger levels changes nothing: squad 2 stays out when
// out and stays home when home.
func TestReactiveKeepsStateBetweenSafeAndDanger(t *testing.T) {
	middle := func(tick int32) *core.View { return near(raidView(tick), 1200) }
	b, _ := New(KindReactive, core.DefaultSetup(), 7)
	start := sendOut(t, b, raidView)
	if tick, p := firstRun(b, start, start+100, middle); tick >= 0 {
		t.Errorf("out: ordered to %+v at %d", p, tick)
	}
	b, _ = New(KindReactive, core.DefaultSetup(), 7)
	if tick, p := firstRun(b, 100, 300, middle); tick >= 0 {
		t.Errorf("home: ordered to %+v at %d", p, tick)
	}
}

// TestReactiveTargetsMidBoss checks that a mid-boss is a target like a
// nest, counted with its escorts' hit points: with only a fortress whose
// escorts make it too strong, squad 2 stays home; without them it goes.
func TestReactiveTargetsMidBoss(t *testing.T) {
	mk := func(escortHP int64) func(int32) *core.View {
		return func(tick int32) *core.View {
			v := raidView(tick)
			v.Nests = nil
			v.Enemies = []core.EnemyView{{ID: 7, Kind: core.EnemyFortress, Pos: core.Vec{Y: 7000}, HP: 6000, MaxHP: 60000}}
			if escortHP > 0 {
				v.Enemies = append(v.Enemies, core.EnemyView{ID: 8, Kind: core.EnemyNormal, Pos: core.Vec{Y: 7000}, HP: escortHP, Owner: 7})
			}
			return v
		}
	}
	// Two raiders hit 180 a second; 40 s of that is 7200.
	b, _ := New(KindReactive, core.DefaultSetup(), 1)
	if tick, p := firstRun(b, 100, 300, mk(0)); tick < 0 || p != (core.Vec{Y: 7000}) {
		t.Errorf("without escorts: run at %d to %+v, want the fortress", tick, p)
	}
	b, _ = New(KindReactive, core.DefaultSetup(), 1)
	if tick, p := firstRun(b, 100, 300, mk(2000)); tick >= 0 {
		t.Errorf("with escorts: ordered to %+v at %d", p, tick)
	}
}

// TestReactiveFollowsHeavy checks that squad 2, out at a heavy, is sent
// again when the heavy has walked more than 3 s from where squad 2 was
// sent, without a reaction delay.
func TestReactiveFollowsHeavy(t *testing.T) {
	at := func(x int32) func(int32) *core.View {
		return func(tick int32) *core.View {
			v := raidView(tick)
			v.Nests = nil
			v.Enemies = []core.EnemyView{{ID: 9, Kind: core.EnemyHeavy, Pos: core.Vec{X: x, Y: 7000}, HP: 3000, MaxHP: 30000}}
			return v
		}
	}
	b, _ := New(KindReactive, core.DefaultSetup(), 1)
	start := sendOut(t, b, at(0))
	if tick, p := firstRun(b, start, start+50, at(200)); tick >= 0 {
		t.Fatalf("resent at %d to %+v after 2 s of walking", tick, p)
	}
	if tick, p := firstRun(b, start+50, start+60, at(400)); tick != start+50 || p != (core.Vec{X: 400, Y: 7000}) {
		t.Fatalf("resent at %d to %+v, want %d to the heavy", tick, p, start+50)
	}
}

// TestReactiveBoss checks the boss rule: squad 2 goes for the boss when it
// could bring it down before 15:00, comes home when the guild is in
// danger, and does not go when it could not finish in time. Squad 1 never
// moves.
func TestReactiveBoss(t *testing.T) {
	mk := func(hp int64, threat int64) func(int32) *core.View {
		return func(tick int32) *core.View {
			v := raidView(tick + 7000)
			v.Nests = nil
			for i := range v.Adventurers {
				v.Adventurers[i].Interval = 10
			}
			boss := core.Vec{X: -9000}
			v.Boss = &core.BossView{Pos: boss, Present: true, HP: hp, MaxHP: hp}
			v.Enemies = []core.EnemyView{{ID: 50, Kind: core.EnemyBoss, Pos: boss, HP: hp, MaxHP: hp}}
			if threat > 0 {
				near(v, threat)
				v.Enemies = append(v.Enemies, core.EnemyView{ID: 50, Kind: core.EnemyBoss, Pos: boss, HP: hp, MaxHP: hp})
			}
			return v
		}
	}
	// Two raiders hit 180 a second. At 11:50 about 1900 ticks are left;
	// the walk takes about 640 of them.
	b, _ := New(KindReactive, core.DefaultSetup(), 1)
	if tick, p := firstRun(b, 100, 300, mk(180*100, 0)); tick < 0 || p != (core.Vec{X: -9000}) {
		t.Fatalf("boss in time: run at %d to %+v", tick, p)
	}
	b, _ = New(KindReactive, core.DefaultSetup(), 1)
	if tick, p := firstRun(b, 100, 300, mk(180*150, 0)); tick >= 0 {
		t.Fatalf("boss out of time: ordered to %+v at %d", p, tick)
	}
	b, _ = New(KindReactive, core.DefaultSetup(), 1)
	start := sendOut(t, b, mk(180*100, 0))
	for tick := start; tick < start+100; tick++ {
		for _, c := range b.Act(mk(180*100, 2000)(tick)) {
			if c.Squad == guardSquad {
				t.Fatalf("squad 1 ordered: %+v", c)
			}
			if c.Type == core.CmdRun && *c.Point == (core.Vec{}) {
				return
			}
		}
	}
	t.Fatal("squad 2 stayed at the boss with the guild in danger")
}
