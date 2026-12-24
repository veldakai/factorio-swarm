// insertInto on gun turrets with the real hands against a fake bag, hand and turrets that follow the game as measured on 2.1.25: a turret
// takes up to a stack, half of the hand rounds down, and the hand is a full stack again after a give while the bag has more.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { MOUSE } from '../../src/keys.ts';

const ITEM = 'firearm-magazine', STACK = 100;

function world(magazines: number, lying: number[], o: { enemy?: boolean } = {}) {
  const w = { bag: magazines, hand: 0, lying: [...lying], gives: 0, singles: 0, window: false, picks: 0, over: -1 };
  const at = (i: number) => ({ x: 3 * i, y: 0 });
  const stacks = () => { const v: [number, string, number][] = []; for (let n = w.bag, i = 1; n > 0; n -= STACK, i++) v.push([i, ITEM, Math.min(STACK, n)]); return v; };
  const p: any = Object.create(Player.prototype);
  const put = (n: number) => { const k = Math.min(n, STACK - w.lying[w.over]!); w.lying[w.over]! += k; w.hand -= k; return k; };
  Object.assign(p, {
    name: 'a1',
    bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ close: o.enemy ? 1 : 0 }) }) },
    have: async () => w.bag + w.hand,
    held: async (item: string) => (item === ITEM ? w.bag + w.hand : 0),
    ammoSlots: async () => [],
    loadGun: async () => ({ ok: true, loaded: 0 }),
    bagSlots: async () => stacks(),
    inReach: async (e: any) => ({ ok: true, entity: { ...e, type: 'ammo-turret' } }),
    turretAmmo: async (e: any) => { const n = w.lying[e.position.x / 3]!; return n ? { name: ITEM, count: n } : null; },
    openInventory: async () => { w.window = true; return { ok: true }; },
    closeGui: async () => { w.window = false; return { ok: true }; },
    guiSlot: async (_o: unknown, _role: string, slot: number) => ({ ok: true, at: { x: slot, y: 0 } }),
    clearCursor: async () => { w.bag += w.hand; w.hand = 0; return { ok: true }; },
    click: async (q: { x: number }, button: number = MOUSE.left) => {
      assert.ok(w.window && !w.hand);
      const c = stacks()[q.x - 1]![2];
      w.picks++; w.hand = button === MOUSE.right ? Math.ceil(c / 2) : c; w.bag -= w.hand;
    },
    pickItem: async (_item: string, cost: (n: number) => number) => {
      if (w.hand) return { ok: true, count: w.hand };
      const best = stacks().sort((a, b) => cost(a[2]) - cost(b[2]))[0];
      if (!best) return { ok: false, reason: 'not in inventory' };
      w.picks++; w.hand = best[2]; w.bag -= w.hand;
      return { ok: true, count: w.hand };
    },
    select: async (e: any) => { w.over = e.position.x / 3; return { ok: true, at: e.position, screen: { x: 0, y: 0 } }; },
    aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }),
    self: async () => ({ cursor: w.hand ? { name: ITEM, count: w.hand } : null, opened: 'none', selected: w.over < 0 ? undefined : { name: 'gun-turret', position: at(w.over) } }),
    ctrlClick: async (_q: unknown, button: number = MOUSE.left) => {
      assert.ok(!w.window && w.hand, 'an empty hand would take the magazines out');
      w.gives++;
      if (put(button === MOUSE.right ? Math.max(1, Math.floor(w.hand / 2)) : w.hand)) { const k = Math.min(w.bag, STACK - w.hand); w.hand += k; w.bag -= k; }
    },
    tap: async () => { w.gives++; w.singles++; put(1); },
    until: async (read: () => Promise<any>, ok: (v: any) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  });
  const run = (count: number, opts: object = { level: true }) => p.insertInto({ name: 'gun-turret', position: at(0) }, ITEM, count, { also: lying.slice(1).map((_, k) => at(k + 1)), ...opts });
  return { w, p, run };
}
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);

