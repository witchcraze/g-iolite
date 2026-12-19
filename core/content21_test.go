package core

import (
	"strings"
	"testing"
)

// Tests of the #21 content: the boss, mid-bosses, the job change and
// revival nodes, and the run setup (prototype-spec §5.2).

// TestBossByNests checks §2 rule 4 and §5.2: the eighth destroyed nest,
// mid-bosses counted, forecasts the boss, which appears 30 s later 100 s
// from the guild.
func TestBossByNests(t *testing.T) {
	s := New(Config{Seed: 4})
	s.guildHP = 1 << 50
	for i := 0; i < 7; i++ {
		s.credit(int32(i+1), 0)
	}
	s.Step(nil)
	if s.bossState != bossNone || s.View().Boss != nil {
		t.Fatal("boss forecast after 7 destroyed nests")
	}
	// The eighth is a mid-boss.
	for i := range s.enemies {
		if (s.enemies[i].kind == EnemyFortress || s.enemies[i].kind == EnemyHeavy) && s.enemies[i].owner == 0 {
			s.enemies[i].hp = 1
			s.advs[0].pos, s.advs[0].cooldown = s.enemies[i].pos, 0
			s.squads[0] = Order{Kind: OrderMove, Point: s.enemies[i].pos}
			break
		}
	}
	forecast := int32(-1)
	for s.tick < 2*ticksPerMinute && forecast < 0 {
		s.Step(nil)
		if s.bossState == bossForecast {
			forecast = s.tick - 1
		}
	}
	if forecast < 0 || s.destroyed != 8 || s.rec.Nests[7].MidBoss == 0 {
		t.Fatalf("forecast %d, destroyed %d, records %+v", forecast, s.destroyed, s.rec.Nests)
	}
	v := s.View()
	if v.Boss == nil || v.Boss.Present || v.Boss.AppearsAt != forecast+bossForecastTicks || dist(v.Boss.Pos, s.guild) < bossRadius-2 || dist(v.Boss.Pos, s.guild) > bossRadius {
		t.Fatalf("forecast view %+v", v.Boss)
	}
	for s.tick <= forecast+bossForecastTicks {
		s.Step(nil)
	}
	if v := s.View(); v.Boss == nil || !v.Boss.Present || s.rec.BossAppearTick != forecast+bossForecastTicks {
		t.Fatalf("after 30 s: %+v, appeared at %d", v.Boss, s.rec.BossAppearTick)
	}
}

// TestBossByTime checks that without eight destroyed nests the boss is
// forecast at 9:30 and appears at 10:00, and that it stays where it
// appeared and puts out escorts.
func TestBossByTime(t *testing.T) {
	s := New(Config{Seed: 2})
	s.guildHP = 1 << 50
	for s.tick < bossLatestTick+5*TicksPerSecond {
		s.Step(nil)
	}
	if s.rec.BossForecastTick != bossLatestTick-bossForecastTicks || s.rec.BossAppearTick != bossLatestTick {
		t.Fatalf("forecast %d appear %d", s.rec.BossForecastTick, s.rec.BossAppearTick)
	}
	var boss *enemy
	escorts := 0
	for i := range s.enemies {
		if s.enemies[i].kind == EnemyBoss {
			boss = &s.enemies[i]
		}
	}
	for i := range s.enemies {
		if boss != nil && s.enemies[i].owner == boss.id {
			escorts++
		}
	}
	if boss == nil || boss.pos != s.bossPos || escorts != int(tables.Enemies[EnemyBoss].EscortCount) {
		t.Fatalf("boss %+v, %d escorts", boss, escorts)
	}
}

// TestNoBossSetup checks that a measurement setup without the boss never
// forecasts it.
func TestNoBossSetup(t *testing.T) {
	st := DefaultSetup()
	st.NoBoss = true
	s := New(Config{Seed: 2, Setup: &st})
	s.guildHP = 1 << 50
	for !s.Over() {
		s.Step(nil)
	}
	if s.rec.BossForecastTick != -1 || s.Result().Won {
		t.Fatalf("forecast at %d", s.rec.BossForecastTick)
	}
}

