package content

import (
	"errors"
	"fmt"
	"slices"
)

// Check reports every problem of a set of tables (0002 §5.2): a repeated
// name, a reference to a name that does not exist, a value out of its
// range, and a row that is a strict upgrade of another row of the same
// table (StrictUpgrades). It only computes, so every CI run makes it.
func Check(s *Set) error {
	var errs []error
	add := func(format string, args ...any) { errs = append(errs, fmt.Errorf(format, args...)) }

	names := func(table string, n int, name func(int) string) {
		seen := make(map[string]bool, n)
		for i := range n {
			nm := name(i)
			if nm == "" {
				add("%s %d: empty name", table, i)
			}
			if seen[nm] {
				add("%s %q: repeated name", table, nm)
			}
			seen[nm] = true
		}
	}
	names("job", len(s.Jobs), func(i int) string { return s.Jobs[i].Name })
	names("ability", len(s.Abilities), func(i int) string { return s.Abilities[i].Name })
	names("node", len(s.Nodes), func(i int) string { return s.Nodes[i].Name })
	names("enemy", len(s.Enemies), func(i int) string { return s.Enemies[i].Name })

	for _, j := range s.Jobs {
		if j.Tag == 0 || j.Tag >= tagEnd {
			add("job %q: tag %d", j.Name, j.Tag)
		}
		rangeCheck(add, "job "+j.Name, "hp", j.HP, 1, 100000)
		rangeCheck(add, "job "+j.Name, "attack", j.Attack, 1, 100000)
		rangeCheck(add, "job "+j.Name, "range", int64(j.Range), 1, 1000)
		rangeCheck(add, "job "+j.Name, "interval", int64(j.Interval), 1, 100)
		checkEffects(add, "job "+j.Name, j.Effects)
	}
	for _, a := range s.Abilities {
		if len(a.Effects) == 0 {
			add("ability %q: no effect", a.Name)
		}
		checkEffects(add, "ability "+a.Name, a.Effects)
	}
	kinds := map[NodeKind]bool{}
	for _, n := range s.Nodes {
		where := "node " + n.Name
		if n.Kind == 0 || n.Kind >= nodeEnd {
			add("%s: kind %d", where, n.Kind)
			continue
		}
		if kinds[n.Kind] {
			add("%s: a second node of kind %d", where, n.Kind)
		}
		kinds[n.Kind] = true
		rangeCheck(add, where, "cost", n.Cost, 1, 10000)
		switch n.Kind {
		case NodeRecruit:
			rangeCheck(add, where, "growth", int64(n.Growth), 0, 100)
			rangeCheck(add, where, "limit", int64(n.Limit), 1, 1000)
			zero(add, where, "stop_ticks", int64(n.StopTicks))
		case NodeRevive:
			rangeCheck(add, where, "growth", int64(n.Growth), 0, 100)
			zero(add, where, "limit", int64(n.Limit))
			zero(add, where, "stop_ticks", int64(n.StopTicks))
		case NodeUpgrade:
			zero(add, where, "growth", int64(n.Growth))
			zero(add, where, "limit", int64(n.Limit))
			zero(add, where, "stop_ticks", int64(n.StopTicks))
		case NodeJobChange:
			zero(add, where, "growth", int64(n.Growth))
			zero(add, where, "limit", int64(n.Limit))
			rangeCheck(add, where, "stop_ticks", int64(n.StopTicks), 0, 600)
		}
	}
	for k := NodeKind(1); k < nodeEnd; k++ {
		if !kinds[k] {
			add("nodes: no node of kind %d", k)
		}
	}
	for _, e := range s.Enemies {
		checkEnemy(add, s, e)
	}
	for _, u := range StrictUpgrades(s) {
		add("%s", u)
	}
	return errors.Join(errs...)
}

func rangeCheck(add func(string, ...any), where, field string, v, lo, hi int64) {
	if v < lo || v > hi {
		add("%s: %s %d is outside %d..%d", where, field, v, lo, hi)
	}
}

func zero(add func(string, ...any), where, field string, v int64) {
	if v != 0 {
		add("%s: %s must be 0, is %d", where, field, v)
	}
}

