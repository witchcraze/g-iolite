package batch

import (
	"errors"
	"slices"
	"sync"

	"github.com/witchcraze/g-iolite/bots"
	"github.com/witchcraze/g-iolite/core"
)

// SearchConfig configures reproducible evolutionary search for the fixed-script
// bot's loadout (core.Setup) and script (bots.FixedScript) over a training
// seed range (prototype-spec §6.1, §6.3).
type SearchConfig struct {
	// Unlocked restricts the jobs and abilities the search may pick. If empty,
	// core.DefaultSetup().Unlocked is used.
	Unlocked       core.Unlocked `json:"unlocked"`
	TrainSeedStart uint64        `json:"train_seed_start"`
	TrainSeedCount int           `json:"train_seed_count"`
	SearchSeed     uint64        `json:"search_seed"`
	// Budget is the total number of candidate evaluations (default 1000, §6.3).
	Budget int `json:"budget"`
}

// Validate checks that SearchConfig is well-formed.
func (c SearchConfig) Validate() error {
	if c.TrainSeedCount <= 0 {
		return errors.New("batch: search: train_seed_count must be positive")
	}
	if c.TrainSeedStart+uint64(c.TrainSeedCount)-1 < c.TrainSeedStart {
		return errors.New("batch: search: train seed range overflows")
	}
	if c.Budget <= 0 {
		return errors.New("batch: search: budget must be positive")
	}
	u := c.unlocked()
	if len(u.Jobs) == 0 {
		return errors.New("batch: search: at least one unlocked job is required")
	}
	return nil
}

func (c SearchConfig) unlocked() core.Unlocked {
	if len(c.Unlocked.Jobs) > 0 {
		return c.Unlocked
	}
	return core.DefaultSetup().Unlocked
}

// SearchResult is the reproducible output of SearchFixed, including the
// progress over the last 200 evaluations required by prototype-spec §6.3.
type SearchResult struct {
	Config          SearchConfig     `json:"config"`
	BestSetup       core.Setup       `json:"best_setup"`
	BestScript      bots.FixedScript `json:"best_script"`
	BestMedianScore int64            `json:"best_median_score"`
	BestMeanX100    int64            `json:"best_mean_x100"`
	Evaluated       int              `json:"evaluated"`
	BestAtMinus200  int64            `json:"best_at_minus_200"`
	Last200Gain     int64            `json:"last_200_gain"`
}

type fixedCandidate struct {
	setup  core.Setup
	script bots.FixedScript
}

type evaluatedCandidate struct {
	cand   fixedCandidate
	median int64
	mean   int64
}

// searchRNG is a self-contained SplitMix64 generator so search results are
// reproducible across Go versions and worker counts.
type searchRNG struct {
	state uint64
}

func newSearchRNG(seed uint64) *searchRNG { return &searchRNG{state: seed} }

func (r *searchRNG) next() uint64 {
	r.state += 0x9E3779B97F4A7C15
	z := r.state
	z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
	z = (z ^ (z >> 27)) * 0x94D049BB133111EB
	return z ^ (z >> 31)
}

func (r *searchRNG) intn(n int) int {
	if n <= 1 {
		return 0
	}
	return int(r.next() % uint64(n))
}

func (r *searchRNG) int32Range(lo, hi int32) int32 {
	if hi <= lo {
		return lo
	}
	return lo + int32(r.next()%uint64(hi-lo+1))
}

