// insert_into a chest and take_from with a count, on the real Player against a fake bag, chest and hand that follow the game's clicks:
// the exact count, few clicks, an empty hand, and a true number when the call is stopped or a side is full.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { Cancelled } from '../../src/cancel.ts';
import { MOUSE } from '../../src/keys.ts';

const STACK = 100, ITEM = 'copper-plate';
type Inv = (number | string)[]; // a slot: 0 empty, a number of ITEM, or another item's name
const inv = (n: number, items: number, other = 0): Inv => Array.from({ length: n }, (_, i) =>
  i < other ? 'stone' : Math.max(0, Math.min(STACK, items - (i - other) * STACK)));
const count = (v: Inv) => v.reduce<number>((s, x) => s + (typeof x === 'number' ? x : 0), 0);
const listed = (v: Inv) => v.flatMap((x, i) => (x === 0 ? [] : [[i + 1, typeof x === 'number' ? ITEM : x, typeof x === 'number' ? x : 1] as const]));

function fake(o: { bag?: number; chest?: number; bagSize?: number; chestSize?: number; bagOther?: number; chestOther?: number; stopAt?: number; halves?: false; limit?: number } = {}) {
  const bag = inv(o.bagSize ?? 80, o.bag ?? 0, o.bagOther ?? 0), chest = inv(o.chestSize ?? 40, o.chest ?? 0, o.chestOther ?? 0);
  const w = { bag, chest, hand: 0, clicks: 0, released: 0 };
  const inOf = (p: { x: number; y: number }) => (p.x ? chest : bag);
  const give = (dest: Inv, n: number) => { // the game's stacking: partial stacks first, then empty slots; returns what did not fit
    for (const empty of [false, true]) for (let i = 0; i < (dest === chest ? o.limit ?? dest.length : dest.length) && n; i++) {
      const x = dest[i];
      if (typeof x !== 'number' || (x === 0) !== empty) continue;
      const k = Math.min(n, STACK - x); dest[i] = x + k; n -= k;
    }
    return n;
  };
  const move = (from: Inv, i: number, n: number) => { const left = give(from === bag ? chest : bag, n); from[i] = (from[i] as number) - (n - left); };
  const tick = () => { if (++w.clicks === o.stopAt) throw new Cancelled('chat'); };
  const click = (p: { x: number; y: number }, button: number = MOUSE.left) => {
    tick();
    const side = inOf(p), i = p.y, x = side[i] as number;
    if (button === MOUSE.right) {
      if (!w.hand) { w.hand = Math.ceil(x / 2); side[i] = x - w.hand; }
      else if (x < STACK) { side[i] = x + 1; w.hand--; }
    } else if (!w.hand) { w.hand = x; side[i] = 0; }
    else { const k = Math.min(w.hand, STACK - x); side[i] = x + k; w.hand -= k; }
  };
  const view = (v: Inv) => ({ size: v.length, items: listed(v).map(([slot, name, c]) => ({ slot, name, count: c })) });
  const opened = () => ({ name: 'iron-chest', type: 'container', position: { x: 0, y: 0 }, ...(o.limit ? { limit: o.limit } : {}), inventories: { contents: view(chest) } });
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    bridge: { raw: async (op: { code: string }) => ({ ok: true, result:
      op.code.includes('character_ammo') ? '[]' : op.code.includes('prototypes.item') ? String(STACK) : op.code.includes('tostring(#') ? String(bag.length) : JSON.stringify(listed(bag)) }) },
    inReach: async () => ({ ok: true, entity: {} }),
    openEntity: async () => ({ ok: true, opened: opened() }),
    opened: async () => opened(),
    closeGui: async () => ({ ok: true }),
    releaseAll: async () => { w.released++; },
    clearCursor: async () => { give(bag, w.hand); w.hand = 0; return { ok: true }; },
    self: async () => ({ cursor: w.hand ? { name: ITEM, count: w.hand } : null, inventory: count(bag) ? [{ name: ITEM, count: count(bag) }] : [] }),
    slotFinder: async () => (role: string, slot: number) => ({ x: role === 'character' ? 0 : 1, y: slot - 1 }),
    modClicks: async (key: string, points: { x: number; y: number }[], button: number = MOUSE.left) => {
      for (const q of points) {
        tick();
        const side = inOf(q), x = side[q.y] as number;
        if (key === 'Left Ctrl') { if (o.halves !== false || button !== MOUSE.right) side.forEach((v, i) => { if (typeof v === 'number' && v) move(side, i, button === MOUSE.right ? Math.max(1, Math.floor(v / 2)) : v); }); }
        else move(side, q.y, button === MOUSE.right ? Math.max(1, Math.floor(x / 2)) : x);
      }
    },
    click: async (q: { x: number; y: number }, button?: number) => click(q, button),
    seq: async (ops: { x: number; y: number }[]) => click(ops[0], MOUSE.right),
    until: async (read: () => Promise<any>, ok: (v: any) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  });
  const e = { name: 'iron-chest', position: { x: 0, y: 0 } };
  return { w, p, e, insert: (n?: number) => p.insertInto(e, ITEM, n), take: (n: number) => p.takeFrom(e, ITEM, { count: n }) };
}