// TestBossKillWins checks §2 rule 4 and §5: killing the boss ends the run
// as a win at that tick, with 2 points per second left.
func TestBossKillWins(t *testing.T) {
	s := New(Config{Seed: 3})
	s.guildHP = 1 << 50
	for s.bossState != bossPresent {
		s.Step(nil)
	}
	kept := s.enemies[:0]
	for _, e := range s.enemies {
		if e.kind == EnemyBoss {
			e.hp = 1
			a := &s.advs[0]
			a.pos, a.cooldown, a.downed, a.hp = e.pos, 0, false, a.maxHP
			s.squads[a.squad-1] = Order{Kind: OrderMove, Point: e.pos}
			kept = append(kept, e)
		}
	}
	s.enemies = kept
	s.pending = nil
	tick := s.tick
	for !s.Over() && s.tick < tick+10 {
		s.Step(nil)
	}
	r := s.Result()
	if !r.Won || r.FellTick != -1 || r.EndTick != tick || r.BossKillTick != tick || !s.Over() {
		t.Fatalf("result %+v", r)
	}
	if want := int64((RunTicks-tick)/TicksPerSecond) * 2; r.ScoreBoss != want || r.Score != r.ScoreKills+r.ScoreNests+want {
		t.Fatalf("boss score %d, want %d; score %d", r.ScoreBoss, want, r.Score)
	}
}

// TestMidBossesPlaced checks §3.1: three mid-bosses on the 70 s ring, at
// least 60 degrees apart, each of one of the two kinds, and that the kinds
// vary between seeds.
func TestMidBossesPlaced(t *testing.T) {
	kinds := map[EnemyKind]bool{}
	for seed := uint64(1); seed <= 20; seed++ {
		s := New(Config{Seed: seed})
		var mids []enemy
		for _, e := range s.enemies {
			if e.kind == EnemyFortress || e.kind == EnemyHeavy {
				mids = append(mids, e)
				kinds[e.kind] = true
			}
		}
		if len(mids) != midBossCount {
			t.Fatalf("seed %d: %d mid-bosses", seed, len(mids))
		}
		for i, m := range mids {
			if d := dist(m.pos, s.guild); d < midBossRadius-2 || d > midBossRadius {
				t.Fatalf("seed %d: mid-boss %d at distance %d", seed, m.id, d)
			}
			for _, o := range mids[:i] {
				if dist(m.pos, o.pos) < midBossRadius*9/10 { // 60 degrees apart: at least the radius
					t.Fatalf("seed %d: mid-bosses %d and %d too close", seed, m.id, o.id)
				}
			}
		}
	}
	if !kinds[EnemyFortress] || !kinds[EnemyHeavy] {
		t.Errorf("kinds over 20 seeds: %v", kinds)
	}
}

// TestMidBossKillCountsAsNest checks §3.1: a mid-boss kill counts as a
// destroyed nest, with its escalation and the mid-boss loot.
func TestMidBossKillCountsAsNest(t *testing.T) {
	s := New(Config{Seed: 5})
	m := &s.enemies[0]
	m.hp = 1
	for i := range s.enemies[1:] {
		s.enemies[i+1].hp = 1 << 40 // escorts out of the way
		s.enemies[i+1].pos = Vec{X: MapHalfSize, Y: MapHalfSize}
		s.enemies[i+1].home = s.enemies[i+1].pos
	}
	s.advs[0].pos, s.advs[0].cooldown = m.pos, 0
	s.squads[0] = Order{Kind: OrderMove, Point: m.pos}
	id := m.id
	loot := s.loot
	esc := s.countEsc + int32(startWindowTicks-s.windowLen)/windowStepTicks
	s.Step(nil)
	if s.destroyed != 1 || len(s.rec.Nests) != 1 || s.rec.Nests[0].MidBoss != id || s.rec.Nests[0].Nest != 0 {
		t.Fatalf("destroyed %d, records %+v", s.destroyed, s.rec.Nests)
	}
	if got := s.loot - loot - lootPerTick; got != tables.Enemies[EnemyFortress].Loot*100 {
		t.Errorf("mid-boss loot %d", got)
	}
	if s.countEsc+int32(startWindowTicks-s.windowLen)/windowStepTicks != esc+1 {
		t.Errorf("no escalation")
	}
}

