// Routine refuel_round (plain code, no model): tops up the fuel of every remembered burner machine and hovers each one in the
// same visit, so the facts a goal check reads are fresh. Machines come from what the agent looked at or placed (Memory), or from
// a list it gives. It walks the short way round, never spends the last `reserve` of the fuel it carries, and reports per machine
// what it held, what was added and what could not be reached. Expected trouble comes back as rows and reasons; an error from a
// sense or a primitive ends the round as {ok: false, reason, rows so far}, never as a throw.
import type { Player } from '../player.ts';
import type { Looks } from '../looks.ts';
import type { Hovered, Pos } from '../senses.ts';
import type { GameData } from '../gamedata.ts';
import type { Clock, Memory } from '../memory.ts';
import { brokenFeeds, fedState, unfed } from '../fed.ts';
import { Cancelled, STOP_WORDS, runningSignal, stopReason, type StopReason } from '../cancel.ts';

export const REFUEL = { name: 'refuel_round', version: 7 } as const;
/** A boiler is fuelled first and to a target that lasts this long at the rate the plant draws (a fuel slot holds one stack: BOILER_STACK). */
export const BOILER_LASTS_SECONDS = 600;
/** A boiler slot holds one stack of coal. */
export const BOILER_STACK = 50;
/** The plant draws at least this much (one lab); reckoned draw below it is not believed. */
export const BOILER_MIN_WATTS = 100_000;
/** Power an inserter takes when it moves (the game data lists no inserters). */
export const INSERTER_WATTS = 13_200;
export const BOILER = 'boiler';
/** Coal a chest keeps when the round takes from it (the charter goal "The coal chest holds at least 10 coal"). */
export const COAL_CHEST_KEEP = 10;
/** Coal a chest keeps when it feeds a machine through an inserter: it is that machine's supply, whoever built it. */
export const COAL_FEED_KEEP = 20;
/** Coal a burner mining drill mines a second on coal: the game data speed (0.25, coal mines in 1 s: data/gamedata.json) halved for caution. */
export const DRILL_COAL_RATE = 0.125;
/** Seconds one coal runs a burner mining drill (4 MJ at 150 kW). */
export const DRILL_COAL_SECONDS = 4e6 / 150_000;
/** A drill-fed chest that was found empty this many visits in a row is left alone for EMPTY_WAIT_SECONDS. */
export const EMPTY_VISITS_MAX = 2;
export const EMPTY_WAIT_SECONDS = 300;
/** A stack of coal (a chest slot or the bag holds this many). */
export const COAL_STACK = 50;
/** A machine holding under this share of the target is dry or low: it comes before the chest goal (the chest may be emptied for it). */
export const LOW_SHARE = 0.25;
/** A coal patch farther than this (tiles) is not walked to for hand-mining. */
export const GATHER_RANGE = 60;
/** Seconds the fetch leaves for fuelling when it hand-mines. */
const GATHER_MARGIN = 45;
/** Items a furnace puts in its output slot (a stack is 100). */
export const FURNACE_OUTPUTS = ['iron-plate', 'copper-plate', 'steel-plate', 'stone-brick'];
/** Output above half a stack is taken out when a round is asked to collect. */
export const HALF_STACK = 50;
/** Machines that burn fuel, by entity name; a hovered machine that shows a fuel slot counts too. */
export const BURNERS = ['burner-mining-drill', 'stone-furnace', 'steel-furnace', 'boiler', 'burner-inserter'];
export const DEFAULT_TARGET = 20;
export const DEFAULT_RESERVE = 10;
const REACH_WALK = 6; // closer than this and it does not walk
const NON_BURNER_TYPES = new Set(['resource', 'tree', 'simple-entity']);

