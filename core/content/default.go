package content

// The default tables: the values of docs/design/prototype-spec.md §4, §5.1,
// and §5.2, all 【仮】. Distances are in 1/100 s of enemy walking (1 s =
// 100) and times in ticks (1 s = 10).

var defaultSet = Set{
	Jobs: []Job{
		{Name: "warrior", Tag: TagWarrior, HP: 900, Attack: 90, Range: 50, Interval: 10},
		{Name: "archer", Tag: TagArcher, HP: 550, Attack: 75, Range: 150, Interval: 10},
		{Name: "mage", Tag: TagMage, HP: 500, Attack: 80, Range: 100, Interval: 11, Effects: []Effect{
			{Kind: EffSplash, Amount: 40, Radius: 50},
		}},
		{Name: "priest", Tag: TagPriest, HP: 700, Attack: 40, Range: 50, Interval: 10, Effects: []Effect{
			{Kind: EffHeal, Amount: 100, Radius: 150},
		}},
	},
	Abilities: []Ability{
		{Name: "taunt", Effects: []Effect{{Kind: EffTaunt, Radius: 150}}},
		{Name: "brace", Effects: []Effect{{Kind: EffDamageTaken, Cond: CondHolding, Amount: 50}}},
		{Name: "charge", Effects: []Effect{{Kind: EffSpeed, Cond: CondOrderStart, Amount: 100}}},
		{Name: "snipe", Effects: []Effect{{Kind: EffDamageVsTag, Tag: TagNest | TagMidBoss, Amount: 100}}},
		{Name: "pin", Effects: []Effect{{Kind: EffSlowOnHit, Amount: 50, Ticks: 20}}},
		{Name: "high_ground", Effects: []Effect{{Kind: EffRange, Cond: CondAtGuild, Amount: 100}}},
		{Name: "fireball", Effects: []Effect{{Kind: EffSplash, Amount: 45, Radius: 50}}},
		{Name: "burst", Effects: []Effect{{Kind: EffKillBurst, Amount: 30, Radius: 60}}},
		{Name: "quick_cast", Effects: []Effect{{Kind: EffQuickCast, Amount: 3}}},
		{Name: "heal", Effects: []Effect{{Kind: EffHeal, Amount: 40, Radius: 150}}},
		{Name: "blessing", Effects: []Effect{{Kind: EffGuardAura, Tag: TagWarrior, Amount: 20, Radius: 150}}},
		{Name: "retreat", Effects: []Effect{{Kind: EffSpeed, Cond: CondRunning, Amount: 50}}},
	},
	Nodes: []Node{
		{Name: "recruit", Kind: NodeRecruit, Cost: 30, Growth: 12, Limit: 40},
		{Name: "upgrade", Kind: NodeUpgrade, Cost: 2},
		{Name: "job_change", Kind: NodeJobChange, Cost: 20, StopTicks: 30},
		{Name: "revive", Kind: NodeRevive, Cost: 150, Growth: 20},
	},
	Enemies: []Enemy{
		{Name: "normal", Role: RoleNormal, HP: 200, Attack: 40, Range: 50, Interval: 10, Speed: 10, Loot: 1, Scales: true},
		{Name: "strong", Role: RoleNormal, HP: 600, Attack: 80, Range: 50, Interval: 10, Speed: 10, Loot: 3, Scales: true},
		{Name: "fortress", Tag: TagMidBoss, Role: RoleFortress, HP: 60000, Loot: 50,
			EscortKind: "normal", EscortEvery: 200, EscortCount: 3, EscortMax: 9, Leash: 600},
		{Name: "heavy", Tag: TagMidBoss, Role: RoleHeavy, HP: 30000, Attack: 300, Range: 50, Interval: 15, Speed: 8, Loot: 50,
			Patrol: 800, Chase: 300, Leash: 1500},
		{Name: "boss", Tag: TagBoss, Role: RoleBoss, HP: BossHP, Attack: 800, Range: 100, Interval: 20,
			EscortKind: "normal", EscortEvery: 150, EscortCount: 4, EscortMax: 12, Leash: 800},
	},
}

// BossHP is the boss's hit points: 60 times the median total attack per
// second of the reactive bot's adventurers at 12:00 in the full unlock, in
// runs without the boss (prototype-spec §7.1 ボスの体力の決め方). It is
// measured once and fixed here; it does not follow changes of the bots.
// Measured on seeds 100001–200 with batch/configs/m1-boss-target.json:
// median 10824, so 649440 (prototype-spec §5.2).
const BossHP = 649440

// Default returns the default tables. The caller must not change them.
func Default() *Set { return &defaultSet }