const COUNTS = [1, 49, 50, 51, 1100, 3000];
/** Exactly these, whatever way: 1 and 49 by half a stack and what the hand counts, 1100 by half of all and stacks back. */
const most = (n: number) => ({ 1: 4, 49: 6, 50: 1, 51: 5, 1100: 7, 3000: 3 })[n]!;

for (const n of COUNTS) {
  test(`${n} into a chest: exactly that many, few clicks, hand empty`, async () => {
    const f = fake({ bag: 3200 });
    assert.deepEqual(await f.insert(n), { ok: true, moved: n, requested: n });
    assert.deepEqual([count(f.w.chest), count(f.w.bag), f.w.hand], [n, 3200 - n, 0]);
    assert.ok(f.w.clicks <= most(n), `${f.w.clicks} clicks`);
  });
  test(`${n} of 3200 out of a chest: exactly that many, few clicks, hand empty`, async () => {
    const f = fake({ chest: 3200 });
    assert.deepEqual(await f.take(n), { ok: true, taken: { [ITEM]: n }, requested: n });
    assert.deepEqual([count(f.w.bag), count(f.w.chest), f.w.hand], [n, 3200 - n, 0]);
    assert.ok(f.w.clicks <= most(n), `${f.w.clicks} clicks`);
  });
}

test('everything the bag holds goes with one click; more than there is says so', async () => {
  const f = fake({ bag: 250 });
  assert.deepEqual(await f.insert(3000), { ok: true, moved: 250, requested: 3000, why: 'you had only 250' });
  assert.equal(f.w.clicks, 1);
  const g = fake({ chest: 250 });
  const r: any = await g.take(900);
  assert.deepEqual([r.taken, g.w.clicks], [{ [ITEM]: 250 }, 1]);
  assert.match(r.why, /holds no more/);
});

test('stopped at any click: stops there, hand empty, the true number, nothing lost', async () => {
  for (const n of [49, 51, 1100]) {
    for (const dir of ['in', 'out'] as const) {
      for (let at = 1; ; at++) {
        const f = fake(dir === 'in' ? { bag: 3200, stopAt: at } : { chest: 3200, stopAt: at });
        const r: any = await (dir === 'in' ? f.insert(n) : f.take(n));
        if (r.ok) break;
        const moved = count(dir === 'in' ? f.w.chest : f.w.bag);
        assert.equal(r.interrupted, 'chat');
        assert.equal(dir === 'in' ? r.moved : r.taken[ITEM] ?? 0, moved, `${dir} ${n}, click ${at}`);
        // Half of everything may go first and the surplus back: a stop between the two leaves more moved, and says how many.
        assert.ok((n === 1100 || moved <= n) && f.w.hand === 0 && f.w.released > 0, `${moved} moved`);
        assert.equal(count(f.w.bag) + count(f.w.chest), 3200);
      }
    }
  }
});

test('a full chest ends without a click and says what to do; a nearly full one takes what fits', async () => {
  const full = fake({ bag: 500, chestSize: 4, chestOther: 4 });
  const r: any = await full.insert(300);
  assert.deepEqual([r.ok, r.moved, full.w.clicks], [false, 0, 0]);
  assert.match(r.reason, /is full.*another chest/);
  const part = fake({ bag: 500, chestSize: 4, chestOther: 2 });
  const s: any = await part.insert(300);
  assert.deepEqual([s.ok, s.moved, part.w.hand, count(part.w.bag)], [true, 200, 0, 300]);
  assert.match(s.why, /is full: the rest stays in your bag/);
});

