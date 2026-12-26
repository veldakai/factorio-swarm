// The three layouts of the first Fulgora base: they load, nothing overlaps, and the settings named for a reader stand on the right things.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadLayout, type Layout } from '../../src/routines/build-layout.ts';

const ROOT = new URL('../../../', import.meta.url);
const NAMES = ['fulgora-start', 'fulgora-scrap', 'fulgora-science'];
const layouts = NAMES.map((n) => loadLayout(n) as Layout);
interface Row { name: string; x: number; y: number; direction?: string; recipe?: string; filter?: string; requests?: Record<string, number> }
const raw = NAMES.map((n) => JSON.parse(fs.readFileSync(new URL(`docs/layouts/${n}.json`, ROOT), 'utf8')) as { parts: Record<string, number>; groups: { name: string; entities: Row[] }[] });
const rows = raw.flatMap((l) => l.groups.flatMap((g) => g.entities));
const playbook = fs.readFileSync(new URL('playbooks/fulgora-base.md', ROOT), 'utf8');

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

test('16 filters, one item each, in the order the playbook gives', () => {
  const at = (y: number) => rows.filter((e) => e.filter && e.y === y).sort((a, b) => a.x - b.x).map((e) => e.filter).join(', ');
  assert.equal(rows.filter((e) => e.filter).length, 16);
  assert.equal(new Set(rows.flatMap((e) => (e.filter ? [e.filter] : []))).size, 16);
  assert.ok(playbook.includes(`y 43.5: ${at(43.5)}\n`));
  assert.ok(playbook.includes(`y 45.5: ${at(45.5)}\n`));
});

test('the playbook names every chest with requests, each item with its number, and every group of the science block', () => {
  for (const e of rows.filter((r) => r.requests)) {
    assert.equal(e.name, 'requester-chest');
    assert.ok(playbook.includes(`${e.x}, ${e.y}`), `${e.x}, ${e.y}`);
    for (const [item, n] of Object.entries(e.requests!)) assert.ok(playbook.includes(`${item} ${n}`), `${item} ${n}`);
  }
  for (const g of raw[2]!.groups) assert.ok(playbook.includes(g.name), g.name);
  assert.ok(playbook.split(/\s+/).length < 900);
});
