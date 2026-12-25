// The "fed" mark: a machine that a belt keeps supplied with fuel (a furnace or burner inserter; a boiler behind a coal feed later).
// A marked machine is left out of hand-fuelling until looks show it without fuel for more than two game minutes: then the feed is
// broken, that is said (at most every 10 minutes), and the machine may be fuelled by hand. Kept in Memory (kind 'fed'), so it survives a restart.
import type { Clock, Memory } from './memory.ts';
import { loadGameData } from './gamedata.ts';
import type { Box, Hovered, Pos } from './senses.ts';
import { screensOf, SeenIndex, SeenIndexes, standingThings, type Screen, type Thing as Seen } from './seen.ts';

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
let burnable: Set<string> | undefined;
/** Whether a boiler burns it: every item of its fuel category, from the game's data. */
const fuels = (): Set<string> => {
  if (burnable) return burnable;
  const d = loadGameData(), takes = d.power.boiler.fuelCategories;
  return (burnable = new Set(Object.keys(d.fuels).filter((i) => takes.includes(d.fuels[i]!.category))));
};
export const isFuel = (item: string): boolean => fuels().has(item);
/** The side an inserter picks up from, by its direction (16 directions, north is up). */
const SIDE: Record<number, Pos> = { 0: { x: 0, y: -1 }, 4: { x: 1, y: 0 }, 8: { x: 0, y: 1 }, 12: { x: -1, y: 0 } };
type Thing = { name: string; position: Pos; box?: Box };

/** The centre of the widest thing is this near to any spot it covers (a silo is 9 wide). */
const HALF = 5;

export const BELTS = /transport-belt$|underground-belt$|splitter$/;
/** What a build plan or a turn noted: a belt built long ago may be on no screen that is still remembered. */
const planned = new SeenIndexes(() => new SeenIndex(['built'], (e) => `${e.name}|${e.position.x}|${e.position.y}|${e.direction}`));
/** Everything remembered near a spot: screens, looks, own builds. */
export const rememberedNear = (memory: Memory) => {
  const a = standingThings(memory), b = planned.get(memory);
  return (p: Pos, r: number, wanted?: RegExp): Seen[] => [...a.near(p, r, wanted), ...b.near(p, r, wanted)];
};
/** How far along its line a belt is taken to be the same row. */
const ROW_TILES = 32;
export type FuelWay = { path: Set<Seen>; arms: Seen[]; into: Map<Seen, Seen[]> };
/** The way of the fuel to these boilers, upstream from their inserters (arms). into: what moves items onto a piece. */
export function fuelWay(memory: Memory, boilers: Pos[]): FuelWay {
  const near = rememberedNear(memory);
  const path = new Set<Seen>(), arms: Seen[] = [], into = new Map<Seen, Seen[]>(), todo: Seen[] = [];
  const link = (t: Seen, q: Seen) => { const l = into.get(t); if (l) l.push(q); else into.set(t, [q]); };
  const take = (t: Seen) => { if (!path.has(t)) { path.add(t); todo.push(t); } };
  const feed = (i: Seen) => { if (path.has(i)) return; path.add(i); for (const b of near(endsOf(i)!.from, 2, BELTS)) if (covers(b, endsOf(i)!.from)) { link(i, b); take(b); } };
  for (const b of boilers) for (const i of near(b, HALF)) { const e = endsOf(i); if (e && Math.max(Math.abs(e.to.x - b.x), Math.abs(e.to.y - b.y)) <= 1.6) { arms.push(i); feed(i); } }
  for (let t = todo.pop(); t; t = todo.pop()) {
    for (const q of near(t.position, /underground-belt$/.test(t.name) ? 12 : 3)) {
      if (q === t) continue;
      const e = endsOf(q);
      if (e) { if (covers(t, e.to)) { link(t, q); feed(q); } continue; }
      const v = BELTS.test(q.name) && q.direction !== undefined ? SIDE[q.direction] : undefined;
      if (!v) continue;
      const wide = /splitter$/.test(q.name) ? [-0.5, 0.5] : [0];
      const pushes = wide.some((w) => covers(t, { x: q.position.x + v.x + Math.abs(v.y) * w, y: q.position.y + v.y + Math.abs(v.x) * w }));
      const dx = t.position.x - q.position.x, dy = t.position.y - q.position.y, ahead = dx * v.x + dy * v.y;
      const under = /underground-belt$/.test(t.name) && /underground-belt$/.test(q.name) && q.direction === t.direction && Math.abs(dx * v.y - dy * v.x) < 0.5 && ahead > 0 && ahead <= 11;
      if (pushes || under) { link(t, q); take(q); }
    }
  }
  return { path, arms, into };
}
const covers = (t: Seen, p: Pos) => (t.box
  ? p.x > t.box.left_top.x && p.x < t.box.right_bottom.x && p.y > t.box.left_top.y && p.y < t.box.right_bottom.y
  : /splitter$/.test(t.name) && (t.direction ?? 0) % 8 === 0 ? Math.abs(p.x - t.position.x) < 1 && Math.abs(p.y - t.position.y) < 0.5
    : /splitter$/.test(t.name) ? Math.abs(p.x - t.position.x) < 0.5 && Math.abs(p.y - t.position.y) < 1
      : Math.max(Math.abs(p.x - t.position.x), Math.abs(p.y - t.position.y)) < 0.5);
