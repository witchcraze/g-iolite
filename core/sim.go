package core

import (
	"errors"
	"slices"

	"github.com/witchcraze/g-iolite/core/content"
)

// Config is the input of a run besides the command log
// (docs/architecture/0002 §3.1): the run seed and the run setup.
type Config struct {
	Seed uint64 `json:"seed"`
	// Setup is the loadout and unlock results; nil plays DefaultSetup.
	Setup *Setup `json:"setup,omitempty"`
}

// setup returns the setup the config plays.
func (c Config) setup() Setup {
	if c.Setup != nil {
		return *c.Setup
	}
	return DefaultSetup()
}

// Validate reports a config that cannot be played (see Setup.Validate).
func (c Config) Validate() error { return c.setup().Validate() }

type adventurer struct {
	id       int32
	job      JobID
	squad    int32
	stage    int32
	pos      Vec
	hp       int64
	maxHP    int64
	attack   int64
	cooldown int32
	healCD   int32
	downed   bool
	reviveAt int32
	// stopUntil: a changed job stops the adventurer until this tick.
	stopUntil int32
	// arrived is set when the adventurer reaches its squad's destination;
	// a new order, a revival, and a recruit clear it.
	arrived bool
}

type enemy struct {
	id       int32
	kind     EnemyKind
	stage    int32
	nest     int32 // the nest it came from; 0 for enemies that do not walk to the guild
	pos      Vec
	hp       int64
	maxHP    int64
	attack   int64
	cooldown int32
	// A detouring enemy walks to waypoint first (prototype-spec §5.1.7).
	detour   bool
	waypoint Vec
	// owner is the fortress or boss that put out this escort; an escort
	// stays near home and follows adventurers only within leash of it. 0
	// for other enemies.
	owner int32
	home  Vec
	leash int32
	// A heavy patrols the corners of a square around home; leg is the
	// next corner.
	leg int32
	// A slowed enemy moves slowPct % slower until slowUntil.
	slowUntil int32
	slowPct   int32
	// nextEscort is the tick a fortress or the boss next puts out escorts.
	nextEscort int32
}

type nest struct {
	id        int32
	small     bool
	angle     int32 // direction from the guild
	pos       Vec
	open      bool
	opensAt   int32
	destroyed bool
	hp        int64
	maxHP     int64
}

// spawn is a decided appearance: a swarm of count enemies, or one enemy.
type spawn struct {
	tick     int32
	nest     int32
	swarm    bool
	detour   int32 // 0 straight, -1 or +1 the side of the detour
	kinds    []EnemyKind
	position Vec
}

// Boss states.
const (
	bossNone = iota
	bossForecast
	bossPresent
	bossDead
)

// Sim is one run. Create it with New, then call Step once per tick with
// that tick's commands until Over reports true. Run does the same from a
// recorded input log.
type Sim struct {
	cfg   Config
	setup resolved
	tick  int32
	over  bool
	won   bool

	rngPlace, rngSpawn, rngEsc, rngMid, rngBoss rng

	guild   Vec
	guildHP int64

	nests     []nest
	advs      []adventurer
	enemies   []enemy
	squads    [SquadCount]Order
	orderTick [SquadCount]int32
	pending   []spawn

	nextAdvID, nextEnemyID, nextNestID int32

	// Spawning state (prototype-spec §5.1.7, §5.1.8).
	nextWindow int32 // start tick of the next window to decide
	windowLen  int32
	carry      int64 // in 1/1000 enemy
	countEsc   int32
	strongPct  int32

	// The boss (§3.1, §5.2).
	bossState int
	bossPos   Vec
	bossAt    int32 // the tick it appears (forecast) or appeared

	loot      int64 // in 1/100 loot
	kills     int32
	destroyed int32
	revivals  int32
	fellTick  int32
	endTick   int32

	cmdMinute, cmdUsed int32

	inputs []Command
	rec    Record
	hash   uint64

	// Scratch buffers reused every tick.
	moves    []Vec
	reached  []bool
	assigned []int64
	healed   []int64
	nestDmg  []int64
	st       []stats
	takenPM  []int64
	hitOf    []int32 // per adventurer: the enemy id it hit this tick, or 0
	bursts   []burst
}

type burst struct {
	pos    Vec
	dmg    int64
	radius int64
}

