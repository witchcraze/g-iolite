// Command sim plays one run of the headless simulation and prints its
// result as one JSON line (docs/architecture/0001).
//
//	sim -seed 1                  # empty input log
//	sim -seed 1 -inputs log.json # input log: a JSON array of commands
//
// The input log is the core's Command list, for example
// [{"tick":300,"type":"run","squad":1,"point":{"x":0,"y":0}}]. Bots and the batch
// runner come with a later Issue.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"

	"github.com/witchcraze/g-iolite/core"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("sim", flag.ContinueOnError)
	fs.SetOutput(stderr)
	seed := fs.Uint64("seed", 1, "run seed")
	inputs := fs.String("inputs", "", "path to a JSON input log (empty: no commands)")
	if err := fs.Parse(args); err != nil {
		return 2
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
	if err != nil {
		fmt.Fprintln(stderr, "sim:", err)
		return 1
	}
	if _, err := fmt.Fprintln(stdout, string(b)); err != nil {
		return 1
	}
	return 0
}
