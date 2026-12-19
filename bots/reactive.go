package bots

import "github.com/witchcraze/g-iolite/core"

// reactive is the reactive bot (反応型, prototype-spec §6.1), the stand-in
// for a good player. It switches between attacking and defending by the
// simple rules below, which read the forecasts, the map, and its own
// squads, and it reacts late, as a person does.
//
// Squad 1 is the guard: it keeps the starting order to move, with
// fighting, to the guild centre, and is never moved. Squad 2 is the raid
// squad: it is either home (at the guild) or out at one nest. Squads 3
// and 4 stay empty.
//
// Each tick it decides where squad 2 should be:
//
//   - The guild is in danger when the living guards (squad 1) would need
//     more than dangerSeconds to destroy the enemies within threatRadius of
//     the guild centre (their hit points over the guards' summed attack per
//     second), and safe when they would need at most safeSeconds. The gap
//     between the two keeps squad 2 from turning back and forth.
//   - A nest is a target when it is open, squad 2's living members can
//     destroy it within maxRaidSeconds of arriving (its hit points at most
//     their summed attack per second times maxRaidSeconds), and no swarm
//     forecast at it has more than swarmPerRaider enemies per living member
//     of squad 2. Among the targets it picks the one reached and destroyed
//     soonest: walking time from squad 2's living members' centre plus the
//     destroying time, the lower nest id on a tie.
//   - Out at a nest, squad 2 goes home when the guild is in danger, when
//     fewer than half of its members are alive, or when a swarm forecast at
//     its nest becomes too large as above. When its nest is destroyed, it
//     goes straight to the next target if the guild is safe, and home
//     otherwise.
//   - At home, squad 2 goes out to the best target when it has at least
//     minRaiders members, all of them alive, and the guild is safe.
//
// Squad 2 moves without fighting (戦闘なし移動) both ways, to cross the
// enemies walking to the guild; on arrival it fights there, which at a
// nest means attacking the nest when no enemy is in range (§5.1.2).
//
// Mid-bosses (#21) are targets like nests: a mid-boss counts with its hit
// points plus those of its living escorts, and never has swarms forecast.
// A heavy walks its patrol, so while squad 2 is out at one, the bot sends
// the move again when the heavy is more than retargetDist from where squad
// 2 was sent (this resend has no reaction delay; it is the same decision).
//
// The boss (#21) is a target too, and comes before every other target:
// squad 2 picks it whenever it would pick a target at all and could bring
// the boss down before 15:00, that is, when the walk from its living
// members' centre to the boss plus the boss's hit points over their attack
// per second (attack × 10 / interval, as the view shows them) ends by
// 15:00. Otherwise it raids nests and mid-bosses for the score. Out at the
// boss, the same rules as at any target send it home: the guild in danger,
// or fewer than half of its members alive. The boss does not heal, so the
// next sortie picks up where the last one left off. Squad 1 never leaves
// the guild, because without it the guild falls within seconds late in the
// run.
//
// It never changes jobs or buys an instant revival (#22 measures whether
// job changes matter, with bots that use them).
//
// The reaction delay applies to squad 2's moves and to purchases, since a
// person hesitates over both (§6.1 "1〜2秒の遅れを入れる", decided for #20).
// Each delay is reactMinTicks to reactMaxTicks (uniform, drawn from the
// bot's own seeded stream, so 1–2 s as §6.1 asks).
//
//   - Moves: when the decision changes, the command is sent after a delay.
//     If the decision changes again before then, the wait starts over; if
//     it returns to the current order, nothing is sent.
//   - Purchases: the bot wants the cheapest of recruiting into the squad
//     with fewer members (squad 2 on a tie), upgrading squad 2, and
//     upgrading squad 1, in that order on a tie. When it can first afford
//     what it wants, it waits a delay, then buys what it wants at that
//     tick, if it can still afford it: at most one item per delay. If it
//     can no longer afford anything, the wait is dropped.
//
// It never sends a command when the minute's command cap is used up, so it
// stays within the cap; the cap of §5.1.11 is never hit in practice.
//
// All thresholds are 【仮】 and sit in defaultReactive. #19 picked them from
// a coarse comparison over seeds 1–60, which overlap the judgment seeds;
// #20 re-checked them on selection seeds that do not (the selection test
// in selection_test.go, seeds 100001–100200), and the judgment runs on
// seeds 1–2000. They are never tuned to make one run pass.
type reactive struct {
	p   reactiveParams
	rng rng

	// out is the target squad 2 was last ordered to, home when it was
	// ordered home; outPos is where it was sent.
	out    target
	outPos core.Vec
	// pending is a decided change of squad 2's order that waits for the
	// reaction delay.
	pending *pendingMove
	// buyWaiting is set while a purchase waits for the reaction delay,
	// which ends at tick buyAt.
	buyWaiting bool
	buyAt      int32
}

