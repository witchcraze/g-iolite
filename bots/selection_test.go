package bots

import (
	"flag"
	"fmt"
	"slices"
	"sync"
	"testing"

	"github.com/witchcraze/g-iolite/core"
)

var selection = flag.Bool("selection", false, "run the reactive bot's threshold selection (minutes; prints a table)")

// Selection seeds for the reactive bot's thresholds. They never overlap the
// judgment seeds (batch/configs/m1-two-bots.json, seeds 1–2000), so the
// thresholds are not fitted to the seeds they are judged on (#20).
const (
	selectionSeedStart = 100001
	selectionSeedCount = 200
	// selectionBotSeed is the bot seed of every selection run. It only
	// drives the reaction delays.
	selectionBotSeed = 1
)

// TestReactiveSelection compares the reactive bot's thresholds with each
// one halved and doubled over the selection seeds, and fails when a
// variant's median score is more than 5 % above the chosen thresholds'. It
// runs only with -selection:
//
//	docker compose run --rm go go test ./bots/ -run TestReactiveSelection -selection -v
func TestReactiveSelection(t *testing.T) {
	if !*selection {
		t.Skip("run with -selection")
	}
	d := defaultReactive
	variants := []struct {
		name string
		p    reactiveParams
	}{
		{"chosen", d},
		{"danger/2", reactiveParams{d.dangerSeconds / 2, d.safeSeconds, d.maxRaidSeconds}},
		{"danger*2", reactiveParams{d.dangerSeconds * 2, d.safeSeconds, d.maxRaidSeconds}},
		{"safe/2", reactiveParams{d.dangerSeconds, d.safeSeconds / 2, d.maxRaidSeconds}},
		{"safe*2", reactiveParams{d.dangerSeconds, d.safeSeconds * 2, d.maxRaidSeconds}},
		{"raid/2", reactiveParams{d.dangerSeconds, d.safeSeconds, d.maxRaidSeconds / 2}},
		{"raid*2", reactiveParams{d.dangerSeconds, d.safeSeconds, d.maxRaidSeconds * 2}},
	}
	medians := make([]int64, len(variants))
	for i, vr := range variants {
		scores, fell := selectionRuns(vr.p)
		medians[i] = scores[(len(scores)+1)/2-1]
		t.Log(fmt.Sprintf("%-9s danger %2d safe %2d raid %2d  median score %5d  median fell %s",
			vr.name, vr.p.dangerSeconds, vr.p.safeSeconds, vr.p.maxRaidSeconds, medians[i], clockOf(fell[(len(fell)+1)/2-1])))
	}
	for i := 1; i < len(variants); i++ {
		if medians[i]*100 > medians[0]*105 {
			t.Errorf("%s: median %d is more than 5 %% above the chosen %d", variants[i].name, medians[i], medians[0])
		}
	}
}

// selectionRuns plays the reactive bot with p over the selection seeds and
// returns the sorted scores and fall ticks.
func selectionRuns(p reactiveParams) ([]int64, []int64) {
	scores := make([]int64, selectionSeedCount)
	fell := make([]int64, selectionSeedCount)
	var wg sync.WaitGroup
	jobs := make(chan int)
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				b := newReactiveWith(p, selectionBotSeed)
				s := core.New(core.Config{Seed: selectionSeedStart + uint64(i)})
				for !s.Over() {
					v := s.View()
					s.Step(b.Act(&v))
				}
				r := s.Result()
				scores[i], fell[i] = r.Score, int64(r.FellTick)
			}
		}()
	}
	for i := range selectionSeedCount {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	slices.Sort(scores)
	slices.Sort(fell)
	return scores, fell
}

func clockOf(tick int64) string {
	const tps = core.TicksPerSecond
	return fmt.Sprintf("%d:%02d.%d", tick/(60*tps), tick/tps%60, tick%tps)
}
