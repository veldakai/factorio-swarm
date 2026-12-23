// The "fed" mark: a machine that a belt keeps supplied with fuel (a furnace or burner inserter; a boiler behind a coal feed later).
// A marked machine is left out of hand-fuelling until looks show it without fuel for more than two game minutes: then the feed is
// broken, that is said (at most every 10 minutes), and the machine may be fuelled by hand. Kept in Memory (kind 'fed'), so it survives a restart.
import type { Clock, Memory } from './memory.ts';
import type { Box, Hovered, Pos } from './senses.ts';

export const FED_DRY_TICKS = 7200;
export type FedMachine = { name: string; position: Pos };
/** seen: made by upkeep from a dry look at a machine an inserter supplies, not by a build; it lasts only while the inserter is seen. */
type Mark = FedMachine & { drySince?: number; dryLast?: number; checkedAt?: number; seen?: boolean };
/** The line about machines no coal reaches is said at most once per 10 game minutes. */
export const FED_SAY_TICKS = 36000;
/** fed: leave it alone. check: seen dry over two minutes ago and not looked at since: look again. broken: may be fuelled by hand. */
export type FedState = 'no' | 'fed' | 'check' | 'broken';

const ZERO = { tick: 0, wall: 0 };
const same = (a: FedMachine, b: FedMachine) => a.name === b.name && Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y) < 0.5;
const keyOf = (memory: Memory, m: FedMachine) => memory.keys('fed').find((k) => same(memory.recall<Mark>('fed', k, ZERO)!.value, m));

/** Marks a machine as fed. One already marked keeps what was seen of it. */
export function markFed(memory: Memory, m: FedMachine, now: Clock): void {
  if (keyOf(memory, m) === undefined) memory.remember<Mark>('fed', `${m.name}@${m.position.x},${m.position.y}`, { name: m.name, position: m.position }, now);
}

/** A supplied machine seen without fuel is marked from that look, so that how long it stays dry is followed. */
export function noteDry(memory: Memory, m: FedMachine, look: Clock): void {
  if (keyOf(memory, m) === undefined) memory.remember<Mark>('fed', `${m.name}@${m.position.x},${m.position.y}`, { name: m.name, position: m.position, drySince: look.tick, dryLast: look.tick, seen: true }, look);
}

/** Forgets a mark that only the sight of an inserter made (a build's mark stays). */
export function dropSeen(memory: Memory, m: FedMachine): void {
  const key = keyOf(memory, m);
  if (key !== undefined && memory.recall<Mark>('fed', key, ZERO)!.value.seen) memory.forget('fed', key);
}

/** The machine was removed, or one was placed anew there. */
export function unfed(memory: Memory, m: FedMachine): void {
  const key = keyOf(memory, m);
  if (key !== undefined) memory.forget('fed', key);
}

/** The mark, brought up to date with the last look at the machine (a look from before the mark says nothing about the feed). */
function read(memory: Memory, key: string): Mark {
  const f = memory.recall<Mark>('fed', key, ZERO)!, mark = f.value;
  let look: { tick: number; value: Hovered } | undefined;
  for (const k of memory.keys('at')) {
    const l = memory.recall<Hovered>('at', k, ZERO)!;
    if (l.value?.position && l.tick > f.tick && same(l.value, mark) && (!look || l.tick > look.tick)) look = l;
  }
  if (!look || look.tick <= (mark.dryLast ?? -1)) return mark;
  const next: Mark = look.value.status === 'no_fuel' ? { ...mark, drySince: mark.drySince ?? look.tick, dryLast: look.tick } : { name: mark.name, position: mark.position, ...(mark.seen ? { seen: true } : {}) };
  if (next.drySince !== undefined || mark.drySince !== undefined) memory.remember('fed', key, next, { tick: f.tick, wall: f.wall });
  return next;
}

const stateOf = (m: Mark, now: Clock): FedState => {
  if (m.drySince === undefined) return 'fed';
  if (m.dryLast! - m.drySince > FED_DRY_TICKS) return 'broken';
  return now.tick - m.drySince > FED_DRY_TICKS && now.tick - (m.checkedAt ?? 0) > FED_DRY_TICKS ? 'check' : 'fed';
};

export function fedState(memory: Memory, m: FedMachine, now: Clock): FedState {
  const key = keyOf(memory, m);
  return key === undefined ? 'no' : stateOf(read(memory, key), now);
}

