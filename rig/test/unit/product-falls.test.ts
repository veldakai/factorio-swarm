// Unit: a product that falls while its machines wait, and the way up the recipes to the step that is short.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isWanted, judgeMakers, productFall, PRODUCT_LEAST, whyFell, type Maker } from '../../src/product-falls.ts';
import type { Digger, Gate } from '../../src/ore-falls.ts';

const n = (count: number, v: number) => Array.from({ length: count }, () => v);
const hour = (l: number[]) => [...l, ...n(60 - l.length, l.at(-1)!)].slice(0, 60);
/** Vulcanus, minute by minute, the newest first, from the save of 2026-12-25 07:56. The plastic plant lost its coal some 11 minutes before it. */
const MADE: Record<string, number[]> = Object.fromEntries(Object.entries({
  'advanced-circuit': '6 0 6 0 3 2 0 0 0 0 0 0 16 5 11 6 8 12 10 11 5 12 9 12 10 15 6 18 11 4 16 10 11 15 9 11 12 11 3 4 4 5 5 5 12 12 16 12 12 12 12 12 13 12 12 11 9 9 8 8',
  'processing-unit': '3 0 3 1 1 1 0 0 0 0 0 3 6 4 3 5 4 5 6 4 5 4 6 5 6 5 7 6 5 5 7 5 6 5 6 6 6 3 2 2 2 2 3 3 6 6 6 6 5 7 6 6 6 6 6 5 5 4 4 4',
  'low-density-structure': '3 0 3 0 3 2 0 0 0 0 0 0 9 1 9 2 6 7 5 7 3 8 4 9 3 11 1 12 8 3 9 7 5 10 5 7 6 8 1 3 3 2 3 4 6 8 6 7 8 7 6 8 7 8 7 6 6 6 5 4',
  'plastic-bar': '70 86 60 94 80 72 60 60 60 60 60 94 22 86 58 26 80 42 34 102 36 60 36 86 40 88 60 60 96 56 86 158 24 94 66 80 36 104 34 22 20 28 28 30 40 74 72 70 68 72 74 72 74 74 72 68 64 52 56 50',
}).map(([k, v]) => [k, v.split(' ').map(Number)]));
/** ago minutes before the save. */
const at = (good: string, ago: number) => productFall(good, hour(MADE[good]!.slice(ago)));

test('60 to 30 a minute is a fall, at 60 % of the best 10 minutes exactly and not above; so is a decline to 40 % over an hour', () => {
  assert.deepEqual(productFall('x', hour([...n(10, 30), 60])), { good: 'x', now: 30, before: 60, minutes: 10, usedMinutes: 0 });
  assert.ok(productFall('x', hour([...n(10, 36), 60])));
  assert.equal(productFall('x', hour([...n(10, 37), 60])), undefined);
  const slow = Array.from({ length: 60 }, (_, i) => 40 + i); // 40 now, 99 an hour ago
  assert.deepEqual(productFall('x', slow), { good: 'x', now: 45, before: 95, minutes: 50, usedMinutes: 0 });
});

test('the recorded hour: red circuits and light structures fell when their plastic plant stood', () => {
  for (const good of ['advanced-circuit', 'low-density-structure']) assert.ok(at(good, 0), good);
  assert.ok(at('advanced-circuit', 5));
  assert.equal(at('advanced-circuit', 14), undefined);
});

test('no fall: a trickle, pieces now and then, a machine that has just started, nothing at all, too short a graph', () => {
  assert.equal(productFall('x', hour([...n(10, 0), PRODUCT_LEAST - 0.1])), undefined);
  assert.ok(productFall('x', hour([...n(10, 0), PRODUCT_LEAST])));
  assert.equal(productFall('x', hour(Array.from({ length: 60 }, (_, i) => (i % 5 ? 0 : 15)))), undefined);
  assert.equal(productFall('x', [...n(5, 20), ...n(55, 0)]), undefined);
  assert.equal(productFall('x', n(60, 0)), undefined);
  assert.equal(productFall('x', [...n(10, 0), ...n(9, 60)]), undefined);
});