// TestFortressEscorts checks §3.4: a fortress puts out 3 escorts at once
// and 3 more every 20 s, at most 9 alive, and its escorts stay near it.
func TestFortressEscorts(t *testing.T) {
	s := quiet(t, DefaultSetup())
	i := s.addEnemy(EnemyFortress, 0, Vec{X: s.guild.X + 7000, Y: s.guild.Y})
	f := s.enemies[i]
	count := func() int {
		n := 0
		for _, e := range s.enemies {
			if e.owner == f.id {
				n++
				if !within(e.pos, f.pos, 200) {
					t.Fatalf("escort %d wandered to %v", e.id, e.pos)
				}
			}
		}
		return n
	}
	s.quietStep()
	if n := count(); n != 3 {
		t.Fatalf("%d escorts at once", n)
	}
	for range 200 {
		s.quietStep()
	}
	if n := count(); n != 6 {
		t.Fatalf("%d escorts after 20 s", n)
	}
	for range 2000 {
		s.quietStep()
	}
	if n := count(); n != 9 {
		t.Fatalf("%d escorts after long", n)
	}
}

// TestHeavyPatrolsAndChases checks §3.4: a heavy walks its patrol, chases
// an adventurer that comes near, and gives up beyond its leash.
func TestHeavyPatrolsAndChases(t *testing.T) {
	s := quiet(t, DefaultSetup())
	home := Vec{X: s.guild.X + 7000, Y: s.guild.Y}
	s.addEnemy(EnemyHeavy, 0, home)
	d := tables.Enemies[EnemyHeavy]
	for range 300 {
		s.quietStep()
		if dist(s.enemies[0].pos, home) > int64(d.Patrol)+2 {
			t.Fatalf("patrol left its square: %v", s.enemies[0].pos)
		}
	}
	if s.enemies[0].leg == 0 && s.enemies[0].pos == home {
		t.Fatal("the heavy did not patrol")
	}
	// An adventurer next to it is chased; one far beyond the leash is not.
	a := s.put("warrior", 2, Vec{X: s.enemies[0].pos.X + 250, Y: s.enemies[0].pos.Y}, 1)
	s.squads[1] = Order{Kind: OrderMove, Point: s.advs[a].pos}
	s.advs[a].hp, s.advs[a].maxHP = 1<<40, 1<<40
	for range 30 {
		s.quietStep()
	}
	if !within(s.enemies[0].pos, s.advs[a].pos, int64(d.Range)) {
		t.Fatalf("heavy at %v did not chase the adventurer at %v", s.enemies[0].pos, s.advs[a].pos)
	}
	s.advs[a].pos = Vec{X: home.X + int32(d.Leash) + 500, Y: home.Y}
	s.squads[1] = Order{Kind: OrderMove, Point: s.advs[a].pos}
	for range 300 {
		s.quietStep()
	}
	if dist(s.enemies[0].pos, home) > int64(d.Patrol)+2 {
		t.Fatalf("heavy followed beyond its leash to %v", s.enemies[0].pos)
	}
}