// New starts a run: the guild, the small nest and three ring nests open,
// three mid-bosses on their ring, the starting party in its squads, and
// every squad moving, with fighting, to the guild centre (prototype-spec
// §5.1, §5.2). The config must be valid (Config.Validate); New panics
// otherwise. Run checks it and returns the error instead.
func New(cfg Config) *Sim {
	setup, err := cfg.setup().resolve()
	if err != nil {
		panic(err)
	}
	s := &Sim{
		cfg:        cfg,
		setup:      setup,
		rngPlace:   newStream(cfg.Seed, streamPlacement),
		rngSpawn:   newStream(cfg.Seed, streamSpawn),
		rngEsc:     newStream(cfg.Seed, streamEscalation),
		rngMid:     newStream(cfg.Seed, streamMidBoss),
		rngBoss:    newStream(cfg.Seed, streamBoss),
		guildHP:    guildDurability,
		nextWindow: firstWindowStart,
		windowLen:  startWindowTicks,
		fellTick:   -1,
		endTick:    -1,
		hash:       fnvOffset,
	}
	s.rec.LootSpent = make([]NodeSpend, len(tables.Nodes))
	for i := range tables.Nodes {
		s.rec.LootSpent[i].Node = tables.Nodes[i].Name
	}
	s.rec.GuildFellTick, s.rec.EndTick = -1, -1
	s.rec.BossForecastTick, s.rec.BossAppearTick, s.rec.BossKillTick = -1, -1, -1
	r := isqrt(int64(s.rngPlace.intn(guildMaxRadius * guildMaxRadius)))
	s.guild = polar(Vec{}, r, s.rngPlace.intn(360))
	s.event(evStart, int64(s.guild.X), int64(s.guild.Y))

	// The small nest (§5.1.6), then the ring nests, all open from the start.
	s.newNest(true)
	for len(s.nests) < startOpenNests {
		s.newNest(false)
	}
	for i := range s.nests {
		s.openNest(&s.nests[i])
	}
	s.placeMidBosses()
	for q := range s.squads {
		s.squads[q] = Order{Kind: OrderMove, Point: s.guild}
		s.orderTick[q] = -orderStartTicks
	}
	for _, m := range setup.start {
		s.addAdventurer(m.Squad, JobID(tables.JobIndex(m.Job)))
	}
	return s
}

// ErrInputOrder is returned by Run when the input log is not ordered by
// tick or has a negative tick.
var ErrInputOrder = errors.New("core: input log ticks must be non-negative and non-decreasing")

// Run plays a whole run from an input log and returns its result. Commands
// on the tick the run ends are still applied, because commands come first
// in a step; commands after the run ends are ignored.
func Run(cfg Config, inputs []Command) (Result, error) {
	if err := cfg.Validate(); err != nil {
		return Result{}, err
	}
	for i, c := range inputs {
		if c.Tick < 0 || (i > 0 && c.Tick < inputs[i-1].Tick) {
			return Result{}, ErrInputOrder
		}
	}
	s := New(cfg)
	i := 0
	for !s.Over() {
		j := i
		for j < len(inputs) && inputs[j].Tick == s.tick {
			j++
		}
		s.Step(inputs[i:j])
		i = j
	}
	return s.Result(), nil
}

// Tick is the number of the next tick Step will play.
func (s *Sim) Tick() int32 { return s.tick }

// Over reports whether the run has ended.
func (s *Sim) Over() bool { return s.over }

// Inputs returns a copy of the input log so far, every command stamped with
// the tick it was given at. Replaying it with Run gives the same result.
func (s *Sim) Inputs() []Command {
	out := make([]Command, len(s.inputs))
	copy(out, s.inputs)
	for i := range out {
		if out[i].Point != nil {
			p := *out[i].Point
			out[i].Point = &p
		}
	}
	return out
}

// Step plays one tick with the commands given for it, in this order:
// commands, nest forecast and opening, the boss's forecast and appearance,
// deciding a window, spawning, escorts, cooldowns, destinations, movement,
// heals and attacks, downs, kills, destroyed nests and mid-bosses, the boss
// falling, arrivals at the guild, revival, and loot from time
// (prototype-spec §5.1.11, §5.2).
func (s *Sim) Step(cmds []Command) {
	if s.over {
		return
	}
	for i, c := range cmds {
		c.Tick = s.tick
		if c.Point != nil {
			p := *c.Point
			c.Point = &p
		}
		s.inputs = append(s.inputs, c)
		s.command(i, c)
	}
	s.updateNests()
	s.updateBoss()
	s.decideWindow()
	s.spawnDue()
	s.spawnEscorts()
	s.coolDown()
	s.move()
	s.attack()
	if s.won {
		s.endRun(s.tick, endBoss)
		return
	}
	if s.arrive() {
		return
	}
	s.revive()
	s.loot += lootPerTick
	s.rec.LootTime += lootPerTick

	s.tick++
	if s.tick >= RunTicks {
		s.endRun(RunTicks, endTime)
	}
}

// How a run ends.
const (
	endFall = iota
	endTime
	endBoss
)

