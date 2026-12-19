package core

import (
	"reflect"
	"testing"
)

// Unit tests for the rules of Issue #18. They use the package internals to
// set up situations that a short run would not reach.

func TestIsqrt(t *testing.T) {
	for x := int64(0); x < 100000; x++ {
		r := isqrt(x)
		if r*r > x || (r+1)*(r+1) <= x {
			t.Fatalf("isqrt(%d) = %d", x, r)
		}
	}
	for _, x := range []int64{1 << 40, 1<<62 - 1, 24000 * 24000 * 2} {
		r := isqrt(x)
		if r*r > x || (r+1)*(r+1) <= x {
			t.Errorf("isqrt(%d) = %d", x, r)
		}
	}
}

func TestWithinMatchesDist(t *testing.T) {
	for dx := int32(-60); dx <= 60; dx++ {
		for dy := int32(-60); dy <= 60; dy++ {
			p := Vec{X: dx, Y: dy}
			for _, r := range []int64{0, 30, 50} {
				if got, want := within(Vec{}, p, r), dist(Vec{}, p) <= r; got != want {
					t.Fatalf("within(%v, %d) = %v, dist says %v", p, r, got, want)
				}
			}
		}
	}
}

// windowTotals steps a run with no commands and returns the number of
// enemies decided for each window, keyed by the window's start tick.
func windowTotals(t *testing.T, seed uint64, until int32) (starts []int32, totals []int32, splits [][]int32) {
	t.Helper()
	s := New(Config{Seed: seed})
	s.guildHP = 1 << 40 // keep the run going
	for s.tick < until && !s.over {
		start := s.nextWindow
		decide := s.tick == start-windowDecideAhead
		s.Step(nil)
		if !decide {
			continue
		}
		var n int32
		split := map[int32]int32{}
		for _, sp := range s.pending {
			if sp.tick < start {
				continue // an earlier window, not yet spawned
			}
			n += int32(len(sp.kinds))
			split[sp.nest] += int32(len(sp.kinds))
		}
		var row []int32
		for id := int32(1); id <= int32(len(s.nests)); id++ {
			row = append(row, split[id])
		}
		starts = append(starts, start)
		totals = append(totals, n)
		splits = append(splits, row)
	}
	return starts, totals, splits
}

// TestSpawnTotalsFollowFormula checks §3.2 and §5.1.7: the total per window
// follows the formula with the 1/1000 carry, and only the split over nests
// depends on the seed. Nothing is destroyed in a run with no commands, so no
// escalation changes the formula. Spawns already on the map before the
// window is decided may be removed by a guild arrival, so the test counts
// the decided spawns, not the enemies on the map.
func TestSpawnTotalsFollowFormula(t *testing.T) {
	const until = 9 * ticksPerMinute
	var want []int32
	var carry int64
	for start := int32(firstWindowStart); start < until+windowDecideAhead; start += startWindowTicks {
		carry += spawnPerWindow * spawnMult[start/ticksPerMinute] / 1000
		want = append(want, int32(carry/1000))
		carry %= 1000
	}
	firstSplits := map[string]bool{}
	for seed := uint64(1); seed <= 10; seed++ {
		starts, totals, splits := windowTotals(t, seed, until)
		if len(totals) > len(want) {
			t.Fatalf("seed %d: %d windows, want at most %d", seed, len(totals), len(want))
		}
		for i := range totals {
			if starts[i] != int32(firstWindowStart)+int32(i)*startWindowTicks {
				t.Fatalf("seed %d: window %d starts at %d", seed, i, starts[i])
			}
			if totals[i] != want[i] {
				t.Errorf("seed %d: window at %d has %d enemies, want %d", seed, starts[i], totals[i], want[i])
			}
		}
		// 3 per window at minute 0, 3.75 at minute 1 (3,4,4,4,...).
		if totals[0] != 3 {
			t.Errorf("seed %d: first window %d, want 3", seed, totals[0])
		}
		firstSplits[fmtRow(splits[0])] = true
	}
	if len(firstSplits) < 2 {
		t.Errorf("the split of the first window is the same for all 10 seeds")
	}
}

