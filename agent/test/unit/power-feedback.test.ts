// Unit: what a machine without power is told (first field "power" of place, place_inserter and look_at; wait_until ends early).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Hovered } from '../../../rig/src/senses.ts';
import { blockerOf, electricState, powerLine, withPower, type PoleIo } from '../../src/power-feedback.ts';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const box = (x: number, y: number, h = 0.5) => ({ left_top: { x: x - h, y: y - h }, right_bottom: { x: x + h, y: y + h } });
const ent = (name: string, type: string, x: number, y: number, h = 0.5) => ({ name, type, position: { x, y }, box: box(x, y, h), direction: 0, minable: true, dist: 1 });
const ins = (electric: Hovered['electric'], over: Partial<Hovered> = {}): Hovered => ({ name: 'inserter', type: 'inserter', position: { x: 10.5, y: 0.5 }, status: 'no_power', electric, ...over });
const PRO = { 'small-electric-pole': { name: 'small-electric-pole', supplyArea: 2.5, wireReach: 7.5 }, 'steam-engine': undefined, inserter: { name: 'inserter', box: box(0, 0, 0.15) } } as any;
const io = (free = true, ...made: string[]): PoleIo => ({ protos: async () => PRO, free: async (_n, spots) => spots.map(() => free), feed: async () => ({ network: true, producers: Object.fromEntries(made.map((n) => [n, 1000])) }) });
const SCREEN = { left_top: { x: -20, y: -20 }, right_bottom: { x: 30, y: 20 } };
const around = (entities: any[]) => async () => ({ ok: true, value: { rect: SCREEN, entities, resources: [] }, tick: 1, ageTicks: 0, remembered: false });

test('the electric states come from the hovered machine alone: connection, status, energy buffer', () => {
  assert.equal(electricState(ins({ connected: false })), 'unconnected');
  assert.equal(electricState(ins({ connected: true, charge: 0.3 })), 'dry'); // connected, status no_power
  assert.equal(electricState(ins({ connected: true, charge: 0 }, { status: 'waiting_for_source_items' })), 'dry'); // empty buffer
  assert.equal(electricState(ins({ connected: true, charge: 0 }, { status: 'working' })), 'fine');
  assert.equal(electricState(ins({ connected: true, charge: 1 }, { status: 'working' })), 'fine');
  assert.equal(electricState(ins(undefined)), 'unknown'); // a chest, a furnace: nothing to say
});

