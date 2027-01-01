// Lists of objects in tool arguments: every registry a playing agent gets lets them through, and platform_build takes the playbook's plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultTools, validateInput, type Hands, type Schema } from '../../src/tools.ts';
import { withBoard } from '../../src/board-tools.ts';
import { withResearchHold } from '../../src/research-duty.ts';
import { Board } from '../../src/board.ts';
import { planRows, platformTool } from '../../src/platform-tool.ts';
import { cargoList, rocketTool } from '../../src/rocket-tool.ts';
import { playbookPath } from '../../src/playbooks.ts';

type P = Schema['properties'][string];
const sample = (p: P): unknown => p.enum?.[0] ?? (p.type === 'string' ? 'a' : p.type === 'boolean' ? true : p.type === 'array' ? [] : 1);
const object = (props: Record<string, P>) => Object.fromEntries(Object.entries(props).map(([k, p]) => [k, sample(p)]));

test('every list of objects a tool declares passes validateInput', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'list-args-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = new Board(dir);
  const seen = new Set<string>();
  for (const reg of [defaultTools(), withResearchHold(defaultTools(), board), withBoard(defaultTools(), board, 'a1').tools]) {
    for (const { name } of reg.specs()) {
      const schema = reg.get(name)!.input_schema;
      for (const [k, p] of Object.entries(schema.properties)) {
        if (p.type !== 'array' || p.items?.type !== 'object') continue;
        seen.add(`${name}.${k}`);
        const input = { ...object(Object.fromEntries(schema.required.map((r) => [r, schema.properties[r]]))), [k]: [object(p.items.properties)] };
        assert.equal(validateInput(schema, input), null, `${name}.${k}`);
      }
    }
  }
  assert.ok(seen.has('platform_build.entities') && seen.has('build_plan.entities'), [...seen].join(' '));
});

/** The rows of the playbook's plan table. */
const plan = () => fs.readFileSync(playbookPath('rocket-and-platform'), 'utf8').split('\n')
  .filter((l) => /^\| [a-z0-9-]+ \| -?[\d.]+ \|/.test(l)).map((l) => {
    const [name, x, y, more] = l.split('|').slice(1, -1).map((c) => c.trim());
    const size = more.match(/^w (\d+), h (\d+)$/);
    return { name, x: Number(x), y: Number(y), ...(size ? { w: Number(size[1]), h: Number(size[2]) } : /^(north|east|south|west)$/.test(more) ? { direction: more } : more ? { recipe: more } : {}) };
  });
const hands = { looks: { changed: () => {} } } as unknown as Hands;

function tool() {
  const got: unknown[] = [];
  const t = platformTool(undefined, (async (_h: unknown, o: { entities?: unknown }) => { got.push(o.entities); return { ok: true }; }) as never);
  return { t, got };
}

test('the whole plan of the playbook reaches the routine, as objects or as JSON text', async () => {
  const rows = plan();
  assert.equal(rows.length, 36);
  for (const entities of [rows, rows.map((r) => JSON.stringify(r)), JSON.stringify(rows)]) {
    const { t, got } = tool(), input = { platform: '', layout: '', entities, dry_run: false };
    assert.equal(validateInput(t.input_schema, input), null);
    assert.equal((await t.run(hands, input)).ok, true);
    assert.deepEqual(got, [rows]);
  }
});

test('an optional field sent as null is not given; filters arrive as a list', async () => {
  const { t, got } = tool();
  const row = { name: 'inserter', x: 0, y: 0 };
  assert.equal((await t.run(hands, { platform: '', layout: '', dry_run: false, entities: [{ ...row, direction: null, recipe: null, w: null, h: null, filters: null }, { ...row, filters: ['stone'] }] })).ok, true);
  assert.deepEqual(got, [[row, { ...row, filters: ['stone'] }]]);
  for (const filters of [[], ['a', 'b', 'c', 'd', 'e', 'f'], 'stone', [1]]) assert.ok('error' in planRows([{ ...row, filters }]), JSON.stringify(filters));
  assert.ok('error' in planRows([{ ...row, x: null }]));
});

test('a layout goes by name; a wrong one lists the known ones, one beside rows is refused, and neither reaches the routine', async () => {
  const got: { layout?: { name: string }; entities?: unknown[]; dryRun?: boolean }[] = [];
  const t = platformTool(undefined, (async (_h: unknown, o: (typeof got)[number]) => { got.push(o); return { ok: true }; }) as never);
  const input = { platform: '', layout: 'vulcanus-ship', entities: [], dry_run: true };
  assert.equal(validateInput(t.input_schema, input), null);
  assert.deepEqual(t.input_schema.required, ['platform', 'layout', 'entities', 'dry_run']); // required: the budget of optional parameters is spent
  assert.equal((await t.run(hands, input)).ok, true);
  assert.deepEqual([got.length, got[0].layout?.name, got[0].entities, got[0].dryRun], [1, 'vulcanus-ship', [], true]);
  const wrong = await t.run(hands, { ...input, layout: 'ship' });
  assert.match(String(!wrong.ok && wrong.reason), /no layout is called "ship"; there is: .*vulcanus-ship/);
  const both = await t.run(hands, { ...input, entities: [{ name: 'inserter', x: 0, y: 0 }] });
  assert.match(String(!both.ok && both.reason), /layout or entities, not both/);
  assert.equal(got.length, 1);
});

