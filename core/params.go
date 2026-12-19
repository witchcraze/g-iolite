package core

import "github.com/witchcraze/g-iolite/core/content"

// The values of docs/design/prototype-spec.md §5.1, all 【仮】. Distances are
// in 1/100 of a second of enemy walking (§5.1.1), times in ticks.

const (
	// TicksPerSecond is the simulation rate (§5).
	TicksPerSecond = 10
	ticksPerMinute = 60 * TicksPerSecond
	// RunTicks is the 15-minute limit: the guild is destroyed when the run
	// reaches it (§2 rule 4, §5.1.5).
	RunTicks = 15 * ticksPerMinute
	maxStage = 14 // strength steps 0..14 (§5.1.4)

	// Map and placement (§5.1.1, §3.1, §5.1.6).
	MapHalfSize       = 12000
	guildMaxRadius    = 2000
	nestRingRadius    = 4000
	smallNestRadius   = 1200
	nestMinAngleGap   = 30 // nests closer than this many degrees are excluded
	nestForecastTicks = 15 * TicksPerSecond
	startOpenNests    = 4
	nestBaseHP        = 12000
	smallNestHP       = 5400

	// Combat (§5.1.2).
	enemySpeed       = 10
	adventurerSpeed  = 14
	attackRange      = 50
	nestAttackRange  = 100
	aggroRange       = 200
	guildReachRange  = 30
	attackInterval   = 10
	reviveTicks      = 20 * TicksPerSecond
	guildDurability  = 10000
	guildDamageRatio = 3 // an enemy reaching the guild removes attack×3

	// Spawning (§5.1.7, §5.1.8).
	firstWindowStart   = 5 * TicksPerSecond
	windowDecideAhead  = 5 * TicksPerSecond // the window is decided and marked this early
	startWindowTicks   = 10 * TicksPerSecond
	minWindowTicks     = 6 * TicksPerSecond
	windowStepTicks    = 1 * TicksPerSecond
	spawnPerWindow     = 3000 // in 1/1000 enemy at minute 0
	spawnGrowthPercent = 27   // per minute, compounded
	countEscPercent    = 15   // per "数が増える", added
	strongEscPoints    = 10
	strongMaxPercent   = 50
	swarmMin           = 5
	swarmMax           = 12
	detourRadius       = 3000
	detourAngle        = 60

	// Loot, in 1/100 loot (§5.1.1, §5.1.9, §5.1.3). The prices of the
	// upgrade tree are rows of the node table (core/content).
	lootPerTick        = 100 / TicksPerSecond
	nestLootBonus      = 65 // percent per destroyed nest, added
	recruitBaseCount   = 2  // the recruit price is the node's cost at this many adventurers
	upgradeStepPercent = 50 // of the base value per stage above 1

	// Mid-bosses and the boss (§3.1, §5.2).
	midBossRadius      = 7000
	midBossCount       = 3
	midBossMinAngleGap = 60
	bossRadius         = 10000
	bossForecastTicks  = 30 * TicksPerSecond
	bossNests          = 8                   // destroyed nests, mid-bosses counted
	bossLatestTick     = 10 * ticksPerMinute // the boss appears at the latest here
	bossScorePerSecond = 2                   // per second left when the boss falls

	// Effect conditions and heals (core/effects.go, §5.2).
	atGuildRadius    = 100
	orderStartTicks  = 5 * TicksPerSecond
	healInterval     = 2 * TicksPerSecond
	quickCastCap     = 25 // percent: attack interval reduction cap (at most 25% faster)
	splashMaxTargets = 4  // max extra enemies hit by one splash (nearest first)
	burstMaxTargets  = 3  // max enemies hit by one kill burst (nearest first)
	maxRevivePrices  = 60 // revival prices computed; at 20 % growth the last is about 56000 times the first

	// Squads and commands (§5.1.10, §5.1.11).
	SquadCount      = 4
	CommandsPerMin  = 30
	statStepPercent = 15 // per strength step, compounded (§5)
)

// JobID identifies a job: its index in the job table (core/content). In
// JSON it is the job's name.
type JobID uint8

// String returns the job's name.
func (j JobID) String() string {
	if int(j) < len(tables.Jobs) {
		return tables.Jobs[j].Name
	}
	return "unknown"
}

// MarshalText writes the job by name.
func (j JobID) MarshalText() ([]byte, error) { return []byte(j.String()), nil }

// EnemyKind identifies an enemy kind: its index in the enemy table
// (core/content). In JSON it is the kind's name.
type EnemyKind uint8

// String returns the kind's name.
func (k EnemyKind) String() string {
	if int(k) < len(tables.Enemies) {
		return tables.Enemies[k].Name
	}
	return "unknown"
}

