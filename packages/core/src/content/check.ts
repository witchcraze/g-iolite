import {
  COND_END,
  EFFECT_END,
  EffectKind,
  NODE_END,
  NodeKind,
  ROLE_END,
  Role,
  TAG_END,
  enemyIndex,
  type ContentSet,
  type Effect,
  type EnemyDef,
  type Job,
  type NodeKindValue,
  type UpgradeNode,
} from "./content.js";

// Check reports every problem of a set of tables (0002 §5.2): repeated names,
// missing references, out-of-range values, and strict upgrades within a table.
export function checkContent(s: ContentSet): string[] {
  const errs: string[] = [];
  const add = (msg: string): void => {
    errs.push(msg);
  };

  const checkNames = (table: string, names: readonly string[]): void => {
    const seen = new Set<string>();
    for (let i = 0; i < names.length; i++) {
      const nm = names[i]!;
      if (nm === "") {
        add(`${table} ${i}: empty name`);
      }
      if (seen.has(nm)) {
        add(`${table} "${nm}": repeated name`);
      }
      seen.add(nm);
    }
  };

  checkNames(
    "job",
    s.jobs.map((j) => j.name),
  );
  checkNames(
    "ability",
    s.abilities.map((a) => a.name),
  );
  checkNames(
    "node",
    s.nodes.map((n) => n.name),
  );
  checkNames(
    "enemy",
    s.enemies.map((e) => e.name),
  );

  for (const j of s.jobs) {
    if (j.tag <= 0 || j.tag >= TAG_END) {
      add(`job "${j.name}": tag ${j.tag}`);
    }
    rangeCheck(add, `job ${j.name}`, "hp", j.hp, 1, 100000);
    rangeCheck(add, `job ${j.name}`, "attack", j.attack, 1, 100000);
    rangeCheck(add, `job ${j.name}`, "range", j.range, 1, 1000);
    rangeCheck(add, `job ${j.name}`, "interval", j.interval, 1, 100);
    rangeCheck(add, `job ${j.name}`, "speed", j.speed, 1, 100);
    checkEffects(add, `job ${j.name}`, j.effects);
  }

  for (const a of s.abilities) {
    if (a.effects.length === 0) {
      add(`ability "${a.name}": no effect`);
    }
    checkEffects(add, `ability ${a.name}`, a.effects);
  }

  const kinds = new Set<number>();
  for (const n of s.nodes) {
    const where = `node ${n.name}`;
    if (n.kind <= 0 || n.kind >= NODE_END) {
      add(`${where}: kind ${n.kind}`);
      continue;
    }
    if (kinds.has(n.kind)) {
      add(`${where}: a second node of kind ${n.kind}`);
    }
    kinds.add(n.kind);
    rangeCheck(add, where, "cost", n.cost, 1, 10000);
    switch (n.kind) {
      case NodeKind.Recruit:
        rangeCheck(add, where, "growth", n.growth, 0, 100);
        rangeCheck(add, where, "limit", n.limit, 1, 1000);
        zeroCheck(add, where, "stop_ticks", n.stopTicks);
        break;
      case NodeKind.Revive:
        rangeCheck(add, where, "growth", n.growth, 0, 100);
        zeroCheck(add, where, "limit", n.limit);
        zeroCheck(add, where, "stop_ticks", n.stopTicks);
        break;
      case NodeKind.Upgrade:
        zeroCheck(add, where, "growth", n.growth);
        zeroCheck(add, where, "limit", n.limit);
        zeroCheck(add, where, "stop_ticks", n.stopTicks);
        break;
      case NodeKind.JobChange:
        zeroCheck(add, where, "growth", n.growth);
        zeroCheck(add, where, "limit", n.limit);
        rangeCheck(add, where, "stop_ticks", n.stopTicks, 0, 600);
        break;
    }
  }
  for (let k = 1; k < NODE_END; k++) {
    if (!kinds.has(k as NodeKindValue)) {
      add(`nodes: no node of kind ${k}`);
    }
  }

  for (const e of s.enemies) {
    checkEnemy(add, s, e);
  }
  for (const u of strictUpgrades(s)) {
    add(u);
  }
  return errs;
}

function rangeCheck(
  add: (msg: string) => void,
  where: string,
  field: string,
  v: number,
  lo: number,
  hi: number,
): void {
  if (v < lo || v > hi) {
    add(`${where}: ${field} ${v} is outside ${lo}..${hi}`);
  }
}

function zeroCheck(add: (msg: string) => void, where: string, field: string, v: number): void {
  if (v !== 0) {
    add(`${where}: ${field} must be 0, is ${v}`);
  }
}