export type RefuelHands = Pick<Player, 'self' | 'walkTo' | 'insertInto' | 'releaseAll'> & Partial<Pick<Player, 'takeFrom'>> & {
  looks: Pick<Looks, 'at' | 'inventory' | 'changed' | 'memory'>;
};
export type Machine = { name: string; position: Pos };
export type RefuelOptions = {
  /** Fuel item. Default coal. */
  item?: string;
  /** Fuel items each machine should hold afterwards. Default 20. */
  target?: number;
  /** Fuel items that stay in the inventory. Default 10. */
  reserve?: number;
  /** What machines burn: with it a boiler's target comes from the draw of the plant (see boilerRate); without, the plain target or the boiler minimum. */
  burn?: Burn;
  /** Coal per second a boiler burns, when upkeep has measured it; else reckoned from the machines looked at. */
  boilerRate?: number;
  /** Which machines; default every remembered burner machine. */
  machines?: Machine[];
  /** Machines the others depend on (a drill that feeds the coal chest): visited first and filled to the target before the rest share what is left. */
  priority?: Machine[];
  maxSeconds?: number;
  /** When the bag is short of fuel: where coal may be fetched (chests, then hand-mining). Without it a short bag fails at once. */
  fetch?: FetchOptions;
  /** Only walk and look: no fuel is needed or inserted, nothing is read from the inventory (a watch tour). */
  lookOnly?: boolean;
  /** Takes these items out of every visited machine that holds more than `above` of one (a furnace with a full output slot). Needs takeFrom in the hands. */
  collect?: { items: string[]; above: number };
  /** Machines the caller knows get their fuel by themselves: visited if listed, never fuelled. */
  leave?: (m: Machine) => boolean;
  /** Aborted (rig/src/cancel.ts): the round ends as ok with the rows so far and interrupted: the reason; the rest is listed as not visited. Default: the signal of the call it runs in. */
  signal?: AbortSignal;
  now?: () => number;
};
/** Hands of the coal fetch: the same walk, take and look the take_from tool goes through (guarded by the caller). */
export type CoalHands = {
  position(): Promise<Pos>;
  carried(item: string): Promise<number | null>;
  walkTo(p: Pos, reach: number, timeoutMs?: number): Promise<{ ok: true } | { ok: false; reason: string }>;
  takeFrom(e: Machine, item: string): Promise<{ ok: true; taken: Record<string, number> } | { ok: false; reason: string; refused?: boolean }>;
  /** Puts n items (at most one stack) back into slot `slot` of a chest (default 1): the part the chest keeps and what the bag does not need. Absent: nothing is put back. */
  putBack?(e: Machine, item: string, n: number, slot?: number): Promise<{ ok: boolean; reason?: string }>;
  /** Gives whole stacks of the item back to the chest, up to n in all, the way a player does (the chest window open, Ctrl+click a stack in the bag): the game puts it wherever it fits. moved is what left the bag. A full chest: ok false, the stack stays in the bag. */
  putStacks?(e: Machine, item: string, n: number, /** It came out of this chest a moment ago: it goes back whatever the chest feeds. */ back?: boolean): Promise<{ ok: boolean; moved?: number; reason?: string }>;
  /** Empties the hand (a put-back that failed in the middle may leave a stack in it). */
  clearCursor?(): Promise<unknown>;
  /** Hovers an entity again (a chest just taken from, after the put-back), so its fact is fresh. */
  look?(e: Machine): Promise<void>;
  changed(kind: string): void;
};
export type FetchOptions = {
  hands: CoalHands;
  /** Hand-mines this many of the fuel (the gather routine), when no chest gave any. Absent: no hand-mining. */
  gather?: (count: number, maxSeconds: number) => Promise<{ ok: boolean; gathered: number; reason?: string }>;
  /** Coal that stays in a chest. Default COAL_CHEST_KEEP. */
  keep?: number;
};
export type Row = { name: string; x: number; y: number; had?: number; added: number; now?: number; status?: string; note?: string; /** A boiler: minutes its fuel lasts at the reckoned rate. */ lastsMinutes?: number; /** Items taken out of the machine (collect). */ took?: Record<string, number> };
type Summary = { item: string; /** The boiler, when the round did one: fuel held and how long it lasts. */ boiler?: string; /** What the fetch did or looked for, when it ran. */ fetch?: string[]; target: number; reserve: number; carried: number; left: number; machines: Row[]; unreachable: { name: string; x: number; y: number; reason: string }[]; seconds: number; routine: string; version: number; /** Belt feeds found broken (rig/src/fed.ts), each said once. */ feeds?: string[] };
export type RefuelResult = ({ ok: true; interrupted?: StopReason } & Summary) | ({ ok: false; reason: string } & Summary);

/** Fuel items the last look of a machine showed (0 when it was never looked at). */
function heldBefore(mem: Looks['memory'], m: Machine): number {
  for (const key of mem.keys('at')) {
    const f = mem.recall<Hovered>('at', key, { tick: 0, wall: 0 })?.value;
    if (f && f.name === m.name && dist(f.position, m.position) < 0.5) return fuelOf(f);
  }
  return 0;
}
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const fuelOf = (h: Hovered) => (h.fuel ?? []).reduce((s, i) => s + i.count, 0);
const r1 = (n: number) => Math.round(n * 10) / 10;

/** A machine that is gone is no longer known: every placement and hover fact of that name at that spot is dropped (as pick_up_entity does). */
function forgetMachine(mem: Looks['memory'], m: Machine): void {
  const now = { tick: 0, wall: 0 };
  unfed(mem, m);
  for (const kind of ['at', 'placed']) {
    for (const key of mem.keys(kind)) {
      const v = mem.recall<{ name?: string; position?: Pos }>(kind, key, now)?.value;
      if (v?.name === m.name && v.position && dist(v.position, m.position) < 0.5) mem.forget(kind, key);
    }
  }
}

/** One machine's hover facts are doubtful (a transfer touched it, or its re-read failed); every other machine's look stays as true as it was. */
function staleMachine(mem: Looks['memory'] | Memory, m: { name: string; position: Pos }): void {
  const now = { tick: 0, wall: 0 };
  for (const key of mem.keys('at')) {
    const v = mem.recall<{ name?: string; position?: Pos }>('at', key, now)?.value;
    if (v?.name === m.name && v.position && dist(v.position, m.position) < 0.5) mem.invalidate('at', key);
  }
}

/** The burner machines Memory knows that are fuelled by hand, once each (a hover fact wins over a placement). */
export function rememberedBurners(memory: Looks['memory'], now = { tick: 0, wall: 0 }): Machine[] {
  const out: Machine[] = [];
  const add = (name: string, position: Pos) => { if (!out.some((m) => m.name === name && dist(m.position, position) < 0.5)) out.push({ name, position }); };
  for (const key of memory.keys('at')) {
    const f = memory.recall<Hovered>('at', key, now);
    if (f && !NON_BURNER_TYPES.has(f.value.type) && (BURNERS.includes(f.value.name) || (f.value.fuel?.length ?? 0) > 0)) add(f.value.name, f.value.position);
  }
  for (const key of memory.keys('placed')) {
    const f = memory.recall<Machine>('placed', key, now);
    if (f && BURNERS.includes(f.value.name)) add(f.value.name, f.value.position);
  }
  return out.filter((m) => fedState(memory, m, now) !== 'fed');
}

/** What a machine burns and what its fuel holds, from the game data (data/gamedata.json). */
export type Burn = { watts(machine: string): number | undefined; joules(item: string): number; /** Watts an electric machine draws when it works (lab, assembling machine, electric drill, inserter). */ electric?(machine: string): number | undefined };
export function burnOf(data: Pick<GameData, 'machines' | 'drills' | 'fuels' | 'power' | 'labs'>): Burn {
  return {
    watts: (n) => data.drills[n]?.watts || data.machines[n]?.watts || (n === data.power.boiler.name ? data.power.boiler.watts : undefined) || undefined,
    joules: (i) => data.fuels[i]?.joules ?? data.fuels.coal?.joules ?? 4e6,
    electric: (n) => (n === 'inserter' ? INSERTER_WATTS : data.labs?.[n]?.watts ?? [data.drills[n], data.machines[n]].find((m) => m?.source === 'electric')?.watts),
  };
}

