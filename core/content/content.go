// Package content holds the content of a run as tables: jobs, abilities,
// the nodes of the in-run upgrade tree, and enemy kinds
// (docs/architecture/0002-implementation-architecture.md §5.1).
//
// Every row is built from a closed set of effect kinds, condition kinds,
// and tags, with integer values and no display names. The simulation core
// knows what each kind means; a new row usually needs no code, and a new
// kind needs code and tests in the core. The default tables are in
// default.go, and check.go holds the checks every CI run makes on them
// (0002 §5.2).
//
// The package imports only the Go standard library, so that both the core
// and, later, core/meta can use it (0002 §2).
package content

// Tag marks adventurers and enemies so that conditions and effects can
// name them (0002 §5.1). Tags are bits; a set of tags is their OR.
type Tag uint16

const (
	TagWarrior Tag = 1 << iota
	TagArcher
	TagMage
	TagPriest
	TagNest
	TagMidBoss
	TagBoss
	// tagEnd is one past the last tag.
	tagEnd
)

// Has reports whether t holds every tag of u.
func (t Tag) Has(u Tag) bool { return t&u == u }

// Any reports whether t holds any tag of u.
func (t Tag) Any(u Tag) bool { return t&u != 0 }

// EffectKind is what an effect does. The value fields an effect uses are
// listed with each kind; the others stay 0.
type EffectKind uint8

const (
	// EffDamageTaken: Amount % less damage taken.
	EffDamageTaken EffectKind = iota + 1
	// EffSpeed: Amount % faster movement.
	EffSpeed
	// EffRange: Amount is added to the attack range.
	EffRange
	// EffDamageVsTag: Amount % more damage to targets with any tag of Tag.
	EffDamageVsTag
	// EffSlowOnHit: an enemy hit moves Amount % slower for Ticks ticks.
	EffSlowOnHit
	// EffSplash: each hit also deals Amount % of its damage to the other
	// enemies within Radius of the target.
	EffSplash
	// EffKillBurst: when an enemy this adventurer hit dies, Amount % of its
	// attack hits the enemies within Radius of where it died.
	EffKillBurst
	// EffQuickCast: the attack interval is Amount % shorter for each
	// upgrade step above 1, at most half as long.
	EffQuickCast
	// EffTaunt: enemies within Radius pick this adventurer first.
	EffTaunt
	// EffHeal: every heal interval, heals Amount % of its attack to the
	// most injured ally within Radius. Several heals of one adventurer do
	// not add up; the largest counts.
	EffHeal
	// EffGuardAura: allies with any tag of Tag within Radius take Amount %
	// less damage. Several auras do not add up; the largest counts.
	EffGuardAura
	// effectEnd is one past the last kind.
	effectEnd
)

// Condition says when an effect is on. The core fixes what each condition
// means (core/effects.go).
type Condition uint8

const (
	// CondAlways: always on.
	CondAlways Condition = iota
	// CondHolding: the adventurer reached its squad's destination and is
	// standing on it.
	CondHolding
	// CondAtGuild: the adventurer is within 1 s of the guild centre.
	CondAtGuild
	// CondOrderStart: the first 5 s after its squad got a move order.
	CondOrderStart
	// CondRunning: the squad's order is a move without fighting and the
	// adventurer has not reached the destination yet.
	CondRunning
	// condEnd is one past the last condition.
	condEnd
)

// Effect is one effect of a job or an ability.
type Effect struct {
	Kind   EffectKind
	Cond   Condition
	Tag    Tag
	Amount int32
	Radius int32
	Ticks  int32
}

// Job is a job adventurers have (prototype-spec §4.2). Distances are in
// 1/100 s of enemy walking and times in ticks, as in the core.
type Job struct {
	Name     string
	Tag      Tag
	HP       int64
	Attack   int64
	Range    int32
	Interval int32 // ticks between attacks; lower is better
	Effects  []Effect
}

// Ability is an ability a job is given in the loadout (prototype-spec
// §4.2). Any ability may go to any job.
type Ability struct {
	Name    string
	Effects []Effect
}

