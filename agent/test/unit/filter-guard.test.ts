// set_filter goes through the guard like limit_chest: claims, the chat notice, read-only hands; and the looks say what is set.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { guardHands, readOnlyHands } from '../../src/hands-guard.ts';
import { setFilterTool } from '../../src/filter-tool.ts';
import { defaultTools, validateInput } from '../../src/tools.ts';
import { Ownership } from '../../src/ownership.ts';
import { fakeHands } from './helpers.ts';

const INS = { name: 'inserter', position: { x: 10, y: 10 } };
const input = (o: object = {}) => ({ name: INS.name, x: 10, y: 10, items: ['coal'], mode: 'whitelist', side: '', reason: '', ...o });
const window = { ...INS, type: 'inserter', status: 'working', recipe: null, progress: null, inventories: {}, filter: { on: true, mode: 'whitelist', slots: ['coal', '', '', '', ''] } };
/** Every control where filterControls looks for it, so that what already stands needs no click. */
const widgets = [['11InserterGui', 0, 0, 900, 90, 1, 0, -1], ['N4agui8CheckBoxE', 0, 0, 10, 10, 2, 0, 0], ['14LabeledSwitch', 10, 0, 30, 10, 2, 1, 0], ['N4agui5LabelE', 10, 0, 10, 10, 3, 0, 2], ['N4agui5LabelE', 30, 0, 10, 10, 3, 2, 2],
  ...[0, 1, 2, 3, 4].map((i) => ['12ChooseButton', 100 + 10 * i, 0, 10, 10, 2, 2 + i, 0])];

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filterguard-'));
  const board = new Board(dir), said: string[] = [];
  const f = fakeHands({ openEntity: async () => ({ ok: true, opened: window }), opened: async () => window });
  Object.assign(f.hands, { window: { w: 1280, h: 720, pxPerPt: 1 }, bridge: { raw: async (q: { op: string }) => (q.op === 'gui' ? { ok: true, widgets } : { ok: true, result: '{"groups":{}}' }) } });
  const h = guardHands(f.hands, { board, agent: 'juno', own: new Ownership(dir, 'juno'), mode: 'norm', say: async (l) => { said.push(l); } });
  return { board, h, f, said, opened: () => f.calls.filter((c) => c[0] === 'openEntity').length, pax: new Ownership(dir, 'pax') };
}

test('a claim of another agent refuses the filter and no window is opened', async () => {
  const r = rig();
  await r.board.claimArea('pax', { x1: 0, y1: 0, x2: 20, y2: 20 }, 'smelting');
  const res = await setFilterTool.run(r.h, input()) as any;
  assert.deepEqual([res.ok, res.refused, r.opened()], [false, true, 0]);
});

test("a teammate's inserter: the result says what stands, the reason reaches the chat notice and the touch record", async () => {
  const r = rig();
  r.pax.record(INS.name, INS.position);
  const res = await setFilterTool.run(r.h, input({ reason: 'coal jams the belt' })) as any;
  assert.deepEqual([res.ok, res.filter], [true, 'takes only coal']);
  assert.match(r.said[0], /^juno: set filter on the .*coal jams the belt$/);
  assert.deepEqual(r.board.events('touch').map((e) => [e.act, e.group, e.owner]), [['set_filter_on', 'changing', 'pax']]);
});

test('a filter that cannot be set is not told in chat; read-only hands open nothing', async () => {
  const r = rig();
  r.pax.record(INS.name, INS.position);
  assert.equal((await setFilterTool.run(r.h, input({ items: ['a', 'b', 'c', 'd', 'e', 'f'], reason: 'x' })) as any).ok, false);
  assert.deepEqual(r.said, []);
  const n = r.opened();
  assert.equal((await setFilterTool.run(readOnlyHands(r.f.hands), input()) as any).refused, true);
  assert.equal(r.opened(), n);
});

test('the input: an empty list and empty mode and side are fine; another word is refused before a window opens', async () => {
  assert.equal(validateInput(setFilterTool.input_schema, input({ items: [], mode: '' })), null);
  const r = rig();
  for (const bad of [{ mode: 'allow' }, { side: 'north' }]) assert.match((await setFilterTool.run(r.h, input(bad)) as any).reason, /must be/);
  assert.equal(r.opened(), 0);
  assert.equal((await setFilterTool.run(r.h, input({ mode: '', side: 'none' })) as any).ok, true);
});

test('look_at and open_entity tell the filter in words, and nothing when there is none', async () => {
  const seen = (filter?: object) => fakeHands({ openEntity: async () => ({ ok: true, opened: { ...window, ...(filter ? {} : { filter: undefined }) } }) } as never, { at: async () => ({ ok: true, value: { ...INS, type: 'inserter', ...(filter ? { filter } : {}) }, tick: 1, ageTicks: 0, remembered: false }) } as never).hands;
  const run = (name: string, h: any) => defaultTools().get(name)!.run(h, { name: 'inserter', x: 10, y: 10 }) as any;
  const h = seen({ mode: 'blacklist', items: ['coal'] });
  assert.equal((await run('look_at', h)).filter, 'takes all but coal');
  assert.equal((await run('open_entity', h)).opened.filter, 'takes only coal');
  assert.ok(!('filter' in await run('look_at', seen())));
  assert.ok(!('filter' in (await run('open_entity', seen())).opened));
});
