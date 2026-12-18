package core

import (
	"errors"
	"slices"
)

// Config is the input of a run besides the command log. Later Issues add
// the loadout and the unlock state here (prototype-spec §6.1).
type Config struct {
	Seed uint64 `json:"seed"`
}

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
	downed   bool
	reviveAt int32
}

type enemy struct {
	id       int32
	kind     EnemyKind
	stage    int32
	nest     int32
	pos      Vec
	hp       int64
	maxHP    int64
	attack   int64
	cooldown int32
	// A detouring enemy walks to waypoint first (prototype-spec §5.1.7).
	detour   bool
	waypoint Vec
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

// Sim is one run. Create it with New, then call Step once per tick with
// that tick's commands until Over reports true. Run does the same from a
// recorded input log.
type Sim struct {
	cfg  Config
	tick int32
	over bool

	rngPlace, rngSpawn, rngEsc rng

	guild   Vec
	guildHP int64

	nests   []nest
	advs    []adventurer
	enemies []enemy
	squads  [SquadCount]Order
	pending []spawn

	nextAdvID, nextEnemyID, nextNestID int32

	// Spawning state (prototype-spec §5.1.7, §5.1.8).
	nextWindow int32 // start tick of the next window to decide
	windowLen  int32
	carry      int64 // in 1/1000 enemy
	countEsc   int32
	strongPct  int32

	loot      int64 // in 1/100 loot
	kills     int32
	destroyed int32
	fellTick  int32

	cmdMinute, cmdUsed int32

	inputs []Command
	rec    Record
	hash   uint64

	// Scratch buffers reused every tick.
	moves    []Vec
	assigned []int64
	nestDmg  []int64
}

// New starts a run: the guild, the small nest and three ring nests open,
// two warriors in squad 1, and every squad on gather (prototype-spec §5.1).
func New(cfg Config) *Sim {
	s := &Sim{
		cfg:        cfg,
		rngPlace:   newStream(cfg.Seed, streamPlacement),
		rngSpawn:   newStream(cfg.Seed, streamSpawn),
		rngEsc:     newStream(cfg.Seed, streamEscalation),
		guildHP:    guildDurability,
		nextWindow: firstWindowStart,
		windowLen:  startWindowTicks,
		fellTick:   -1,
		hash:       fnvOffset,
	}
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
	for range startAdventurers {
		s.addAdventurer(1)
	}
	return s
}

// ErrInputOrder is returned by Run when the input log is not ordered by
// tick or has a negative tick.
var ErrInputOrder = errors.New("core: input log ticks must be non-negative and non-decreasing")

// Run plays a whole run from an input log and returns its result. Commands
// on the tick the guild falls are still applied, because commands come
// first in a step; commands after the run ends are ignored.
func Run(cfg Config, inputs []Command) (Result, error) {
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
// commands, nest forecast and opening, deciding a window, spawning,
// cooldowns, destinations, movement, attacks, downs, kills and destroyed
// nests, arrivals at the guild, revival, and loot from time
// (prototype-spec §5.1.11).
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
	s.decideWindow()
	s.spawnDue()
	s.coolDown()
	s.move()
	s.attack()
	if s.arrive() {
		return
	}
	s.revive()
	s.loot += lootPerTick
	s.rec.LootTime += lootPerTick

	s.tick++
	if s.tick >= RunTicks {
		s.endRun(RunTicks, true)
	}
}

func (s *Sim) endRun(tick int32, byTime bool) {
	s.over = true
	s.fellTick = tick
	s.rec.GuildFellTick = tick
	s.rec.DestroyedByTime = byTime
	s.event(evFall, int64(tick), int64(s.guildHP))
}

func (s *Sim) addAdventurer(squad int32) {
	s.nextAdvID++
	hp, atk := adventurerStats(JobWarrior, 1)
	s.advs = append(s.advs, adventurer{
		id: s.nextAdvID, job: JobWarrior, squad: squad, stage: 1,
		pos: s.guild, hp: hp, maxHP: hp, attack: atk,
	})
	s.event(evRecruit, int64(s.nextAdvID), int64(squad))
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
			d := enemyDefs[k]
			s.nextEnemyID++
			e := enemy{
				id: s.nextEnemyID, kind: k, stage: stage, nest: sp.nest, pos: sp.position,
				maxHP: d.hp * statMult[stage] / 1000, attack: d.attack * statMult[stage] / 1000,
			}
			e.hp = e.maxHP
			if sp.detour != 0 {
				e.detour = true
				e.waypoint = polar(s.guild, detourRadius, nn.angle+sp.detour*detourAngle)
			}
			s.enemies = append(s.enemies, e)
			s.rec.Spawned++
			s.event(evSpawn, int64(e.id), int64(k)<<8|int64(stage), int64(sp.nest), int64(sp.detour))
		}
	}
	s.pending = slices.Delete(s.pending, 0, n)
}