func (s *Sim) endRun(tick int32, how int) {
	s.over = true
	s.endTick = tick
	s.rec.EndTick = tick
	if how == endBoss {
		s.event(evWin, int64(tick))
		return
	}
	s.fellTick = tick
	s.rec.GuildFellTick = tick
	s.rec.DestroyedByTime = how == endTime
	s.event(evFall, int64(tick), int64(s.guildHP))
}

func (s *Sim) addAdventurer(squad int32, job JobID) {
	s.nextAdvID++
	hp, atk := adventurerStats(job, 1)
	s.advs = append(s.advs, adventurer{
		id: s.nextAdvID, job: job, squad: squad, stage: 1,
		pos: s.guild, hp: hp, maxHP: hp, attack: atk,
	})
	s.event(evRecruit, int64(s.nextAdvID), int64(squad), int64(job))
}

func (s *Sim) nestByID(id int32) *nest {
	if id < 1 || int(id) > len(s.nests) {
		return nil
	}
	return &s.nests[id-1]
}

// newNest forecasts a nest at a random free direction (prototype-spec
// §5.1.6). Ids follow the order of forecast, so nests[id-1] is nest id.
func (s *Sim) newNest(small bool) *nest {
	var free [360]int32
	n := int32(0)
	for d := int32(0); d < 360; d++ {
		ok := true
		for i := range s.nests {
			o := &s.nests[i]
			if !o.destroyed && angleDiff(d, o.angle) < nestMinAngleGap {
				ok = false
				break
			}
		}
		if ok {
			free[n] = d
			n++
		}
	}
	// At most 5 other nests exclude 59 directions each, so n > 0.
	angle := free[s.rngPlace.intn(n)]
	r := int64(nestRingRadius)
	if small {
		r = smallNestRadius
	}
	s.nextNestID++
	s.nests = append(s.nests, nest{
		id: s.nextNestID, small: small, angle: angle,
		pos: polar(s.guild, r, angle), opensAt: s.tick + nestForecastTicks,
	})
	nn := &s.nests[len(s.nests)-1]
	s.event(evNestForecast, int64(nn.id), int64(angle))
	return nn
}

func (s *Sim) openNest(n *nest) {
	n.open = true
	n.opensAt = s.tick
	if n.small {
		n.maxHP = smallNestHP
	} else {
		n.maxHP = nestBaseHP * statMult[stageAt(s.tick)] / 1000
	}
	n.hp = n.maxHP
	s.event(evNestOpen, int64(n.id), n.maxHP)
}

// placeMidBosses puts the three mid-bosses on their ring (§3.1, §5.2): each
// at a random direction at least 60 degrees from the others, of a random
// kind. They use their own random stream.
func (s *Sim) placeMidBosses() {
	var angles []int32
	for range midBossCount {
		var free [360]int32
		n := int32(0)
		for d := int32(0); d < 360; d++ {
			ok := true
			for _, a := range angles {
				if angleDiff(d, a) < midBossMinAngleGap {
					ok = false
					break
				}
			}
			if ok {
				free[n] = d
				n++
			}
		}
		angle := free[s.rngMid.intn(n)]
		angles = append(angles, angle)
		kind := midBossKinds[s.rngMid.intn(int32(len(midBossKinds)))]
		s.addEnemy(kind, 0, polar(s.guild, midBossRadius, angle))
	}
}

// addEnemy puts an enemy of a kind on the map at the strength step stage
// and returns its index. Only normal enemies grow with the step.
func (s *Sim) addEnemy(kind EnemyKind, stage int32, pos Vec) int {
	d := &tables.Enemies[kind]
	hp, atk := d.HP, d.Attack
	if d.Scales {
		hp, atk = hp*statMult[stage]/1000, atk*statMult[stage]/1000
	} else {
		stage = 0
	}
	s.nextEnemyID++
	s.enemies = append(s.enemies, enemy{
		id: s.nextEnemyID, kind: kind, stage: stage, pos: pos, home: pos,
		hp: hp, maxHP: hp, attack: atk, nextEscort: s.tick,
	})
	s.rec.Spawned++
	s.event(evSpawn, int64(s.nextEnemyID), int64(kind)<<8|int64(stage))
	return len(s.enemies) - 1
}

// updateNests opens forecast nests whose time has come, then forecasts new
// ones until the open and forecast nests reach the target count.
func (s *Sim) updateNests() {
	live := 0
	for i := range s.nests {
		n := &s.nests[i]
		if n.destroyed {
			continue
		}
		live++
		if !n.open && n.opensAt == s.tick {
			s.openNest(n)
		}
	}
	for ; live < openNestTarget(s.tick); live++ {
		s.newNest(false)
	}
}