// SearchFixed searches for the best (Setup, FixedScript) pair over the
// training seed range within cfg.Budget evaluations. The result is identical
// for any workers >= 1.
func SearchFixed(cfg SearchConfig, workers int) (SearchResult, error) {
	if err := cfg.Validate(); err != nil {
		return SearchResult{}, err
	}
	u := cfg.unlocked()
	rng := newSearchRNG(cfg.SearchSeed)

	const genSize = 20
	const eliteCount = 4

	var elites []evaluatedCandidate
	var best evaluatedCandidate
	hasBest := false
	evaluated := 0
	checkpointEval := max(cfg.Budget-200, 0)
	bestAtMinus200 := int64(0)
	recordedCheckpoint := false

	for evaluated < cfg.Budget {
		batchN := min(genSize, cfg.Budget-evaluated)
		cands := make([]fixedCandidate, batchN)
		if evaluated == 0 {
			seeds := initialCandidates(u)
			for i := 0; i < batchN; i++ {
				if i < len(seeds) {
					cands[i] = seeds[i]
				} else {
					cands[i] = randomCandidate(rng, u)
				}
			}
		} else {
			for i := 0; i < batchN; i++ {
				if i == batchN-1 && batchN >= 4 {
					// Keep 1 fresh random candidate per generation for diversity.
					cands[i] = randomCandidate(rng, u)
				} else {
					parent := elites[rng.intn(len(elites))].cand
					cands[i] = mutateCandidate(rng, u, parent)
				}
			}
		}

		results := evaluateCandidates(cands, cfg.TrainSeedStart, cfg.TrainSeedCount, workers)
		for _, ev := range results {
			evaluated++
			if !hasBest || betterEval(ev, best) {
				best = ev
				hasBest = true
			}
			if !recordedCheckpoint && evaluated >= checkpointEval {
				bestAtMinus200 = best.median
				recordedCheckpoint = true
			}
		}

		// Update elite pool deterministically (elites + current generation).
		pool := make([]evaluatedCandidate, 0, len(elites)+len(results))
		pool = append(pool, elites...)
		pool = append(pool, results...)
		slices.SortStableFunc(pool, func(a, b evaluatedCandidate) int {
			if betterEval(a, b) {
				return -1
			}
			if betterEval(b, a) {
				return 1
			}
			return 0
		})
		if len(pool) > eliteCount {
			pool = pool[:eliteCount]
		}
		elites = pool
	}

	if !recordedCheckpoint {
		bestAtMinus200 = best.median
	}
	return SearchResult{
		Config:          cfg,
		BestSetup:       cloneSetup(best.cand.setup),
		BestScript:      cloneScript(best.cand.script),
		BestMedianScore: best.median,
		BestMeanX100:    best.mean,
		Evaluated:       evaluated,
		BestAtMinus200:  bestAtMinus200,
		Last200Gain:     best.median - bestAtMinus200,
	}, nil
}

func betterEval(a, b evaluatedCandidate) bool {
	if a.median != b.median {
		return a.median > b.median
	}
	return a.mean > b.mean
}

func evaluateCandidates(cands []fixedCandidate, seedStart uint64, seedCount int, workers int) []evaluatedCandidate {
	total := len(cands) * seedCount
	scores := make([]int64, total)
	workers = max(1, min(workers, total))
	jobs := make(chan int)
	var wg sync.WaitGroup
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				ci := idx / seedCount
				si := idx % seedCount
				run, _, err := PlayFixed(cands[ci].setup, cands[ci].script, seedStart+uint64(si))
				if err == nil {
					scores[idx] = run.Result.Score
				}
			}
		}()
	}
	for i := range total {
		jobs <- i
	}
	close(jobs)
	wg.Wait()

	out := make([]evaluatedCandidate, len(cands))
	for ci := range cands {
		slice := scores[ci*seedCount : (ci+1)*seedCount]
		d := distOf(slice)
		var sum int64
		for _, v := range slice {
			sum += v
		}
		out[ci] = evaluatedCandidate{
			cand:   cands[ci],
			median: d.P50,
			mean:   sum * 100 / int64(len(slice)),
		}
	}
	return out
}

func initialCandidates(u core.Unlocked) []fixedCandidate {
	base := setupFromUnlocked(u)
	cands := []fixedCandidate{
		{setup: cloneSetup(base), script: bots.DefaultFixedScript()},
		// Pure squad-1 focus (gather-like buy sequence).
		{setup: cloneSetup(base), script: bots.FixedScript{
			Buys: []bots.ScriptBuy{
				{Squad: 1, Node: core.NodeRecruit},
				{Squad: 1, Node: core.NodeUpgrade},
				{Squad: 1, Node: core.NodeRecruit},
				{Squad: 1, Node: core.NodeUpgrade},
			},
		}},
		// Heavy upgrade mixed defense across 4 squads.
		{setup: cloneSetup(base), script: bots.FixedScript{
			Buys: []bots.ScriptBuy{
				{Squad: 1, Node: core.NodeRecruit},
				{Squad: 2, Node: core.NodeRecruit},
				{Squad: 3, Node: core.NodeRecruit},
				{Squad: 4, Node: core.NodeRecruit},
				{Squad: 1, Node: core.NodeUpgrade},
				{Squad: 2, Node: core.NodeUpgrade},
				{Squad: 3, Node: core.NodeUpgrade},
				{Squad: 4, Node: core.NodeUpgrade},
				{Squad: 3, Node: core.NodeUpgrade},
				{Squad: 4, Node: core.NodeUpgrade},
			},
		}},
	}
	// If mage is unlocked, include a candidate that uses job_change to mage.
	if slices.Contains(u.Jobs, "mage") {
		cands = append(cands, fixedCandidate{
			setup: cloneSetup(base),
			script: bots.FixedScript{
				Buys: []bots.ScriptBuy{
					{Squad: 1, Node: core.NodeRecruit},
					{Squad: 1, Node: core.NodeUpgrade},
					{Squad: 1, Node: core.NodeRecruit},
					{Squad: 1, Node: core.NodeJobChange, Job: "mage"},
					{Squad: 3, Node: core.NodeRecruit},
					{Squad: 3, Node: core.NodeUpgrade},
					{Squad: 4, Node: core.NodeRecruit},
					{Squad: 4, Node: core.NodeUpgrade},
				},
			},
		})
	}
	return cands
}

