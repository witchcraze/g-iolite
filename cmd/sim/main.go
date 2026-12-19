// Command sim is the headless simulation tool (docs/architecture/0001,
// 0002 §2). It plays one run, searches a fixed-script bot, runs a batch of
// bots over many seeds, or runs the full stage 1 judgment.
//
// One run plays the full-unlock setup (core.DefaultSetup) and prints its
// result as one JSON line, or a numerical breakdown with -breakdown:
//
//	sim -seed 1                       # empty input log
//	sim -seed 1 -inputs log.json      # input log: a JSON array of commands
//	sim -seed 1 -bot reactive -bot-seed 123
//	sim -seed 1 -bot reactive -bot-seed 123 -breakdown
//
// The input log is the core's Command list, for example
// [{"tick":300,"type":"run","squad":1,"point":{"x":0,"y":0}},
// {"tick":310,"type":"buy","squad":1,"node":"recruit"}]. With -bot, a
// bot plays the run and the line is the same as that run's line in a batch's
// runs output, so a run of a batch can be replayed from its seed, bot, and
// bot seed.
//
// A batch plays bots over a seed range (package batch):
//
//	sim batch -config batch/configs/m1-two-bots.json -runs runs.jsonl -summary summary.json
//	sim batch -bots gather,reactive -seed-start 1 -seeds 2000 -bot-seed 1
//
// Fixed-script search optimizes a state-blind script and loadout over a
// training seed range (prototype-spec §6.1, §6.3):
//
//	sim search -train-seed-start 100001 -train-seeds 10 -search-seed 1 -budget 1000 -out fixed.json
//
// Full stage 1 judgment runs all seven §7.2 conditions (using a searched
// fixed script from -search-in or searching on the spot) plus the
// memorization test and per-bot attack/defend metrics:
//
//	sim stage1 -config batch/configs/m1-stage1.json -search-in fixed.json -code-version "$(git describe --always --dirty)"
//
// A failed condition is a result, not an error: the exit status stays 0.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"

	"github.com/witchcraze/g-iolite/batch"
	"github.com/witchcraze/g-iolite/bots"
	"github.com/witchcraze/g-iolite/core"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) > 0 {
		switch args[0] {
		case "batch":
			return runBatch(args[1:], stdout, stderr)
		case "search":
			return runSearch(args[1:], stdout, stderr)
		case "stage1":
			return runStage1(args[1:], stdout, stderr)
		}
	}
	fs := flag.NewFlagSet("sim", flag.ContinueOnError)
	fs.SetOutput(stderr)
	seed := fs.Uint64("seed", 1, "run seed")
	inputs := fs.String("inputs", "", "path to a JSON input log (empty: no commands)")
	bot := fs.String("bot", "", "bot that plays the run instead of an input log: "+kindList())
	botSeed := fs.Uint64("bot-seed", 0, "the bot's own seed (with -bot), as in a batch's runs output")
	breakdown := fs.Bool("breakdown", false, "print a human-readable numerical breakdown of the run")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintln(stderr, "sim: unexpected arguments:", fs.Args())
		return 2
	}
	if *bot != "" {
		if *inputs != "" {
			fmt.Fprintln(stderr, "sim: -bot and -inputs cannot be used together")
			return 2
		}
		r, _, err := batch.Play(bots.Kind(*bot), core.DefaultSetup(), *seed, *botSeed)
		if err != nil {
			fmt.Fprintln(stderr, "sim:", err)
			return 1
		}
		if *breakdown {
			if err := batch.WriteBreakdown(stdout, batch.BuildBreakdown(r)); err != nil {
				fmt.Fprintln(stderr, "sim:", err)
				return 1
			}
			return 0
		}
		b, err := batch.MarshalRun(r)
		return printLine(b, err, stdout, stderr)
	}
	var log []core.Command
	if *inputs != "" {
		b, err := os.ReadFile(*inputs)
		if err != nil {
			fmt.Fprintln(stderr, "sim:", err)
			return 1
		}
		if err := json.Unmarshal(b, &log); err != nil {
			fmt.Fprintln(stderr, "sim: input log:", err)
			return 1
		}
	}
	res, err := core.Run(core.Config{Seed: *seed}, log)
	if err != nil {
		fmt.Fprintln(stderr, "sim:", err)
		return 1
	}
	if *breakdown {
		if err := batch.WriteBreakdown(stdout, batch.BreakdownFromResult(res, log)); err != nil {
			fmt.Fprintln(stderr, "sim:", err)
			return 1
		}
		return 0
	}
	b, err := json.Marshal(res)
	return printLine(b, err, stdout, stderr)
}