// target is where squad 2 goes: a nest, a mid-boss or the boss (by enemy
// id), or home when both are 0.
type target struct {
	nest  int32
	enemy int32
}

var home = target{}

// reactiveParams are the reactive bot's thresholds (see reactive).
type reactiveParams struct {
	dangerSeconds  int64
	safeSeconds    int64
	maxRaidSeconds int64
}

var defaultReactive = reactiveParams{dangerSeconds: 10, safeSeconds: 5, maxRaidSeconds: 40}

type pendingMove struct {
	tick int32 // the tick the command is sent at
	to   target
}

const (
	raidSquad  int32 = 2
	guardSquad int32 = 1

	threatRadius   = 1500 // 15 s of enemy walking around the guild centre
	swarmPerRaider = 3
	minRaiders     = 2

	reactMinTicks = 1 * core.TicksPerSecond
	reactMaxTicks = 2 * core.TicksPerSecond

	adventurerSpeedPerTick = 14 // prototype-spec §5.1.2, for walking time

	retargetDist = 300 // 3 s: resend the move to a heavy that walked this far
)

func newReactive(_ core.Setup, seed uint64) *reactive {
	return newReactiveWith(defaultReactive, seed)
}

func newReactiveWith(p reactiveParams, seed uint64) *reactive {
	return &reactive{p: p, rng: newRNG(seed)}
}

// delay draws one reaction delay in ticks.
func (r *reactive) delay() int32 {
	return reactMinTicks + r.rng.intn(reactMaxTicks-reactMinTicks+1)
}

func (r *reactive) Act(v *core.View) []core.Command {
	var cmds []core.Command
	if c, ok := r.move(v); ok {
		cmds = append(cmds, c)
	}
	guard, raid := v.Squads[guardSquad-1].Members, v.Squads[raidSquad-1].Members
	to := raidSquad
	if guard < raid {
		to = guardSquad
	}
	left := commandsLeft(v) - int32(len(cmds)) // the move counts against the cap
	if c, ok := r.buy(v, left, []purchase{recruit(v, to), upgrade(v, raidSquad), upgrade(v, guardSquad)}); ok {
		cmds = append(cmds, c)
	}
	return cmds
}

// buy returns the purchase to send now: the cheapest affordable candidate,
// once the reaction delay since it first became affordable has passed.
func (r *reactive) buy(v *core.View, left int32, cands []purchase) (core.Command, bool) {
	c, ok := buyCheapest(v, left, cands)
	if !ok {
		r.buyWaiting = false
		return core.Command{}, false
	}
	if !r.buyWaiting {
		r.buyWaiting, r.buyAt = true, v.Tick+r.delay()
	}
	if v.Tick < r.buyAt {
		return core.Command{}, false
	}
	r.buyWaiting = false
	return c, true
}

// move decides squad 2's order and returns the command to send now, if
// the reaction delay of a change has passed, or at once when the target is
// a heavy that walked away from where squad 2 was sent.
func (r *reactive) move(v *core.View) (core.Command, bool) {
	want := r.decide(v)
	switch {
	case want == r.out:
		r.pending = nil
		if p, ok := targetPos(v, want); ok && want.enemy != 0 && !within(p, r.outPos, retargetDist) && commandsLeft(v) > 0 {
			r.outPos = p
			return core.Command{Type: core.CmdRun, Squad: raidSquad, Point: &p}, true
		}
	case r.pending == nil || r.pending.to != want:
		r.pending = &pendingMove{tick: v.Tick + r.delay(), to: want}
	}
	if r.pending == nil || v.Tick < r.pending.tick || commandsLeft(v) <= 0 {
		return core.Command{}, false
	}
	p, ok := targetPos(v, r.pending.to)
	if !ok {
		// Destroyed while waiting: decide again next tick.
		r.pending = nil
		return core.Command{}, false
	}
	r.out, r.outPos = r.pending.to, p
	r.pending = nil
	return core.Command{Type: core.CmdRun, Squad: raidSquad, Point: &p}, true
}

// targetPos returns where a target is now: the guild for home; false when
// the nest or mid-boss is gone.
func targetPos(v *core.View, t target) (core.Vec, bool) {
	switch {
	case t.nest != 0:
		n, ok := nestByID(v, t.nest)
		return n.Pos, ok
	case t.enemy != 0:
		for i := range v.Enemies {
			if v.Enemies[i].ID == t.enemy {
				return v.Enemies[i].Pos, true
			}
		}
		return core.Vec{}, false
	}
	return v.Guild, true
}

