// platform_go as a model calls it: loose arguments reach the routine, a wrong stop changes nothing.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { asksGoAnyway, goTool, shipStatusTool, stopRows } from '../../src/go-tool.ts';
import { loadPlaybook } from '../../src/playbooks.ts';
import { loadCharter } from '../../src/goals.ts';
import { validateInput } from '../../src/tools.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, HUMAN_PREFIX } from '../../src/board.ts';
import { useNests } from '../../src/losses-nests.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { shipWaitTool } from '../../src/ship-wait-tool.ts';

/** Hands of an agent whose open order from the lead reads so; none without a text. */
async function handsUnder(t: TestContext, order?: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = new Board(dir), memory = new Memory();
  useNests(memory, board, 'mira');
  if (order) assert.equal((await board.postHuman(HUMAN_PREFIX + 'lead', 'mira', [order])).ok, true);
  return { looks: { memory, changed: () => {} } } as never;
}
const ANYWAY = { platform: '', stops: [{ planet: 'nauvis' }], start: true, min_magazines: 600, dry_run: false, go_anyway: true };

test('only clear permission wording grants go_anyway, a mention never does', () => {
  const table: [string, boolean][] = [
    ['This once: go_anyway true, the ship must leave now.', true],
    ['Use go_anyway for this departure.', true],
    ['You may use go anyway once, the pad is stuck.', true],
    ['NOW mira: This once: go_anyway true.', true],
    ['Bring Nirahiel home. Use go_anyway.', true],
    ['go_anyway false.', false],
    ['you started Nirahiel to Gleba with go_anyway true and min_magazines 600', false],
    ['go_anyway is not allowed', false],
    ['Stop using go_anyway', false],
    ['Never go_anyway.', false],
    ['never go_anyway', false],
    ['Why did you use go_anyway?', false],
    ['Use go_anyway?', false],
    ['This once: go_anyway false.', false],
    ['Use platform_go, never go_anyway.', false],
    ["Use platform_go and don't go anyway.", false],
    ['Use go_anyway if the pad is stuck.', false],
    ['This once: fly to gleba. The operator alone has go_anyway.', false],
  ];
  assert.deepEqual(table.map(([text]) => [text, asksGoAnyway(text)]), table);
});

test('go_anyway without an order that asks for it is refused and nothing reaches the routine', async (t) => {
  let calls = 0;
  const tool = goTool(undefined, (async () => { calls++; return { ok: true }; }) as never);
  for (const order of [undefined, 'Fly Nirahiel to gleba and back.', 'Fly to gleba. Never go_anyway.', "Fly to gleba, don't go anyway."]) {
    const r = await tool.run(await handsUnder(t, order), ANYWAY);
    assert.equal(r.ok, false, order);
    assert.match(String(r.reason), /the override needs an open order with a sentence "This once: go_anyway .*wait until the ship holds.*ask the lead on the board/);
  }
  assert.equal((await tool.run({ looks: { changed: () => {} } } as never, ANYWAY)).ok, false);
  assert.equal(calls, 0);
  assert.match(String((tool.input_schema.properties.go_anyway as { description?: string }).description), /This once: go_anyway/);
});

test('go_anyway with an order that asks for it is handed on as before', async (t) => {
  const got: unknown[] = [];
  const tool = goTool(undefined, (async (_h: unknown, o: { goAnyway?: boolean }) => { got.push(o.goAnyway); return { ok: true }; }) as never);
  for (const order of ['This once: go_anyway true, send Nirahiel home.', 'The pad is stuck. Use Go Anyway.']) assert.equal((await tool.run(await handsUnder(t, order), ANYWAY)).ok, true);
  assert.deepEqual(got, [true, true]);
});

test('ship_wait notes a change that did not finish: half-way or left paused', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'half-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = new Board(dir), memory = new Memory();
  useNests(memory, board, 'mira');
  const h = { looks: { memory, changed: () => {} } } as never, call = { platform: '', action: 'set', stop: 1, group: 1, item: 'calcite', comparator: '', value: 5, dry_run: false };
  const run = (platform: string, changed: boolean) => shipWaitTool((async () => ({ ok: false, platform, ...(changed ? { changed } : {}) })) as never).run(h, call);
  await run('Ann', false);
  assert.equal(board.tunedShip('Ann'), undefined);
  await run('Rex', true);
  assert.equal(board.tunedShip('Rex')?.by, 'mira');
});

