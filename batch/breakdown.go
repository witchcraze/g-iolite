package batch

import (
	"fmt"
	"io"
	"text/tabwriter"

	"github.com/witchcraze/g-iolite/bots"
	"github.com/witchcraze/g-iolite/core"
)

// ScoreBreakdown splits a run's score by source (prototype-spec §6.1).
// Kills + Nests + Boss always equals Total and Result.Score.
type ScoreBreakdown struct {
	Kills int64 `json:"kills"`
	Nests int64 `json:"nests"`
	Boss  int64 `json:"boss"`
	Total int64 `json:"total"`
}

// NestBreakdown records one destroyed nest or mid-boss.
type NestBreakdown struct {
	Kind       string `json:"kind"` // "nest" or "mid_boss"
	ID         int32  `json:"id"`
	Tick       int32  `json:"tick"`
	Time       string `json:"time"`
	Escalation string `json:"escalation"`
}

// LootBreakdown splits loot earned and spent (in 1/100 loot) so that
// SpentTotalCenti + RemainingCenti == EarnedTotalCenti and
// RemainingCenti / 100 == RemainingWhole == Result.Loot.
type LootBreakdown struct {
	EarnedTimeCenti  int64            `json:"earned_time_centi"`
	EarnedKillsCenti int64            `json:"earned_kills_centi"`
	EarnedTotalCenti int64            `json:"earned_total_centi"`
	Spent            []core.NodeSpend `json:"spent"`
	SpentTotalCenti  int64            `json:"spent_total_centi"`
	RemainingCenti   int64            `json:"remaining_centi"`
	RemainingWhole   int64            `json:"remaining_whole"`
}

// CommandsBreakdown summarizes accepted commands per calendar minute.
type CommandsBreakdown struct {
	PerMinute     []int32 `json:"per_minute"`
	TotalAccepted int32   `json:"total_accepted"`
	MaxPerMinute  int32   `json:"max_per_minute"`
	CapRejections int32   `json:"cap_rejections"`
}

// Breakdown is the per-run numerical breakdown required by prototype-spec §6.1
// and Issue #22: score by source, destroyed nests/mid-bosses with times, loot
// earned and spent per use, and commands per minute.
type Breakdown struct {
	Bot      bots.Kind         `json:"bot,omitempty"`
	Seed     uint64            `json:"seed"`
	Won      bool              `json:"won"`
	EndTick  int32             `json:"end_tick"`
	EndTime  string            `json:"end_time"`
	Score    ScoreBreakdown    `json:"score"`
	Nests    []NestBreakdown   `json:"nests"`
	Loot     LootBreakdown     `json:"loot"`
	Commands CommandsBreakdown `json:"commands"`
}

// BuildBreakdown computes the breakdown of a completed Run.
func BuildBreakdown(r Run) Breakdown {
	res := r.Result
	rec := res.Record

	score := ScoreBreakdown{
		Kills: res.ScoreKills,
		Nests: res.ScoreNests,
		Boss:  res.ScoreBoss,
		Total: res.ScoreKills + res.ScoreNests + res.ScoreBoss,
	}

	nests := make([]NestBreakdown, 0, len(rec.Nests))
	for _, n := range rec.Nests {
		kind, id := "nest", n.Nest
		if n.MidBoss != 0 {
			kind, id = "mid_boss", n.MidBoss
		}
		nests = append(nests, NestBreakdown{
			Kind:       kind,
			ID:         id,
			Tick:       n.Tick,
			Time:       clock(int64(n.Tick)),
			Escalation: n.Escalation.String(),
		})
	}

	earnedTotal := rec.LootTime + rec.LootKills
	var spentTotal int64
	spent := make([]core.NodeSpend, len(rec.LootSpent))
	copy(spent, rec.LootSpent)
	for _, s := range spent {
		spentTotal += s.Loot
	}
	remainingCenti := earnedTotal - spentTotal

	loot := LootBreakdown{
		EarnedTimeCenti:  rec.LootTime,
		EarnedKillsCenti: rec.LootKills,
		EarnedTotalCenti: earnedTotal,
		Spent:            spent,
		SpentTotalCenti:  spentTotal,
		RemainingCenti:   remainingCenti,
		RemainingWhole:   remainingCenti / 100,
	}

	perMin := make([]int32, len(r.CommandsPerMinute))
	copy(perMin, r.CommandsPerMinute)
	var totalCmds int32
	for _, c := range perMin {
		totalCmds += c
	}

	return Breakdown{
		Bot:     r.Bot,
		Seed:    res.Seed,
		Won:     res.Won,
		EndTick: res.EndTick,
		EndTime: clock(int64(res.EndTick)),
		Score:   score,
		Nests:   nests,
		Loot:    loot,
		Commands: CommandsBreakdown{
			PerMinute:     perMin,
			TotalAccepted: totalCmds,
			MaxPerMinute:  r.MaxCommandsPerMinute,
			CapRejections: r.CapRejections,
		},
	}
}