func fmtRow(r []int32) string {
	b := []byte{}
	for _, v := range r {
		b = append(b, byte('0'+v%10), ',')
	}
	return string(b)
}

// TestNoOpenNestCarriesAll checks that a window with no open nest spawns
// nothing and carries its whole amount (§5.1.7).
func TestNoOpenNestCarriesAll(t *testing.T) {
	s := New(Config{Seed: 3})
	for i := range s.nests {
		s.nests[i].open = false
		s.nests[i].opensAt = 1 << 30
	}
	s.decideWindow()
	if len(s.pending) != 0 || s.carry != 3000 {
		t.Fatalf("pending %d carry %d, want 0 and 3000", len(s.pending), s.carry)
	}
}

// TestNestsOnRing checks §3.1 and §5.1.6 over many seeds and through
// replenishment: ring nests are 40 s from the guild, the small nest 12 s,
// live nests are at least 30 degrees apart, and the guild is within 20 s of
// the centre.
func TestNestsOnRing(t *testing.T) {
	for seed := uint64(1); seed <= 200; seed++ {
		s := New(Config{Seed: seed})
		if d := dist(Vec{}, s.guild); d > guildMaxRadius {
			t.Fatalf("seed %d: guild %d from the centre", seed, d)
		}
		for round := 0; round < 8; round++ {
			checkNests(t, seed, s)
			// Destroy the oldest live nest and let a new one be forecast.
			for i := range s.nests {
				if !s.nests[i].destroyed {
					s.destroyNest(&s.nests[i])
					break
				}
			}
			s.updateNests()
		}
	}
}

func checkNests(t *testing.T, seed uint64, s *Sim) {
	t.Helper()
	live := 0
	for i := range s.nests {
		n := &s.nests[i]
		if n.destroyed {
			continue
		}
		live++
		want := int64(nestRingRadius)
		if n.small {
			want = smallNestRadius
		}
		// cos and sin are ×10000 tables and coordinates round toward zero.
		if d := dist(s.guild, n.pos); d < want-3 || d > want+1 {
			t.Fatalf("seed %d: nest %d at %d from the guild, want %d", seed, n.id, d, want)
		}
		for j := range s.nests[:i] {
			o := &s.nests[j]
			if !o.destroyed && angleDiff(n.angle, o.angle) < nestMinAngleGap {
				t.Fatalf("seed %d: nests %d and %d are %d degrees apart", seed, o.id, n.id, angleDiff(n.angle, o.angle))
			}
		}
	}
	if live != openNestTarget(s.tick) {
		t.Fatalf("seed %d: %d live nests, want %d", seed, live, openNestTarget(s.tick))
	}
}

// TestNestCountGrows checks 4 nests from the start, 5 from 5:00, and 6 from
// 10:00, each forecast 15 s before it opens (§5.1.6).
func TestNestCountGrows(t *testing.T) {
	s := New(Config{Seed: 4})
	s.guildHP = 1 << 40
	for !s.over && s.tick < 11*ticksPerMinute {
		s.Step(nil)
		live, open := 0, 0
		for i := range s.nests {
			if n := &s.nests[i]; !n.destroyed {
				live++
				if n.open {
					open++
				}
				if !n.open && n.opensAt-s.tick > nestForecastTicks {
					t.Fatalf("nest %d opens %d ticks ahead", n.id, n.opensAt-s.tick)
				}
			}
		}
		// s.tick is the next tick; the nests were updated for s.tick-1.
		if want := openNestTarget(s.tick - 1); live != want {
			t.Fatalf("tick %d: %d nests, want %d", s.tick-1, live, want)
		}
	}
	if n := s.nestByID(5); n == nil || n.opensAt != 5*ticksPerMinute+nestForecastTicks || !n.open {
		t.Fatalf("the fifth nest: %+v", n)
	}
	if n := s.nestByID(6); n == nil || n.opensAt != 10*ticksPerMinute+nestForecastTicks {
		t.Fatalf("the sixth nest: %+v", n)
	}
}

