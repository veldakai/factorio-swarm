// Unit tests: how long a look stays good for a goal (existence, fuel by reckoning, research, sustained status with far apart machines).
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, fuelHoldsUntil, latchOf, type Charter, type Goal, type LookSample } from '../../src/goals.ts';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';
import { forgetEntity } from '../../src/known.ts';
import { Memory } from '../../../rig/src/memory.ts';

const clock = (tick: number) => ({ tick, wall: 0 });
const charterOf = (goals: Goal[]): Charter => ({ name: 'c', version: 1, text: 't', profile: {}, goals });
const run = (check: Goal['check'], m: Memory, tick: number, final = false) =>
  evaluate(charterOf([{ id: 'a', title: 'a', kind: 'task', check }]), { memory: m, events: [], tick, final }).get('a')!;
const drillAt = (x: number, extra: object = {}) => ({ name: 'burner-mining-drill', type: 'mining-drill', position: { x, y: 0 }, status: 'working', ...extra });
const coal = (n: number) => [{ name: 'coal', count: n }];
const fuelCheck = (min?: number, count = 1) => ({ kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count, ...(min ? { min } : {}) }) as Check;
type Check = NonNullable<Goal['check']>;
const seen = (name: string, count = 1): Check => ({ kind: 'state', is: 'seen_at_least', entity: name, count });
const box = { left_top: { x: -20, y: -20 }, right_bottom: { x: 20, y: 20 } };
const ent = (name: string, x: number, y: number) => ({ name, type: 'x', position: { x, y } });

// ---------- rule 1: existence ----------

test('existence: a placed record and a hover count at any age', () => {
  const m = new Memory();
  m.remember('placed', 'offshore-pump@3,4', { name: 'offshore-pump', position: { x: 3, y: 4 } }, clock(10));
  m.remember('around', 'k', { rect: box, entities: [], resources: [] }, clock(5)); // older than the placement: shows nothing about it
  assert.equal(run(seen('offshore-pump'), m, 10 + 500000).status, 'done');
  m.remember('at', 'h', { name: 'lab', type: 'lab', position: { x: 8, y: 8 } }, clock(20));
  assert.equal(run(seen('lab'), m, 20 + 500000).status, 'done');
  assert.equal(run(seen('lab', 2), m, 20 + 500000).status, 'unknown'); // only one is known and no fresh look around says there is no more
});

test('existence: seen only in a look around, it holds for 10 game minutes, boundary included', () => {
  const m = new Memory();
  m.remember('around', 'k', { rect: box, entities: [ent('boiler', 2, 2)], resources: [] }, clock(100));
  assert.equal(run(seen('boiler'), m, 100 + 36000).status, 'done');
  const v = run(seen('boiler'), m, 100 + 36001);
  assert.deepEqual([v.status, v.look], ['unknown', 'look_around']);
  assert.match(v.reason, /older than 10 minutes/);
});

test('existence: a later look around that covers the spot and does not show it says it is gone', () => {
  const m = new Memory();
  m.remember('placed', 'p', { name: 'offshore-pump', position: { x: 3, y: 4 } }, clock(10));
  m.remember('at', 'h', { name: 'stone-furnace', type: 'furnace', position: { x: 5, y: 5 } }, clock(10));
  m.remember('around', 'k', { rect: box, entities: [ent('offshore-pump', 3, 4), ent('stone-furnace', 5, 5)], resources: [] }, clock(50));
  assert.equal(run(seen('offshore-pump'), m, 60).status, 'done');
  m.remember('around', 'k2', { rect: box, entities: [ent('stone-furnace', 5, 5), ent('tree', 9, 9)], resources: [] }, clock(100));
  const v = run(seen('offshore-pump'), m, 110);
  assert.equal(v.status, 'not_done'); // seen gone
  assert.equal(run(seen('stone-furnace'), m, 110).status, 'done');
  // A look that does not cover the spot proves nothing; neither does one older than the sighting.
  const m2 = new Memory();
  m2.remember('placed', 'p', { name: 'offshore-pump', position: { x: 3, y: 4 } }, clock(10));
  m2.remember('around', 'far', { rect: { left_top: { x: 100, y: 100 }, right_bottom: { x: 140, y: 140 } }, entities: [], resources: [] }, clock(50));
  assert.equal(run(seen('offshore-pump'), m2, 60).status, 'done');
  // Taken back by the agent (a tool): forgotten.
  forgetEntity(m2, 'offshore-pump', { x: 3, y: 4 });
  assert.notEqual(run(seen('offshore-pump'), m2, 60).status, 'done');
});