/** Where an inserter takes from and puts to. */
const endsOf = (i: Seen): { from: Pos; to: Pos } | undefined => {
  const v = INSERTER.test(i.name) && i.direction !== undefined ? SIDE[i.direction] : undefined;
  if (!v) return undefined;
  const r = i.name.startsWith('long-handed') ? 2 : 1, p = i.position;
  return { from: { x: p.x + v.x * r, y: p.y + v.y * r }, to: { x: p.x - v.x * r * 1.2, y: p.y - v.y * r * 1.2 } };
};
const holdsFuel = (t: Seen) => [...t.holds].some((c) => isFuel(c));

/**
 * Whether a destroyed belt, splitter, inserter or drill belonged to the fuel supply of these boilers, as far as this agent remembers
 * what stood there: true (on the belts that lead to their inserters, a belt seen with fuel, a drill on coal), false (seen carrying
 * or mining something else), undefined (not known), 'anywhere' (a belt, while no belt of the fuel path is remembered, as after a
 * reload, and no belt in line with it is known to carry something else: it may be the fuel belt however far off).
 */
export function coalSupply(memory: Memory, boilers: Pos[]): (lost: FedMachine) => boolean | 'anywhere' | undefined {
  const near = rememberedNear(memory);
  let path: Set<Seen> | undefined;
  return (lost) => {
    path ??= fuelWay(memory, boilers).path; // asked about losses only: usually there are none
    const seen = near(lost.position, 1).filter((t) => same(t, lost));
    if (seen.some((t) => path!.has(t)) || seen.some(holdsFuel)) return true;
    if (seen.some((t) => t.holds.size > 0) && !INSERTER.test(lost.name)) return false;
    if (!BELTS.test(lost.name) || [...path].some((t) => BELTS.test(t.name))) return undefined;
    const { x, y } = lost.position;
    const other = near(lost.position, ROW_TILES).some((t) => BELTS.test(t.name) && (Math.abs(t.position.x - x) < 0.5 || Math.abs(t.position.y - y) < 0.5) && t.holds.size > 0 && !holdsFuel(t));
    return other ? false : 'anywhere';
  };
}

const MAKER = /(chest|furnace|assembling-machine-\d|chemical-plant|mining-drill)$/;
const place = (t: FedMachine) => `the ${t.name} at ${t.position.x}, ${t.position.y}`;
const ALIKE = [BELTS, INSERTER];
/** What stands where this stood, itself or another of its kind, seen after a tick. */
const standsThere = (memory: Memory, t: FedMachine, after = -Infinity): boolean => rememberedNear(memory)(t.position, 1)
  .some((q) => (q.name === t.name || ALIKE.some((r) => r.test(q.name) && r.test(t.name))) && Math.hypot(q.position.x - t.position.x, q.position.y - t.position.y) < 0.6 && q.tick > after && !gone(memory, q));
