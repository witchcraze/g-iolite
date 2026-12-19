package batch

import (
	"errors"
	"fmt"
	"io"
	"text/tabwriter"

	"github.com/witchcraze/g-iolite/bots"
	"github.com/witchcraze/g-iolite/core"
)

const (
	nestValueMaxPct  = 85 // no-nest reactive median ≤ 0.85 × reactive median (§7.2)
	memoMaxPct       = 80 // replay on another seed ≤ 0.80 × source seed (§7.2)
	humanAgentMaxPct = 20 // |full - reactive| ≤ 0.20 × reactive (§7.2)
)

// BotRoleMetrics holds attack-side and defend-side measures per bot without
// pass/fail thresholds (Issue #22 owner decision #1).
type BotRoleMetrics struct {
	Bot            bots.Kind `json:"bot"`
	Runs           int       `json:"runs"`
	Won            int       `json:"won"`
	BossKillTick   Dist      `json:"boss_kill_tick"`
	GuildFellTick  Dist      `json:"guild_fell_tick"`
	GuildArrivals  Dist      `json:"guild_arrivals"`
	NestsDestroyed Dist      `json:"nests_destroyed"`
	Score          Dist      `json:"score"`
}

// Stage1Judgment holds all seven stage 1 pass conditions (prototype-spec §7.2,
// Issue #22), the mixed-job defending-alone report (owner decision #2), the
// attack/defend metrics per bot (owner decision #1), and optional search
// provenance (§6.3).
type Stage1Judgment struct {
	Seeds int `json:"seeds"`

	// 1. Decision gap (against both gather and optimized fixed script).
	GatherScore     Dist  `json:"gather_score"`
	FixedScore      Dist  `json:"fixed_score"`
	ReactiveScore   Dist  `json:"reactive_score"`
	SpreadGather    int64 `json:"spread_gather"`
	SpreadFixed     int64 `json:"spread_fixed"`
	GapGatherRatio  bool  `json:"gap_gather_ratio"`
	GapGatherSpread bool  `json:"gap_gather_spread"`
	GapFixedRatio   bool  `json:"gap_fixed_ratio"`
	GapFixedSpread  bool  `json:"gap_fixed_spread"`

	// 2. Defending alone loses (gather + mixed-job gather_mix).
	GatherFell         Dist `json:"gather_fell"`
	GatherLong         int  `json:"gather_long"`
	GatherWins         int  `json:"gather_wins"`
	DefendGatherMedian bool `json:"defend_gather_median"`
	DefendGatherLong   bool `json:"defend_gather_long"`
	DefendGatherNoWin  bool `json:"defend_gather_no_win"`

	GatherMixFell   Dist `json:"gather_mix_fell"`
	GatherMixLong   int  `json:"gather_mix_long"`
	GatherMixWins   int  `json:"gather_mix_wins"`
	DefendMixMedian bool `json:"defend_mix_median"`
	DefendMixLong   bool `json:"defend_mix_long"`
	DefendMixNoWin  bool `json:"defend_mix_no_win"`

	// 3. Nest value.
	NoNestScore   Dist `json:"no_nest_score"`
	NestValuePass bool `json:"nest_value_pass"`

	// 4. Memorization.
	Memorization MemorizationResult `json:"memorization"`
	MemoPass     bool               `json:"memo_pass"`

	// 5. Job change alive.
	NoJobChangeScore Dist `json:"no_job_change_score"`
	JobChangePass    bool `json:"job_change_pass"`

	// 6. Human vs agent.
	FullReactiveScore Dist `json:"full_reactive_score"`
	HumanAgentPass    bool `json:"human_agent_pass"`

	// 7. Command count.
	ReactiveCommands Dist `json:"reactive_commands"`
	CommandsPass     bool `json:"commands_pass"`

	// Attack-side and defend-side metrics per bot (reference only, owner decision #1).
	BotMetrics []BotRoleMetrics `json:"bot_metrics"`

	// Optional fixed-script search provenance (§6.3).
	Search *SearchResult `json:"search,omitempty"`
}

// Pass reports whether all seven stage 1 conditions pass, including the
// mixed-job defending-alone check (owner decision #2).
func (j Stage1Judgment) Pass() bool {
	return j.GapGatherRatio && j.GapGatherSpread &&
		j.GapFixedRatio && j.GapFixedSpread &&
		j.DefendGatherMedian && j.DefendGatherLong && j.DefendGatherNoWin &&
		j.DefendMixMedian && j.DefendMixLong && j.DefendMixNoWin &&
		j.NestValuePass &&
		j.MemoPass &&
		j.JobChangePass &&
		j.HumanAgentPass &&
		j.CommandsPass
}

