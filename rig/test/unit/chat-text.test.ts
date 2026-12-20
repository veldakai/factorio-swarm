// Unit: places in chat as Factorio rich text (speaking, hearing), and that Player.chat types the bytes untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipChat, gpsTag, parseGps, richLine, tagPlaces } from '../../src/chat-text.ts';
import { Player } from '../../src/player.ts';
import { chat as heardChat } from '../../src/senses.ts';

test('gpsTag rounds to integers, never prints -0, and names a surface only when it is not the current one', () => {
  assert.equal(gpsTag({ x: 12.4, y: -4.6 }), '[gps=12,-5]');
  assert.equal(gpsTag({ x: -0.2, y: 0.49 }), '[gps=0,0]');
  assert.equal(gpsTag({ x: 1, y: 2, surface: 'nauvis' }, 'nauvis'), '[gps=1,2]');
  assert.equal(gpsTag({ x: 1, y: 2, surface: 'vulcanus' }, 'nauvis'), '[gps=1,2,vulcanus]');
  assert.equal(gpsTag({ x: 1, y: 2, surface: 'bad]name' }, 'nauvis'), '[gps=1,2]'); // a name that could break the tag is dropped
});

test('parseGps: negative numbers, decimals, a surface, several tags; malformed tags are left as text', () => {
  assert.deepEqual(parseGps('go [gps=-12.5,40] then [gps=3,-4,vulcanus] and [gps=0,0]'), [{ x: -12.5, y: 40 }, { x: 3, y: -4, surface: 'vulcanus' }, { x: 0, y: 0 }]);
  assert.deepEqual(parseGps('[gps=3] [gps=a,b] [gps=1,2 [gps=,] gps=1,2 [item=iron-plate]'), []);
  assert.deepEqual(parseGps('x [gps=1,2,bad name!] y'), [{ x: 1, y: 2 }]); // an odd surface name is not passed on
  assert.deepEqual(parseGps('no tags, only 12,-4'), []);
});

test('tagPlaces: unambiguous pairs become tags, counts and other number pairs stay', () => {
  const same = ['near 5,000 plates', 'to 3, 5 items', 'take 12, 4 plates', 'from 1,200 ore', 'I have 20,30 of them', 'at (3,4', 'a [gps=1,2] and [item=iron-plate]', '(5,000) ok'];
  for (const t of same) assert.equal(tagPlaces(t), t);
  assert.equal(tagPlaces('at 12,-4'), 'at [gps=12,-4]');
  assert.equal(tagPlaces('go to (3, 4) now'), 'go to [gps=3,4] now');
  assert.equal(tagPlaces('need coal near 12, -4.'), 'need coal near [gps=12,-4].');
  assert.equal(tagPlaces('furnace (10.4, 20.6)'), 'furnace [gps=10,21]');
  assert.equal(tagPlaces('take 20 from 10, 20.'), 'take 20 from [gps=10,20].');
  assert.equal(tagPlaces('(10,10)-(20,20)'), '[gps=10,10]-[gps=20,20]');
  assert.equal(tagPlaces('at [gps=1,2] and at 3,4'), 'at [gps=1,2] and at [gps=3,4]');
});

test('richLine: placeholders, appended places, icons only for known names', () => {
  const o = { places: [{ x: 1.6, y: -0.2 }, { x: 3, y: 4, surface: 'vulcanus' }], here: 'nauvis', known: new Set(['iron-plate']) };
  assert.equal(richLine('go {1} and take {item:iron-plate} {item:bogus-thing}', o), 'go [gps=2,0] and take [item=iron-plate] bogus thing [gps=3,4,vulcanus]');
  assert.equal(richLine('see {2} then {1}', o), 'see [gps=3,4,vulcanus] then [gps=2,0]');
  assert.equal(richLine('{3} nothing', o), 'nothing [gps=2,0] [gps=3,4,vulcanus]'); // {3} names no place; the unused ones follow
  assert.equal(richLine('{entity:stone-furnace} at {1}', { places: [{ x: 5, y: 6 }], known: new Set(['stone-furnace']) }), '[entity=stone-furnace] at [gps=5,6]');
  assert.equal(richLine('{item:BAD]name}', { known: new Set(['BAD]name']) }), 'BAD]name'); // a name that cannot be a tag never becomes one
  assert.equal(richLine('hello', { places: [{ x: NaN, y: 1 }] }), 'hello');
  assert.equal(richLine('at 12,-4 take {item:coal}'), 'at [gps=12,-4] take coal');
});

test('clipChat never cuts through a tag', () => {
  assert.equal(clipChat('abc', 8), 'abc');
  assert.equal(clipChat('abcd [gps=1,2] more', 10), 'abcd');
  assert.equal(clipChat('abcd [gps=1,2] more', 14), 'abcd [gps=1,2]');
  assert.equal(clipChat('abcdefghij', 5), 'abcde');
});

test('Player.chat types the line byte for byte: brackets, equals, commas and minus survive as one text op', async () => {
  const sent: Record<string, any>[] = [];
  const p = new Player({ raw: async (r: Record<string, any>) => { sent.push(r); return { ok: true }; }, close() {} } as any, 't');
  const line = 'need coal at [gps=-12,40] and [gps=3,-4,vulcanus] [item=coal] [entity=stone-furnace]';
  await p.chat(line);
  const flat = sent.flatMap((r) => (r.op === 'seq' ? r.steps : [r]));
  const texts = flat.filter((s) => s.op === 'text');
  assert.deepEqual(texts.map((t) => t.text), [line]);
});

test('hearing: the console reads a typed tag into a position and keeps the raw text', async () => {
  const items = [{ tick: 9, from: 'miro', message: { s: ': build furnaces here [gps=10,-20] and [gps=1.5,2,vulcanus]' } }, { tick: 8, from: '', message: { s: 'notice [gps=1,1]' } }];
  const lines = await heardChat({ raw: async () => ({ ok: true, items }) } as any);
  assert.equal(lines[1]!.text, 'build furnaces here [gps=10,-20] and [gps=1.5,2,vulcanus]');
  assert.deepEqual(lines[1]!.pings, [{ x: 10, y: -20 }, { x: 1.5, y: 2, surface: 'vulcanus' }]);
});
