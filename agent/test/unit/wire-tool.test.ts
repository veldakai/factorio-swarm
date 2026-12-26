// wire: bad input and conditions on a chest are refused before a wire is laid; the answer names the condition that stood; the guard judges both ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wireTool } from '../../src/wire-tool.ts';
import { Board } from '../../src/board.ts';
import { guardHands, readOnlyHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { validateInput } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const input = (over: Record<string, unknown> = {}) => ({ name: 'inserter', x: 2.5, y: 0.5, to: 'buffer-chest', to_x: 3.5, to_y: 0.5, color: 'red', remove: false, item: '', comparator: '<', count: 0, dry_run: false, reason: '', ...over });
const OLD = { on: true, item: 'iron-plate', comparator: '<', count: 50 };

/** Two things and the wire between them as the game would answer: a click on the second end lays the wire or takes it away. */
function rig(o: { wired?: boolean; condition?: object; switchable?: boolean; types?: [string, string]; openFails?: number; sticks?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wireguard-'));
  const board = new Board(dir), said: string[] = [];
  let wired = o.wired ?? false, hand = '', at = { x: 0, y: 0 }, clicks = 0, opens = 0;
  const state = () => {
    const end = (x: number, type: string) => ({ x, y: 0.5, type, wires: { red: wired ? ['other'] : [], green: [] } });
    return { from: end(2.5, o.types?.[0] ?? 'inserter'), to: end(3.5, o.types?.[1] ?? 'container'), wired, reach: true, distance: 1, longest: 9, switchable: o.switchable ?? true, ...(o.condition ? { condition: o.condition } : {}), status: 'working', hand };
  };
  const f = fakeHands({ openEntity: async () => (++opens > (o.openFails ?? 99) ? { ok: false, reason: 'no window' } : { ok: true }) });
  Object.assign(f.hands, {
    name: 'juno', window: { w: 1280, h: 720, pxPerPt: 1 }, toScreen: (p: unknown) => p,
    bridge: { raw: async (q: { code: string }) => ({ ok: true, result: JSON.stringify(q.code.includes('get_wire_connector') ? state() : q.code.includes('cursor_stack') ? { hand, ...at, alt: false } : {}) }) },
    seq: async () => { hand = 'red-wire'; }, moveMouse: async (p: typeof at) => { at = p; },
    click: async () => { if (++clicks % 2 === 0 && !o.sticks) wired = !wired; },
    tap: async () => { hand = ''; },
    until: async (read: () => Promise<unknown>, ok: (v: unknown) => boolean) => { const value = await read(); return { value, held: ok(value) }; },
  });
  const h = guardHands(f.hands, { board, agent: 'juno', own: new Ownership(dir, 'juno'), mode: 'norm', say: async (l) => { said.push(l); } });
  return { board, h, f, said, clicks: () => clicks, wired: () => wired, pax: new Ownership(dir, 'pax') };
}
const run = async (h: unknown, over: Record<string, unknown> = {}) => wireTool.run(h as never, input(over)) as any;

test('every parameter is required; a half condition and a condition with remove are refused', async () => {
  const schema = wireTool.input_schema as any;
  assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
  assert.equal(validateInput(schema, input()), null);
  const r = rig();
  for (const bad of [{ count: 50 }, { item: 'iron-plate', count: 2.5 }, { item: 'iron-plate', count: 50, remove: true }]) assert.equal((await run(r.h, bad)).ok, false);
  assert.equal(r.clicks(), 0);
});

test('hands that may only read refuse to wire', async () => {
  const r = await run(readOnlyHands(rig().f.hands), { item: 'iron-plate', count: 50 });
  assert.deepEqual([r.ok, r.refused], [false, true]);
});

test('a condition on a logistic chest is refused before any wire is laid; without one it is wired', async () => {
  const r = rig({ switchable: false, types: ['logistic-container', 'logistic-container'] });
  const no = await run(r.h, { item: 'iron-plate', count: 50 });
  assert.match(no.reason, /has no enable\/disable condition/);
  assert.deepEqual([no.ok, r.clicks(), r.wired()], [false, 0, false]);
  assert.match((await run(r.h, { item: 'iron-plate', count: 50, dry_run: true })).note, /has no enable/);
  assert.deepEqual([(await run(r.h)).wire, r.wired()], ['added', true]);
});

test('a dry run names the condition that stands and says it would be replaced; the same one is not news', async () => {
  const r = rig({ condition: OLD });
  const res = await run(r.h, { item: 'copper-plate', count: 10, dry_run: true });
  assert.equal(res.was, 'works while iron-plate < 50');
  assert.match(res.note, /stands already: works while iron-plate < 50/);
  const same = await run(r.h, { item: 'iron-plate', count: 50, dry_run: true });
  assert.doesNotMatch(same.note ?? '', /stands already/);
  const second = await run(rig({ condition: { ...OLD, count: 0, second: 'copper-plate' } }).h, { item: 'iron-plate', count: 0, dry_run: true });
  assert.equal(second.was, 'works while iron-plate < copper-plate');
  assert.match(second.note, /stands already/);
});

test('the answer gives was, also when the call fails', async () => {
  assert.equal((await run(rig({ condition: OLD }).h)).was, 'works while iron-plate < 50');
  const stuck = await run(rig({ condition: OLD, sticks: true }).h);
  assert.deepEqual([stuck.ok, stuck.was], [false, 'works while iron-plate < 50']);
  // The window of from does not open a third time: setting the new condition fails, the old one is named and the wire is taken away again.
  const r = rig({ condition: OLD, openFails: 2 });
  const failed = await run(r.h, { item: 'copper-plate', count: 10 });
  assert.match(failed.reason, /no window.*before the call it was: works while iron-plate < 50/);
  assert.deepEqual([failed.was, r.wired()], ['works while iron-plate < 50', false]);
});

test('after the wire is removed the note says what the condition left on does', async () => {
  for (const [condition, effect] of [[OLD, 'now runs without limit'], [{ ...OLD, comparator: '>' }, 'now never runs'], [{ ...OLD, count: 0 }, 'now never runs']] as const) {
    const r = rig({ wired: true, condition });
    const res = await run(r.h, { remove: true });
    assert.equal(res.wire, 'removed');
    assert.ok(res.note.includes(effect), res.note);
  }
});

test('the wire between a tank and the hub is not taken away', async () => {
  for (const types of [['storage-tank', 'space-platform-hub'], ['space-platform-hub', 'storage-tank']] as [string, string][]) {
    const r = rig({ wired: true, types });
    const res = await run(r.h, { remove: true });
    assert.match(res.reason, /platform_go needs it/);
    assert.deepEqual([r.clicks(), r.wired()], [0, true]);
  }
});

test('a claim of another agent at the far end refuses the wire', async () => {
  const r = rig();
  await r.board.claimArea('pax', { x1: 3.2, y1: 0, x2: 8, y2: 3 }, 'smelting');
  // Only the far end lies in the claim (and its margin must not reach the near one).
  const res = await run(r.h, { x: -20.5, to_x: 5.5 });
  assert.deepEqual([res.ok, res.refused, r.clicks()], [false, true, 0]);
});

test("a teammate's thing at the far end: one chat line and one record name both ends", async () => {
  const r = rig();
  r.pax.record('buffer-chest', { x: 3.5, y: 0.5 });
  assert.equal((await run(r.h, { reason: 'mall cell' })).ok, true);
  assert.equal(r.said.length, 1);
  assert.match(r.said[0], /^juno: set the wire between the .*inserter.* and the .*buffer-chest.*, mall cell$/);
  const touches = r.board.events('touch');
  assert.deepEqual(touches.map((e: any) => [e.act, e.owner, e.entity, e.other.entity]), [['set_wire', 'pax', 'buffer-chest', 'inserter']]);
});