// TestJobChange checks §4.1 and §4.2: a job change costs 20, stops the
// adventurer 3 s, keeps its share of hit points, and the adventurer then
// uses the ability its new job has in the loadout.
func TestJobChange(t *testing.T) {
	st := DefaultSetup()
	st.Abilities = []JobAbility{{Job: "warrior", Ability: "brace"}, {Job: "mage", Ability: "quick_cast"}}
	s := quiet(t, st)
	w := s.put("warrior", 1, s.guild, 3)
	s.advs[w].hp = s.advs[w].maxHP / 2
	s.loot = 100 * 100
	tick := s.tick
	s.quietStep(Command{Type: CmdBuy, Squad: 1, Node: NodeJobChange, Job: "mage"})
	a := &s.advs[w]
	if a.job.String() != "mage" || s.loot != (100-20)*100+lootPerTick {
		t.Fatalf("job %s, loot %d", a.job, s.loot)
	}
	mhp, matk := adventurerStats(a.job, 3)
	if a.maxHP != mhp || a.attack != matk || a.hp != mhp/2 {
		t.Fatalf("after change: hp %d/%d attack %d", a.hp, a.maxHP, a.attack)
	}
	if a.stopUntil != tick+30 {
		t.Fatalf("stopped until %d, want %d", a.stopUntil, tick+30)
	}
	// It does not move or attack while stopped.
	far := Vec{X: s.guild.X + 1000, Y: s.guild.Y}
	s.command(0, Command{Type: CmdMove, Squad: 1, Point: &far})
	for s.tick < tick+30 {
		s.quietStep()
		if s.advs[w].pos != s.guild {
			t.Fatalf("moved while stopped at tick %d", s.tick)
		}
	}
	s.quietStep()
	if s.advs[w].pos == s.guild {
		t.Fatal("did not move after the stop")
	}
	// The new job's ability: quick cast at step 3 shortens the mage's
	// interval by 6 %; brace no longer applies.
	st2 := s.statsOf(&s.advs[w])
	if want := int32(11 * 94 / 100); st2.interval != want || st2.takenPM != 1000 {
		t.Fatalf("interval %d (want %d), taken %d", st2.interval, want, st2.takenPM)
	}
	if v := s.View(); v.Adventurers[0].Interval != 10 {
		t.Fatalf("view interval %d", v.Adventurers[0].Interval)
	}
	// Nobody left to change: the only member already is a mage.
	s.quietStep(Command{Type: CmdBuy, Squad: 1, Node: NodeJobChange, Job: "mage"})
	if r := s.rec.Rejected[len(s.rec.Rejected)-1]; r.Reason != RejectNoneToChange {
		t.Fatalf("rejected as %q", r.Reason)
	}
}

// TestJobChangeToLockedJob checks that a job change to a job the setup has
// not unlocked is rejected.
func TestJobChangeToLockedJob(t *testing.T) {
	s := New(Config{Seed: 1, Setup: func() *Setup { st := FirstPlaySetup(); return &st }()})
	s.loot = 1000 * 100
	s.Step([]Command{{Type: CmdBuy, Squad: 1, Node: NodeJobChange, Job: "mage"}})
	if r := s.rec.Rejected; len(r) != 1 || r[0].Reason != RejectLockedJob || r[0].Node != NodeJobChange {
		t.Fatalf("rejections %+v", r)
	}
}

// TestRevive checks §4.1: an instant revival brings back the squad member
// that fell first, where it fell, with full hit points, for 1.5 × the
// current recruit price, 20 % more per use in the run.
func TestRevive(t *testing.T) {
	s := quiet(t, DefaultSetup())
	p := Vec{X: s.guild.X + 900, Y: s.guild.Y}
	s.squads[1] = Order{Kind: OrderMove, Point: p}
	for i := 0; i < 3; i++ {
		s.put("warrior", 2, p, 1)
	}
	for i, at := range []int32{300, 250, 400} {
		a := &s.advs[i]
		a.downed, a.hp, a.reviveAt = true, 0, at
	}
	if got, want := s.View().ReviveCost, recruitCost(3)*150/100; got != want {
		t.Fatalf("first revival costs %d, want %d", got, want)
	}
	s.loot = 1000 * 100
	s.quietStep(Command{Type: CmdBuy, Squad: 2, Node: NodeRevive})
	if a := s.advs[1]; a.downed || a.hp != a.maxHP || a.pos != p {
		t.Fatalf("revived %+v", a)
	}
	if !s.advs[0].downed || !s.advs[2].downed {
		t.Fatal("revived the wrong one")
	}
	if got, want := s.View().ReviveCost, recruitCost(3)*150/100*1200/1000; got != want {
		t.Fatalf("second revival costs %d, want %d", got, want)
	}
	if got, want := reviveCost(3, 2), recruitCost(3)*150/100*1440/1000; got != want {
		t.Fatalf("third revival costs %d, want %d", got, want)
	}
	s.quietStep(Command{Type: CmdBuy, Squad: 1, Node: NodeRevive})
	if r := s.rec.Rejected[len(s.rec.Rejected)-1]; r.Reason != RejectNoneDowned {
		t.Fatalf("revive in a squad with nobody down rejected as %q", r.Reason)
	}
	if sp := s.rec.LootSpent[nodeRevive]; sp.Count != 1 || sp.Loot != recruitCost(3)*150/100*100 {
		t.Fatalf("record %+v", sp)
	}
}