func setupFromUnlocked(u core.Unlocked) core.Setup {
	def := core.DefaultSetup()
	st := core.Setup{
		Unlocked: core.Unlocked{
			Jobs:      slices.Clone(u.Jobs),
			Abilities: slices.Clone(u.Abilities),
		},
	}
	for q := range core.SquadCount {
		if slices.Contains(u.Jobs, def.SquadJobs[q]) {
			st.SquadJobs[q] = def.SquadJobs[q]
		} else {
			st.SquadJobs[q] = u.Jobs[q%len(u.Jobs)]
		}
	}
	for _, m := range def.Start {
		job := m.Job
		if !slices.Contains(u.Jobs, job) {
			job = u.Jobs[0]
		}
		st.Start = append(st.Start, core.Member{Squad: m.Squad, Job: job})
	}
	for _, ja := range def.Abilities {
		if slices.Contains(u.Jobs, ja.Job) && slices.Contains(u.Abilities, ja.Ability) {
			st.Abilities = append(st.Abilities, ja)
		}
	}
	return st
}

func randomCandidate(rng *searchRNG, u core.Unlocked) fixedCandidate {
	st := setupFromUnlocked(u)
	for q := range core.SquadCount {
		st.SquadJobs[q] = u.Jobs[rng.intn(len(u.Jobs))]
	}
	st.Abilities = nil
	if len(u.Abilities) > 0 {
		for _, job := range u.Jobs {
			if rng.intn(10) < 9 {
				ab := u.Abilities[rng.intn(len(u.Abilities))]
				st.Abilities = append(st.Abilities, core.JobAbility{Job: job, Ability: ab})
			}
		}
	}
	buyLen := 8 + rng.intn(9)
	buys := make([]bots.ScriptBuy, buyLen)
	for i := range buys {
		buys[i] = randomBuy(rng, u)
	}
	moveLen := rng.intn(5)
	moves := make([]bots.ScriptMove, moveLen)
	for i := range moves {
		moves[i] = randomMove(rng)
	}
	return fixedCandidate{
		setup:  st,
		script: bots.FixedScript{Moves: moves, Buys: buys},
	}
}

func randomBuy(rng *searchRNG, u core.Unlocked) bots.ScriptBuy {
	sq := int32(1 + rng.intn(core.SquadCount))
	r := rng.intn(10)
	switch {
	case r < 4:
		return bots.ScriptBuy{Squad: sq, Node: core.NodeRecruit}
	case r < 9 || len(u.Jobs) < 2:
		return bots.ScriptBuy{Squad: sq, Node: core.NodeUpgrade}
	default:
		return bots.ScriptBuy{Squad: sq, Node: core.NodeJobChange, Job: u.Jobs[rng.intn(len(u.Jobs))]}
	}
}

func randomMove(rng *searchRNG) bots.ScriptMove {
	typ := core.CmdRun
	if rng.intn(3) == 0 {
		typ = core.CmdMove
	}
	var pt core.Vec
	if rng.intn(3) == 0 {
		// Return near guild centre.
		pt = core.Vec{X: 0, Y: 0}
	} else {
		pt = core.Vec{
			X: rng.int32Range(-10000, 10000),
			Y: rng.int32Range(-10000, 10000),
		}
	}
	return bots.ScriptMove{
		Tick:  rng.int32Range(300, core.RunTicks-300),
		Squad: int32(1 + rng.intn(core.SquadCount)),
		Type:  typ,
		Point: pt,
	}
}