func checkEffects(add func(string, ...any), where string, effs []Effect) {
	type key struct {
		k EffectKind
		c Condition
		t Tag
	}
	seen := map[key]bool{}
	vsTag := 0
	for i, e := range effs {
		w := fmt.Sprintf("%s effect %d", where, i)
		if e.Kind == 0 || e.Kind >= effectEnd {
			add("%s: kind %d", w, e.Kind)
			continue
		}
		if e.Cond >= condEnd {
			add("%s: condition %d", w, e.Cond)
		}
		if e.Tag >= tagEnd {
			add("%s: tag %d", w, e.Tag)
		}
		k := key{e.Kind, e.Cond, e.Tag}
		if seen[k] {
			add("%s: the same kind, condition and tag twice", w)
		}
		seen[k] = true
		// amount, radius, ticks: the range each kind allows; 0..0 means the
		// field is unused.
		type lim struct{ lo, hi int64 }
		var a, r, t lim
		needTag := false
		switch e.Kind {
		case EffDamageTaken:
			a = lim{1, 90}
		case EffSpeed:
			a = lim{1, 300}
		case EffRange:
			a = lim{1, 1000}
		case EffDamageVsTag:
			a, needTag = lim{1, 1000}, true
			// The core keeps two per adventurer: one from the job and one
			// from the ability.
			if vsTag++; vsTag > 1 {
				add("%s: a second damage-against-tag effect in one row", w)
			}
		case EffSlowOnHit:
			a, t = lim{1, 90}, lim{1, 600}
		case EffSplash:
			a, r = lim{1, 100}, lim{1, 1000}
		case EffKillBurst:
			a, r = lim{1, 1000}, lim{1, 1000}
		case EffQuickCast:
			a = lim{1, 50}
		case EffTaunt:
			r = lim{1, 1000}
		case EffHeal:
			a, r = lim{1, 1000}, lim{1, 1000}
		case EffGuardAura:
			a, r, needTag = lim{1, 90}, lim{1, 1000}, true
		}
		rangeCheck(add, w, "amount", int64(e.Amount), a.lo, a.hi)
		rangeCheck(add, w, "radius", int64(e.Radius), r.lo, r.hi)
		rangeCheck(add, w, "ticks", int64(e.Ticks), t.lo, t.hi)
		if needTag != (e.Tag != 0) {
			add("%s: tag %d (this kind needs a tag: %v)", w, e.Tag, needTag)
		}
	}
}

func checkEnemy(add func(string, ...any), s *Set, e Enemy) {
	where := "enemy " + e.Name
	if e.Role == 0 || e.Role >= roleEnd {
		add("%s: role %d", where, e.Role)
		return
	}
	if e.Tag >= tagEnd {
		add("%s: tag %d", where, e.Tag)
	}
	rangeCheck(add, where, "hp", e.HP, 1, 100000000)
	if e.Role == RoleBoss {
		zero(add, where, "loot", e.Loot) // the boss gives the win, not loot
	} else {
		rangeCheck(add, where, "loot", e.Loot, 1, 1000)
	}
	fights := e.Role != RoleFortress
	if fights {
		rangeCheck(add, where, "attack", e.Attack, 1, 100000)
		rangeCheck(add, where, "range", int64(e.Range), 1, 1000)
		rangeCheck(add, where, "interval", int64(e.Interval), 1, 100)
	} else {
		zero(add, where, "attack", e.Attack)
		zero(add, where, "range", int64(e.Range))
		zero(add, where, "interval", int64(e.Interval))
	}
	walks := e.Role == RoleNormal || e.Role == RoleHeavy
	if walks {
		rangeCheck(add, where, "speed", int64(e.Speed), 1, 100)
	} else {
		zero(add, where, "speed", int64(e.Speed))
	}
	escorts := e.Role == RoleFortress || e.Role == RoleBoss
	if escorts {
		k := s.EnemyIndex(e.EscortKind)
		if k < 0 {
			add("%s: escort kind %q does not exist", where, e.EscortKind)
		} else if s.Enemies[k].Role != RoleNormal {
			add("%s: escort kind %q is not a normal enemy", where, e.EscortKind)
		}
		rangeCheck(add, where, "escort_every", int64(e.EscortEvery), 1, 6000)
		rangeCheck(add, where, "escort_count", int64(e.EscortCount), 1, 50)
		rangeCheck(add, where, "escort_max", int64(e.EscortMax), int64(e.EscortCount), 200)
	} else if e.EscortKind != "" || e.EscortEvery != 0 || e.EscortCount != 0 || e.EscortMax != 0 {
		add("%s: escorts on a role that puts out none", where)
	}
	if e.Role == RoleHeavy {
		rangeCheck(add, where, "patrol", int64(e.Patrol), 1, 3000)
		rangeCheck(add, where, "chase", int64(e.Chase), 1, 3000)
		rangeCheck(add, where, "leash", int64(e.Leash), int64(e.Patrol), 5000)
	} else {
		zero(add, where, "patrol", int64(e.Patrol))
		zero(add, where, "chase", int64(e.Chase))
		if escorts {
			rangeCheck(add, where, "leash", int64(e.Leash), 1, 5000)
		} else {
			zero(add, where, "leash", int64(e.Leash))
		}
	}
	if e.Scales != (e.Role == RoleNormal) {
		add("%s: scales %v (only normal enemies grow with the strength step)", where, e.Scales)
	}
}

