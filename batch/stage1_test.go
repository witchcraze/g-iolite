package batch

import (
	"bytes"
	"reflect"
	"strings"
	"testing"

	"github.com/witchcraze/g-iolite/bots"
	"github.com/witchcraze/g-iolite/core"
)

func TestBreakdownSumsBackToResult(t *testing.T) {
	for _, kind := range bots.Kinds() {
		r, _, err := Play(kind, core.DefaultSetup(), 1, BotSeed(1, kind))
		if err != nil {
			t.Fatalf("Play(%s): %v", kind, err)
		}
		bd := BuildBreakdown(r)
		if bd.Score.Total != r.Result.Score {
			t.Errorf("%s: score breakdown total %d != result score %d", kind, bd.Score.Total, r.Result.Score)
		}
		if bd.Score.Kills+bd.Score.Nests+bd.Score.Boss != bd.Score.Total {
			t.Errorf("%s: score parts do not sum to total: %+v", kind, bd.Score)
		}
		if bd.Loot.EarnedTimeCenti+bd.Loot.EarnedKillsCenti != bd.Loot.EarnedTotalCenti {
			t.Errorf("%s: loot earned parts do not sum: %+v", kind, bd.Loot)
		}
		if bd.Loot.SpentTotalCenti+bd.Loot.RemainingCenti != bd.Loot.EarnedTotalCenti {
			t.Errorf("%s: loot spent (%d) + remaining (%d) != earned (%d)",
				kind, bd.Loot.SpentTotalCenti, bd.Loot.RemainingCenti, bd.Loot.EarnedTotalCenti)
		}
		if bd.Loot.RemainingWhole != r.Result.Loot {
			t.Errorf("%s: remaining whole loot %d != result loot %d", kind, bd.Loot.RemainingWhole, r.Result.Loot)
		}
		if bd.Commands.TotalAccepted != r.Result.Record.CommandsAccepted {
			t.Errorf("%s: commands per minute sum %d != accepted %d", kind, bd.Commands.TotalAccepted, r.Result.Record.CommandsAccepted)
		}
		if len(bd.Nests) != int(r.Result.NestsDestroyed) {
			t.Errorf("%s: breakdown nests %d != destroyed %d", kind, len(bd.Nests), r.Result.NestsDestroyed)
		}

		var buf bytes.Buffer
		if err := WriteBreakdown(&buf, bd); err != nil {
			t.Fatalf("WriteBreakdown(%s): %v", kind, err)
		}
		out := buf.String()
		for _, want := range []string{"score:", "nests & mid-bosses destroyed", "loot (whole.centi):", "commands per minute"} {
			if !strings.Contains(out, want) {
				t.Errorf("%s: WriteBreakdown missing %q", kind, want)
			}
		}
	}
}

func TestSearchFixedReproducible(t *testing.T) {
	cfg := SearchConfig{
		Unlocked:       core.DefaultSetup().Unlocked,
		TrainSeedStart: 100001,
		TrainSeedCount: 2,
		SearchSeed:     42,
		Budget:         12,
	}
	a, err := SearchFixed(cfg, 1)
	if err != nil {
		t.Fatal(err)
	}
	b, err := SearchFixed(cfg, 4)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(a, b) {
		t.Errorf("SearchFixed differs between workers=1 and workers=4:\n%+v\nvs\n%+v", a, b)
	}
	if a.Evaluated != cfg.Budget {
		t.Errorf("Evaluated = %d, want %d", a.Evaluated, cfg.Budget)
	}
	if err := a.BestSetup.Validate(); err != nil {
		t.Errorf("BestSetup invalid: %v", err)
	}
}

func TestMemorizationReplaysAbsoluteCoordinates(t *testing.T) {
	cfg := MemorizationConfig{
		SourceSeedStart: 200001,
		SourceSeedCount: 4,
		BotSeed:         1,
		SearchSeed:      1,
		PerSeedBudget:   0,
	}
	a, err := RunMemorization(cfg, 1)
	if err != nil {
		t.Fatal(err)
	}
	b, err := RunMemorization(cfg, 4)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(a, b) {
		t.Errorf("RunMemorization differs between workers=1 and workers=4")
	}
	if a.ReplayPairs != 4*3 {
		t.Errorf("ReplayPairs = %d, want 12", a.ReplayPairs)
	}
	if a.OrigScore.P50 <= 0 {
		t.Errorf("OrigScore.P50 = %d, want > 0", a.OrigScore.P50)
	}
}

func TestJudgeStage1Complete(t *testing.T) {
	cfg := Config{
		Bots:      bots.Kinds(),
		SeedStart: 1,
		SeedCount: 4,
		BotSeed:   1,
	}
	runs, err := Execute(cfg, 2)
	if err != nil {
		t.Fatal(err)
	}
	memo, err := RunMemorization(MemorizationConfig{
		SourceSeedStart: 200001,
		SourceSeedCount: 3,
		BotSeed:         1,
		SearchSeed:      1,
	}, 2)
	if err != nil {
		t.Fatal(err)
	}
	j, err := JudgeStage1(cfg, runs, memo, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(j.BotMetrics) != len(bots.Kinds()) {
		t.Errorf("BotMetrics = %d, want %d", len(j.BotMetrics), len(bots.Kinds()))
	}
	var buf bytes.Buffer
	if err := WriteStage1Judgment(&buf, j); err != nil {
		t.Fatal(err)
	}
	out := buf.String()
	for _, want := range []string{
		"1a. decision gap: median score reactive/gather",
		"1c. decision gap: median score reactive/fixed",
		"2a. defend alone (gather): median fall",
		"2d. defend alone (gather_mix): median fall",
		"3. nest value:",
		"4. memorization:",
		"5. job change alive:",
		"6. human vs agent:",
		"7. command count:",
		"attack & defend metrics per bot",
		"stage 1 judgment (#22):",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("WriteStage1Judgment missing %q\n%s", want, out)
		}
	}
}
