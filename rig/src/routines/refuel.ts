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

export const REFUEL = { name: 'refuel_round', version: 2 } as const;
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
  /** Which machines; default every remembered burner machine. */
  machines?: Machine[];
  /** Machines the others depend on (a drill that feeds the coal chest): visited first and filled to the target before the rest share what is left. */
  priority?: Machine[];
  maxSeconds?: number;
  /** Only walk and look: no fuel is needed or inserted, nothing is read from the inventory (a watch tour). */
  lookOnly?: boolean;
  /** Takes these items out of every visited machine that holds more than `above` of one (a furnace with a full output slot). Needs takeFrom in the hands. */
  collect?: { items: string[]; above: number };
  /** Aborts the round between machines: what was done is reported, the rest is listed as not visited. */
  signal?: AbortSignal;
  /** Asked between machines (nothing held, no window open): true ends the round as ok with the rows so far and interrupted: 'chat'; the rest is listed as not visited. A throw counts as false. */
  interrupted?: () => Promise<boolean>;
  now?: () => number;
};
export type Row = { name: string; x: number; y: number; had?: number; added: number; now?: number; status?: string; note?: string; /** Items taken out of the machine (collect). */ took?: Record<string, number> };
type Summary = { item: string; target: number; reserve: number; carried: number; left: number; machines: Row[]; unreachable: { name: string; x: number; y: number; reason: string }[]; seconds: number; routine: string; version: number };
export type RefuelResult = ({ ok: true; interrupted?: 'chat' } & Summary) | ({ ok: false; reason: string } & Summary);

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const fuelOf = (h: Hovered) => (h.fuel ?? []).reduce((s, i) => s + i.count, 0);
const r1 = (n: number) => Math.round(n * 10) / 10;

/** A machine that is gone is no longer known: every placement and hover fact of that name at that spot is dropped (as pick_up_entity does). */
function forgetMachine(mem: Looks['memory'], m: Machine): void {
  const now = { tick: 0, wall: 0 };
  for (const kind of ['at', 'placed']) {
    for (const key of mem.keys(kind)) {
      const v = mem.recall<{ name?: string; position?: Pos }>(kind, key, now)?.value;
      if (v?.name === m.name && v.position && dist(v.position, m.position) < 0.5) mem.forget(kind, key);
    }
  }
}

/** The burner machines Memory knows, once each (a hover fact wins over a placement). */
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
  return out;
}

/** What a machine burns and what its fuel holds, from the game data (data/gamedata.json). */
export type Burn = { watts(machine: string): number | undefined; joules(item: string): number };
export function burnOf(data: Pick<GameData, 'machines' | 'drills' | 'fuels' | 'power'>): Burn {
  return {
    watts: (n) => data.drills[n]?.watts || data.machines[n]?.watts || (n === data.power.boiler.name ? data.power.boiler.watts : undefined) || undefined,
    joules: (i) => data.fuels[i]?.joules ?? data.fuels.coal?.joules ?? 4e6,
  };
}

/** The status lines of a machine that is not doing its work: it burns no fuel while it is seen so. */
const IDLE = /waiting|no.?minable|full.?output|no.?ingredients|no.?input|disabled|no.?power/i;

/** What the fuel of one remembered burner machine is worth now: the look's fuel, less the burning since (none if it was seen idle). */
export type FuelEstimate = { name: string; position: Pos; /** Seconds of burning left; 0 when it was seen without fuel. */ seconds: number; items: number; ageSeconds: number; idle: boolean; watts: number;
  /** Seen idle more than IDLE_TRUST_SECONDS ago: whether it burns now is not known, so it counts as due for a visit. */
  unknown: boolean };
/** An idle observation is believed for this long (it burns nothing while idle); older, the machine may have started again. */
export const IDLE_TRUST_SECONDS = 300;

/**
 * An estimate per remembered burner machine that was looked at (hover facts only: a machine only placed has no fuel reading).
 * Stale facts count: the estimate is decayed by their age, a look refreshes it. Pure: no game access.
 */
