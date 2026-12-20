// Unit: where a slot click lands, from recorded widget trees (Player.guiSlot with a fake bridge): the tree wins, the
// measured table only cross-checks, and an unreadable tree or a missing panel clicks nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Player } from '../../src/player.ts';
import { characterSlot, parseTree, drift, onDrift } from '../../src/layout.ts';

const rd = (f: string) => JSON.parse(readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8'));
const fx = rd('gui-2.1.25-1280x720.json').trees;
const chf = rd('gui-character-2.1.25-1280x720.json');
const ch = chf.trees; // 'character' and 'character-researched' (the window sits 100 points higher)
const MAIN = 80;
const MAIN_RESEARCHED = chf.mainSize['character-researched']; // 90: and a second panel of 30 slots below, so the window is 200 points taller

type Req = Record<string, any>;
/** A Player whose bridge answers the gui op with one recorded tree (null: the op fails) and the main inventory size. */
function player(widgets: unknown[][] | null, shiftPx = 0, main = MAIN) {
  const sent: Req[] = [];
  const bridge = { raw: async (r: Req) => {
    sent.push(r);
    if (r.op === 'gui') return widgets ? { ok: true, widgets: widgets.map((w) => [w[0], w[1], (w[2] as number) + shiftPx, ...w.slice(3)]) } : { ok: false, error: 'symbols missing' };
    if (r.op === 'lua') return { ok: true, result: String(main) };
    return { ok: true };
  }, close() {} };
  const p = new Player(bridge as any, 't');
  (p as any).self = async () => ({ scale: 1.25 });
  return { p, sent, slot: (opened: any, role: string, n: number): Promise<any> => (p as any).guiSlot(opened, role, n) };
}
const furnace = { name: 'stone-furnace', inventories: { fuel: { size: 1, items: [] }, input: { size: 1, items: [] }, output: { size: 1, items: [] } } };
const noClicks = (sent: Req[]) => assert.ok(sent.every((r) => r.op === 'gui' || r.op === 'lua'), 'no input sent');

test('character window: slot rectangles come from the tree and match the table where the window is where it was measured', async () => {
  const { p, slot } = player(ch.character);
  void p;
  const a = await slot(null, 'character', 1);
  assert.deepEqual(a.at, { x: 391, y: 261 });
  assert.equal(a.off, 0);
  const b = await slot(null, 'character', 11);
  assert.deepEqual(b.at, { x: 391, y: 286 });
});

test('character window opened 100 points higher: the click follows the tree and the difference is recorded once', async () => {
  const seen: [string, number][] = [];
  onDrift((w, off) => seen.push([w, off]));
  const t = parseTree({ widgets: ch['character-researched'] }, 2);
  const first = characterSlot(t, MAIN_RESEARCHED, 1)!;
  const { slot } = player(ch['character-researched'], 0, MAIN_RESEARCHED);
  const a = await slot(null, 'character', 1);
  assert.deepEqual(a.at, first.at);
  assert.equal(a.at.y, 161); // the table says 261
  assert.ok(a.off >= 100);
  await slot(null, 'character', 2);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], 'character character');
  assert.equal(drift.get('character character')!.count, 2);
  // the bag size claims its table: a count that matches no table in the window finds nothing
  assert.equal(characterSlot(t, MAIN, 1), null);
});

test('table and screen 6 points apart is agreement, 6.5 is a recorded difference (the tree wins either way)', async () => {
  const six = await player(ch.character, 12).slot(null, 'character', 1); // 12 px = 6 points
  assert.equal(six.off, 6);
  const was = drift.get('character character')?.count ?? 0;
  const six5 = await player(ch.character, 13).slot(null, 'character', 1);
  assert.equal(six5.off, 6.5);
  assert.equal(six5.at.y, 261 + 6.5);
  assert.equal(drift.get('character character')!.count, was + 1);
});

test('an unreadable tree clicks nothing and says why', async () => {
  const { sent, slot } = player(null);
  const r = await slot(furnace, 'fuel', 1);
  assert.equal(r.ok, false);
  assert.match(r.reason, /cannot read the stone-furnace window \(symbols missing\).*clicked nothing/);
  noClicks(sent);
});

test('a window without the expected panel clicks nothing: the furnace fuel slot in a drill window', async () => {
  const { sent, slot } = player(fx['burner-mining-drill']);
  const r = await slot(furnace, 'fuel', 1);
  assert.equal(r.ok, false);
  assert.match(r.reason, /cannot find the fuel slot 1 in the stone-furnace window/);
  const r2 = await slot(furnace, 'output', 1);
  assert.equal(r2.ok, false);
  noClicks(sent);
});

test('no entity window open: an entity slot is not found; the character slot past the bag is not found', async () => {
  const none = await player(ch.character).slot(furnace, 'fuel', 1);
  assert.equal(none.ok, false);
  assert.match(none.reason, /cannot find the fuel slot 1/);
  const past = await player(ch.character).slot(null, 'character', MAIN + 1);
  assert.equal(past.ok, false);
  assert.match(past.reason, /cannot find the character slot 81 in the character window/);
});

test('entity windows: furnace slots and the bag beside them are found in the tree', async () => {
  const { slot } = player(fx['stone-furnace']);
  assert.deepEqual((await slot(furnace, 'fuel', 1)).at, { x: 663.5, y: 421 });
  assert.deepEqual((await slot(furnace, 'input', 1)).at, { x: 663.5, y: 383.5 });
  assert.deepEqual((await slot(furnace, 'character', 1)).at, { x: 391, y: 253.5 });
  const chest = player(fx['wooden-chest']).slot({ name: 'wooden-chest', inventories: { contents: { size: 16, items: [] } } }, 'contents', 11);
  assert.deepEqual((await chest).at, { x: 663.5, y: 383.5 });
});
