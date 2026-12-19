package core

import (
	"fmt"
	"testing"
)

// This file checks rule 02 §3 for the content of #21: no job and no
// ability is a strict upgrade of another. For every option there is a
// small fixed situation in which it is the best choice of its kind, ahead
// of every other option. The numeric check of the tables is in
// core/content (StrictUpgrades); these situations play the rules.

// quiet starts a run with the setup and clears the map: no adventurers,
// enemies, nests, mid-bosses, or spawns, and a guild that cannot fall.
func quiet(t *testing.T, st Setup) *Sim {
	t.Helper()
	if err := st.Validate(); err != nil {
		t.Fatal(err)
	}
	s := New(Config{Seed: 1, Setup: &st})
	s.advs, s.enemies, s.pending, s.nests = nil, nil, nil, nil
	s.guildHP = 1 << 50
	return s
}

// quietStep plays one tick with no new spawns and no new nests.
func (s *Sim) quietStep(cmds ...Command) {
	s.pending = nil
	s.nests = nil
	s.Step(cmds)
}

// put adds an adventurer of a job at a position in a squad and returns its
// index.
func (s *Sim) put(job string, squad int32, pos Vec, stage int32) int {
	s.addAdventurer(squad, JobID(tables.JobIndex(job)))
	a := &s.advs[len(s.advs)-1]
	a.pos, a.stage = pos, stage
	a.maxHP, a.attack = adventurerStats(a.job, stage)
	a.hp = a.maxHP
	return len(s.advs) - 1
}

// foe adds a normal enemy with the given hit points and attack.
func (s *Sim) foe(pos Vec, hp, attack int64) int {
	i := s.addEnemy(EnemyNormal, 0, pos)
	e := &s.enemies[i]
	e.hp, e.maxHP, e.attack = hp, hp, attack
	return i
}

// withAbility is the default setup with one job given one ability and every
// other job none.
func withAbility(job, ability string) Setup {
	st := DefaultSetup()
	st.Abilities = []JobAbility{{Job: job, Ability: ability}}
	return st
}

