// The leash of coded trips (trips.ts): not across the map, not into or past a nest, the nearer agent goes, the owner's call is followed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../../rig/src/player.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import { createTracer } from '../../src/trace.ts';
import { ORDERED_WAIT_MS, Trips, WAIT_KEEP_MS, WAIT_MS, type TripOptions } from '../../src/trips.ts';
import { Board, POSITION_FRESH_MS } from '../../src/board.ts';
import { planRoute } from '../../../rig/src/safe-route.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type P = { x: number; y: number };
/** The live case: otto at the front, the boiler 840 tiles off, a nest on either side of the way. */
const OTTO = { x: -751, y: -244 }, BOILER = { x: 72, y: -58 };
const NESTS = [{ x: -500, y: -250 }, { x: -450, y: -120 }];

function agent(from: P, o: Partial<TripOptions> = {}) {
  const walked: P[] = [];
  const c = { tick: 60_000, position: { ...from }, health: 250, maxHealth: 250, gun: 'submachine-gun', magazines: 90, spare: 0, armour: 'heavy-armor', alerts: [], enemies: [], turrets: [] } as unknown as Combat;
  const p = Object.assign(Object.create(Player.prototype), { name: 'a1', travel: async (to: P) => { walked.push(to); c.position = { ...to }; return { ok: true, position: to }; } }) as Player;
  const trips = new Trips({ agent: 'a1', tracer: createTracer({ sink: () => {} }), hands: {}, read: async () => structuredClone(c), ...o });
  trips.guard(p);
  /** As upkeep does it for a boiler that has waited: with anyway. */
  const go = (to: P, kind = 'power') => trips.run(kind, () => trips.anyway(async () => { const r = await p.walkTo(to); return r.ok ? 'there' : r.reason; }, 'a boiler has waited a minute for an attack'));
  return { trips, walked, go };
}

test('the live case: no trip 840 tiles off between two nests, also for a boiler that waited, and it is named once', async () => {
  const a = agent(OTTO, { nests: () => NESTS, orders: async () => ['p1: build a mine at -751,-244'] });
  const first = await a.go(BOILER);
  assert.deepEqual(a.walked, []);
  assert.match(first.value!, /not walked to 72, -58/);
  assert.match((await agent(OTTO).go(BOILER)).value!, /no coded trip goes there, it lies 844 tiles off \(150 at most\)/);
  assert.ok(first.left === undefined || /72, -58/.test(first.left));
  assert.equal((await a.go(BOILER)).left, undefined);
});

test('a boiler 40 tiles away: the trip goes; exactly 150 goes, beyond not; an order with a nearer place allows 60', async () => {
  const at = async (far: number, orders: string[] = []) => { const a = agent({ x: 0, y: 0 }, { orders: async () => orders }); await a.go({ x: far, y: 0 }); return a.walked.length; };
  assert.equal(await at(40), 1);
  assert.equal(await at(150), 1);
  assert.equal(await at(151), 0);
  assert.equal(await at(60, ['p1: build at 10,0']), 1);
  assert.equal(await at(61, ['p1: build at 10,0']), 0);
  assert.equal(await at(100, ['p1: build at 300,0']), 1);
});

test('two agents: only the nearer one goes, and with it near nothing is said to the other', async () => {
  const boiler = { x: 0, y: 0 };
  const near = agent({ x: 40, y: 0 }), far = agent({ x: 500, y: 0 }, { mates: async () => [{ x: 40, y: 0 }] });
  await near.go(boiler);
  const r = await far.go(boiler);
  assert.deepEqual([near.walked.length, far.walked.length, r.left], [1, 0, undefined]);
  assert.match(r.value!, /left to a nearer teammate/);
  assert.match((await agent({ x: 500, y: 0 }, { mates: async () => [] }).go(boiler)).left!, /Left to you, the place 0, 0/);
});

test('a place the owner\'s open order names is walked to from anywhere', async () => {
  const a = agent({ x: 500, y: 0 }, { orders: async () => ['p1: NOW a1: fix the boiler at 0,0'] });
  await a.go({ x: 0, y: 0 });
  assert.equal(a.walked.length, 1);
});

