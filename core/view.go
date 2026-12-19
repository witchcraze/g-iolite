package core

import "github.com/witchcraze/g-iolite/core/content"

// View is what a player can see at the start of a tick. Bots, the screen,
// and agents read the run only through it and the run setup, and change it
// only through commands (prototype-spec §6.1,
// .agents/rules/02-simulation-core.md §1). It is a copy: changing it changes
// nothing in the run.
type View struct {
	Tick  int32 `json:"tick"`
	Stage int32 `json:"stage"` // enemy strength step of the current minute
	// Loot is whole loot; the core keeps 1/100 (prototype-spec §5.1.1).
	Loot            int64        `json:"loot"`
	Guild           Vec          `json:"guild"`
	GuildDurability int64        `json:"guild_durability"`
	Nests           []NestView   `json:"nests"`
	Markers         []MarkerView `json:"markers"`
	// Enemies are every enemy on the map, mid-bosses and the boss included.
	Enemies     []EnemyView           `json:"enemies"`
	Adventurers []AdventurerView      `json:"adventurers"`
	Squads      [SquadCount]SquadView `json:"squads"`
	// Boss is the boss once it is forecast; nil before.
	Boss *BossView `json:"boss,omitempty"`
	// Prices of the upgrade tree in whole loot. RecruitCost is 0 at the
	// adventurer limit; the upgrade price is per squad (SquadView).
	RecruitCost    int64 `json:"recruit_cost"`
	JobChangeCost  int64 `json:"job_change_cost"`
	ReviveCost     int64 `json:"revive_cost"`
	CommandsUsed   int32 `json:"commands_used"` // this calendar minute
	CommandCap     int32 `json:"command_cap"`
	Kills          int32 `json:"kills"`
	NestsDestroyed int32 `json:"nests_destroyed"` // mid-bosses counted
}

// NestView is a nest that is open or forecast. Destroyed nests and nests
// not yet forecast are not shown.
type NestView struct {
	ID    int32 `json:"id"`
	Small bool  `json:"small"`
	Pos   Vec   `json:"pos"`
	Open  bool  `json:"open"`
	// OpensAt is the tick a forecast nest opens (or opened).
	OpensAt int32 `json:"opens_at"`
	HP      int64 `json:"hp"`
	MaxHP   int64 `json:"max_hp"`
}

// MarkerView is a spawn marker: a swarm or a single enemy that appears at a
// nest within five seconds. Whether it detours and its kind are not shown
// (prototype-spec §5.1.7).
type MarkerView struct {
	Tick  int32 `json:"tick"`
	Nest  int32 `json:"nest"`
	Pos   Vec   `json:"pos"`
	Swarm bool  `json:"swarm"`
	Count int32 `json:"count"`
}

// EnemyView is an enemy on the map. Owner is the enemy id of the fortress
// or boss that put out an escort, 0 for others.
type EnemyView struct {
	ID    int32     `json:"id"`
	Kind  EnemyKind `json:"kind"`
	Stage int32     `json:"stage"`
	Pos   Vec       `json:"pos"`
	HP    int64     `json:"hp"`
	MaxHP int64     `json:"max_hp"`
	Owner int32     `json:"owner,omitempty"`
}

// AdventurerView is an adventurer, on the map or downed. Range and
// Interval are its job's, with upgrades and effects that are always on;
// effects that depend on where it stands are not counted.
type AdventurerView struct {
	ID       int32 `json:"id"`
	Job      JobID `json:"job"`
	Squad    int32 `json:"squad"`
	Stage    int32 `json:"stage"`
	Pos      Vec   `json:"pos"`
	HP       int64 `json:"hp"`
	MaxHP    int64 `json:"max_hp"`
	Attack   int64 `json:"attack"`
	Range    int64 `json:"range"`
	Interval int32 `json:"interval"`
	Downed   bool  `json:"downed"`
	// ReviveAt is the tick a downed adventurer returns at the guild.
	ReviveAt int32 `json:"revive_at,omitempty"`
	// StoppedUntil is the tick a job change stops it until, when later
	// than now.
	StoppedUntil int32 `json:"stopped_until,omitempty"`
}

// SquadView is a squad's order, recruit job, size, downed members, and
// upgrade price in whole loot.
type SquadView struct {
	Order       OrderKind `json:"order"`
	Point       Vec       `json:"point"`
	Job         JobID     `json:"job"`
	Members     int32     `json:"members"`
	Downed      int32     `json:"downed"`
	UpgradeCost int64     `json:"upgrade_cost"`
}