test('ship_wait notes a change for platform_go, not a look or a dry run; platform_go reads it and clears it when it wrote', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuned-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = new Board(dir), memory = new Memory();
  useNests(memory, board, 'mira');
  const h = { looks: { memory, changed: () => {} } } as never;
  const wait = shipWaitTool((async () => ({ ok: true, platform: 'Rex' })) as never);
  const call = { platform: '', action: 'set', stop: 1, group: 1, item: 'calcite', comparator: '', value: 5, dry_run: false };
  for (const more of [{ action: 'look' }, { dry_run: true }]) await wait.run(h, { ...call, ...more });
  assert.equal(board.tunedShip('Rex'), undefined);
  await wait.run(h, call);
  assert.equal(board.tunedShip('Rex')?.by, 'mira');
  const go = (wrote: boolean) => goTool(undefined, (async (_h: unknown, o: { tuned?: (p: string) => { by: string } | undefined }) => {
    assert.equal(o.tuned!('Rex')?.by, 'mira');
    return { ok: true, platform: 'Rex', ...(wrote ? { schedule_written: true } : {}) };
  }) as never).run(h, { platform: '', stops: [{ planet: 'nauvis' }], start: false, min_magazines: 0, dry_run: false, go_anyway: false });
  await go(false);
  assert.ok(board.tunedShip('Rex'));
  assert.equal('schedule_written' in await go(true), false);
  assert.equal(board.tunedShip('Rex'), undefined);
});

test('ship_wait keeps platform_go\'s numbers unless an open order grants go_anyway this once', async (t) => {
  const got: unknown[] = [];
  const tool = shipWaitTool((async (_h: unknown, o: { keepFloor?: boolean }) => { got.push(o.keepFloor); return { ok: true }; }) as never);
  const call = { platform: '', action: 'set', stop: 1, group: 1, item: 'firearm-magazine', comparator: '', value: 0, dry_run: false };
  for (const order of [undefined, 'Fly to gleba. Never go_anyway.', 'This once: go_anyway true, send Nirahiel home.']) await tool.run(await handsUnder(t, order), call);
  await tool.run(await handsUnder(t), { ...call, action: 'look' });
  assert.deepEqual(got, [true, true, false, undefined]);
});

test('stops: objects or JSON text, numbers as text, empty fields not given', () => {
  const want = { stops: [{ planet: 'nauvis', wait_seconds: 30 }, { planet: 'vulcanus', item: 'coal', count: 5, requests: true }] };
  const rows = [{ planet: 'nauvis', wait_seconds: '30', item: '', count: 0, until: '' }, { planet: 'vulcanus', wait_seconds: 0, item: 'coal', count: 5, until: 'requests_satisfied' }];
  assert.deepEqual(stopRows(rows), want);
  assert.deepEqual(stopRows(JSON.stringify(rows)), want);
  assert.deepEqual(stopRows(rows.map((r) => JSON.stringify(r))), want);
  assert.deepEqual([undefined, null, '', []].map(stopRows), Array(4).fill({ stops: [] }));
  for (const bad of ['nauvis', [{ wait_seconds: 5 }], [{ planet: 'nauvis', wait_seconds: 'long' }], [{ planet: 'nauvis', until: 'full' }]]) assert.ok('error' in stopRows(bad), JSON.stringify(bad));
});