/**
 * Coal per second the boiler burns: the draw of the electric machines the agent has looked at (a boiler burns what its engines supply, 1 W is 1 J/s),
 * at least BOILER_MIN_WATTS, at most what one boiler gives. A rate measured from two looks (upkeep) replaces this.
 */
export function boilerRate(memory: Looks['memory'] | Memory, now: Clock, burn: Burn, boilerWatts = 1.8e6): number {
  let w = 0;
  const seen: Pos[] = [];
  for (const key of memory.keys('at')) {
    const f = memory.recall<Hovered>('at', key, now)?.value;
    if (!f || seen.some((p) => dist(p, f.position) < 0.5)) continue;
    const e = burn.electric?.(f.name);
    if (e) { w += e; seen.push(f.position); }
  }
  return Math.min(boilerWatts, Math.max(BOILER_MIN_WATTS, w)) / burn.joules('coal');
}
/** Coal items that last BOILER_LASTS_SECONDS at this rate (never above a stack, never under the plain target). */
export const boilerTarget = (rate: number, plain = DEFAULT_TARGET) => Math.min(BOILER_STACK, Math.max(plain, Math.ceil(rate * BOILER_LASTS_SECONDS)));
/** Seconds that this many coal last at this rate. */
export const lastsSeconds = (coal: number, rate: number) => (rate > 0 ? coal / rate : Infinity);

/** The status lines of a machine that is not doing its work: it burns no fuel while it is seen so. */
const IDLE = /waiting|no.?minable|full.?output|no.?ingredients|no.?input|disabled|no.?power/i;

/** What the fuel of one remembered burner machine is worth now: the look's fuel, less the burning since (none if it was seen idle). */
export type FuelEstimate = { name: string; position: Pos; /** Seconds of burning left; 0 when it was seen without fuel. */ seconds: number; items: number; ageSeconds: number; idle: boolean; watts: number;
  /** Seen idle more than IDLE_TRUST_SECONDS ago: it may have restarted, so the time beyond that is counted as burnt. */
  unknown: boolean };
/** An idle observation is believed for this long (it burns nothing while idle); older, the machine may have started again. */
export const IDLE_TRUST_SECONDS = 300;

/**
 * An estimate per remembered burner machine that was looked at (hover facts only: a machine only placed has no fuel reading).
 * Stale facts count: the estimate is decayed by their age, a look refreshes it. Pure: no game access.
 */
export function estimateFuel(memory: Looks['memory'] | Memory, now: Clock, burn: Burn): FuelEstimate[] {
  const out: FuelEstimate[] = [];
  const pairs = coalPairs(memory, now);
  for (const key of memory.keys('at')) {
    const f = memory.recall<Hovered>('at', key, now);
    if (f && pairs.some((p) => p.name === f.value.name && dist(p.position, f.value.position) < 0.5)) continue; // it feeds itself
    if (!f || NON_BURNER_TYPES.has(f.value.type) || !(BURNERS.includes(f.value.name) || (f.value.fuel?.length ?? 0) > 0)) continue;
    const watts = burn.watts(f.value.name), fed = fedState(memory, f.value, now);
    if (!watts || fed === 'fed' || fed === 'check') continue; // a belt feeds it (rig/src/fed.ts)
    const have = (f.value.fuel ?? []).reduce((s, i) => s + i.count * burn.joules(i.name), 0);
    const idle = !!f.value.status && IDLE.test(f.value.status);
    const ageSeconds = f.ageTicks / 60;
    const e: FuelEstimate = { name: f.value.name, position: f.value.position, seconds: Math.max(0, have / watts - (idle ? Math.max(0, ageSeconds - IDLE_TRUST_SECONDS) : ageSeconds)), items: fuelOf(f.value), ageSeconds, idle, watts, unknown: idle && ageSeconds > IDLE_TRUST_SECONDS };
    const same = out.findIndex((o) => o.name === e.name && dist(o.position, e.position) < 0.5);
    if (same < 0) out.push(e); else if (e.ageSeconds < out[same].ageSeconds) out[same] = e;
  }
  return out;
}

/** Nearest neighbour from `from`, then 2-opt on the open path: the short way round. */
export function shortWay<T extends { position: Pos }>(from: Pos, list: T[]): T[] {
  const left = [...list];
  const path: T[] = [];
  let at = from;
  while (left.length) {
    let best = 0;
    for (let i = 1; i < left.length; i++) if (dist(at, left[i].position) < dist(at, left[best].position)) best = i;
    const [m] = left.splice(best, 1);
    path.push(m);
    at = m.position;
  }
  const len = (p: T[]) => p.reduce((s, m, i) => s + dist(i ? p[i - 1].position : from, m.position), 0);
  for (let improved = true, guard = 0; improved && guard < 50; guard++) {
    improved = false;
    for (let i = 0; i < path.length - 1; i++) {
      for (let j = i + 1; j < path.length; j++) {
        const cand = [...path.slice(0, i), ...path.slice(i, j + 1).reverse(), ...path.slice(j + 1)];
        if (len(cand) + 1e-9 < len(path)) { path.splice(0, path.length, ...cand); improved = true; }
      }
    }
  }
  return path;
}

const r0 = (p: Pos) => `${r1(p.x)}, ${r1(p.y)}`;
type Now = { tick: number; wall: number };

/** A drill-fed chest that was looked at empty: what it probably holds by now, reckoned from the drill's rate and the age of the look. */
export type RefillChest = { name: string; position: Pos; /** The coal drill that fills it (the first of them). */ drill: Machine; ageSeconds: number; estimate: number; /** Reckoned to hold enough to be worth a walk. */ source: boolean; why?: 'no_fuel' | 'few' | 'waits' };
const STOPPED = /no.?fuel|no.?power|disabled|waiting|full.?output|no.?minable|no.?input/i;
const visitKey = (p: Pos) => `${p.x},${p.y}`;