// TestStageRisesEveryMinute checks §3.3 and §5.1.4: the strength step is
// the elapsed minute, enemies keep the step they spawned with, and each step
// raises hit points and attack by 15 % compounded.
func TestStageRisesEveryMinute(t *testing.T) {
	for tick := int32(0); tick < RunTicks; tick++ {
		if got, want := stageAt(tick), tick/ticksPerMinute; got != want {
			t.Fatalf("stageAt(%d) = %d, want %d", tick, got, want)
		}
	}
	for k := 1; k <= maxStage; k++ {
		if want := statMult[k-1] * 115 / 100; statMult[k] != want {
			t.Fatalf("statMult[%d] = %d, want %d", k, statMult[k], want)
		}
	}
	s := New(Config{Seed: 5})
	s.guildHP = 1 << 40
	seen := map[int32]bool{}
	for !s.over && s.tick < 6*ticksPerMinute {
		tick := s.tick
		s.Step(nil)
		for i := range s.enemies {
			e := &s.enemies[i]
			if seen[e.id] {
				continue
			}
			seen[e.id] = true
			if e.stage != tick/ticksPerMinute {
				t.Fatalf("enemy %d spawned at %d has step %d", e.id, tick, e.stage)
			}
			d := tables.Enemies[e.kind]
			if !d.Scales {
				continue // mid-bosses and the boss do not grow (§5.2)
			}
			if e.maxHP != d.HP*statMult[e.stage]/1000 || e.attack != d.Attack*statMult[e.stage]/1000 {
				t.Fatalf("enemy %d: hp %d attack %d at step %d", e.id, e.maxHP, e.attack, e.stage)
			}
		}
	}
	if len(seen) == 0 {
		t.Fatal("no enemy spawned")
	}
}

// standAtNest puts squad 1 next to nest n with an order to attack it and
// lowers the nest to hp.
func standAtNest(s *Sim, n *nest, hp int64) {
	n.hp = hp
	s.squads[0] = Order{Kind: OrderMove, Point: n.pos}
	for i := range s.advs {
		s.advs[i].pos = n.pos
		s.advs[i].cooldown = 0
	}
	s.enemies = nil
	s.pending = nil
}

// TestNestDestroyEscalation checks §3.3, §5.1.8, and §5.1.9: each destroyed
// nest triggers exactly one escalation, raises the loot per kill by 15 %
// (added), and leaves the squad's order as it was (§5.1.10).
func TestNestDestroyEscalation(t *testing.T) {
	for seed := uint64(1); seed <= 30; seed++ {
		s := New(Config{Seed: seed})
		n := s.nestByID(2)
		standAtNest(s, n, 1)
		count, length, strong := s.countEsc, s.windowLen, s.strongPct
		s.Step(nil)
		if !n.destroyed || s.destroyed != 1 || len(s.rec.Nests) != 1 {
			t.Fatalf("seed %d: destroyed=%v count=%d records=%d", seed, n.destroyed, s.destroyed, len(s.rec.Nests))
		}
		changes := int(s.countEsc-count) + int((length-s.windowLen)/windowStepTicks) + int((s.strongPct-strong)/strongEscPoints)
		if changes != 1 {
			t.Fatalf("seed %d: %d escalations, want 1", seed, changes)
		}
		if esc := s.rec.Nests[0].Escalation; esc == EscalationStrong {
			t.Fatalf("seed %d: strong escalation before 5:00", seed)
		}
		if o := s.squads[0]; o.Kind != OrderMove || o.Point != n.pos {
			t.Fatalf("seed %d: squad order %+v after its target fell", seed, o)
		}
	}
	if got, want := killLoot(EnemyNormal, 0, 0), int64(100); got != want {
		t.Errorf("kill loot at step 0 = %d, want %d", got, want)
	}
	if got, want := killLoot(EnemyNormal, 0, 1), int64(165); got != want {
		t.Errorf("kill loot after one nest = %d, want %d", got, want)
	}
	if got, want := killLoot(EnemyStrong, 12, 8), int64(5*3*620); got != want {
		t.Errorf("strong kill loot at step 12 after 8 nests = %d, want %d", got, want)
	}
}