// BreakdownFromResult builds a Breakdown from a standalone core.Result and its
// input log (for runs without a bot).
func BreakdownFromResult(res core.Result, inputs []core.Command) Breakdown {
	per, capped := commandsPerMinute(inputs, res)
	var maxPer int32
	for _, n := range per {
		maxPer = max(maxPer, n)
	}
	return BuildBreakdown(Run{
		Seed:                 res.Seed,
		CommandsPerMinute:    per,
		MaxCommandsPerMinute: maxPer,
		CapRejections:        capped,
		Result:               res,
	})
}

// WriteBreakdown prints a human-readable breakdown of one run.
func WriteBreakdown(w io.Writer, b Breakdown) error {
	outcome := "loss"
	if b.Won {
		outcome = "win"
	}
	if b.Bot != "" {
		fmt.Fprintf(w, "run: bot=%s seed=%d outcome=%s end=%s (tick %d)\n", b.Bot, b.Seed, outcome, b.EndTime, b.EndTick)
	} else {
		fmt.Fprintf(w, "run: seed=%d outcome=%s end=%s (tick %d)\n", b.Seed, outcome, b.EndTime, b.EndTick)
	}

	fmt.Fprintln(w, "\nscore:")
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	fmt.Fprintf(tw, "  kills\t%d\n", b.Score.Kills)
	fmt.Fprintf(tw, "  nests (incl. mid-bosses)\t%d\n", b.Score.Nests)
	fmt.Fprintf(tw, "  boss\t%d\n", b.Score.Boss)
	fmt.Fprintf(tw, "  total\t%d\n", b.Score.Total)
	if err := tw.Flush(); err != nil {
		return err
	}

	fmt.Fprintf(w, "\nnests & mid-bosses destroyed (%d):\n", len(b.Nests))
	if len(b.Nests) == 0 {
		fmt.Fprintln(w, "  (none)")
	} else {
		tw = tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
		fmt.Fprintln(tw, "  kind\tid\ttime\ttick\tescalation")
		for _, n := range b.Nests {
			fmt.Fprintf(tw, "  %s\t%d\t%s\t%d\t%s\n", n.Kind, n.ID, n.Time, n.Tick, n.Escalation)
		}
		if err := tw.Flush(); err != nil {
			return err
		}
	}

	fmt.Fprintln(w, "\nloot (whole.centi):")
	tw = tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	fmt.Fprintf(tw, "  earned (time)\t%s\n", formatCenti(b.Loot.EarnedTimeCenti))
	fmt.Fprintf(tw, "  earned (kills)\t%s\n", formatCenti(b.Loot.EarnedKillsCenti))
	fmt.Fprintf(tw, "  earned total\t%s\n", formatCenti(b.Loot.EarnedTotalCenti))
	for _, sp := range b.Loot.Spent {
		fmt.Fprintf(tw, "  spent (%s x%d)\t%s\n", sp.Node, sp.Count, formatCenti(sp.Loot))
	}
	fmt.Fprintf(tw, "  spent total\t%s\n", formatCenti(b.Loot.SpentTotalCenti))
	fmt.Fprintf(tw, "  remaining\t%s (whole: %d)\n", formatCenti(b.Loot.RemainingCenti), b.Loot.RemainingWhole)
	if err := tw.Flush(); err != nil {
		return err
	}

	fmt.Fprintf(w, "\ncommands per minute (total=%d, max=%d, cap_rejections=%d):\n",
		b.Commands.TotalAccepted, b.Commands.MaxPerMinute, b.Commands.CapRejections)
	tw = tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	for m, c := range b.Commands.PerMinute {
		fmt.Fprintf(tw, "  min %02d\t%d\n", m, c)
	}
	return tw.Flush()
}

func formatCenti(c int64) string {
	neg := ""
	if c < 0 {
		neg = "-"
		c = -c
	}
	return fmt.Sprintf("%s%d.%02d", neg, c/100, c%100)
}