func printLine(b []byte, err error, stdout, stderr io.Writer) int {
	if err != nil {
		fmt.Fprintln(stderr, "sim:", err)
		return 1
	}
	if _, err := fmt.Fprintln(stdout, string(b)); err != nil {
		return 1
	}
	return 0
}

func kindList() string {
	var s []string
	for _, k := range bots.Kinds() {
		s = append(s, string(k))
	}
	return strings.Join(s, ", ")
}

func runBatch(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("sim batch", flag.ContinueOnError)
	fs.SetOutput(stderr)
	configPath := fs.String("config", "", "batch configuration file (JSON); instead of the four flags below")
	botList := fs.String("bots", kindList(), "comma-separated bots")
	seedStart := fs.Uint64("seed-start", 1, "first run seed")
	seeds := fs.Int("seeds", 2000, "number of run seeds")
	botSeed := fs.Uint64("bot-seed", 1, "base mixed into every bot seed")
	runsPath := fs.String("runs", "", "write every run here as JSON Lines")
	summaryPath := fs.String("summary", "", "write the summary here as JSON")
	codeVersion := fs.String("code-version", "", "code version (commit) to record in the output")
	workers := fs.Int("workers", runtime.GOMAXPROCS(0), "runs played at once (does not change the output)")
	judge := fs.Bool("judge", false, "also print the first judgment of the stage 1 conditions (#20)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintln(stderr, "sim batch: unexpected arguments:", fs.Args())
		return 2
	}
	var cfg batch.Config
	if *configPath != "" {
		conflict := false
		fs.Visit(func(f *flag.Flag) {
			switch f.Name {
			case "bots", "seed-start", "seeds", "bot-seed":
				conflict = true
			}
		})
		if conflict {
			fmt.Fprintln(stderr, "sim batch: -config cannot be combined with -bots, -seed-start, -seeds, or -bot-seed")
			return 2
		}
		f, err := os.Open(*configPath)
		if err != nil {
			fmt.Fprintln(stderr, "sim batch:", err)
			return 1
		}
		cfg, err = batch.ReadConfig(f)
		f.Close()
		if err != nil {
			fmt.Fprintln(stderr, "sim batch:", err)
			return 1
		}
	} else {
		for _, k := range strings.Split(*botList, ",") {
			cfg.Bots = append(cfg.Bots, bots.Kind(strings.TrimSpace(k)))
		}
		cfg.SeedStart, cfg.SeedCount, cfg.BotSeed = *seedStart, *seeds, *botSeed
		if err := cfg.Validate(); err != nil {
			fmt.Fprintln(stderr, "sim batch:", err)
			return 2
		}
	}
	runs, err := batch.Execute(cfg, *workers)
	if err != nil {
		fmt.Fprintln(stderr, "sim batch:", err)
		return 1
	}
	h := batch.Header{Config: cfg, CodeVersion: *codeVersion}
	sum := batch.Summarize(h, runs)
	if err := writeFile(*runsPath, func(w io.Writer) error { return batch.WriteRuns(w, h, runs) }); err != nil {
		fmt.Fprintln(stderr, "sim batch:", err)
		return 1
	}
	if err := writeFile(*summaryPath, func(w io.Writer) error { return batch.WriteSummary(w, sum) }); err != nil {
		fmt.Fprintln(stderr, "sim batch:", err)
		return 1
	}
	if err := batch.WriteTable(stdout, sum); err != nil {
		return 1
	}
	if *judge {
		j, err := batch.Judge(cfg, runs)
		if err != nil {
			fmt.Fprintln(stderr, "sim batch:", err)
			return 1
		}
		fmt.Fprintln(stdout)
		if err := batch.WriteJudgment(stdout, j); err != nil {
			return 1
		}
	}
	return 0
}

