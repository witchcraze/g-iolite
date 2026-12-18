package core

import "errors"

// Rejection is a command that was discarded, and why.
type Rejection struct {
	Tick   int32        `json:"tick"`
	Index  int32        `json:"index"` // position among the commands of that tick
	Type   CommandType  `json:"type"`
	Reason RejectReason `json:"reason"`
}

// NestRecord is a destroyed nest and the escalation it triggered.
type NestRecord struct {
	Nest       int32      `json:"nest"`
	Tick       int32      `json:"tick"`
	Escalation Escalation `json:"escalation"`
}

// MarshalText writes the escalation's name.
func (e Escalation) MarshalText() ([]byte, error) { return []byte(e.String()), nil }

// UnmarshalText reads an escalation's name.
func (e *Escalation) UnmarshalText(b []byte) error {
	for _, c := range []Escalation{EscalationCount, EscalationInterval, EscalationStrong} {
		if string(b) == c.String() {
			*e = c
			return nil
		}
	}
	return errors.New("core: unknown escalation " + string(b))
}

// Record is the minimal record of a run for diagnosis (Issue #18). Loot is
// in 1/100 loot, the unit the core counts in (prototype-spec §5.1.1).
type Record struct {
	LootTime         int64        `json:"loot_time_centi"`
	LootKills        int64        `json:"loot_kills_centi"`
	LootSpentRecruit int64        `json:"loot_spent_recruit_centi"`
	LootSpentUpgrade int64        `json:"loot_spent_upgrade_centi"`
	Nests            []NestRecord `json:"nests_destroyed"`
	GuildFellTick    int32        `json:"guild_fell_tick"`
	DestroyedByTime  bool         `json:"destroyed_by_time"`
	CommandsAccepted int32        `json:"commands_accepted"`
	Rejected         []Rejection  `json:"rejected"`
	Spawned          int32        `json:"spawned"`
	SpawnDecided     int64        `json:"spawn_decided"`
	SpawnSkipped     int32        `json:"spawn_windows_without_nest"`
	Arrivals         int32        `json:"arrivals"`
	Downs            int32        `json:"downs"`
}

// Result is the outcome of a finished run (Issue #18). Until the boss
// exists (#21) a run cannot be won.
type Result struct {
	Seed           uint64 `json:"seed"`
	Won            bool   `json:"won"`
	FellTick       int32  `json:"fell_tick"`
	Score          int64  `json:"score"`
	ScoreKills     int64  `json:"score_kills"`
	ScoreNests     int64  `json:"score_nests"`
	Kills          int32  `json:"kills"`
	NestsDestroyed int32  `json:"nests_destroyed"`
	Adventurers    int32  `json:"adventurers"`
	Loot           int64  `json:"loot"` // whole loot left
	// Hash covers every event of the run and the final state. The same
	// version, config, and input log always give the same hash.
	Hash   string `json:"hash"`
	Record Record `json:"record"`
}

// Result returns the result so far; after Over it is the final result.
// Score is kills + destroyed nests × 20 (prototype-spec §5, without the boss
// term).
func (s *Sim) Result() Result {
	r := Result{
		Seed:           s.cfg.Seed,
		FellTick:       s.fellTick,
		ScoreKills:     int64(s.kills),
		ScoreNests:     int64(s.destroyed) * 20,
		Kills:          s.kills,
		NestsDestroyed: s.destroyed,
		Adventurers:    int32(len(s.advs)),
		Loot:           s.loot / 100,
		Hash:           hex64(s.StateHash()),
		Record:         s.rec,
	}
	r.Score = r.ScoreKills + r.ScoreNests
	r.Record.Nests = append([]NestRecord{}, s.rec.Nests...)
	r.Record.Rejected = append([]Rejection{}, s.rec.Rejected...)
	return r
}

// Event kinds folded into the event hash. Never renumber them.
const (
	evStart = iota + 1
	evNestForecast
	evNestOpen
	evWindow
	evSpawn
	evRecruit
	evCommand
	evReject
	evDown
	evRevive
	evKill
	evNestDestroy
	evArrive
	evFall
)

const (
	fnvOffset = 14695981039346656037
	fnvPrime  = 1099511628211
)

func fnvInt(h uint64, v int64) uint64 {
	u := uint64(v)
	for i := 0; i < 8; i++ {
		h ^= u & 0xff
		h *= fnvPrime
		u >>= 8
	}
	return h
}

// event folds an event into the run's hash (FNV-1a over little-endian
// int64 values).
func (s *Sim) event(kind int64, vals ...int64) {
	h := fnvInt(s.hash, int64(s.tick))
	h = fnvInt(h, kind)
	for _, v := range vals {
		h = fnvInt(h, v)
	}
	s.hash = h
}

func (s *Sim) hashString(str string) {
	h := s.hash
	for i := 0; i < len(str); i++ {
		h ^= uint64(str[i])
		h *= fnvPrime
	}
	s.hash = h
}

// StateHash folds the current state into the event hash. Two runs with the
// same config and inputs have the same StateHash after every tick.
func (s *Sim) StateHash() uint64 {
	h := s.hash
	for _, v := range []int64{int64(s.tick), s.guildHP, s.loot, int64(s.kills), int64(s.destroyed),
		s.carry, int64(s.countEsc), int64(s.strongPct), int64(s.windowLen), int64(s.nextWindow), int64(s.fellTick)} {
		h = fnvInt(h, v)
	}
	for _, o := range s.squads {
		h = fnvInt(h, int64(o.Kind))
		h = fnvInt(h, int64(o.Point.X))
		h = fnvInt(h, int64(o.Point.Y))
	}
	for i := range s.advs {
		a := &s.advs[i]
		arrived := int64(0)
		if a.arrived {
			arrived = 1
		}
		for _, v := range []int64{int64(a.id), int64(a.squad), int64(a.stage), int64(a.pos.X), int64(a.pos.Y), a.hp, int64(a.cooldown), int64(a.reviveAt), arrived} {
			h = fnvInt(h, v)
		}
	}
	for i := range s.enemies {
		e := &s.enemies[i]
		for _, v := range []int64{int64(e.id), int64(e.pos.X), int64(e.pos.Y), e.hp, int64(e.cooldown)} {
			h = fnvInt(h, v)
		}
	}
	for i := range s.nests {
		n := &s.nests[i]
		h = fnvInt(h, int64(n.id))
		h = fnvInt(h, n.hp)
	}
	return h
}

func hex64(v uint64) string {
	const digits = "0123456789abcdef"
	var b [16]byte
	for i := 15; i >= 0; i-- {
		b[i] = digits[v&0xf]
		v >>= 4
	}
	return string(b[:])
}