// MarshalText writes the kind by name.
func (k EnemyKind) MarshalText() ([]byte, error) { return []byte(k.String()), nil }

// tables are the content tables the run plays with.
var tables = content.Default()

// The enemy kinds the core refers to by name. mustIndex panics at start-up
// when a table lacks one; the content tests catch that first.
var (
	EnemyNormal   = EnemyKind(mustIndex(tables.EnemyIndex("normal")))
	EnemyStrong   = EnemyKind(mustIndex(tables.EnemyIndex("strong")))
	EnemyFortress = EnemyKind(mustIndex(tables.EnemyIndex("fortress")))
	EnemyHeavy    = EnemyKind(mustIndex(tables.EnemyIndex("heavy")))
	EnemyBoss     = EnemyKind(mustIndex(tables.EnemyIndex("boss")))

	nodeRecruit   = mustIndex(tables.NodeOfKind(content.NodeRecruit))
	nodeUpgrade   = mustIndex(tables.NodeOfKind(content.NodeUpgrade))
	nodeJobChange = mustIndex(tables.NodeOfKind(content.NodeJobChange))
	nodeRevive    = mustIndex(tables.NodeOfKind(content.NodeRevive))
)

func mustIndex(i int) int {
	if i < 0 {
		panic("core: the content tables lack a row the core needs")
	}
	return i
}

func recruitNode() *content.Node { return &tables.Nodes[nodeRecruit] }

// midBossKinds are the mid-boss kinds placed at random (prototype-spec
// §3.4).
var midBossKinds = []EnemyKind{EnemyFortress, EnemyHeavy}

// Escalation is what destroying a nest does to future spawns (§5.1.8).
type Escalation uint8

const (
	EscalationCount    Escalation = iota // 数が増える
	EscalationInterval                   // 間隔が縮む
	EscalationStrong                     // 強い種類が混ざる
)

// String returns the escalation's name.
func (e Escalation) String() string {
	switch e {
	case EscalationCount:
		return "count"
	case EscalationInterval:
		return "interval"
	case EscalationStrong:
		return "strong"
	}
	return "unknown"
}

// Per-mille multiplier tables, compounded and rounded down per step.
var (
	statMult    = compound(statStepPercent, maxStage)    // strength step
	spawnMult   = compound(spawnGrowthPercent, maxStage) // spawn per minute
	recruitMult = compound(int64(recruitNode().Growth), int(recruitNode().Limit))
	// reviveMult grows per revival bought in the run; more revivals than
	// this keep the last value, which no run can afford, so the price
	// never overflows.
	reviveMult = compound(int64(tables.Nodes[nodeRevive].Growth), maxRevivePrices)
)

// stageAt is the enemy strength step at a tick: the elapsed minute, 0..14.
func stageAt(tick int32) int32 {
	s := tick / ticksPerMinute
	if s > maxStage {
		s = maxStage
	}
	return s
}

// openNestTarget is how many nests are open or forecast at a tick (§5.1.6).
func openNestTarget(tick int32) int {
	switch {
	case tick >= 10*ticksPerMinute:
		return 6
	case tick >= 5*ticksPerMinute:
		return 5
	}
	return startOpenNests
}

// bandPercent picks a percentage by the time band of §5.1.7.
func bandPercent(tick int32, early, middle, late int32) int32 {
	switch {
	case tick >= 10*ticksPerMinute:
		return late
	case tick >= 5*ticksPerMinute:
		return middle
	}
	return early
}

// adventurerStats returns max hit points and attack of a job at an upgrade
// stage (stage 1 is the start, §5.1.3).
func adventurerStats(job JobID, stage int32) (hp, attack int64) {
	d := &tables.Jobs[job]
	f := int64(100 + upgradeStepPercent*(stage-1))
	return d.HP * f / 100, d.Attack * f / 100
}

// recruitCost is the cost, in whole loot, of adding one adventurer to n.
func recruitCost(n int) int64 {
	k := n - recruitBaseCount
	if k < 0 {
		k = 0
	}
	if k >= len(recruitMult) {
		k = len(recruitMult) - 1
	}
	return recruitNode().Cost * recruitMult[k] / 1000
}

// reviveCost is the cost, in whole loot, of an instant revival with n
// adventurers after uses revivals in the run: the node's percentage of the
// recruit price, growing per use (§4.1).
func reviveCost(n int, uses int32) int64 {
	k := min(int(uses), len(reviveMult)-1)
	return recruitCost(n) * tables.Nodes[nodeRevive].Cost / 100 * reviveMult[k] / 1000
}