const maker = (x: number, status: string, lacks: string[] = [], y = 0): Maker => ({ name: 'assembling-machine-2', x, y, status, lacks });
test('how machines stand: waiting, full although they lack too, no fuel, no power, one that lives from hand to mouth', () => {
  const s = (...r: Maker[][]) => { const l = judgeMakers(r)!; return [l.state, l.count, l.of, ...l.lacks]; };
  assert.deepEqual(s([maker(0, 'item_ingredient_shortage', ['plastic-bar']), maker(3, 'item_ingredient_shortage', ['copper-cable', 'plastic-bar']), maker(6, 'working')]), ['input', 2, 3, 'plastic-bar', 'copper-cable']);
  assert.deepEqual(s([maker(0, 'full_output', ['copper-plate']), maker(3, 'item_ingredient_shortage', ['copper-plate'])]), ['full', 1, 2]);
  assert.deepEqual(s([maker(0, 'item_ingredient_shortage', ['coal']), ...n(9, 0).map((_, i) => maker(3 + i, 'working'))]), ['working', 10, 10], 'one of ten that waits a moment');
  assert.deepEqual(s([maker(0, 'no_fuel'), maker(3, 'no_fuel'), maker(6, 'full_output')]), ['fuel', 2, 3]);
  assert.deepEqual(s([maker(0, 'no_power'), maker(3, 'no_power')]), ['power', 2, 2]);
  const short = maker(0, 'working', ['coal']);
  assert.deepEqual(s([short]), ['working', 1, 1]);
  assert.deepEqual(s([short], [short], [short]), ['input', 1, 1, 'coal']);
  assert.deepEqual(s([short], [maker(0, 'working')], [short]), ['working', 1, 1]);
  assert.equal(judgeMakers([[]]), undefined);
});

/** A planet by hand: who makes what, the drills, and which makers and drills a machine's belts lead to. Who lacks a good uses it. */
function planet(makers: Record<string, (Maker & { feeds?: true })[]>, diggers: Digger[] = [], fuel: object = {}) {
  const log: string[] = [];
  const h = { name: 'a1', closeMap: async () => { log.push('close'); }, looks: { map: async (box: any) => { log.push('map'); return { ok: true, value: { rect: box } }; } },
    bridge: { raw: async (r: { code: string }) => {
      const a = JSON.parse(/\[==\[(.*?)\]==\]/.exec(r.code)![1]!), inside = (d: { x: number }) => !a.box || (d.x >= a.box.left_top.x && d.x <= a.box.right_bottom.x);
      if (r.code.includes('local STANDS')) return { ok: true, result: JSON.stringify(fuel) };
      if (!r.code.includes('makers = out')) return { ok: true, result: JSON.stringify({ diggers: diggers.filter(inside).map(({ status, ...d }) => ({ ...d, ...(a.box ? { status } : {}) })) }) };
      const all: (Maker & { feeds?: true })[] = a.users ? Object.entries(makers).flatMap(([uses, l]) => l.filter((m) => m.lacks?.includes(a.good)).map((m) => ({ ...m, uses, lacks: [a.good] }))) : makers[a.good] ?? [];
      return { ok: true, result: JSON.stringify({ makers: all.filter(inside).map(({ status, lacks, feeds, ...m }) => ({ ...m, ...(feeds && a.user ? { feeds } : {}), ...(a.box ? { status, lacks: lacks?.length ? lacks : {} } : {}) })) }) };
    } } };
  return { h: h as never, log, maps: () => log.filter((l) => l === 'map').length };
}
const waits = (x: number, ...lacks: string[]) => maker(x, 'item_ingredient_shortage', lacks), now = async () => {};
const why = async (h: never, good: string, steps = new Map(), gate?: Gate) => { const w = await whyFell(h, good, steps, undefined, gate, now); return w && { goods: w.chain.map((s) => s.good), end: w.chain.at(-1)!, ...(w.missing ? { missing: w.missing } : {}), ...(w.from ? { from: w.from } : {}) }; };
const DRY: Digger[] = [...n(8, 0).map((_, i): Digger => ({ name: 'electric-mining-drill', x: -300 + 3 * i, y: 0, status: 'no_minable_resources' })), ...n(4, 0).map((_, i): Digger => ({ name: 'electric-mining-drill', x: -276 + 3 * i, y: 0, ore: 'good', status: 'working' }))];
const BASE = { 'advanced-circuit': [waits(0, 'plastic-bar')], 'plastic-bar': [maker(20, 'fluid_ingredient_shortage', ['petroleum-gas']), { ...waits(90, 'coal'), feeds: true as const }], 'processing-unit': [waits(4, 'advanced-circuit')], 'rocket-part': [waits(8, 'processing-unit')] };

