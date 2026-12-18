package core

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
	nestBaseHP        = 25000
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
	spawnGrowthPercent = 25   // per minute, compounded
	countEscPercent    = 15   // per "数が増える", added
	strongEscPoints    = 10
	strongMaxPercent   = 50
	swarmMin           = 5
	swarmMax           = 12
	detourRadius       = 3000
	detourAngle        = 60

	// Loot, in 1/100 loot (§5.1.1, §5.1.9, §5.1.3).
	lootPerTick         = 100 / TicksPerSecond
	nestLootBonus       = 15 // percent per destroyed nest, added
	recruitBaseCost     = 30
	recruitGrowth       = 12 // percent per adventurer, compounded
	upgradeCostPerStage = 3
	maxAdventurers      = 40
	startAdventurers    = 2
	upgradeStepPercent  = 50 // of the base value per stage above 1

	// Squads and commands (§5.1.10, §5.1.11).
	SquadCount      = 4
	CommandsPerMin  = 30
	statStepPercent = 15 // per strength step, compounded (§5)
)

// JobID identifies a job. The slice includes one job (Issue #18); later
// Issues add jobs as rows of jobDefs.
type JobID uint8

const (
	JobWarrior JobID = iota
)

type jobDef struct {
	name   string
	hp     int64
	attack int64
}

var jobDefs = [...]jobDef{
	JobWarrior: {name: "warrior", hp: 900, attack: 90},
}

// String returns the job's name.
func (j JobID) String() string {
	if int(j) < len(jobDefs) {
		return jobDefs[j].name
	}
	return "unknown"
}

// EnemyKind identifies an enemy type (§5.1.4).
type EnemyKind uint8

const (
	EnemyNormal EnemyKind = iota
	EnemyStrong
)

type enemyDef struct {
	name    string
	hp      int64
	attack  int64
	lootMul int64
}

var enemyDefs = [...]enemyDef{
	EnemyNormal: {name: "normal", hp: 200, attack: 40, lootMul: 1},
	EnemyStrong: {name: "strong", hp: 600, attack: 80, lootMul: 3},
}

// String returns the kind's name.
func (k EnemyKind) String() string {
	if int(k) < len(enemyDefs) {
		return enemyDefs[k].name
	}
	return "unknown"
}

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
	statMult    = compound(statStepPercent, maxStage)       // strength step
	spawnMult   = compound(spawnGrowthPercent, maxStage)    // spawn per minute
	recruitMult = compound(recruitGrowth, maxAdventurers-1) // by adventurers above 2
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
	d := jobDefs[job]
	f := int64(100 + upgradeStepPercent*(stage-1))
	return d.hp * f / 100, d.attack * f / 100
}

// recruitCost is the cost, in whole loot, of adding one adventurer to n.
func recruitCost(n int) int64 {
	k := n - startAdventurers
	if k < 0 {
		k = 0
	}
	if k >= len(recruitMult) {
		k = len(recruitMult) - 1
	}
	return recruitBaseCost * recruitMult[k] / 1000
}