// TestSetupValidate checks the run setup's checks and that the starting
// party, squad jobs, and abilities come from it.
func TestSetupValidate(t *testing.T) {
	bad := []struct {
		change func(*Setup)
		want   string
	}{
		{func(s *Setup) { s.Unlocked.Jobs = append(s.Unlocked.Jobs, "bard") }, "unknown job"},
		{func(s *Setup) { s.Unlocked.Jobs = append(s.Unlocked.Jobs, "mage") }, "unlocked twice"},
		{func(s *Setup) { s.Unlocked.Abilities = append(s.Unlocked.Abilities, "fly") }, "unknown ability"},
		{func(s *Setup) { s.SquadJobs[2] = "" }, "squad 3"},
		{func(s *Setup) { s.Start = nil }, "starting party"},
		{func(s *Setup) { s.Start = append(s.Start, Member{Squad: 5, Job: "mage"}) }, "squad 5"},
		{func(s *Setup) { s.Abilities = append(s.Abilities, JobAbility{Job: "warrior", Ability: "taunt"}) }, "two abilities"},
		{func(s *Setup) { s.Unlocked.Jobs = []string{"warrior", "archer"} }, "not unlocked"},
		{func(s *Setup) { s.Unlocked.Abilities = []string{"brace"} }, "not unlocked"},
	}
	for _, tt := range bad {
		st := DefaultSetup()
		tt.change(&st)
		if err := st.Validate(); err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("Validate = %v, want %q", err, tt.want)
		}
		if _, err := Run(Config{Seed: 1, Setup: &st}, nil); err == nil {
			t.Errorf("Run accepted a setup with %q", tt.want)
		}
	}
	for _, st := range []Setup{DefaultSetup(), FirstPlaySetup()} {
		if err := st.Validate(); err != nil {
			t.Fatal(err)
		}
	}
	st := DefaultSetup()
	st.Start = []Member{{Squad: 3, Job: "priest"}, {Squad: 4, Job: "mage"}, {Squad: 4, Job: "mage"}}
	s := New(Config{Seed: 1, Setup: &st})
	v := s.View()
	if len(v.Adventurers) != 3 || v.Adventurers[0].Job.String() != "priest" || v.Squads[3].Members != 2 || v.Squads[1].Job.String() != "archer" {
		t.Fatalf("view %+v %+v", v.Adventurers, v.Squads)
	}
}

