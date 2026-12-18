// Command sim will run the simulation and bots headlessly and write the
// results as JSON Lines or CSV (docs/architecture/0001). There is no
// simulation yet, so it only reports that.
package main

import (
	"fmt"
	"io"
	"os"
)

func main() {
	os.Exit(run(os.Stdout))
}

func run(stdout io.Writer) int {
	if _, err := fmt.Fprintln(stdout, "sim: no simulation yet"); err != nil {
		return 1
	}
	return 0
}
