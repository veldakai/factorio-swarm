// Magazines in the gun's ammunition slots are moved to the bag before they are handed out, the own gun keeping its reserve.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { Cancelled, inputStop, stoppable } from '../../src/cancel.ts';

type Slot = [number, string, number];
const M = 'firearm-magazine';

/** The HUD slots, the bag and the hand: the real loadGun and handOut run on them. */
function fake(slots: Slot[], selected = 1, bag = 0, other: Record<string, number> = {}) {
  const w = { slots: slots.map((s) => [...s] as Slot), bag: { [M]: bag, ...other } as Record<string, number>, hand: undefined as { name: string; count: number; from?: number } | undefined, gestures: [] as string[], size: Infinity };
  const gunSlot = () => w.slots.find(([i]) => i === selected);
  const take = (slot: Slot, keep: number) => {
    const s = w.slots.find(([i]) => i === slot[0])!;
    // a full bag takes nothing in
    if (!(w.bag[s[1]] ?? 0) && Object.values(w.bag).filter((n) => n > 0).length >= w.size) return { ok: false, reason: 'your bag is full' };
    w.bag[s[1]] = (w.bag[s[1]] ?? 0) + s[2] - keep;
    s[2] = keep;
    w.gestures.push(`${slot[0]}:${keep}`);
    return { ok: true };
  };
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    bridge: { raw: async () => ({ ok: true, result: String(selected) }) },
    ammoSlots: async () => w.slots.filter((s) => s[2] > 0),
    held: async (k: string) => w.bag[k] ?? 0,
    stackSize: async () => 100,
    self: async () => ({ cursor: w.hand, inventory: Object.entries(w.bag).map(([name, count]) => ({ name, count })) }),
    ammoSlotAt: async ([i]: Slot) => ({ ok: true, at: { x: i, y: 0 } }),
    pickItem: async (k: string) => { w.hand = { name: k, count: w.bag[k] }; w.bag[k] = 0; return { ok: true, count: w.hand.count }; },
    takeFromAmmoSlot: async (k: string, i: number) => { const s = w.slots.find(([n]) => n === i)!; w.hand = { name: k, count: s[2], from: i }; s[2] = 0; return { ok: true, count: w.hand.count }; },
    rightClicks: async (at: { x: number }, n: number) => {
      let s = w.slots.find(([i]) => i === at.x);
      if (!s) w.slots.push(s = [at.x, w.hand!.name, 0]);
      s[1] = w.hand!.name; s[2] += n; w.hand!.count -= n;
      w.gestures.push(`load ${n} ${w.hand!.name}`);
    },
    putBack: async () => { w.slots.find(([i]) => i === w.hand!.from)![2] += w.hand!.count; w.hand = undefined; return true; },
    clearCursor: async () => { if (w.hand) w.bag[w.hand.name] = (w.bag[w.hand.name] ?? 0) + w.hand.count; w.hand = undefined; return { ok: true }; },
    closeGui: async () => ({ ok: true }),
    unslotAll: async (slot: Slot) => take(slot, 0),
    unslotPart: async (slot: Slot, keep: number) => take(slot, keep),
  });
  return { w, p, gun: () => gunSlot()?.[2] ?? 0, out: (count?: number, targets = 1) => p.handOut(M, count, targets) };
}

test('three full slots and nothing in the bag: the other slots go first, the gun is not touched', async () => {
  const f = fake([[1, M, 70], [2, M, 50], [3, M, 50]]);
  assert.deepEqual(await f.out(10, 4), { ok: true, kept: '70 firearm-magazine stay in your own gun' });
  assert.deepEqual([f.w.bag[M], f.w.gestures], [50, ['3:0']]);
});

test('everything asked: all but 10 in the gun', async () => {
  const f = fake([[1, M, 70], [2, M, 100]]);
  assert.deepEqual(await f.out(160), { ok: true, kept: '10 firearm-magazine stay in your own gun' });
  assert.deepEqual([f.w.bag[M], f.w.gestures], [160, ['2:0', '1:10']]);
});