function checkEffects(add: (msg: string) => void, where: string, effs: readonly Effect[]): void {
  const seen = new Set<string>();
  let vsTag = 0;
  for (let i = 0; i < effs.length; i++) {
    const e = effs[i]!;
    const w = `${where} effect ${i}`;
    if (e.kind <= 0 || e.kind >= EFFECT_END) {
      add(`${w}: kind ${e.kind}`);
      continue;
    }
    if (e.cond < 0 || e.cond >= COND_END) {
      add(`${w}: condition ${e.cond}`);
    }
    if (e.tag < 0 || e.tag >= TAG_END) {
      add(`${w}: tag ${e.tag}`);
    }
    const key = `${e.kind}:${e.cond}:${e.tag}`;
    if (seen.has(key)) {
      add(`${w}: the same kind, condition and tag twice`);
    }
    seen.add(key);

    let aLo = 0;
    let aHi = 0;
    let rLo = 0;
    let rHi = 0;
    let tLo = 0;
    let tHi = 0;
    let needTag = false;
    switch (e.kind) {
      case EffectKind.DamageTaken:
        aLo = 1;
        aHi = 90;
        break;
      case EffectKind.Speed:
        aLo = 1;
        aHi = 300;
        break;
      case EffectKind.Range:
        aLo = 1;
        aHi = 1000;
        break;
      case EffectKind.DamageVsTag:
        aLo = 1;
        aHi = 1000;
        needTag = true;
        vsTag++;
        if (vsTag > 1) {
          add(`${w}: a second damage-against-tag effect in one row`);
        }
        break;
      case EffectKind.SlowOnHit:
        aLo = 1;
        aHi = 90;
        tLo = 1;
        tHi = 600;
        break;
      case EffectKind.Splash:
        aLo = 1;
        aHi = 100;
        rLo = 1;
        rHi = 1000;
        break;
      case EffectKind.KillBurst:
        aLo = 1;
        aHi = 1000;
        rLo = 1;
        rHi = 1000;
        break;
      case EffectKind.QuickCast:
        aLo = 1;
        aHi = 50;
        break;
      case EffectKind.Taunt:
        rLo = 1;
        rHi = 1000;
        break;
      case EffectKind.Heal:
        aLo = 1;
        aHi = 1000;
        rLo = 1;
        rHi = 1000;
        break;
      case EffectKind.GuardAura:
        aLo = 1;
        aHi = 90;
        rLo = 1;
        rHi = 1000;
        needTag = true;
        break;
    }
    rangeCheck(add, w, "amount", e.amount, aLo, aHi);
    rangeCheck(add, w, "radius", e.radius, rLo, rHi);
    rangeCheck(add, w, "ticks", e.ticks, tLo, tHi);
    if (needTag !== (e.tag !== 0)) {
      add(`${w}: tag ${e.tag} (this kind needs a tag: ${needTag})`);
    }
  }
}

function checkEnemy(add: (msg: string) => void, s: ContentSet, e: EnemyDef): void {
  const where = `enemy ${e.name}`;
  if (e.role <= 0 || e.role >= ROLE_END) {
    add(`${where}: role ${e.role}`);
    return;
  }
  if (e.tag < 0 || e.tag >= TAG_END) {
    add(`${where}: tag ${e.tag}`);
  }
  rangeCheck(add, where, "hp", e.hp, 1, 100000000);
  if (e.role === Role.Normal) {
    rangeCheck(add, where, "loot", e.loot ?? 0, 1, 1000);
  } else if (e.loot !== undefined) {
    add(`${where}: loot ${e.loot} (only normal enemies have loot; a Hikui pays apex_loot)`);
  }
  const fights = e.role !== Role.Fortress;
  if (fights) {
    rangeCheck(add, where, "attack", e.attack, 1, 100000);
    rangeCheck(add, where, "range", e.range, 1, 1000);
    rangeCheck(add, where, "interval", e.interval, 1, 100);
  } else {
    zeroCheck(add, where, "attack", e.attack);
    zeroCheck(add, where, "range", e.range);
    zeroCheck(add, where, "interval", e.interval);
  }
  const walks = e.role === Role.Normal || e.role === Role.Heavy;
  if (walks) {
    rangeCheck(add, where, "speed", e.speed, 1, 100);
  } else {
    zeroCheck(add, where, "speed", e.speed);
  }
  const escorts = e.role === Role.Fortress || e.role === Role.Boss;
  if (escorts) {
    const k = enemyIndex(s, e.escortKind);
    if (k < 0) {
      add(`${where}: escort kind "${e.escortKind}" does not exist`);
    } else if (s.enemies[k]!.role !== Role.Normal) {
      add(`${where}: escort kind "${e.escortKind}" is not a normal enemy`);
    }
    rangeCheck(add, where, "escort_every", e.escortEvery, 1, 6000);
    rangeCheck(add, where, "escort_count", e.escortCount, 1, 50);
    rangeCheck(add, where, "escort_max", e.escortMax, e.escortCount, 200);
  } else if (
    e.escortKind !== "" ||
    e.escortEvery !== 0 ||
    e.escortCount !== 0 ||
    e.escortMax !== 0
  ) {
    add(`${where}: escorts on a role that puts out none`);
  }
  if (e.role === Role.Heavy) {
    rangeCheck(add, where, "patrol", e.patrol, 1, 3000);
    rangeCheck(add, where, "chase", e.chase, 1, 3000);
    rangeCheck(add, where, "leash", e.leash, e.patrol, 5000);
  } else {
    zeroCheck(add, where, "patrol", e.patrol);
    zeroCheck(add, where, "chase", e.chase);
    if (escorts) {
      rangeCheck(add, where, "leash", e.leash, 1, 5000);
    } else {
      zeroCheck(add, where, "leash", e.leash);
    }
  }
  if (e.scales !== (e.role === Role.Normal)) {
    add(`${where}: scales ${e.scales} (only normal enemies grow with the strength step)`);
  }
}

