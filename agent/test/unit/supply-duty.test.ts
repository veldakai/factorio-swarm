import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { minutesLeft, OLD_MS, stopsOf, storedPacks, supplyDuty, type SupplyRow } from '../../src/supply-duty.ts';
import { ToolRegistry, type Tool } from '../../src/tools.ts';
import { HELD_MAX, heldText, type Held } from '../../src/held-makers.ts';
import { Board } from '../../src/board.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { fakeHands } from './helpers.ts';

function rig(dir: string, agent: string, surface: string, clock: { ms: number }, claims = new Map<string, { by: string; until: number }>()) {
  let looks = 0;
  const said: string[] = [];
  const state: { rows: SupplyRow[] | undefined; unknown: boolean } = { rows: [], unknown: false };
  const duty = supplyDuty({
    agent, dir, game: 'g', surface: () => surface, tick: async () => clock.ms * 0.06, now: () => clock.ms,
    board: {
      claimFuel: async (by, keys, ms) => keys.filter(() => { const c = claims.get(surface); if (c && c.by !== by && c.until > clock.ms) return false; claims.set(surface, { by, until: clock.ms + ms }); return true; }), // the holder renews, as the board does
      message: async (_f, _t, text) => { said.push(text); return {} as never; },
    },
    rows: async () => (looks++, state.rows?.map(({ store: _s, ...r }) => r)),
    store: async () => (state.unknown ? undefined : Object.fromEntries((state.rows ?? []).flatMap((r) => (r.store === undefined ? [] : [[r.item, r.store]])))),
    stops: () => ['iron-plate'],
  });
  return { duty, said, state, claims, looks: () => looks };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'supply-'));
const MIN = 60_000;
const calcite = (store: number): SupplyRow => ({ item: 'calcite', made: 0, used: 14, store });

test('calcite: told at the first reading, with the planet and agent that have more', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 };
  const mira = rig(dir, 'mira', 'vulcanus', clock), ada = rig(dir, 'ada', 'nauvis', clock);
  mira.state.rows = [{ item: 'calcite', made: 40, used: 10, store: 4000 }];
  await mira.duty.watch();
  ada.state.rows = [calcite(235)];
  await ada.duty.watch();
  assert.deepEqual(ada.said, ['Running out: calcite on nauvis: 235 in store in all nets and chests, makes 0, uses 14 a minute, 16 min left; then iron-plate stop. vulcanus has 4,000 (mira is there).']);
  assert.deepEqual(mira.said, []);
});

test('two agents on a planet: only the one with the turn speaks', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, claims = new Map<string, { by: string; until: number }>();
  const a = rig(dir, 'a', 'nauvis', clock, claims), b = rig(dir, 'b', 'nauvis', clock, claims);
  a.state.rows = b.state.rows = [calcite(235)];
  await a.duty.watch();
  await b.duty.watch();
  assert.equal(a.said.length + b.said.length, 1);
});

test('the holder looks every 3 minutes, though it asks every minute and its claim renews', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  for (let i = 0; i < 3; i++) { await r.duty.watch(); clock.ms += MIN; }
  assert.equal(r.looks(), 1);
  await r.duty.watch();
  assert.equal(r.looks(), 2);
});

test('a refill does not let the same step through again within 20 minutes; the urgent step still passes', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  const look = async (store: number, after = 3) => { r.state.rows = [calcite(store)]; await r.duty.watch(); clock.ms += after * MIN; };
  await look(235); // first line
  await look(1000); // over 30 minutes
  await look(235);
  assert.equal(r.said.length, 1);
  await look(100); // below 8: the other step
  assert.equal(r.said.length, 2);
  await look(1000);
  await look(100);
  await look(235);
  assert.equal(r.said.length, 2);
  await look(1000, 20);
  await look(100);
  assert.equal(r.said.length, 3);
});

