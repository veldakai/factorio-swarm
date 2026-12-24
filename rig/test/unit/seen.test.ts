import test from 'node:test';
import assert from 'node:assert/strict';
import { factsOf } from '../../../agent/src/details.ts';
import { knownStanding } from '../../../agent/src/losses.ts';
import { Memory } from '../../src/memory.ts';
import { screensOf, SeenIndex, standingThings, warmSeen, type Sighting } from '../../src/seen.ts';

const id = (e: Sighting) => `${e.name}|${e.position.x},${e.position.y}|${e.direction}`;
/** The same answers the slow way: through every sighting. */
function slow(memory: Memory): Map<string, { tick: number; worked?: number; idle: boolean; holds: string[] }> {
  const out = new Map<string, { tick: number; worked?: number; idle: boolean; holds: string[] }>();
  for (const kind of ['around', 'at']) for (const k of memory.keys(kind)) {
    const f = memory.recall<Sighting & { entities?: Sighting[] }>(kind, k, { tick: 0, wall: 0 })!;
    for (const e of kind === 'around' ? f.value.entities! : [f.value]) {
      const t = out.get(id(e)) ?? { tick: f.tick, idle: false, holds: [] };
      t.tick = Math.max(t.tick, f.tick);
      if (e.status === 'working') t.worked = Math.max(t.worked ?? 0, f.tick); else t.idle = true;
      t.holds = [...new Set([...t.holds, ...(e.contents ?? []).map((c) => c.name)])].sort();
      out.set(id(e), t);
    }
  }
  return out;
}

/** The same facts in a new memory: nothing that was worked out from the first one goes along. */
const fresh = (memory: Memory): Memory => { const m = new Memory(); m.restore(memory.snapshot()); return m; };
const asSet = (list: readonly object[]) => [...new Set(list.map((x) => JSON.stringify(x)))].sort();

test('the index says what going through every look says, after looks came, were replaced, seen again, marked stale and forgotten', () => {
  let seed = 7;
  const any = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 2 ** 32) * n); }; // from the high bits: the low ones repeat
  const pick = <T>(list: readonly T[]) => list[any(list.length)]!;
  const thing = (): Sighting => ({ name: pick(['belt', 'chest', 'furnace']), position: { x: any(12), y: any(12) }, direction: 4 * any(2), status: pick(['working', 'no_fuel']), contents: any(3) ? [] : [{ name: pick(['coal', 'iron']) }] });
  /** A thing may be in a look twice, but one moment shows it in one state. */
  const screen = () => { const status = new Map<string, string>(); return { entities: Array.from({ length: any(8) }, thing).map((e) => { const s = status.get(id(e)) ?? e.status!; status.set(id(e), s); return { ...e, status: s }; }) }; };
  const memory = new Memory(), kinds = ['around', 'at'], index = new SeenIndex(kinds, id);
  let forgot = 0, again = 0;
  for (let i = 0; i < 1000; i++) {
    const now = { tick: any(1000), wall: 0 }, kind = pick(kinds), key = `look ${any(15)}`, known = memory.keys(kind); // also looks older than what is known
    const what = any(7);
    if (what < 2) memory.remember('around', key, screen(), now);
    else if (what === 2) memory.remember('at', key, thing(), now);
    else if (what === 3) memory.invalidate('around');
    else if (what === 4 && known.length) { // the same value once more, under its own key or another one
      const from = pick(known);
      memory.remember(kind, any(2) ? from : key, memory.recall(kind, from, now)!.value, now);
      again++;
    } else if (what > 4) { if (known.includes(key)) forgot++; memory.forget(kind, key); }
    index.follow(memory);
    const got = new Map([...index.things()].map((t) => [id({ ...t }), { tick: t.tick, ...(t.worked === undefined ? {} : { worked: t.worked }), idle: t.idle, holds: [...t.holds].sort() }]));
    assert.deepEqual(new Map([...got].sort()), new Map([...slow(memory)].sort()), `after change ${i}`);
    const p = { x: any(12), y: any(12) }, near = new Set(index.near(p, 2)), things = new Set(index.things());
    for (const t of things) if (Math.hypot(t.position.x - p.x, t.position.y - p.y) <= 2) assert.ok(near.has(t));
    for (const t of near) assert.ok(things.has(t), `near a thing that is gone, after change ${i}`);
    const anew = new SeenIndex(kinds, id), copy = fresh(memory);
    anew.follow(memory);
    assert.deepEqual(index.screens(), anew.screens(), `screens after change ${i}`);
    assert.deepEqual(asSet(knownStanding(memory)), asSet(knownStanding(copy)), `knownStanding after change ${i}`);
    assert.deepEqual(asSet(factsOf(memory)), asSet(factsOf(copy)), `factsOf after change ${i}`);
  }
  assert.ok(forgot >= 50, `${forgot} looks forgotten`);
  assert.ok(again >= 50, `${again} values seen again`);
});

