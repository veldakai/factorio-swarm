// Unit: a raw good that runs dry, from the graph of the production window and what the map shows of its field.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fallOf, fallsOf, fieldFalls, fieldSaid, fieldsFor, judgeField, lookAtFields, STEADY_MINUTES, type Digger, type Mine } from '../../src/ore-falls.ts';
import type { Flow } from '../../src/production.ts';
import { Memory } from '../../src/memory.ts';

const series = (s: string) => s.split(' ').map(Number);
/** From saves of the game of 2026-12-25, minute by minute, the newest first. */
const COAL_VULCANUS: Flow = { made: series('230 144 144 196 324 324 330 360 360 360 360 360 360 360 379 396 428 623 642 642 453 396 396 396 396 540 756 756 736 506 427 396 396 396 396 396 396 396 396 396 396 396 396 396 382 348 323 326 302 307 330 332 324 325 326 329 319 332 327 332'), used: series('283 164 241 314 311 328 367 368 339 341 343 369 362 402 460 410 490 616 706 741 500 396 432 355 401 401 389 390 400 401 394 394 397 408 427 408 396 408 412 420 429 431 409 417 395 370 318 336 325 261 338 326 345 326 315 338 315 327 319 348') };
const COPPER_NAUVIS: Flow = { made: series('19 19 18 19 19 19 19 18 20 18 18 19 19 19 19 22 25 72 150 172 202 207 207 211 204 214 230 238 239 251 272 235 255 278 279 278 281 275 254 270 287 283 291 299 289 273 268 281 268 258 256 252 217 157 105 58 15 0 13 38'), used: series('19 18 19 19 19 18 19 19 19 18 19 19 19 18 19 23 22 36 98 143 202 206 207 205 207 212 231 232 239 242 245 243 247 268 272 271 287 299 285 240 266 274 284 288 284 276 285 278 280 284 267 277 274 196 123 62 15 0 14 38') };
const STONE_VULCANUS: Flow = { made: series('205 230 225 175 235 235 195 240 205 220 200 260 180 265 215 270 240 200 220 270 180 265 230 255 195 265 190 175 190 215 150 195 195 250 215 240 265 320 430 245 210 235 260 225 240 195 215 220 210 240 165 235 205 215 215 210 285 165 235 205'), used: series('0 0 0 0 10 36 38 38 38 36 4 0 0 0 0 0 0 0 14 26 0 18 38 36 38 38 32 0 0 0 0 0 0 0 0 32 76 112 112 110 124 56 38 38 38 36 4 0 0 0 0 0 0 0 0 0 0 10 38 38') };

const n = (count: number, v: number) => Array.from({ length: count }, () => v);
/** An hour: the first numbers are the newest. */
const hour = (...parts: number[][]) => { const l = parts.flat(); return [...l, ...n(60 - l.length, l.at(-1)!)].slice(0, 60); };
/** ago minutes back, as the window showed it then; what lay before the hour is taken as its oldest minute. */
const back = (f: Flow, ago: number): Flow => ({ made: hour(f.made.slice(ago)), used: hour(f.used.slice(ago)) });

test('coal falls from 414 to 100 a minute within minutes and its use to zero: a fall within two minutes, with its numbers and since when', () => {
  const made = hour([101, 99, 104, 230, 340], n(1, 414)), used = hour([0, 0, 30, 200, 380], n(1, 400));
  const f = fallOf('coal', { made, used })!;
  assert.deepEqual(f, { good: 'coal', now: 101, before: 409, minutes: 3, usedMinutes: 3 });
  assert.ok(fallOf('coal', back({ made, used }, 1)));
  assert.equal(fallOf('coal', back({ made, used }, 2)), undefined, 'the mean of 3 minutes was not under half yet');
  assert.equal(fallOf('coal', { made: hour(n(25, 100), n(1, 414)), used: hour(n(25, 0), n(1, 400)) })!.minutes, 25, 'and still so after 25 minutes');
});

