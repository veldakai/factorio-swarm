// Every layout file of the repository passes the offline checks, but for the faults that are known.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAll, checkLayout, type File } from '../../src/layout-check.ts';

/** "layout rule where". This list may only shrink: a new fault is fixed, not added. */
const KNOWN: string[] = [
  // Lines that the block takes from far off, on poles that stand already.
  'foundry-iron-nauvis power fast-inserter -69.5,134.5',
  'foundry-iron-nauvis power fast-inserter -69.5,136.5',
  'liquefaction-nauvis power roboport -178,71',
  'red-circuits-belt-nauvis power fast-inserter -170.5,158.5',
  'red-circuits-belt-nauvis power fast-inserter -169.5,158.5',
  'red-circuits-belt-nauvis power fast-inserter -168.5,158.5',
  'red-circuits-belt-nauvis power fast-inserter -167.5,160.5',
  'red-circuits-belt-nauvis power fast-inserter -168.5,160.5',
  'red-circuits-belt-nauvis power fast-inserter -174.5,160.5',
  'red-circuits-belt-nauvis power fast-inserter -175.5,160.5',
  'red-circuits-belt-nauvis power fast-inserter -233.5,169.5',
  'red-circuits-belt-nauvis power fast-inserter -229.5,169.5',
  'red-circuits-belt-nauvis power fast-inserter -225.5,169.5',
  'red-circuits-belt-nauvis power fast-inserter -221.5,169.5',
  'red-circuits-belt-nauvis power fast-inserter -217.5,169.5',
  'red-circuits-belt-nauvis power fast-inserter -201.5,169.5',
  'refinery-nauvis power fast-inserter -116.5,93.5',
];

test('no layout file has a fault beyond the known ones, and each known one is still there', () => {
  const found = checkAll();
  const key = (f: (typeof found)[number]) => `${f.layout} ${f.rule} ${f.where}`;
  const fresh = found.filter((f) => !KNOWN.includes(key(f))).map((f) => `${key(f)}: ${f.text}`);
  assert.deepEqual(fresh, []);
  assert.deepEqual(found.map(key).sort(), [...KNOWN].sort(), 'a known fault is gone: remove its line from KNOWN');
});

test('each fault a reviewer once found by hand is found', () => {
  const rules = (file: File) => [...new Set(checkLayout('made-up', file).map((f) => f.rule))];
  const ground = (entities: NonNullable<File['groups'][number]['entities']>, more: Partial<File> = {}): File => ({ surface: 'nauvis', groups: [{ name: 'g', entities }], ...more });
  assert.deepEqual(rules(ground([{ name: 'electric-furnace', x: 1.5, y: 1.5, recipe: 'iron-plate' }])), ['recipe']);
  assert.deepEqual(rules(ground([{ name: 'chemical-plant', x: 1.5, y: 1.5, recipe: 'iron-gear-wheel' }])), ['recipe']);
  assert.deepEqual(rules(ground([{ name: 'pipe', x: 0.5, y: 0.5 }, { name: 'pipe', x: 0.5, y: 0.5 }, { name: 'pype', x: 2.5, y: 0.5 }])), ['name', 'overlap']);
  assert.deepEqual(rules(ground([{ name: 'underground-belt', x: 0.5, y: 0.5, direction: 'east', type: 'input' }, { name: 'underground-belt', x: 6.5, y: 0.5, direction: 'east', type: 'output' }])), ['underground']);
  assert.deepEqual(rules(ground([{ name: 'substation', x: 0, y: 0 }, { name: 'inserter', x: 20.5, y: 0.5 }])), ['power']);
  // A rod covers 21 tiles, and 15 in a destroyer group: at the limit and one beyond.
  const rod = (x: number, group = 'g'): File => ({ surface: 'fulgora', groups: [{ name: group, entities: [{ name: 'lightning-rod', x: 0.5, y: 0.5 }, { name: 'pipe', x, y: 0.5 }] }] });
  assert.deepEqual(rules(rod(21.5)), []);
  assert.deepEqual(rules(rod(22.5)), ['lightning']);
  assert.deepEqual(rules(rod(15.5, 'destroyers: more')), []);
  assert.deepEqual(rules(rod(16.5, 'destroyers: more')), ['lightning']);
  // A ship's part off the foundation; a collector may hang over.
  const ship = (name: string): File => ({ tiles: 100, groups: [{ name: 'g', rows: [{ name, x: 20.5, y: 0.5 }] }] });
  assert.deepEqual(rules(ship('pipe')), ['bounds']);
  assert.deepEqual(rules(ship('asteroid-collector')), []);
  assert.deepEqual(rules(ground([{ name: 'pipe', x: 0.5, y: 0.5 }], { parts: { pipe: 2 } })), ['parts']);
  // 5900 magazines are 59 slots: one spare pipe more does not fit.
  assert.deepEqual(rules({ hub: { 'firearm-magazine': 5900 }, spares: { pipe: 1 }, groups: [{ name: 'g', rows: [] }] }), ['hub-slots']);
});