// JudgeStage1 computes the full Stage 1 judgment from batch runs (covering all
// seven bots in bots.Kinds()), the memorization result, and optional search
// provenance.
func JudgeStage1(cfg Config, runs []Run, memo MemorizationResult, search *SearchResult) (Stage1Judgment, error) {
	byBot := make(map[bots.Kind]map[uint64]*Run, len(bots.Kinds()))
	for i := range runs {
		k := runs[i].Bot
		if byBot[k] == nil {
			byBot[k] = make(map[uint64]*Run, cfg.SeedCount)
		}
		byBot[k][runs[i].Seed] = &runs[i]
	}
	required := []bots.Kind{
		bots.KindGather,
		bots.KindGatherMix,
		bots.KindFixed,
		bots.KindReactive,
		bots.KindReactiveFull,
		bots.KindReactiveNoNest,
		bots.KindReactiveNoJobChange,
	}
	for _, k := range required {
		if len(byBot[k]) == 0 {
			return Stage1Judgment{}, fmt.Errorf("batch: stage1: missing runs for bot %q", k)
		}
	}
	if memo.ReplayPairs == 0 {
		return Stage1Judgment{}, errors.New("batch: stage1: memorization result has no replay pairs")
	}

	j := Stage1Judgment{
		Seeds:        cfg.SeedCount,
		Memorization: memo,
		MemoPass:     memo.Pass,
		Search:       search,
	}

	var gatherFell, mixFell []int64
	var gs, fs, rs, fulls, noNests, noJobs, cmds []int64

	for i := range cfg.SeedCount {
		seed := cfg.SeedStart + uint64(i)
		g := byBot[bots.KindGather][seed]
		gm := byBot[bots.KindGatherMix][seed]
		fx := byBot[bots.KindFixed][seed]
		r := byBot[bots.KindReactive][seed]
		rf := byBot[bots.KindReactiveFull][seed]
		rnn := byBot[bots.KindReactiveNoNest][seed]
		rnj := byBot[bots.KindReactiveNoJobChange][seed]
		if g == nil || gm == nil || fx == nil || r == nil || rf == nil || rnn == nil || rnj == nil {
			return Stage1Judgment{}, fmt.Errorf("batch: stage1: seed %d is missing one or more bot runs", seed)
		}

		gFell := fallTickForJudge(g.Result)
		gatherFell = append(gatherFell, gFell)
		if gFell > defendLongTick {
			j.GatherLong++
		}
		if g.Result.Won {
			j.GatherWins++
		}

		mFell := fallTickForJudge(gm.Result)
		mixFell = append(mixFell, mFell)
		if mFell > defendLongTick {
			j.GatherMixLong++
		}
		if gm.Result.Won {
			j.GatherMixWins++
		}

		gs = append(gs, g.Result.Score)
		fs = append(fs, fx.Result.Score)
		rs = append(rs, r.Result.Score)
		fulls = append(fulls, rf.Result.Score)
		noNests = append(noNests, rnn.Result.Score)
		noJobs = append(noJobs, rnj.Result.Score)
		cmds = append(cmds, int64(r.MaxCommandsPerMinute))
	}

	j.GatherFell = distOf(gatherFell)
	j.GatherMixFell = distOf(mixFell)
	j.GatherScore = distOf(gs)
	j.FixedScore = distOf(fs)
	j.ReactiveScore = distOf(rs)
	j.FullReactiveScore = distOf(fulls)
	j.NoNestScore = distOf(noNests)
	j.NoJobChangeScore = distOf(noJobs)
	j.ReactiveCommands = distOf(cmds)

	j.SpreadGather = max(j.GatherScore.P75-j.GatherScore.P25, j.ReactiveScore.P75-j.ReactiveScore.P25)
	j.SpreadFixed = max(j.FixedScore.P75-j.FixedScore.P25, j.ReactiveScore.P75-j.ReactiveScore.P25)

	j.GapGatherRatio = j.ReactiveScore.P50*100 >= gapRatioPct*j.GatherScore.P50
	j.GapGatherSpread = j.ReactiveScore.P50-j.GatherScore.P50 > j.SpreadGather
	j.GapFixedRatio = j.ReactiveScore.P50*100 >= gapRatioPct*j.FixedScore.P50
	j.GapFixedSpread = j.ReactiveScore.P50-j.FixedScore.P50 > j.SpreadFixed

	j.DefendGatherMedian = j.GatherFell.P50 >= defendFallMin && j.GatherFell.P50 <= defendFallMax
	j.DefendGatherLong = j.GatherLong*100 < defendLongPct*j.Seeds
	j.DefendGatherNoWin = j.GatherWins == 0

	j.DefendMixMedian = j.GatherMixFell.P50 >= defendFallMin && j.GatherMixFell.P50 <= defendFallMax
	j.DefendMixLong = j.GatherMixLong*100 < defendLongPct*j.Seeds
	j.DefendMixNoWin = j.GatherMixWins == 0

	j.NestValuePass = j.ReactiveScore.P50 > 0 && j.NoNestScore.P50*100 <= nestValueMaxPct*j.ReactiveScore.P50
	j.JobChangePass = j.NoJobChangeScore.P50 < j.ReactiveScore.P50

	diff := j.FullReactiveScore.P50 - j.ReactiveScore.P50
	if diff < 0 {
		diff = -diff
	}
	j.HumanAgentPass = j.ReactiveScore.P50 > 0 && diff*100 <= humanAgentMaxPct*j.ReactiveScore.P50
	j.CommandsPass = j.ReactiveCommands.P90 <= cmdPerMinuteMax

	// Per-bot attack/defend metrics (owner decision #1).
	for _, k := range required {
		var score, fell, kill, arrivals, nests []int64
		won := 0
		for i := range cfg.SeedCount {
			r := byBot[k][cfg.SeedStart+uint64(i)]
			score = append(score, r.Result.Score)
			if r.Result.Won {
				won++
				kill = append(kill, int64(r.Result.BossKillTick))
			} else {
				fell = append(fell, fallTickForJudge(r.Result))
			}
			arrivals = append(arrivals, int64(r.Result.Record.Arrivals))
			nests = append(nests, int64(r.Result.NestsDestroyed))
		}
		j.BotMetrics = append(j.BotMetrics, BotRoleMetrics{
			Bot:            k,
			Runs:           cfg.SeedCount,
			Won:            won,
			BossKillTick:   distOf(kill),
			GuildFellTick:  distOf(fell),
			GuildArrivals:  distOf(arrivals),
			NestsDestroyed: distOf(nests),
			Score:          distOf(score),
		})
	}
	return j, nil
}