interface MetricValue {
  readonly key: string;
  readonly v: number;
  readonly higher: boolean;
}

function effectValues(effs: readonly Effect[]): MetricValue[] {
  const out: MetricValue[] = [];
  for (const e of effs) {
    const k = `effect ${e.kind} cond ${e.cond} tag ${e.tag}`;
    out.push(
      { key: `${k} amount`, v: e.amount, higher: true },
      { key: `${k} radius`, v: e.radius, higher: true },
      { key: `${k} ticks`, v: e.ticks, higher: true },
    );
  }
  return out;
}

function jobValues(j: Job): MetricValue[] {
  return [
    { key: "hp", v: j.hp, higher: true },
    { key: "attack", v: j.attack, higher: true },
    { key: "range", v: j.range, higher: true },
    { key: "interval", v: j.interval, higher: false },
    { key: "speed", v: j.speed, higher: true },
    ...effectValues(j.effects),
  ];
}

function nodeValues(n: UpgradeNode): MetricValue[] {
  const k = `node ${n.kind}`;
  return [
    { key: `${k} present`, v: 1, higher: true },
    { key: `${k} cost`, v: n.cost, higher: false },
    { key: `${k} growth`, v: n.growth, higher: false },
    { key: `${k} limit`, v: n.limit, higher: true },
    { key: `${k} stop_ticks`, v: n.stopTicks, higher: false },
  ];
}

function atLeast(a: readonly MetricValue[], b: readonly MetricValue[]): boolean {
  const get = (vs: readonly MetricValue[], key: string): MetricValue | undefined => {
    for (const v of vs) {
      if (v.key === key) {
        return v;
      }
    }
    return undefined;
  };
  const keySet = new Set<string>();
  for (const v of a) keySet.add(v.key);
  for (const v of b) keySet.add(v.key);
  const keys = Array.from(keySet).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));

  for (const k of keys) {
    const foundA = get(a, k);
    const foundB = get(b, k);
    const higher = (foundA?.higher ?? false) || (foundB?.higher ?? false);
    const va = foundA ? foundA.v : 0;
    const vb = foundB ? foundB.v : 0;
    if (higher && va < vb) {
      return false;
    }
    if (!higher && va > vb) {
      return false;
    }
  }
  return true;
}

// StrictUpgrades lists every pair of rows of the same table where one row is
// as good as the other in every value (prototype-spec §6.3, rule 02 §3).
export function strictUpgrades(s: ContentSet): string[] {
  const out: string[] = [];
  const checkPairs = (
    table: string,
    n: number,
    name: (i: number) => string,
    vals: (i: number) => MetricValue[],
  ): void => {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i !== j && atLeast(vals(i), vals(j)) && (i < j || !atLeast(vals(j), vals(i)))) {
          out.push(`${table} "${name(i)}" is as good as "${name(j)}" in every value`);
        }
      }
    }
  };
  checkPairs(
    "job",
    s.jobs.length,
    (i) => s.jobs[i]!.name,
    (i) => jobValues(s.jobs[i]!),
  );
  checkPairs(
    "ability",
    s.abilities.length,
    (i) => s.abilities[i]!.name,
    (i) => effectValues(s.abilities[i]!.effects),
  );
  checkPairs(
    "node",
    s.nodes.length,
    (i) => s.nodes[i]!.name,
    (i) => nodeValues(s.nodes[i]!),
  );
  return out;
}