/** The visit of a drill-fed chest found empty (got false) counts toward the wait; one that gave coal clears it. */
export function noteChestVisit(memory: Looks['memory'] | Memory, now: Now, p: Pos, got: boolean): void {
  if (got) { memory.forget('coalvisit', visitKey(p)); return; }
  const was = memory.recall<{ empty: number }>('coalvisit', visitKey(p), now)?.value.empty ?? 0;
  memory.remember('coalvisit', visitKey(p), { empty: was + 1 }, now);
}

/**
 * Chests that a coal drill fills and that the agent looked at empty. The estimate is the last seen count (0) plus DRILL_COAL_RATE times the
 * seconds the drill ran since that look: from the look to now, but not past the fuel its own last look showed (DRILL_COAL_SECONDS a coal),
 * and not at all when that look read a stopped status. It is a source once it reaches min(need, COAL_CHEST_KEEP); after EMPTY_VISITS_MAX
 * empty visits in a row it waits EMPTY_WAIT_SECONDS. A chest without a coal drill is never listed.
 */
export function refillChests(memory: Looks['memory'] | Memory, now: Now, need = COAL_CHEST_KEEP): RefillChest[] {
  const keys = memory.keys('at');
  const facts = keys.map((k) => memory.recall<Hovered>('at', k, now)).filter((r): r is NonNullable<typeof r> => !!r?.value.position);
  const out: RefillChest[] = [];
  for (const c of facts) {
    if (!/chest$/.test(c.value.name) || (c.value.contents ?? []).some((i) => i.name === 'coal' && i.count > 0)) continue;
    const drills = facts.filter((d) => d.value.mining_target?.name === 'coal' && d.value.drop_target && d.value.drop_target.name === c.value.name && dist(d.value.drop_target.position, c.value.position) < 0.5);
    if (!drills.length) continue;
    let seconds = 0, stopped = false;
    for (const d of drills) {
      if (d.value.status && STOPPED.test(d.value.status)) { stopped = true; continue; }
      const runs = fuelOf(d.value) * DRILL_COAL_SECONDS; // seconds its last look's fuel keeps it running
      const until = Math.min(now.tick, d.tick + runs * 60);
      const s = Math.max(0, until - c.tick) / 60;
      if (s <= 0) stopped = stopped || until <= c.tick; else seconds += s;
    }
    const estimate = Math.floor(DRILL_COAL_RATE * seconds);
    const visits = memory.recall<{ empty: number }>('coalvisit', visitKey(c.value.position), now);
    const why = visits && visits.value.empty >= EMPTY_VISITS_MAX && visits.ageTicks / 60 < EMPTY_WAIT_SECONDS ? 'waits' as const
      : estimate < Math.max(1, Math.min(need, COAL_CHEST_KEEP)) ? (seconds <= 0 && stopped ? 'no_fuel' as const : 'few' as const) : undefined;
    out.push({ name: c.value.name, position: c.value.position, drill: { name: drills[0].value.name, position: drills[0].value.position }, ageSeconds: Math.round(c.ageTicks / 60), estimate, source: !why, ...(why ? { why } : {}) });
  }
  return out;
}

/** The words for a drill-fed chest: an estimate says so, a stopped coal drill says to fuel it first. */
export function refillNote(c: RefillChest): string {
  const chest = `the chest at ${r0(c.position)} that your coal drill fills`;
  if (c.why === 'no_fuel') return `${chest} is empty (looked ${c.ageSeconds} s ago) and the coal drill at ${r0(c.drill.position)} has no fuel, so it stays empty: gather a little coal by hand and fuel the coal drill first`;
  if (c.why === 'waits') return `${chest} was found empty ${EMPTY_VISITS_MAX} times in a row: it waits ${EMPTY_WAIT_SECONDS / 60} minutes before the next try`;
  return `${chest} probably holds about ${c.estimate} coal by now (empty ${c.ageSeconds} s ago)${c.why === 'few' ? ': too little yet' : ''}`;
}

/** Coal one drill of a self-feeding pair gains a second while its partner feeds it: what the partner mines less what it burns itself. */
const PAIR_GAIN = 0.2;
/** A drill of a pair is worth emptying from this much on; its partner must hold PARTNER_MIN, which starts it again. */
const PAIR_WORTH = 10, PARTNER_MIN = 3;
/** What a trip leaves in the drill it takes from: a teammate may empty the partner a moment later, and a pair with no coal at all stops for good. */
const PAIR_LEAVE = 5;
/** The burner drills on coal that feed each other (each drops into the other), with what their fuel slots hold by now. Such a pair never runs dry and is the coal supply: one of the two can be emptied, the other fills it again. */
export function coalPairs(memory: Looks['memory'] | Memory, now: Now): { name: string; position: Pos; partner: Pos; holds: number; partnerHolds: number }[] {
  const drills = memory.keys('at').map((k) => memory.recall<Hovered>('at', k, now)).filter((r): r is NonNullable<typeof r> => !!r?.value.position && r.value.mining_target?.name === 'coal' && BURNERS.includes(r.value.name));
  const holds = (r: (typeof drills)[number]) => Math.min(COAL_STACK, Math.floor(fuelOf(r.value) + (r.ageTicks / 60) * PAIR_GAIN));
  const into = (a: Hovered, b: Hovered) => a.drop_target?.name === b.name && dist(a.drop_target.position, b.position) < 0.5;
  return drills.flatMap((d) => { const p = drills.find((q) => q !== d && into(d.value, q.value) && into(q.value, d.value)); return p && fuelOf(d.value) + fuelOf(p.value) > 0 ? [{ name: d.value.name, position: d.value.position, partner: p.value.position, holds: holds(d), partnerHolds: holds(p) }] : []; });
}

