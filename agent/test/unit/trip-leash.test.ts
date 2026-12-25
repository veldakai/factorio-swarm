// The leash of coded trips (trips.ts): not across the map, not into or past a nest, the nearer agent goes, the owner's call is followed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../../rig/src/player.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import { createTracer } from '../../src/trace.ts';
import { Trips, type TripOptions } from '../../src/trips.ts';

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