test('a lab seen working in the same tick as without power is known to have worked', () => {
  const memory = new Memory(), lab = { name: 'lab', position: { x: 5, y: 5 } }, now = { tick: 10, wall: 0 };
  memory.remember('at', 'lab', { ...lab, status: 'no_power' }, now);
  assert.deepEqual(knownStanding(memory), [{ x: 5, y: 5, name: 'lab' }]);
  memory.remember('around', 'look', { entities: [{ ...lab, status: 'working' }] }, now);
  assert.deepEqual(knownStanding(memory), [{ x: 5, y: 5, name: 'lab' }, { x: 5, y: 5, name: 'lab', worked: 10 }]);
});

test('a lab seen idle in the same tick as working is known as both', () => {
  const memory = new Memory(), lab = { name: 'lab', position: { x: 5, y: 5 } }, now = { tick: 10, wall: 0 };
  memory.remember('at', 'lab', { ...lab, status: 'working' }, now);
  assert.equal(knownStanding(memory).length, 1);
  memory.remember('around', 'look', { entities: [{ ...lab, status: 'no_power' }] }, now);
  assert.deepEqual(asSet(knownStanding(memory)), asSet([{ x: 5, y: 5, name: 'lab' }, { x: 5, y: 5, name: 'lab', worked: 10 }]));
});

/** 400 screens of 100 belts each: as many sightings as things a hundredth of them. */
function longGame(): Memory {
  const memory = new Memory();
  for (let k = 0; k < 400; k++) memory.remember('around', `look ${k}`, { entities: Array.from({ length: 100 }, (_, n) => ({ name: 'transport-belt', position: { x: n % 20, y: Math.floor(n / 20) + (k % 4) }, direction: 4 })) }, { tick: k, wall: 0 });
  return memory;
}

test('a change costs what changed, not the whole memory', () => {
  const memory = longGame(), index = standingThings(memory), first = index.read;
  assert.equal(first, 40_000);
  memory.remember('at', 'a', { name: 'inserter', position: { x: 1, y: 9 } }, { tick: 500, wall: 0 });
  assert.equal(standingThings(memory).read - first, 1);
  memory.invalidate('around');
  memory.invalidate('at');
  assert.equal(standingThings(memory).read - first, 1, 'marked stale: nothing new was seen');
  memory.remember('around', 'look 3', { entities: [{ name: 'inserter', position: { x: 1, y: 9 } }] }, { tick: 501, wall: 0 });
  assert.equal(standingThings(memory).read - first, 2);
  assert.equal(index.near({ x: 1, y: 9 }, 0.5).find((t) => t.name === 'inserter')?.tick, 501);
});

test('a loaded memory is gone through in slices, and others get their turn between them', async () => {
  const memory = longGame();
  let turns = 0, done = false;
  const other = () => { turns++; if (!done) setImmediate(other); };
  setImmediate(other);
  await warmSeen(memory);
  done = true;
  assert.ok(turns >= 3, `${turns} turns`);
  const read = standingThings(memory).read;
  assert.equal(read, 40_000, 'nothing was gone through twice');
});

test('each surface has its own things, and coming back costs nothing', () => {
  const memory = longGame(), home = standingThings(memory), read = home.read;
  memory.moveTo('vulcanus');
  assert.equal([...standingThings(memory).things()].length, 0);
  assert.equal(screensOf(memory).length, 0);
  memory.moveTo('nauvis');
  assert.equal(standingThings(memory), home);
  assert.equal(home.read, read);
  assert.equal(screensOf(memory).length, 400);
  assert.equal(screensOf(memory)[0]!.tick, 399);
});