export type BrokenPart = FedMachine & { /** It was gone when last looked at; else it stands and does not move. */ missing: boolean; /** When that was known. */ tick: number; what: string };
/** A part that was gone stands again, as far as is remembered. */
export const mended = (memory: Memory, p: BrokenPart): boolean => p.missing && standsThere(memory, p, p.tick);
/** The nearest part of the whole way that is known to be gone, or an inserter on it lately seen without fuel or power. */
export function brokenPart(memory: Memory, { arms, into }: FuelWay, now: number): BrokenPart | undefined {
  const missing = (t: Seen): BrokenPart | undefined => (gone(memory, t) && !standsThere(memory, t) ? { name: t.name, position: t.position, missing: true, tick: now, what: `${place(t)} on the way of its fuel is gone: build it again (rebuild_losses)` } : undefined);
  const stopped = (t: Seen): BrokenPart | undefined => {
    const l = INSERTER.test(t.name) ? lastLook(memory, t) : undefined;
    return l && now - l.tick < STOPPED_TICKS && /^no_(fuel|power)$/.test(l.value.status ?? '') ? { name: t.name, position: t.position, missing: false, tick: l.tick, what: `${place(t)} on the way of its fuel shows ${l.value.status}: look at it` } : undefined;
  };
  const standing = arms.filter((t) => !gone(memory, t));
  if (arms.length && !standing.length) return missing(arms[0]!);
  const todo = new Set(standing);
  for (const t of todo) for (const q of into.get(t) ?? []) { // grows while it is gone through: the nearest comes first
    const broken = missing(q) ?? stopped(q);
    if (broken) return broken;
    if (!gone(memory, q)) todo.add(q);
  }
  return undefined;
}
/** An inserter seen without fuel or power is taken to stand still for this long. */
const STOPPED_TICKS = 10 * 3600;
/** Where the belt of a boiler starts that was seen with no fuel on it, and what stands there. Undefined when no inserter of it is remembered. */
export function emptyCause(memory: Memory, { arms, into }: FuelWay): string | undefined {
  const todo = new Set(arms.filter((t) => !gone(memory, t)));
  let start: Seen | undefined;
  for (const t of todo) {
    const from = into.get(t) ?? [];
    if (!from.length) start = t;
    for (const q of from) if (!gone(memory, q)) todo.add(q);
  }
  if (!start) return undefined;
  const at = endsOf(start)?.from ?? start.position, near = rememberedNear(memory);
  const maker = near(at, HALF, MAKER).find((t) => covers(t, at)) ?? near(at, 3, /mining-drill$/)[0];
  if (!maker) return `no fuel lies on its belt, which starts at ${place(start)}: look what should fill it there`;
  const status = lastLook(memory, maker)?.value.status;
  return `no fuel lies on its belt, which is filled by ${place(maker)}${status ? ` (last seen: ${status})` : ''}: look why no fuel comes out there`;
}

/** The newest look at a machine. */
function lastLook(memory: Memory, m: FedMachine): { tick: number; value: Hovered } | undefined {
  let out: { tick: number; value: Hovered } | undefined;
  for (const k of memory.keys('at')) { const l = memory.recall<Hovered>('at', k, ZERO)!; if (l.value?.position && same(l.value, m) && (!out || l.tick > out.tick)) out = l; }
  return out;
}

/** What may be put into a boiler in place of coal, the better first. */
const INSTEAD = ['solid-fuel', 'wood'];
/** Solid fuel, else wood, that was seen lying somewhere: in a chest, else on a belt, else in the plant that makes it; the nearest. not: pieces that do not count. */
export function fuelBesidesCoal(memory: Memory, from: Pos, not?: ReadonlySet<Seen>): (FedMachine & { item: string }) | undefined {
  const rank = [/chest$/, BELTS, /chemical-plant$/];
  const all = [...standingThings(memory).things()].flatMap((t) => {
    const i = not?.has(t) ? -1 : INSTEAD.findIndex((x) => t.holds.has(x)), r = rank.findIndex((x) => x.test(t.name));
    return i >= 0 && r >= 0 ? [{ t, item: INSTEAD[i]!, i, r, d: Math.hypot(t.position.x - from.x, t.position.y - from.y) }] : [];
  }).sort((a, b) => a.i - b.i || a.r - b.r || a.d - b.d);
  const best = all.find((x) => !gone(memory, x.t));
  return best && { name: best.t.name, position: best.t.position, item: best.item };
}

