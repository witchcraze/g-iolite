package batch

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"

	"github.com/witchcraze/g-iolite/bots"
	"github.com/witchcraze/g-iolite/core"
)

// Config is what to run.
type Config struct {
	Bots      []bots.Kind `json:"bots"`
	SeedStart uint64      `json:"seed_start"`
	SeedCount int         `json:"seed_count"`
	// BotSeed is the base of every bot seed (see BotSeed), so the same seed
	// range can be played with other bot random numbers.
	BotSeed uint64 `json:"bot_seed"`
	// Setup is the run setup every run plays, given to the core and to the
	// bots; nil plays core.DefaultSetup (the prototype's full unlock).
	Setup *core.Setup `json:"setup,omitempty"`
	// FixedSetup optionally overrides Setup for KindFixed (the loadout
	// chosen by SearchFixed, prototype-spec §6.1).
	FixedSetup *core.Setup `json:"fixed_setup,omitempty"`
	// FixedScript optionally supplies the searched FixedScript for KindFixed.
	FixedScript *bots.FixedScript `json:"fixed_script,omitempty"`
}

// RunSetup returns the setup the config plays.
func (c Config) RunSetup() core.Setup {
	if c.Setup != nil {
		return *c.Setup
	}
	return core.DefaultSetup()
}

// FixedRunSetup returns the setup used for KindFixed.
func (c Config) FixedRunSetup() core.Setup {
	if c.FixedSetup != nil {
		return *c.FixedSetup
	}
	return c.RunSetup()
}

// FixedRunScript returns the script used for KindFixed.
func (c Config) FixedRunScript() bots.FixedScript {
	if c.FixedScript != nil {
		return *c.FixedScript
	}
	return bots.DefaultFixedScript()
}

// ReadConfig reads a Config from JSON. Unknown fields are an error, so a
// misspelled field cannot silently fall back to a default.
func ReadConfig(r io.Reader) (Config, error) {
	var c Config
	d := json.NewDecoder(r)
	d.DisallowUnknownFields()
	if err := d.Decode(&c); err != nil {
		return Config{}, fmt.Errorf("batch: config: %w", err)
	}
	if d.More() {
		return Config{}, errors.New("batch: config: more than one JSON value")
	}
	return c, c.Validate()
}

// Validate reports a Config that cannot be run.
func (c Config) Validate() error {
	if len(c.Bots) == 0 {
		return errors.New("batch: config: no bots")
	}
	if err := c.RunSetup().Validate(); err != nil {
		return fmt.Errorf("batch: config: %w", err)
	}
	if c.FixedSetup != nil {
		if err := c.FixedSetup.Validate(); err != nil {
			return fmt.Errorf("batch: config: fixed_setup: %w", err)
		}
	}
	for i, k := range c.Bots {
		if _, err := bots.New(k, c.RunSetup(), 0); err != nil {
			return fmt.Errorf("batch: config: bot %q: %w", k, err)
		}
		for _, o := range c.Bots[:i] {
			if o == k {
				return fmt.Errorf("batch: config: bot %q listed twice", k)
			}
		}
	}
	if c.SeedCount <= 0 {
		return errors.New("batch: config: seed_count must be positive")
	}
	if c.SeedStart+uint64(c.SeedCount)-1 < c.SeedStart {
		return errors.New("batch: config: seed range overflows")
	}
	return nil
}

// BotSeed derives a bot's seed from the config's bot seed base and the
// bot's kind: FNV-1a over the two, finished with SplitMix64. It does not
// depend on the run seed, so a bot seed tells nothing about the run seed
// (rule 02 §1, #19 "so it cannot predict the simulation's random numbers").
// Every run of one bot in a batch uses the same bot seed; its random
// numbers still differ between runs because the bot draws them in answer
// to what it sees. Another base plays the same seeds with other bot random
// numbers.
func BotSeed(base uint64, kind bots.Kind) uint64 {
	const (
		offset = 14695981039346656037
		prime  = 1099511628211
	)
	h := uint64(offset)
	for v, i := base, 0; i < 8; i++ {
		h ^= v & 0xff
		h *= prime
		v >>= 8
	}
	for i := 0; i < len(kind); i++ {
		h ^= uint64(kind[i])
		h *= prime
	}
	h += 0x9E3779B97F4A7C15
	h = (h ^ (h >> 30)) * 0xBF58476D1CE4E5B9
	h = (h ^ (h >> 27)) * 0x94D049BB133111EB
	return h ^ (h >> 31)
}

// Run is one played run.
type Run struct {
	Bot     bots.Kind `json:"bot"`
	Seed    uint64    `json:"seed"`
	BotSeed uint64    `json:"bot_seed"`
	// CommandsPerMinute counts the commands the core accepted in each
	// calendar minute of the run (the minutes of the cap, prototype-spec
	// §5.1.11), from minute 0 to the minute the run ended.
	CommandsPerMinute    []int32 `json:"commands_per_minute"`
	MaxCommandsPerMinute int32   `json:"max_commands_per_minute"`
	// CapRejections counts commands discarded because the cap was used up.
	CapRejections int32 `json:"cap_rejections"`
	// AttackPerSecondAt12 is the summed attack per second (attack × 10 /
	// interval, as the view shows it) of every adventurer, downed ones
	// included, at 12:00; -1 when the run ended earlier. The boss's hit
	// points are 60 times its median in the boss-strength measurement
	// (prototype-spec §7.1, §5.2).
	AttackPerSecondAt12 int64 `json:"attack_per_second_at_12"`
	// Result holds the score, the tick the guild fell, and the minimal
	// record of #18 (loot by use, nest destroy times).
	Result core.Result `json:"result"`
}

