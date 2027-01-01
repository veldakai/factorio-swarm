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
import { ToolRegistry, validateInput } from '../../src/tools.ts';
import { guardTools } from '../../src/board-tools.ts';
import { fakeHands } from './helpers.ts';

const input = (over: Record<string, unknown> = {}) => ({ name: 'inserter', x: 2.5, y: 0.5, to: 'buffer-chest', to_x: 3.5, to_y: 0.5, color: 'red', remove: false, item: '', comparator: '<', count: 0, dry_run: false, platform: '', logistic: false, reason: '', ...over });
const OLD = { on: true, item: 'iron-plate', comparator: '<', count: 50 };

/** The circuit part of an open window, as the gui read gives it: class, x, y, w, h, depth, index, parent. */
const WINDOW = [['agui::Window', 0, 0, 100, 100, 1, 0, -1], ['ControlCheckBox', 10, 10, 10, 10, 2, 0, 0], ['ControlCircuitCondition', 0, 30, 100, 40, 2, 1, 0],
  ['ChooseButton', 10, 40, 10, 10, 3, 0, 2], ['agui::DropDown', 30, 40, 10, 10, 3, 1, 2], ['ChooseSignalOrNumberButton', 50, 40, 10, 10, 3, 2, 2]];
const TICK = { x: 15, y: 15 };

/** Two things and the wire between them as the game would answer: a click on the second end lays the wire or takes it away. */
function rig(o: { wired?: boolean; condition?: { on: boolean; [k: string]: unknown }; other?: boolean; switchable?: boolean; types?: [string, string]; openFails?: number; sticks?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wireguard-'));
  const board = new Board(dir), said: string[] = [];
  let wired = o.wired ?? false, hand = '', at = { x: 0, y: 0 }, clicks = 0, opens = 0;
  const state = () => {
    const end = (x: number, type: string) => ({ x, y: 0.5, type, wires: { red: wired ? ['other'] : [], green: [] } });
    return { from: end(2.5, o.types?.[0] ?? 'inserter'), to: end(3.5, o.types?.[1] ?? 'container'), wired, other: o.other, reach: true, distance: 1, longest: 9, switchable: o.switchable ?? true, ...(o.condition ? { condition: o.condition } : {}), status: 'working', hand };
  };
  const f = fakeHands({ openEntity: async () => (++opens > (o.openFails ?? 99) ? { ok: false, reason: 'no window' } : { ok: true }) });
  Object.assign(f.hands, {
    name: 'juno', window: { w: 1280, h: 720, pxPerPt: 1 }, toScreen: (p: unknown) => p,
    bridge: { raw: async (q: { op?: string; code: string }) => q.op === 'gui' ? { ok: true, widgets: WINDOW } : ({ ok: true, result: JSON.stringify(q.code.includes('get_wire_connector') ? state() : q.code.includes('cursor_stack') ? { hand, ...at, alt: false } : {}) }) },
    seq: async () => { hand = 'red-wire'; }, moveMouse: async (p: typeof at) => { at = p; },
    click: async (p: typeof at) => {
      if (p.x === TICK.x && p.y === TICK.y) { o.condition = { ...o.condition!, on: true }; return; }
      if (++clicks % 2 === 0 && !o.sticks) wired = !wired;
    },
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

test('a wire on a platform is not judged by claims on the ground, and hands that may only read still refuse it', async () => {
  const r = rig();
  await r.board.claimArea('pax', { x1: 0, y1: 0, x2: 8, y2: 3 }, 'smelting');
  assert.notEqual((await run(r.h, { platform: 'one' })).refused, true);
  assert.equal((await run(readOnlyHands(rig().f.hands), { platform: 'one' })).refused, true);
});

test("the guarded tool: a ground claim over the coordinates refuses a ground call and not a platform's", async () => {
  const reg = new ToolRegistry();
  reg.add(wireTool);
  const r = rig();
  await r.board.claimArea('pax', { x1: 0, y1: 0, x2: 8, y2: 3 }, 'smelting');
  const guarded = guardTools(reg, r.board, 'juno').get('wire')!;
  const ground = await guarded.run(r.h as never, input()) as any;
  assert.deepEqual([ground.ok, ground.refused], [false, true]);
  assert.match(ground.reason, /claimed by/);
  const up = await guarded.run(r.h as never, input({ platform: 'one' })) as any;
  assert.notEqual(up.refused, true, up.reason);
  assert.doesNotMatch(up.reason ?? '', /claimed by/);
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

test("the logistic condition of a teammate's thing: one end in the line and the record", async () => {
  const r = rig();
  r.pax.record('inserter', { x: 2.5, y: 0.5 });
  Object.assign(r.f.hands, { bridge: { raw: async (q: { code: string }) => ({ ok: true, result: JSON.stringify(q.code.includes('connect_to_logistic_network') ? { switchable: true, condition: OLD } : {}) }) } });
  const res = await run(r.h, { logistic: true, item: 'iron-plate', count: 50, reason: 'stock' });
  assert.equal(res.ok, true, res.reason);
  assert.equal(r.said.length, 1);
  assert.match(r.said[0], /^juno: set the logistic condition of the \S*inserter\S* at [^a]+, stock$/);
  assert.deepEqual(r.board.events('touch').map((e: any) => [e.act, e.entity, e.other]), [['set_wire', 'inserter', undefined]]);
});

test('the other colour joining the two refuses a second wire; the condition is then set over the wire that stands in one call', async () => {
  const off = { ...OLD, on: false }, want = { item: 'iron-plate', count: 50 };
  const r = rig({ other: true, condition: off });
  const calls: Record<string, unknown>[] = [{ color: 'green', ...want }, { color: 'green' }, { color: 'green', ...want, dry_run: true }];
  for (const over of calls) {
    const res = await run(r.h, over);
    assert.match(res.reason ?? res.note, /a red wire already joins inserter and buffer-chest.*Only the condition has to be set: call wire again with color "red"/);
    assert.equal(res.ok, !!over.dry_run);
  }
  assert.deepEqual([r.clicks(), r.wired()], [0, false]);
  const set = await run(rig({ wired: true, condition: off }).h, want);
  assert.deepEqual([set.ok, set.wire, set.condition], [true, 'was there', 'works while iron-plate < 50']);
});