/** The machines that need a second look (`can`: those that can be looked at now), noted as looked for so none is tried at once again. */
export function fedToCheck(memory: Memory, now: Clock, can: (m: FedMachine) => boolean = () => true): FedMachine[] {
  const out: FedMachine[] = [];
  for (const key of memory.keys('fed')) {
    const m = read(memory, key);
    if (stateOf(m, now) !== 'check' || !can(m)) continue;
    const f = memory.recall<Mark>('fed', key, ZERO)!;
    memory.remember('fed', key, { ...m, checkedAt: now.tick }, { tick: f.tick, wall: f.wall });
    out.push({ name: m.name, position: m.position });
  }
  return out;
}

/** One line for all the machines seen dry for over 2 minutes and not seen with fuel since, at most once per FED_SAY_TICKS. */
export function brokenFeeds(memory: Memory, now: Clock): string[] {
  const dry = memory.keys('fed').map((k) => read(memory, k)).filter((m) => m.drySince !== undefined && (stateOf(m, now) === 'broken' || now.tick - m.drySince > FED_DRY_TICKS));
  const said = memory.recall<boolean>('fedSaid', 'line', ZERO);
  if (!dry.length || (said && now.tick - said.tick < FED_SAY_TICKS)) return [];
  memory.remember('fedSaid', 'line', true, { tick: now.tick, wall: now.wall });
  const mid = (a: 'x' | 'y') => Math.round(dry.reduce((s, m) => s + m.position[a], 0) / dry.length);
  const noun = dry.every((m) => /furnace$/.test(m.name)) ? 'furnace' : 'machine';
  return [`no coal reaches ${dry.length} ${noun}${dry.length === 1 ? '' : 's'} near ${mid('x')},${mid('y')}: run a coal belt to ${dry.length === 1 ? 'it' : 'them'} (route_belt, build_smelter) and check the inserter`];
}

const INSERTER = /^(burner-|fast-|bulk-|stack-|long-handed-)?inserter$/;
const SOURCE = /(transport-belt|underground-belt|splitter|chest|furnace|assembling-machine-\d|mining-drill)$/;
/** The side an inserter picks up from, by its direction (16 directions, north is up). */
const FUEL = /^(coal|wood|solid-fuel|rocket-fuel|nuclear-fuel)$/;
const SIDE: Record<number, Pos> = { 0: { x: 0, y: -1 }, 4: { x: 1, y: 0 }, 8: { x: 0, y: 1 }, 12: { x: -1, y: 0 } };
type Thing = { name: string; position: Pos; direction?: number; box?: Box; contents?: { name: string }[]; mining_target?: { name: string } };