// TestTwoNestsSameTick checks that two nests destroyed on one tick trigger
// two escalations in id order (§5.1.6 "番号").
func TestTwoNestsSameTick(t *testing.T) {
	s := New(Config{Seed: 7})
	a, b := s.nestByID(2), s.nestByID(3)
	standAtNest(s, a, 1)
	b.hp = 1
	s.advs[1].pos = b.pos
	s.squads[0] = Order{Kind: OrderMove, Point: a.pos}
	s.Step(nil)
	if len(s.rec.Nests) != 2 || s.rec.Nests[0].Nest != 2 || s.rec.Nests[1].Nest != 3 {
		t.Fatalf("records %+v", s.rec.Nests)
	}
	if s.destroyed != 2 {
		t.Fatalf("destroyed = %d, want 2", s.destroyed)
	}
	if got, want := killLoot(EnemyNormal, 0, s.destroyed), int64(230); got != want {
		t.Errorf("kill loot after two nests = %d, want %d", got, want)
	}
}

// TestNoNestShotWhileEnemyInRange checks §5.1.2: an adventurer hits a nest
// only when no enemy is in range, even when the enemy in range already
// takes lethal damage from someone else this tick.
func TestNoNestShotWhileEnemyInRange(t *testing.T) {
	s := New(Config{Seed: 3})
	n := s.nestByID(2)
	standAtNest(s, n, 5000)
	s.squads[0] = Order{Kind: OrderMove, Point: n.pos}
	s.enemies = []enemy{{id: 1, kind: EnemyNormal, pos: n.pos, hp: 1, maxHP: 1, attack: 1, cooldown: attackInterval}}
	s.nextEnemyID = 1
	s.Step(nil)
	if len(s.enemies) != 0 {
		t.Fatalf("enemy survived: %+v", s.enemies)
	}
	if n.hp != 5000 {
		t.Fatalf("nest hp %d, want 5000: the second adventurer shot the nest", n.hp)
	}
	s.Step(nil)
	for range attackInterval {
		s.Step(nil)
	}
	if n.hp >= 5000 {
		t.Fatalf("nest hp %d: nobody shot the nest once no enemy was in range", n.hp)
	}
}

// TestEscalationsApplyToLaterWindows checks §5.1.7 and §5.1.8: "数が増える"
// adds 15 % per step to the amount of each window decided afterwards, and
// "間隔が縮む" changes the length of the next window decided, not one that
// is already decided.
func TestEscalationsApplyToLaterWindows(t *testing.T) {
	s := New(Config{Seed: 5})
	s.countEsc = 2
	s.tick = s.nextWindow - windowDecideAhead
	first := s.nextWindow
	s.decideWindow()
	// 3000 milli-enemies × 130 % = 3900: 3 now, 900 carried.
	if s.rec.SpawnDecided != 3 || s.carry != 900 {
		t.Fatalf("decided %d carry %d, want 3 and 900", s.rec.SpawnDecided, s.carry)
	}
	if s.nextWindow != first+startWindowTicks {
		t.Fatalf("next window at %d, want %d", s.nextWindow, first+startWindowTicks)
	}
	s.windowLen = startWindowTicks - windowStepTicks
	second := s.nextWindow
	s.tick = second - windowDecideAhead
	s.decideWindow()
	if s.rec.SpawnDecided != 3+4 || s.carry != 800 {
		t.Fatalf("decided %d carry %d, want 7 and 800", s.rec.SpawnDecided, s.carry)
	}
	if s.nextWindow != second+startWindowTicks-windowStepTicks {
		t.Fatalf("next window at %d, want %d", s.nextWindow, second+startWindowTicks-windowStepTicks)
	}
	for _, p := range s.pending {
		if p.tick >= second && p.tick >= s.nextWindow {
			t.Fatalf("spawn at %d outside the shortened window [%d, %d)", p.tick, second, s.nextWindow)
		}
	}
}