test('the arguments reach the routine; the remembered looks of the map go stale; wrong ones call nothing', async () => {
  const got: unknown[] = [], stale: string[] = [];
  const t = goTool(undefined, (async (_h: unknown, o: unknown) => { got.push(o); return { ok: true }; }) as never);
  const hands = { looks: { changed: (k: string) => stale.push(k) } } as never;
  for (const input of [{ platform: '', stops: [{ planet: 'nauvis' }], start: true, min_magazines: 0, go_anyway: false, dry_run: false }, { platform: ' Pelican ', stops: '[]', start: 'false', dry_run: 'true', go_anyway: 'false', min_magazines: '50' }]) {
    assert.equal(validateInput(t.input_schema, input), null);
    await t.run(hands, input);
  }
  assert.deepEqual(got, [{ platform: undefined, stops: [{ planet: 'nauvis' }], start: true, dryRun: false }, { platform: 'Pelican', stops: [], start: false, dryRun: true, minMagazines: 50 }]);
  assert.deepEqual(stale, ['at', 'map', 'at', 'map']);
  assert.match(String((await t.run(hands, { stops: 'vulcanus' })).reason), /list of stops/);
  assert.match(String((await t.run(hands, { stops: [], min_magazines: 'few' })).reason), /whole number/);
  assert.equal(got.length, 2);
});

test('go_anyway is handed on only when it is true, as text too', async (tc) => {
  const hands = await handsUnder(tc, 'Use go_anyway.');
  const got: { goAnyway?: boolean }[] = [];
  const t = goTool(undefined, (async (_h: unknown, o: { goAnyway?: boolean }) => { got.push(o); return { ok: true }; }) as never);
  for (const go_anyway of [true, 'true', false, '']) {
    const input = { platform: '', stops: [{ planet: 'fulgora' }], start: true, min_magazines: 0, dry_run: false, go_anyway };
    assert.equal(validateInput(t.input_schema, input), null);
    await t.run(hands, input);
  }
  assert.deepEqual(got.map((o) => o.goAnyway), [true, true, undefined, undefined]);
});

test('replace_schedule is in the schema and handed on only when it is true', async () => {
  const got: { replaceSchedule?: boolean }[] = [], t = goTool(undefined, (async (_h: unknown, o: { replaceSchedule?: boolean }) => { got.push(o); return { ok: true }; }) as never);
  for (const more of [{ replace_schedule: true }, { replace_schedule: 'true' }, { replace_schedule: false }, {}]) {
    const input = { platform: '', stops: [{ planet: 'nauvis' }], start: true, min_magazines: 0, dry_run: false, go_anyway: false, ...more };
    assert.equal(validateInput(t.input_schema, input), null);
    await t.run({ looks: { changed: () => {} } } as never, input);
  }
  assert.deepEqual(got.map((o) => o.replaceSchedule), [true, true, undefined, undefined]);
});

test('replaced stops are one board line with ship, stops and loss; none without them; a failed post is said', async (tc) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-'));
  tc.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = new Board(dir), memory = new Memory();
  useNests(memory, board, 'mira');
  const h = { looks: { memory, changed: () => {} } } as never;
  let replaced: object | undefined = { stops: ['vulcanus', 'nauvis'], lost: ['stop gleba is dropped', 'vulcanus calcite ≥ 600 would be removed'] };
  const t = goTool(undefined, (async () => ({ ok: true, platform: 'Rex', replaced })) as never);
  const input = { platform: '', stops: [{ planet: 'nauvis' }], start: true, min_magazines: 0, dry_run: false, go_anyway: false, replace_schedule: true };
  const lines = async () => (await board.list('kit')).messages.map((m) => m.text);
  const r = await t.run(h, input) as { replaced?: unknown; note?: string };
  assert.equal(r.replaced, undefined);
  assert.equal(r.note, undefined);
  assert.deepEqual(await lines(), ['mira replaced the schedule of Rex: stop gleba is dropped; vulcanus calcite ≥ 600 removed. New stops: vulcanus, nauvis']);
  replaced = undefined;
  await t.run(h, input);
  assert.equal((await lines()).length, 1);
  replaced = { stops: ['nauvis'], lost: ['stop gleba is dropped'] };
  board.message = async () => { throw new Error('board locked'); };
  const failed = await t.run(h, input) as { ok: boolean; note?: string };
  assert.equal(failed.ok, true);
  assert.match(failed.note!, /board line about the replaced schedule was not posted \(board locked\)/);
});