// abilitySituations are the situations of the abilities: each plays a short
// fight with the ability on one job and returns a score, higher is better.
// The key names the ability the situation is built for.
var abilitySituations = map[string]func(t *testing.T, ability string) int64{
	// A warrior stands just behind an archer; an enemy reaches the archer
	// first. The score is minus the number of ticks the archer is hurt.
	"taunt": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("warrior", ab))
		p := s.guild
		s.put("warrior", 1, p, 1)
		ar := s.put("archer", 1, Vec{X: p.X + 10, Y: p.Y}, 1)
		s.squads[0] = Order{Kind: OrderMove, Point: s.advs[ar].pos}
		s.foe(Vec{X: p.X + 40, Y: p.Y}, 1<<40, 50)
		hurt := int64(0)
		for range 50 {
			s.quietStep()
			if s.advs[ar].hp < s.advs[ar].maxHP {
				hurt++
			}
		}
		return -hurt
	},
	// A warrior holds its destination against a hard-hitting enemy. The
	// score is its hit points after 3 s.
	"brace": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("warrior", ab))
		w := s.put("warrior", 1, s.guild, 1)
		s.advs[w].arrived = true
		s.advs[w].hp, s.advs[w].maxHP = 1<<30, 1<<30
		s.foe(Vec{X: s.guild.X + 40, Y: s.guild.Y}, 1<<40, 400)
		for range 30 {
			s.quietStep()
		}
		return s.advs[w].hp
	},
	// A warrior is ordered to move, with fighting, to a point 20 s away.
	// The score is minus the ticks it takes.
	"charge": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("warrior", ab))
		w := s.put("warrior", 2, s.guild, 1)
		p := Vec{X: s.guild.X + 2000, Y: s.guild.Y}
		return -s.ticksToArrive(w, Command{Type: CmdMove, Squad: 2, Point: &p})
	},
	// An archer stands at a nest. The score is the nest's hit points lost
	// in 3 s.
	"snipe": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("archer", ab))
		s.nests = []nest{{id: 1, pos: s.guild, open: true, hp: 1 << 40, maxHP: 1 << 40}}
		s.put("archer", 1, s.guild, 1)
		for range 30 {
			s.pending = nil
			s.Step(nil)
		}
		return 1<<40 - s.nests[0].hp
	},
	// An enemy walks up to an archer from 2 s away. The score is the
	// distance still between them after 2 s.
	"pin": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("archer", ab))
		p := Vec{X: s.guild.X + 1000, Y: s.guild.Y}
		a := s.put("archer", 2, p, 1)
		s.squads[1] = Order{Kind: OrderMove, Point: p}
		s.foe(Vec{X: p.X + 200, Y: p.Y}, 1<<40, 1)
		for range 20 {
			s.quietStep()
		}
		return dist(s.enemies[0].pos, s.advs[a].pos)
	},
	// An archer stands at the guild centre; an enemy waits 2 s away. The
	// score is the damage the archer deals in 3 s.
	"high_ground": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("archer", ab))
		s.put("archer", 1, s.guild, 1)
		i := s.addEnemy(EnemyFortress, 0, Vec{X: s.guild.X + 200, Y: s.guild.Y})
		s.enemies[i].nextEscort = 1 << 30
		for range 30 {
			s.quietStep()
		}
		return s.enemies[0].maxHP - s.enemies[0].hp
	},
	// A mage faces a tight group of sturdy enemies. The score is the damage
	// it deals in 3 s.
	"fireball": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("mage", ab))
		s.put("mage", 1, s.guild, 1)
		for k := range int32(6) {
			s.foe(Vec{X: s.guild.X + 60 + 5*k, Y: s.guild.Y}, 1<<30, 0)
		}
		for range 30 {
			s.quietStep()
		}
		return s.damageDealt(1 << 30)
	},
	// A warrior kills an enemy with one hit; fortresses (which do not
	// move) stand 0.55 s from it. The score is the damage they take.
	"burst": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("warrior", ab))
		s.put("warrior", 1, s.guild, 1)
		s.foe(Vec{X: s.guild.X + 40, Y: s.guild.Y}, 90, 0)
		for _, d := range []int32{-90, -45, 0, 45, 90} {
			i := s.addEnemy(EnemyFortress, 0, polar(Vec{X: s.guild.X + 40, Y: s.guild.Y}, 55, d))
			e := &s.enemies[i]
			e.hp, e.maxHP, e.nextEscort = 1<<30, 1<<30, 1<<30
		}
		s.quietStep()
		return s.damageDealt(1 << 30)
	},
	// An archer at upgrade step 11 shoots a sturdy enemy. The score is the
	// damage it deals in 6 s.
	"quick_cast": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("archer", ab))
		s.put("archer", 1, s.guild, 11)
		s.foe(Vec{X: s.guild.X + 40, Y: s.guild.Y}, 1<<40, 0)
		for range 60 {
			s.quietStep()
		}
		return 1<<40 - s.enemies[0].hp
	},
	// A warrior stands next to a hurt archer, with no enemy around. The
	// score is the archer's hit points after 4 s.
	"heal": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("warrior", ab))
		s.put("warrior", 1, s.guild, 1)
		ar := s.put("archer", 1, s.guild, 1)
		s.advs[ar].hp = 1
		for range 40 {
			s.quietStep()
		}
		return s.advs[ar].hp
	},
	// An archer walks with a warrior that two enemies hit. The score is
	// minus the hit points both lose in 3 s.
	"blessing": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("archer", ab))
		p := Vec{X: s.guild.X + 40, Y: s.guild.Y}
		w := s.put("warrior", 2, p, 1)
		ar := s.put("archer", 2, Vec{X: p.X - 120, Y: p.Y}, 1)
		far := Vec{X: s.guild.X + 3000, Y: s.guild.Y}
		s.command(0, Command{Type: CmdMove, Squad: 2, Point: &far})
		for _, a := range []int{w, ar} {
			s.advs[a].hp, s.advs[a].maxHP = 1<<30, 1<<30
		}
		s.foe(Vec{X: p.X + 40, Y: p.Y}, 1<<40, 300)
		s.foe(Vec{X: p.X + 40, Y: p.Y + 10}, 1<<40, 300)
		for range 30 {
			s.quietStep()
		}
		return s.advs[w].hp + s.advs[ar].hp - 2<<30
	},
	// A warrior runs (moves without fighting) to a point 30 s away. The
	// score is minus the ticks it takes.
	"retreat": func(t *testing.T, ab string) int64 {
		s := quiet(t, withAbility("warrior", ab))
		w := s.put("warrior", 2, s.guild, 1)
		p := Vec{X: s.guild.X + 3000, Y: s.guild.Y}
		return -s.ticksToArrive(w, Command{Type: CmdRun, Squad: 2, Point: &p})
	},
}

// ticksToArrive gives the command and counts the ticks until adventurer i
// reaches the command's point.
func (s *Sim) ticksToArrive(i int, c Command) int64 {
	s.command(0, c)
	for n := int64(1); n < 1000; n++ {
		s.quietStep()
		if s.advs[i].pos == *c.Point {
			return n
		}
	}
	return 1000
}