// value is one compared number of a row: a key and whether higher is
// better.
type value struct {
	key    string
	v      int64
	higher bool
}

func effectValues(effs []Effect) []value {
	var out []value
	for _, e := range effs {
		k := fmt.Sprintf("effect %d cond %d tag %d", e.Kind, e.Cond, e.Tag)
		out = append(out,
			value{k + " amount", int64(e.Amount), true},
			value{k + " radius", int64(e.Radius), true},
			value{k + " ticks", int64(e.Ticks), true})
	}
	return out
}

func jobValues(j Job) []value {
	return append([]value{
		{"hp", j.HP, true},
		{"attack", j.Attack, true},
		{"range", int64(j.Range), true},
		{"interval", int64(j.Interval), false},
	}, effectValues(j.Effects)...)
}

// nodeValues keys every value by the node's kind, so nodes of different
// kinds never compare.
func nodeValues(n Node) []value {
	k := fmt.Sprintf("node %d", n.Kind)
	return []value{
		{k + " present", 1, true},
		{k + " cost", n.Cost, false},
		{k + " growth", int64(n.Growth), false},
		{k + " limit", int64(n.Limit), true},
		{k + " stop_ticks", int64(n.StopTicks), false},
	}
}

// atLeast reports whether row a is as good as row b in every value of
// either row. A value missing from a row counts as "no effect": 0 for a
// higher-is-better value. A lower-is-better value is always present in
// both rows of the same table (job interval, node cost), so its missing
// case never arises.
func atLeast(a, b []value) bool {
	get := func(vs []value, key string) (value, bool) {
		for _, v := range vs {
			if v.key == key {
				return v, true
			}
		}
		return value{}, false
	}
	keys := make([]string, 0, len(a)+len(b))
	for _, v := range a {
		keys = append(keys, v.key)
	}
	for _, v := range b {
		keys = append(keys, v.key)
	}
	slices.Sort(keys)
	keys = slices.Compact(keys)
	for _, k := range keys {
		va, okA := get(a, k)
		vb, okB := get(b, k)
		higher := va.higher || vb.higher
		if !okA {
			va = value{k, 0, higher}
		}
		if !okB {
			vb = value{k, 0, higher}
		}
		if higher && va.v < vb.v {
			return false
		}
		if !higher && va.v > vb.v {
			return false
		}
	}
	return true
}

// StrictUpgrades lists every pair of rows of the same table where one row
// is as good as the other in every value: a strict upgrade, or a copy
// (prototype-spec §6.3, .agents/rules/02-simulation-core.md §3). Jobs,
// abilities, and nodes are compared; rows of different tables never are.
// A row with an effect the other lacks, and the same or better values
// elsewhere, is reported too. Effects are compared by kind, condition, and
// tag, so the same kind under another condition is a different effect.
func StrictUpgrades(s *Set) []string {
	var out []string
	pairs := func(table string, n int, name func(int) string, vals func(int) []value) {
		for i := range n {
			for j := range n {
				if i != j && atLeast(vals(i), vals(j)) && (i < j || !atLeast(vals(j), vals(i))) {
					out = append(out, fmt.Sprintf("%s %q is as good as %q in every value", table, name(i), name(j)))
				}
			}
		}
	}
	pairs("job", len(s.Jobs), func(i int) string { return s.Jobs[i].Name }, func(i int) []value { return jobValues(s.Jobs[i]) })
	pairs("ability", len(s.Abilities), func(i int) string { return s.Abilities[i].Name },
		func(i int) []value { return effectValues(s.Abilities[i].Effects) })
	pairs("node", len(s.Nodes), func(i int) string { return s.Nodes[i].Name }, func(i int) []value { return nodeValues(s.Nodes[i]) })
	return out
}