test('turn_round is handed on only when it is true; a call without it is valid; its text names the cost, and go_anyway turns nothing', async (tc) => {
  const hands = await handsUnder(tc, 'Use go_anyway.');
  const got: { turnRound?: boolean }[] = [], t = goTool(undefined, (async (_h: unknown, o: { turnRound?: boolean }) => { got.push(o); return { ok: true }; }) as never);
  for (const more of [{ turn_round: true }, { turn_round: 'true' }, { turn_round: false }, {}]) {
    const input = { platform: '', stops: [{ planet: 'nauvis' }], start: true, min_magazines: 0, dry_run: false, go_anyway: true, hold: false, ...more };
    assert.equal(validateInput(t.input_schema, input), null);
    await t.run(hands, input);
  }
  assert.deepEqual(got.map((o) => o.turnRound), [true, true, undefined, undefined]);
  const said = (k: string): string => String((t.input_schema.properties[k] as { description?: string }).description);
  assert.match(said('turn_round'), /pauses for about 8 s, the way so far is lost, a whole crossing costs about 400 magazines/);
  assert.match(said('go_anyway'), /does not turn a ship between planets/);
});

test('the playbook is short, names only fields the tool has, and the starter charter lets agents load it', () => {
  const p = loadPlaybook('ship-flight');
  assert.ok(p.body.split('\n').length + 6 <= 40);
  const stop = (goTool(undefined).input_schema.properties.stops as any).items.properties;
  for (const [, row] of p.body.matchAll(/(\{"planet".*?\})/g)) for (const k of Object.keys(JSON.parse(row))) assert.ok(k in stop, k);
  assert.ok(loadCharter('starter-base-60').playbooks!.includes('ship-flight'));
});

test('the calls of 2026-12-25 reach the routine as they were sent; hold is passed on, a call without it is still valid', async () => {
  const got: any[] = [], t = goTool(undefined, (async (_h: unknown, o: unknown) => { got.push(o); return { ok: true }; }) as never);
  const calls = [
    { platform: 'Pelican', stops: [{ planet: 'nauvis', wait_seconds: 10, item: 'firearm-magazine', count: 400 }, { planet: 'vulcanus', wait_seconds: 600, item: 'firearm-magazine', count: 500 }], start: true, min_magazines: 570, go_anyway: false, dry_run: false },
    { platform: 'Pelican', stops: [{ planet: 'vulcanus', wait_seconds: 900 }], start: true, min_magazines: 0, go_anyway: false, dry_run: false },
    { platform: 'Pelican', stops: [{ planet: 'vulcanus', wait_seconds: 900 }], start: false, min_magazines: 0, go_anyway: false, hold: 'true', dry_run: false },
  ];
  for (const input of calls) {
    assert.equal(validateInput(t.input_schema, input), null);
    await t.run({ looks: { changed: () => {} } } as never, input);
  }
  assert.deepEqual(got.map((o) => [o.minMagazines, o.start, o.hold, o.goAnyway]), [[570, true, undefined, undefined], [undefined, true, undefined, undefined], [undefined, false, true, undefined]]);
  assert.match(t.description, /hold true keeps it longer where it is\./);
});

test('the field hold says that the whole wait starts anew, also the long one over Nauvis, and stays for later trips', () => {
  const said = String((goTool(undefined).input_schema.properties.hold as { description?: string }).description);
  assert.match(said, /starts anew, over nauvis the long one/);
  assert.match(said, /stays for later trips/);
});