// damageDealt is the damage the enemies took, each starting at hp; enemies
// that died count their full hit points.
func (s *Sim) damageDealt(hp int64) int64 {
	var d int64
	for i := range s.enemies {
		if s.enemies[i].maxHP == hp {
			d += hp - s.enemies[i].hp
		}
	}
	return d
}

// TestEveryAbilityHasItsSituation plays every ability in every situation
// and checks that each ability is alone at the top of its own situation
// (rule 02 §3, prototype-spec §6.3).
func TestEveryAbilityHasItsSituation(t *testing.T) {
	if len(abilitySituations) != len(tables.Abilities) {
		t.Fatalf("%d situations for %d abilities", len(abilitySituations), len(tables.Abilities))
	}
	for _, own := range tables.Abilities {
		play, ok := abilitySituations[own.Name]
		if !ok {
			t.Errorf("no situation for %q", own.Name)
			continue
		}
		mine := play(t, own.Name)
		for _, other := range tables.Abilities {
			if other.Name == own.Name {
				continue
			}
			if got := play(t, other.Name); got >= mine {
				t.Errorf("%s's situation: %s scores %d, not below %s's %d", own.Name, other.Name, got, own.Name, mine)
			}
		}
	}
}

// jobSituations are the situations of the jobs: each plays a short fight
// with one adventurer of the job (no abilities) and returns a score,
// higher is better.
var jobSituations = map[string]func(t *testing.T, job string) int64{
	// Holding against a hard-hitting enemy: the ticks it stands.
	"warrior": func(t *testing.T, job string) int64 {
		s := quiet(t, noAbilities())
		a := s.put(job, 1, s.guild, 1)
		s.foe(Vec{X: s.guild.X + 40, Y: s.guild.Y}, 1<<40, 400)
		for n := int64(0); n < 300; n++ {
			s.quietStep()
			if s.advs[a].downed {
				return n
			}
		}
		return 300
	},
	// An enemy 1.4 s away that does not come closer: the damage in 3 s.
	"archer": func(t *testing.T, job string) int64 {
		s := quiet(t, noAbilities())
		s.put(job, 1, s.guild, 1)
		i := s.addEnemy(EnemyFortress, 0, Vec{X: s.guild.X + 140, Y: s.guild.Y})
		s.enemies[i].nextEscort = 1 << 30
		for range 30 {
			s.quietStep()
		}
		return s.enemies[0].maxHP - s.enemies[0].hp
	},
	// A tight group of sturdy enemies in reach: the damage in 3 s.
	"mage": func(t *testing.T, job string) int64 {
		s := quiet(t, noAbilities())
		s.put(job, 1, s.guild, 1)
		for k := range int32(6) {
			s.foe(Vec{X: s.guild.X + 40, Y: s.guild.Y + 5*k}, 1<<30, 0)
		}
		for range 30 {
			s.quietStep()
		}
		return s.damageDealt(1 << 30)
	},
	// A hurt warrior next to it, no enemy: the warrior's hit points after
	// 4 s.
	"priest": func(t *testing.T, job string) int64 {
		s := quiet(t, noAbilities())
		s.put(job, 1, s.guild, 1)
		w := s.put("warrior", 1, s.guild, 1)
		s.advs[w].hp = 1
		for range 40 {
			s.quietStep()
		}
		return s.advs[w].hp
	},
}

func noAbilities() Setup {
	st := DefaultSetup()
	st.Abilities = nil
	return st
}

// TestEveryJobHasItsSituation checks that each job is alone at the top of
// its own situation (rule 02 §3).
func TestEveryJobHasItsSituation(t *testing.T) {
	if len(jobSituations) != len(tables.Jobs) {
		t.Fatalf("%d situations for %d jobs", len(jobSituations), len(tables.Jobs))
	}
	for _, own := range tables.Jobs {
		play, ok := jobSituations[own.Name]
		if !ok {
			t.Errorf("no situation for %q", own.Name)
			continue
		}
		mine := play(t, own.Name)
		var scores []string
		for _, other := range tables.Jobs {
			got := play(t, other.Name)
			scores = append(scores, fmt.Sprintf("%s %d", other.Name, got))
			if other.Name != own.Name && got >= mine {
				t.Errorf("%s's situation: %s scores %d, not below %d", own.Name, other.Name, got, mine)
			}
		}
		t.Logf("%s's situation: %v", own.Name, scores)
	}
}
