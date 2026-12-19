package bots

import (
	"errors"

	"github.com/witchcraze/g-iolite/core"
)

// Bot decides commands from what a player sees.
type Bot interface {
	// Act receives the View at the start of a tick and returns the commands
	// for that same tick, in the order they are to be applied. It may
	// return nil. It must not keep v or anything it points to.
	Act(v *core.View) []core.Command
}

// Kind names a bot.
type Kind string

const (
	KindGather              Kind = "gather"
	KindGatherMix           Kind = "gather_mix"
	KindFixed               Kind = "fixed"
	KindReactive            Kind = "reactive"
	KindReactiveFull        Kind = "reactive_full"
	KindReactiveNoNest      Kind = "reactive_no_nest"
	KindReactiveNoJobChange Kind = "reactive_no_job_change"
)

// Kinds lists the bots of this package in a fixed order.
func Kinds() []Kind {
	return []Kind{
		KindGather,
		KindGatherMix,
		KindFixed,
		KindReactive,
		KindReactiveFull,
		KindReactiveNoNest,
		KindReactiveNoJobChange,
	}
}

// ErrUnknownKind is returned by New for a kind this package does not have.
var ErrUnknownKind = errors.New("bots: unknown bot kind")

// New builds a bot of the given kind for one run from the run setup
// (docs/architecture/0002 §3.1). seed is the bot's own seed, derived
// separately from the run seed, which a bot never receives (rule 02 §1).
func New(kind Kind, setup core.Setup, seed uint64) (Bot, error) {
	switch kind {
	case KindGather:
		return newGather(setup), nil
	case KindGatherMix:
		return newGatherMix(setup), nil
	case KindFixed:
		return NewFixed(setup, DefaultFixedScript()), nil
	case KindReactive:
		return newReactive(setup, seed), nil
	case KindReactiveFull:
		return newReactiveOpts(setup, seed, reactiveOpts{noDelay: true}), nil
	case KindReactiveNoNest:
		return newReactiveOpts(setup, seed, reactiveOpts{noNest: true}), nil
	case KindReactiveNoJobChange:
		return newReactiveOpts(setup, seed, reactiveOpts{noJobChange: true}), nil
	}
	return nil, ErrUnknownKind
}

// buyCheapest returns the command that buys the cheapest of the candidate
// purchases, if it is affordable and left > 0 commands remain this minute.
// ok is false when nothing is bought. Candidates are compared in the order
// given; an earlier one wins a tie.
func buyCheapest(v *core.View, left int32, cands []purchase) (core.Command, bool) {
	best := -1
	for i, c := range cands {
		if c.cost <= 0 {
			continue // not available: the adventurer limit, or an empty squad
		}
		if best < 0 || c.cost < cands[best].cost {
			best = i
		}
	}
	if best < 0 || v.Loot < cands[best].cost || left <= 0 {
		return core.Command{}, false
	}
	return cands[best].cmd, true
}

// purchase is one node of a squad's in-run upgrade tree and its cost in
// whole loot, as the View shows it.
type purchase struct {
	cmd  core.Command
	cost int64
}

func recruit(v *core.View, squad int32) purchase {
	return purchase{cmd: core.Command{Type: core.CmdBuy, Squad: squad, Node: core.NodeRecruit}, cost: v.RecruitCost}
}

// commandsLeft is how many commands the cap still allows this minute.
func commandsLeft(v *core.View) int32 { return v.CommandCap - v.CommandsUsed }

func upgrade(v *core.View, squad int32) purchase {
	return purchase{cmd: core.Command{Type: core.CmdBuy, Squad: squad, Node: core.NodeUpgrade}, cost: v.Squads[squad-1].UpgradeCost}
}

func jobChange(v *core.View, squad int32, job string) purchase {
	return purchase{cmd: core.Command{Type: core.CmdBuy, Squad: squad, Node: core.NodeJobChange, Job: job}, cost: v.JobChangeCost}
}
