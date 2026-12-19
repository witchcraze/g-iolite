package content

import (
	"strings"
	"testing"
)

// TestDefaultTablesPass checks the default tables (0002 §5.2): every name
// unique, every reference present, every value in range, and no row a
// strict upgrade of another.
func TestDefaultTablesPass(t *testing.T) {
	if err := Check(Default()); err != nil {
		t.Fatal(err)
	}
}

// clone copies a set deep enough that changing its rows leaves the default
// alone.
func clone(s *Set) *Set {
	c := &Set{
		Jobs:      append([]Job(nil), s.Jobs...),
		Abilities: append([]Ability(nil), s.Abilities...),
		Nodes:     append([]Node(nil), s.Nodes...),
		Enemies:   append([]Enemy(nil), s.Enemies...),
	}
	for i := range c.Jobs {
		c.Jobs[i].Effects = append([]Effect(nil), c.Jobs[i].Effects...)
	}
	for i := range c.Abilities {
		c.Abilities[i].Effects = append([]Effect(nil), c.Abilities[i].Effects...)
	}
	return c
}

// TestCheckFindsProblems breaks the default tables one way at a time and
// expects Check to name the problem.
func TestCheckFindsProblems(t *testing.T) {
	tests := []struct {
		name   string
		change func(s *Set)
		want   string
	}{
		{"repeated job name", func(s *Set) { s.Jobs[1].Name = s.Jobs[0].Name }, "repeated name"},
		{"repeated ability name", func(s *Set) { s.Abilities[1].Name = s.Abilities[0].Name }, "repeated name"},
		{"missing escort kind", func(s *Set) { s.Enemies[s.EnemyIndex("fortress")].EscortKind = "dragon" }, "does not exist"},
		{"escort of a mid-boss", func(s *Set) { s.Enemies[s.EnemyIndex("boss")].EscortKind = "heavy" }, "not a normal enemy"},
		{"job hp out of range", func(s *Set) { s.Jobs[0].HP = 0 }, "hp 0 is outside"},
		{"interval out of range", func(s *Set) { s.Jobs[0].Interval = 0 }, "interval 0 is outside"},
		{"damage taken 100 %", func(s *Set) { s.Abilities[s.AbilityIndex("brace")].Effects[0].Amount = 100 }, "amount 100 is outside"},
		{"unused field", func(s *Set) { s.Abilities[s.AbilityIndex("brace")].Effects[0].Radius = 10 }, "radius 10 is outside"},
		{"aura without tag", func(s *Set) { s.Abilities[s.AbilityIndex("blessing")].Effects[0].Tag = 0 }, "needs a tag"},
		{"unknown effect kind", func(s *Set) { s.Abilities[0].Effects[0].Kind = effectEnd }, "kind"},
		{"ability without effect", func(s *Set) { s.Abilities[0].Effects = nil }, "no effect"},
		{"two damage-against-tag effects", func(s *Set) {
			a := &s.Abilities[s.AbilityIndex("snipe")]
			a.Effects = append(a.Effects, Effect{Kind: EffDamageVsTag, Tag: TagBoss, Amount: 10})
		}, "second damage-against-tag"},
		{"missing node kind", func(s *Set) { s.Nodes = s.Nodes[:3] }, "no node of kind"},
		{"fortress that attacks", func(s *Set) { s.Enemies[s.EnemyIndex("fortress")].Attack = 5 }, "attack must be 0"},
		{"boss that grows", func(s *Set) { s.Enemies[s.EnemyIndex("boss")].Scales = true }, "only normal enemies grow"},
	}
	for _, tt := range tests {
		s := clone(Default())
		tt.change(s)
		err := Check(s)
		if err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%s: Check = %v, want an error containing %q", tt.name, err, tt.want)
		}
	}
}

// TestStrictUpgrades checks the numeric strict-upgrade check of
// prototype-spec §6.3: a row as good as another in every value fails, also
// when it adds an effect; a different condition or tag makes a different
// effect; and lower-is-better values count the right way.
func TestStrictUpgrades(t *testing.T) {
	tests := []struct {
		name   string
		change func(s *Set)
		want   string // "" when nothing is reported
	}{
		{"copy of an ability", func(s *Set) {
			s.Abilities = append(s.Abilities, Ability{Name: "brace2", Effects: s.Abilities[s.AbilityIndex("brace")].Effects})
		}, `ability "brace" is as good as "brace2"`},
		{"stronger ability", func(s *Set) {
			s.Abilities = append(s.Abilities, Ability{Name: "brace2", Effects: []Effect{{Kind: EffDamageTaken, Cond: CondHolding, Amount: 60}}})
		}, `ability "brace2" is as good as "brace"`},
		{"ability with one more effect", func(s *Set) {
			s.Abilities = append(s.Abilities, Ability{Name: "brace2", Effects: []Effect{
				{Kind: EffDamageTaken, Cond: CondHolding, Amount: 50},
				{Kind: EffSpeed, Amount: 10},
			}})
		}, `ability "brace2" is as good as "brace"`},
		{"same effect under another condition", func(s *Set) {
			s.Abilities = append(s.Abilities, Ability{Name: "brace2", Effects: []Effect{{Kind: EffDamageTaken, Cond: CondAtGuild, Amount: 50}}})
		}, ""},
		{"faster but weaker job", func(s *Set) {
			j := s.Jobs[0]
			j.Name, j.Interval, j.Attack = "fencer", j.Interval-1, j.Attack-1
			s.Jobs = append(s.Jobs, j)
		}, ""},
		{"job with a shorter interval", func(s *Set) {
			j := s.Jobs[0]
			j.Name, j.Interval = "fencer", j.Interval-1
			s.Jobs = append(s.Jobs, j)
		}, `job "fencer" is as good as "warrior"`},
		{"cheaper node of the same kind", func(s *Set) {
			s.Nodes[s.NodeIndex("upgrade")].Cost = 1
			n := s.Nodes[s.NodeIndex("upgrade")]
			n.Name, n.Cost = "upgrade2", 2
			s.Nodes = append(s.Nodes, n)
		}, `node "upgrade" is as good as "upgrade2"`},
	}
	for _, tt := range tests {
		s := clone(Default())
		tt.change(s)
		got := strings.Join(StrictUpgrades(s), "\n")
		switch {
		case tt.want == "" && got != "":
			t.Errorf("%s: reported %q", tt.name, got)
		case tt.want != "" && !strings.Contains(got, tt.want):
			t.Errorf("%s: reported %q, want %q", tt.name, got, tt.want)
		}
	}
}
