package core

// View is what a player can see at the start of a tick. Bots, the screen,
// and agents read the run only through it, and change it only through
// commands (prototype-spec §6.1, .agents/rules/02-simulation-core.md §1).
// It is a copy: changing it changes nothing in the run.
type View struct {
	Tick  int32 `json:"tick"`
	Stage int32 `json:"stage"` // enemy strength step of the current minute
	// Loot is whole loot; the core keeps 1/100 (prototype-spec §5.1.1).
	Loot            int64                 `json:"loot"`
	Guild           Vec                   `json:"guild"`
	GuildDurability int64                 `json:"guild_durability"`
	Nests           []NestView            `json:"nests"`
	Markers         []MarkerView          `json:"markers"`
	Enemies         []EnemyView           `json:"enemies"`
	Adventurers     []AdventurerView      `json:"adventurers"`
	Squads          [SquadCount]SquadView `json:"squads"`
	RecruitCost     int64                 `json:"recruit_cost"`  // whole loot; 0 at the 40-adventurer limit
	CommandsUsed    int32                 `json:"commands_used"` // this calendar minute
	CommandCap      int32                 `json:"command_cap"`
	Kills           int32                 `json:"kills"`
	NestsDestroyed  int32                 `json:"nests_destroyed"`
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

// EnemyView is an enemy on the map.
type EnemyView struct {
	ID    int32     `json:"id"`
	Kind  EnemyKind `json:"kind"`
	Stage int32     `json:"stage"`
	Pos   Vec       `json:"pos"`
	HP    int64     `json:"hp"`
	MaxHP int64     `json:"max_hp"`
}

// AdventurerView is an adventurer, on the map or downed.
type AdventurerView struct {
	ID     int32 `json:"id"`
	Job    JobID `json:"job"`
	Squad  int32 `json:"squad"`
	Stage  int32 `json:"stage"`
	Pos    Vec   `json:"pos"`
	HP     int64 `json:"hp"`
	MaxHP  int64 `json:"max_hp"`
	Attack int64 `json:"attack"`
	Downed bool  `json:"downed"`
	// ReviveAt is the tick a downed adventurer returns at the guild.
	ReviveAt int32 `json:"revive_at,omitempty"`
}

// SquadView is a squad's order, size, and upgrade cost in whole loot.
type SquadView struct {
	Order       OrderKind `json:"order"`
	Point       Vec       `json:"point"`
	Nest        int32     `json:"nest,omitempty"`
	Members     int32     `json:"members"`
	UpgradeCost int64     `json:"upgrade_cost"`
}

// View returns what a player sees now.
func (s *Sim) View() View {
	v := View{
		Tick:            s.tick,
		Stage:           stageAt(s.tick),
		Loot:            s.loot / 100,
		Guild:           s.guild,
		GuildDurability: s.guildHP,
		CommandCap:      CommandsPerMin,
		Kills:           s.kills,
		NestsDestroyed:  s.destroyed,
	}
	if s.cmdMinute == s.tick/ticksPerMinute {
		v.CommandsUsed = s.cmdUsed
	}
	if len(s.advs) < maxAdventurers {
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
		v.Enemies = append(v.Enemies, EnemyView{ID: e.id, Kind: e.kind, Stage: e.stage, Pos: e.pos, HP: e.hp, MaxHP: e.maxHP})
	}
	for i := range s.advs {
		a := &s.advs[i]
		av := AdventurerView{ID: a.id, Job: a.job, Squad: a.squad, Stage: a.stage, Pos: a.pos, HP: a.hp, MaxHP: a.maxHP, Attack: a.attack, Downed: a.downed}
		if a.downed {
			av.ReviveAt = a.reviveAt
		}
		v.Adventurers = append(v.Adventurers, av)
	}
	for q := range s.squads {
		o := s.squads[q]
		v.Squads[q] = SquadView{Order: o.Kind, Point: o.Point, Nest: o.Nest, Members: int32(s.squadSize(int32(q + 1))), UpgradeCost: s.upgradeCost(int32(q + 1))}
	}
	return v
}