/** Whether an inserter standing so takes from the one tile a chest covers. */
export function takesFrom(i: { name: string; position: Pos; direction?: number }, chest: Pos): boolean {
  const v = INSERTER.test(i.name) && i.direction !== undefined ? SIDE[i.direction] : undefined;
  if (!v) return false;
  const reach = i.name.startsWith('long-handed') ? 2 : 1;
  return Math.max(Math.abs(i.position.x + v.x * reach - chest.x), Math.abs(i.position.y + v.y * reach - chest.y)) < 0.5;
}

/** A look around lists the nearest 500 things (senses.entitiesIn): on a crowded screen it ends before the edge. */
const SCREEN_MOST = 500;
const shows = (s: Screen, p: Pos) => {
  const r = s.value.rect, list = s.value.entities ?? [];
  if (!r || !(p.x > r.left_top.x && p.x < r.right_bottom.x && p.y > r.left_top.y && p.y < r.right_bottom.y)) return false;
  if (list.length < SCREEN_MOST) return true;
  const last = (list.at(-1) as { dist?: number }).dist ?? 0; // the player stands in the middle of the screen
  return Math.hypot(p.x - (r.left_top.x + r.right_bottom.x) / 2, p.y - (r.left_top.y + r.right_bottom.y) / 2) + 1 < last;
};
/** The newest screen that shows the spot is later than the last sight of this thing and has none there (a belt of another kind counts): it was taken away. */
const goneFrom = (screens: readonly Screen[], i: Seen) => {
  for (const s of screens) {
    if (s.tick <= i.tick) return false; // the newest come first
    if (shows(s, i.position)) return !(s.value.entities ?? []).some((e) => same(e, i) || (BELTS.test(i.name) && BELTS.test(e.name) && Math.hypot(e.position.x - i.position.x, e.position.y - i.position.y) < 0.6));
  }
  return false;
};
export const gone = (memory: Memory, i: Seen): boolean => goneFrom(screensOf(memory), i);

/** Whether the screens and looks this agent remembers show an inserter that takes from this chest. */
export function emptiedByInserter(memory: Memory, chest: Pos): boolean {
  const things = standingThings(memory), screens = screensOf(memory);
  return things.near(chest, 3, INSERTER).some((i) => takesFrom(i, chest) && !goneFrom(screens, i));
}

/**
 * Whether the screens and looks this agent remembers show an inserter that puts into this machine from a belt, a machine or a
 * chest that may carry fuel: its fuel arrives by itself. The one check of this kind, so that a sense of what runs by itself can replace it.
 */
export function suppliedByInserter(memory: Memory, m: FedMachine): boolean {
  const things = standingThings(memory), screens = screensOf(memory);
  const covers = (t: Pick<Thing, 'name' | 'position' | 'box'>, p: Pos) => (t.box
    ? p.x > t.box.left_top.x && p.x < t.box.right_bottom.x && p.y > t.box.left_top.y && p.y < t.box.right_bottom.y
    : Math.max(Math.abs(p.x - t.position.x), Math.abs(p.y - t.position.y)) < (/furnace$|drill$/.test(t.name) ? 1 : 0.6));
  const machine = things.near(m.position, 1).find((t) => t.box && same(t, m)) ?? m;
  return things.near(m.position, HALF + 3, INSERTER).some((i) => {
    const v = INSERTER.test(i.name) && i.direction !== undefined ? SIDE[i.direction] : undefined;
    if (!v) return false;
    const reach = i.name.startsWith('long-handed') ? 2 : 1, p = i.position;
    if (!covers(machine, { x: p.x - v.x * reach * 1.2, y: p.y - v.y * reach * 1.2 })) return false;
    const pickup = { x: p.x + v.x * reach, y: p.y + v.y * reach };
    const sources = things.near(pickup, HALF, SOURCE).filter((t) => !same(t, m) && covers(t, pickup));
    // What was seen at the pickup carries no fuel: a belt or chest of ore, a drill on ore. Unseen or empty says nothing.
    const seen = sources.flatMap((t) => [...t.holds]);
    return sources.length > 0 && (!seen.length || seen.some((c) => isFuel(c))) && !goneFrom(screens, i);
  });
}