test('a full bag ends without a click and says what to do; a nearly full one takes what fits', async () => {
  const full = fake({ chest: 500, bagSize: 4, bagOther: 4 });
  const r: any = await full.take(200);
  assert.deepEqual([r.ok, full.w.clicks], [false, 0]);
  assert.match(r.reason, /your bag is full: put something away first/);
  const part = fake({ chest: 500, bagSize: 3, bagOther: 2 });
  const s: any = await part.take(200);
  assert.deepEqual([s.ok, s.taken, part.w.hand, count(part.w.chest)], [true, { [ITEM]: 100 }, 0, 400]);
});

test('a count without an item leaves fuel, ingredients and modules of a machine whose output is empty', async () => {
  const f = fake();
  const slot = (name: string) => ({ size: 1, items: [{ slot: 1, name, count: 5 }] });
  f.p.openEntity = async () => ({ ok: true, opened: { name: 'stone-furnace', type: 'furnace', position: { x: 0, y: 0 },
    inventories: { fuel: slot('coal'), input: slot('iron-ore'), modules: slot('speed-module'), output: { size: 1, items: [] } } } });
  assert.deepEqual(await f.p.takeFrom(f.e, undefined, { count: 5 }), { ok: false, reason: 'nothing taken (empty, or no output)' });
  assert.equal(f.w.clicks, 0);
});

test('a chest limited with the red X that holds what it may: no click, and it says why (measured in play: 80 looks, 84 s)', async () => {
  const f = fake({ bag: 1000, chest: 200, limit: 2 });
  const r: any = await f.insert(1000);
  assert.deepEqual([r.ok, r.moved, f.w.clicks], [false, 0, 0]);
  assert.match(r.reason, /is full \(its slots are limited to 2\)/);
});

test('a chest that is emptied while it is filled ends after three short looks with the true number', async () => {
  const f = fake({ bag: 1000, chest: 198, chestSize: 2 });
  const { modClicks } = f.p;
  f.p.modClicks = async (...a: unknown[]) => { await modClicks(...a); f.w.chest[1] = (f.w.chest[1] as number) - 2; };
  f.p.opened = async () => ({ name: 'iron-chest', position: { x: 0, y: 0 }, inventories: { contents: { size: 40, items: [] } } }); // looks empty all the time
  const r: any = await f.insert(1000);
  assert.equal(r.moved, 1000 - count(f.w.bag));
  assert.ok(f.w.clicks <= 8 && /nothing more moved after 3 tries/.test(r.why), JSON.stringify([f.w.clicks, r]));
});

test('a way that does something else than its text is used once, named, and the count is right all the same', async () => {
  const f = fake({ bag: 3200, halves: false });
  const { modClicks } = f.p;
  let halves = 0;
  f.p.modClicks = async (...a: any[]) => { if (a[0] === 'Left Ctrl' && a[2] === MOUSE.right) halves++; await modClicks(...a); };
  assert.deepEqual(await f.insert(1100), { ok: true, moved: 1100, requested: 1100 });
  assert.equal(halves, 1);
  assert.equal(f.p.transferCost().failed_ways, 'halves');
});

test('about: an easy number near it when the exact one needs many single items, whole numbers as asked', async () => {
  const f = fake({ bag: 3200 });
  const r: any = await f.p.insertInto(f.e, ITEM, 40, { about: true });
  assert.deepEqual([r.moved, r.requested, f.w.hand], [50, 40, 0]);
  assert.equal(f.w.clicks, 1);
  const g = fake({ chest: 250 });
  assert.deepEqual((await g.p.takeFrom(g.e, ITEM, { count: 200, about: true })).taken, { [ITEM]: 200 });
});

test('no count: everything the bag holds', async () => {
  const f = fake({ bag: 730 });
  assert.deepEqual(await f.insert(), { ok: true, moved: 730, requested: null });
  assert.equal(f.w.clicks, 1);
});
