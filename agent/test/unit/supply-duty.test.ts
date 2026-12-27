import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { minutesLeft, stopsOf, supplyDuty, type SupplyRow } from '../../src/supply-duty.ts';
import { ToolRegistry, type Tool } from '../../src/tools.ts';

function rig(dir: string, agent: string, surface: string, clock: { ms: number }, claims = new Map<string, { by: string; until: number }>()) {
  let looks = 0;
  const said: string[] = [];
  const state: { rows: SupplyRow[] | undefined; unknown: boolean } = { rows: [], unknown: false };
  const duty = supplyDuty({
    agent, dir, game: 'g', surface: () => surface, tick: async () => 0, now: () => clock.ms,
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