/** Remembered chests that hold coal as last looked at, that a coal drill drops into and were never looked at, or that a drill fills and were looked at empty long enough ago (refillChests); nearest first. */
export function coalChests(memory: Looks['memory'] | Memory, now: Now, from: Pos, need = COAL_CHEST_KEEP): { name: string; position: Pos; known?: number; estimate?: { count: number; ageSeconds: number }; /** A drill of a self-feeding pair: its partner. */ partner?: Pos }[] {
  const found: { name: string; position: Pos; known?: number; estimate?: { count: number; ageSeconds: number }; partner?: Pos }[] = [];
  for (const p of coalPairs(memory, now)) if (p.holds >= PAIR_WORTH && p.partnerHolds >= PARTNER_MIN) found.push({ name: p.name, position: p.position, known: p.holds, partner: p.partner });
  const hovered: Hovered[] = memory.keys('at').map((k) => memory.recall<Hovered>('at', k, now)?.value).filter((v): v is Hovered => !!v?.position);
  for (const h of hovered) {
    if (!/chest$/.test(h.name)) continue;
    const n = (h.contents ?? []).filter((i) => i.name === 'coal').reduce((s, i) => s + i.count, 0);
    if (n > 0) found.push({ name: h.name, position: h.position, known: n });
  }
  for (const h of hovered) {
    const d = h.drop_target;
    if (h.mining_target?.name !== 'coal' || !d || !/chest$/.test(d.name) || found.some((f) => dist(f.position, d.position) < 0.5)) continue;
    if (hovered.some((c) => c.name === d.name && dist(c.position, d.position) < 0.5)) continue; // looked at, and it held no coal then (refillChests may bring it back)
    found.push({ name: d.name, position: d.position });
  }
  for (const r of refillChests(memory, now, need)) if (r.source && !found.some((f) => dist(f.position, r.position) < 0.5)) found.push({ name: r.name, position: r.position, estimate: { count: r.estimate, ageSeconds: r.ageSeconds } });
  return found.sort((a, b) => dist(a.position, from) - dist(b.position, from));
}

/**
 * Whether a remembered inserter stands between this chest and a machine, in a straight line. A look does not give an inserter's facing,
 * so a chest that only receives from a machine counts too (it then keeps more than it needs to).
 */
export function feedsMachine(memory: Looks['memory'] | Memory, now: Now, chest: Pos): boolean {
  const known = ['at', 'placed'].flatMap((kind) => memory.keys(kind).map((k) => memory.recall<Machine>(kind, k, now)?.value)).filter((v): v is Machine => !!v?.position && !!v.name);
  return known.some((i) => {
    if (!/inserter/.test(i.name)) return false;
    const dx = i.position.x - chest.x, dy = i.position.y - chest.y;
    const reach = /long-handed/.test(i.name) ? 2 : 1;
    if (Math.abs(Math.hypot(dx, dy) - reach) > 0.1 || Math.min(Math.abs(dx), Math.abs(dy)) > 0.1) return false;
    const other = { x: i.position.x + dx, y: i.position.y + dy };
    return known.some((m) => /furnace|boiler|assembling|lab$|drill/.test(m.name) && Math.abs(m.position.x - other.x) <= 1.6 && Math.abs(m.position.y - other.y) <= 1.6);
  });
}

/** Known coal patch centres (map and around looks), nearest first. */
export function coalPatches(memory: Looks['memory'] | Memory, now: Now, from: Pos): Pos[] {
  const list: Pos[] = [];
  for (const kind of ['map', 'around']) {
    for (const k of memory.keys(kind)) {
      const v = memory.recall<{ patches?: { resource: string; centroid: Pos }[]; resources?: { resource: string; centroid: Pos }[] }>(kind, k, now)?.value;
      for (const p of [...(v?.patches ?? []), ...(v?.resources ?? [])]) if (p.resource === 'coal' && p.centroid) list.push(p.centroid);
    }
  }
  return list.sort((a, b) => dist(a, from) - dist(b, from));
}

/**
 * Walks to remembered coal chests, nearest first, and takes coal until the bag holds `need`; a chest keeps `keep` of it. take_from moves
 * every stack of coal (no smaller take exists), so what the bag does not need (everything above `need`) and the part the chest keeps are
 * put back in the same visit, in a finally: on every exit after the take. The bag ends at `need` (plus nothing), the chest holds the rest. Machines come before the chest goal: while the bag holds
 * less than `urgent` (what the dry or low machines need), a chest at or under the keep is taken too and only the coal above `urgent` goes back. The hands are guarded: a chest of another agent is refused and the reason (it names the owner) is reported.
 * One implementation for the refuel round and for fuel upkeep.
 */