// TestEscalationCaps checks that capped escalations are no longer chosen.
func TestEscalationCaps(t *testing.T) {
	s := New(Config{Seed: 8})
	s.tick = 6 * ticksPerMinute
	s.windowLen = minWindowTicks
	s.strongPct = strongMaxPercent
	for i := 0; i < 20; i++ {
		n := &s.nests[i%len(s.nests)]
		n.destroyed = false
		s.destroyNest(n)
	}
	for _, r := range s.rec.Nests {
		if r.Escalation != EscalationCount {
			t.Fatalf("escalation %v above its cap", r.Escalation)
		}
	}
}

// TestCosts checks §4.1 and §5.1.3: recruit starts at 30 and grows 12 %
// compounded per adventurer, upgrade costs stage × 3 per member, an upgrade
// adds half the base values, and a recruit has its squad's job (§4.3).
func TestCosts(t *testing.T) {
	wantRecruit := map[int]int64{2: 30, 3: 33, 4: 37, 5: 42}
	for n, want := range wantRecruit {
		if got := recruitCost(n); got != want {
			t.Errorf("recruitCost(%d) = %d, want %d", n, got, want)
		}
	}
	s := New(Config{Seed: 1})
	s.loot = 1000 * 100
	if got := s.upgradeCost(1); got != 4 {
		t.Errorf("upgrade cost of two at step 1 = %d, want 4", got)
	}
	s.command(0, Command{Type: CmdBuy, Squad: 1, Node: NodeUpgrade})
	if s.loot != (1000-4)*100 {
		t.Errorf("loot after upgrade = %d", s.loot)
	}
	for _, a := range s.advs {
		j := tables.Jobs[a.job]
		if a.stage != 2 || a.maxHP != j.HP*150/100 || a.attack != j.Attack*150/100 || a.hp != a.maxHP {
			t.Errorf("after upgrade: %+v", a)
		}
	}
	if got := s.upgradeCost(1); got != 12 {
		t.Errorf("upgrade cost of two at step 2 = %d, want 12", got)
	}
	s.command(0, Command{Type: CmdBuy, Squad: 2, Node: NodeRecruit})
	if s.loot != (1000-4-30)*100 || len(s.advs) != 3 || s.advs[2].stage != 1 || s.advs[2].pos != s.guild ||
		s.advs[2].squad != 2 || s.advs[2].job.String() != "archer" {
		t.Errorf("after recruit: loot %d, %d adventurers, %+v", s.loot, len(s.advs), s.advs[2])
	}
	// Squad 2 has 1 member out of 3 total, so the half-roster floor (ceil(3/2)=2) scales its step-1 cost from 2 to 4.
	if got := s.upgradeCost(2); got != 4 {
		t.Errorf("upgrade cost of 1-member squad out of 3 = %d, want 4", got)
	}
	s.command(0, Command{Type: CmdBuy, Squad: 1, Node: NodeRecruit})
	// Progressive step 2 (6) + step 2 (6) + step 1 (2) = 14.
	if got := s.upgradeCost(1); got != 14 {
		t.Errorf("upgrade cost after recruit = %d, want 14", got)
	}
	if sp := s.rec.LootSpent[nodeUpgrade]; sp.Loot != 400 || sp.Count != 1 {
		t.Errorf("record: %+v", s.rec.LootSpent)
	}
	if sp := s.rec.LootSpent[nodeRecruit]; sp.Loot != 3000+3300 || sp.Count != 2 {
		t.Errorf("record: %+v", s.rec.LootSpent)
	}
}

