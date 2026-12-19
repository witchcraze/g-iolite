package batch

import (
	"errors"
	"fmt"
	"io"
	"text/tabwriter"

	"github.com/witchcraze/g-iolite/bots"
	"github.com/witchcraze/g-iolite/core"
)

// Thresholds of the first two stage 1 conditions (prototype-spec §7.2).
const (
	defendFallMin   = 11 * 60 * core.TicksPerSecond // median fall at or after 11:00
	defendFallMax   = 13 * 60 * core.TicksPerSecond // and at or before 13:00
	defendLongTick  = 14 * 60 * core.TicksPerSecond // "past 14 minutes": the guild stands at this tick
	defendLongPct   = 10                            // fewer than this % of seeds hold past 14:00
	gapRatioPct     = 115                           // reactive median ≥ 1.15 × always-gather median
	cmdPerMinuteMax = 15                            // commands per minute, at most (§7.2 手数, #22)
)

// Judgment is the first judgment (#20) of a batch of the always-gather and
// reactive bots over the same seeds. The measurement definitions are the
// ones proposed in #20; the owner confirms them in prototype-spec §7.
type Judgment struct {
	Seeds int `json:"seeds"`

	// Defending alone loses: the always-gather bot's fall tick, with a run
	// that reaches the 15-minute limit counted at the limit.
	GatherFell Dist `json:"gather_fell"`
	// GatherLong counts always-gather runs whose guild still stands at
	// 14:00 (falls after it, or at the limit).
	GatherLong   int  `json:"gather_long"`
	DefendMedian bool `json:"defend_median_pass"`
	DefendLong   bool `json:"defend_long_pass"`

	// Decision gap, against always gather only (#22 adds the fixed-script
	// bot): the median scores, the larger interquartile range of the two
	// bots' scores as the seeds' spread, and, for reference, the per-seed
	// paired difference (reactive − always gather).
	GatherScore   Dist  `json:"gather_score"`
	ReactiveScore Dist  `json:"reactive_score"`
	Spread        int64 `json:"spread"`
	Paired        Dist  `json:"paired_difference"`
	ReactiveAhead int   `json:"reactive_ahead"` // seeds where reactive scores higher
	GapRatio      bool  `json:"gap_ratio_pass"`
	GapSpread     bool  `json:"gap_spread_pass"`

	// Commands per minute, for reference (#22 judges it): per run, the most
	// commands the core accepted in one calendar minute; over seeds, the
	// 90th percentile.
	ReactiveCommands Dist `json:"reactive_max_commands_per_minute"`
}

// Pass reports whether both conditions of #20 pass.
func (j Judgment) Pass() bool {
	return j.DefendMedian && j.DefendLong && j.GapRatio && j.GapSpread
}

// Judge computes the judgment from the runs of a batch that played both
// the always-gather and the reactive bot.
func Judge(cfg Config, runs []Run) (Judgment, error) {
	gather := make(map[uint64]*Run)
	reactive := make(map[uint64]*Run)
	for i := range runs {
		switch runs[i].Bot {
		case bots.KindGather:
			gather[runs[i].Seed] = &runs[i]
		case bots.KindReactive:
			reactive[runs[i].Seed] = &runs[i]
		}
	}
	if len(gather) == 0 || len(reactive) == 0 {
		return Judgment{}, errors.New("batch: judge: the batch must play both the gather and the reactive bot")
	}
	var fell, gs, rs, diff, cmds []int64
	j := Judgment{Seeds: cfg.SeedCount}
	for i := range cfg.SeedCount {
		seed := cfg.SeedStart + uint64(i)
		g, r := gather[seed], reactive[seed]
		if g == nil || r == nil {
			return Judgment{}, fmt.Errorf("batch: judge: seed %d is missing a run", seed)
		}
		fell = append(fell, int64(g.Result.FellTick))
		if g.Result.FellTick > defendLongTick {
			j.GatherLong++
		}
		gs = append(gs, g.Result.Score)
		rs = append(rs, r.Result.Score)
		diff = append(diff, r.Result.Score-g.Result.Score)
		if r.Result.Score > g.Result.Score {
			j.ReactiveAhead++
		}
		cmds = append(cmds, int64(r.MaxCommandsPerMinute))
	}
	j.GatherFell, j.GatherScore, j.ReactiveScore = distOf(fell), distOf(gs), distOf(rs)
	j.Paired, j.ReactiveCommands = distOf(diff), distOf(cmds)
	j.Spread = max(j.GatherScore.P75-j.GatherScore.P25, j.ReactiveScore.P75-j.ReactiveScore.P25)

	j.DefendMedian = j.GatherFell.P50 >= defendFallMin && j.GatherFell.P50 <= defendFallMax
	j.DefendLong = j.GatherLong*100 < defendLongPct*j.Seeds
	j.GapRatio = j.ReactiveScore.P50*100 >= gapRatioPct*j.GatherScore.P50
	j.GapSpread = j.ReactiveScore.P50-j.GatherScore.P50 > j.Spread
	return j, nil
}

// WriteJudgment prints each condition, its value, the threshold, and pass
// or fail, then the reference lines and the overall result.
func WriteJudgment(w io.Writer, j Judgment) error {
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "condition\tvalue\tthreshold\tresult")
	row := func(name, value, threshold string, pass bool) {
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", name, value, threshold, passFail(pass))
	}
	row("defend alone: always-gather median fall", clock(j.GatherFell.P50), "11:00.0 to 13:00.0", j.DefendMedian)
	row("defend alone: seeds standing at 14:00", percent(int64(j.GatherLong), int64(j.Seeds)), "under 10.0%", j.DefendLong)
	row("decision gap: median score reactive/gather",
		fmt.Sprintf("%d/%d = %s", j.ReactiveScore.P50, j.GatherScore.P50, ratio(j.ReactiveScore.P50, j.GatherScore.P50)), "at least 1.15", j.GapRatio)
	row("decision gap: median difference over spread",
		fmt.Sprintf("%d vs %d", j.ReactiveScore.P50-j.GatherScore.P50, j.Spread), "difference > larger score IQR", j.GapSpread)
	fmt.Fprintf(tw, "reference: per-seed difference p10/p25/median\t%d/%d/%d\t-\t-\n", j.Paired.P10, j.Paired.P25, j.Paired.P50)
	fmt.Fprintf(tw, "reference: seeds where reactive scores higher\t%s\t-\t-\n", percent(int64(j.ReactiveAhead), int64(j.Seeds)))
	fmt.Fprintf(tw, "reference (#22): reactive max cmd/min p90\t%d\tat most %d\t%s\n", j.ReactiveCommands.P90, cmdPerMinuteMax, passFail(j.ReactiveCommands.P90 <= cmdPerMinuteMax))
	if err := tw.Flush(); err != nil {
		return err
	}
	verdict := "FAIL"
	if j.Pass() {
		verdict = "PASS"
	}
	_, err := fmt.Fprintf(w, "judgment (#20, provisional until #21 and #22): %s\n", verdict)
	return err
}

func passFail(ok bool) string {
	if ok {
		return "pass"
	}
	return "fail"
}

// percent formats n/d as a percentage with one decimal, rounded down.
func percent(n, d int64) string {
	if d == 0 {
		return "-"
	}
	t := n * 1000 / d
	return fmt.Sprintf("%d.%d%%", t/10, t%10)
}

// ratio formats a/b with two decimals, rounded down.
func ratio(a, b int64) string {
	if b == 0 {
		return "-"
	}
	h := a * 100 / b
	return fmt.Sprintf("%d.%02d", h/100, h%100)
}