export async function takeCoalFromChests(h: CoalHands, memory: Looks['memory'] | Memory, o: { now: Now; need: number; left: () => number; signal?: AbortSignal; skip?: Pos[]; keep?: number; urgent?: number; /** Coal the bag needs so the agent's own boiler does not go dark: only then a feeding chest goes under COAL_FEED_KEEP. */ boiler?: number }):
  Promise<{ carried: number; took: string[]; refused: Pos[]; chests: number; stranded?: { chest: Pos; coal: number }[] }> {
  const took: string[] = [], refused: Pos[] = [], stranded: { chest: Pos; coal: number }[] = [];
  const keep = o.keep ?? COAL_CHEST_KEEP;
  const signal = o.signal ?? runningSignal();
  let carried = (await h.carried('coal')) ?? 0;
  const me = await h.position();
  const list = coalChests(memory, o.now, me, Math.max(1, o.need - carried));
  if (carried >= o.need) return { carried, took, refused, chests: list.length };
  const waiting = refillChests(memory, o.now, Math.max(1, o.need - carried)).filter((r) => !r.source).map(refillNote); // said at the end, when the bag is still short
  const emptied: Pos[] = [];
  for (const c of list) {
    const where = `the ${c.name} at ${r0(c.position)}`;
    if (c.partner && emptied.some((p) => dist(p, c.partner!) < 0.5)) continue; // one of a pair stays full: it starts the other again
    if (o.skip?.some((p) => dist(p, c.position) < 0.5)) { took.push(`skipped ${where}: refused earlier in this run`); continue; }
    const feeds = !c.partner && feedsMachine(memory, o.now, c.position);
    const dark = feeds && (o.boiler ?? 0) > carried ? o.boiler! : 0; // the boiler comes before the feeding chest's floor
    const floor = c.partner ? PAIR_LEAVE : feeds ? Math.max(keep, COAL_FEED_KEEP) : keep;
    const urgent = feeds ? dark : (o.urgent ?? 0) > carried ? o.urgent! : 0; // dry machines to run: the chest goal waits
    if (c.known !== undefined && c.known <= floor && !urgent) { took.push(feeds ? `${where} holds ${c.known} coal and feeds a machine through an inserter: ${floor} stay in it` : `${where} holds ${c.known} coal, the chest goal keeps ${keep}`); continue; }
    const why = stopReason(signal);
    if (why) { took.push(`stopped before the chest: ${STOP_WORDS[why]}`); break; }
    if (o.left() < 5000) { took.push('out of time before the chest'); break; }
    const here = await h.position();
    const w = dist(here, c.position) > 6 ? await h.walkTo(c.position, 3.5, Math.max(1000, o.left() - 3000)) : { ok: true as const };
    if (!w.ok) { took.push(`could not walk to ${where} (${w.reason})`); continue; }
    const t = await h.takeFrom({ name: c.name, position: c.position }, 'coal');
    if (c.estimate && (t.ok ? (t.taken.coal ?? 0) === 0 : /item not in the entity|nothing taken/.test(t.reason))) noteChestVisit(memory, o.now, c.position, false); // the estimate was wrong: the look below restarts it
    else if (c.estimate && t.ok) noteChestVisit(memory, o.now, c.position, true);
    h.changed('inventory'); staleMachine(memory, c); // a take changes the bag and this chest, no other machine's look
    if (t.ok) {
      const got = t.taken.coal ?? 0;
      const roundedNeed = Math.ceil(o.need / COAL_STACK) * COAL_STACK; // the bag keeps whole stacks: a part stack would need single clicks
      if (c.partner) emptied.push(c.position);
      const stackBack = h.putStacks && !c.partner ? Math.min(got, Math.floor(Math.max(0, carried + got - roundedNeed) / COAL_STACK) * COAL_STACK) : 0; // more than the round needs: the chest is where the team looks for coal
      const keepBack = h.putBack ? Math.min(floor, urgent && !c.partner ? Math.max(0, carried + got - urgent) : got) : 0; // the chest must not end under its keep amount
      const back = Math.max(stackBack, keepBack);
      let put: { ok: boolean; reason?: string } | undefined;
      let returned = 0;
      try { h.changed('inventory'); staleMachine(memory, c); } finally { // no interrupt check between the take and the put-back
        try {
          if (stackBack > 0) {
            const r = await h.putStacks!({ name: c.name, position: c.position }, 'coal', stackBack, true).catch((e) => ({ ok: false, moved: 0, reason: String(e?.message ?? e) }));
            returned += r.moved ?? 0;
            put = r;
          }
          if ((!put || put.ok) && returned < keepBack) { // the chest would end under its keep amount: single clicks, as a player does for a few
            const n = Math.min(COAL_STACK, keepBack - returned);
            put = await h.putBack!({ name: c.name, position: c.position }, 'coal', n, 1).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            if (put.ok) returned += n;
          }
        } finally { await h.clearCursor?.().catch(() => {}); }
      }
      if (put && !put.ok) {
        stranded.push({ chest: c.position, coal: back - returned });
        staleMachine(memory, c);
      }
      h.changed('inventory'); staleMachine(memory, c);
      await h.look?.({ name: c.name, position: c.position }).catch(() => {}); // after the put-back: what is left, so the goals read the real count
      took.push(`took ${got - returned} coal from ${where}${put?.ok ? `${returned > 0 ? ` (it held ${got}, ${returned} went back)` : ''}, left ${returned} in it` : put ? ` (could not put ${back - returned} back${returned ? ` after ${returned}` : ''}: ${put.reason}; ${back - returned} coal that belongs in the chest at ${r0(c.position)} is still in the bag)` : ''}${dark && returned < floor ? ` (it feeds a machine through an inserter and now holds under ${floor}: your boiler would go dark without this coal)` : ''}`);
    } else {
      await h.look?.({ name: c.name, position: c.position }).catch(() => {});
      if (t.refused) refused.push(c.position);
      const notTried = /^off limits/.test(t.reason); // refused before any take: the spot was refused earlier in this run
      took.push(notTried
        ? `did not try to take coal from ${where}${c.known !== undefined ? ` (it held ${c.known})` : ''}: it is off limits to you (another agent's claim, or refused before), so nothing was taken`
        : `could not take coal from ${where} (${t.reason})`);
    }
    if (signal?.aborted) break; // no more looks at the bag: what was taken is in the lines
    carried = (await h.carried('coal')) ?? carried;
    if (carried >= o.need) break;
  }
  if (carried < o.need) took.push(...waiting);
  return { carried, took, refused, chests: list.length, ...(stranded.length ? { stranded } : {}) };
}

