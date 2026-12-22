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

function fake(o: { bag?: number; chest?: number; bagSize?: number; chestSize?: number; bagOther?: number; chestOther?: number; stopAt?: number } = {}) {
  const bag = inv(o.bagSize ?? 80, o.bag ?? 0, o.bagOther ?? 0), chest = inv(o.chestSize ?? 40, o.chest ?? 0, o.chestOther ?? 0);
  const w = { bag, chest, hand: 0, clicks: 0, released: 0 };
  const inOf = (p: { x: number; y: number }) => (p.x ? chest : bag);
  const give = (dest: Inv, n: number) => { // the game's stacking: partial stacks first, then empty slots; returns what did not fit
    for (const empty of [false, true]) for (let i = 0; i < dest.length && n; i++) {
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
  const opened = () => ({ name: 'iron-chest', type: 'container', position: { x: 0, y: 0 }, inventories: { contents: view(chest) } });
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
        if (key === 'Left Ctrl') side.forEach((v, i) => { if (typeof v === 'number') move(side, i, v); });
        else move(side, q.y, button === MOUSE.right ? Math.ceil(x / 2) : x);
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
/** One click per whole stack, and the rest by half a stack and at most 50 single clicks. */
const most = (n: number) => Math.floor(n / STACK) + 55;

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
        assert.ok(moved <= n && f.w.hand === 0 && f.w.released > 0);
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
