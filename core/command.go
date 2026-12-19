package core

import "github.com/witchcraze/g-iolite/core/content"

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
	// CmdBuy buys a node of the squad's in-run upgrade tree: squad, node,
	// and for a job change the job (prototype-spec §4.1, docs/architecture
	// 0002 §3.2). The nodes are rows of the node table (core/content).
	CmdBuy CommandType = "buy"
)

// The names of the default nodes, for use in commands.
const (
	NodeRecruit   = "recruit"
	NodeUpgrade   = "upgrade"
	NodeJobChange = "job_change"
	NodeRevive    = "revive"
)

// Command is one entry of the input log. It is the only way anything
// outside the core changes the state. Squads are numbered 1..4. A nest, a
// mid-boss, or the boss is attacked by moving to it.
type Command struct {
	Tick  int32       `json:"tick"`
	Type  CommandType `json:"type"`
	Squad int32       `json:"squad"`
	// Point is the destination of a move or a run.
	Point *Vec `json:"point,omitempty"`
	// Node is the node a buy buys.
	Node string `json:"node,omitempty"`
	// Job is the new job of a job change.
	Job string `json:"job,omitempty"`
}

// RejectReason says why a command was discarded. The strings are part of
// the recorded output; they are never renamed (0002 §3.2).
type RejectReason string

const (
	RejectUnknownType  RejectReason = "unknown_type"
	RejectUnknownSquad RejectReason = "unknown_squad"
	RejectEmptySquad   RejectReason = "empty_squad"
	RejectMissingPoint RejectReason = "missing_point"
	RejectOutsideMap   RejectReason = "outside_map"
	RejectNoLoot       RejectReason = "not_enough_loot"
	RejectMaxAdventure RejectReason = "adventurer_limit"
	RejectUnknownNode  RejectReason = "unknown_node"
	RejectUnknownJob   RejectReason = "unknown_job"
	RejectLockedJob    RejectReason = "job_locked"
	// RejectNoneToChange: no living member of the squad that is not
	// stopped has another job than the one asked for.
	RejectNoneToChange RejectReason = "nobody_to_change"
	// RejectNoneDowned: no member of the squad is downed.
	RejectNoneDowned RejectReason = "nobody_downed"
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
	case CmdMove, CmdRun, CmdBuy:
	default:
		return RejectUnknownType
	}
	if c.Squad < 1 || c.Squad > SquadCount {
		return RejectUnknownSquad
	}
	if c.Type != CmdBuy {
		return pointReason(c.Point)
	}
	node := tables.NodeIndex(c.Node)
	if node < 0 {
		return RejectUnknownNode
	}
	switch tables.Nodes[node].Kind {
	case content.NodeRecruit:
		if len(s.advs) >= int(recruitNode().Limit) {
			return RejectMaxAdventure
		}
	case content.NodeUpgrade:
		if s.squadSize(c.Squad) == 0 {
			return RejectEmptySquad
		}
	case content.NodeJobChange:
		j := tables.JobIndex(c.Job)
		if j < 0 {
			return RejectUnknownJob
		}
		if !s.setup.jobUnlocked[j] {
			return RejectLockedJob
		}
		if s.changeCandidate(c.Squad, JobID(j)) < 0 {
			return RejectNoneToChange
		}
	case content.NodeRevive:
		if s.reviveCandidate(c.Squad) < 0 {
			return RejectNoneDowned
		}
	}
	if s.loot < s.nodeCost(node, c.Squad)*100 {
		return RejectNoLoot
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
		s.rec.Rejected = append(s.rec.Rejected, Rejection{Tick: s.tick, Index: int32(index), Type: c.Type, Node: c.Node, Reason: reason})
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
		s.orderTick[q] = s.tick
		for i := range s.advs {
			if s.advs[i].squad == c.Squad {
				s.advs[i].arrived = false
			}
		}
	case CmdBuy:
		s.buy(tables.NodeIndex(c.Node), c)
	}
	s.event(evCommand, int64(index), int64(c.Squad))
}

// buy applies a validated buy command.
func (s *Sim) buy(node int, c Command) {
	cost := s.nodeCost(node, c.Squad) * 100
	s.loot -= cost
	sp := &s.rec.LootSpent[node]
	sp.Count++
	sp.Loot += cost
	switch tables.Nodes[node].Kind {
	case content.NodeRecruit:
		s.addAdventurer(c.Squad, s.setup.squadJob[c.Squad-1])
	case content.NodeUpgrade:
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
	case content.NodeJobChange:
		job := JobID(tables.JobIndex(c.Job))
		a := &s.advs[s.changeCandidate(c.Squad, job)]
		oldMax := a.maxHP
		a.job = job
		a.maxHP, a.attack = adventurerStats(job, a.stage)
		// Keep the share of hit points; a living adventurer keeps at least 1.
		a.hp = max(a.hp*a.maxHP/oldMax, 1)
		a.stopUntil = s.tick + tables.Nodes[node].StopTicks
		a.cooldown, a.healCD = 0, 0
		s.event(evJobChange, int64(a.id), int64(job))
	case content.NodeRevive:
		a := &s.advs[s.reviveCandidate(c.Squad)]
		a.downed = false
		a.hp = a.maxHP
		a.cooldown, a.healCD = 0, 0
		a.arrived = false
		a.reviveAt = 0
		s.revivals++
		s.event(evRevive, int64(a.id), 1)
	}
}

// nodeCost is a node's price for a squad now, in whole loot.
func (s *Sim) nodeCost(node int, squad int32) int64 {
	n := &tables.Nodes[node]
	switch n.Kind {
	case content.NodeRecruit:
		return recruitCost(len(s.advs))
	case content.NodeUpgrade:
		var c, count int64
		for i := range s.advs {
			if s.advs[i].squad == squad {
				st := int64(s.advs[i].stage)
				c += st * (st + 1) / 2 * n.Cost
				count++
			}
		}
		if count > 0 {
			if minCount := int64((len(s.advs) + 1) / 2); count < minCount {
				c = (c*minCount + count - 1) / count
			}
		}
		return c
	case content.NodeJobChange:
		return n.Cost
	case content.NodeRevive:
		return reviveCost(len(s.advs), s.revivals)
	}
	return 0
}

// changeCandidate returns the index of the squad member a job change to job
// changes: the living member that is not stopped and has another job, with
// the smallest id; -1 when there is none.
func (s *Sim) changeCandidate(squad int32, job JobID) int {
	for i := range s.advs {
		a := &s.advs[i]
		if a.squad == squad && !a.downed && a.job != job && a.stopUntil <= s.tick {
			return i
		}
	}
	return -1
}

// reviveCandidate returns the index of the squad member a revival brings
// back: the downed member that fell first (the earliest return tick), the
// smaller id on a tie; -1 when there is none.
func (s *Sim) reviveCandidate(squad int32) int {
	best := -1
	for i := range s.advs {
		a := &s.advs[i]
		if a.squad == squad && a.downed && (best < 0 || a.reviveAt < s.advs[best].reviveAt) {
			best = i
		}
	}
	return best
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

// upgradeCost is the progressive sum of "stage × (stage + 1) / 2 × Cost" over
// the squad, scaled up to at least half of all adventurers (rounded up) when
// the squad is smaller, in whole loot (prototype-spec §5.1.3).
func (s *Sim) upgradeCost(squad int32) int64 { return s.nodeCost(nodeUpgrade, squad) }
