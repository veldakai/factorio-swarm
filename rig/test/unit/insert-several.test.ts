// insertInto with several machines or chests of one kind in one call: each gets its share from the hand, no window open; the furnace
// path with an exact count; and what transferCost says of a call.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { Cancelled } from '../../src/cancel.ts';
import { MOUSE } from '../../src/keys.ts';

const SPOTS = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 8, y: 0 }];
type Over = { stacks?: number[]; room?: number; far?: number; enemy?: string; stopAt?: number };

function fake(o: Over = {}) {
  const w = { bag: [...(o.stacks ?? [100, 100])], hand: 0, got: SPOTS.map(() => 0), aimed: -1, clicks: 0, presses: 0, windows: 0, walks: 0, near: o.far ?? 99 };
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const put = (k: number) => { const n = Math.min(k, (o.room ?? 9999) - w.got[w.aimed]!); w.got[w.aimed]! += n; w.hand -= n; };
  const p: any = Object.create(Player.prototype);
  const held = async () => sum(w.bag) + w.hand;
  Object.assign(p, {
    name: 'a1', have: held, held, stackSize: async () => 100, ammoSlots: async () => [], loadGun: async () => ({ ok: true, loaded: 0 }),
    returnBorrowed: async () => {}, releaseAll: async () => {}, closeGui: async () => ({ ok: true }), nearby: async () => [{}],
    enemyNear: async () => o.enemy ?? '',
    openEntity: async () => { w.windows++; return { ok: false, reason: 'no window in this test' }; },
    inReach: async (e: any) => (SPOTS.findIndex((s) => s.x === e.position.x) >= w.near ? { ok: false, reason: 'out of reach' } : { ok: true, entity: { ...e, type: 'furnace' } }),
    walkTo: async () => { w.walks++; w.near = 99; return { ok: true }; },
    pickItem: async (_i: string, cost: (n: number) => number) => {
      const best = [...w.bag].sort((a, b) => cost(a) - cost(b))[0];
      if (!best) return { ok: false, reason: 'not in inventory' };
      w.bag.splice(w.bag.indexOf(best), 1); w.hand = best;
      return { ok: true, count: best };
    },
    clearCursor: async () => { if (w.hand) w.bag.push(w.hand); w.hand = 0; return { ok: true }; },
    select: async (e: any) => { w.aimed = SPOTS.findIndex((s) => s.x === e.position.x); return { ok: true, screen: { x: 0, y: 0 } }; },
    aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }),
    self: async () => ({ cursor: w.hand ? { name: 'coal', count: w.hand } : null, selected: w.aimed < 0 ? null : { name: 'stone-furnace', position: SPOTS[w.aimed] } }),
    ctrlClick: async (_at: unknown, button: number = MOUSE.left) => {
      if (++w.clicks === o.stopAt) throw new Cancelled('chat');
      put(button === MOUSE.right ? Math.max(1, Math.floor(w.hand / 2)) : w.hand);
    },
    tap: async () => { w.presses++; put(1); },
    until: async (read: () => Promise<any>, ok: (v: any) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  });
  return { w, p, run: (count?: number, opts = {}) => p.insertInto({ name: 'stone-furnace', position: SPOTS[0] }, 'coal', count, { also: SPOTS.slice(1), ...opts }) };
}

test('50 for each of three machines: one click each, no window, no single item', async () => {
  const f = fake();
  const r: any = await f.run(50);
  assert.deepEqual([r.ok, r.moved, r.requested, f.w.got], [true, 150, 150, [50, 50, 50]]);
  assert.deepEqual(r.machines.map((m: any) => [m.x, m.moved]), [[0, 50], [4, 50], [8, 50]]);
  assert.deepEqual([f.w.clicks, f.w.presses, f.w.windows, f.w.hand], [3, 0, 0, 0]);
});