test('swinging around zero, made 95 %, unknown store and a store never seen: silent', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  r.state.rows = [{ item: 'iron-plate', made: 95, used: 100, store: 10 }, { item: 'iron-ore', made: 50, used: 100, store: 0 }, { item: 'coal', made: 0, used: 10 }];
  await r.duty.watch();
  r.state.rows = [calcite(100)];
  r.state.unknown = true;
  clock.ms += 3 * MIN;
  await r.duty.watch();
  assert.deepEqual(r.said, []);
});

test('a store that held under 5 minutes of use for half an hour is left out', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  r.state.rows = [{ item: 'electronic-circuit', made: 96, used: 100, store: 20 }];
  for (let i = 0; i <= 10; i++) { await r.duty.watch(); clock.ms += 3 * MIN; }
  r.state.rows = [{ item: 'electronic-circuit', made: 50, used: 100, store: 20 }];
  await r.duty.watch();
  assert.deepEqual(r.said, []);
});

test('a moment of made and used alike at an empty store does not say it again', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  for (const made of [50, 100, 50]) { r.state.rows = [{ item: 'iron-plate', made, used: 100, store: 20 }]; await r.duty.watch(); clock.ms += 3 * MIN; }
  assert.equal(r.said.length, 1);
});

test('the step below 8 minutes, then silence until it lasted over 30 again; also over a restart', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 };
  let r = rig(dir, 'a', 'nauvis', clock);
  const look = async (store: number, after = 3) => { r.state.rows = [calcite(store)]; await r.duty.watch(); clock.ms += after * MIN; };
  await look(235);
  await look(200);
  assert.equal(r.said.length, 1);
  await look(100); // 7 minutes
  assert.match(r.said[1]!, /^Running out now: calcite .* 7 min left/);
  r = rig(dir, 'a', 'nauvis', clock);
  await look(60, 25);
  await look(235, 25);
  assert.deepEqual(r.said, []);
  await look(1000); // 71 minutes
  await look(235);
  assert.equal(r.said.length, 1);
});

test('a told item that is not reactor fuel, at 0 and used by nothing, is not said again', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  r.state.rows = [calcite(100)];
  await r.duty.watch();
  for (const used of [14, 0, 0, 0]) { clock.ms += 12 * MIN; r.state.rows = [{ item: 'calcite', made: 0, used, store: 0 }]; await r.duty.watch(); }
  assert.equal(r.said.length, 1);
  assert.equal(r.duty.fuel(), undefined);
});

test('the fuel line for the sender\'s own turns: there while the shortage lasts, gone when the store recovers', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  const look = async (store: number, used: number) => { r.state.rows = [{ item: 'uranium-fuel-cell', made: 0, used, store }]; await r.duty.watch(); clock.ms += 3 * MIN; };
  await look(5, 1);
  assert.equal(r.duty.fuel(), 'The nuclear reactors on nauvis will go out or are out: fuel cells made 0 and used 1 a minute. This goes before the order in hand.');
  await look(0, 0);
  assert.match(r.duty.fuel()!, /made 0 and used 0/);
  assert.equal(rig(dir, 'b', 'vulcanus', clock).duty.fuel(), undefined);
  await look(100, 1);
  assert.equal(r.duty.fuel(), undefined);
});

test('a told shortage gives no fuel line when the reading shows none: made above use with an empty store', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  const look = async (made: number, used: number) => { r.state.rows = [{ item: 'uranium-fuel-cell', made, used, store: 0 }]; await r.duty.watch(); clock.ms += 3 * MIN; };
  r.state.rows = [{ item: 'uranium-fuel-cell', made: 0, used: 1, store: 5 }];
  await r.duty.watch();
  clock.ms += 3 * MIN;
  await look(0, 1);
  assert.ok(r.duty.fuel());
  await look(2, 0.7);
  assert.equal(r.duty.fuel(), undefined);
  await look(0, 0);
  assert.match(r.duty.fuel()!, /made 0 and used 0/);
});

