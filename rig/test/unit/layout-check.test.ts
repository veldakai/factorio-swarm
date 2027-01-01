// Every layout file of the repository passes the offline checks, but for the faults that are known.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAll, checkLayout, type File } from '../../src/layout-check.ts';

/** "layout rule": how many findings. This list may only shrink: a new fault is fixed, not added. */
const KNOWN: Record<string, number> = {
  // Lines that the block takes from far off, on poles that stand already.
  'foundry-iron-nauvis power': 2, 'liquefaction-nauvis power': 1, 'red-circuits-belt-nauvis power': 13, 'refinery-nauvis power': 1,
  // `area` is smaller than what the file builds.
  'fulgora-science bounds': 1, 'fulgora-scrap bounds': 7, 'liquefaction-nauvis bounds': 85, 'refinery-nauvis bounds': 27,
  // Measured safe up to 21 tiles (fulgora-layouts.test.ts).
  'fulgora-scrap lightning': 16,
};

test('no layout file has a fault beyond the known ones, and each known one is still there', () => {
  const found: Record<string, number> = {}, texts: Record<string, string[]> = {};
  for (const f of checkAll()) {
    const k = `${f.layout} ${f.rule}`;
    found[k] = (found[k] ?? 0) + 1;
    (texts[k] ??= []).push(f.text);
  }
  for (const [k, n] of Object.entries(found)) assert.ok(n <= (KNOWN[k] ?? 0), `${k}: ${n} findings, ${KNOWN[k] ?? 0} known\n${texts[k]!.join('\n')}`);
  assert.deepEqual(found, KNOWN, 'a known fault is gone: lower or remove its line in KNOWN');
});

test('each fault a reviewer once found by hand is found', () => {
  const rules = (file: File) => [...new Set(checkLayout('made-up', file).map((f) => f.rule))];
  const ground = (entities: NonNullable<File['groups'][number]['entities']>, more: Partial<File> = {}): File => ({ surface: 'nauvis', groups: [{ name: 'g', entities }], ...more });
  assert.deepEqual(rules(ground([{ name: 'electric-furnace', x: 1.5, y: 1.5, recipe: 'iron-plate' }])), ['recipe']);
  assert.deepEqual(rules(ground([{ name: 'chemical-plant', x: 1.5, y: 1.5, recipe: 'iron-gear-wheel' }])), ['recipe']);
  assert.deepEqual(rules(ground([{ name: 'pipe', x: 0.5, y: 0.5 }, { name: 'pipe', x: 0.5, y: 0.5 }, { name: 'pype', x: 2.5, y: 0.5 }])), ['name', 'overlap']);
  assert.deepEqual(rules(ground([{ name: 'underground-belt', x: 0.5, y: 0.5, direction: 'east', type: 'input' }, { name: 'underground-belt', x: 6.5, y: 0.5, direction: 'east', type: 'output' }])), ['underground']);
  assert.deepEqual(rules(ground([{ name: 'substation', x: 0, y: 0 }, { name: 'inserter', x: 20.5, y: 0.5 }])), ['power']);
  assert.deepEqual(rules(ground([{ name: 'lightning-rod', x: 0.5, y: 0.5 }, { name: 'pipe', x: 16.5, y: 0.5 }], { surface: 'fulgora' })), ['lightning']);
  assert.deepEqual(rules(ground([{ name: 'pipe', x: 0.5, y: 0.5 }], { parts: { pipe: 2 } })), ['parts']);
  // 5900 magazines are 59 slots: one spare pipe more does not fit.
  assert.deepEqual(rules({ hub: { 'firearm-magazine': 5900 }, spares: { pipe: 1 }, groups: [{ name: 'g', rows: [] }] }), ['hub-slots']);
});