// TestSplashAndBurstTargetCap checks that splash and kill-burst each hit at
// most their capped number of nearest enemies (prototype-spec §5.2).
func TestSplashAndBurstTargetCap(t *testing.T) {
	// Splash cap: mage + fireball (85%) hits primary + at most splashMaxTargets nearest extras.
	st := withAbility("mage", "fireball")
	s := quiet(t, st)
	s.put("mage", 1, s.guild, 1)
	const bigHP = int64(1 << 30)
	// Place 8 enemies at increasing distance from the primary (x = guild.X + 40).
	for k := range int32(8) {
		s.foe(Vec{X: s.guild.X + 40 + 4*k, Y: s.guild.Y}, bigHP, 0)
	}
	s.quietStep()
	hitExtras := 0
	for k := 1; k < len(s.enemies); k++ {
		if s.enemies[k].hp < bigHP {
			hitExtras++
		}
	}
	if hitExtras != splashMaxTargets {
		t.Fatalf("splash hit %d extra enemies, want %d", hitExtras, splashMaxTargets)
	}
	// Nearest enemies (1..splashMaxTargets) took damage; farther ones did not.
	for k := 1; k <= splashMaxTargets; k++ {
		if s.enemies[k].hp == bigHP {
			t.Errorf("nearest extra enemy %d took no splash damage", k)
		}
	}
	for k := splashMaxTargets + 1; k < len(s.enemies); k++ {
		if s.enemies[k].hp != bigHP {
			t.Errorf("farther enemy %d unexpectedly took splash damage", k)
		}
	}

	// Kill-burst cap: warrior kills one enemy; at most burstMaxTargets nearest bystanders take damage.
	s2 := quiet(t, withAbility("warrior", "burst"))
	s2.put("warrior", 1, s2.guild, 1)
	s2.foe(Vec{X: s2.guild.X + 40, Y: s2.guild.Y}, 90, 0)
	for k := range int32(6) {
		i := s2.addEnemy(EnemyFortress, 0, Vec{X: s2.guild.X + 45 + 5*k, Y: s2.guild.Y})
		e := &s2.enemies[i]
		e.hp, e.maxHP, e.nextEscort = bigHP, bigHP, 1<<30
	}
	s2.quietStep()
	burstHits := 0
	for i := range s2.enemies {
		if s2.enemies[i].hp < bigHP {
			burstHits++
		}
	}
	if burstHits != burstMaxTargets {
		t.Fatalf("kill burst hit %d enemies, want %d", burstHits, burstMaxTargets)
	}

	// Displacement & equal-dist2 tie-break: closer enemies placed later in s.enemies
	// displace farther ones, and equal-dist2 ties keep earlier (lower-ID) enemies.
	// Use stationary fortresses so positions remain exact when the mage fires.
	s3 := quiet(t, withAbility("mage", "fireball"))
	s3.put("mage", 1, s3.guild, 1)
	placeStill := func(p Vec) {
		i := s3.addEnemy(EnemyFortress, 0, p)
		e := &s3.enemies[i]
		e.hp, e.maxHP, e.nextEscort = bigHP, bigHP, 1<<30
	}
	primary := Vec{X: s3.guild.X + 40, Y: s3.guild.Y}
	placeStill(primary) // index 0: primary (closest to mage at guild)
	// Indices 1, 2: farther enemies (dx=+20, +18) placed before closer ones.
	placeStill(Vec{X: primary.X + 20, Y: primary.Y}) // index 1: dist2=400 (should NOT be hit)
	placeStill(Vec{X: primary.X + 18, Y: primary.Y}) // index 2: dist2=324 (should NOT be hit)
	// Indices 3, 4, 5: three equal-dist2 enemies (dist2=100) at (dx=+10), (dy=+10), (dy=-10).
	placeStill(Vec{X: primary.X + 10, Y: primary.Y}) // index 3: dist2=100 (tie winner #1)
	placeStill(Vec{X: primary.X, Y: primary.Y + 10}) // index 4: dist2=100 (tie winner #2)
	placeStill(Vec{X: primary.X, Y: primary.Y - 10}) // index 5: dist2=100 (tie loser, 5th overall)
	// Indices 6, 7: two closest enemies (dist2=25, 16) placed last to test displacement.
	placeStill(Vec{X: primary.X + 5, Y: primary.Y}) // index 6: dist2=25 (displaces farther)
	placeStill(Vec{X: primary.X + 4, Y: primary.Y}) // index 7: dist2=16 (displaces farther)
	s3.quietStep()
	// Expect splashMaxTargets=4 extra hits: indices 7 (16), 6 (25), 3 (100), 4 (100).
	// Indices 1 (400), 2 (324), and 5 (100, later ID) must remain untouched.
	wantHit := map[int]bool{3: true, 4: true, 6: true, 7: true}
	for k := 1; k < len(s3.enemies); k++ {
		gotHit := s3.enemies[k].hp < bigHP
		if gotHit != wantHit[k] {
			t.Errorf("enemy %d hit=%v, want %v (hp=%d)", k, gotHit, wantHit[k], s3.enemies[k].hp)
		}
	}
}