test('in a run (run.ts): the fuel line is at the top of the turn text', { timeout: 60_000 }, async () => {
  const dir = tmp();
  try {
    const board = new Board(path.join(dir, 'board'));
    fs.writeFileSync(path.join(board.dir, 'supply-nauvis.json'), JSON.stringify({ game: '', agent: 'a1', at: Date.now(), rows: [{ item: 'uranium-fuel-cell', made: 0, used: 2, store: 0 }], said: { 'uranium-fuel-cell': { step: 2 } } }));
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 200 } }] }));
    const { hands, memory } = fakeHands(), ctl = new AbortController(), scripted = new ScriptedModel([say('ok')]);
    let text = '';
    const tracesDir = path.join(dir, 'traces');
    const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => { text ||= JSON.stringify(a[0].messages[0]); ctl.abort(); return scripted.call(...a); } } as never;
    await executeRun({ agent: 'a1', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 100, maxSteps: 5 }, {
      model, run: 'r1', tracesDir, spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board, agentNames: ['a1'],
      connect: async () => ({ hands, close: () => {}, memory, tick: async () => 100 }) });
    assert.match(text, /"(text|content)":"The nuclear reactors on nauvis will go out or are out: fuel cells made 0 and used 2 a minute\. This goes before the order in hand\./);
    // the traced goal starts with the goal itself
    const file = fs.readdirSync(tracesDir, { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith('.jsonl') && !f.endsWith('.model.jsonl'))!;
    const spans = fs.readFileSync(path.join(tracesDir, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const traced = String(spans.find((s) => s.name === 'task').attributes['swarm.goal']);
    assert.ok(traced && !traced.startsWith('The nuclear reactors'), traced.slice(0, 200));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a store that stays at 0 is told again every 10 minutes of play, also when nothing uses it any more; recovered: no more', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  const look = async (store: number, used: number, minutes: number) => {
    for (let m = 0; m < minutes; m += 3) { r.state.rows = [{ item: 'uranium-fuel-cell', made: 0, used, store }]; await r.duty.watch(); clock.ms += 3 * MIN; }
  };
  await look(5, 1, 3); // 5 minutes left
  r.said.length = 0;
  clock.ms += 7 * MIN;
  await look(0, 1, 15); // the reactors still draw
  await look(0, 0, 15); // all out
  assert.equal(r.said.length, 3);
  for (const text of r.said) assert.match(text, /^Running out now: uranium-fuel-cell on nauvis: the nuclear reactors will go out or are out.*before every other order\. .*0 in store/);
  await look(50, 0, 30);
  assert.equal(r.said.length, 3);
});

test('at most three materials, the shortest first, and the rest the next time', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  r.state.rows = ['a', 'b', 'c', 'd'].map((item, i) => ({ item, made: 0, used: 10, store: 150 - i * 10 }));
  await r.duty.watch();
  assert.deepEqual([...r.said[0]!.matchAll(/(\w) on nauvis/g)].map((m) => m[1]), ['d', 'c', 'b']);
  clock.ms += 3 * MIN;
  await r.duty.watch();
  assert.deepEqual([...r.said[1]!.matchAll(/(\w) on nauvis/g)].map((m) => m[1]), ['a']);
});

test('exactly 20 minutes is not told', async () => {
  const dir = tmp(), r = rig(dir, 'a', 'nauvis', { ms: 1_000_000 });
  r.state.rows = [calcite(280)];
  assert.equal(minutesLeft(r.state.rows[0]!), 20);
  await r.duty.watch();
  assert.deepEqual(r.said, []);
});

test('look_production carries the table of the planet, sorted', async () => {
  const dir = tmp(), r = rig(dir, 'a', 'nauvis', { ms: 1_000_000 });
  r.state.rows = [{ item: 'coal', made: 20, used: 10, store: 5 }, calcite(235)];
  await r.duty.watch();
  const reg = r.duty.tools(new ToolRegistry().add({ name: 'look_production', description: 'x', input_schema: {}, run: async () => ({ ok: true }) } as unknown as Tool));
  const got = await reg.get('look_production')!.run({} as never, {}, undefined) as unknown as { material_stores: { rows: { item: string; minutes_left: unknown }[] } };
  assert.deepEqual(got.material_stores.rows.map((x) => [x.item, x.minutes_left]), [['calcite', 16], ['coal', 'not falling']]);
});

