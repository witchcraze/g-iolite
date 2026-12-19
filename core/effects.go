package core

import "github.com/witchcraze/g-iolite/core/content"

// This file gives the effects of jobs and abilities (core/content) their
// meaning: when each condition holds, and the numbers each effect kind
// changes (docs/architecture/0002 §5.1, prototype-spec §5.2).

// stats are an adventurer's numbers for one phase of a tick, with every
// effect that is on at that moment.
type stats struct {
	speed    int64
	rng      int64
	interval int32
	// takenPM is the damage it takes, per mille, from its own effects;
	// guard auras of others are applied when damage is assigned.
	takenPM    int64
	splashPct  int64
	splashR    int64
	burstPct   int64
	burstR     int64
	slowPct    int32
	slowTicks  int32
	tauntR     int64
	healPct    int64
	healR      int64
	auraPct    int64
	auraR      int64
	auraTag    content.Tag
	vsTag      [2]content.Effect // damage against tags; at most two effects
	vsTagCount int
	quickPct   int64
}

// effectsOf calls f for every effect of the adventurer's job and of the
// ability its job has in the loadout.
func (s *Sim) effectsOf(a *adventurer, f func(e *content.Effect)) {
	j := &tables.Jobs[a.job]
	for i := range j.Effects {
		f(&j.Effects[i])
	}
	if ab := s.setup.abilityOf[a.job]; ab >= 0 {
		effs := tables.Abilities[ab].Effects
		for i := range effs {
			f(&effs[i])
		}
	}
}

// holds reports whether a condition holds for an adventurer now.
func (s *Sim) holds(a *adventurer, c content.Condition) bool {
	o := &s.squads[a.squad-1]
	switch c {
	case content.CondAlways:
		return true
	case content.CondHolding:
		return a.arrived && a.pos == o.Point
	case content.CondAtGuild:
		return within(a.pos, s.guild, atGuildRadius)
	case content.CondOrderStart:
		return s.tick-s.orderTick[a.squad-1] < orderStartTicks
	case content.CondRunning:
		return o.Kind == OrderRun && !a.arrived
	}
	return false
}

// statsOf computes an adventurer's numbers from its job, stage, and the
// effects that are on now.
func (s *Sim) statsOf(a *adventurer) stats {
	j := &tables.Jobs[a.job]
	st := stats{speed: adventurerSpeed, rng: int64(j.Range), takenPM: 1000}
	speedPct := int64(0)
	s.effectsOf(a, func(e *content.Effect) {
		if !s.holds(a, e.Cond) {
			return
		}
		amt := int64(e.Amount)
		switch e.Kind {
		case content.EffDamageTaken:
			st.takenPM = st.takenPM * (100 - amt) / 100
		case content.EffSpeed:
			speedPct += amt
		case content.EffRange:
			st.rng += amt
		case content.EffDamageVsTag:
			if st.vsTagCount < len(st.vsTag) {
				st.vsTag[st.vsTagCount] = *e
				st.vsTagCount++
			}
		case content.EffSlowOnHit:
			st.slowPct = max(st.slowPct, e.Amount)
			st.slowTicks = max(st.slowTicks, e.Ticks)
		case content.EffSplash:
			st.splashPct += amt
			st.splashR = max(st.splashR, int64(e.Radius))
		case content.EffKillBurst:
			st.burstPct += amt
			st.burstR = max(st.burstR, int64(e.Radius))
		case content.EffQuickCast:
			st.quickPct += amt
		case content.EffTaunt:
			st.tauntR = max(st.tauntR, int64(e.Radius))
		case content.EffHeal:
			// Heals do not add up: the largest counts (§5.2.1).
			if amt > st.healPct {
				st.healPct, st.healR = amt, int64(e.Radius)
			}
		case content.EffGuardAura:
			if amt > st.auraPct {
				st.auraPct, st.auraR, st.auraTag = amt, int64(e.Radius), e.Tag
			}
		}
	})
	st.speed = st.speed * (100 + speedPct) / 100
	cut := min(st.quickPct*int64(a.stage-1), quickCastCap)
	st.interval = max(int32(int64(j.Interval)*(100-cut)/100), 1)
	return st
}

// hitDamage is the damage of one hit on a target with the given tags.
func hitDamage(attack int64, st *stats, target content.Tag) int64 {
	pct := int64(100)
	for i := 0; i < st.vsTagCount; i++ {
		if target.Any(st.vsTag[i].Tag) {
			pct += int64(st.vsTag[i].Amount)
		}
	}
	return attack * pct / 100
}

// computeStats fills s.st with every adventurer's numbers now.
func (s *Sim) computeStats() {
	s.st = grow(s.st, len(s.advs))
	auras := false
	for i := range s.advs {
		s.st[i] = s.statsOf(&s.advs[i])
		auras = auras || s.st[i].auraPct > 0
	}
	// Guard auras: the largest aura on each adventurer from the others
	// (§5.2). An aura holder does not cover itself.
	s.takenPM = grow(s.takenPM, len(s.advs))
	for i := range s.advs {
		if !auras {
			s.takenPM[i] = s.st[i].takenPM
			continue
		}
		a := &s.advs[i]
		best := int64(0)
		jt := tables.Jobs[a.job].Tag
		for k := range s.advs {
			o := &s.advs[k]
			if k == i || o.downed || s.st[k].auraPct <= best || !jt.Any(s.st[k].auraTag) || !within(a.pos, o.pos, s.st[k].auraR) {
				continue
			}
			best = s.st[k].auraPct
		}
		s.takenPM[i] = s.st[i].takenPM * (100 - best) / 100
	}
}

// grow returns b resized to n, reusing its storage.
func grow[T any](b []T, n int) []T {
	if cap(b) < n {
		return make([]T, n, n+n/2+8)
	}
	return b[:n]
}