/** What the agent remembers standing where, sorted by place. */
type Index = { version: string; screens: Screen[]; near: (p: Pos, r: number) => Seen[] };
/** holds: the names of what was seen in it or under it. */
type Seen = Omit<Thing, 'contents' | 'mining_target'> & { tick: number; holds: Set<string> };
type Screen = { tick: number; value: { rect?: { left_top: Pos; right_bottom: Pos }; entities?: Thing[] } };
const KINDS = ['around', 'at', 'placed'];
const CELL = 4;
const indexes = new WeakMap<Memory, Index>();
/** Built once per change of these kinds of facts: upkeep asks for every machine after every step, and a big factory has thousands of parts. */
function indexOf(memory: Memory): Index {
  const version = KINDS.map((k) => memory.versionOf(k)).join();
  const old = indexes.get(memory);
  if (old?.version === version) return old;
  const screens = memory.keys('around').map((k) => memory.recall<Screen['value']>('around', k, ZERO)!);
  const cells = new Map<string, { n: number; t: Seen }[]>(), known = new Map<string, Seen>();
  /** One entry for a thing however often it was seen: the newest look says whether it still stands, what it held is kept from all. */
  const add = (e: Thing, tick: number) => {
    const { x, y } = e.position, b = e.box;
    const id = `${e.name}|${x}|${y}|${e.direction}|${b ? [b.left_top.x, b.left_top.y, b.right_bottom.x, b.right_bottom.y].join() : ''}`;
    let t = known.get(id);
    if (!t) {
      known.set(id, (t = { name: e.name, position: e.position, direction: e.direction, box: b, tick, holds: new Set() }));
      const key = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`, c = cells.get(key), entry = { n: known.size, t };
      if (c) c.push(entry); else cells.set(key, [entry]);
    }
    t.tick = Math.max(t.tick, tick);
    for (const c of e.contents ?? []) t.holds.add(c.name);
    if (e.mining_target) t.holds.add(e.mining_target.name);
  };
  for (const s of screens) for (const e of s.value.entities ?? []) add(e, s.tick);
  for (const kind of ['at', 'placed']) for (const k of memory.keys(kind)) { const f = memory.recall<Partial<Thing>>(kind, k, ZERO)!; if (f.value?.name && f.value.position) add(f.value as Thing, f.tick); }
  /** The things within r tiles (and a few more), in the order they were remembered. */
  const near = (p: Pos, r: number) => {
    const out: { n: number; t: Seen }[] = [];
    for (let x = Math.floor((p.x - r) / CELL); x <= Math.floor((p.x + r) / CELL); x++) for (let y = Math.floor((p.y - r) / CELL); y <= Math.floor((p.y + r) / CELL); y++) out.push(...(cells.get(`${x},${y}`) ?? []));
    return out.sort((a, b) => a.n - b.n).map((e) => e.t);
  };
  const index = { version, screens, near };
  indexes.set(memory, index);
  return index;
}
/** The centre of the widest thing is this near to any spot it covers (a silo is 9 wide). */
const HALF = 5;

const BELTS = /transport-belt$|underground-belt$|splitter$/;
/** How far along its line a belt is taken to be the same row. */
const ROW_TILES = 32;
/**
 * Whether a destroyed belt, splitter, inserter or drill belonged to the coal supply of these boilers, as far as this agent remembers
 * what stood there: true (on the belts that lead to their inserters, a belt seen with coal, a drill on coal), false (seen carrying
 * or mining something else), undefined (not known), 'anywhere' (a belt, while no belt of the coal path is remembered, as after a
 * reload, and no belt in line with it is known to carry something else: it may be the coal belt however far off).
 */
export function coalSupply(memory: Memory, boilers: Pos[]): (lost: FedMachine) => boolean | 'anywhere' | undefined {
  const { near } = indexOf(memory);
  const on = (t: Seen, p: Pos) => (t.box
    ? p.x > t.box.left_top.x && p.x < t.box.right_bottom.x && p.y > t.box.left_top.y && p.y < t.box.right_bottom.y
    : /splitter$/.test(t.name) && (t.direction ?? 0) % 8 === 0 ? Math.abs(p.x - t.position.x) < 1 && Math.abs(p.y - t.position.y) < 0.5
      : /splitter$/.test(t.name) ? Math.abs(p.x - t.position.x) < 0.5 && Math.abs(p.y - t.position.y) < 1
        : Math.max(Math.abs(p.x - t.position.x), Math.abs(p.y - t.position.y)) < 0.5);
  const path = new Set<Seen>(), todo: Seen[] = [];
  let walked = false;
  const take = (t: Seen) => { if (!path.has(t)) { path.add(t); todo.push(t); } };
  const beltsAt = (p: Pos) => near(p, 2).filter((t) => BELTS.test(t.name) && on(t, p));
  /** Where an inserter takes from and puts to. */
  const ends = (i: Seen) => {
    const v = INSERTER.test(i.name) && i.direction !== undefined ? SIDE[i.direction] : undefined;
    if (!v) return undefined;
    const r = i.name.startsWith('long-handed') ? 2 : 1, p = i.position;
    return { from: { x: p.x + v.x * r, y: p.y + v.y * r }, to: { x: p.x - v.x * r * 1.2, y: p.y - v.y * r * 1.2 } };
  };
  const feed = (i: Seen) => { const e = ends(i); if (e) { path.add(i); beltsAt(e.from).forEach(take); } };
  /** From the boilers' inserters upstream: what moves items onto a tile of the path (a belt, an underground pair, an inserter). */
  const walk = () => { walked = true;
  for (const b of boilers) for (const i of near(b, HALF)) { const e = ends(i); if (e && Math.max(Math.abs(e.to.x - b.x), Math.abs(e.to.y - b.y)) <= 1.6) feed(i); }
  for (let t = todo.pop(); t; t = todo.pop()) {
    for (const q of near(t.position, /underground-belt$/.test(t.name) ? 12 : 3)) {
      if (q === t || path.has(q)) continue;
      const e = ends(q);
      if (e) { if (on(t, e.to)) feed(q); continue; }
      const v = BELTS.test(q.name) && q.direction !== undefined ? SIDE[q.direction] : undefined;
      if (!v) continue;
      const wide = /splitter$/.test(q.name) ? [-0.5, 0.5] : [0];
      const pushes = wide.some((w) => on(t, { x: q.position.x + v.x + Math.abs(v.y) * w, y: q.position.y + v.y + Math.abs(v.x) * w }));
      const dx = t.position.x - q.position.x, dy = t.position.y - q.position.y, ahead = dx * v.x + dy * v.y;
      const under = /underground-belt$/.test(t.name) && /underground-belt$/.test(q.name) && q.direction === t.direction && Math.abs(dx * v.y - dy * v.x) < 0.5 && ahead > 0 && ahead <= 11;
      if (pushes || under) take(q);
    }
  }
  };
  return (lost) => {
    if (!walked) walk(); // asked about losses only: usually there are none
    const seen = near(lost.position, 1).filter((t) => same(t, lost));
    if (seen.some((t) => path.has(t))) return true;
    const holds = seen.flatMap((t) => [...t.holds]);
    if (holds.includes('coal')) return true;
    if (holds.length && !INSERTER.test(lost.name)) return false;
    if (!BELTS.test(lost.name) || [...path].some((t) => BELTS.test(t.name))) return undefined;
    const { x, y } = lost.position;
    const other = near(lost.position, ROW_TILES).some((t) => BELTS.test(t.name) && (Math.abs(t.position.x - x) < 0.5 || Math.abs(t.position.y - y) < 0.5) && t.holds.size > 0 && !t.holds.has('coal'));
    return other ? false : 'anywhere';
  };
}

/** Whether an inserter standing so takes from the one tile a chest covers. */
export function takesFrom(i: { name: string; position: Pos; direction?: number }, chest: Pos): boolean {
  const v = INSERTER.test(i.name) && i.direction !== undefined ? SIDE[i.direction] : undefined;
  if (!v) return false;
  const reach = i.name.startsWith('long-handed') ? 2 : 1;
  return Math.max(Math.abs(i.position.x + v.x * reach - chest.x), Math.abs(i.position.y + v.y * reach - chest.y)) < 0.5;
}

/** A later screen that shows the spot without this thing: it was taken away. */
const goneFrom = (screens: Screen[], i: Seen) => screens.some((s) => {
  const r = s.value.rect, p = i.position;
  return s.tick > i.tick && !!r && p.x > r.left_top.x && p.x < r.right_bottom.x && p.y > r.left_top.y && p.y < r.right_bottom.y && !(s.value.entities ?? []).some((e) => same(e, i));
});

/** Whether the screens and looks this agent remembers show an inserter that takes from this chest. */
export function emptiedByInserter(memory: Memory, chest: Pos): boolean {
  const { screens, near } = indexOf(memory);
  return near(chest, 3).some((i) => takesFrom(i, chest) && !goneFrom(screens, i));
}

/**
 * Whether the screens and looks this agent remembers show an inserter that puts into this machine from a belt, a machine or a
 * chest that may carry fuel: its fuel arrives by itself. The one check of this kind, so that a sense of what runs by itself can replace it.
 */
export function suppliedByInserter(memory: Memory, m: FedMachine): boolean {
  const { screens, near } = indexOf(memory);
  const covers = (t: Pick<Thing, 'name' | 'position' | 'box'>, p: Pos) => (t.box
    ? p.x > t.box.left_top.x && p.x < t.box.right_bottom.x && p.y > t.box.left_top.y && p.y < t.box.right_bottom.y
    : Math.max(Math.abs(p.x - t.position.x), Math.abs(p.y - t.position.y)) < (/furnace$|drill$/.test(t.name) ? 1 : 0.6));
  const machine = near(m.position, 1).find((t) => t.box && same(t, m)) ?? m;
  return near(m.position, HALF + 3).some((i) => {
    const v = INSERTER.test(i.name) && i.direction !== undefined ? SIDE[i.direction] : undefined;
    if (!v) return false;
    const reach = i.name.startsWith('long-handed') ? 2 : 1, p = i.position;
    if (!covers(machine, { x: p.x - v.x * reach * 1.2, y: p.y - v.y * reach * 1.2 })) return false;
    const pickup = { x: p.x + v.x * reach, y: p.y + v.y * reach };
    const sources = near(pickup, HALF).filter((t) => SOURCE.test(t.name) && !same(t, m) && covers(t, pickup));
    // What was seen at the pickup carries no fuel: a belt or chest of ore, a drill on ore. Unseen or empty says nothing.
    const seen = sources.flatMap((t) => [...t.holds]);
    return sources.length > 0 && (!seen.length || seen.some((c) => FUEL.test(c))) && !goneFrom(screens, i);
  });
}