test('ship_status only reads: it asks the routine for the ledger alone and passes it on', async () => {
  const seen: unknown[] = [], changed: string[] = [];
  const tool = shipStatusTool(undefined, (async (_h: unknown, o: unknown) => { seen.push(o); return { ok: true, platform: 'Pelican', line: 'l', ledger: ['hub: 1'], fuel: 3 }; }) as never);
  const r = await tool.run({ looks: { changed: (k: string) => changed.push(k) } } as never, { platform: '' });
  assert.deepEqual(seen, [{ platform: undefined, ledgerOnly: true }]);
  assert.deepEqual(r, { ok: true, platform: 'Pelican', line: 'l', ledger: ['hub: 1'] });
});

test('ship_status with no name and several ships opens the map, reads the list and closes it', async () => {
  const ship = (name: string, location: string | null, state: string, hub = true) => ({ index: 1, name, location, state, hub });
  const calls: string[] = [];
  const h = { looks: { changed() {} }, openMap: async () => { calls.push('open'); return { ok: true }; }, closeMap: async () => { calls.push('close'); return { ok: true }; } } as never;
  const go = (async () => ({ ok: false, reason: 'name one platform: Pelican, Heron' })) as never;
  const tool = shipStatusTool(undefined, go, async () => { calls.push('read'); return { here: 'nauvis', list: [ship('Pelican', 'nauvis', 'waiting_at_station'), ship('Heron', null, 'on_the_path'), ship('Wreck', null, 'paused', false)] }; });
  assert.deepEqual(await tool.run(h, { platform: '' }), { ok: true, ships: ['Pelican waits at nauvis, see ship_status Pelican for what is unmet', 'Heron travelling: on its way'], next: 'call ship_status with platform set to a name for its numbers' });
  assert.deepEqual(calls, ['open', 'read', 'close']);
  calls.length = 0;
  const failing = shipStatusTool(undefined, go, async () => { throw new Error('dead'); });
  assert.deepEqual(await failing.run(h, { platform: '' }), { ok: false, reason: 'the list of platforms could not be read: dead' });
  assert.deepEqual(calls, ['open', 'close']);
});

test('min_rockets and min_railgun_ammo reach the routine; 0 is not given, a fraction changes nothing', async () => {
  const seen: Record<string, unknown>[] = [];
  const tool = goTool(undefined, (async (_h: unknown, o: Record<string, unknown>) => { seen.push(o); return { ok: true }; }) as never);
  const h = { looks: { changed: () => {} } } as never;
  await tool.run(h, { platform: '', stops: [], start: false, dry_run: true, min_rockets: '200', min_railgun_ammo: 0 });
  assert.deepEqual([seen[0]!.minRockets, 'minRailgunAmmo' in seen[0]!], [200, false]);
  assert.equal((await tool.run(h, { platform: '', stops: [], start: false, dry_run: true, min_rockets: 1.5 })).ok, false);
  assert.equal(seen.length, 1);
});

test('a start seen to have left says to work meanwhile; a ship that stands or a dry run keeps its next', async () => {
  const old = 'call platform_go with dry_run true to see where it is';
  const h = { looks: { memory: new Memory(), changed: () => {} } } as never;
  const call = { platform: 'Ann', stops: [], start: true, dry_run: false };
  const next = async (r: object, input: object = call) => (await goTool(undefined, (async () => ({ ok: true, platform: 'Ann', next: old, ...r })) as never).run(h, input as never)).next;
  const left = { state: 'on_the_path', km_to_go: 5872, speed_km_s: 12 };
  assert.equal(await next(left), 'it has left (5872 km to go, about 490 s at the speed now): do other work now; `wait_until` platform only if none; look later with ship_status Ann');
  assert.equal(await next({ ...left, speed_km_s: 0 }), 'it has left: do other work now; `wait_until` platform only if none; look later with ship_status Ann');
  assert.equal(await next({ state: 'waiting_at_station' }), old);
  assert.equal(await next(left, { ...call, dry_run: true }), old);
});