test('the recorded coal of Vulcanus: it stood at a third for 3 minutes, and is seen in the last of them and the one after', () => {
  const seen = Array.from({ length: 12 }, (_, ago) => fallOf('coal', back(COAL_VULCANUS, ago)));
  assert.deepEqual(seen.map((f) => f !== undefined), [true, true, ...n(10, 0).map(() => false)]);
  assert.equal(seen[0]!.rising, true);
  assert.equal(seen[1]!.rising, undefined);
  assert.equal(seen[1]!.minutes, 3);
});

test('exactly half of the hour is no fall', () => {
  const made = hour(n(3, 50), n(57, 0)), rest = (60 * 100 - 150) / 57;
  assert.equal(fallOf('x', { made: hour(n(3, 50), n(57, rest)), used: n(60, 50) }), undefined);
  assert.ok(fallOf('x', { made: hour(n(3, 49), n(57, rest)), used: n(60, 50) }));
  assert.equal(fallOf('x', { made, used: made }), undefined);
});

test('no fall: a mine built 5 minutes ago, one that ran for less than STEADY_MINUTES, a good used rarely or not at all, a trickle, nothing', () => {
  assert.equal(fallOf('coal', { made: hour(n(5, 400), n(55, 0)), used: hour(n(5, 380), n(55, 0)) }), undefined);
  assert.equal(fallOf('coal', { made: hour(n(4, 0), n(5, 400), n(51, 0)), used: hour(n(4, 0), n(5, 400), n(51, 0)) }), undefined);
  const ran = (minutes: number): Flow => ({ made: hour(n(4, 0), n(minutes, 100), n(56 - minutes, 0)), used: hour(n(4, 0), n(minutes, 100), n(56 - minutes, 0)) });
  assert.equal(fallOf('coal', ran(STEADY_MINUTES - 1)), undefined);
  assert.ok(fallOf('coal', ran(STEADY_MINUTES)));
  assert.equal(fallOf('stone', { made: hour(n(10, 0), n(50, 200)), used: hour(n(30, 0), n(5, 400), n(25, 0)) }), undefined);
  assert.equal(fallOf('stone', { made: hour(n(10, 0), n(50, 200)), used: n(60, 0) }), undefined);
  assert.equal(fallOf('stone', { made: hour(n(10, 0), n(50, 5)), used: n(60, 5) }), undefined);
  assert.equal(fallOf('stone', { made: n(60, 0), used: n(60, 0) }), undefined);
  for (let ago = 0; ago < 20; ago++) assert.equal(fallOf('stone', back(STONE_VULCANUS, ago)), undefined, 'recorded, used now and then');
});

test('the recorded copper of Nauvis: the furnaces stood, and the use fell no later than the digging', () => {
  const f = fallOf('copper-ore', back(COPPER_NAUVIS, 0))!;
  assert.deepEqual([f.now, f.minutes, f.usedMinutes], [19, 18, 18]);
});

test('all at once: every steady good fell within 2 minutes; not when one goes on, when only one is dug, or when they fell one after the other', () => {
  const fell = (minutes: number): Flow => ({ made: hour(n(minutes, 0), n(1, 300)), used: hour(n(minutes, 0), n(1, 300)) }), runs: Flow = { made: n(60, 200), used: n(60, 200) };
  assert.equal(fallsOf({ coal: fell(6), stone: fell(4), calcite: { made: n(60, 0), used: n(60, 0) } }).together, true);
  assert.equal(fallsOf({ coal: fell(7), stone: fell(4) }).together, false);
  assert.equal(fallsOf({ coal: fell(6), stone: fell(6), calcite: runs }).together, false);
  assert.equal(fallsOf({ coal: fell(6) }).together, false);
  assert.deepEqual(fallsOf({ coal: fell(4), stone: fell(20), calcite: runs }).falls.map((f) => f.good), ['stone', 'coal'], 'the oldest first');
});

const drill = (x: number, status?: string, ore?: 'good' | 'other', name = 'electric-mining-drill'): Digger => ({ name, x, y: 0, ...(ore ? { ore } : {}), ...(status ? { status } : {}) });

