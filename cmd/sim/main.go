// Command sim is the headless simulation tool (docs/architecture/0001,
// 0002 §2). It plays one run, or a batch of bots over many seeds.
//
// One run plays the full-unlock setup (core.DefaultSetup) and prints its
// result as one JSON line:
//
//	sim -seed 1                       # empty input log
//	sim -seed 1 -inputs log.json      # input log: a JSON array of commands
//	sim -seed 1 -bot reactive -bot-seed 123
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
// It prints a table of each bot's median and spread to standard output,
// and, when asked, writes every run as JSON Lines (-runs) and the summary
// as JSON (-summary). -config and the -bots, -seed-start, -seeds, and
// -bot-seed flags are two ways to give the same configuration; use one.
// -code-version records the code version in the output, for example
// -code-version "$(git describe --always --dirty)". -workers sets how many runs play
// at once; it never changes the output.
//
// A batch configuration may give a run setup ("setup"); without one it plays
// core.DefaultSetup. batch/configs/m1-first-play.json plays the first-play
// state and m1-boss-target.json measures the boss strength (prototype-spec
// §5.2, §7.1).
//
// -judge adds the first judgment of the stage 1 conditions (#20, with the
// win check of #21) after the table: each condition, its value, the
// threshold, and pass or fail. The
// batch must play both the gather and the reactive bot. The judgment of
// record runs the checked-in configuration:
//
//	sim batch -config batch/configs/m1-two-bots.json -judge -code-version "$(git describe --always --dirty)"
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
	if len(args) > 0 && args[0] == "batch" {
		return runBatch(args[1:], stdout, stderr)
	}
	fs := flag.NewFlagSet("sim", flag.ContinueOnError)
	fs.SetOutput(stderr)
	seed := fs.Uint64("seed", 1, "run seed")
	inputs := fs.String("inputs", "", "path to a JSON input log (empty: no commands)")
	bot := fs.String("bot", "", "bot that plays the run instead of an input log: "+kindList())
	botSeed := fs.Uint64("bot-seed", 0, "the bot's own seed (with -bot), as in a batch's runs output")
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