export function estimateFuel(memory: Looks['memory'] | Memory, now: Clock, burn: Burn): FuelEstimate[] {
  const out: FuelEstimate[] = [];
  for (const key of memory.keys('at')) {
    const f = memory.recall<Hovered>('at', key, now);
    if (!f || NON_BURNER_TYPES.has(f.value.type) || !(BURNERS.includes(f.value.name) || (f.value.fuel?.length ?? 0) > 0)) continue;
    const watts = burn.watts(f.value.name);
    if (!watts) continue;
    const have = (f.value.fuel ?? []).reduce((s, i) => s + i.count * burn.joules(i.name), 0);
    const idle = !!f.value.status && IDLE.test(f.value.status);
    const ageSeconds = f.ageTicks / 60;
    const e: FuelEstimate = { name: f.value.name, position: f.value.position, seconds: Math.max(0, have / watts - (idle ? 0 : ageSeconds)), items: fuelOf(f.value), ageSeconds, idle, watts, unknown: idle && ageSeconds > IDLE_TRUST_SECONDS };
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
  const summary = (): Summary => ({ item, target, reserve, carried, left, machines: rows, unreachable, seconds: r1((now() - t0) / 1000), routine: REFUEL.name, version: REFUEL.version });
  const fail = (reason: string): RefuelResult => ({ ok: false, reason, ...summary() });
  if (!Number.isInteger(target) || target < 1) return fail('target must be a whole number of at least 1');
  if (!Number.isInteger(reserve) || reserve < 0) return fail('reserve must be a whole number, 0 or more');
  const mem = h.looks.memory;
  let todo: Machine[];
  try {
    todo = o.machines ?? rememberedBurners(mem);
    if (!todo.length) return fail('no burner machine remembered: look_at your drills and furnaces first, or name them');
    if (!o.lookOnly) {
      const inv = await h.looks.inventory({ refresh: true });
      if (!inv.ok) return fail(`inventory: ${inv.reason}`);
      carried = left = inv.value.filter((i) => i.name === item).reduce((s, i) => s + i.count, 0);
    }
    if (!o.lookOnly && left - reserve <= 0) return fail(`you carry ${left} ${item} and ${reserve} of it stay in the bag: take some from your coal chest or gather first (nothing was visited)`);
    let me = (await h.self()).position;
    const isPri = (m: Machine) => !!o.priority?.some((p) => p.name === m.name && dist(p.position, m.position) < 0.5);
    const first = shortWay(me, todo.filter(isPri));
    todo = [...first, ...shortWay(first.length ? first[first.length - 1].position : me, todo.filter((m) => !isPri(m)))];
    let chatted = false;
    for (let k = 0; k < todo.length; k++) {
      const m = todo[k];
      const row = (extra: Partial<Row>): Row => ({ name: m.name, x: r1(m.position.x), y: r1(m.position.y), added: 0, ...extra });
      const lost = (reason: string) => unreachable.push({ name: m.name, x: r1(m.position.x), y: r1(m.position.y), reason });
      if (o.interrupted && await o.interrupted().catch(() => false) === true) {
        chatted = true;
        for (const r of todo.slice(k)) unreachable.push({ name: r.name, x: r1(r.position.x), y: r1(r.position.y), reason: 'not visited: a chat line is waiting' });
        break;
      }
      if (now() - t0 > maxMs || o.signal?.aborted) { for (const r of todo.slice(k)) unreachable.push({ name: r.name, x: r1(r.position.x), y: r1(r.position.y), reason: o.signal?.aborted ? 'aborted' : 'out of time' }); break; }
      if (dist(me, m.position) > REACH_WALK) {
        const w = await h.walkTo(m.position, 3.5);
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
          const t = await h.takeFrom({ name: m.name, position: look.value.position }, it);
          h.looks.changed('inventory');
          if (t.ok) { const got = t.taken[it] ?? 0; if (got > 0) { took = { ...took, [it]: got }; } }
        }
        if (took) {
          const again = await h.looks.at({ name: m.name, position: m.position }, { refresh: true });
          if (again.ok) look = again; else h.looks.changed('at');
        }
      }
      const had = fuelOf(look.value);
      if (o.lookOnly) { rows.push(row({ had, now: had, status: look.value.status, ...(took ? { took } : {}) })); continue; }
      // Scarce fuel is shared out over the machines still to visit (nearest-first would give all of it to the first ones and leave the last dry).
      const add = Math.min(target - had, left - reserve, isPri(m) ? Infinity : Math.ceil((left - reserve) / (todo.length - k)));
      if (add <= 0) {
        rows.push(row({ had, now: had, status: look.value.status, ...(took ? { took } : {}), ...(target - had > 0 ? { note: 'kept the reserve' } : {}) }));
        continue;
      }
      const ins = await h.insertInto({ name: m.name, position: look.value.position }, item, add);
      h.looks.changed('inventory');
      const moved = ins.ok ? ins.moved : 0;
      left -= moved;
      const after = await h.looks.at({ name: m.name, position: m.position }, { refresh: true });
      if (!after.ok) h.looks.changed('at'); // could not read it again: every hover fact is doubtful now
      rows.push(row({ had, added: moved, ...(took ? { took } : {}), ...(after.ok ? { now: fuelOf(after.value), status: after.value.status } : {}), ...(ins.ok ? {} : { note: ins.reason }) }));
    }
    return { ok: true, ...(chatted ? { interrupted: 'chat' as const } : {}), ...summary() };
  } catch (e) {
    await h.releaseAll().catch(() => {});
    return fail(`error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300));
  } finally {
    h.looks.changed('inventory');
  }
}