test('two turrets, 20 each from a stack of 100: at most 6 gives, no single ones, near 20 each', async () => {
  const f = world(100, [0, 0]);
  const r = await f.run(20);
  assert.deepEqual([r.ok, r.moved], [true, sum(f.w.lying)]);
  assert.ok(f.w.gives <= 6 && f.w.singles === 0, JSON.stringify(f.w));
  assert.ok(f.w.lying.every((n) => n >= 16 && n <= 30), String(f.w.lying));
  assert.deepEqual([f.w.bag, f.w.hand, r.why], [100 - r.moved, 0, undefined]);
});

test('a bag full of magazines: half a hand each, one give a turret', async () => {
  const f = world(800, [0, 0, 0]);
  await f.run(20);
  assert.deepEqual([f.w.lying, f.w.gives, f.w.picks], [[25, 50, 50], 3, 1]); // the hand is full again after the first
});

test('ten turrets with 200 magazines: none empty, the true numbers, far fewer gives than magazines', async () => {
  for (const count of [10, 20, 30]) {
    const f = world(200, Array(10).fill(0));
    const r = await f.run(count);
    assert.ok(f.w.lying.every((n) => n >= 8), `${count}: ${f.w.lying}`);
    assert.deepEqual([r.turrets.map((t: any) => t.moved), r.moved], [f.w.lying, sum(f.w.lying)]);
    assert.ok(f.w.gives <= 100, `${count}: ${f.w.gives} gives`);
  }
});

test('fewer magazines than 8 for each: still an even share, none empty', async () => {
  const f = world(30, Array(10).fill(0));
  await f.run(20);
  assert.ok(f.w.lying.every((n) => n > 0), String(f.w.lying));
  assert.ok(sum(f.w.lying) <= 30);
});

test('turrets of a later call find some: a call spends little more than asked unless the bag holds twice that', async () => {
  for (const held of [130, 160, 200, 260]) {
    const f = world(held, [0, 0, 0, 0]);
    await f.run(20);
    assert.ok(sum(f.w.lying) <= Math.max(105, held / 2), `${held}: ${f.w.lying}`);
  }
});

test('a nearly full turret gets the few it lacks, one that holds the count nothing', async () => {
  const f = world(100, [18, 20]);
  const r = await f.run(20);
  assert.deepEqual([f.w.lying, f.w.gives, r.turrets.map((t: any) => t.holds)], [[20, 20], 2, [20, 20]]);
});

test('the turret takes less than the hand gives: what really went in is counted', async () => {
  const f = world(800, [70]);
  const r = await f.run(50, {}); // not level: 50 more are asked
  assert.deepEqual([f.w.lying, r.moved, f.w.bag + f.w.hand], [[100], 30, 770]);
  assert.match(r.why, /takes no more/);
});

test('an enemy near: about 10 each at once, by parts of a stack, and it says so when that is less than asked', async () => {
  const f = world(100, [0, 0], { enemy: true });
  const r = await f.run(20);
  assert.deepEqual([f.w.lying, f.w.singles, r.why], [[25, 19], 0, undefined]);
  const few = world(24, [0, 0], { enemy: true });
  assert.match((await few.run(20)).why, /an enemy is within 40 tiles: only the first 10/);
  assert.ok(few.w.lying.every((n) => n >= 8 && n <= 12), String(few.w.lying));
  const has = await world(100, [18], { enemy: true }).run(20);
  assert.deepEqual([has.ok, has.moved], [false, 0]);
  assert.match(has.reason, /an enemy is within 40 tiles: each holds 10 or more, the rest when it is clear/);
});

test('hardly more in the bag than asked: never more than asked in all, the rest is kept for the own gun', async () => {
  for (const [held, turrets, count] of [[200, 10, 19], [39, 2, 10], [59, 2, 20], [110, 10, 10]] as const) {
    const f = world(held, Array(turrets).fill(0));
    await f.run(count);
    assert.ok(sum(f.w.lying) <= turrets * count && f.w.lying.every((n) => n >= 5), `${held}: ${f.w.lying}, ${f.w.gives} gives`);
  }
});

test('exact, about false and counts below 10: never more than asked', async () => {
  for (const [count, opts] of [[20, { exact: true }], [20, { about: false }], [9, {}]] as const) {
    const f = world(800, [0, 0]);
    await f.run(count, { level: true, ...opts });
    assert.deepEqual(f.w.lying, [count, count], JSON.stringify(opts));
  }
});