func mutateCandidate(rng *searchRNG, u core.Unlocked, p fixedCandidate) fixedCandidate {
	c := fixedCandidate{
		setup:  cloneSetup(p.setup),
		script: cloneScript(p.script),
	}
	ops := 1 + rng.intn(3)
	for range ops {
		switch rng.intn(6) {
		case 0: // Change one squad's recruit job.
			q := rng.intn(core.SquadCount)
			c.setup.SquadJobs[q] = u.Jobs[rng.intn(len(u.Jobs))]
		case 1: // Change one job's ability.
			if len(u.Abilities) == 0 {
				continue
			}
			job := u.Jobs[rng.intn(len(u.Jobs))]
			ab := u.Abilities[rng.intn(len(u.Abilities))]
			replaced := false
			for i := range c.setup.Abilities {
				if c.setup.Abilities[i].Job == job {
					c.setup.Abilities[i].Ability = ab
					replaced = true
					break
				}
			}
			if !replaced {
				c.setup.Abilities = append(c.setup.Abilities, core.JobAbility{Job: job, Ability: ab})
			}
		case 2: // Replace a buy step.
			if len(c.script.Buys) == 0 {
				c.script.Buys = append(c.script.Buys, randomBuy(rng, u))
			} else {
				c.script.Buys[rng.intn(len(c.script.Buys))] = randomBuy(rng, u)
			}
		case 3: // Insert or delete a buy step.
			if len(c.script.Buys) < 20 && (len(c.script.Buys) <= 4 || rng.intn(2) == 0) {
				pos := rng.intn(len(c.script.Buys) + 1)
				c.script.Buys = slices.Insert(c.script.Buys, pos, randomBuy(rng, u))
			} else if len(c.script.Buys) > 4 {
				pos := rng.intn(len(c.script.Buys))
				c.script.Buys = slices.Delete(c.script.Buys, pos, pos+1)
			}
		case 4: // Swap two buy steps.
			if len(c.script.Buys) >= 2 {
				i := rng.intn(len(c.script.Buys))
				j := rng.intn(len(c.script.Buys))
				c.script.Buys[i], c.script.Buys[j] = c.script.Buys[j], c.script.Buys[i]
			}
		case 5: // Mutate moves (add, delete, or jitter).
			switch {
			case len(c.script.Moves) == 0 || (len(c.script.Moves) < 8 && rng.intn(3) == 0):
				c.script.Moves = append(c.script.Moves, randomMove(rng))
			case rng.intn(3) == 0:
				pos := rng.intn(len(c.script.Moves))
				c.script.Moves = slices.Delete(c.script.Moves, pos, pos+1)
			default:
				m := &c.script.Moves[rng.intn(len(c.script.Moves))]
				m.Tick = clampInt32(m.Tick+rng.int32Range(-600, 600), 100, core.RunTicks-100)
				m.Point.X = clampInt32(m.Point.X+rng.int32Range(-1500, 1500), -core.MapHalfSize, core.MapHalfSize)
				m.Point.Y = clampInt32(m.Point.Y+rng.int32Range(-1500, 1500), -core.MapHalfSize, core.MapHalfSize)
			}
		}
	}
	return c
}

func clampInt32(v, lo, hi int32) int32 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func cloneSetup(s core.Setup) core.Setup {
	return core.Setup{
		Unlocked: core.Unlocked{
			Jobs:      slices.Clone(s.Unlocked.Jobs),
			Abilities: slices.Clone(s.Unlocked.Abilities),
		},
		SquadJobs: s.SquadJobs,
		Start:     slices.Clone(s.Start),
		Abilities: slices.Clone(s.Abilities),
		NoBoss:    s.NoBoss,
	}
}

func cloneScript(s bots.FixedScript) bots.FixedScript {
	return bots.FixedScript{
		Moves: slices.Clone(s.Moves),
		Buys:  slices.Clone(s.Buys),
	}
}

// MemorizationConfig configures the §7.2 memorization test: for each source
// seed, obtain an absolute-coordinate command log optimized for that seed
// (orders targeting nests/mid-bosses replaced by their map coordinates at that
// tick), then replay each log on other seeds and compare scores.
type MemorizationConfig struct {
	SourceSeedStart uint64 `json:"source_seed_start"`
	SourceSeedCount int    `json:"source_seed_count"`
	BotSeed         uint64 `json:"bot_seed"`
	SearchSeed      uint64 `json:"search_seed"`
	// PerSeedBudget is the optional single-seed fixed-script search budget per
	// source seed (in addition to recording reactive / reactive_full absolute
	// coordinate logs on that seed). 0 uses only the bot logs on that seed.
	PerSeedBudget int         `json:"per_seed_budget"`
	Setup         *core.Setup `json:"setup,omitempty"`
}

// MemorizationResult summarizes the §7.2 memorization test.
type MemorizationResult struct {
	Config      MemorizationConfig `json:"config"`
	SourceSeeds int                `json:"source_seeds"`
	ReplayPairs int                `json:"replay_pairs"`
	OrigScore   Dist               `json:"orig_score"`
	ReplayScore Dist               `json:"replay_score"`
	DropPctX10  Dist               `json:"drop_pct_x10"` // (orig - replay) * 1000 / orig
	Pass        bool               `json:"pass"`         // ReplayScore.P50 * 100 <= 80 * OrigScore.P50
}

