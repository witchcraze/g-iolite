package bots

import "github.com/witchcraze/g-iolite/core"

// gather is the "always gather" bot (常に集結, prototype-spec §6.1): it
// checks whether holding the guild alone can win.
//
// It never moves anyone. Every squad starts with the order to move, with
// fighting, to the guild centre (§5.1.10), which is what 集結 means, and
// it keeps that order for the whole run.
//
// It spends loot in a fixed order, all in squad 1, where the run starts:
// the next purchase is the cheaper of recruiting into squad 1 and
// upgrading squad 1, and recruiting on a tie. Both costs depend only on
// what was bought before (the recruit cost on the number of adventurers,
// the upgrade cost on squad 1's stages and size, §5.1.3), so this gives
// the same sequence of purchases on every seed: recruit, upgrade, recruit,
// and so on as the prices cross. It buys the next item as soon as the
// loot it holds covers it, at most one item a tick. This is the rule the
// estimate of §5.1.12 used ("増員と強化のうち安いほうを先に買う").
//
// It never changes jobs or buys an instant revival, whatever the setup
// allows: those are decisions, and this bot stands for not deciding. It
// plays the run setup it is given as it is (prototype-spec §7.1 uses the
// reactive bot's loadout for it) and draws no random numbers.
type gather struct{}

func newGather(core.Setup) *gather { return &gather{} }

func (g *gather) Act(v *core.View) []core.Command {
	if c, ok := buyCheapest(v, commandsLeft(v), []purchase{recruit(v, 1), upgrade(v, 1)}); ok {
		return []core.Command{c}
	}
	return nil
}
