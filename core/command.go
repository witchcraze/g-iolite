package core

// Vec is a map position. 1 unit is the distance an enemy walks in 1/100 of
// a second; the map centre is (0, 0) (prototype-spec §5.1.1).
type Vec struct {
	X int32 `json:"x"`
	Y int32 `json:"y"`
}

// CommandType names a command of the single command interface
// (prototype-spec §5.1.11).
type CommandType string

const (
	CmdAdvance  CommandType = "advance"  // squad, and nest or point
	CmdHold     CommandType = "hold"     // squad, point
	CmdGather   CommandType = "gather"   // squad
	CmdRetreat  CommandType = "retreat"  // squad
	CmdReassign CommandType = "reassign" // squad (from), to, count
	CmdRecruit  CommandType = "recruit"  // squad
	CmdUpgrade  CommandType = "upgrade"  // squad
)

// Command is one entry of the input log. It is the only way anything
// outside the core changes the state. Squads are numbered 1..4 and nests by
// the ids the view shows.
type Command struct {
	Tick  int32       `json:"tick"`
	Type  CommandType `json:"type"`
	Squad int32       `json:"squad"`
	// Nest is the target of an advance; 0 means the advance goes to Point.
	Nest int32 `json:"nest,omitempty"`
	// Point is the target of an advance to a point or of a hold.
	Point *Vec `json:"point,omitempty"`
	// To and Count are the destination squad and the number of adventurers
	// of a reassign.
	To    int32 `json:"to,omitempty"`
	Count int32 `json:"count,omitempty"`
}

// RejectReason says why a command was discarded.
type RejectReason string

const (
	RejectUnknownType  RejectReason = "unknown_type"
	RejectUnknownSquad RejectReason = "unknown_squad"
	RejectEmptySquad   RejectReason = "empty_squad"
	RejectUnknownNest  RejectReason = "unknown_nest"
	RejectNestGone     RejectReason = "nest_destroyed"
	RejectMissingPoint RejectReason = "missing_point"
	RejectOutsideMap   RejectReason = "outside_map"
	RejectBadCount     RejectReason = "bad_count"
	RejectSameSquad    RejectReason = "same_squad"
	RejectNoLoot       RejectReason = "not_enough_loot"
	RejectMaxAdventure RejectReason = "adventurer_limit"
	// RejectCommandCap is the 30-per-minute cap. Unlike the reasons above,
	// it applies only to commands that are otherwise valid.
	RejectCommandCap RejectReason = "command_cap"
)

// OrderKind is a squad's standing order (prototype-spec §4.3).
type OrderKind uint8

const (
	OrderGather  OrderKind = iota // 集結
	OrderHold                     // 確保
	OrderAdvance                  // 前進
	OrderRetreat                  // 後退
)

// String returns the order's name, as in the command types.
func (o OrderKind) String() string {
	switch o {
	case OrderGather:
		return string(CmdGather)
	case OrderHold:
		return string(CmdHold)
	case OrderAdvance:
		return string(CmdAdvance)
	case OrderRetreat:
		return string(CmdRetreat)
	}
	return "unknown"
}

// Order is a squad's standing order. Nest is set for an advance on a nest;
// otherwise Point is the destination of an advance or a hold.
type Order struct {
	Kind  OrderKind
	Point Vec
	Nest  int32
}

func onMap(p Vec) bool {
	return p.X >= -MapHalfSize && p.X <= MapHalfSize && p.Y >= -MapHalfSize && p.Y <= MapHalfSize
}

// validate returns the reason a command cannot be applied now, or "" when
// it can. It never changes state.
func (s *Sim) validate(c Command) RejectReason {
	switch c.Type {
	case CmdAdvance, CmdHold, CmdGather, CmdRetreat, CmdReassign, CmdRecruit, CmdUpgrade:
	default:
		return RejectUnknownType
	}
	if c.Squad < 1 || c.Squad > SquadCount {
		return RejectUnknownSquad
	}
	switch c.Type {
	case CmdAdvance:
		if c.Nest != 0 {
			n := s.nestByID(c.Nest)
			if n == nil {
				return RejectUnknownNest
			}
			if n.destroyed {
				return RejectNestGone
			}
			return ""
		}
		return pointReason(c.Point)
	case CmdHold:
		return pointReason(c.Point)
	case CmdReassign:
		if c.To < 1 || c.To > SquadCount {
			return RejectUnknownSquad
		}
		if c.To == c.Squad {
			return RejectSameSquad
		}
		if c.Count < 1 || int(c.Count) > s.squadSize(c.Squad) {
			return RejectBadCount
		}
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
	case CmdAdvance:
		if c.Nest != 0 {
			s.squads[q] = Order{Kind: OrderAdvance, Nest: c.Nest}
		} else {
			s.squads[q] = Order{Kind: OrderAdvance, Point: *c.Point}
		}
	case CmdHold:
		s.squads[q] = Order{Kind: OrderHold, Point: *c.Point}
	case CmdGather:
		s.squads[q] = Order{Kind: OrderGather}
	case CmdRetreat:
		s.squads[q] = Order{Kind: OrderRetreat}
	case CmdReassign:
		moved := int32(0)
		for i := range s.advs {
			if moved == c.Count {
				break
			}
			if s.advs[i].squad == c.Squad {
				s.advs[i].squad = c.To
				moved++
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