func fallTickForJudge(res core.Result) int64 {
	if res.Won || res.FellTick < 0 {
		return core.RunTicks
	}
	return int64(res.FellTick)
}

// WriteStage1Judgment prints all seven Stage 1 conditions, the search
// provenance, and the per-bot attack/defend metrics table.
func WriteStage1Judgment(w io.Writer, j Stage1Judgment) error {
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "condition\tvalue\tthreshold\tresult")
	row := func(name, value, threshold string, pass bool) {
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", name, value, threshold, passFail(pass))
	}

	// 1. Decision gap
	row("1a. decision gap: median score reactive/gather",
		fmt.Sprintf("%d/%d = %s", j.ReactiveScore.P50, j.GatherScore.P50, ratio(j.ReactiveScore.P50, j.GatherScore.P50)),
		"at least 1.15", j.GapGatherRatio)
	row("1b. decision gap: reactive-gather over spread",
		fmt.Sprintf("%d vs %d", j.ReactiveScore.P50-j.GatherScore.P50, j.SpreadGather),
		"diff > larger IQR", j.GapGatherSpread)
	row("1c. decision gap: median score reactive/fixed",
		fmt.Sprintf("%d/%d = %s", j.ReactiveScore.P50, j.FixedScore.P50, ratio(j.ReactiveScore.P50, j.FixedScore.P50)),
		"at least 1.15", j.GapFixedRatio)
	row("1d. decision gap: reactive-fixed over spread",
		fmt.Sprintf("%d vs %d", j.ReactiveScore.P50-j.FixedScore.P50, j.SpreadFixed),
		"diff > larger IQR", j.GapFixedSpread)

	// 2. Defending alone loses
	row("2a. defend alone (gather): median fall", clock(j.GatherFell.P50), "11:00.0 to 13:00.0", j.DefendGatherMedian)
	row("2b. defend alone (gather): standing at 14:00", percent(int64(j.GatherLong), int64(j.Seeds)), "under 10.0%", j.DefendGatherLong)
	row("2c. defend alone (gather): wins", percent(int64(j.GatherWins), int64(j.Seeds)), "no seed", j.DefendGatherNoWin)
	row("2d. defend alone (gather_mix): median fall", clock(j.GatherMixFell.P50), "11:00.0 to 13:00.0", j.DefendMixMedian)
	row("2e. defend alone (gather_mix): standing at 14:00", percent(int64(j.GatherMixLong), int64(j.Seeds)), "under 10.0%", j.DefendMixLong)
	row("2f. defend alone (gather_mix): wins", percent(int64(j.GatherMixWins), int64(j.Seeds)), "no seed", j.DefendMixNoWin)

	// 3. Nest value
	row("3. nest value: no-nest/reactive median",
		fmt.Sprintf("%d/%d = %s", j.NoNestScore.P50, j.ReactiveScore.P50, ratio(j.NoNestScore.P50, j.ReactiveScore.P50)),
		"at most 0.85 (>=15% lower)", j.NestValuePass)

	// 4. Memorization
	row("4. memorization: replay/source median",
		fmt.Sprintf("%d/%d = %s (drop p50 %d.%d%%, %d pairs)",
			j.Memorization.ReplayScore.P50, j.Memorization.OrigScore.P50,
			ratio(j.Memorization.ReplayScore.P50, j.Memorization.OrigScore.P50),
			j.Memorization.DropPctX10.P50/10, absInt64(j.Memorization.DropPctX10.P50)%10,
			j.Memorization.ReplayPairs),
		"at most 0.80 (>=20% lower)", j.MemoPass)

	// 5. Job change alive
	row("5. job change alive: no-job-change vs reactive",
		fmt.Sprintf("%d vs %d", j.NoJobChangeScore.P50, j.ReactiveScore.P50),
		"no-job-change < reactive", j.JobChangePass)

	// 6. Human vs agent
	diff := absInt64(j.FullReactiveScore.P50 - j.ReactiveScore.P50)
	row("6. human vs agent: full vs reactive median",
		fmt.Sprintf("%d vs %d (diff %s)", j.FullReactiveScore.P50, j.ReactiveScore.P50, percent(diff, j.ReactiveScore.P50)),
		"within 20.0%", j.HumanAgentPass)

	// 7. Command count
	row("7. command count: reactive max cmd/min p90",
		fmt.Sprintf("%d", j.ReactiveCommands.P90),
		fmt.Sprintf("at most %d", cmdPerMinuteMax), j.CommandsPass)

	if err := tw.Flush(); err != nil {
		return err
	}

	if j.Search != nil {
		s := j.Search
		fmt.Fprintf(w, "\nfixed-script search (§6.3): train seeds %d..%d (%d), search_seed=%d, budget=%d, best_train_median=%d, last_200_gain=%+d\n",
			s.Config.TrainSeedStart, s.Config.TrainSeedStart+uint64(s.Config.TrainSeedCount)-1,
			s.Config.TrainSeedCount, s.Config.SearchSeed, s.Evaluated, s.BestMedianScore, s.Last200Gain)
	}

	fmt.Fprintln(w, "\nattack & defend metrics per bot (reference, no pass/fail):")
	tw = tabwriter.NewWriter(w, 0, 0, 2, ' ', tabwriter.AlignRight)
	fmt.Fprintln(tw, "bot\tscore_p50\tscore_iqr\tnests_p50\twon%\tboss_fell_p50\tguild_fell_p50\tarrivals_p50\t")
	for _, m := range j.BotMetrics {
		boss := "-"
		if m.BossKillTick.N > 0 {
			boss = clock(m.BossKillTick.P50)
		}
		fell := "-"
		if m.GuildFellTick.N > 0 {
			fell = clock(m.GuildFellTick.P50)
		}
		fmt.Fprintf(tw, "%s\t%d\t%d\t%d\t%s\t%s\t%s\t%d\t\n",
			m.Bot, m.Score.P50, m.Score.P75-m.Score.P25, m.NestsDestroyed.P50,
			percent(int64(m.Won), int64(m.Runs)), boss, fell, m.GuildArrivals.P50)
	}
	if err := tw.Flush(); err != nil {
		return err
	}

	verdict := "FAIL"
	if j.Pass() {
		verdict = "PASS"
	}
	_, err := fmt.Fprintf(w, "\nstage 1 judgment (#22): %s\n", verdict)
	return err
}

func absInt64(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}