test('what stops: through a fluid, recycling left out', () => {
  const p = (name: string) => ({ name, amount: 1 });
  const recipes = Object.fromEntries([['molten', ['calcite'], ['molten-iron']], ['plate', ['molten-iron'], ['iron-plate']], ['x-recycling', ['calcite'], ['stone']]]
    .map(([name, i, o]) => [name, { name: name as string, categories: [], time: 1, ingredients: (i as string[]).map(p), results: (o as string[]).map(p) }]));
  assert.deepEqual(stopsOf(recipes, 'calcite', new Set(['iron-plate', 'stone'])), ['iron-plate']);
});

const makers = (full: number, of: number, rest = 'working', lacks: string[] = []): Held['makers'] =>
  Array.from({ length: of }, (_, i) => ({ name: 'assembling-machine-2', x: i * 4, y: 172.5, status: i < full ? 'full_output' : rest, lacks: i < full ? [] : lacks }));
const chest = (item: string, o: { name: string; x: number; y: number; bar?: number; mode?: string; robots?: boolean }, n: number): Held['stops'][number] =>
  ({ full: true, item, at: { k: 'chest', has: [], feeds: [], ...o }, machines: Array.from({ length: n }, () => ({ name: 'assembling-machine-2', x: 0, y: 0 })) });

test('automation science: the belt ends in a provider chest limited to one slot', () => {
  const r: Held = { makers: makers(8, 10), stops: [chest('automation-science-pack', { name: 'passive-provider-chest', x: 27.5, y: 112.5, bar: 1, mode: 'passive-provider', robots: true }, 8)] };
  assert.equal(heldText('automation-science-pack', r), '8 of 10 makers stand FULL: automation-science-pack goes into passive-provider-chest 27.5,112.5, limited to 1 slot, nobody asks the robots for more: raise the limit (limit_chest)');
});

test('chemical science: the full belt leads nowhere the robots reach', () => {
  const r: Held = { makers: makers(5, 5), stops: [{ full: true, item: 'chemical-science-pack', at: { k: 'off', name: 'transport-belt', x: 80.5, y: 172.5 }, machines: [] }] };
  assert.equal(heldText('chemical-science-pack', r), '5 of 5 makers stand FULL: belt at 80.5,172.5 is full: it ends there, no inserter takes chemical-science-pack from it');
  r.stops = [chest('chemical-science-pack', { name: 'storage-chest', x: 80.5, y: 172.5, mode: 'storage' }, 5)];
  assert.match(heldText('chemical-science-pack', r), /storage-chest 80\.5,172\.5, no robots reach it: cover it with a roboport$/);
});

test('rocket fuel: a plain chest limited to two slots, and a second cause of at most two', () => {
  const r: Held = { makers: makers(1, 3, 'item_ingredient_shortage', ['solid-fuel']), stops: [chest('rocket-fuel', { name: 'iron-chest', x: -125.5, y: 135.5, bar: 2 }, 1)] };
  const text = heldText('rocket-fuel', r);
  assert.equal(text, '1 of 3 makers stand FULL: rocket-fuel goes into iron-chest -125.5,135.5, limited to 2 slots, no robot takes from it: use a passive-provider-chest or raise the limit (limit_chest); 2 of 3 wait for solid-fuel');
  r.stops.push(chest('rocket-fuel', { name: 'iron-chest', x: -130.5, y: 135.5 }, 1));
  assert.ok(heldText('rocket-fuel', r).length <= HELD_MAX);
  assert.doesNotMatch(heldText('rocket-fuel', r), /wait for/);
});