test('fields: drills round a known ore belong to it, those over another ore do not; without a sign of their ore they come last, as a guess', () => {
  const all = [drill(0, undefined, 'good'), drill(5), drill(10, undefined, 'other'), drill(200), drill(205), drill(210), drill(400), drill(500, undefined, 'good', 'pumpjack'), drill(530, undefined, 'good', 'pumpjack')];
  const f = fieldsFor(all, (d) => (d.x === 400 ? false : undefined));
  assert.deepEqual(f.map((x) => [x.guess, x.diggers.map((d) => d.x).sort((a, b) => a - b)]), [[false, [0, 5]], [false, [500, 530]], [true, [200, 205, 210]]]);
  assert.deepEqual(fieldsFor([drill(0), drill(5), drill(12, undefined, 'other')], () => undefined), [], 'beside drills of another ore they dug that one');
  assert.deepEqual(fieldsFor([drill(0), drill(5)], () => true).map((x) => x.guess), [false], 'this agent saw them dig it');
});

test('a field: 8 of 12 dry, no power, all waiting, dry ones beside many that wait, out of sight, another status', () => {
  const field = (...parts: [number, string?][]) => judgeField(parts.flatMap(([c, s]) => Array.from({ length: c }, () => s)).map((s, i) => drill(3 * i, s, s === 'no_minable_resources' ? undefined : 'good')));
  const of = (l: ReturnType<typeof judgeField>) => [l.state, l.count, l.of];
  assert.deepEqual(of(field([8, 'no_minable_resources'], [4, 'working'])), ['dry', 8, 12]);
  assert.deepEqual(of(field([2, 'no_minable_resources'], [10, 'working'])), ['dry', 2, 12]);
  assert.deepEqual(of(field([1, 'no_minable_resources'], [11, 'working'])), ['working', 12, 12]);
  assert.deepEqual(of(field([6, 'no_power'])), ['power', 6, 6]);
  assert.deepEqual(of(field([3, 'low_power'], [3, 'no_power'])), ['power', 6, 6]);
  assert.deepEqual(of(field([5, 'waiting_for_space_in_destination'], [1, 'working'])), ['full', 5, 6]);
  assert.deepEqual(of(field([3, 'no_minable_resources'], [14, 'waiting_for_space_in_destination'])), ['full', 14, 17], 'there is ore enough');
  assert.deepEqual(of(field([4, 'missing_required_fluid'])), ['missing_required_fluid', 4, 4]);
  assert.deepEqual(of(field([6, undefined])), ['unseen', 6, 6]);
  assert.deepEqual(of(field([6, 'working'])), ['working', 6, 6]);
});

function hands(all: Digger[], seen: (d: Digger) => Digger, extra: Digger[] = []) {
  const log: string[] = [];
  const h = { name: 'a1', closeMap: async () => { log.push('close'); }, looks: { map: async (box: any) => { log.push('map'); return { ok: true, value: { rect: box } }; } },
    bridge: { raw: async (r: { code: string }) => {
      const a = JSON.parse(/\[==\[(.*?)\]==\]/.exec(r.code)![1]!);
      log.push(a.box ? 'read on the map' : 'read');
      const inside = (d: Digger) => d.x >= a.box.left_top.x && d.x <= a.box.right_bottom.x;
      const out = a.box ? [...all.filter(inside).map(seen), ...extra.filter(inside)] : all;
      return { ok: true, result: JSON.stringify({ diggers: out.length ? out : {} }) };
    } } };
  return { h: h as never, log };
}

test('under the fog no drill is dry, whatever the map shows round it: the field is out of sight; in sight only those that are seen count', () => {
  const l = judgeField([...n(8, 0).map((_, i) => drill(3 * i)), ...n(4, 0).map((_, i) => drill(24 + 3 * i, undefined, 'good'))]);
  assert.deepEqual([l.state, l.count, l.of], ['unseen', 12, 12]);
  const half = judgeField([...n(6, 0).map((_, i) => drill(3 * i, 'no_minable_resources')), ...n(6, 0).map((_, i) => drill(18 + 3 * i, undefined, 'good'))]);
  assert.deepEqual([half.state, half.count, half.of], ['dry', 6, 6]);
});