test('modules and remove arrive; a row with them in another shape is refused', async () => {
  const { t, got } = tool(), row = { name: 'assembling-machine-3', x: 1.5, y: 6.5 };
  assert.equal((await t.run(hands, { platform: '', layout: '', dry_run: false, entities: [{ ...row, modules: '["speed-module"]', remove: null }, { ...row, modules: null, remove: true }] })).ok, true);
  assert.deepEqual(got, [[{ ...row, modules: ['speed-module'] }, { ...row, remove: true }]]);
  for (const more of [{ modules: 'speed-module' }, { modules: [1] }, { remove: 'yes' }]) assert.ok('error' in planRows([{ ...row, ...more }]), JSON.stringify(more));
});

test('a wrong row is named with the right form, and the routine is not called', async () => {
  const good = { name: 'inserter', x: 0, y: 0 };
  for (const bad of ['crusher', '{"name": "crusher"}', 5, null, [], { x: 1, y: 1 }, { name: 'crusher', x: '1', y: 1 }, { ...good, w: 'wide' }]) {
    const { t, got } = tool();
    const r = await t.run(hands, { platform: '', layout: '', entities: [good, bad], dry_run: false });
    assert.match(String(!r.ok && r.reason), /^entities row 2 is wrong, nothing was placed: .*\{"name": "crusher", "x": -6, "y": -2\.5\}[^\n]*$/);
    assert.deepEqual(got, []);
  }
  assert.ok('error' in planRows('all of them'));
});

test('launch_rocket takes one item name with a count, or a list, as objects or as JSON text', () => {
  const list = [{ item: 'speed-module', count: 4 }, { item: 'pipe', count: 0 }], schema = rocketTool({} as never).input_schema;
  for (const cargo of ['pipe', '', list, JSON.stringify(list)]) assert.equal(validateInput(schema, { x: 0, y: 0, target: 'mike', cargo, count: 0, dry_run: true, wait_seconds: 0 }), null);
  assert.deepEqual(cargoList(' pipe ', 100), { cargo: [{ item: 'pipe', count: 100 }] });
  assert.deepEqual(cargoList('', 0), { cargo: [] });
  assert.deepEqual(cargoList([], 0), { cargo: [] });
  for (const given of [list, JSON.stringify(list), list.map((r) => JSON.stringify(r))]) assert.deepEqual(cargoList(given, 0), { cargo: list });
  for (const bad of [{ item: 'pipe' }, { item: 'pipe', count: null }, { item: 'pipe', count: '' }, { item: 'pipe', amount: 100 }, { count: 4 }, { item: '', count: 1 }, { item: 'pipe', count: -1 }, { item: 'pipe', count: 1.5 }, 5, null, '[{"item"'])
    assert.match((cargoList([list[0], bad], 0) as { error: string }).error, /^cargo row 2 is wrong, nothing was loaded: .*\{"item": "pipe", "count": 100\}/);
  assert.ok('error' in cargoList('[{"item"', 0));
  // A count beside the list does not stand in for the row's own; an explicit 0 is taken.
  assert.ok('error' in cargoList([{ item: 'pipe' }], 100));
  assert.ok('error' in cargoList({ item: 'pipe', amount: 100 }, 0));
  assert.deepEqual(cargoList([{ item: 'pipe', count: 0 }], 0), { cargo: [{ item: 'pipe', count: 0 }] });
});

test('launch_rocket without wait_seconds, as before the field: it passes and does not wait; another missing field is refused', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'list-args-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = { x: 0, y: 0, target: 'mike', cargo: [], count: 0, dry_run: false }, waits: unknown[] = [];
  const tool = rocketTool({} as never, (async (_h: unknown, o: { waitSeconds?: number }) => { waits.push(o.waitSeconds); return { ok: true, launched: false }; }) as never);
  for (const { input_schema: schema } of [tool, withBoard(defaultTools(), new Board(dir), 'a1').tools.get('launch_rocket')!]) {
    assert.ok(schema.required.includes('wait_seconds'));
    assert.equal(validateInput(schema, old), null);
    for (const k of Object.keys(old)) assert.equal(validateInput(schema, Object.fromEntries(Object.entries(old).filter(([n]) => n !== k))), `missing "${k}"`);
    assert.match(validateInput(schema, { ...old, wait_seconds: 'long' })!, /must be an integer/);
  }
  const full = { looks: { changed: () => {} } } as never;
  await tool.run(full, old);
  await tool.run(full, { ...old, wait_seconds: 40 });
  assert.deepEqual(waits, [0, 40]);
  assert.equal(tool.deadlineSeconds!(old), tool.deadlineSeconds!({ ...old, wait_seconds: 0 }));
});

test('platform_build takes an inserter by the way it carries: the game direction is the side it takes from', async () => {
  const { t, got } = tool(), row = { name: 'inserter', x: 4.5, y: 1.5 };
  assert.equal((await t.run(hands, { platform: '', layout: '', dry_run: false, entities: [{ ...row, carries: 'east' }, { ...row, carries: 'east', direction: 'west' }, { ...row, direction: 'west', carries: null }] })).ok, true);
  assert.deepEqual(got, [[{ ...row, direction: 'west' }, { ...row, direction: 'west' }, { ...row, direction: 'west' }]]);
  const error = (more: object) => (planRows([{ ...row, ...more }]) as { error: string }).error;
  assert.match(error({ carries: 'east', direction: 'east' }), /contradict each other/);
  assert.match(error({ carries: 'up' }), /north, east, south or west/);
  assert.match(error({ name: 'crusher', carries: 'east' }), /is for inserters/);
});