// updateBoss forecasts the boss when the eighth nest (mid-bosses counted)
// has been destroyed or at 9:30, whichever comes first, and puts it on the
// map 30 s after the forecast: 100 s from the guild at a random direction
// (prototype-spec §2 rule 4, §3.1, §5.2).
func (s *Sim) updateBoss() {
	if s.setup.noBoss {
		return
	}
	switch s.bossState {
	case bossNone:
		if s.destroyed < bossNests && s.tick < bossLatestTick-bossForecastTicks {
			return
		}
		s.bossState = bossForecast
		s.bossAt = s.tick + bossForecastTicks
		s.bossPos = polar(s.guild, bossRadius, s.rngBoss.intn(360))
		s.rec.BossForecastTick = s.tick
		s.event(evBossForecast, int64(s.bossPos.X), int64(s.bossPos.Y))
	case bossForecast:
		if s.tick < s.bossAt {
			return
		}
		s.bossState = bossPresent
		s.rec.BossAppearTick = s.tick
		s.addEnemy(EnemyBoss, 0, s.bossPos)
	}
}

// decideWindow fixes the content of the next spawn window five seconds
// before it starts (prototype-spec §5.1.7).
func (s *Sim) decideWindow() {
	if s.tick != s.nextWindow-windowDecideAhead {
		return
	}
	start := s.nextWindow
	length := s.windowLen
	s.nextWindow += length
	if start >= RunTicks {
		return
	}
	minute := start / ticksPerMinute
	amount := spawnPerWindow * spawnMult[minute] / 1000
	amount = amount * int64(100+countEscPercent*s.countEsc) / 100
	s.carry += amount

	var open []int32
	for i := range s.nests {
		if n := &s.nests[i]; n.open && !n.destroyed {
			open = append(open, n.id)
		}
	}
	if len(open) == 0 {
		s.rec.SpawnSkipped++
		return
	}
	total := int32(s.carry / 1000)
	s.carry %= 1000
	s.rec.SpawnDecided += int64(total)
	s.event(evWindow, int64(start), int64(total))

	counts := make([]int32, len(open))
	for range total {
		counts[s.rngSpawn.intn(int32(len(open)))]++
	}
	swarmPct := bandPercent(start, 20, 40, 60)
	detourPct := bandPercent(start, 10, 25, 25)
	first := len(s.pending)
	for i, id := range open {
		k := counts[i]
		if k == 0 {
			continue
		}
		nn := s.nestByID(id)
		swarm := s.rngSpawn.percent(swarmPct) && k >= swarmMin
		if swarm {
			groups := (k + swarmMax - 1) / swarmMax
			for g := int32(0); g < groups; g++ {
				size := k / groups
				if g < k%groups {
					size++
				}
				s.pending = append(s.pending, s.newSpawn(nn, start, true, size, detourPct))
			}
		} else {
			for range k {
				t := start + s.rngSpawn.intn(length)
				s.pending = append(s.pending, s.newSpawn(nn, t, false, 1, detourPct))
			}
		}
	}
	// Earlier windows end before this one starts, so only the new entries
	// need ordering. The sort is stable, so equal ticks keep nest order and
	// decision order (§5.1.7 "番号").
	slices.SortStableFunc(s.pending[first:], func(a, b spawn) int { return int(a.tick - b.tick) })
}

func (s *Sim) newSpawn(n *nest, tick int32, swarm bool, size int32, detourPct int32) spawn {
	sp := spawn{tick: tick, nest: n.id, swarm: swarm, position: n.pos}
	if !n.small && s.rngSpawn.percent(detourPct) {
		sp.detour = 1
		if s.rngSpawn.intn(2) == 0 {
			sp.detour = -1
		}
	}
	sp.kinds = make([]EnemyKind, size)
	for i := range sp.kinds {
		sp.kinds[i] = EnemyNormal
		if s.rngSpawn.percent(s.strongPct) {
			sp.kinds[i] = EnemyStrong
		}
	}
	return sp
}

// spawnDue puts on the map every decided spawn whose tick has come.
func (s *Sim) spawnDue() {
	n := 0
	for n < len(s.pending) && s.pending[n].tick == s.tick {
		n++
	}
	if n == 0 {
		return
	}
	stage := stageAt(s.tick)
	for _, sp := range s.pending[:n] {
		nn := s.nestByID(sp.nest)
		for _, k := range sp.kinds {
			i := s.addEnemy(k, stage, sp.position)
			e := &s.enemies[i]
			e.nest = sp.nest
			if sp.detour != 0 {
				e.detour = true
				e.waypoint = polar(s.guild, detourRadius, nn.angle+sp.detour*detourAngle)
			}
			s.event(evSpawn, int64(e.id), int64(sp.nest), int64(sp.detour))
		}
	}
	s.pending = slices.Delete(s.pending, 0, n)
}