/** A field of so many drills, of which so many were seen without ore; sight false: nobody sees it, and the map shows no ore round those. */
const row = (x: number, dry: number, of: number, sight = true): Mine[] => Array.from({ length: of }, (_, i) => ({ name: 'electric-mining-drill', x: x + 3 * i, y: 0, ores: i < dry ? [] : ['coal'], ...(sight ? { seen: i < dry ? 'empty' as const : 'other' as const } : {}) }));
const looker = (memory = new Memory()) => ({ memory, see: (...m: Mine[][]) => fieldFalls({ mines: m.flat(), tick: 1 }, memory, 1) });

test('a field that delivered and does not now is told, as known once the team was told, and as new after it delivered in between; one first met dry and one with a single dry drill are not', () => {
  const { memory, see } = looker(), clock = { tick: 1, wall: 1 };
  assert.deepEqual(see(row(0, 0, 10), row(100, 0, 4), row(200, 5, 8)).fell, [], 'the first look');
  assert.deepEqual(see(row(0, 4, 10), row(100, 1, 4), row(200, 6, 8)).fell, []);
  const r = see(row(0, 5, 10), row(100, 1, 4), row(200, 8, 8));
  assert.deepEqual(r.fell.map((f) => [f.good, f.at, f.diggers.length]), [['coal', { x: 13.5, y: 0 }, 10]]);
  assert.deepEqual(r.runs, [{ good: 'coal', x: 104.5, y: 0 }]);
  assert.equal(see(row(0, 6, 10), row(100, 1, 4)).fell.length, 1, 'nobody said it yet');
  fieldSaid(memory, r.fell[0]!, clock);
  assert.deepEqual(see(row(0, 10, 10), row(100, 1, 4)).fell.map((f) => [f.known, f.moved, f.empty.length]), [[true, undefined, 10]]);
  assert.deepEqual(see(row(0, 0, 10)).fell, []);
  assert.deepEqual(see(row(0, 10, 10)).fell.map((f) => f.known), [undefined], 'fallen again');
});

test('two fields of one ore: that the first was said does not hide the second', () => {
  const { memory, see } = looker();
  see(row(0, 0, 6), row(48, 0, 6));
  fieldSaid(memory, see(row(0, 6, 6), row(48, 0, 6)).fell[0]!, { tick: 1, wall: 1 });
  assert.deepEqual(see(row(0, 6, 6), row(48, 6, 6)).fell.map((f) => [f.at.x, f.known]), [[7.5, true], [55.5, undefined]]);
});

test('a field that was not there when another fell and delivers now: the drills work elsewhere; one that was there says nothing', () => {
  const { see } = looker();
  see(row(0, 0, 6), row(100, 0, 6));
  assert.equal(see(row(0, 6, 6), row(100, 0, 6)).fell[0]!.moved, undefined);
  assert.equal(see(row(0, 6, 6), row(100, 0, 6), row(200, 2, 4, false)).fell[0]!.moved, undefined, 'nobody saw it deliver');
  assert.equal(see(row(0, 6, 6), row(100, 0, 6), row(200, 0, 4)).fell[0]!.moved, true);
});

test('what was seen empty is empty at a look into the fog, when it is half of the field; less says nothing', async () => {
  const state = async (dry: number) => {
    const { memory, see } = looker();
    see(row(0, dry, 6));
    return (await lookAtFields(hands(Array.from({ length: 6 }, (_, i) => drill(3 * i, undefined, 'good')), (d) => d).h, 'coal', memory)).map((l) => [l.state, l.count, l.of]);
  };
  assert.deepEqual([await state(3), await state(2)], [[['dry', 3, 3]], [['unseen', 6, 6]]]);
});

test('under the fog a field does not stop because the map shows no ore; what was seen empty stays empty there; without power is told as dark', () => {
  const { see } = looker();
  see(row(0, 0, 10));
  assert.deepEqual(see(row(0, 10, 10, false)), { fell: [], runs: [], dark: false });
  see(row(0, 4, 10));
  assert.deepEqual(see(row(0, 4, 10, false)).fell, []);
  assert.equal(see(row(0, 5, 10)).fell.length, 1);
  assert.equal(see(row(0, 5, 10, false)).fell.length, 1);
  const dark = looker();
  dark.see(row(0, 0, 4));
  const r = dark.see(row(0, 0, 4).map((m) => ({ ...m, seen: 'dark' as const })));
  assert.deepEqual([r.fell.length, r.dark], [1, true]);
});

