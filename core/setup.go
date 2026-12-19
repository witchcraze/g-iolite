package core

import (
	"errors"
	"fmt"
)

// Setup is the run setup (docs/architecture/0002 §3.1): the loadout chosen
// before the run and the unlock results it was chosen from. It is fixed for
// the whole run and is part of the replayable input. Bots, the screen, and
// agents receive it; the run seed they never receive (rule 02 §1).
//
// Names are the names of the content tables (core/content). JSON keeps the
// names, so a recorded setup stays readable.
type Setup struct {
	// Unlocked lists the jobs and abilities that may be used. Later the
	// unlock chart decides it (core/meta, M3); the prototype unlocks all
	// (prototype-spec §4.2, §7.1).
	Unlocked Unlocked `json:"unlocked"`
	// SquadJobs is each squad's first job: the job of every adventurer
	// recruited into the squad (prototype-spec §4.3).
	SquadJobs [SquadCount]string `json:"squad_jobs"`
	// Start is the starting party. All squads start with the order to move,
	// with fighting, to the guild centre.
	Start []Member `json:"start"`
	// Abilities gives at most one ability to each job (one slot per job,
	// prototype-spec §4.2). Any ability may go to any job. An adventurer
	// uses the ability of its current job, so a changed job uses the
	// ability of its new job.
	Abilities []JobAbility `json:"abilities"`
	// NoBoss plays the run without the boss. It is only for measuring the
	// boss strength (prototype-spec §7.1 ボスの体力の決め方), not a way to
	// play.
	NoBoss bool `json:"no_boss,omitempty"`
}

// Unlocked lists unlocked jobs and abilities by name.
type Unlocked struct {
	Jobs      []string `json:"jobs"`
	Abilities []string `json:"abilities"`
}

// Member is one adventurer of the starting party.
type Member struct {
	Squad int32  `json:"squad"`
	Job   string `json:"job"`
}

// JobAbility gives an ability to a job.
type JobAbility struct {
	Job     string `json:"job"`
	Ability string `json:"ability"`
}

// DefaultSetup is the full unlock of the prototype (prototype-spec §7.1)
// with the default loadout of prototype-spec §5.2: every job and ability
// unlocked; squads 1 to 4 recruit warriors, archers, mages, and priests;
// one warrior and one archer start in squad 1; warriors brace, archers
// snipe, mages throw fireballs, and priests bless (a priest heals by its
// job, and heals do not add up, so the heal ability would give it
// nothing).
func DefaultSetup() Setup {
	var u Unlocked
	for _, j := range tables.Jobs {
		u.Jobs = append(u.Jobs, j.Name)
	}
	for _, a := range tables.Abilities {
		u.Abilities = append(u.Abilities, a.Name)
	}
	return Setup{
		Unlocked:  u,
		SquadJobs: [SquadCount]string{"warrior", "archer", "mage", "priest"},
		Start:     []Member{{Squad: 1, Job: "warrior"}, {Squad: 1, Job: "archer"}},
		Abilities: []JobAbility{
			{Job: "warrior", Ability: "brace"},
			{Job: "archer", Ability: "snipe"},
			{Job: "mage", Ability: "fireball"},
			{Job: "priest", Ability: "blessing"},
		},
	}
}

// FirstPlaySetup is the first-play state of prototype-spec §7.1: warriors
// and archers only and no abilities. Squads 1 and 3 recruit warriors,
// squads 2 and 4 archers; the party starts as in DefaultSetup.
func FirstPlaySetup() Setup {
	return Setup{
		Unlocked:  Unlocked{Jobs: []string{"warrior", "archer"}, Abilities: []string{}},
		SquadJobs: [SquadCount]string{"warrior", "archer", "warrior", "archer"},
		Start:     []Member{{Squad: 1, Job: "warrior"}, {Squad: 1, Job: "archer"}},
		Abilities: []JobAbility{},
	}
}

// resolved is a validated setup as indices into the tables.
type resolved struct {
	jobUnlocked []bool
	squadJob    [SquadCount]JobID
	start       []Member
	abilityOf   []int // by job; -1 for none
	noBoss      bool
}

// Validate reports a setup that cannot be played: an unknown or repeated
// name, a squad job or starting job that is not unlocked, a starting party
// that is empty or larger than the adventurer limit, a starting member in a
// squad that does not exist, or a job given two abilities or a locked one.
func (st Setup) Validate() error {
	_, err := st.resolve()
	return err
}

func (st Setup) resolve() (resolved, error) {
	var errs []error
	add := func(format string, args ...any) { errs = append(errs, fmt.Errorf("core: setup: "+format, args...)) }
	r := resolved{jobUnlocked: make([]bool, len(tables.Jobs)), abilityOf: make([]int, len(tables.Jobs)), noBoss: st.NoBoss}
	for i := range r.abilityOf {
		r.abilityOf[i] = -1
	}
	for _, name := range st.Unlocked.Jobs {
		j := tables.JobIndex(name)
		switch {
		case j < 0:
			add("unknown job %q", name)
		case r.jobUnlocked[j]:
			add("job %q unlocked twice", name)
		default:
			r.jobUnlocked[j] = true
		}
	}
	abUnlocked := make([]bool, len(tables.Abilities))
	for _, name := range st.Unlocked.Abilities {
		a := tables.AbilityIndex(name)
		switch {
		case a < 0:
			add("unknown ability %q", name)
		case abUnlocked[a]:
			add("ability %q unlocked twice", name)
		default:
			abUnlocked[a] = true
		}
	}
	jobOf := func(where, name string) (JobID, bool) {
		j := tables.JobIndex(name)
		if j < 0 {
			add("%s: unknown job %q", where, name)
			return 0, false
		}
		if !r.jobUnlocked[j] {
			add("%s: job %q is not unlocked", where, name)
			return 0, false
		}
		return JobID(j), true
	}
	for q, name := range st.SquadJobs {
		if j, ok := jobOf(fmt.Sprintf("squad %d", q+1), name); ok {
			r.squadJob[q] = j
		}
	}
	if len(st.Start) == 0 || len(st.Start) > int(recruitNode().Limit) {
		add("the starting party has %d adventurers, want 1 to %d", len(st.Start), recruitNode().Limit)
	}
	for i, m := range st.Start {
		if m.Squad < 1 || m.Squad > SquadCount {
			add("starting member %d: squad %d", i, m.Squad)
		}
		jobOf(fmt.Sprintf("starting member %d", i), m.Job)
	}
	r.start = append([]Member(nil), st.Start...)
	for _, ja := range st.Abilities {
		j, ok := jobOf("abilities", ja.Job)
		a := tables.AbilityIndex(ja.Ability)
		switch {
		case a < 0:
			add("unknown ability %q", ja.Ability)
		case !abUnlocked[a]:
			add("ability %q is not unlocked", ja.Ability)
		case ok && r.abilityOf[j] >= 0:
			add("job %q has two abilities", ja.Job)
		case ok:
			r.abilityOf[j] = a
		}
	}
	return r, errors.Join(errs...)
}
