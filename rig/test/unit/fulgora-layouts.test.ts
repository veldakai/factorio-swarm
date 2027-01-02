// The three layouts of the first Fulgora base: they load, nothing overlaps, and the settings named for a reader stand on the right things.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadLayout, type Layout } from '../../src/routines/build-layout.ts';
import { playbookPath } from '../../src/playbook-files.ts';

const ROOT = new URL('../../../', import.meta.url);
const NAMES = ['fulgora-start', 'fulgora-scrap', 'fulgora-science'];
const layouts = NAMES.map((n) => loadLayout(n) as Layout);
interface Row { name: string; x: number; y: number; direction?: string; recipe?: string; filter?: string; requests?: Record<string, number>; slots?: number }
const raw = NAMES.map((n) => JSON.parse(fs.readFileSync(new URL(`docs/layouts/${n}.json`, ROOT), 'utf8')) as { parts: Record<string, number>; groups: { name: string; entities: Row[] }[] });
const rows = raw.flatMap((l) => l.groups.flatMap((g) => g.entities));
const playbook = fs.readFileSync(playbookPath('fulgora-base'), 'utf8');

/** Tiles east-west and north-south as they stand; a recycler and an offshore pump turn with their direction. */
function size(e: Row): [number, number] {
  const flat = e.direction === 'east' || e.direction === 'west';
  if (e.name === 'recycler') return flat ? [4, 2] : [2, 4];
  if (e.name === 'offshore-pump') return flat ? [2, 1] : [1, 2];
  const n = ({ 'rocket-silo': 9, 'cargo-landing-pad': 8, foundry: 5, 'big-mining-drill': 5, 'electromagnetic-plant': 4, roboport: 4, 'chemical-plant': 3, 'assembling-machine-2': 3, substation: 2, accumulator: 2 } as Record<string, number>)[e.name] ?? 1;
  return [n, n];
}

test('the layouts load, each on Fulgora, and parts is the count of the entries', () => {
  for (const [i, l] of layouts.entries()) {
    assert.ok(l, NAMES[i]);
    assert.equal(l.surface, 'fulgora');
    const count: Record<string, number> = {};
    for (const e of l.groups.flatMap((g) => g.entities)) count[e.name] = (count[e.name] ?? 0) + 1;
    assert.deepEqual(count, raw[i]!.parts, NAMES[i]);
  }
});

test('nothing of the three layouts stands on another thing', () => {
  const taken = new Map<string, string>();
  for (const e of rows) {
    const [w, h] = size(e), what = `${e.name}@${e.x},${e.y}`;
    for (let x = e.x - w / 2 + 0.5; x < e.x + w / 2; x++) for (let y = e.y - h / 2 + 0.5; y < e.y + h / 2; y++) {
      const k = `${x},${y}`;
      assert.equal(taken.get(k), undefined, `${what} on ${taken.get(k)}`);
      taken.set(k, what);
    }
  }
});

test('the start holds no roboport: build_layout builds a group with one before all others', () => {
  assert.ok(!raw[0]!.groups.some((g) => g.entities.some((e) => e.name === 'roboport')));
});

test('what is built first of the scrap line has power: each roboport and station lies in the supply area of a substation the playbook builds before it', () => {
  const [start, scrap] = [raw[0]!, raw[1]!];
  const call = (layout: string, from: number) => playbook.indexOf(`\`build_layout\` ${layout}, \`from\` "${from}"`);
  const first = call('fulgora-scrap', 1);
  assert.ok(first > 0);
  const calls = [...playbook.slice(0, first).matchAll(/`from` "(\d+)", `groups` (\d+)/g)]; // before it only fulgora-start is built
  const built = new Set(calls.flatMap((m) => Array.from({ length: Number(m[2]) }, (_, k) => Number(m[1]) + k)));
  assert.deepEqual([...built].sort(), start.groups.map((_, k) => k + 1), 'the playbook builds every group of fulgora-start, before the roboport');
  const REACH = 9; // tiles from the centre of a substation to the edge of its square (supply_area_distance)
  const substations = start.groups.flatMap((g) => g.entities).filter((e) => e.name === 'substation');
  const powered = (e: Row) => { const [w, h] = size(e); return substations.some((s) => Math.abs(e.x - s.x) < REACH + w / 2 && Math.abs(e.y - s.y) < REACH + h / 2); };
  const users = scrap.groups.filter((g) => g.name === 'roboport' || g.name === 'stations').flatMap((g) => g.entities).filter((e) => e.name === 'roboport' || e.name === 'fast-inserter');
  assert.equal(users.length, 13);
  for (const e of users) assert.ok(powered(e), `${e.name} at ${e.x}, ${e.y}`);
});