// decide returns the target squad 2 should be at, or home.
func (r *reactive) decide(v *core.View) target {
	alive, members := int32(0), v.Squads[raidSquad-1].Members
	var attack, perSecond, sx, sy int64
	var guard int64
	for i := range v.Adventurers {
		a := &v.Adventurers[i]
		if a.Downed {
			continue
		}
		switch a.Squad {
		case raidSquad:
			alive++
			attack += a.Attack
			perSecond += a.Attack * core.TicksPerSecond / int64(max(a.Interval, 1))
			sx += int64(a.Pos.X)
			sy += int64(a.Pos.Y)
		case guardSquad:
			guard += a.Attack
		}
	}
	// threat is the enemies' hit points near the guild; the guards clear
	// them in threat/guard seconds.
	var threat int64
	for i := range v.Enemies {
		if within(v.Enemies[i].Pos, v.Guild, threatRadius) {
			threat += v.Enemies[i].HP
		}
	}
	danger := threat > guard*r.p.dangerSeconds
	safe := threat <= guard*r.p.safeSeconds

	if r.out != home {
		_, ok := targetPos(v, r.out)
		switch {
		case danger, alive*2 < members:
			return home
		case ok && !r.tooRisky(v, r.out, alive):
			return r.out
		case ok:
			return home // a large swarm is forecast at the nest
		}
		// The target fell: go on to the next one if the guild is safe.
		if !safe || alive == 0 {
			return home
		}
	} else if alive < minRaiders || alive < members || !safe {
		return home
	}
	from := core.Vec{X: int32(sx / int64(alive)), Y: int32(sy / int64(alive))}
	if b, ok := bossTarget(v, from, perSecond); ok {
		return b
	}
	return bestTarget(v, from, alive, attack, r.p.maxRaidSeconds)
}

// bossTarget returns the boss as a target when it is on the map and squad
// 2 could walk to it and bring it down before 15:00.
func bossTarget(v *core.View, from core.Vec, perSecond int64) (target, bool) {
	if v.Boss == nil || !v.Boss.Present || perSecond <= 0 {
		return home, false
	}
	need := dist(from, v.Boss.Pos)/adventurerSpeedPerTick + v.Boss.HP*core.TicksPerSecond/perSecond
	if int64(v.Tick)+need > core.RunTicks {
		return home, false
	}
	for i := range v.Enemies {
		if v.Enemies[i].Kind == core.EnemyBoss {
			return target{enemy: v.Enemies[i].ID}, true
		}
	}
	return home, false
}

// tooRisky reports whether squad 2 should not be at a target: a large
// swarm forecast at a nest. Mid-bosses have no swarms.
func (r *reactive) tooRisky(v *core.View, t target, alive int32) bool {
	if t.nest == 0 {
		return false
	}
	n, ok := nestByID(v, t.nest)
	return !ok || !n.Open || swarmTooLarge(v, t.nest, alive)
}

// bestTarget returns the open nest or mid-boss squad 2 reaches and destroys
// soonest, among those it can destroy within maxRaidSeconds, or home when
// there is none. A mid-boss counts with its living escorts' hit points.
// Ties go to nests, then to the lower id.
func bestTarget(v *core.View, from core.Vec, alive int32, attack, maxRaidSeconds int64) target {
	if attack <= 0 {
		return home
	}
	best, bestTicks := home, int64(0)
	consider := func(t target, pos core.Vec, hp int64) {
		if hp > attack*maxRaidSeconds {
			return
		}
		ticks := dist(from, pos)/adventurerSpeedPerTick + hp*core.TicksPerSecond/attack
		if best == home || ticks < bestTicks {
			best, bestTicks = t, ticks
		}
	}
	for i := range v.Nests {
		n := &v.Nests[i]
		if n.Open && !swarmTooLarge(v, n.ID, alive) {
			consider(target{nest: n.ID}, n.Pos, n.HP)
		}
	}
	for i := range v.Enemies {
		e := &v.Enemies[i]
		if e.Kind != core.EnemyFortress && e.Kind != core.EnemyHeavy {
			continue
		}
		hp := e.HP
		for k := range v.Enemies {
			if v.Enemies[k].Owner == e.ID {
				hp += v.Enemies[k].HP
			}
		}
		consider(target{enemy: e.ID}, e.Pos, hp)
	}
	return best
}

// swarmTooLarge reports whether the swarms forecast at a nest hold more
// than swarmPerRaider enemies per living member of squad 2.
func swarmTooLarge(v *core.View, nest int32, alive int32) bool {
	var n int32
	for i := range v.Markers {
		m := &v.Markers[i]
		if m.Nest == nest && m.Swarm {
			n += m.Count
		}
	}
	return n > alive*swarmPerRaider
}

func nestByID(v *core.View, id int32) (core.NestView, bool) {
	for _, n := range v.Nests {
		if n.ID == id {
			return n, true
		}
	}
	return core.NestView{}, false
}