test('existence of drills: ore and drop target do not age, a failing old look is still unknown', () => {
  const m = new Memory();
  m.remember('at', 'a', drillAt(0, { mining_target: { name: 'iron-ore', position: { x: 0, y: 0 } } }), clock(10));
  const c: Check = { kind: 'state', is: 'on_resource', entity: 'burner-mining-drill', resource: 'iron-ore', count: 1 };
  assert.equal(run(c, m, 10 + 100000).status, 'done');
  assert.equal(run({ ...c, resource: 'coal' }, m, 10 + 100000).status, 'unknown');
  assert.equal(run({ ...c, resource: 'coal' }, m, 10 + 100).status, 'not_done');
});

// ---------- rule 2: fuel by reckoning ----------

test('fuelHoldsUntil: burn rate from the game data (drill 150 kW, coal 4 MJ: 1600 ticks per coal)', () => {
  const h = drillAt(0, { fuel: coal(10) }) as any;
  assert.equal(fuelHoldsUntil(h, 1000, 1), 1000 + 9 * 1600);
  assert.equal(fuelHoldsUntil(h, 1000, 8), 1000 + 2 * 1600);
  assert.equal(fuelHoldsUntil(h, 1000, 11), undefined);
  assert.equal(fuelHoldsUntil({ ...h, name: 'wooden-chest' }, 1000, 1), undefined); // not a burner
  assert.equal(fuelHoldsUntil({ ...h, name: 'boiler' }, 0, 1), 1200); // 1.8 MW: 133 ticks per coal, 9 spare
  assert.equal(fuelHoldsUntil({ ...h, name: 'stone-furnace' }, 0, 1), 24000); // 90 kW: 44 s per coal, 9 spare
});

test('fuel: holds exactly until the reckoned limit, then unknown; the reason says by reckoning', () => {
  const m = new Memory();
  m.remember('at', 'a', drillAt(0, { fuel: coal(10) }), clock(0));
  assert.equal(run(fuelCheck(), m, 7200).status, 'done'); // fresh look
  let v = run(fuelCheck(), m, 7201); // past the window
  assert.equal(v.status, 'done');
  assert.match(v.reason, /1 by reckoning from a look 2 minutes ago/);
  assert.equal(run(fuelCheck(), m, 14400).status, 'done'); // 9 coal x 1600 ticks: exactly the limit
  v = run(fuelCheck(), m, 14401);
  assert.deepEqual([v.status, v.look], ['unknown', 'look_at']);
  assert.equal(run(fuelCheck(8), m, 3200).status, 'done'); // 8 or more: 2 coal may burn
  assert.equal(run(fuelCheck(8), m, 7201).status, 'unknown'); // 7201 > 3200
  assert.equal(run(fuelCheck(11), m, 100).status, 'not_done'); // a fresh look with too little
});

test('fuel: the reckoning stops at 15 game minutes however much fuel there was', () => {
  const m = new Memory();
  m.remember('at', 'f', { name: 'stone-furnace', type: 'furnace', position: { x: 0, y: 0 }, fuel: coal(200) }, clock(0));
  const c: Check = { kind: 'state', is: 'has_fuel', entity: 'stone-furnace', count: 1 };
  assert.equal(run(c, m, 54000).status, 'done');
  assert.equal(run(c, m, 54001).status, 'unknown');
});

test('fuel: a stale look with nothing in the slot, or one a tool marked stale, is not reckoned', () => {
  const m = new Memory();
  m.remember('at', 'a', drillAt(0, { status: 'no_fuel' }), clock(0));
  assert.equal(run(fuelCheck(), m, 100).status, 'not_done'); // seen with no fuel: not done at once, looked at again later
  assert.equal(run(fuelCheck(), m, 8000).status, 'unknown'); // it may have been fed since
  const m2 = new Memory();
  m2.remember('at', 'a', drillAt(0, { fuel: coal(10) }), clock(0));
  m2.invalidate('at', 'a'); // a tool changed something near it
  assert.equal(run(fuelCheck(), m2, 100).status, 'unknown');
});

test('fuel: two machines, one reckoned and one fresh, count together', () => {
  const m = new Memory();
  m.remember('at', 'a', drillAt(0, { fuel: coal(10) }), clock(0));
  m.remember('at', 'b', drillAt(50, { fuel: coal(3) }), clock(9000));
  const v = run(fuelCheck(undefined, 2), m, 9100);
  assert.equal(v.status, 'done');
  assert.match(v.reason, /2 of 2 burner-mining-drill with fuel \(1 by reckoning from a look 3 minutes ago\)/);
});

// ---------- rule 6: the final check keeps a margin of 2 fuel items ----------