test('all makers work: nothing is added; waiting ones are named', () => {
  assert.equal(heldText('rocket-fuel', { makers: makers(0, 3), stops: [] }), '');
  assert.equal(heldText('rocket-fuel', undefined), '');
  assert.equal(heldText('rocket-fuel', { makers: makers(0, 3, 'item_ingredient_shortage', ['solid-fuel']), stops: [] }), '3 of 3 makers wait for solid-fuel');
});

test('the line of a short item says the full makers first; the pack that science names is looked at and kept', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, looked: string[] = [], said: string[] = [];
  const full: Held = { makers: makers(1, 3), stops: [chest('rocket-fuel', { name: 'iron-chest', x: -125.5, y: 135.5, bar: 2 }, 1)] };
  const duty = supplyDuty({
    agent: 'a', dir, game: 'g', surface: () => 'nauvis', tick: async () => 0, now: () => clock.ms,
    board: { claimFuel: async (_by, keys) => keys, message: async (_f, _t, text) => { said.push(text); return {} as never; } },
    rows: async () => [{ item: 'rocket-fuel', made: 0, used: 4 }], store: async () => ({ 'rocket-fuel': 40 }),
    short: async () => 'automation-science-pack',
    held: async (item) => (looked.push(item), item === 'rocket-fuel' ? full : { makers: makers(8, 10), stops: [] }),
  });
  fs.writeFileSync(path.join(dir, 'supply-nauvis.json'), JSON.stringify({ game: 'g', agent: 'a', at: 0, rows: [], said: { 'rocket-fuel': { step: 0, had: true } } }));
  await duty.watch();
  assert.ok(said[0]!.startsWith('Running out: rocket-fuel on nauvis: 1 of 3 makers stand FULL: rocket-fuel goes into iron-chest -125.5,135.5'), said[0]);
  assert.deepEqual(looked, ['rocket-fuel', 'automation-science-pack']);
  assert.equal(duty.held('automation-science-pack'), '8 of 10 makers stand FULL: automation-science-pack is not taken from them');
  clock.ms += 3 * MIN;
  await duty.watch();
  assert.equal(looked.length, 2); // not looked at again so soon
  clock.ms += 16 * MIN;
  assert.equal(duty.held('rocket-fuel'), undefined); // old
});

/** A look that ends when the gate is opened; late is what the duty last told it. */
function gate() {
  let open = () => {};
  const g = { late: () => false, open: () => open(), wait: (late: () => boolean) => { g.late = late; return new Promise<undefined>((done) => { open = () => done(undefined); }); } };
  return g;
}

test('a look past the deadline: the message goes out, and watch() returns only when the look has ended', async () => {
  const dir = tmp(), said: string[] = [], looked: string[] = [], g = gate();
  let done = false;
  const duty = supplyDuty({
    agent: 'a', dir, game: 'g', surface: () => 'nauvis', tick: async () => 0, lookMs: 30,
    board: { claimFuel: async (_b, keys) => keys, message: async (_f, _t, text) => { said.push(text); return {} as never; } },
    rows: async () => [{ item: 'calcite', made: 0, used: 14 }, { item: 'coal', made: 0, used: 14 }],
    store: async () => ({ calcite: 235, coal: 240 }),
    held: async (item, late) => { looked.push(item); return item === 'calcite' ? g.wait(late) : undefined; },
  });
  const watching = duty.watch().then(() => { done = true; });
  await sleep(150); // well past the deadline and twice it
  assert.equal(said.length, 1);
  assert.match(said[0]!, /^Running out: calcite on nauvis: 235 in store/);
  assert.equal(g.late(), true, 'the look is told to stop');
  assert.equal(done, false);
  g.open();
  await watching;
  assert.deepEqual(looked, ['calcite'], 'no further item is looked at');
});