func (s *Sim) coolDown() {
	for i := range s.advs {
		if s.advs[i].cooldown > 0 {
			s.advs[i].cooldown--
		}
	}
	for i := range s.enemies {
		if s.enemies[i].cooldown > 0 {
			s.enemies[i].cooldown--
		}
	}
}

// move chooses every destination from the positions at the start of the
// tick, then moves everyone together (prototype-spec §5.1.2).
func (s *Sim) move() {
	na, ne := len(s.advs), len(s.enemies)
	s.moves = slices.Grow(s.moves[:0], na+ne)[:na+ne]
	reached := make([]bool, na)

	for i := range s.advs {
		a := &s.advs[i]
		s.moves[i] = a.pos
		if a.downed {
			continue
		}
		o := s.squads[a.squad-1]
		if o.Kind != OrderRetreat && s.enemyInRange(a.pos) {
			continue
		}
		switch o.Kind {
		case OrderGather, OrderRetreat:
			s.moves[i], reached[i] = stepToward(a.pos, s.guild, adventurerSpeed)
		case OrderHold:
			s.moves[i], _ = stepToward(a.pos, o.Point, adventurerSpeed)
		case OrderAdvance:
			if o.Nest != 0 {
				t := s.nestByID(o.Nest).pos
				if !within(a.pos, t, nestAttackRange) {
					s.moves[i], _ = stepToward(a.pos, t, adventurerSpeed)
				}
			} else {
				s.moves[i], reached[i] = stepToward(a.pos, o.Point, adventurerSpeed)
			}
		}
	}
	for i := range s.enemies {
		e := &s.enemies[i]
		p := e.pos
		if t := s.nearestAdventurer(e.pos, aggroRange); t >= 0 {
			if !within(e.pos, s.advs[t].pos, attackRange) {
				p, _ = stepToward(e.pos, s.advs[t].pos, enemySpeed)
			}
		} else if e.detour {
			var done bool
			p, done = stepToward(e.pos, e.waypoint, enemySpeed)
			if done {
				e.detour = false
			}
		} else {
			p, _ = stepToward(e.pos, s.guild, enemySpeed)
		}
		s.moves[na+i] = p
	}
	for i := range s.advs {
		s.advs[i].pos = s.moves[i]
	}
	for i := range s.enemies {
		s.enemies[i].pos = s.moves[na+i]
	}

	// An advance on a point becomes a hold there when a member arrives. A
	// retreat becomes a gather when every member on the map is at the guild.
	for q := range s.squads {
		o := &s.squads[q]
		switch o.Kind {
		case OrderAdvance:
			if o.Nest != 0 {
				continue
			}
			for i := range s.advs {
				if s.advs[i].squad == int32(q+1) && reached[i] && !s.advs[i].downed {
					*o = Order{Kind: OrderHold, Point: o.Point}
					break
				}
			}
		case OrderRetreat:
			all, any := true, false
			for i := range s.advs {
				a := &s.advs[i]
				if a.squad != int32(q+1) || a.downed {
					continue
				}
				any = true
				if a.pos != s.guild {
					all = false
					break
				}
			}
			if any && all {
				*o = Order{Kind: OrderGather}
			}
		}
	}
}

func (s *Sim) enemyInRange(p Vec) bool {
	for i := range s.enemies {
		if within(p, s.enemies[i].pos, attackRange) {
			return true
		}
	}
	return false
}

// nearestAdventurer returns the index of the nearest adventurer on the map
// within r, ties to the smaller id, or -1.
func (s *Sim) nearestAdventurer(p Vec, r int64) int {
	best, bestD := -1, int64(0)
	for i := range s.advs {
		a := &s.advs[i]
		if a.downed || !within(p, a.pos, r) {
			continue
		}
		d := dist(p, a.pos)
		if best < 0 || d < bestD {
			best, bestD = i, d
		}
	}
	return best
}

