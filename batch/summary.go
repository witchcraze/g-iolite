package batch

import (
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"text/tabwriter"

	"github.com/witchcraze/g-iolite/bots"
	"github.com/witchcraze/g-iolite/core"
)

// Dist is the spread of a value over runs. Percentiles use the
// nearest-rank method: the p-th percentile of n sorted values is the value
// at rank ceil(p×n/100), so it is always one of the values and needs no
// floating point; P50 is the median (the lower middle for an even n).
type Dist struct {
	N   int   `json:"n"`
	Min int64 `json:"min"`
	P10 int64 `json:"p10"`
	P25 int64 `json:"p25"`
	P50 int64 `json:"p50"`
	P75 int64 `json:"p75"`
	P90 int64 `json:"p90"`
	Max int64 `json:"max"`
}

func distOf(vals []int64) Dist {
	if len(vals) == 0 {
		return Dist{}
	}
	s := slices.Clone(vals)
	slices.Sort(s)
	rank := func(p int) int64 {
		k := (p*len(s) + 99) / 100
		return s[max(k, 1)-1]
	}
	return Dist{N: len(s), Min: s[0], P10: rank(10), P25: rank(25), P50: rank(50), P75: rank(75), P90: rank(90), Max: s[len(s)-1]}
}

// BotSummary is the spread of one bot's runs.
type BotSummary struct {
	Bot  bots.Kind `json:"bot"`
	Runs int       `json:"runs"`
	Won  int       `json:"won"`
	// FellTick covers the runs in which the guild fell.
	Score                Dist  `json:"score"`
	FellTick             Dist  `json:"fell_tick"`
	NestsDestroyed       Dist  `json:"nests_destroyed"`
	Adventurers          Dist  `json:"adventurers"`
	MaxCommandsPerMinute Dist  `json:"max_commands_per_minute"`
	CapRejections        int64 `json:"cap_rejections"`
	// BossKillTick covers the runs won; AttackPerSecondAt12 the runs that
	// reached 12:00.
	BossKillTick        Dist `json:"boss_kill_tick"`
	AttackPerSecondAt12 Dist `json:"attack_per_second_at_12"`
}

// Summary is the summary of a batch, one entry per bot in the config's
// order.
type Summary struct {
	Header Header       `json:"header"`
	Bots   []BotSummary `json:"bots"`
}

// Summarize computes the spread per bot.
func Summarize(h Header, runs []Run) Summary {
	sum := Summary{Header: h}
	for _, k := range h.Config.Bots {
		b := BotSummary{Bot: k}
		var score, fell, nests, advs, cmds, kill, aps []int64
		for i := range runs {
			r := &runs[i]
			if r.Bot != k {
				continue
			}
			b.Runs++
			if r.Result.Won {
				b.Won++
				kill = append(kill, int64(r.Result.BossKillTick))
			}
			if r.AttackPerSecondAt12 >= 0 {
				aps = append(aps, r.AttackPerSecondAt12)
			}
			score = append(score, r.Result.Score)
			if r.Result.FellTick >= 0 && !r.Result.Won {
				fell = append(fell, int64(r.Result.FellTick))
			}
			nests = append(nests, int64(r.Result.NestsDestroyed))
			advs = append(advs, int64(r.Result.Adventurers))
			cmds = append(cmds, int64(r.MaxCommandsPerMinute))
			b.CapRejections += int64(r.CapRejections)
		}
		b.Score, b.FellTick, b.NestsDestroyed = distOf(score), distOf(fell), distOf(nests)
		b.Adventurers, b.MaxCommandsPerMinute = distOf(advs), distOf(cmds)
		b.BossKillTick, b.AttackPerSecondAt12 = distOf(kill), distOf(aps)
		sum.Bots = append(sum.Bots, b)
	}
	return sum
}

// WriteSummary writes the summary as indented JSON.
func WriteSummary(w io.Writer, s Summary) error {
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	_, err = w.Write(append(b, '\n'))
	return err
}

// WriteTable prints the summary for people: per bot, the runs won, and the
// median and the 10th, 25th, 75th, and 90th percentiles of the score, the
// time the guild fell (m:ss.t), the nests destroyed, the most commands any
// minute used, the time the boss fell (won runs), and the attack per
// second at 12:00.
func WriteTable(w io.Writer, s Summary) error {
	c := s.Header.Config
	fmt.Fprintf(w, "seeds %d..%d, bot seed %d, code %q\n", c.SeedStart, c.SeedStart+uint64(c.SeedCount)-1, c.BotSeed, s.Header.CodeVersion)
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', tabwriter.AlignRight)
	fmt.Fprintln(tw, "bot\truns\twon\tmetric\tp10\tp25\tmedian\tp75\tp90\t")
	for _, b := range s.Bots {
		rows := []struct {
			name string
			d    Dist
			f    func(int64) string
		}{
			{"score", b.Score, func(v int64) string { return fmt.Sprint(v) }},
			{"guild fell", b.FellTick, clock},
			{"nests", b.NestsDestroyed, func(v int64) string { return fmt.Sprint(v) }},
			{"max cmd/min", b.MaxCommandsPerMinute, func(v int64) string { return fmt.Sprint(v) }},
			{"boss fell", b.BossKillTick, clock},
			{"attack/s 12:00", b.AttackPerSecondAt12, func(v int64) string { return fmt.Sprint(v) }},
		}
		for i, r := range rows {
			bot, runs, won := "", "", ""
			if i == 0 {
				bot, runs, won = string(b.Bot), fmt.Sprint(b.Runs), percent(int64(b.Won), int64(b.Runs))
			}
			if r.d.N == 0 {
				fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t-\t-\t-\t-\t-\t\n", bot, runs, won, r.name)
				continue
			}
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t\n", bot, runs, won, r.name, r.f(r.d.P10), r.f(r.d.P25), r.f(r.d.P50), r.f(r.d.P75), r.f(r.d.P90))
		}
	}
	return tw.Flush()
}

// clock formats a tick as m:ss.t.
func clock(tick int64) string {
	const tps = core.TicksPerSecond
	return fmt.Sprintf("%d:%02d.%d", tick/(60*tps), tick/tps%60, tick%tps)
}
