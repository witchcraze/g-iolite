package bots

import (
	"slices"

	"github.com/witchcraze/g-iolite/core"
	"github.com/witchcraze/g-iolite/core/content"
)

// ScriptMove is one timed movement command in a fixed script, naming its
// target by absolute map coordinates (prototype-spec §6.1, §7.2).
type ScriptMove struct {
	Tick  int32            `json:"tick"`
	Squad int32            `json:"squad"`
	Type  core.CommandType `json:"type"`
	Point core.Vec         `json:"point"`
}

// ScriptBuy is one step in a fixed script's purchase sequence.
type ScriptBuy struct {
	Squad int32  `json:"squad"`
	Node  string `json:"node"`
	Job   string `json:"job,omitempty"`
}

// FixedScript is a state-blind program for the fixed-script bot (固定手順,
// prototype-spec §6.1). Moves fire at their exact ticks; buys execute in
// order as loot allows and wrap around when the list ends.
type FixedScript struct {
	Moves []ScriptMove `json:"moves"`
	Buys  []ScriptBuy  `json:"buys"`
}

// DefaultFixedScript returns a baseline state-blind script used when KindFixed
// is constructed via New without a searched script. Batch search (batch.SearchFixed)
// optimizes both the setup and the FixedScript over a training seed range.
func DefaultFixedScript() FixedScript {
	return FixedScript{
		Buys: []ScriptBuy{
			{Squad: 1, Node: core.NodeRecruit},
			{Squad: 1, Node: core.NodeUpgrade},
			{Squad: 2, Node: core.NodeRecruit},
			{Squad: 2, Node: core.NodeUpgrade},
			{Squad: 3, Node: core.NodeRecruit},
			{Squad: 3, Node: core.NodeUpgrade},
			{Squad: 4, Node: core.NodeRecruit},
			{Squad: 4, Node: core.NodeUpgrade},
		},
	}
}

type fixed struct {
	unlockedJobs map[string]core.JobID
	moves        []ScriptMove
	moveIdx      int
	buys         []ScriptBuy
	buyIdx       int
}

// NewFixed builds a fixed-script bot that plays script under setup without
// reading enemies, nests, forecasts, or guild durability.
func NewFixed(setup core.Setup, script FixedScript) Bot {
	tables := content.Default()
	unlocked := make(map[string]core.JobID, len(setup.Unlocked.Jobs))
	for _, name := range setup.Unlocked.Jobs {
		if idx := tables.JobIndex(name); idx >= 0 {
			unlocked[name] = core.JobID(idx)
		}
	}
	moves := slices.Clone(script.Moves)
	slices.SortStableFunc(moves, func(a, b ScriptMove) int {
		if a.Tick < b.Tick {
			return -1
		}
		if a.Tick > b.Tick {
			return 1
		}
		return 0
	})
	return &fixed{
		unlockedJobs: unlocked,
		moves:        moves,
		buys:         slices.Clone(script.Buys),
	}
}

func (f *fixed) Act(v *core.View) []core.Command {
	var cmds []core.Command
	left := commandsLeft(v)

	for f.moveIdx < len(f.moves) && f.moves[f.moveIdx].Tick < v.Tick {
		f.moveIdx++
	}
	for f.moveIdx < len(f.moves) && f.moves[f.moveIdx].Tick == v.Tick {
		m := f.moves[f.moveIdx]
		f.moveIdx++
		if left <= 0 {
			continue
		}
		if m.Squad < 1 || m.Squad > core.SquadCount {
			continue
		}
		if m.Type != core.CmdMove && m.Type != core.CmdRun {
			continue
		}
		if m.Point.X < -core.MapHalfSize || m.Point.X > core.MapHalfSize ||
			m.Point.Y < -core.MapHalfSize || m.Point.Y > core.MapHalfSize {
			continue
		}
		p := m.Point
		cmds = append(cmds, core.Command{Type: m.Type, Squad: m.Squad, Point: &p})
		left--
	}

	if left > 0 && len(f.buys) > 0 {
		for tried := 0; tried < len(f.buys); tried++ {
			step := f.buys[f.buyIdx]
			cmd, status := f.tryBuy(v, step)
			switch status {
			case buyReady:
				cmds = append(cmds, cmd)
				f.buyIdx = (f.buyIdx + 1) % len(f.buys)
				return cmds
			case buyWait:
				return cmds
			case buySkip:
				f.buyIdx = (f.buyIdx + 1) % len(f.buys)
			}
		}
	}
	return cmds
}

type buyStatus uint8

const (
	buyWait buyStatus = iota
	buyReady
	buySkip
)

func (f *fixed) tryBuy(v *core.View, step ScriptBuy) (core.Command, buyStatus) {
	if step.Squad < 1 || step.Squad > core.SquadCount {
		return core.Command{}, buySkip
	}
	switch step.Node {
	case core.NodeRecruit:
		if v.RecruitCost <= 0 {
			return core.Command{}, buySkip
		}
		if v.Loot < v.RecruitCost {
			return core.Command{}, buyWait
		}
		return core.Command{Type: core.CmdBuy, Squad: step.Squad, Node: core.NodeRecruit}, buyReady
	case core.NodeUpgrade:
		cost := v.Squads[step.Squad-1].UpgradeCost
		if cost <= 0 {
			return core.Command{}, buySkip
		}
		if v.Loot < cost {
			return core.Command{}, buyWait
		}
		return core.Command{Type: core.CmdBuy, Squad: step.Squad, Node: core.NodeUpgrade}, buyReady
	case core.NodeJobChange:
		targetJob, ok := f.unlockedJobs[step.Job]
		if !ok || v.Squads[step.Squad-1].Members == 0 {
			return core.Command{}, buySkip
		}
		// Check whether a living, non-stopped member of another job exists so
		// the command is never rejected by the core.
		hasCandidate := false
		for i := range v.Adventurers {
			a := &v.Adventurers[i]
			if a.Squad == step.Squad && !a.Downed && a.Job != targetJob && a.StoppedUntil <= v.Tick {
				hasCandidate = true
				break
			}
		}
		if !hasCandidate {
			return core.Command{}, buySkip
		}
		if v.Loot < v.JobChangeCost {
			return core.Command{}, buyWait
		}
		return core.Command{Type: core.CmdBuy, Squad: step.Squad, Node: core.NodeJobChange, Job: step.Job}, buyReady
	default:
		return core.Command{}, buySkip
	}
}