// spawnEscorts lets every fortress and the boss put out escorts on their
// schedule, up to their limit of living escorts (§3.4, §5.2). The first
// escorts come out when the owner appears. Escorts have the strength step
// of the minute they appear.
func (s *Sim) spawnEscorts() {
	stage := stageAt(s.tick)
	n := len(s.enemies)
	for i := 0; i < n; i++ {
		o := &s.enemies[i]
		d := &tables.Enemies[o.kind]
		if d.EscortCount == 0 || s.tick < o.nextEscort {
			continue
		}
		o.nextEscort = s.tick + d.EscortEvery
		owner, home, leash := o.id, o.pos, d.Leash
		alive := int32(0)
		for k := range s.enemies {
			if s.enemies[k].owner == owner {
				alive++
			}
		}
		kind := EnemyKind(tables.EnemyIndex(d.EscortKind))
		for range max(0, min(d.EscortCount, d.EscortMax-alive)) {
			k := s.addEnemy(kind, stage, home)
			s.enemies[k].owner, s.enemies[k].leash = owner, leash
		}
	}
}

func (s *Sim) coolDown() {
	for i := range s.advs {
		a := &s.advs[i]
		if a.cooldown > 0 {
			a.cooldown--
		}
		if a.healCD > 0 {
			a.healCD--
		}
	}
	for i := range s.enemies {
		if s.enemies[i].cooldown > 0 {
			s.enemies[i].cooldown--
		}
	}
}

// stopped reports whether a job change still stops the adventurer.
func (s *Sim) stopped(a *adventurer) bool { return a.stopUntil > s.tick }

// move chooses every destination from the positions at the start of the
// tick, then moves everyone together (prototype-spec §5.1.2, §5.2).
func (s *Sim) move() {
	s.computeStats()
	na, ne := len(s.advs), len(s.enemies)
	s.moves = grow(s.moves, na+ne)
	s.reached = grow(s.reached, na)
	clear(s.reached)

	for i := range s.advs {
		a := &s.advs[i]
		s.moves[i] = a.pos
		if a.downed || s.stopped(a) {
			continue
		}
		o := s.squads[a.squad-1]
		if s.fights(a) && s.enemyInRange(a.pos, s.st[i].rng) {
			continue
		}
		s.moves[i], s.reached[i] = stepToward(a.pos, o.Point, s.st[i].speed)
	}
	for i := range s.enemies {
		s.moves[na+i] = s.enemyStep(&s.enemies[i])
	}
	for i := range s.advs {
		s.advs[i].pos = s.moves[i]
	}
	for i := range s.enemies {
		s.enemies[i].pos = s.moves[na+i]
	}
	for i := range s.advs {
		if s.reached[i] {
			s.advs[i].arrived = true
		}
	}
}

// enemyStep returns where an enemy moves this tick, from the positions at
// the start of the tick (prototype-spec §5.1.2, §5.2).
func (s *Sim) enemyStep(e *enemy) Vec {
	d := &tables.Enemies[e.kind]
	speed := int64(d.Speed)
	if e.slowUntil > s.tick {
		speed = speed * int64(100-e.slowPct) / 100
	}
	fight := func(t int) Vec {
		if within(e.pos, s.advs[t].pos, int64(d.Range)) {
			return e.pos
		}
		p, _ := stepToward(e.pos, s.advs[t].pos, speed)
		return p
	}
	switch {
	case d.Role == content.RoleFortress || d.Role == content.RoleBoss:
		return e.pos
	case d.Role == content.RoleHeavy:
		if t := s.targetFor(e.pos, int64(d.Chase), e.home, int64(d.Leash)); t >= 0 {
			return fight(t)
		}
		corner := polar(e.home, int64(d.Patrol), 90*e.leg)
		p, done := stepToward(e.pos, corner, speed)
		if done {
			e.leg = (e.leg + 1) % 4
		}
		return p
	case e.owner != 0:
		if t := s.targetFor(e.pos, aggroRange, e.home, int64(e.leash)); t >= 0 {
			return fight(t)
		}
		p, _ := stepToward(e.pos, e.home, speed)
		return p
	}
	if t := s.targetFor(e.pos, aggroRange, Vec{}, 0); t >= 0 {
		return fight(t)
	}
	if e.detour {
		p, done := stepToward(e.pos, e.waypoint, speed)
		if done {
			e.detour = false
		}
		return p
	}
	p, _ := stepToward(e.pos, s.guild, speed)
	return p
}