test('not connected: the first line names the nearest pole, its distance, and a free spot within reach of both', async () => {
  const { hands } = fakeHands({}, { around: around([ent('small-electric-pole', 'electric-pole', 4.5, 0.5), ent('inserter', 'inserter', 10.5, 0.5, 0.5)]) });
  const line = await powerLine(hands as any, ins({ connected: false }), true, io());
  assert.match(line!, /^placed, but it has no power: it is outside every pole's supply area\. Nearest pole: small-electric-pole at 4\.5, 0\.5, 6 tiles away \(it supplies 2\.5 tiles around itself\)\. Place a small-electric-pole at about [\d.-]+, [\d.-]+ \(within 7\.5 tiles of that pole and within 2\.5 tiles of this machine\)\. Call fix_power on this machine\.$/);
});

test('not connected, no pole on screen: it says so and names the remembered engine', async () => {
  const f = fakeHands({}, { around: around([]) });
  f.memory.remember('placed', 'steam-engine@2,0', { name: 'steam-engine', position: { x: 2, y: 0 } }, { tick: 1, wall: 0 });
  const line = await powerLine(f.hands as any, ins({ connected: false }), true, io());
  assert.match(line!, /No pole is on screen\. The nearest one you remember: steam-engine at 2, 0, 8\.5 tiles away\./);
  const none = await powerLine(fakeHands({}, { around: around([]) }).hands as any, ins({ connected: false }), false, io());
  assert.match(none!, /^no power: .* No pole is on screen\. You remember no pole or engine\./);
});

test('not connected, no free spot: it says what to do instead of inventing one', async () => {
  const { hands } = fakeHands({}, { around: around([ent('small-electric-pole', 'electric-pole', 4.5, 0.5)]) });
  const line = await powerLine(hands as any, ins({ connected: false }), true, io(false));
  assert.match(line!, /No free tile on screen is both within 7\.5 tiles of it and within 2\.5 tiles of this machine: place poles in a chain/);
});

test('connected but nothing produces power: it says the network has no power and where the boiler is', async () => {
  const { hands } = fakeHands({ self: async () => ({ tick: 5000 }) }, { around: around([ent('boiler', 'boiler', 3.5, 6.5, 1.5)]) });
  const line = await powerLine(hands as any, ins({ connected: true, charge: 0 }), true, io());
  assert.equal(line, 'placed, but it has no power: it is connected, but the network has no power: check the boiler fuel at 3.5, 6.5 and the steam engine. Call fix_power on this machine.');
});

test(`the suggested pole spot is never in front of or behind an inserter on screen, nor a drill's output tile`, async () => {
  const spotFor = async (extra: any[]) => {
    const { hands } = fakeHands({}, { around: around([ent('small-electric-pole', 'electric-pole', 4.5, 0.5), ent('inserter', 'inserter', 10.5, 0.5, 0.5), ...extra]) });
    const m = /at about (-?[\d.]+), (-?[\d.]+)/.exec((await powerLine(hands as any, ins({ connected: false }), true, io()))!);
    return m ? `${m[1]},${m[2]}` : '';
  };
  const plain = await spotFor([]);
  assert.notEqual(plain, '');
  const [px, py] = plain.split(',').map(Number);
  // a drill whose output tile is the plain spot: facing east from the west of it
  const drill = { ...ent('electric-mining-drill', 'mining-drill', px - 2, py, 1.5), direction: 4 };
  assert.notEqual(await spotFor([drill]), plain);
  assert.notEqual(plain, '10.5,-0.5'); assert.notEqual(plain, '10.5,1.5');
  const other = { ...ent('inserter', 'inserter', px, py - 1, 0.5), direction: 0 }; // its tiles: px,py-2 and px,py
  assert.notEqual(await spotFor([other]), plain);
});

test('a powered machine gets no line, and nothing is said of a chest', async () => {
  const { hands } = fakeHands();
  assert.equal(await powerLine(hands as any, ins({ connected: true, charge: 1 }, { status: 'working' }), true, io()), undefined);
  assert.equal(await powerLine(hands as any, { name: 'iron-chest', type: 'container', position: { x: 1, y: 1 } }, true, io()), undefined);
});

test('the line is the first field after ok', () => {
  assert.deepEqual(Object.keys(withPower({ ok: true as const, entity: 1, direction: 'north' }, 'x')), ['ok', 'power', 'entity', 'direction']);
  assert.deepEqual(Object.keys(withPower({ ok: true as const, entity: 1 }, undefined)), ['ok', 'entity']);
});

test('place and look_at carry the line as their first field (a hover that fails leaves the result as it was)', async () => {
  const hov = ins({ connected: false });
  const f = fakeHands({ place: async () => ({ ok: true, entity: { name: 'inserter', position: { x: 10.5, y: 0.5 } } }), self: async () => ({ position: { x: 9, y: 0 }, reach: { build: 10, reach: 10, resource: 2.7 } }) },
    { at: async () => ({ ok: true, value: hov, tick: 1, ageTicks: 0, remembered: false }), around: around([]) });
  const placed = await defaultTools().get('place')!.run(f.hands as any, { item: 'inserter', x: 10.5, y: 0.5, carries: 'south' }) as any;
  assert.equal(placed.ok, true);
  assert.equal(Object.keys(placed)[1], 'power', JSON.stringify(Object.keys(placed)));
  assert.match(placed.power, /^placed, but it has no power: it is outside every pole's supply area/);
  const looked = await defaultTools().get('look_at')!.run(f.hands as any, { name: 'inserter', x: 10.5, y: 0.5 }) as any;
  assert.equal(Object.keys(looked)[1], 'power');
  assert.match(looked.power, /^no power: it is outside every pole's supply area/);
  const dead = fakeHands({ place: async () => ({ ok: true, entity: { name: 'inserter', position: { x: 10.5, y: 0.5 } } }), self: async () => ({ position: { x: 9, y: 0 }, reach: { build: 10, reach: 10, resource: 2.7 } }) }, { at: async () => { throw new Error('dead'); } });
  const quiet = await defaultTools().get('place')!.run(dead.hands as any, { item: 'inserter', x: 10.5, y: 0.5, carries: 'south' }) as any;
  assert.equal(quiet.ok, true);
  assert.equal(quiet.power, undefined);
});

test('blockers: the reason and the fix, from the hover', () => {
  assert.match(blockerOf(ins({ connected: false }), 'working')!.why, /not connected to an electric network/);
  assert.equal(blockerOf(ins({ connected: false }), 'working')!.electric, 'unconnected');
  assert.equal(blockerOf(ins({ connected: true, charge: 0 }), 'working')!.electric, 'dry');
  assert.equal(blockerOf(ins({ connected: true, charge: 0.9 }, { status: 'working' }), 'working'), undefined);
  assert.match(blockerOf(ins(undefined, { name: 'stone-furnace', status: 'no_fuel' }), 'working')!.why, /no fuel: put coal in it/);
  assert.equal(blockerOf(ins(undefined, { name: 'stone-furnace', status: 'no_fuel' }), 'working')!.soft, true); // a wait's own refuel step may fix it
  assert.equal(blockerOf(ins({ connected: false }), 'working')!.soft, undefined); // nothing a wait does connects a pole
  assert.match(blockerOf(ins(undefined, { name: 'assembling-machine-1', status: 'no_recipe' }), 'working')!.why, /no recipe set/);
  assert.match(blockerOf(ins(undefined, { name: 'assembling-machine-1', status: 'full_output' }), 'working')!.why, /full output/);
  assert.equal(blockerOf(ins(undefined, { name: 'stone-furnace', status: 'full_output' }), 'working'), undefined); // the filler takes plates out of furnaces
  assert.equal(blockerOf(ins({ connected: false }), 'no_power'), undefined); // waiting for that very status
});

const seeBoiler = (f: ReturnType<typeof fakeHands>, x: number, y: number, over: Partial<Hovered>, tick: number) =>
  f.memory.remember('at', `boiler@${x},${y}`, { name: 'boiler', type: 'boiler', position: { x, y }, ...over } as Hovered, { tick, wall: 0 });
const dryIns = () => ins({ connected: true, charge: 0 });

test('two boilers, one with no water: the dry one is named as the problem and the working one as the plant', async () => {
  const f = fakeHands({ self: async () => ({ tick: 5000 }) }, { around: around([ent('boiler', 'boiler', 31.5, 29, 1.5), ent('boiler', 'boiler', 25, 32.5, 1.5)]) });
  const now = (await f.hands.self()).tick;
  seeBoiler(f, 31.5, 29, { status: 'no_input_fluid', fuel: [{ name: 'coal', count: 5 }] }, now);
  seeBoiler(f, 25, 32.5, { status: 'no_fuel', fuel: [] }, now);
  const line = (await powerLine(f.hands as any, dryIns(), false, io()))!;
  assert.match(line, /the boiler at 31\.5, 29 has no water: it is not connected to the pump: it does nothing/);
  assert.match(line, /the plant's boiler is at 25, 32\.5 \(last seen no_fuel with 0 coal, 0 s ago\): check its fuel/);
  assert.doesNotMatch(line, /check the boiler fuel at 31\.5/);
});

test('the feeding boiler last seen working with coal: no "check the fuel", what is known instead', async () => {
  const f = fakeHands({ self: async () => ({ tick: 5000 }) }, { around: around([ent('boiler', 'boiler', 31.5, 29, 1.5), ent('boiler', 'boiler', 25, 32.5, 1.5)]) });
  const now = (await f.hands.self()).tick;
  seeBoiler(f, 31.5, 29, { status: 'no_input_fluid' }, now);
  seeBoiler(f, 25, 32.5, { status: 'working', fuel: [{ name: 'coal', count: 14 }] }, now - 2400);
  const line = (await powerLine(f.hands as any, dryIns(), false, io()))!;
  assert.match(line, /the boiler at 25, 32\.5 had 14 coal 40 s ago and was working: the machine may be outside the pole network or the engine is saturated/);
  assert.doesNotMatch(line, /check the boiler fuel/);
});

test('several boilers and no way to tell: each is named with its last status and age', async () => {
  const f = fakeHands({ self: async () => ({ tick: 5000 }) }, { around: around([ent('boiler', 'boiler', 1.5, 1, 1.5), ent('boiler', 'boiler', 9.5, 1, 1.5)]) });
  const now = (await f.hands.self()).tick;
  seeBoiler(f, 1.5, 1, { status: 'working', fuel: [{ name: 'coal', count: 3 }] }, now - 600);
  seeBoiler(f, 9.5, 1, { status: 'working', fuel: [{ name: 'coal', count: 4 }] }, now - 7200);
  const line = (await powerLine(f.hands as any, dryIns(), false, io()))!;
  assert.match(line, /you know 2 boilers and cannot tell which feeds the engine: 9\.5, 1 \(last seen working with 4 coal, 2 min ago\); 1\.5, 1 \(last seen working with 3 coal, 10 s ago\)/);
});

test('a boiler with no water and no other known: it says so and what to do', async () => {
  const f = fakeHands({ self: async () => ({ tick: 5000 }) }, { around: around([ent('boiler', 'boiler', 31.5, 29, 1.5)]) });
  seeBoiler(f, 31.5, 29, { status: 'no_input_fluid' }, (await f.hands.self()).tick);
  const line = (await powerLine(f.hands as any, dryIns(), false, io()))!;
  assert.match(line, /has no water: it is not connected to the pump: it does nothing; no other boiler is known/);
});

/** A pole whose supply square covers the inserter at 10.5, 0.5. */
const POLE_AT = ent('small-electric-pole', 'electric-pole', 10.5, 2.5);

test('the pole over the machine is clicked before its producers are read; no window or no such pole: unknown, nothing read', async () => {
  const run = async (screen: any[], window: unknown, held: string | null = null) => {
    const seen: string[] = [];
    const f = fakeHands({ self: async () => ({ tick: 5000, cursor: held ? { name: held, count: 1 } : null }), clearCursor: async () => { seen.push('clear'); return { ok: true }; } },
      { around: around(screen), power: async (p: any) => { seen.push(`window ${p.position.x},${p.position.y}`); return window; } });
    const reads: PoleIo = { ...io(), feed: async () => { seen.push('producers'); return { network: true, producers: { 'solar-panel': 1 } }; } };
    const line = (await powerLine(f.hands as any, ins({ connected: true, charge: 0 }), false, reads))!;
    return { seen, line };
  };
  const other = ent('small-electric-pole', 'electric-pole', 4.5, 0.5);
  const open = await run([other, POLE_AT], {});
  assert.deepEqual(open.seen, ['window 10.5,2.5', 'producers']);
  assert.match(open.line, /electricity window lists solar-panel/);
  assert.deepEqual((await run([POLE_AT], {}, 'inserter')).seen, ['clear', 'window 10.5,2.5', 'producers']);
  const shut = await run([POLE_AT], undefined);
  assert.deepEqual(shut.seen, ['window 10.5,2.5']);
  assert.doesNotMatch(shut.line, /window lists/);
  assert.deepEqual((await run([other], {})).seen, []);
});

test('the network is fed by something else than steam: it is named, no boiler is asked for, however near one is known', async () => {
  const self = async () => ({ tick: 5000 });
  const dark = ins({ connected: true, charge: 0 });
  const f = fakeHands({ self }, { around: around([POLE_AT]), power: async () => ({}) });
  f.hands.looks.memory.remember('at', 'boiler@10.5,6.5', { name: 'boiler', type: 'boiler', position: { x: 10.5, y: 6.5 }, status: 'no_fuel' }, { tick: 1, wall: 0 });
  const line = (await powerLine(f.hands as any, dark, false, io(true, 'solar-panel')))!;
  assert.match(line, /electricity window lists solar-panel and no steam engine: at night that takes charged accumulators, on this line or on one joined to it\. Call fix_power on this machine\.$/);
  assert.doesNotMatch(line, /boiler/);
});

test('the network is fed by steam: the boiler is named, a panel beside and the boiler 400 tiles off change nothing; nothing ever made says the same', async () => {
  const self = async () => ({ tick: 5000 });
  const dark = ins({ connected: true, charge: 0 });
  const line = async (...made: string[]) => {
    const f = fakeHands({ self }, { around: around([ent('solar-panel', 'solar-panel', 14.5, 0.5, 1.5), POLE_AT]), power: async () => ({}) });
    f.hands.looks.memory.remember('at', 'boiler@10.5,400.5', { name: 'boiler', type: 'boiler', position: { x: 10.5, y: 400.5 }, status: 'no_fuel' }, { tick: 1, wall: 0 });
    return (await powerLine(f.hands as any, dark, false, io(true, ...made)))!;
  };
  assert.match(await line('steam-engine', 'solar-panel'), /boiler is at 10\.5, 400\.5/);
  assert.match(await line(), /boiler is at 10\.5, 400\.5/);
  const none = await powerLine(fakeHands({ self }, { around: around([]) }).hands as any, dark, false, io());
  assert.match(none!, /no source of power is on screen or remembered\. Call fix_power on this machine\.$/);
});
