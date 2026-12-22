// Unit: the refuel_round and craft refusals say the next step from what the agent already remembers (no new look).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const at = (tick: number) => ({ tick, wall: 0 });
const refuel = (h: any, i: Record<string, unknown> = { target: 20, reserve: 10, machines: [] }) => defaultTools().get('refuel_round')!.run(h, i) as Promise<any>;
const withBoiler = (m: any) => m.remember('placed', 'boiler@3,4', { name: 'boiler', position: { x: 3, y: 4 } }, at(0));
const chest = (m: any, name: string, x: number, y: number, coal: number, tick: number) =>
  m.remember('at', `${name}@${x},${y}`, { name, type: 'container', position: { x, y }, contents: coal ? [{ name: 'coal', count: coal }] : [] }, at(tick));

test('refuel: a remembered chest holding coal is named with position, count and the age of the look', async () => {
  const { hands, memory } = fakeHands({}, {});
  withBoiler(memory);
  chest(memory, 'iron-chest', -17.5, -56.5, 40, -6000 + 1); // 100 s before the fake self tick (1)
  memory.remember('map', 'k', { patches: [{ resource: 'coal', centroid: { x: 50, y: 50 } }] }, at(0));
  const r = await refuel(hands);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'you carry 0 coal (10 stay as reserve): take coal from iron-chest at -17.5, -56.5 (holds 40, looked 100 s ago): take_from, then refuel_round again');
  assert.ok(r.reason.length < 240);
});

test('refuel: a chest a coal drill fills, never looked at, is named as such', async () => {
  const { hands, memory } = fakeHands({}, {});
  withBoiler(memory);
  memory.remember('at', 'drill', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 9, y: 9 }, mining_target: { name: 'coal' }, drop_target: { name: 'wooden-chest', position: { x: 10, y: 9 } }, fuel: [{ name: 'coal', count: 9 }] }, at(0));
  const r = await refuel(hands);
  assert.equal(r.reason, 'you carry 0 coal (10 stay as reserve): take coal from wooden-chest at 10, 9 (a coal drill fills it, never looked at): take_from, then refuel_round again');
});

const drillChest = (m: any, tick: number, d: Record<string, unknown> = {}) => {
  m.remember('at', 'wooden-chest@10,9', { name: 'wooden-chest', type: 'container', position: { x: 10, y: 9 }, contents: [] }, at(tick));
  m.remember('at', 'drill', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 9, y: 9 }, status: 'working', mining_target: { name: 'coal' }, drop_target: { name: 'wooden-chest', position: { x: 10, y: 9 } }, fuel: [{ name: 'coal', count: 20 }], ...d }, at(tick));
};

test('refuel: a chest a coal drill fills, seen empty 300 s ago, is named with the words of an estimate', async () => {
  const { hands, memory } = fakeHands({}, {});
  withBoiler(memory);
  drillChest(memory, 1 - 18000);
  const r = await refuel(hands);
  assert.equal(r.reason, 'you carry 0 coal (10 stay as reserve): take coal from the chest at 10, 9 that your coal drill fills, probably about 37 by now (empty 300 s ago): take_from, then refuel_round again');
  assert.ok(r.reason.length < 240);
});

test('refuel: the chest was seen empty 20 s ago: not named as a source, the patch is', async () => {
  const { hands, memory } = fakeHands({}, {});
  withBoiler(memory);
  drillChest(memory, 1 - 1200);
  memory.remember('map', 'k', { patches: [{ resource: 'coal', centroid: { x: 40, y: 20 } }] }, at(0));
  assert.match((await refuel(hands)).reason, /on the coal at 40, 20/);
});

test('refuel: the coal drill seen with no fuel and the chest empty: the message says to fuel the coal drill first', async () => {
  const { hands, memory } = fakeHands({}, {});
  withBoiler(memory);
  drillChest(memory, 1 - 18000, { status: 'no_fuel', fuel: [] });
  memory.remember('map', 'k', { patches: [{ resource: 'coal', centroid: { x: 40, y: 20 } }] }, at(0));
  const r = await refuel(hands);
  assert.match(r.reason, /has no fuel, so it stays empty: gather a little coal by hand and fuel the coal drill first/);
  assert.ok(r.reason.length < 240, String(r.reason.length));
});

test('refuel: no chest but a known coal patch says where to mine by hand and how much', async () => {
  const { hands, memory } = fakeHands({}, {});
  withBoiler(memory);
  memory.remember('map', 'k', { patches: [{ resource: 'coal', centroid: { x: 40.25, y: 20 } }, { resource: 'iron-ore', centroid: { x: 2, y: 2 } }] }, at(0));
  const r = await refuel(hands);
  assert.equal(r.reason, 'you carry 0 coal (10 stay as reserve): build a self-feeding pair (2 burner drills facing each other) on the coal at 40.3, 20, 43 tiles away, and take coal from it. To start it, or with no drill yet: gather coal 30');
  assert.ok(r.reason.length < 240);
});