test('exact by default, also when that takes single presses; about: near it with a click', async () => {
  const f = fake();
  assert.deepEqual([(await f.run(7) as any).moved, f.w.got], [21, [7, 7, 7]]);
  const g = fake();
  await g.run(40, { about: true });
  assert.ok(g.w.got.every((n) => n >= 32 && n <= 90) && g.w.clicks + g.w.presses <= 9, JSON.stringify(g.w));
});

test('no count: the bag is shared out about evenly and nobody is left without', async () => {
  const f = fake({ stacks: [100, 100, 100] });
  assert.deepEqual([(await f.run() as any).moved, f.w.got], [300, [100, 100, 100]]);
});

test('one out of reach is walked to; with an enemy near it is not and the answer names it', async () => {
  const f = fake({ far: 2 });
  assert.deepEqual([(await f.run(50) as any).moved, f.w.walks], [150, 1]);
  const g = fake({ far: 2, enemy: 'an enemy is within 40 tiles' });
  const r: any = await g.run(50);
  assert.deepEqual([r.moved, r.requested, g.w.walks], [100, 150, 0]);
  assert.match(r.why, /at 8, 0: an enemy is within 40 tiles: not walked to/);
});

test('the first out of reach: said so with nothing done, as for one machine (the tool walks and calls again)', async () => {
  const f = fake({ far: 0 });
  const r: any = await f.run(50);
  assert.deepEqual([r.ok, r.reason, r.moved, f.w.clicks], [false, 'out of reach', 0, 0]);
});

test('a machine that takes no more and a bag that runs out are named with the true numbers', async () => {
  const f = fake({ stacks: [60], room: 30 });
  const r: any = await f.run(40);
  assert.deepEqual([r.moved, f.w.got, f.w.hand], [60, [30, 30, 0], 0]);
  assert.match(r.why, /at 0, 0: only 30 went in/);
  assert.match(r.why, /at 8, 0: no more coal to give/);
  assert.equal(60 - r.moved, f.w.bag.reduce((a, b) => a + b, 0));
});

test('stopped at any click: the hand is empty and the number is what went in', async () => {
  for (const stopAt of [1, 2, 3]) {
    const f = fake({ stopAt });
    const r: any = await f.run(50);
    assert.deepEqual([r.ok, r.interrupted, r.moved, f.w.hand], [false, 'chat', 50 * (stopAt - 1), 0]);
    assert.equal(f.w.clicks, stopAt);
  }
});

test('several turrets still need a count', async () => {
  const f = fake();
  const r = await f.p.insertInto({ name: 'gun-turret', position: SPOTS[0] }, 'coal', undefined, { also: [SPOTS[1]] });
  assert.deepEqual([r.ok, r.reason], [false, 'also for turrets needs a count']);
});

test('a furnace: up to a fifth less may go in, unless about is false', async () => {
  for (const [about, min] of [[undefined, 32], [false, 40]] as const) {
    const asked: number[][] = [];
    const f = fake();
    f.p.bridge = { raw: async () => ({ ok: true, result: '{"fuel":false,"stack":100}' }) };
    f.p.openEntity = async () => ({ ok: true, opened: { type: 'furnace', inventories: { input: { size: 1, items: [] } } } });
    f.p.putInSlot = async (_e: unknown, _r: string, _s: number, o: any) => { asked.push([o.n, o.min]); return { ok: true, item: 'coal', count: o.n }; };
    assert.equal((await f.p.insertInto({ name: 'stone-furnace', position: SPOTS[0] }, 'coal', 40, { about })).moved, 40);
    assert.deepEqual(asked, [[40, min]]);
  }
});

test('transferCost adds up the transfers since it was asked last and is given once', async () => {
  const f = fake();
  assert.equal(f.p.transferCost(), undefined);
  await f.run(3);
  await f.run(2);
  const c = f.p.transferCost();
  assert.equal(c.single_actions, 15);
  assert.equal(c.failed_ways, undefined);
  assert.equal(f.p.transferCost(), undefined);
});