// targetFor returns the index of the adventurer an enemy at p goes for:
// the nearest taunting adventurer whose taunt reaches p, else the nearest
// adventurer within r; ties to the smaller id. With leash > 0, only
// adventurers within leash of home count. -1 when there is none.
func (s *Sim) targetFor(p Vec, r int64, home Vec, leash int64) int {
	best, bestD, taunt := -1, int64(0), false
	for i := range s.advs {
		a := &s.advs[i]
		if a.downed {
			continue
		}
		d2 := dist2(p, a.pos)
		tr := s.st[i].tauntR
		t := tr > 0 && d2 < (tr+1)*(tr+1)
		if (!t && d2 >= (r+1)*(r+1)) || (t != taunt && !t && best >= 0) {
			continue
		}
		if leash > 0 && !within(a.pos, home, leash) {
			continue
		}
		if t && !taunt {
			best, bestD, taunt = i, isqrt(d2), true
			continue
		}
		if d, ok := nearer(d2, best >= 0, bestD); ok {
			best, bestD = i, d
		}
	}
	return best
}

// fights reports whether a standing adventurer stops for and shoots at
// enemies: always under a move with fighting, and under a run once it has
// reached the destination (prototype-spec §5.1.2).
func (s *Sim) fights(a *adventurer) bool {
	return s.squads[a.squad-1].Kind == OrderMove || a.arrived
}

func (s *Sim) enemyInRange(p Vec, r int64) bool {
	for i := range s.enemies {
		if within(p, s.enemies[i].pos, r) {
			return true
		}
	}
	return false
}

// attack lets everyone whose cooldown is 0 shoot from the positions after
// moving, assigns all damage and heals first and applies them together,
// then resolves downs, kills, destroyed nests and mid-bosses, and the boss
// (prototype-spec §5.1.2, §5.2).
func (s *Sim) attack() {
	s.computeStats() // positions changed
	na, ne, nn := len(s.advs), len(s.enemies), len(s.nests)
	s.assigned = grow(s.assigned, na+ne)
	clear(s.assigned)
	s.healed = grow(s.healed, na)
	clear(s.healed)
	s.nestDmg = grow(s.nestDmg, nn)
	clear(s.nestDmg)
	s.hitOf = grow(s.hitOf, na)
	clear(s.hitOf)
	advDmg := s.assigned[:na]
	enemyDmg := s.assigned[na:]

	for i := range s.advs {
		a := &s.advs[i]
		if a.downed || s.stopped(a) || !s.fights(a) {
			continue
		}
		st := &s.st[i]
		if st.healPct > 0 && a.healCD == 0 {
			if t := s.pickInjured(a.pos, st.healR); t >= 0 {
				s.healed[t] += a.attack * st.healPct / 100
				a.healCD = healInterval
			}
		}
		if a.cooldown > 0 {
			continue
		}
		if t := s.pickEnemy(a.pos, st.rng, enemyDmg); t >= 0 {
			e := &s.enemies[t]
			dmg := hitDamage(a.attack, st, tables.Enemies[e.kind].Tag)
			enemyDmg[t] += dmg
			s.hitOf[i] = e.id
			if st.splashPct > 0 {
				var picked [splashMaxTargets]int
				var pickedD2 [splashMaxTargets]int64
				pickedN := 0
				lim := (st.splashR + 1) * (st.splashR + 1)
				for k := range s.enemies {
					if k == t {
						continue
					}
					d2 := dist2(e.pos, s.enemies[k].pos)
					if d2 >= lim {
						continue
					}
					pos := pickedN
					for pos > 0 && d2 < pickedD2[pos-1] {
						pos--
					}
					if pos >= splashMaxTargets {
						continue
					}
					end := min(pickedN, splashMaxTargets-1)
					for j := end; j > pos; j-- {
						picked[j] = picked[j-1]
						pickedD2[j] = pickedD2[j-1]
					}
					picked[pos] = k
					pickedD2[pos] = d2
					if pickedN < splashMaxTargets {
						pickedN++
					}
				}
				splashDmg := dmg * st.splashPct / 100
				for j := 0; j < pickedN; j++ {
					enemyDmg[picked[j]] += splashDmg
				}
			}
			if st.slowPct > 0 {
				e.slowUntil = max(e.slowUntil, s.tick+1+st.slowTicks)
				e.slowPct = max(e.slowPct, st.slowPct)
			}
			a.cooldown = st.interval
			continue
		}
		// §5.1.2: a nest is hit only when no enemy is in range, even if
		// every enemy in range already takes lethal damage this tick.
		if s.enemyInRange(a.pos, st.rng) {
			continue
		}
		if t := s.pickNest(a.pos, max(st.rng, nestAttackRange)); t >= 0 {
			s.nestDmg[t] += hitDamage(a.attack, st, content.TagNest)
			a.cooldown = st.interval
		}
	}
	for i := range s.enemies {
		e := &s.enemies[i]
		d := &tables.Enemies[e.kind]
		if e.cooldown > 0 || d.Attack == 0 {
			continue
		}
		if t := s.pickAdventurer(e.pos, int64(d.Range), advDmg); t >= 0 {
			advDmg[t] += e.attack * s.takenPM[t] / 1000
			e.cooldown = d.Interval
		}
	}

	// Downs; survivors get their heals.
	for i := range s.advs {
		a := &s.advs[i]
		if a.downed {
			continue
		}
		a.hp -= advDmg[i]
		if a.hp <= 0 {
			a.hp = 0
			a.downed = true
			a.cooldown, a.healCD = 0, 0
			a.reviveAt = s.tick + reviveTicks
			s.rec.Downs++
			s.event(evDown, int64(a.id))
			continue
		}
		if s.healed[i] > 0 {
			a.hp = min(a.maxHP, a.hp+s.healed[i])
		}
	}
	s.resolveKills(enemyDmg)

	// Destroyed nests, in id order.
	for i := range s.nests {
		n := &s.nests[i]
		if s.nestDmg[i] == 0 {
			continue
		}
		n.hp -= s.nestDmg[i]
		if n.hp <= 0 {
			n.hp = 0
			s.destroyNest(n)
		}
	}
}