test('the spare recycler stands on its place in the scrap line and drops into its chest, where the mine belt comes', () => {
  assert.ok(playbook.includes('recycler at -78, 57, direction east, the chest at -75.5, 56.5'));
  const scrap = raw[1]!.groups.flatMap((g) => g.entities);
  assert.ok(scrap.some((e) => e.name === 'recycler' && e.x === -78 && e.y === 57 && e.direction === 'east'));
  assert.ok(scrap.some((e) => e.name === 'fast-transport-belt' && e.x === -75.5 && e.y === 56.5));
});

test('12 filters, one for each thing scrap gives; all but the holmium chest of the sort are emptied by robots', () => {
  assert.equal(rows.filter((e) => e.filter).length, 12);
  assert.equal(new Set(rows.flatMap((e) => (e.filter ? [e.filter] : []))).size, 12);
  const stations = raw[1]!.groups.find((g) => g.name === 'stations')!.entities;
  assert.deepEqual(stations.filter((e) => e.name === 'passive-provider-chest').map((e) => `${e.x}, ${e.y}`), ['-88.5, 42.5']);
  assert.equal(stations.filter((e) => e.name === 'active-provider-chest').length, 11);
});

test('no return belt: the only belt row north of the mine belt is the sort belt', () => {
  const belts = raw[1]!.groups.find((g) => g.name === 'sort belt')!.entities;
  assert.ok(belts.length > 0 && belts.every((e) => e.name === 'fast-transport-belt' && e.y === 44.5 && e.direction === 'east'));
});

test('12 destroyers: two recyclers pouring into each other, one inserter from a requester chest that asks for nothing yet', () => {
  const groups = raw[1]!.groups.filter((g) => g.name.startsWith('destroyers'));
  const parts = groups.flatMap((g) => g.entities);
  const at = (name: string, x: number, y: number) => parts.find((e) => e.name === name && e.x === x && e.y === y);
  const tops = parts.filter((e) => e.name === 'recycler' && e.direction === 'south');
  assert.equal(tops.length, 12);
  for (const a of tops) {
    assert.ok(at('recycler', a.x, a.y + 4)?.direction === 'north', `partner of ${a.x}, ${a.y}`);
    const ins = parts.filter((e) => e.name === 'fast-inserter' && Math.abs(e.x - a.x) === 1.5 && Math.abs(e.y - a.y) === 0.5);
    assert.equal(ins.length, 1);
    const side = Math.sign(ins[0]!.x - a.x);
    assert.equal(ins[0]!.direction, side > 0 ? 'east' : 'west');
    assert.ok(at('requester-chest', ins[0]!.x + side, ins[0]!.y));
  }
  assert.ok(parts.every((e) => !e.requests), 'a request before the wire would destroy without a cap');
});

test('the inserters of the first two destroyers are within wire reach of the roboport', () => {
  const port = raw[1]!.groups[0]!.entities[0]!;
  const near = raw[1]!.groups.find((g) => g.name.startsWith('destroyers: gears'))!.entities.filter((e) => e.name === 'fast-inserter');
  assert.equal(near.length, 2);
  for (const e of near) assert.ok(Math.hypot(e.x - port.x, e.y - port.y) <= 9, `${e.x}, ${e.y}`);
});

test('lightning rods: the destroyers and the supply within 15 tiles of one, all else of start and scrap within the 21 measured safe', () => {
  const both = raw.slice(0, 2).flatMap((l) => l.groups.flatMap((g) => g.entities));
  const rods = both.filter((e) => e.name === 'lightning-rod');
  const north = raw[1]!.groups.filter((g) => g.name === 'destroyers: the other ten' || g.name === 'plates and circuits').flatMap((g) => g.entities);
  assert.equal(north.length, 58);
  for (const e of both) assert.ok(rods.some((r) => Math.hypot(e.x - r.x, e.y - r.y) <= (north.some((n) => n.x === e.x && n.y === e.y) ? 15 : 21)), `${e.name} at ${e.x}, ${e.y}`);
});