// attack lets everyone whose cooldown is 0 shoot from the positions after
// moving, assigns all damage first and applies it together, then resolves
// downs, kills, and destroyed nests (prototype-spec §5.1.2).
func (s *Sim) attack() {
	na, ne, nn := len(s.advs), len(s.enemies), len(s.nests)
	s.assigned = slices.Grow(s.assigned[:0], na+ne)[:na+ne]
	clear(s.assigned)
	s.nestDmg = slices.Grow(s.nestDmg[:0], nn)[:nn]
	clear(s.nestDmg)
	advDmg := s.assigned[:na]
	enemyDmg := s.assigned[na:]

	for i := range s.advs {
		a := &s.advs[i]
		if a.downed || a.cooldown > 0 || s.squads[a.squad-1].Kind == OrderRetreat {
			continue
		}
		if t := s.pickEnemy(a.pos, enemyDmg); t >= 0 {
			enemyDmg[t] += a.attack
			a.cooldown = attackInterval
			continue
		}
		// §5.1.2: a nest is hit only when no enemy is in range, even if
		// every enemy in range already takes lethal damage this tick.
		if s.enemyInRange(a.pos) {
			continue
		}
		if t := s.pickNest(a.pos); t >= 0 {
			s.nestDmg[t] += a.attack
			a.cooldown = attackInterval
		}
	}
	for i := range s.enemies {
		e := &s.enemies[i]
		if e.cooldown > 0 {
			continue
		}
		if t := s.pickAdventurer(e.pos, advDmg); t >= 0 {
			advDmg[t] += e.attack
			e.cooldown = attackInterval
		}
	}

	// Downs.
	for i := range s.advs {
		a := &s.advs[i]
		if advDmg[i] == 0 {
			continue
		}
		a.hp -= advDmg[i]
		if a.hp <= 0 {
			a.hp = 0
			a.downed = true
			a.cooldown = 0
			a.reviveAt = s.tick + reviveTicks
			s.rec.Downs++
			s.event(evDown, int64(a.id))
		}
	}
	// Kills, with the bonus of the nests destroyed before this tick.
	kept := s.enemies[:0]
	for i := range s.enemies {
		e := s.enemies[i]
		e.hp -= enemyDmg[i]
		if e.hp > 0 {
			kept = append(kept, e)
			continue
		}
		gain := killLoot(e.kind, e.stage, s.destroyed)
		s.loot += gain
		s.rec.LootKills += gain
		s.kills++
		s.event(evKill, int64(e.id), gain)
	}
	clear(s.enemies[len(kept):])
	s.enemies = kept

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

// killLoot is the loot, in 1/100 loot, of one kill: 1 + stage/3, times 3
// for the strong kind, times (1 + 0.15 × destroyed nests) (§5.1.9).
func killLoot(kind EnemyKind, stage, destroyed int32) int64 {
	base := (1 + int64(stage)/3) * enemyDefs[kind].lootMul
	return base * int64(100+nestLootBonus*destroyed)
}

// pickEnemy returns the index of the nearest enemy in attack range that
// does not already take lethal damage this tick, ties to the smaller id.
func (s *Sim) pickEnemy(p Vec, assigned []int64) int {
	best, bestD := -1, int64(0)
	for i := range s.enemies {
		e := &s.enemies[i]
		if assigned[i] >= e.hp || !within(p, e.pos, attackRange) {
			continue
		}
		d := dist(p, e.pos)
		if best < 0 || d < bestD {
			best, bestD = i, d
		}
	}
	return best
}

func (s *Sim) pickAdventurer(p Vec, assigned []int64) int {
	best, bestD := -1, int64(0)
	for i := range s.advs {
		a := &s.advs[i]
		if a.downed || assigned[i] >= a.hp || !within(p, a.pos, attackRange) {
			continue
		}
		d := dist(p, a.pos)
		if best < 0 || d < bestD {
			best, bestD = i, d
		}
	}
	return best
}

func (s *Sim) pickNest(p Vec) int {
	best, bestD := -1, int64(0)
	for i := range s.nests {
		n := &s.nests[i]
		if !n.open || n.destroyed || s.nestDmg[i] >= n.hp || !within(p, n.pos, nestAttackRange) {
			continue
		}
		d := dist(p, n.pos)
		if best < 0 || d < bestD {
			best, bestD = i, d
		}
	}
	return best
}

// destroyNest triggers exactly one escalation and the loot bonus, drops the
// nest's undelivered spawns, and turns advances on it into holds
// (prototype-spec §5.1.8, §5.1.10).
func (s *Sim) destroyNest(n *nest) {
	n.destroyed = true
	n.open = false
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
	s.rec.Nests = append(s.rec.Nests, NestRecord{Nest: n.id, Tick: s.tick, Escalation: esc})
	s.event(evNestDestroy, int64(n.id), int64(esc))

	s.pending = slices.DeleteFunc(s.pending, func(sp spawn) bool { return sp.nest == n.id })
	for q := range s.squads {
		if o := s.squads[q]; o.Kind == OrderAdvance && o.Nest == n.id {
			s.squads[q] = Order{Kind: OrderHold, Point: n.pos}
		}
	}
}

// arrive removes enemies that reach the guild and reports whether the guild
// fell this tick (prototype-spec §5.1.5).
func (s *Sim) arrive() bool {
	kept := s.enemies[:0]
	for i := range s.enemies {
		e := s.enemies[i]
		if !within(e.pos, s.guild, guildReachRange) {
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
		s.endRun(s.tick, false)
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
			a.cooldown = 0
			s.event(evRevive, int64(a.id))
		}
	}
}