test('a gun holding 3 with more in the second slot is filled to 10 first', async () => {
  const f = fake([[1, M, 3], [2, M, 50]]);
  assert.deepEqual(await f.out(20), { ok: true, kept: '10 firearm-magazine stay in your own gun' });
  assert.deepEqual([f.gun(), f.w.gestures], [10, ['load 7 firearm-magazine', '2:0']]);
});

test('a count that needs more hands out less: the gun keeps exactly 10, never 2', async () => {
  const f = fake([[1, M, 30]]);
  assert.deepEqual(await f.out(100), { ok: true, kept: '10 firearm-magazine stay in your own gun' });
  assert.deepEqual([f.gun(), f.w.bag[M]], [10, 20]);
  const only = fake([[1, M, 10]]);
  assert.match((await only.out(5)).reason, /your own gun keeps 10/);
  assert.deepEqual(only.w.gestures, []);
});

test('a gun emptied by a stopped split is loaded again at the next call, from the bag too', async () => {
  const f = fake([], 1, 30);
  await f.out(5);
  assert.deepEqual([f.gun(), f.w.bag[M]], [10, 20]);
  const piercing = fake([], 1, 0, { 'piercing-rounds-magazine': 4 });
  await piercing.out(5);
  assert.equal(piercing.gun(), 4);
});

test('no count: one stack, never into the 10', async () => {
  const f = fake([[2, M, 25]], 2);
  await f.out();
  assert.equal(f.w.bag[M], 15);
});

test('a gun holding another kind is left alone and keeps none of this one', async () => {
  const other = fake([[1, 'piercing-rounds-magazine', 50], [2, M, 40]]);
  assert.deepEqual(await other.out(40), { ok: true });
  assert.deepEqual([other.w.bag[M], other.w.gestures], [40, ['2:0']]);
});

test('a bag that has enough and a loaded gun: nothing is touched', async () => {
  const enough = fake([[1, M, 40]], 1, 10);
  await enough.out(10);
  assert.deepEqual(enough.w.gestures, []);
});

test('insert with a full bag: the bag goes first, then the slots as room appears', async () => {
  const f = fake([[1, M, 10], [2, M, 40]], 1, 0, { 'iron-plate': 1 });
  f.w.size = 2;
  f.w.bag['copper-plate'] = 1; // full: no magazine slot free
  f.w.bag[M] = 0;
  const got: number[] = [];
  Object.assign(f.p, {
    inReach: async () => ({ ok: true, entity: {} }),
    putCarried: async (_e: unknown, _t: unknown, _i: string, count: number) => { const n = Math.min(count, f.w.bag[M]); f.w.bag[M] -= n; got.push(n); return { ok: true, moved: n, requested: count }; },
  });
  f.w.bag = { 'copper-plate': 1, [M]: 5 };
  f.w.size = 1;
  let tries = 0;
  f.p.unslotAll = async (slot: Slot) => {
    if (!tries++) return { ok: false, reason: 'your bag is full' };
    f.w.bag[M] += slot[2]; f.w.slots.find(([i]) => i === slot[0])![2] = 0; return { ok: true };
  };
  const r = await f.p.insertItems({ name: 'wooden-chest' }, M, 30);
  assert.deepEqual([r.ok, r.moved, r.requested, got, f.gun()], [true, 30, 30, [5, 25], 10]);
});

test('turrets with a full bag: what the bag holds goes in, then the slots follow', async () => {
  const w = { held: 4, got: 0 };
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    name: 'a1',
    have: async () => w.held, held: async () => w.held,
    inReach: async (e: any) => ({ ok: true, entity: { ...e, type: 'ammo-turret' } }),
    // the bag stays full until what it holds has been given away
    handOut: async () => { if (w.held) return { ok: false, reason: 'your bag is full' }; w.held = 6; return { ok: true }; },
    kindFor: async () => ({ kind: M }),
    enemyNear: async () => '',
    handNear: async () => {}, // turret-stacks.test.ts
    dropItems: async (_e: unknown, _i: string, n: number) => { w.got += n; w.held -= n; return { moved: n, why: '' }; },
    clearCursor: async () => ({ ok: true }),
  });
  const r = await p.insertInto({ name: 'gun-turret', position: { x: 0, y: 0 } }, M, 10);
  assert.deepEqual([r.ok, r.moved, w.got], [true, 10, 10]);
});