test('the look at the pack past its deadline: it is told to stop, and watch() returns only when it has ended', async () => {
  const dir = tmp(), g = gate();
  let done = false;
  const duty = supplyDuty({
    agent: 'a', dir, game: 'g', surface: () => 'nauvis', tick: async () => 0, lookMs: 30,
    board: { claimFuel: async (_b, keys) => keys, message: async () => ({}) as never },
    rows: async () => [{ item: 'calcite', made: 0, used: 14 }],
    store: async () => ({ calcite: 235 }),
    held: async (item, late) => (item === 'calcite' ? undefined : g.wait(late)),
    short: async () => 'automation-science-pack',
  });
  const watching = duty.watch().then(() => { done = true; });
  await sleep(150);
  assert.equal(g.late(), true);
  assert.equal(done, false);
  g.open();
  await watching;
  assert.equal(duty.held('automation-science-pack'), undefined);
});

test('the pack that science names is looked at after the message', async () => {
  const dir = tmp(), order: string[] = [];
  const duty = supplyDuty({
    agent: 'a', dir, game: 'g', surface: () => 'nauvis', tick: async () => 0,
    board: { claimFuel: async (_b, keys) => keys, message: async () => { order.push('message'); return {} as never; } },
    rows: async () => [{ item: 'calcite', made: 0, used: 14 }],
    store: async () => ({ calcite: 235 }),
    held: async (item) => { order.push(item); return undefined; },
    short: async () => 'automation-science-pack',
  });
  await duty.watch();
  assert.deepEqual(order, ['calcite', 'message', 'automation-science-pack']);
});

test('this planet looked at and found nothing wrong: another planet\'s makers are not shown', async () => {
  const dir = tmp(), clock = { ms: 1_000_000 }, r = rig(dir, 'a', 'nauvis', clock);
  const page = (surface: string, text: string) => fs.writeFileSync(path.join(dir, `supply-${surface}.json`), JSON.stringify({ game: 'g', agent: 'b', at: clock.ms, rows: [], said: {}, held: { calcite: { at: clock.ms, text } } }));
  page('vulcanus', '1 of 1 makers stand FULL');
  assert.equal(r.duty.held('calcite'), 'on vulcanus 1 of 1 makers stand FULL');
  page('nauvis', '');
  assert.equal(r.duty.held('calcite'), undefined);
});

test('the packs in store: only of science, only a fresh reading of this game', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stored-'));
  const rows = [{ item: 'utility-science-pack', made: 0, used: 74, store: 918 }, { item: 'iron-plate', made: 1, used: 1, store: 5 }, { item: 'production-science-pack', made: 1, used: 1 }];
  fs.writeFileSync(path.join(dir, 'supply-nauvis.json'), JSON.stringify({ game: 'g', agent: 'a', at: 1000, rows, said: {} }));
  assert.deepEqual(storedPacks(dir, 'g', 'nauvis', 1000 + OLD_MS), { 'utility-science-pack': 918 });
  assert.deepEqual(storedPacks(dir, 'g', 'nauvis', 1001 + OLD_MS), {});
  assert.deepEqual(storedPacks(dir, 'other', 'nauvis', 1000), {});
  assert.deepEqual(storedPacks(dir, 'g', 'vulcanus', 1000), {});
});

test('a stocked science pack that no lab used is on the page, without a warning', async () => {
  const dir = tmp(), said: string[] = [], stock: Record<string, number> = { 'utility-science-pack': 918 };
  const duty = supplyDuty({
    agent: 'a', dir, game: 'g', surface: () => 'nauvis', tick: async () => 0, now: () => 1000,
    board: { claimFuel: async (_by, keys) => keys, message: async (_f, _t, text) => { said.push(text); return {} as never; } },
    rows: async () => [],
    store: async (items) => Object.fromEntries(items.map((i) => [i, stock[i] ?? 0])),
  });
  await duty.watch();
  assert.equal(storedPacks(dir, 'g', 'nauvis', 1000)['utility-science-pack'], 918);
  assert.deepEqual(said, []);
  assert.deepEqual((duty.table() as { rows: unknown[] }).rows, []);
});