// TestCommandCap checks §5.1.11: 30 accepted commands per calendar minute,
// the 31st is discarded and recorded, invalid commands do not count, and a
// new minute starts a new count.
func TestCommandCap(t *testing.T) {
	s := New(Config{Seed: 1})
	var cmds []Command
	cmds = append(cmds, Command{Type: CmdBuy, Squad: 9, Node: NodeUpgrade}) // invalid, not counted
	for i := 0; i < 31; i++ {
		cmds = append(cmds, Command{Type: CmdMove, Squad: 2, Point: &s.guild})
	}
	s.Step(cmds)
	if s.rec.CommandsAccepted != 30 || len(s.rec.Rejected) != 2 {
		t.Fatalf("accepted %d, rejected %+v", s.rec.CommandsAccepted, s.rec.Rejected)
	}
	if r := s.rec.Rejected[1]; r.Reason != RejectCommandCap || r.Index != 31 || r.Tick != 0 {
		t.Fatalf("cap rejection %+v", r)
	}
	if v := s.View(); v.CommandsUsed != 30 {
		t.Fatalf("view shows %d commands used", v.CommandsUsed)
	}
	for s.tick < ticksPerMinute-1 {
		s.Step(nil)
	}
	s.Step([]Command{{Type: CmdMove, Squad: 2, Point: &s.guild}})
	if len(s.rec.Rejected) != 3 {
		t.Fatalf("0:59 still in the first minute: %+v", s.rec.Rejected)
	}
	s.Step([]Command{{Type: CmdMove, Squad: 2, Point: &s.guild}})
	if len(s.rec.Rejected) != 3 || s.rec.CommandsAccepted != 31 {
		t.Fatalf("1:00 starts a new minute: accepted %d, rejected %d", s.rec.CommandsAccepted, len(s.rec.Rejected))
	}
	if v := s.View(); v.CommandsUsed != 1 {
		t.Fatalf("view shows %d commands used in the new minute", v.CommandsUsed)
	}
}

// TestInvalidCommandsChangeNothing checks that invalid commands are
// discarded with a reason and leave the state as it was (Issue #18).
func TestInvalidCommandsChangeNothing(t *testing.T) {
	s := New(Config{Seed: 2})
	s.loot = 3 * 100
	out := Vec{X: MapHalfSize + 1, Y: 0}
	cases := []struct {
		c    Command
		want RejectReason
	}{
		{Command{Type: "dance", Squad: 1}, RejectUnknownType},
		{Command{Type: CmdMove, Squad: 0, Point: &s.guild}, RejectUnknownSquad},
		{Command{Type: CmdRun, Squad: 5, Point: &s.guild}, RejectUnknownSquad},
		{Command{Type: CmdMove, Squad: 1}, RejectMissingPoint},
		{Command{Type: CmdRun, Squad: 1}, RejectMissingPoint},
		{Command{Type: CmdMove, Squad: 1, Point: &out}, RejectOutsideMap},
		{Command{Type: CmdRun, Squad: 1, Point: &out}, RejectOutsideMap},
		{Command{Type: CmdBuy, Squad: 1, Node: NodeRecruit}, RejectNoLoot},
		{Command{Type: CmdBuy, Squad: 1, Node: NodeUpgrade}, RejectNoLoot},
		{Command{Type: CmdBuy, Squad: 2, Node: NodeUpgrade}, RejectEmptySquad},
		{Command{Type: CmdBuy, Squad: 1, Node: "dance"}, RejectUnknownNode},
		{Command{Type: CmdBuy, Squad: 1}, RejectUnknownNode},
		{Command{Type: CmdBuy, Squad: 1, Node: NodeJobChange, Job: "bard"}, RejectUnknownJob},
		{Command{Type: CmdBuy, Squad: 1, Node: NodeJobChange, Job: "mage"}, RejectNoLoot},
		{Command{Type: CmdBuy, Squad: 2, Node: NodeJobChange, Job: "mage"}, RejectNoneToChange},
		{Command{Type: CmdBuy, Squad: 1, Node: NodeRevive}, RejectNoneDowned},
	}
	for i, tc := range cases {
		before := s.View()
		s.command(i, tc.c)
		if after := s.View(); !reflect.DeepEqual(before, after) {
			t.Errorf("%+v changed the state", tc.c)
		}
		if got := s.rec.Rejected[len(s.rec.Rejected)-1].Reason; got != tc.want {
			t.Errorf("%+v rejected as %q, want %q", tc.c, got, tc.want)
		}
	}
	if s.rec.CommandsAccepted != 0 || s.cmdUsed != 0 {
		t.Errorf("invalid commands were counted: %d", s.cmdUsed)
	}

	s.loot = 1 << 40
	for len(s.advs) < int(recruitNode().Limit) {
		s.addAdventurer(1, 0)
	}
	s.command(0, Command{Type: CmdBuy, Squad: 1, Node: NodeRecruit})
	if got := s.rec.Rejected[len(s.rec.Rejected)-1].Reason; got != RejectMaxAdventure {
		t.Errorf("recruit at 40 rejected as %q", got)
	}
}

