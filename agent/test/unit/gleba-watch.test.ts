// The Gleba watch (gleba-watch.ts) and the pentapod warning (pentapod-way.ts), with fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Combat } from '../../../rig/src/combat.ts';
import { eggText, glebaWatch, NONE_TEXT } from '../../src/gleba-watch.ts';
import { pentapodWay } from '../../src/pentapod-way.ts';
import { supplyDuty } from '../../src/supply-duty.ts';
import { walkTo, validateInput, type Hands } from '../../src/tools.ts';

const T = Date.UTC(2027, 0, 2, 0, 6);
const flows = (egg: number, food: number) => [
  { item: 'pentapod-egg', made: egg, used: egg }, { item: 'nutrients', made: food, used: food },
].filter((r) => r.made || r.used);

function world(breeder = false) {
  const said: string[] = [], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gleba-')), w = { clock: T, surface: 'gleba' };
  const make = () => glebaWatch({ agent: 'kit', game: 'g', dir, now: () => w.clock, surface: () => w.surface, tick: async () => 1, breeder: () => breeder,
    board: { message: async (_f: string, _t: string, text: string) => { said.push(text); return {} as never; } } });
  const watch = make();
  const look = async (rows: ReturnType<typeof flows>, by = watch) => { await by.flows(w.surface, rows); const job = by.take(); w.clock += 180_000; return job; };
  return { w, said, look, make };
}

test('the fall of the eggs is one job, not repeated; a second fall after recovery is a job again', async () => {
  const { look, said, make } = world();
  assert.equal(await look(flows(20, 390)), undefined);
  const job = await look(flows(0, 390));
  assert.equal(job, 'Egg loop on gleba stopped: pentapod-egg made 0 a minute (was 20 at 00:06). Trace from the egg chamber back: feed chests full of spoilage, nutrients, power; playbook gleba-eggs.');
  assert.equal(await look(flows(0, 390)), undefined);
  assert.equal(await look(flows(0, 390), make()), undefined, 'the same fall, after a restart');
  assert.equal(await look(flows(7, 300)), undefined, 'recovered');
  assert.match((await look(flows(0, 300)))!, /pentapod-egg made 0 .*was 7 at/);
  assert.equal(said.length, 2);
});

test('a new egg fall is a job although the nutrients never recovered', async () => {
  const { look, said } = world();
  await look(flows(20, 400));
  assert.match((await look(flows(0, 15)))!, /pentapod-egg made 0/);
  assert.equal(await look(flows(0, 15)), undefined);
  assert.equal(await look(flows(9, 15)), undefined, 'eggs back, nutrients still down');
  assert.match((await look(flows(0, 15)))!, /pentapod-egg made 0 .*was 9 at/);
  assert.equal(said.length, 2);
});

test('nutrients below a quarter are a fall; at a quarter is none; packs are no sign', async () => {
  const { look } = world();
  await look(flows(20, 400));
  assert.equal(await look([...flows(20, 100), { item: 'agricultural-science-pack', made: 0, used: 0 }]), undefined);
  assert.equal(await look(flows(20, 24)), eggText('nutrients', 'used', 24, { n: 100, at: T + 180_000 }));
});

test('no eggs at the first look is a job once, only with a remembered breeder', async () => {
  const none = world();
  assert.equal(await none.look(flows(0, 50)), undefined);
  const bred = world(true);
  assert.equal(await bred.look(flows(0, 50)), NONE_TEXT);
  assert.equal(await bred.look(flows(0, 50)), undefined);
  assert.equal(await bred.look(flows(0, 50), bred.make()), undefined, 'after a restart');
  const later = world(true);
  await later.look(flows(5, 50));
  assert.match((await later.look(flows(0, 50)))!, /was 5 at/);
});

test('another planet says nothing', async () => {
  const { w, look } = world(true);
  await look(flows(20, 400));
  w.surface = 'nauvis';
  assert.equal(await look([]), undefined);
});

test('the supply watch hands its reading on', async () => {
  const got: unknown[] = [], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gleba-'));
  await supplyDuty({ agent: 'kit', dir, game: 'g', surface: () => 'gleba', tick: async () => 1, store: async () => ({}), rows: async () => flows(1, 3),
    board: { claimFuel: async (_a, k) => k, message: async () => ({}) as never }, read: async (surface, rows) => { got.push([surface, rows.length]); } }).watch();
  assert.deepEqual(got, [['gleba', 2]]);
});

const fight = (over: Partial<Combat> = {}) => ({ surface: 'gleba', armour: null, magazines: 0, spare: 0, position: { x: 0, y: 0 }, enemies: [], ...over }) as unknown as Combat;
const stomper = { name: 'small-stomper-pentapod', kind: 'unit', count: 2, nearest: { x: 50, y: 10 }, distance: 51 };
const LINE = [{ x: 100, y: -4 }, { x: 100, y: 4 }, { x: 104, y: 0 }, { x: 96, y: 0 }];

test('a way past pentapods warns only with neither armour nor ammunition, or where it died', () => {
  const from = { x: 0, y: 0 }, to = { x: 100, y: 0 }, way = (c: Combat, f = {}, nests: { x: number; y: number }[] = []) => pentapodWay(c, nests, from, to, f);
  assert.match(way(fight({ enemies: [stomper] }))!, /2 small-stomper-pentapod at 50, 10 and you carry no armour and no ammunition$/);
  assert.equal(way(fight({ armour: 'heavy-armor' }), {}, [{ x: 50, y: 5 }]), undefined);
  assert.equal(way(fight({ enemies: [stomper], spare: 10 })), undefined);
  assert.match(way(fight({ enemies: [stomper], armour: 'heavy-armor', spare: 10 }), { died: () => true })!, /and you died there before$/);
  assert.equal(way(fight({ enemies: [stomper], surface: 'nauvis' })), undefined);
  assert.equal(way(fight({ enemies: [{ ...stomper, nearest: { x: 50, y: 31 } }] })), undefined);
  assert.equal(way(fight({}), { died: () => true }, [{ x: -10, y: 0 }]), undefined, 'leading off from it');
  assert.equal(way(fight({ enemies: [stomper] }), { turrets: LINE, died: () => true }), undefined, 'the way home');
});

test('walk_to warns first and goes when the call accepts it', async () => {
  const walked: unknown[] = [];
  const h = { looks: { combat: async () => fight({ enemies: [stomper] }) }, self: async () => ({ position: { x: 0, y: 0 }, body_surface: 'gleba' }), walkTo: async (t: unknown) => { walked.push(t); return { ok: true, position: t }; } } as unknown as Hands;
  assert.equal(validateInput(walkTo.input_schema, { x: 100, y: 0 }), null);
  const r = await walkTo.run(h, { x: 100, y: 0 }) as { ok: boolean; reason?: string };
  assert.equal(r.ok, false);
  assert.match(r.reason!, /accept_danger true/);
  assert.equal(walked.length, 0);
  assert.equal((await walkTo.run(h, { x: 100, y: 0, accept_danger: true }) as { ok: boolean }).ok, true);
  assert.equal(walked.length, 1);
});