// BossView is the boss: forecast until AppearsAt, then on the map (also in
// Enemies) until it falls.
type BossView struct {
	Pos       Vec   `json:"pos"`
	AppearsAt int32 `json:"appears_at"`
	Present   bool  `json:"present"`
	HP        int64 `json:"hp"`
	MaxHP     int64 `json:"max_hp"`
}

// View returns what a player sees now.
func (s *Sim) View() View {
	v := View{
		Tick:            s.tick,
		Stage:           stageAt(s.tick),
		Loot:            s.loot / 100,
		Guild:           s.guild,
		GuildDurability: s.guildHP,
		JobChangeCost:   s.nodeCost(nodeJobChange, 1),
		ReviveCost:      s.nodeCost(nodeRevive, 1),
		CommandCap:      CommandsPerMin,
		Kills:           s.kills,
		NestsDestroyed:  s.destroyed,
	}
	if s.cmdMinute == s.tick/ticksPerMinute {
		v.CommandsUsed = s.cmdUsed
	}
	if len(s.advs) < int(recruitNode().Limit) {
		v.RecruitCost = recruitCost(len(s.advs))
	}
	for i := range s.nests {
		n := &s.nests[i]
		if n.destroyed {
			continue
		}
		v.Nests = append(v.Nests, NestView{ID: n.id, Small: n.small, Pos: n.pos, Open: n.open, OpensAt: n.opensAt, HP: n.hp, MaxHP: n.maxHP})
	}
	for _, sp := range s.pending {
		if sp.tick-s.tick > windowDecideAhead {
			continue
		}
		v.Markers = append(v.Markers, MarkerView{Tick: sp.tick, Nest: sp.nest, Pos: sp.position, Swarm: sp.swarm, Count: int32(len(sp.kinds))})
	}
	for i := range s.enemies {
		e := &s.enemies[i]
		v.Enemies = append(v.Enemies, EnemyView{ID: e.id, Kind: e.kind, Stage: e.stage, Pos: e.pos, HP: e.hp, MaxHP: e.maxHP, Owner: e.owner})
		if e.kind == EnemyBoss {
			v.Boss = &BossView{Pos: e.pos, AppearsAt: s.bossAt, Present: true, HP: e.hp, MaxHP: e.maxHP}
		}
	}
	if s.bossState == bossForecast {
		hp := tables.Enemies[EnemyBoss].HP
		v.Boss = &BossView{Pos: s.bossPos, AppearsAt: s.bossAt, HP: hp, MaxHP: hp}
	}
	for i := range s.advs {
		a := &s.advs[i]
		rng, interval := s.viewRange(a)
		av := AdventurerView{ID: a.id, Job: a.job, Squad: a.squad, Stage: a.stage, Pos: a.pos, HP: a.hp, MaxHP: a.maxHP,
			Attack: a.attack, Range: rng, Interval: interval, Downed: a.downed}
		if a.downed {
			av.ReviveAt = a.reviveAt
		}
		if a.stopUntil > s.tick {
			av.StoppedUntil = a.stopUntil
		}
		v.Adventurers = append(v.Adventurers, av)
	}
	for q := range s.squads {
		o := s.squads[q]
		sv := SquadView{Order: o.Kind, Point: o.Point, Job: s.setup.squadJob[q], UpgradeCost: s.upgradeCost(int32(q + 1))}
		for i := range s.advs {
			if s.advs[i].squad == int32(q+1) {
				sv.Members++
				if s.advs[i].downed {
					sv.Downed++
				}
			}
		}
		v.Squads[q] = sv
	}
	return v
}

// viewRange is the range and attack interval the view shows: the job's,
// with the effects that are always on.
func (s *Sim) viewRange(a *adventurer) (int64, int32) {
	j := &tables.Jobs[a.job]
	rng := int64(j.Range)
	quick := int64(0)
	s.effectsOf(a, func(e *content.Effect) {
		if e.Cond != content.CondAlways {
			return
		}
		switch e.Kind {
		case content.EffRange:
			rng += int64(e.Amount)
		case content.EffQuickCast:
			quick += int64(e.Amount)
		}
	})
	cut := min(quick*int64(a.stage-1), quickCastCap)
	return rng, max(int32(int64(j.Interval)*(100-cut)/100), 1)
}