func runSearch(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("sim search", flag.ContinueOnError)
	fs.SetOutput(stderr)
	trainStart := fs.Uint64("train-seed-start", 100001, "first training seed")
	trainCount := fs.Int("train-seeds", 10, "number of training seeds")
	searchSeed := fs.Uint64("search-seed", 1, "RNG seed for reproducible search")
	budget := fs.Int("budget", 1000, "number of candidate evaluations")
	workers := fs.Int("workers", runtime.GOMAXPROCS(0), "runs played at once (does not change the output)")
	outPath := fs.String("out", "", "write the search result here as JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintln(stderr, "sim search: unexpected arguments:", fs.Args())
		return 2
	}
	cfg := batch.SearchConfig{
		Unlocked:       core.DefaultSetup().Unlocked,
		TrainSeedStart: *trainStart,
		TrainSeedCount: *trainCount,
		SearchSeed:     *searchSeed,
		Budget:         *budget,
	}
	res, err := batch.SearchFixed(cfg, *workers)
	if err != nil {
		fmt.Fprintln(stderr, "sim search:", err)
		return 1
	}
	if err := writeFile(*outPath, func(w io.Writer) error {
		b, err := json.MarshalIndent(res, "", "  ")
		if err != nil {
			return err
		}
		_, err = w.Write(append(b, '\n'))
		return err
	}); err != nil {
		fmt.Fprintln(stderr, "sim search:", err)
		return 1
	}
	fmt.Fprintf(stdout, "fixed-script search: train seeds %d..%d (%d), search_seed=%d, budget=%d, best_median=%d, last_200_gain=%+d\n",
		cfg.TrainSeedStart, cfg.TrainSeedStart+uint64(cfg.TrainSeedCount)-1,
		cfg.TrainSeedCount, cfg.SearchSeed, res.Evaluated, res.BestMedianScore, res.Last200Gain)
	return 0
}