/** A full bag without a magazine in it: nothing can be unslotted, the hand can take a slot up. */
function fullBag(slots: Slot[]) {
  const f = fake(slots, 1, 0, { 'iron-plate': 1 });
  f.w.size = 1;
  const given: number[] = [];
  Object.assign(f.p, {
    inReach: async () => ({ ok: true, entity: {} }),
    held: async (k: string) => (f.w.bag[k] ?? 0) + (f.w.hand?.name === k ? f.w.hand.count : 0),
    self: async () => ({ cursor: f.w.hand, inventory: Object.entries(f.w.bag).map(([name, count]) => ({ name, count })) }),
    clearCursor: async () => ({ ok: !f.w.hand }),
    putBack: async (at: { x: number }) => { const s = f.w.slots.find(([i]) => i === at.x)!; s[2] += f.w.hand!.count; f.w.hand = undefined; return true; },
    takeFromAmmoSlot: async (k: string, i: number) => { const s = f.w.slots.find(([n]) => n === i)!; f.w.hand = { name: k, count: s[2] }; s[2] = 0; return { ok: true, count: f.w.hand.count }; },
    dropItems: async (_e: unknown, _i: string, n: number) => { given.push(n); f.w.hand!.count -= n; if (!f.w.hand!.count) f.w.hand = undefined; return { moved: n, why: '' }; },
  });
  return { ...f, given };
}

test('a full bag, magazines only in the slots: given from the hand, the rest back into its slot', async () => {
  const f = fullBag([[1, M, 10], [2, M, 40]]);
  const r = await f.p.insertInto({ name: 'wooden-chest' }, M, 30);
  assert.deepEqual([r.ok, r.moved, f.given, f.gun(), f.w.slots[1][2], f.w.hand], [true, 30, [30], 10, 10, undefined]);
});

test('a full bag, magazines only in the gun: given down to the reserve', async () => {
  const f = fullBag([[1, M, 25]]);
  const r = await f.p.insertInto({ name: 'wooden-chest' }, M, 30);
  assert.deepEqual([r.ok, r.moved, f.gun(), f.w.hand], [true, 15, 10, undefined]);
});

for (const full of [false, true]) {
  test(`a split stopped in the middle leaves nothing on the cursor${full ? ', with a full bag too' : ''}`, async () => {
    const f = full ? fullBag([[1, M, 40]]) : fake([[1, M, 40]]);
    delete f.p.unslotPart; // the real one
    const stop = new AbortController();
    const gate = () => { const c = inputStop(); if (c) throw c; };
    const clear = f.p.clearCursor, back = f.p.putBack;
    Object.assign(f.p, {
      rightClicks: async () => { stop.abort(new Cancelled('chat')); gate(); },
      putBack: async (at: unknown) => { gate(); return back(at); },
      clearCursor: async () => { gate(); return clear(); },
    });
    await stoppable(() => f.p.unslotPart([1, M, 40], 10), { hands: {}, limitMs: 1000, signals: [stop.signal] });
    assert.equal(f.w.hand, undefined);
    if (full) assert.equal(f.gun(), 40);
  });
}

test('a load stopped in the middle leaves nothing on the cursor', async () => {
  const f = fake([[1, M, 3], [2, M, 50]]);
  const stop = new AbortController();
  const gate = () => { const c = inputStop(); if (c) throw c; };
  const clear = f.p.clearCursor, back = f.p.putBack;
  Object.assign(f.p, {
    rightClicks: async () => { stop.abort(new Cancelled('chat')); gate(); },
    putBack: async () => { gate(); return back(); },
    clearCursor: async () => { gate(); return clear(); },
  });
  await stoppable(() => f.p.loadGun(), { hands: {}, limitMs: 1000, signals: [stop.signal] });
  assert.deepEqual([f.w.hand, f.w.slots[1][2]], [undefined, 50]);
});
