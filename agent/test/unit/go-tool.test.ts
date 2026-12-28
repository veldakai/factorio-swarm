// platform_go as a model calls it: loose arguments reach the routine, a wrong stop changes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { goTool, stopRows } from '../../src/go-tool.ts';
import { loadPlaybook } from '../../src/playbooks.ts';
import { loadCharter } from '../../src/goals.ts';
import { validateInput } from '../../src/tools.ts';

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

test('go_anyway is handed on only when it is true, as text too', async () => {
  const got: { goAnyway?: boolean }[] = [];
  const t = goTool(undefined, (async (_h: unknown, o: { goAnyway?: boolean }) => { got.push(o); return { ok: true }; }) as never);
  for (const go_anyway of [true, 'true', false, '']) {
    const input = { platform: '', stops: [{ planet: 'fulgora' }], start: true, min_magazines: 0, dry_run: false, go_anyway };
    assert.equal(validateInput(t.input_schema, input), null);
    await t.run({ looks: { changed: () => {} } } as never, input);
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

test('turn_round is handed on only when it is true; a call without it is valid; its text names the cost, and go_anyway turns nothing', async () => {
  const got: { turnRound?: boolean }[] = [], t = goTool(undefined, (async (_h: unknown, o: { turnRound?: boolean }) => { got.push(o); return { ok: true }; }) as never);
  for (const more of [{ turn_round: true }, { turn_round: 'true' }, { turn_round: false }, {}]) {
    const input = { platform: '', stops: [{ planet: 'nauvis' }], start: true, min_magazines: 0, dry_run: false, go_anyway: true, hold: false, ...more };
    assert.equal(validateInput(t.input_schema, input), null);
    await t.run({ looks: { changed: () => {} } } as never, input);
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