test('a target in reach of a nest is walked to only with the combat role; a way with no way round not at all', async () => {
  const nests = () => [{ x: 100, y: 0 }], to = { x: 60, y: 0 };
  const plain = agent({ x: 0, y: 0 }, { nests }), fighter = agent({ x: 0, y: 0 }, { nests, onRole: () => true });
  await plain.go(to);
  await fighter.go(to);
  assert.deepEqual([plain.walked.length, fighter.walked.length], [0, 1]);
  const wall = agent({ x: 0, y: 0 }, { nests: () => Array.from({ length: 41 }, (_, i) => ({ x: 70, y: (i - 20) * 40 })) });
  await wall.go({ x: 140, y: 0 });
  assert.equal(wall.walked.length, 0);
});

test('a teammate silences the naming only if it may go itself: at 100 and 120 tiles under orders both name it', async () => {
  const to = { x: 0, y: 0 }, orders = (p: P) => [`p1: build at ${p.x},${p.y}`];
  const one = { x: 100, y: 0 }, two = { x: 0, y: 120 };
  for (const [me, other] of [[one, two], [two, one]] as const) {
    const a = agent(me, { orders: async () => orders(me), mates: async () => [{ ...other, orders: orders(other) }] });
    assert.match((await a.go(to)).left!, /Left to you, the place 0, 0/);
    assert.equal(a.walked.length, 0);
  }
  const free = agent(two, { orders: async () => orders(two), mates: async () => [one] });
  assert.equal((await free.go(to)).left, undefined);
});

test('in a nest\'s reach: a place under own loaded turrets is a target, else it is refused and named once', async () => {
  const nests = () => [{ x: 100, y: 0 }], to = { x: 70, y: 0 };
  const covered = agent({ x: 0, y: 0 }, { nests, turrets: async () => [{ x: 70, y: 5 }] });
  await covered.go(to);
  assert.equal(covered.walked.length, 1);
  const bare = agent({ x: 0, y: 0 }, { nests });
  assert.match((await bare.go(to)).left!, /the place 70, 0: no coded trip goes there, a .* is 30 tiles from it/);
  assert.equal((await bare.go(to)).left, undefined);
  assert.equal(bare.walked.length, 0);
});

test('a boiler 300 tiles from all: an agent goes after 10 minutes, not before; under an order after 20', async () => {
  for (const [orders, wait] of [[[], WAIT_MS], [['p1: build at 300,0'], ORDERED_WAIT_MS]] as const) {
    let now = 1_000_000;
    const a = agent({ x: 300, y: 0 }, { now: () => now, orders: async () => [...orders] });
    const step = async (ms: number) => { for (; ms > 0; ms -= 60_000) { now += Math.min(ms, 60_000); await a.go({ x: 0, y: 0 }); } return a.walked.length; };
    await a.go({ x: 0, y: 0 });
    assert.equal(await step(wait - 1), 0);
    assert.equal(await step(1), 1);
  }
});

test('the live case after the wait: the way round the nests, never through one; with no way round never', async () => {
  let now = 0;
  const run = async (nests: P[]) => {
    const a = agent(OTTO, { now: () => now, nests: () => nests, orders: async () => ['p1: build a mine at -751,-244'] });
    for (let m = 0; m <= 25; m++) { now += 60_000; await a.go(BOILER); }
    return a.walked.length;
  };
  assert.ok(await run(NESTS) > 0);
  const route = planRoute(OTTO, BOILER, NESTS, 0);
  assert.notEqual(route.kind, 'blocked');
  const way = [OTTO, ...(route.kind === 'round' ? route.points : [BOILER])];
  for (let i = 1; i < way.length; i++) for (let k = 0; k <= 20; k++) {
    const x = way[i - 1]!.x + ((way[i]!.x - way[i - 1]!.x) * k) / 20, y = way[i - 1]!.y + ((way[i]!.y - way[i - 1]!.y) * k) / 20;
    for (const n of NESTS) assert.ok(Math.hypot(x - n.x, y - n.y) > 40);
  }
  assert.equal(await run(Array.from({ length: 61 }, (_, i) => ({ x: -300, y: (i - 30) * 40 }))), 0);
});