// TestDownedReturnsAfter20s checks §4.1: a downed adventurer returns at the
// guild with full hit points 20 s after falling.
func TestDownedReturnsAfter20s(t *testing.T) {
	s := New(Config{Seed: 6})
	s.guildHP = 1 << 40
	a := &s.advs[0]
	a.pos = Vec{X: s.guild.X + 500, Y: s.guild.Y}
	s.squads[0] = Order{Kind: OrderMove, Point: a.pos}
	s.advs[1].squad = 2
	s.enemies = []enemy{{id: 1000, pos: a.pos, hp: 1 << 40, maxHP: 1 << 40, attack: 1 << 20}}
	s.pending = nil
	s.Step(nil)
	if !s.advs[0].downed {
		t.Fatal("not downed")
	}
	fell := s.tick - 1
	s.enemies = nil
	for s.tick < fell+reviveTicks {
		s.Step(nil)
		if !s.advs[0].downed {
			t.Fatalf("back at tick %d, want %d", s.tick-1, fell+reviveTicks)
		}
	}
	s.pending = nil
	s.enemies = nil
	s.Step(nil) // tick fell+200
	a = &s.advs[0]
	if a.downed || a.hp != a.maxHP || a.pos != s.guild {
		t.Fatalf("after 20 s: %+v", *a)
	}
}

// TestGuildDestroyedAt15Minutes checks §2 rule 4: a guild that holds is
// destroyed at 9000 ticks and the run ends there.
func TestGuildDestroyedAt15Minutes(t *testing.T) {
	s := New(Config{Seed: 9})
	s.guildHP = 1 << 50
	for !s.Over() {
		s.Step(nil)
	}
	r := s.Result()
	if r.FellTick != RunTicks || !r.Record.DestroyedByTime || r.Won || s.tick != RunTicks {
		t.Fatalf("result %+v at tick %d", r, s.tick)
	}
	s.Step([]Command{{Type: CmdMove, Squad: 1, Point: &s.guild}})
	if len(s.inputs) != 0 {
		t.Fatal("a finished run accepted input")
	}
}

// TestGuildFalls checks §5.1.5: an enemy reaching the guild removes its
// attack × 3, and the run ends on the tick the durability reaches 0.
func TestGuildFalls(t *testing.T) {
	s := New(Config{Seed: 1})
	s.pending = nil
	s.advs[0].squad, s.advs[1].squad = 2, 2
	s.squads[1] = Order{Kind: OrderMove, Point: Vec{X: s.guild.X + 3000, Y: s.guild.Y}}
	for i := range s.advs {
		s.advs[i].pos = s.squads[1].Point
	}
	s.guildHP = 240
	s.enemies = []enemy{
		{id: 1000, nest: 1, pos: s.guild, hp: 200, maxHP: 200, attack: 40},
		{id: 1001, nest: 1, pos: s.guild, hp: 200, maxHP: 200, attack: 40},
	}
	s.Step(nil)
	if !s.over || s.fellTick != 0 || s.guildHP != 0 || s.rec.Arrivals != 2 {
		t.Fatalf("over %v fell %d durability %d arrivals %d", s.over, s.fellTick, s.guildHP, s.rec.Arrivals)
	}
}

