package core

// Vec is a map position. 1 unit is the distance an enemy walks in 1/100 of
// a second; the map centre is (0, 0) (prototype-spec §5.1.1).
type Vec struct {
	X int32 `json:"x"`
	Y int32 `json:"y"`
}

// CommandType names a command of the single command interface
// (prototype-spec §4.3, §5.1.11).
type CommandType string

const (
	// CmdMove is the move with fighting: squad, point. The squad stops to
	// fight enemies in range on the way and stays to fight at the point.
	CmdMove CommandType = "move"
	// CmdRun is the move without fighting: squad, point. Each adventurer
	// walks without stopping or shooting until it reaches the point, then
	// behaves as in a move with fighting.
	CmdRun CommandType = "run"
	// CmdRecruit and CmdUpgrade are nodes of the squad's in-run upgrade
	// tree (prototype-spec §4.1).
	CmdRecruit CommandType = "recruit" // squad
	CmdUpgrade CommandType = "upgrade" // squad
)

// Command is one entry of the input log. It is the only way anything
// outside the core changes the state. Squads are numbered 1..4. A nest is
// attacked by moving to its centre.
type Command struct {
	Tick  int32       `json:"tick"`
	Type  CommandType `json:"type"`
	Squad int32       `json:"squad"`
	// Point is the destination of a move or a run.
	Point *Vec `json:"point,omitempty"`
}

// RejectReason says why a command was discarded.
type RejectReason string

const (
	RejectUnknownType  RejectReason = "unknown_type"
	RejectUnknownSquad RejectReason = "unknown_squad"
	RejectEmptySquad   RejectReason = "empty_squad"
	RejectMissingPoint RejectReason = "missing_point"
	RejectOutsideMap   RejectReason = "outside_map"
	RejectNoLoot       RejectReason = "not_enough_loot"
	RejectMaxAdventure RejectReason = "adventurer_limit"
	// RejectCommandCap is the 30-per-minute cap. Unlike the reasons above,
	// it applies only to commands that are otherwise valid.
	RejectCommandCap RejectReason = "command_cap"
)

// OrderKind is a squad's standing order (prototype-spec §4.3).
type OrderKind uint8

const (
	OrderMove OrderKind = iota // 戦闘あり移動
	OrderRun                   // 戦闘なし移動
)

// String returns the order's name, as in the command types.
func (o OrderKind) String() string {
	switch o {
	case OrderMove:
		return string(CmdMove)
	case OrderRun:
		return string(CmdRun)
	}
	return "unknown"
}

// MarshalText writes the order by name.
func (o OrderKind) MarshalText() ([]byte, error) { return []byte(o.String()), nil }

// Order is a squad's standing order: how to move and where.
type Order struct {
	Kind  OrderKind
	Point Vec
}

func onMap(p Vec) bool {
	return p.X >= -MapHalfSize && p.X <= MapHalfSize && p.Y >= -MapHalfSize && p.Y <= MapHalfSize
}

// validate returns the reason a command cannot be applied now, or "" when
// it can. It never changes state.
func (s *Sim) validate(c Command) RejectReason {
	switch c.Type {
	case CmdMove, CmdRun, CmdRecruit, CmdUpgrade:
	default:
		return RejectUnknownType
	}
	if c.Squad < 1 || c.Squad > SquadCount {
		return RejectUnknownSquad
	}
	switch c.Type {
	case CmdMove, CmdRun:
		return pointReason(c.Point)
	case CmdRecruit:
		if len(s.advs) >= maxAdventurers {
			return RejectMaxAdventure
		}
		if s.loot < recruitCost(len(s.advs))*100 {
			return RejectNoLoot
		}
	case CmdUpgrade:
		if s.squadSize(c.Squad) == 0 {
			return RejectEmptySquad
		}
		if s.loot < s.upgradeCost(c.Squad)*100 {
			return RejectNoLoot
		}
	}
	return ""
}

func pointReason(p *Vec) RejectReason {
	if p == nil {
		return RejectMissingPoint
	}
	if !onMap(*p) {
		return RejectOutsideMap
	}
	return ""
}

// command applies one command of this tick, or records why it was
// discarded (prototype-spec §5.1.11).
func (s *Sim) command(index int, c Command) {
	reason := s.validate(c)
	minute := s.tick / ticksPerMinute
	if reason == "" {
		if minute != s.cmdMinute {
			s.cmdMinute, s.cmdUsed = minute, 0
		}
		if s.cmdUsed >= CommandsPerMin {
			reason = RejectCommandCap
		}
	}
	if reason != "" {
		s.rec.Rejected = append(s.rec.Rejected, Rejection{Tick: s.tick, Index: int32(index), Type: c.Type, Reason: reason})
		s.hashString(string(reason))
		s.event(evReject, int64(index))
		return
	}
	s.cmdUsed++
	s.rec.CommandsAccepted++
	q := c.Squad - 1
	switch c.Type {
	case CmdMove, CmdRun:
		kind := OrderMove
		if c.Type == CmdRun {
			kind = OrderRun
		}
		s.squads[q] = Order{Kind: kind, Point: *c.Point}
		for i := range s.advs {
			if s.advs[i].squad == c.Squad {
				s.advs[i].arrived = false
			}
		}
	case CmdRecruit:
		cost := recruitCost(len(s.advs)) * 100
		s.loot -= cost
		s.rec.LootSpentRecruit += cost
		s.addAdventurer(c.Squad)
	case CmdUpgrade:
		cost := s.upgradeCost(c.Squad) * 100
		s.loot -= cost
		s.rec.LootSpentUpgrade += cost
		for i := range s.advs {
			a := &s.advs[i]
			if a.squad != c.Squad {
				continue
			}
			oldHP := a.maxHP
			a.stage++
			a.maxHP, a.attack = adventurerStats(a.job, a.stage)
			if !a.downed {
				a.hp += a.maxHP - oldHP
			}
		}
	}
	s.event(evCommand, int64(index), int64(c.Squad))
}

func (s *Sim) squadSize(squad int32) int {
	n := 0
	for i := range s.advs {
		if s.advs[i].squad == squad {
			n++
		}
	}
	return n
}

// upgradeCost is the sum of "stage × 3" over the squad, in whole loot
// (prototype-spec §5.1.3).
func (s *Sim) upgradeCost(squad int32) int64 {
	var c int64
	for i := range s.advs {
		if s.advs[i].squad == squad {
			c += int64(s.advs[i].stage) * upgradeCostPerStage
		}
	}
	return c
}
