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
	KindGather   Kind = "gather"
	KindReactive Kind = "reactive"
)

// Kinds lists the bots of this package in a fixed order.
func Kinds() []Kind { return []Kind{KindGather, KindReactive} }

// Loadout is the run setup a bot is built from: the squads and their first
// jobs, the abilities of each job, and what is unlocked
// (docs/design/prototype-spec.md §6.1, docs/architecture/0002 §3.1). The
// first slice of the simulation has one job, no abilities, and a fixed
// start (§5.1.10), so there is nothing to choose yet and Loadout has no
// fields. When the core gets its run setup (#21), this becomes the core's
// type, and the batch configuration keeps passing it to both.
type Loadout struct{}

// ErrUnknownKind is returned by New for a kind this package does not have.
var ErrUnknownKind = errors.New("bots: unknown bot kind")

// New builds a bot of the given kind for one run. seed is the bot's own
// seed, derived separately from the run seed, which a bot never receives
// (rule 02 §1).
func New(kind Kind, loadout Loadout, seed uint64) (Bot, error) {
	switch kind {
	case KindGather:
		return newGather(loadout), nil
	case KindReactive:
		return newReactive(loadout, seed), nil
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
	return purchase{cmd: core.Command{Type: core.CmdRecruit, Squad: squad}, cost: v.RecruitCost}
}

// commandsLeft is how many commands the cap still allows this minute.
func commandsLeft(v *core.View) int32 { return v.CommandCap - v.CommandsUsed }

func upgrade(v *core.View, squad int32) purchase {
	return purchase{cmd: core.Command{Type: core.CmdUpgrade, Squad: squad}, cost: v.Squads[squad-1].UpgradeCost}
}