// resolveKills applies the damage, removes the dead with their loot and
// credit, then lets the kill burst of every adventurer whose target died
// hit the enemies around where it died, and resolves those deaths too. A
// burst does not set off another burst.
func (s *Sim) resolveKills(enemyDmg []int64) {
	s.bursts = s.bursts[:0]
	for i := range s.enemies {
		e := &s.enemies[i]
		e.hp -= enemyDmg[i]
		if e.hp > 0 {
			continue
		}
		for k := range s.advs {
			if s.hitOf[k] == e.id && s.st[k].burstPct > 0 {
				s.bursts = append(s.bursts, burst{pos: e.pos, dmg: s.advs[k].attack * s.st[k].burstPct / 100, radius: s.st[k].burstR})
			}
		}
	}
	s.removeDead()
	if len(s.bursts) == 0 {
		return
	}
	for _, b := range s.bursts {
		var picked [burstMaxTargets]int
		var pickedD2 [burstMaxTargets]int64
		pickedN := 0
		lim := (b.radius + 1) * (b.radius + 1)
		for i := range s.enemies {
			d2 := dist2(b.pos, s.enemies[i].pos)
			if d2 >= lim {
				continue
			}
			pos := pickedN
			for pos > 0 && d2 < pickedD2[pos-1] {
				pos--
			}
			if pos >= burstMaxTargets {
				continue
			}
			end := min(pickedN, burstMaxTargets-1)
			for j := end; j > pos; j-- {
				picked[j] = picked[j-1]
				pickedD2[j] = pickedD2[j-1]
			}
			picked[pos] = i
			pickedD2[pos] = d2
			if pickedN < burstMaxTargets {
				pickedN++
			}
		}
		for j := 0; j < pickedN; j++ {
			s.enemies[picked[j]].hp -= b.dmg
		}
	}
	s.removeDead()
}

// removeDead removes enemies at 0 hit points or less, in order, with their
// loot and credit.
func (s *Sim) removeDead() {
	kept := s.enemies[:0]
	for i := range s.enemies {
		e := s.enemies[i]
		if e.hp > 0 {
			kept = append(kept, e)
			continue
		}
		s.kill(&e)
	}
	clear(s.enemies[len(kept):])
	s.enemies = kept
}

// kill gives the loot and credit of one dead enemy: kill loot for a normal
// enemy, a destroyed nest and the mid-boss loot for a mid-boss (§3.1), and
// the win for the boss.
func (s *Sim) kill(e *enemy) {
	d := &tables.Enemies[e.kind]
	s.kills++
	var gain int64
	switch d.Role {
	case content.RoleNormal:
		gain = killLoot(e.kind, e.stage, s.destroyed)
	case content.RoleFortress, content.RoleHeavy:
		gain = d.Loot * 100
		s.credit(0, e.id)
	case content.RoleBoss:
		s.bossState = bossDead
		s.won = true
		s.rec.BossKillTick = s.tick
	}
	s.loot += gain
	s.rec.LootKills += gain
	s.event(evKill, int64(e.id), gain)
}

// killLoot is the loot, in 1/100 loot, of one kill: 1 + stage/3, times the
// kind's multiple (3 for the strong kind), times (1 + 0.15 × destroyed
// nests) (§5.1.9).
func killLoot(kind EnemyKind, stage, destroyed int32) int64 {
	base := (1 + int64(stage)/3) * tables.Enemies[kind].Loot
	return base * int64(100+nestLootBonus*destroyed)
}

// pickEnemy returns the index of the nearest enemy within r that does not
// already take lethal damage this tick, ties to the smaller id.
func (s *Sim) pickEnemy(p Vec, r int64, assigned []int64) int {
	best, bestD := -1, int64(0)
	lim := (r + 1) * (r + 1)
	for i := range s.enemies {
		e := &s.enemies[i]
		d2 := dist2(p, e.pos)
		if d2 >= lim || assigned[i] >= e.hp {
			continue
		}
		if d, ok := nearer(d2, best >= 0, bestD); ok {
			best, bestD = i, d
		}
	}
	return best
}