// RunMemorization runs the §7.2 memorization test across SourceSeedCount
// seeds: each seed's best absolute-coordinate command log is replayed on all
// other source seeds (SourceSeedCount * (SourceSeedCount - 1) replay pairs).
func RunMemorization(cfg MemorizationConfig, workers int) (MemorizationResult, error) {
	if cfg.SourceSeedCount < 2 {
		return MemorizationResult{}, errors.New("batch: memorization: source_seed_count must be at least 2")
	}
	setup := core.DefaultSetup()
	if cfg.Setup != nil {
		if err := cfg.Setup.Validate(); err != nil {
			return MemorizationResult{}, err
		}
		setup = *cfg.Setup
	}

	type sourceLog struct {
		seed   uint64
		setup  core.Setup
		inputs []core.Command
		score  int64
	}

	logs := make([]sourceLog, cfg.SourceSeedCount)
	// Step 1: obtain the best absolute-coordinate command log per source seed.
	for i := range cfg.SourceSeedCount {
		s := cfg.SourceSeedStart + uint64(i)
		bestSetup := setup
		var bestInputs []core.Command
		var bestScore int64 = -1

		for _, kind := range []bots.Kind{bots.KindReactive, bots.KindReactiveFull} {
			run, inputs, err := Play(kind, setup, s, BotSeed(cfg.BotSeed, kind))
			if err != nil {
				return MemorizationResult{}, err
			}
			if run.Result.Score > bestScore {
				bestScore = run.Result.Score
				bestSetup = setup
				bestInputs = inputs
			}
		}

		if cfg.PerSeedBudget > 0 {
			sr, err := SearchFixed(SearchConfig{
				Unlocked:       setup.Unlocked,
				TrainSeedStart: s,
				TrainSeedCount: 1,
				SearchSeed:     cfg.SearchSeed ^ (s * 0x9E3779B97F4A7C15),
				Budget:         cfg.PerSeedBudget,
			}, workers)
			if err != nil {
				return MemorizationResult{}, err
			}
			run, inputs, err := PlayFixed(sr.BestSetup, sr.BestScript, s)
			if err != nil {
				return MemorizationResult{}, err
			}
			if run.Result.Score > bestScore {
				bestScore = run.Result.Score
				bestSetup = sr.BestSetup
				bestInputs = inputs
			}
		}

		logs[i] = sourceLog{
			seed:   s,
			setup:  bestSetup,
			inputs: bestInputs,
			score:  bestScore,
		}
	}

	// Step 2: replay each source log on every other source seed in parallel.
	type pair struct {
		src int
		dst int
	}
	pairs := make([]pair, 0, cfg.SourceSeedCount*(cfg.SourceSeedCount-1))
	for i := range cfg.SourceSeedCount {
		for j := range cfg.SourceSeedCount {
			if i != j {
				pairs = append(pairs, pair{src: i, dst: j})
			}
		}
	}
	replayScores := make([]int64, len(pairs))
	errs := make([]error, len(pairs))
	w := max(1, min(workers, len(pairs)))
	jobs := make(chan int)
	var wg sync.WaitGroup
	for range w {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				p := pairs[idx]
				src := logs[p.src]
				dstSeed := logs[p.dst].seed
				st := src.setup
				res, err := core.Run(core.Config{Seed: dstSeed, Setup: &st}, src.inputs)
				if err != nil {
					errs[idx] = err
					continue
				}
				replayScores[idx] = res.Score
			}
		}()
	}
	for i := range pairs {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return MemorizationResult{}, err
		}
	}

	origVals := make([]int64, len(pairs))
	dropVals := make([]int64, len(pairs))
	for idx, p := range pairs {
		orig := logs[p.src].score
		rep := replayScores[idx]
		origVals[idx] = orig
		if orig > 0 {
			dropVals[idx] = (orig - rep) * 1000 / orig
		}
	}

	origDist := distOf(origVals)
	repDist := distOf(replayScores)
	dropDist := distOf(dropVals)

	return MemorizationResult{
		Config:      cfg,
		SourceSeeds: cfg.SourceSeedCount,
		ReplayPairs: len(pairs),
		OrigScore:   origDist,
		ReplayScore: repDist,
		DropPctX10:  dropDist,
		Pass:        origDist.P50 > 0 && repDist.P50*100 <= 80*origDist.P50,
	}, nil
}