export async function refuelRound(h: RefuelHands, o: RefuelOptions = {}): Promise<RefuelResult> {
  const now = o.now ?? Date.now;
  const t0 = now();
  const item = o.item ?? 'coal';
  const target = o.target ?? DEFAULT_TARGET;
  const reserve = o.reserve ?? DEFAULT_RESERVE;
  const maxMs = (o.maxSeconds ?? 240) * 1000;
  const rows: Row[] = [];
  const unreachable: Summary['unreachable'] = [];
  let carried = 0, left = 0;
  const fetchOut: string[] = [];
  let boilerLine: string | undefined;
  const isBoiler = (m: Machine) => m.name === BOILER;
  const rate = o.boilerRate ?? boilerRate(h.looks.memory, { tick: 0, wall: 0 }, o.burn ?? { watts: () => undefined, joules: () => 4e6 });
  const tgt = (m: Machine) => (isBoiler(m) && item === 'coal' ? boilerTarget(rate, Math.max(target, DEFAULT_TARGET)) : target);
  let tickNow = 0;
  const feeds: string[] = [];
  const feedsFound = () => { feeds.push(...brokenFeeds(h.looks.memory, { tick: tickNow, wall: 0 })); return feeds.length ? { feeds } : {}; };
  const byBelt = (m: Machine) => { const s = fedState(h.looks.memory, m, { tick: tickNow, wall: 0 }); return s === 'fed' || s === 'check' || !!o.leave?.(m); };
  const summary = (): Summary => ({ ...feedsFound(), item, ...(boilerLine ? { boiler: boilerLine } : {}), ...(fetchOut.length ? { fetch: fetchOut } : {}), target, reserve, carried, left, machines: rows, unreachable, seconds: r1((now() - t0) / 1000), routine: REFUEL.name, version: REFUEL.version });
  const fail = (reason: string): RefuelResult => ({ ok: false, reason, ...summary() });
  if (!Number.isInteger(target) || target < 1) return fail('target must be a whole number of at least 1');
  if (!Number.isInteger(reserve) || reserve < 0) return fail('reserve must be a whole number, 0 or more');
  const mem = h.looks.memory;
  const signal = o.signal ?? runningSignal();
  let todo: Machine[] = [], at = -1; // at: the machine the round is at
  /** The end of a stopped round: what was done stands, the machines from `from` on were not visited. */
  const stopped = (from: number): RefuelResult => {
    const why = stopReason(signal) ?? 'takeover';
    for (const r of todo.slice(from)) unreachable.push({ name: r.name, x: r1(r.position.x), y: r1(r.position.y), reason: `not visited: ${STOP_WORDS[why]}` });
    return { ok: true, interrupted: why, ...summary() };
  };
  try {
    const self0 = await h.self() as { position: Pos; tick?: number };
    tickNow = self0.tick ?? 0;
    todo = o.machines ?? rememberedBurners(mem, { tick: tickNow, wall: 0 });
    if (!todo.length) return fail('no burner machine remembered: look_at your drills and furnaces first, or name them');
    if (!o.lookOnly) {
      const inv = await h.looks.inventory({ refresh: true });
      if (!inv.ok) return fail(`inventory: ${inv.reason}`);
      carried = left = inv.value.filter((i) => i.name === item).reduce((s, i) => s + i.count, 0);
    }
    let me = self0.position;
    const tick0 = self0.tick ?? 0; // the age of a look: a drill-fed chest seen empty is reckoned to refill
    const fetchLog = fetchOut;
    // A short bag: do what a player does, fetch what the round needs from a coal source this agent may use (shared with fuel upkeep).
    const wanted = o.lookOnly ? 0 : todo.filter((m) => !byBelt(m)).reduce((s, m) => s + Math.max(0, tgt(m) - heldBefore(mem, m)), 0);
    if (!o.lookOnly && o.fetch && item === 'coal' && left - reserve < wanted) {
      const f = o.fetch;
      const nowC = { tick: tick0, wall: 0 };
      const missing = wanted + Math.min(reserve, COAL_CHEST_KEEP) - left; // the bag reserve taken from a chest is capped at the chest keep
      const dry = todo.map((m) => ({ n: heldBefore(mem, m), t: tgt(m) })).filter((d) => d.n < d.t * LOW_SHARE); // dry or low as last seen
      const urgent = dry.length ? reserve + dry.reduce((s, d) => s + d.t - d.n, 0) : 0; // coal in the bag that keeps them running
      const leftMs = () => maxMs - (now() - t0);
      const darkBoilers = todo.filter(isBoiler).map((m) => ({ n: heldBefore(mem, m), t: tgt(m) })).filter((d) => d.n < d.t * LOW_SHARE);
      const boiler = darkBoilers.length ? reserve + darkBoilers.reduce((s, d) => s + d.t - d.n, 0) : 0;
      const t = await takeCoalFromChests(f.hands, mem, { boiler, now: nowC, need: carried + missing, left: leftMs, ...(signal ? { signal } : {}), keep: f.keep, urgent });
      if (t.chests === 0) fetchLog.push('no remembered chest holds coal');
      fetchLog.push(...t.took);
      if (signal?.aborted) return stopped(0);
      const gained = async () => { h.looks.changed('inventory'); const inv = await h.looks.inventory({ refresh: true }); if (inv.ok) left = inv.value.filter((i) => i.name === item).reduce((s, i) => s + i.count, 0); };
      await gained();
      if (left - reserve < wanted && !t.took.some((s) => s.startsWith('took'))) {
        // no chest was a source: hand-mining, when a patch is known within range
        const patch = coalPatches(mem, nowC, me)[0];
        const near = patch ? dist(me, patch) : Infinity;
        const pairs = coalPairs(mem, nowC).length / 2;
        if (pairs) fetchLog.push(`the ${pairs === 1 ? 'pair' : `${pairs} pairs`} of coal drills hold too little yet: add another self-feeding pair instead of mining by hand`);
        else if (f.gather && near <= GATHER_RANGE && leftMs() > (GATHER_MARGIN + 10) * 1000) {
          const secs = Math.min(120, Math.floor(leftMs() / 1000) - GATHER_MARGIN);
          fetchLog.push(`no coal chest to use: hand-mining coal near ${r0(patch!)}`);
          const g = await f.gather(Math.min(100, Math.max(1, wanted + reserve - left)), secs).catch((e) => ({ ok: false, gathered: 0, reason: String(e?.message ?? e) }));
          fetchLog.push(g.ok ? `gathered ${g.gathered} coal` : `hand-mining failed: ${g.reason ?? 'unknown'}${g.gathered ? ` (gathered ${g.gathered})` : ''}`);
          if (signal?.aborted) return stopped(0);
          await gained();
          me = (await h.self()).position;
        } else if (patch) fetchLog.push(f.gather ? `hand-mining skipped: the nearest known coal patch is around ${r0(patch)}, ${Math.round(near)} tiles away (limit ${GATHER_RANGE})` : `the nearest known coal patch is around ${r0(patch)}`);
        else fetchLog.push('no coal patch charted within reach to hand-mine');
      }
      me = (await h.self()).position;
    }
    if (!o.lookOnly && left - reserve <= 0) {
      const f = fetchLog.length ? `; looked for coal: ${fetchLog.join('; ')}` : o.fetch ? '; looked for coal: no remembered chest holds any and no coal patch is known' : ': take some from your coal chest or gather first';
      return fail(`you carry ${left} ${item}, and ${reserve} must stay in the bag as the reserve, so none can be spent${f} (nothing was visited)`);
    }
    const isPri = (m: Machine) => isBoiler(m) || !!o.priority?.some((p) => p.name === m.name && dist(p.position, m.position) < 0.5);
    // The boiler first (every machine on the grid stops without it), then the other priority machines, then the rest.
    const boil = shortWay(me, todo.filter(isBoiler));
    const first = shortWay(boil.length ? boil[boil.length - 1].position : me, todo.filter((m) => isPri(m) && !isBoiler(m)));
    const lastAt = (l: Machine[], d: Pos) => (l.length ? l[l.length - 1].position : d);
    todo = [...boil, ...first, ...shortWay(lastAt(first, lastAt(boil, me)), todo.filter((m) => !isPri(m)))];
    for (let k = 0; k < todo.length; k++) {
      at = k;
      const m = todo[k];
      const row = (extra: Partial<Row>): Row => ({ name: m.name, x: r1(m.position.x), y: r1(m.position.y), added: 0, ...extra });
      const lost = (reason: string) => unreachable.push({ name: m.name, x: r1(m.position.x), y: r1(m.position.y), reason });
      if (signal?.aborted) return stopped(k);
      if (now() - t0 > maxMs) { for (const r of todo.slice(k)) unreachable.push({ name: r.name, x: r1(r.position.x), y: r1(r.position.y), reason: 'out of time' }); break; }
      if (dist(me, m.position) > REACH_WALK) {
        const w = await h.walkTo(m.position, 3.5);
        if (!w.ok && signal?.aborted) return stopped(k);
        if (!w.ok) { lost(`walk: ${w.reason}`); continue; }
        me = (await h.self()).position;
      }
      let look = await h.looks.at({ name: m.name, position: m.position }, { refresh: true });
      if (!look.ok) {
        if (/nothing there/.test(look.reason)) { forgetMachine(mem, m); lost('nothing there any more'); } else lost(`look: ${look.reason}`);
        continue;
      }
      // A full output slot stops the machine: take the plates out (take_from is the hand a person uses), then look again.
      let took: Record<string, number> | undefined;
      if (o.collect && h.takeFrom) {
        for (const it of o.collect.items) {
          const n = (look.value.contents ?? []).filter((c) => c.name === it).reduce((s, c) => s + c.count, 0);
          if (n <= o.collect.above) continue;
          // the output slot only: the same item may be this furnace's input (iron plates in a furnace making steel)
          const t = await h.takeFrom({ name: m.name, position: look.value.position }, it, { outputOnly: true });
          h.looks.changed('inventory');
          if (t.ok) { const got = t.taken[it] ?? 0; if (got > 0) { took = { ...took, [it]: got }; } }
        }
        if (took) {
          const again = await h.looks.at({ name: m.name, position: m.position }, { refresh: true });
          if (again.ok) look = again; else staleMachine(mem, m); // this machine only
        }
      }
      const had = fuelOf(look.value);
      if (!o.lookOnly && byBelt(m)) { rows.push(row({ had, now: had, status: look.value.status, ...(took ? { took } : {}), note: 'a belt feeds it: not fuelled by hand' })); continue; }
      if (o.lookOnly) { rows.push(row({ had, now: had, status: look.value.status, ...(took ? { took } : {}) })); continue; }
      // Scarce fuel is shared out over the machines still to visit (nearest-first would give all of it to the first ones and leave the last dry).
      const add = Math.min(tgt(m) - had, left - reserve, isPri(m) ? Infinity : Math.ceil((left - reserve) / (todo.length - k)));
      if (add <= 0) {
        rows.push(row({ had, now: had, status: look.value.status, ...(took ? { took } : {}), ...(tgt(m) - had > 0 ? { note: 'kept the reserve' } : {}) }));
        continue;
      }
      const ins = await h.insertInto({ name: m.name, position: look.value.position }, item, add);
      h.looks.changed('inventory');
      const moved = ins.ok ? ins.moved : 0;
      left -= moved;
      // stopped right after the fuel went in: the row still says what was added
      const after = await h.looks.at({ name: m.name, position: m.position }, { refresh: true }).catch((e) => { if (e instanceof Cancelled) return { ok: false as const, reason: e.message }; throw e; });
      if (!after.ok) staleMachine(mem, m); // could not read it again after the fuel went in: this machine's fact is doubtful, the others are not
      const nowHeld = after.ok ? fuelOf(after.value) : had + moved;
      const lasts = isBoiler(m) && item === 'coal' ? Math.round(lastsSeconds(nowHeld, rate) / 6) / 10 : undefined;
      if (lasts !== undefined && boilerLine === undefined) boilerLine = `the boiler at ${r0(m.position)} holds ${nowHeld} coal, enough for about ${lasts} min at ${r1(rate * 60)} coal a minute`;
      rows.push(row({ had, added: moved, ...(took ? { took } : {}), ...(after.ok ? { now: nowHeld, status: after.value.status } : {}), ...(lasts !== undefined ? { lastsMinutes: lasts } : {}), ...(ins.ok ? {} : { note: ins.reason }) }));
    }
    return { ok: true, ...summary() };
  } catch (e) {
    await h.releaseAll().catch(() => {});
    if (e instanceof Cancelled) { // in the middle of a machine: what it holds now is not known
      const m = todo[at];
      if (m) { staleMachine(mem, m); unreachable.push({ name: m.name, x: r1(m.position.x), y: r1(m.position.y), reason: 'not finished: look at it again' }); }
      return stopped(at + 1);
    }
    return fail(`error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300));
  } finally {
    h.looks.changed('inventory');
  }
}