// NodeKind is what a node of the in-run upgrade tree buys. Each kind reads
// the node's values as listed.
type NodeKind uint8

const (
	// NodeRecruit adds one adventurer of the squad's job. Cost is the
	// price at 2 adventurers, Growth the % it grows per adventurer
	// (compounded), Limit the most adventurers.
	NodeRecruit NodeKind = iota + 1
	// NodeUpgrade raises every member of the squad one step. Cost is the
	// price per member and current step.
	NodeUpgrade
	// NodeJobChange changes one member of the squad to a job. Cost is the
	// price; the member stops for StopTicks.
	NodeJobChange
	// NodeRevive brings back one downed member of the squad where it fell.
	// Cost is the price as a % of the current recruit price, Growth the %
	// it grows per use in the run (compounded).
	NodeRevive
	// nodeEnd is one past the last kind.
	nodeEnd
)

// Node is a node of a squad's in-run upgrade tree (prototype-spec §4.1).
type Node struct {
	Name      string
	Kind      NodeKind
	Cost      int64
	Growth    int32
	Limit     int32
	StopTicks int32
}

// Role is how an enemy kind behaves.
type Role uint8

const (
	// RoleNormal walks from its nest to the guild and fights adventurers
	// on the way (prototype-spec §5.1.2).
	RoleNormal Role = iota + 1
	// RoleFortress stands still, never attacks, and puts out escorts
	// (守りの固い巣, §3.4).
	RoleFortress
	// RoleHeavy patrols around its place and chases adventurers that come
	// near (重装の種族, §3.4).
	RoleHeavy
	// RoleBoss stands where it appears, attacks adventurers in range, and
	// puts out escorts (§3.1).
	RoleBoss
	// roleEnd is one past the last role.
	roleEnd
)

// Enemy is an enemy kind. Loot is a multiple of the base kill loot for a
// normal enemy and whole loot for a mid-boss. When Scales is set, hit
// points and attack grow with the strength step at which it appears.
type Enemy struct {
	Name     string
	Tag      Tag
	Role     Role
	HP       int64
	Attack   int64
	Range    int32
	Interval int32
	Speed    int32 // per tick
	Loot     int64
	Scales   bool

	// Escorts (fortress, boss): every EscortEvery ticks, put out
	// EscortCount of EscortKind, keeping at most EscortMax alive. Escorts
	// stay within Leash of their owner.
	EscortKind  string
	EscortEvery int32
	EscortCount int32
	EscortMax   int32

	// Patrol and chase (heavy): walk a square of radius Patrol around its
	// place, chase adventurers within Chase of itself while they stay
	// within Leash of its place.
	Patrol int32
	Chase  int32
	Leash  int32
}

// Set is one complete set of tables. Rows are referred to by name.
type Set struct {
	Jobs      []Job
	Abilities []Ability
	Nodes     []Node
	Enemies   []Enemy
}

// JobIndex returns the index of the job with that name, or -1.
func (s *Set) JobIndex(name string) int {
	for i := range s.Jobs {
		if s.Jobs[i].Name == name {
			return i
		}
	}
	return -1
}

// AbilityIndex returns the index of the ability with that name, or -1.
func (s *Set) AbilityIndex(name string) int {
	for i := range s.Abilities {
		if s.Abilities[i].Name == name {
			return i
		}
	}
	return -1
}

// NodeIndex returns the index of the node with that name, or -1.
func (s *Set) NodeIndex(name string) int {
	for i := range s.Nodes {
		if s.Nodes[i].Name == name {
			return i
		}
	}
	return -1
}

// NodeOfKind returns the index of the first node of a kind, or -1.
func (s *Set) NodeOfKind(k NodeKind) int {
	for i := range s.Nodes {
		if s.Nodes[i].Kind == k {
			return i
		}
	}
	return -1
}

// EnemyIndex returns the index of the enemy kind with that name, or -1.
func (s *Set) EnemyIndex(name string) int {
	for i := range s.Enemies {
		if s.Enemies[i].Name == name {
			return i
		}
	}
	return -1
}