func runStage1(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("sim stage1", flag.ContinueOnError)
	fs.SetOutput(stderr)
	configPath := fs.String("config", "batch/configs/m1-stage1.json", "batch configuration file (JSON)")
	searchIn := fs.String("search-in", "", "path to a saved sim search JSON file (if empty, runs SearchFixed)")
	searchOut := fs.String("search-out", "", "optional path to save the search result JSON")
	trainStart := fs.Uint64("train-seed-start", 100001, "first training seed (when -search-in is empty)")
	trainCount := fs.Int("train-seeds", 10, "number of training seeds (when -search-in is empty)")
	searchSeed := fs.Uint64("search-seed", 1, "RNG seed for fixed-script search")
	budget := fs.Int("budget", 1000, "fixed-script search budget (when -search-in is empty)")
	memoStart := fs.Uint64("memo-seed-start", 200001, "first source seed for the memorization test")
	memoSeeds := fs.Int("memo-seeds", 20, "number of source seeds for the memorization test")
	memoBudget := fs.Int("memo-budget", 0, "optional per-seed search budget for memorization")
	runsPath := fs.String("runs", "", "write every run here as JSON Lines")
	summaryPath := fs.String("summary", "", "write the summary here as JSON")
	judgePath := fs.String("judgment-json", "", "write the stage 1 judgment here as JSON")
	codeVersion := fs.String("code-version", "", "code version (commit) to record in the output")
	workers := fs.Int("workers", runtime.GOMAXPROCS(0), "runs played at once (does not change the output)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintln(stderr, "sim stage1: unexpected arguments:", fs.Args())
		return 2
	}

	f, err := os.Open(*configPath)
	if err != nil {
		fmt.Fprintln(stderr, "sim stage1:", err)
		return 1
	}
	cfg, err := batch.ReadConfig(f)
	f.Close()
	if err != nil {
		fmt.Fprintln(stderr, "sim stage1:", err)
		return 1
	}

	var searchRes *batch.SearchResult
	if *searchIn != "" {
		b, err := os.ReadFile(*searchIn)
		if err != nil {
			fmt.Fprintln(stderr, "sim stage1:", err)
			return 1
		}
		var sr batch.SearchResult
		if err := json.Unmarshal(b, &sr); err != nil {
			fmt.Fprintln(stderr, "sim stage1: search-in:", err)
			return 1
		}
		searchRes = &sr
	} else if cfg.FixedScript == nil {
		sr, err := batch.SearchFixed(batch.SearchConfig{
			Unlocked:       cfg.RunSetup().Unlocked,
			TrainSeedStart: *trainStart,
			TrainSeedCount: *trainCount,
			SearchSeed:     *searchSeed,
			Budget:         *budget,
		}, *workers)
		if err != nil {
			fmt.Fprintln(stderr, "sim stage1:", err)
			return 1
		}
		searchRes = &sr
		if err := writeFile(*searchOut, func(w io.Writer) error {
			b, err := json.MarshalIndent(sr, "", "  ")
			if err != nil {
				return err
			}
			_, err = w.Write(append(b, '\n'))
			return err
		}); err != nil {
			fmt.Fprintln(stderr, "sim stage1:", err)
			return 1
		}
	}

	if searchRes != nil {
		st := searchRes.BestSetup
		sc := searchRes.BestScript
		cfg.FixedSetup = &st
		cfg.FixedScript = &sc
	}

	runs, err := batch.Execute(cfg, *workers)
	if err != nil {
		fmt.Fprintln(stderr, "sim stage1:", err)
		return 1
	}

	st := cfg.RunSetup()
	memo, err := batch.RunMemorization(batch.MemorizationConfig{
		SourceSeedStart: *memoStart,
		SourceSeedCount: *memoSeeds,
		BotSeed:         cfg.BotSeed,
		SearchSeed:      *searchSeed,
		PerSeedBudget:   *memoBudget,
		Setup:           &st,
	}, *workers)
	if err != nil {
		fmt.Fprintln(stderr, "sim stage1:", err)
		return 1
	}

	h := batch.Header{Config: cfg, CodeVersion: *codeVersion}
	sum := batch.Summarize(h, runs)
	if err := writeFile(*runsPath, func(w io.Writer) error { return batch.WriteRuns(w, h, runs) }); err != nil {
		fmt.Fprintln(stderr, "sim stage1:", err)
		return 1
	}
	if err := writeFile(*summaryPath, func(w io.Writer) error { return batch.WriteSummary(w, sum) }); err != nil {
		fmt.Fprintln(stderr, "sim stage1:", err)
		return 1
	}
	if err := batch.WriteTable(stdout, sum); err != nil {
		return 1
	}

	j, err := batch.JudgeStage1(cfg, runs, memo, searchRes)
	if err != nil {
		fmt.Fprintln(stderr, "sim stage1:", err)
		return 1
	}
	if err := writeFile(*judgePath, func(w io.Writer) error {
		b, err := json.MarshalIndent(j, "", "  ")
		if err != nil {
			return err
		}
		_, err = w.Write(append(b, '\n'))
		return err
	}); err != nil {
		fmt.Fprintln(stderr, "sim stage1:", err)
		return 1
	}
	fmt.Fprintln(stdout)
	if err := batch.WriteStage1Judgment(stdout, j); err != nil {
		return 1
	}
	return 0
}

// writeFile writes to path with write, unless path is empty.
func writeFile(path string, write func(io.Writer) error) error {
	if path == "" {
		return nil
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	w := bufio.NewWriter(f)
	if err := write(w); err != nil {
		f.Close()
		return err
	}
	if err := w.Flush(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