test('refuel: neither chest nor patch says to look at the map', async () => {
  const { hands, memory } = fakeHands({}, {});
  withBoiler(memory);
  const r = await refuel(hands);
  assert.equal(r.reason, 'you carry 0 coal (10 stay as reserve): no coal source known: look around for coal (the map)');
});

test('refuel: machines [] and nothing known to be low says nothing to do', async () => {
  const { hands, memory } = fakeHands({}, {});
  memory.remember('at', 'f', { name: 'stone-furnace', type: 'furnace', position: { x: 5, y: 5 }, fuel: [{ name: 'coal', count: 20 }] }, at(0));
  memory.remember('map', 'k', { patches: [{ resource: 'coal', centroid: { x: 40, y: 20 } }] }, at(0));
  const r = await refuel(hands);
  assert.equal(r.reason, 'no machine known to be low: nothing to do');
});

test('refuel: a named machine is still helped when it is known to be fuelled (the agent asked for it)', async () => {
  const { hands, memory } = fakeHands({}, {});
  memory.remember('at', 'f', { name: 'stone-furnace', type: 'furnace', position: { x: 5, y: 5 }, fuel: [{ name: 'coal', count: 20 }] }, at(0));
  const r = await refuel(hands, { target: 20, reserve: 10, machines: ['stone-furnace@5,5'] });
  assert.match(r.reason, /no coal source known: look around for coal \(the map\)$/);
});

// ---------- craft of a locked recipe ----------
const LOCKED = { ok: false, reason: 'recipe not researched', why: 'electric-mining-drill is not available yet: it needs the technology electric-mining-drill researched', fix: 'research electric-mining-drill first' };
const WHY = 'electric-mining-drill is not available yet: it needs the technology electric-mining-drill researched';
const craft = (h: any) => defaultTools().get('craft')!.run(h, { recipe: 'electric-mining-drill' }) as Promise<any>;
const view = (over: object) => ({ current: null, queue: [], available: [], by_action: [], researched: [], ...over });

test('craft locked: technology not started says how to start it and what it costs', async () => {
  const { hands, memory } = fakeHands({ craft: async () => LOCKED }, {});
  memory.remember('technologies', 'me', view({ available: [{ name: 'electric-mining-drill', units: 25, seconds: 15, packs: { 'automation-science-pack': 1 }, progress: 0 }] }), at(0));
  assert.equal((await craft(hands)).reason, `${WHY}; start it: start_research electric-mining-drill; it needs 25 red packs and a working lab`);
});

test('craft locked: technology running says percent and age, and not to retry', async () => {
  const { hands, memory } = fakeHands({ craft: async () => LOCKED }, {});
  memory.remember('research', 'me', { name: 'electric-mining-drill', progress: 0.4 }, at(1 - 1800)); // 30 s old
  assert.equal((await craft(hands)).reason, `${WHY}; research electric-mining-drill is running: 40 percent when last seen 30 s ago: wait for it or do something else; do not retry the craft before it finishes`);
});

test('craft locked: running known only from the research screen view', async () => {
  const { hands, memory } = fakeHands({ craft: async () => LOCKED }, {});
  memory.remember('technologies', 'me', view({ current: { name: 'electric-mining-drill', progress: 0.05 }, queue: ['electric-mining-drill'] }), at(1 - 600));
  assert.match((await craft(hands)).reason, /research electric-mining-drill is running: 5 percent when last seen 10 s ago: wait for it/);
});

test('craft locked: nothing known says to open the research screen and names the tool', async () => {
  const { hands } = fakeHands({ craft: async () => LOCKED }, {});
  assert.equal((await craft(hands)).reason, `${WHY}; research electric-mining-drill: state not known: open the research screen to see (look_technologies)`);
});

test('craft locked: the second identical refusal within 5 minutes is the short line, after 5 minutes the long one again', async () => {
  const { hands } = fakeHands({ craft: async () => LOCKED }, {});
  let t = 1_000_000;
  const d = mock.method(Date, 'now', () => t);
  try {
    assert.match((await craft(hands)).reason, /state not known/);
    t += 299_999;
    assert.equal((await craft(hands)).reason, 'still locked: electric-mining-drill not finished');
    t += 299_999; // 5 minutes after the first, but only 4:59.999 after the second: the window slides with each refusal
    assert.equal((await craft(hands)).reason, 'still locked: electric-mining-drill not finished');
    t += 300_000; // exactly 5 minutes after the last refusal: long again
    assert.match((await craft(hands)).reason, /state not known/);
  } finally { d.mock.restore(); }
});

test('craft locked: another agent (other hands) gets the long text', async () => {
  const a = fakeHands({ craft: async () => LOCKED }, {}), b = fakeHands({ craft: async () => LOCKED }, {});
  await craft(a.hands);
  assert.match((await craft(b.hands)).reason, /state not known/);
});

test('craft locked: a recipe no technology unlocks keeps the plain sentence', async () => {
  const { hands } = fakeHands({ craft: async () => ({ ok: false, reason: 'recipe not researched', why: 'x is not available yet: no technology unlocks it', fix: 'craft something else' }) }, {});
  assert.equal((await craft(hands)).reason, 'x is not available yet: no technology unlocks it');
});