test('blue circuits stand for want of red ones, those lack plastic, the plant whose belt leads there lacks coal, 8 of 12 drills of its field are seen without ore', async () => {
  const { h, log, maps } = planet(BASE, DRY), steps = new Map();
  const w = (await why(h, 'advanced-circuit', steps))!;
  assert.deepEqual(w.goods, ['processing-unit', 'advanced-circuit', 'plastic-bar', 'coal']);
  assert.deepEqual([w.end.field!.state, w.end.field!.count, w.end.field!.of], ['dry', 8, 12]);
  assert.equal(steps.get('plastic-bar').makers.at.x, 90, 'not the nearer one, which feeds others');
  assert.equal(log.at(-1), 'close');
  const before = maps();
  assert.deepEqual((await why(h, 'processing-unit', steps))!.goods, ['rocket-part', 'processing-unit', 'advanced-circuit', 'plastic-bar', 'coal']);
  assert.equal(maps(), before + 2, 'what was looked at a moment ago is not looked at again');
});

test('a walk that is stopped after two looks closes the map and goes on from there to the same end', async () => {
  const whole = planet(BASE, DRY), want = await why(whole.h, 'advanced-circuit'), { h, log, maps } = planet(BASE, DRY), steps = new Map(), seen = new Map<string, unknown>();
  let got: unknown, rounds = 0;
  while (got === undefined && rounds++ < 10) {
    let looks = 0;
    const gate: Gate = async <T>(what: string, look: () => Promise<T>) => { if (!seen.has(what)) { if (looks++ >= 2) throw new Error('later'); seen.set(what, await look()); } return seen.get(what) as T; };
    const before = maps();
    got = await why(h, 'advanced-circuit', steps, gate).catch(() => undefined);
    assert.ok(maps() - before <= 2);
    assert.equal(log.at(-1), 'close');
  }
  assert.deepEqual(got, want);
  assert.deepEqual([rounds, maps()], [Math.ceil(whole.maps() / 2), whole.maps()], 'and no look twice');
});

test('nobody lacks it: no fall, whatever its own machines wait for; a user that works from hand to mouth lacks nothing', async () => {
  const idle = planet({ x: [waits(0, 'y')] });
  assert.equal(await why(idle.h, 'x'), undefined);
  assert.equal(idle.log.at(-1), 'close');
  assert.equal(await why(planet({}).h, 'x'), undefined);
  assert.equal(await isWanted(planet({ z: [maker(0, 'working', ['x'])] }).h, 'x', undefined, now), false);
  assert.equal(await isWanted(planet({ z: [waits(0, 'x')] }).h, 'x', undefined, now), true);
});

test('an input that is there and does not arrive; one that nothing makes; a circle of recipes', async () => {
  const there = (await why(planet({ z: [waits(-9, 'x')], x: [waits(0, 'y')], y: [maker(50, 'full_output')] }).h, 'x'))!;
  assert.deepEqual([there.goods, there.missing, there.from], [['z', 'x'], 'y', { x: 50, y: 0, full: true }]);
  const bare = (await why(planet({ z: [waits(-9, 'x')], x: [waits(0, 'y')] }).h, 'x'))!;
  assert.deepEqual([bare.goods, bare.end], [['z', 'x', 'y'], { good: 'y' }]);
  assert.equal((await why(planet({ x: [waits(0, 'y')], y: [waits(5, 'x')] }).h, 'x'))!.goods[0], 'y');
});

test('machines at the end of the walk that have no fuel: the walk says what keeps it from them', async () => {
  const cold = (x: number) => ({ ...maker(x, 'no_fuel'), name: 'steel-furnace' });
  const base = { z: [waits(-9, 'iron-plate')], 'iron-plate': [cold(0), cold(3)] };
  const walk = (fuel?: object) => whyFell(planet(base, [], fuel).h, 'iron-plate', new Map(), undefined, undefined, now);
  assert.equal((await walk({ k: 'belt', x: -72.5, y: 97.5 }))!.fuel, 'Fuel: none on the belt, which starts at -72.5, 97.5 with nothing putting on it.');
  assert.equal((await walk())!.fuel, undefined, 'fuelled by hand');
});

test('of several groups that feed nobody known the nearest that is short counts, and the fall itself is judged over all its machines', async () => {
  const w = (await why(planet({ u: [waits(-9, 'x')], x: [waits(0, 'y')], y: [maker(60, 'working'), waits(160, 'z')] }).h, 'x'))!;
  assert.deepEqual(w.goods, ['u', 'x', 'y', 'z']);
});
