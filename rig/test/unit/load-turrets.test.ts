// insertInto on turrets: 10 each with an enemy within 40 tiles on screen, else the count in one visit; an even share when there are too few.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

const spots = [{ x: 0, y: 0 }, { x: 3, y: 0 }];

function fake(enemy: number | 'unreadable', held = 100) {
  const w = { held, at: 0, got: [0, 0] };
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    name: 'a1',
    bridge: { raw: async () => { if (enemy === 'unreadable') throw new Error('dead'); return { ok: true, result: JSON.stringify({ close: enemy }) }; } },
    have: async () => w.held,
    held: async () => w.held,
    ammoSlots: async () => [],
    loadGun: async () => ({ ok: true, loaded: 0 }), // hand-out.test.ts
    inReach: async (e: any) => ({ ok: true, entity: { ...e, type: 'ammo-turret' } }),
    dropItems: async (e: any, _item: string, n: number) => { w.got[spots.findIndex((s) => s.x === e.position.x)] += n; w.held -= n; return { moved: n, why: '' }; },
    clearCursor: async () => ({ ok: true }),
    handNear: async () => {}, // turret-stacks.test.ts
  });
  return { w, p, run: () => p.insertInto({ name: 'gun-turret', position: spots[0] }, 'firearm-magazine', 25, { also: [spots[1]] }) };
}

test('every turret gets the count when no enemy is near', async () => {
  const f = fake(0);
  const r = await f.run();
  assert.deepEqual([r.ok, r.moved, r.requested, f.w.got], [true, 50, 50, [25, 25]]);
});

test('an enemy within 40 tiles, or a screen that cannot be read: 10 each and it says so', async () => {
  for (const enemy of [1, 'unreadable'] as const) {
    const f = fake(enemy);
    const r = await f.run();
    assert.deepEqual([r.moved, f.w.got], [20, [10, 10]]);
    assert.match(r.why, /only the first 10/);
  }
});

test('too few magazines: each turret gets an even share', async () => {
  const f = fake(0, 14);
  assert.equal((await f.run()).moved, 14);
  assert.deepEqual(f.w.got, [7, 7]);
});

/** The real dropItems on a turret that is destroyed after `dies` presses; a press after that drops on the ground. */
function dying(dies: number) {
  const w = { held: 100, presses: 0, ground: 0 };
  const alive = () => w.presses < dies;
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    name: 'a1',
    bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ selected: alive() ? { name: 'gun-turret', position: spots[0] } : undefined }) }) },
    held: async () => w.held,
    self: async () => ({ cursor: { name: 'firearm-magazine' }, selected: alive() ? { name: 'gun-turret', position: spots[0] } : undefined }),
    select: async () => ({ ok: false, reason: 'not found' }),
    nearby: async (_r: number, o: any) => (o.names[0] === 'item-on-ground' ? Array(w.ground).fill({}) : alive() ? [{}] : []),
    tap: async () => { if (!alive()) w.ground++; w.presses++; w.held--; },
    until: async (read: () => Promise<number>) => ({ value: await read(), held: true }),
  });
  return { w, p };
}

test('a turret destroyed in the middle of the burst: the presses stop, the count is what went in, and it says so', async () => {
  const f = dying(5);
  const r = await f.p.dropItems({ name: 'gun-turret', position: spots[0] }, 'firearm-magazine', 25, 10);
  assert.equal(f.w.ground, 0);
  assert.equal(f.w.presses, 5);
  assert.deepEqual([r.gone, r.moved, r.lying], [true, 5, 0]);
});

test('presses that dropped on the ground before the client showed it gone are not counted, and it says so', async () => {
  const f = dying(5);
  f.w.ground = 2; // the client showed the turret two presses longer than it stood
  const d = await f.p.dropItems({ name: 'gun-turret', position: spots[0] }, 'firearm-magazine', 25, 10);
  assert.deepEqual([d.moved, d.lying], [3, 2]);
  const t = fake(0);
  t.p.dropItems = async () => ({ moved: 3, why: '', gone: true, lying: 2 });
  const r = await t.p.insertInto({ name: 'gun-turret', position: spots[0] }, 'firearm-magazine', 5, { exact: true });
  assert.match(r.why, /is gone \(destroyed\): 3 firearm-magazine had gone in and went with it, 2 lying on the ground there/);
});

test('the first turret of a list is missing: the others are loaded and it is named', async () => {
  const f = fake(0);
  const p: any = f.p;
  p.inReach = async (e: any) => (e.position.x === 0 ? { ok: false, reason: 'not found' } : { ok: true, entity: e });
  const r = await f.run();
  assert.deepEqual([r.ok, r.moved, f.w.got], [true, 25, [0, 25]]);
  assert.match(r.why, /gun-turret at 0, 0: not found/);
});

test('a turret more than 30 tiles from the first is not walked to; exactly 30 is', async () => {
  for (const [x, walks] of [[30, 1], [30.5, 0]]) {
    const f = fake(0);
    let walked = 0;
    f.p.walkTo = async () => { walked++; return { ok: false, reason: 'stuck' }; };
    f.p.inReach = async (e: any) => (e.position.x === x ? { ok: false, reason: 'out of reach' } : { ok: true, entity: e });
    f.p.dropItems = async (_e: any, _i: string, n: number) => ({ moved: n, why: '' });
    const r = await f.p.insertInto({ name: 'gun-turret', position: spots[0] }, 'firearm-magazine', 5, { also: [{ x, y: 0 }] });
    assert.equal(walked, walks);
    if (!walks) assert.match(r.why, /31 tiles from the first/);
  }
});

test('no walk to the next turret with an enemy near', async () => {
  const f = fake(1);
  let walked = 0;
  f.p.walkTo = async () => { walked++; return { ok: true }; };
  f.p.inReach = async (e: any) => (e.position.x === 3 ? { ok: false, reason: 'out of reach' } : { ok: true, entity: e });
  const r = await f.run();
  assert.deepEqual([walked, f.w.got], [0, [10, 0]]);
  assert.match(r.why, /not walked to the gun-turret at 3, 0/);
});

test('a stop during the walk is passed on with what was done', async () => {
  const f = fake(0);
  f.p.walkTo = async () => ({ ok: false, reason: 'stopped: a chat line is waiting', interrupted: 'chat' });
  f.p.inReach = async (e: any) => (e.position.x === 3 ? { ok: false, reason: 'out of reach' } : { ok: true, entity: e });
  f.p.releaseAll = f.p.emptyHand = f.p.closeGui = async () => {};
  const r = await f.run();
  assert.deepEqual([r.ok, r.interrupted, r.moved, r.turrets.map((t: any) => t.moved)], [false, 'chat', 25, [25, 0]]);
});

test('a routine (exact) gets the whole count with an enemy near', async () => {
  const f = fake(1);
  const r = await f.p.insertInto({ name: 'gun-turret', position: spots[0] }, 'firearm-magazine', 12, { exact: true });
  assert.deepEqual([r.moved, f.w.got[0]], [12, 12]);
});

test('a turret asked off its centre is named at its centre, so the board notes it once', async () => {
  const f = fake(0);
  f.p.inReach = async (e: any) => ({ ok: true, entity: { ...e, position: { x: e.position.x < 2 ? 0 : 3, y: 0 } } });
  f.p.dropItems = async (_e: any, _i: string, n: number) => ({ moved: n, why: '' });
  const r = await f.p.insertInto({ name: 'gun-turret', position: { x: 0.5, y: 0.5 } }, 'firearm-magazine', 5, { exact: true });
  assert.deepEqual(r.turrets, [{ x: 0, y: 0, moved: 5 }]);
});