test('who goes: the nearest asker without an order, else after 20 minutes the oldest order', async () => {
  const askers = [{ name: 'a1', x: 300, y: 0, orderAt: 5 }, { name: 'b', x: 200, y: 0, orderAt: 9 }, { name: 'c', x: 500, y: 0 }];
  const goes = async (name: string, waited: number, list = askers) => {
    const me = list.find((a) => a.name === name)!;
    const a = agent(me, { agent: name, waiting: async () => ({ waited, askers: structuredClone(list) }), orders: async () => (me.orderAt ? ['p1: build at 900,900'] : []) });
    await a.go({ x: 0, y: 0 });
    return a.walked.length;
  };
  assert.deepEqual([await goes('a1', WAIT_MS), await goes('b', WAIT_MS), await goes('c', WAIT_MS)], [0, 0, 1]);
  const under = askers.slice(0, 2);
  assert.deepEqual([await goes('a1', ORDERED_WAIT_MS - 1, under), await goes('a1', ORDERED_WAIT_MS, under), await goes('b', ORDERED_WAIT_MS, under)], [0, 1, 0]);
});

test('the board counts the wait for all, drops an asker without a fresh position, and forgets on arrival', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trip-wait-'));
  let now = 1_000_000;
  const board = new Board(dir, { now: () => now }), to = { x: 0, y: 0 };
  const ask = (n: string) => board.tripWait(n, to, { x: 300, y: 0 });
  await board.standing('b', { x: 300, y: 0, alive: true });
  await ask('b');
  now += POSITION_FRESH_MS;
  assert.deepEqual([(await ask('a1')).waited, (await ask('a1')).askers.map((a) => a.name).sort()], [POSITION_FRESH_MS, ['a1', 'b']]);
  now += 1;
  assert.deepEqual((await ask('a1')).askers.map((a) => a.name), ['a1']);
  await board.tripServed(to);
  assert.equal((await ask('a1')).waited, 0);
  now += WAIT_KEEP_MS + 1;
  assert.equal((await ask('a1')).waited, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a trip looks at the nests once before they bar it: gone, it goes; standing, it does not', async () => {
  const run = async (gone: boolean) => {
    let nests = [{ x: 100, y: 0 }], looks = 0;
    const a = agent({ x: 0, y: 0 }, { nests: () => nests, recheck: async () => { looks++; if (gone) nests = []; } });
    await a.go({ x: 60, y: 0 });
    return [a.walked.length, looks];
  };
  assert.deepEqual(await run(true), [1, 1]);
  assert.deepEqual(await run(false), [0, 1]);
});

test('two targets, a dead nest near each: each nest is looked at once in the trip, and both walks go', async () => {
  let nests = [{ x: 100, y: 0 }, { x: 1100, y: 0 }];
  const looks: number[] = [];
  const a = agent({ x: 0, y: 0 }, { nests: () => nests, leash: 5000, recheck: async (_from, targets) => { looks.push(targets[0]!.x); nests = nests.filter((n) => Math.abs(n.x - targets[0]!.x) > 100); } });
  const walk = Object.assign(Object.create(Player.prototype), { name: 'a1', travel: async (to: P) => { a.walked.push(to); return { ok: true, position: to }; } }) as Player;
  a.trips.guard(walk);
  await a.trips.run('power', async () => { await walk.walkTo({ x: 60, y: 0 }); await walk.walkTo({ x: 60, y: 0 }); await walk.walkTo({ x: 1060, y: 0 }); });
  assert.deepEqual(looks, [60, 1060]);
  assert.equal(a.walked.length, 3);
});

test('magazines dropping in the middle of a walk turn it back without opening the map', async () => {
  let looks = 0, ended: unknown;
  const c = { tick: 60_000, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', magazines: 90, spare: 0, armour: 'heavy-armor', alerts: [], enemies: [], turrets: [] } as unknown as Combat;
  const trips: Trips = new Trips({ agent: 'a1', tracer: createTracer({ sink: () => {} }), hands: {}, read: async () => structuredClone(c), turrets: async () => [{ x: -100, y: 0 }, { x: -100, y: 5 }, { x: -100, y: -5 }],
    nests: () => [{ x: 60, y: 120 }], recheck: async () => { looks++; } });
  const p = Object.assign(Object.create(Player.prototype), { name: 'a1', travel: async (to: P) => {
    c.magazines = 0;
    const inner = trips as unknown as { here: { getStore(): unknown }; watch(t: unknown): Promise<string | undefined> };
    ended = await inner.watch(inner.here.getStore());    return { ok: true, position: to };
  } }) as Player;
  trips.guard(p);
  await trips.run('power', () => p.walkTo({ x: 60, y: 0 }));
  assert.equal(ended, 'alarm');
  assert.equal(looks, 0);
});