// measureTick is the tick of AttackPerSecondAt12.
const measureTick = 12 * 60 * core.TicksPerSecond

// Play plays one run of a bot with a run setup and returns it with the
// input log the core recorded.
func Play(kind bots.Kind, setup core.Setup, runSeed, botSeed uint64) (Run, []core.Command, error) {
	if err := setup.Validate(); err != nil {
		return Run{}, nil, err
	}
	b, err := bots.New(kind, setup, botSeed)
	if err != nil {
		return Run{}, nil, err
	}
	run, inputs := playBotWithInputs(kind, setup, b, runSeed, botSeed)
	return run, inputs, nil
}

// PlayFixed plays one run of the fixed-script bot with an explicit setup and
// FixedScript and returns the run and its recorded input log.
func PlayFixed(setup core.Setup, script bots.FixedScript, runSeed uint64) (Run, []core.Command, error) {
	if err := setup.Validate(); err != nil {
		return Run{}, nil, err
	}
	b := bots.NewFixed(setup, script)
	run, inputs := playBotWithInputs(bots.KindFixed, setup, b, runSeed, 0)
	return run, inputs, nil
}

func playBotWithInputs(kind bots.Kind, setup core.Setup, b bots.Bot, runSeed, botSeed uint64) (Run, []core.Command) {
	s := core.New(core.Config{Seed: runSeed, Setup: &setup})
	perSecond := int64(-1)
	for !s.Over() {
		v := s.View()
		if v.Tick == measureTick {
			perSecond = attackPerSecond(&v)
		}
		s.Step(b.Act(&v))
	}
	res := s.Result()
	inputs := s.Inputs()
	run := Run{Bot: kind, Seed: runSeed, BotSeed: botSeed, Result: res, AttackPerSecondAt12: perSecond}
	run.CommandsPerMinute, run.CapRejections = commandsPerMinute(inputs, res)
	for _, n := range run.CommandsPerMinute {
		run.MaxCommandsPerMinute = max(run.MaxCommandsPerMinute, n)
	}
	return run, inputs
}

// attackPerSecond sums attack × 10 / interval over every adventurer.
func attackPerSecond(v *core.View) int64 {
	var sum int64
	for i := range v.Adventurers {
		a := &v.Adventurers[i]
		sum += a.Attack * core.TicksPerSecond / int64(max(a.Interval, 1))
	}
	return sum
}

// commandsPerMinute counts accepted commands per calendar minute: the
// commands given minus those the core discarded.
func commandsPerMinute(inputs []core.Command, res core.Result) ([]int32, int32) {
	const tpm = 60 * core.TicksPerSecond
	end := res.EndTick
	if end < 0 || end >= core.RunTicks {
		end = core.RunTicks - 1
	}
	per := make([]int32, end/tpm+1)
	for _, c := range inputs {
		if m := int(c.Tick / tpm); m < len(per) {
			per[m]++
		}
	}
	var capped int32
	for _, r := range res.Record.Rejected {
		if m := int(r.Tick / tpm); m < len(per) {
			per[m]--
		}
		if r.Reason == core.RejectCommandCap {
			capped++
		}
	}
	return per, capped
}

// Execute plays every seed of the range with every bot, using up to
// workers goroutines, and returns the runs ordered by seed and then by the
// bots' order in the config.
func Execute(cfg Config, workers int) ([]Run, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	n := cfg.SeedCount * len(cfg.Bots)
	runs := make([]Run, n)
	errs := make([]error, n)
	workers = max(1, min(workers, n))
	jobs := make(chan int)
	var wg sync.WaitGroup
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				kind := cfg.Bots[i%len(cfg.Bots)]
				seed := cfg.SeedStart + uint64(i/len(cfg.Bots))
				if kind == bots.KindFixed && (cfg.FixedSetup != nil || cfg.FixedScript != nil) {
					runs[i], _, errs[i] = PlayFixed(cfg.FixedRunSetup(), cfg.FixedRunScript(), seed)
				} else {
					runs[i], _, errs[i] = Play(kind, cfg.RunSetup(), seed, BotSeed(cfg.BotSeed, kind))
				}
			}
		}()
	}
	for i := range n {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return nil, err
		}
	}
	return runs, nil
}

// Header is the first line of the runs output and part of the summary: what
// was run and with which code, so any run can be replayed.
type Header struct {
	Config Config `json:"config"`
	// CodeVersion is the commit the caller passes in; empty when not given.
	CodeVersion string `json:"code_version"`
}

type runsLine struct {
	Type   string  `json:"type"`
	Header *Header `json:"header,omitempty"`
	*Run
}

// WriteRuns writes the header and then one run per line as JSON Lines.
// Every line has a "type": "header" for the first, "run" for the rest.
func WriteRuns(w io.Writer, h Header, runs []Run) error {
	enc := json.NewEncoder(w)
	if err := enc.Encode(runsLine{Type: "header", Header: &h}); err != nil {
		return err
	}
	for i := range runs {
		if err := enc.Encode(runsLine{Type: "run", Run: &runs[i]}); err != nil {
			return err
		}
	}
	return nil
}

// MarshalRun encodes one run as a line of the runs output, without the
// trailing newline. A single replayed run prints the same line.
func MarshalRun(r Run) ([]byte, error) {
	return json.Marshal(runsLine{Type: "run", Run: &r})
}