test('drills whose ore nobody knows are not looked at while a known field waits with a full output: there is enough', async () => {
  const { h } = hands([drill(0, undefined, 'good'), drill(3, undefined, 'good'), drill(200), drill(203)], (d) => ({ ...d, status: d.ore ? 'waiting_for_space_in_destination' : 'no_minable_resources' }));
  assert.deepEqual((await lookAtFields(h, 'stone')).map((l) => l.state), ['full']);
});

test('the fields that feed a machine are asked for first; with none on its belts all of them', async () => {
  const all = [drill(0, undefined, 'good'), drill(3, undefined, 'good'), drill(200, undefined, 'good'), drill(203, undefined, 'good'), drill(206, undefined, 'good')];
  const { h } = hands(all, (d) => ({ ...d, status: 'working' })), raw = (h as any).bridge.raw;
  let fed: Digger[] = all.slice(0, 2);
  (h as any).bridge.raw = async (r: { code: string }) => (JSON.parse(/\[==\[(.*?)\]==\]/.exec(r.code)![1]!).at ? { ok: true, result: JSON.stringify({ diggers: fed }) } : raw(r));
  assert.deepEqual((await lookAtFields(h, 'coal', undefined, { at: [{ x: 9, y: 9 }] })).map((l) => l.of), [2]);
  fed = [];
  assert.deepEqual((await lookAtFields(h, 'coal', undefined, { at: [{ x: 9, y: 9 }] })).map((l) => l.of), [3, 2]);
});

test('the look opens the map at the field and closes it; how a thing stands is read only there', async () => {
  const { h, log } = hands([drill(150, undefined, 'good'), drill(153, undefined, 'good')], (d) => ({ ...d, status: 'no_power' }));
  assert.deepEqual(await lookAtFields(h, 'coal'), [{ state: 'power', name: 'electric-mining-drill', at: { x: 150, y: 0 }, count: 2, of: 2 }]);
  assert.deepEqual(log, ['read', 'map', 'read on the map', 'close']);
});

test('nothing digs it here: no map. A map that fails closes and leaves the field unseen', async () => {
  const none = hands([], (d) => d);
  assert.deepEqual(await lookAtFields(none.h, 'coal'), []);
  assert.deepEqual(none.log, ['read']);
  const { h, log } = hands([drill(0, undefined, 'good')], (d) => d);
  (h as any).looks.map = async () => ({ ok: false, reason: 'x' });
  assert.equal((await lookAtFields(h, 'coal'))[0]!.state, 'unseen');
  assert.equal(log.at(-1), 'close');
  (h as any).looks.map = async () => { throw new Error('dead'); };
  await assert.rejects(lookAtFields(h, 'coal'), /dead/);
  assert.equal(log.at(-1), 'close');
});

test('pumpjacks that are full because the pump behind them has no power: the pump is named', async () => {
  const jacks = [drill(0, undefined, 'good', 'pumpjack'), drill(20, undefined, 'good', 'pumpjack')];
  const { h } = hands(jacks, (d) => ({ ...d, status: 'full_output' }), [{ name: 'pump', x: 30, y: 0, ore: 'good', status: 'no_power' }]);
  assert.deepEqual(await lookAtFields(h, 'crude-oil'), [{ state: 'power', name: 'pump', at: { x: 30, y: 0 }, count: 1, of: 1 }]);
});

test('drills whose ore nobody knows are never a field of a fluid', async () => {
  assert.deepEqual(await lookAtFields(hands([drill(0)], (d) => d).h, 'crude-oil'), []);
  assert.deepEqual((await lookAtFields(hands([drill(0)], (d) => d).h, 'coal')).map((l) => [l.state, l.guess]), [['unseen', true]]);
});