test('the destroyers and the supply lie in the logistic square of the roboport, and storage chests are built before any belt', () => {
  const groups = raw[1]!.groups;
  const port = groups[0]!.entities[0]!;
  const served = groups.flatMap((g) => g.entities).filter((e) => e.name.endsWith('-chest'));
  for (const e of served) assert.ok(Math.abs(e.x - port.x) < 25 && Math.abs(e.y - port.y) < 25, `${e.name} at ${e.x}, ${e.y}`);
  const first = (name: string) => groups.findIndex((g) => g.entities.some((e) => e.name === name));
  assert.ok(first('storage-chest') >= 0 && first('storage-chest') < first('fast-transport-belt'));
});

test('the playbook crafts the parts of the scrap layout that the start does not already have', () => {
  const crafted = (name: string) => [...playbook.slice(playbook.indexOf('## B.')).matchAll(new RegExp(`(\\d+) ${name}\\b`, 'g'))].reduce((n, m) => n + Number(m[1]), 0);
  const parts = raw[1]!.parts;
  for (const name of ['fast-inserter', 'passive-provider-chest', 'active-provider-chest', 'requester-chest', 'accumulator']) assert.equal(crafted(name), parts[name], name);
  assert.equal(crafted('recycler'), parts.recycler! - 1, 'the spare recycler stands already');
  assert.equal(crafted('fast-transport-belt'), parts['fast-transport-belt']);
  assert.ok(playbook.includes(`4 substation, 1 roboport, ${parts['storage-chest']! + 1} storage-chest`), 'and one for the parts');
  assert.equal(parts.substation, 4);
  assert.equal(raw[0]!.parts['lightning-rod']! + parts['lightning-rod']!, Number(/lightning-rod (\d+)/.exec(playbook)![1]));
});

test('the playbook names every group of the science block and leaves to build_layout what it sets', () => {
  for (const g of raw[2]!.groups) assert.ok(playbook.includes(g.name), g.name);
  for (const e of rows.filter((r) => r.requests)) assert.equal(e.name, 'requester-chest');
  assert.doesNotMatch(playbook, /`(set_filter|chest_request|limit_chest)`/);
  const slots = (at: string) => rows.find((r) => `${r.x}, ${r.y}` === at)?.slots;
  assert.deepEqual(['-60.5, 47.5', '-64.5, 47.5'].map(slots), [1, 1]);
  assert.ok(playbook.replace(/^short: .*\n/m, '').split(/\s+/).length < 1050); // the index's short line is not counted
});

test('the spare recycler is fed enough for the iron plates and green circuits of all parts crafted by hand', () => {
  const b = playbook.slice(playbook.indexOf('## B.'));
  const crafted = (name: string) => [...playbook.matchAll(new RegExp(`(\\d+) ${name}\\b`, 'g'))].reduce((n, m) => n + Number(m[1]), 0);
  const inB = (name: string) => [...b.matchAll(new RegExp(`(\\d+) ${name}\\b`, 'g'))].reduce((n, m) => n + Number(m[1]), 0);
  const storage = Number(/(\d+) storage-chest, 1 cargo-landing-pad/.exec(playbook)![1]);
  // Recipes of 2.1.28: a fast inserter with its inserter takes 3 plates and 3 circuits, two fast belts 1 plate, a logistic chest 3 circuits, an accumulator 2 plates.
  const inserters = inB('fast-inserter');
  const chests = inB('passive-provider-chest') + inB('active-provider-chest') + inB('requester-chest') + storage;
  const plates = 3 * inserters + Math.ceil(inB('fast-transport-belt') / 2) + 2 * inB('accumulator');
  const circuits = 3 * inserters + 3 * chests;
  assert.deepEqual([plates, circuits], [274, 192]);
  const gears = /(\d+) iron-gear-wheel (\w+) times/.exec(playbook)!;
  const fed = Number(gears[1]) * ({ four: 4, five: 5, six: 6 } as Record<string, number>)[gears[2]!]!;
  const units = Number(/then (\d+) processing-unit/.exec(playbook)![1]);
  // Recycling gives back a quarter: half a plate for a gear, five circuits for a processing unit.
  const sent = crafted('iron-plate') - Number(/\((\d+) iron-plate\)/.exec(playbook)![1]);
  assert.equal(sent, 60);
  assert.ok(sent + fed / 2 >= plates, `${sent + fed / 2} plates for ${plates}`);
  assert.ok(units * 5 >= circuits, `${units * 5} circuits for ${circuits}`);
});