// TestViewHidesUnseen checks that the view shows no nest before its
// forecast, markers only within 5 s, and that it is a copy.
func TestViewHidesUnseen(t *testing.T) {
	s := New(Config{Seed: 3})
	s.guildHP = 1 << 40
	for s.tick < 8*ticksPerMinute {
		v := s.View()
		for _, n := range v.Nests {
			if n.OpensAt-v.Tick > nestForecastTicks {
				t.Fatalf("nest %d shown %d ticks before it opens", n.ID, n.OpensAt-v.Tick)
			}
		}
		for _, m := range v.Markers {
			if m.Tick < v.Tick || m.Tick-v.Tick > windowDecideAhead {
				t.Fatalf("marker for tick %d shown at %d", m.Tick, v.Tick)
			}
		}
		if len(s.pending) > 0 && s.pending[len(s.pending)-1].tick-v.Tick > windowDecideAhead {
			for _, m := range v.Markers {
				if m.Tick == s.pending[len(s.pending)-1].tick {
					t.Fatal("a marker beyond 5 s is shown")
				}
			}
		}
		s.Step(nil)
	}
	v := s.View()
	v.Adventurers[0].HP = -1
	v.Squads[0].Order = OrderRun
	if s.advs[0].hp == -1 || s.squads[0].Kind == OrderRun {
		t.Fatal("changing the view changed the run")
	}
}

// TestRunThenFight checks §4.3 and §5.1.2: under a run, adventurers neither
// stop for nor shoot enemies in range; each one fights from where it
// arrives, while those still on the way keep walking without fighting.
func TestRunThenFight(t *testing.T) {
	s := New(Config{Seed: 2})
	s.pending = nil
	p := Vec{X: s.guild.X + 1000, Y: s.guild.Y}
	s.advs[0].pos = Vec{X: s.guild.X + 900, Y: s.guild.Y}
	s.advs[1].pos = s.guild
	s.enemies = []enemy{{id: 1000, pos: Vec{X: s.guild.X + 45, Y: s.guild.Y}, hp: 1 << 30, maxHP: 1 << 30, attack: 1}}
	s.command(0, Command{Type: CmdRun, Squad: 1, Point: &p})
	start := s.advs[1].pos
	s.Step(nil)
	if s.enemies[0].hp != 1<<30 {
		t.Fatal("an adventurer on a run attacked")
	}
	if s.advs[1].pos == start {
		t.Fatal("an adventurer on a run stopped for an enemy in range")
	}
	for i := 0; i < 8; i++ {
		s.pending = nil
		s.Step(nil)
	}
	if !s.advs[0].arrived || s.advs[1].arrived {
		t.Fatalf("arrived: %v %v", s.advs[0].arrived, s.advs[1].arrived)
	}
	// The first adventurer fights at the point; the second is still on its
	// way and does not.
	s.enemies = []enemy{
		{id: 1001, pos: p, hp: 1 << 30, maxHP: 1 << 30, attack: 1},
		{id: 1002, pos: s.advs[1].pos, hp: 1 << 30, maxHP: 1 << 30, attack: 1},
	}
	s.advs[0].cooldown, s.advs[1].cooldown = 0, 0
	s.pending = nil
	s.Step(nil)
	if s.enemies[0].hp == 1<<30 {
		t.Fatal("an adventurer that arrived did not fight")
	}
	if s.enemies[1].hp != 1<<30 {
		t.Fatal("an adventurer still on its way fought")
	}
	// A new order clears the arrival.
	s.command(0, Command{Type: CmdRun, Squad: 1, Point: &s.guild})
	if s.advs[0].arrived {
		t.Fatal("a new order kept the arrival")
	}
}

// TestMoveStaysAtPoint checks §5.1.2: a move walks to the point and stays
// there, and the order does not change on arrival.
func TestMoveStaysAtPoint(t *testing.T) {
	s := New(Config{Seed: 2})
	s.pending = nil
	s.enemies = nil
	p := Vec{X: s.guild.X + 140, Y: s.guild.Y}
	s.command(0, Command{Type: CmdMove, Squad: 1, Point: &p})
	for i := 0; i < 20; i++ {
		s.pending = nil
		s.Step(nil)
	}
	if o := s.squads[0]; o.Kind != OrderMove || o.Point != p || s.advs[0].pos != p {
		t.Fatalf("order %+v, position %v", o, s.advs[0].pos)
	}
}