test('final check: reckoned fuel needs 2 items to spare, else it asks for a look', () => {
  const m = new Memory();
  m.remember('at', 'a', drillAt(0, { fuel: coal(10) }), clock(0));
  assert.equal(run(fuelCheck(), m, 14400, false).status, 'done');
  assert.equal(run(fuelCheck(), m, 11200, true).status, 'done'); // 7 coal x 1600: 2 items still left over
  const v = run(fuelCheck(), m, 11201, true);
  assert.deepEqual([v.status, v.look], ['unknown', 'look_at']);
  assert.equal(run(fuelCheck(), m, 100, true).status, 'done'); // a fresh look needs no margin
  const m2 = new Memory();
  m2.remember('at', 'a', drillAt(0, { fuel: coal(2) }), clock(0));
  assert.equal(run(fuelCheck(), m2, 7201, true).status, 'unknown'); // 2 items: no room for a margin
});

// ---------- rule 4: research ----------

test('research: finished and started are never stale once seen', () => {
  const m = new Memory();
  m.remember('technologies', 'me', { current: { name: 'automation' }, queue: ['automation'], researched: ['steam-power'] }, clock(0));
  const started: Check = { kind: 'state', is: 'research', tech: 'automation', state: 'started' };
  const done: Check = { ...started, state: 'done' };
  assert.equal(run(started, m, 10 ** 7).status, 'done');
  assert.equal(run(done, m, 10 ** 7).status, 'unknown'); // not finished as far as the last look showed, which is old
  m.remember('technologies', 'me', { current: null, queue: [], researched: ['steam-power', 'automation'] }, clock(100));
  assert.equal(run(done, m, 100 + 10 ** 7).status, 'done');
  m.invalidate('technologies');
  assert.equal(run(done, m, 100 + 10 ** 7).status, 'done');
  assert.equal(latchOf(started), 'latched');
});

// ---------- rule 3: sustained status with machines far apart ----------

test('sustained working: four machines 80 tiles apart need two tours 2 minutes apart, not one short window', () => {
  const g: Goal = { id: 'w', title: 'w', kind: 'task', sustainMinutes: 2, check: { kind: 'state', is: 'working_count', entity: 'burner-mining-drill', count: 4 } };
  const c = charterOf([g]);
  const m = new Memory();
  const looks = new Map<string, LookSample[]>();
  const since = new Map<string, number>();
  const walk = 80 / 8.9 * 60; // ticks for one leg
  const tour = (start: number) => { for (let i = 0; i < 4; i++) m.remember('at', 'd' + i, drillAt(i * 80, { fuel: coal(10) }), clock(Math.round(start + i * (walk + 60)))); return Math.round(start + 3 * (walk + 60)); };
  const at = (tick: number) => evaluate(c, { memory: m, events: [], tick, since, looks }).get('w')!;
  const t1 = tour(0);
  assert.equal(at(t1).status, 'not_done'); // one tour shows them working, but not for 2 minutes
  const t2 = tour(7500); // 125 s after the first tour began
  const v = at(t2);
  assert.equal(v.status, 'done');
  assert.match(v.reason, /4 of 4 burner-mining-drill working through the 2 game minute window/);
});

// ---------- review fixes: a tool-marked static fact, a hover that finds nothing ----------

test('static: after a tool marked the look invalid (drill rotated, picked up) a positive output_into look reads unknown', () => {
  const m = new Memory();
  m.remember('at', 'a', drillAt(0, { drop_target: { name: 'stone-furnace' } }), clock(0));
  const check: Check = { kind: 'state', is: 'output_into', entity: 'burner-mining-drill', into: ['stone-furnace'], count: 1 };
  assert.equal(run(check, m, 10 ** 6).status, 'done');
  m.invalidate('at', 'a');
  const v = run(check, m, 10 ** 6);
  assert.deepEqual([v.status, v.look], ['unknown', 'look_at']);
});

test('a hover that finds nothing at a remembered drill drops it: placed and output_into goals stop counting it', async () => {
  let m = new Memory();
  m.remember('at', 'burner-mining-drill@0,0', drillAt(0, { drop_target: { name: 'stone-furnace' } }), clock(0));
  const out: Check = { kind: 'state', is: 'output_into', entity: 'burner-mining-drill', into: ['stone-furnace'], count: 1 };
  assert.equal(run(seen('burner-mining-drill'), m, 5).status, 'done');
  assert.equal(run(out, m, 5).status, 'done');
  const { hands, memory } = fakeHands({}, { at: async () => ({ ok: false, reason: 'nothing there' }) });
  for (const k of m.keys('at')) memory.remember('at', k, m.recall<any>('at', k, clock(0))!.value, clock(0));
  const m0 = m; m = memory; void m0;
  const r = await defaultTools().get('look_at')!.run(hands as any, { x: 0, y: 0, name: 'burner-mining-drill' });
  assert.equal(r.ok, false);
  assert.notEqual(run(seen('burner-mining-drill'), m, 6).status, 'done');
  assert.notEqual(run(out, m, 6).status, 'done');
});