// pickAdventurer returns the adventurer an enemy at p shoots: among those
// within r that do not already take lethal damage, a taunting one first,
// then the nearest, ties to the smaller id.
func (s *Sim) pickAdventurer(p Vec, r int64, assigned []int64) int {
	best, bestD, taunt := -1, int64(0), false
	lim := (r + 1) * (r + 1)
	for i := range s.advs {
		a := &s.advs[i]
		d2 := dist2(p, a.pos)
		if d2 >= lim || a.downed || assigned[i] >= a.hp {
			continue
		}
		tr := s.st[i].tauntR
		t := tr > 0 && d2 < (tr+1)*(tr+1)
		switch {
		case t && !taunt:
			best, bestD, taunt = i, isqrt(d2), true
		case t == taunt:
			if d, ok := nearer(d2, best >= 0, bestD); ok {
				best, bestD = i, d
			}
		}
	}
	return best
}

// pickInjured returns the living adventurer within r of p missing the most
// hit points (counting heals already given this tick), ties to the smaller
// id; -1 when nobody within r is injured.
func (s *Sim) pickInjured(p Vec, r int64) int {
	best, bestMiss := -1, int64(0)
	for i := range s.advs {
		a := &s.advs[i]
		if a.downed || !within(p, a.pos, r) {
			continue
		}
		if miss := a.maxHP - a.hp - s.healed[i]; miss > bestMiss {
			best, bestMiss = i, miss
		}
	}
	return best
}

func (s *Sim) pickNest(p Vec, r int64) int {
	best, bestD := -1, int64(0)
	for i := range s.nests {
		n := &s.nests[i]
		if !n.open || n.destroyed || s.nestDmg[i] >= n.hp || !within(p, n.pos, r) {
			continue
		}
		if d, ok := nearer(dist2(p, n.pos), best >= 0, bestD); ok {
			best, bestD = i, d
		}
	}
	return best
}

// destroyNest closes a nest, drops its undelivered spawns, and gives the
// credit of a destroyed nest; squad orders stay as they are
// (prototype-spec §5.1.8, §5.1.10).
func (s *Sim) destroyNest(n *nest) {
	n.destroyed = true
	n.open = false
	s.credit(n.id, 0)
	s.pending = slices.DeleteFunc(s.pending, func(sp spawn) bool { return sp.nest == n.id })
}

// credit counts a destroyed nest or mid-boss and triggers exactly one
// escalation and the loot bonus (§5.1.8, §3.1). One of nestID and midBossID
// is 0.
func (s *Sim) credit(nestID, midBossID int32) {
	s.destroyed++
	choices := make([]Escalation, 0, 3)
	choices = append(choices, EscalationCount)
	if s.windowLen > minWindowTicks {
		choices = append(choices, EscalationInterval)
	}
	if s.tick >= 5*ticksPerMinute && s.strongPct < strongMaxPercent {
		choices = append(choices, EscalationStrong)
	}
	esc := choices[s.rngEsc.intn(int32(len(choices)))]
	switch esc {
	case EscalationCount:
		s.countEsc++
	case EscalationInterval:
		s.windowLen -= windowStepTicks
	case EscalationStrong:
		s.strongPct += strongEscPoints
	}
	s.rec.Nests = append(s.rec.Nests, NestRecord{Nest: nestID, MidBoss: midBossID, Tick: s.tick, Escalation: esc})
	s.event(evNestDestroy, int64(nestID), int64(esc), int64(midBossID))
}

// arrive removes enemies that reach the guild and reports whether the guild
// fell this tick (prototype-spec §5.1.5). Only enemies from nests walk to
// the guild.
func (s *Sim) arrive() bool {
	kept := s.enemies[:0]
	for i := range s.enemies {
		e := s.enemies[i]
		if e.nest == 0 || !within(e.pos, s.guild, guildReachRange) {
			kept = append(kept, e)
			continue
		}
		s.guildHP -= e.attack * guildDamageRatio
		s.rec.Arrivals++
		s.event(evArrive, int64(e.id), s.guildHP)
	}
	clear(s.enemies[len(kept):])
	s.enemies = kept
	if s.guildHP <= 0 {
		s.endRun(s.tick, endFall)
		return true
	}
	return false
}

func (s *Sim) revive() {
	for i := range s.advs {
		a := &s.advs[i]
		if a.downed && a.reviveAt == s.tick {
			a.downed = false
			a.hp = a.maxHP
			a.pos = s.guild
			a.cooldown, a.healCD = 0, 0
			a.arrived = false
			a.reviveAt = 0
			s.event(evRevive, int64(a.id))
		}
	}
}
