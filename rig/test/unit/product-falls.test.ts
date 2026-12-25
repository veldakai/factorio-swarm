// Unit: a product that falls while its machines wait, and the way up the recipes to the step that is short.
import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeMakers, productFall, whyFell, type Maker } from '../../src/product-falls.ts';
import type { Digger } from '../../src/ore-falls.ts';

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

test('the recorded case: red circuits and light structures are told 2 minutes after the last one was made, and nothing in the 24 minutes before', () => {
  for (const good of ['advanced-circuit', 'low-density-structure']) {
    const first = Math.max(...Array.from({ length: 35 }, (_, ago) => (at(good, ago) ? ago : -1)));
    assert.equal(first, 10, good); // 12 minutes before the save the last whole minute with some, 11 and 10 the first without
  }
  assert.deepEqual(at('advanced-circuit', 10), { good: 'advanced-circuit', now: 5, before: 10, minutes: 2, usedMinutes: 0 });
  assert.equal(at('advanced-circuit', 8)!.now, 0);
  for (let ago = 0; ago < 35; ago++) assert.equal(at('plastic-bar', ago), undefined, 'the sum of the planet hides which plant stands');
});

test('no fall: a trickle, pieces now and then, a machine that ran for 10 minutes, nothing at all, a quarter exactly', () => {
  assert.equal(productFall('x', hour([...n(5, 0), 1])), undefined);
  assert.equal(productFall('x', hour(Array.from({ length: 60 }, (_, i) => (i % 5 ? 0 : 3)))), undefined);
  assert.equal(productFall('x', [...n(5, 0), ...n(10, 20), ...n(45, 0)]), undefined);
  assert.equal(productFall('x', n(60, 0)), undefined);
  assert.equal(productFall('x', hour([0, 4])), undefined, 'one minute without');
  assert.ok(productFall('x', hour([0, 0, 0, 4])));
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

/** A planet by hand: who makes what, the drills, and which makers and drills a machine's belts lead to. */
function planet(makers: Record<string, (Maker & { feeds?: true })[]>, diggers: Digger[] = []) {
  const log: string[] = [];
  const h = { name: 'a1', closeMap: async () => { log.push('close'); }, looks: { map: async (box: any) => { log.push('map'); return { ok: true, value: { rect: box } }; } },
    bridge: { raw: async (r: { code: string }) => {
      const a = JSON.parse(/\[==\[(.*?)\]==\]/.exec(r.code)![1]!), inside = (d: { x: number }) => !a.box || (d.x >= a.box.left_top.x && d.x <= a.box.right_bottom.x);
      if (r.code.includes('makers = out')) { log.push(`${a.good}${a.box ? ' on the map' : ''}`); return { ok: true, result: JSON.stringify({ makers: (makers[a.good] ?? []).filter(inside).map(({ status, lacks, feeds, ...m }) => ({ ...m, ...(feeds && a.user ? { feeds } : {}), ...(a.box ? { status, lacks: lacks?.length ? lacks : {} } : {}) })) }) }; }
      return { ok: true, result: JSON.stringify({ diggers: diggers.filter(inside) }) };
    } } };
  return { h: h as never, log };
}
const waits = (x: number, ...lacks: string[]) => maker(x, 'item_ingredient_shortage', lacks);
const why = async (h: never, good: string, steps = new Map()) => { const w = await whyFell(h, good, steps, undefined, async () => {}); return w && { goods: w.chain.map((s) => s.good), end: w.chain.at(-1)!, ...(w.missing ? { missing: w.missing } : {}), ...(w.from ? { from: w.from } : {}) }; };
const DRY: Digger[] = [...n(8, 0).map((_, i): Digger => ({ name: 'electric-mining-drill', x: -300 + 3 * i, y: 0 })), ...n(4, 0).map((_, i): Digger => ({ name: 'electric-mining-drill', x: -276 + 3 * i, y: 0, ore: 'good' }))];

test('red circuits lack plastic, the plant whose belt leads there lacks coal, 8 of 12 drills of its field have no ore on the map', async () => {
  const { h, log } = planet({ 'advanced-circuit': [waits(0, 'plastic-bar')], 'plastic-bar': [maker(20, 'fluid_ingredient_shortage', ['petroleum-gas']), { ...waits(90, 'coal'), feeds: true }], 'processing-unit': [waits(4, 'advanced-circuit')] }, DRY), steps = new Map();
  const w = (await why(h, 'advanced-circuit', steps))!;
  assert.deepEqual(w.goods, ['advanced-circuit', 'plastic-bar', 'coal']);
  assert.deepEqual([w.end.field!.state, w.end.field!.count, w.end.field!.of, w.end.field!.map], ['dry', 8, 12, true]);
  assert.equal(steps.get('plastic-bar').makers.at.x, 90, 'not the nearer one, which feeds others');
  assert.equal(log.at(-1), 'close');
  const maps = log.filter((l) => l === 'map').length;
  assert.deepEqual((await why(h, 'processing-unit', steps))!.goods, ['processing-unit', 'advanced-circuit', 'plastic-bar', 'coal']);
  assert.equal(log.filter((l) => l === 'map').length, maps + 1, 'what was looked at a moment ago is not looked at again');
});

test('full machines are no fall; no machine in sight neither, and the map is closed each time', async () => {
  const full = planet({ x: [maker(0, 'full_output', ['y']), maker(3, 'full_output')] });
  assert.equal(await why(full.h, 'x'), undefined);
  assert.equal(full.log.at(-1), 'close');
  assert.equal(await why(planet({}).h, 'x'), undefined);
});

test('an input that is there and does not arrive; one that nothing makes; a circle of recipes', async () => {
  const there = (await why(planet({ x: [waits(0, 'y')], y: [maker(50, 'full_output')] }).h, 'x'))!;
  assert.deepEqual([there.goods, there.missing, there.from], [['x'], 'y', { x: 50, y: 0 }]);
  const bare = (await why(planet({ x: [waits(0, 'y')] }).h, 'x'))!;
  assert.deepEqual([bare.goods, bare.end], [['x', 'y'], { good: 'y' }]);
  assert.deepEqual((await why(planet({ x: [waits(0, 'y')], y: [waits(5, 'x')] }).h, 'x'))!.goods, ['x']);
});

test('of several groups that feed nobody known the nearest that is short counts, and the fall itself is judged over all its machines', async () => {
  const w = (await why(planet({ x: [waits(0, 'y')], y: [maker(60, 'working'), waits(160, 'z')] }).h, 'x'))!;
  assert.deepEqual(w.goods, ['x', 'y', 'z']);
  assert.equal(await why(planet({ x: [waits(0, 'y'), ...n(5, 0).map((_, i) => maker(100 + 3 * i, 'full_output'))] }).h, 'x'), undefined);
});
