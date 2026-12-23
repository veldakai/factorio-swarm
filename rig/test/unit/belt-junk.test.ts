import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, sourceText, type End, type Taker } from '../../src/belt-junk.ts';

const taker = (name: string, takes: Taker['takes'], waiting: boolean): Taker => ({ name, x: 0, y: 0, takes, waiting });
const tail = (...items: string[][]) => items.map((i, k) => ({ x: 0.5 + k, y: -58, items: i }));
const inserter = (from: string, ...items: string[]) => ({ name: 'inserter', x: 3, y: 4, from, items });

test('a boiler at the end of a coal belt: ore and gears stand on the last tiles', () => {
  const [j] = judge([{ tail: tail(['iron-ore'], ['iron-gear-wheel'], ['iron-ore', 'coal'], ['coal']), takers: [taker('boiler', ['coal'], true)], sources: [inserter('assembling-machine-1', 'iron-gear-wheel'), inserter('wooden-chest', 'copper-ore')] }]);
  assert.deepEqual(j!.foreign, ['iron-gear-wheel', 'iron-ore']);
  assert.deepEqual(j!.at, { x: 0.5, y: -58 });
  assert.deepEqual(j!.from, { x: 2.5, y: -58 }, 'the clean tile upstream stays');
  assert.equal(sourceText(j!.sources), 'the inserter at 3, 4 (from assembling-machine-1)');
});

test('brick and steel at the end of the plate belt stop the green science inserter machine', () => {
  const jams = judge([{ tail: tail(['stone-brick'], ['steel-plate']), takers: [taker('assembling-machine-1', [], true)], sources: [] }]);
  assert.deepEqual(jams[0]!.foreign, ['steel-plate', 'stone-brick']);
});

test('steel dropped on the iron plate belt, copper on the gear lane', () => {
  assert.equal(judge([{ tail: tail(['steel-plate', 'iron-plate']), takers: [taker('assembling-machine-1', ['iron-plate'], true)], sources: [] }]).length, 1);
  assert.deepEqual(judge([{ tail: tail(['iron-gear-wheel', 'copper-plate']), takers: [taker('assembling-machine-1', ['iron-gear-wheel'], true)], sources: [] }])[0]!.foreign, ['copper-plate']);
});

test('healthy: a full coal belt with all fed, a smelting row with ore and coal lanes', () => {
  const full: End = { tail: tail(['coal'], ['coal'], ['coal']), takers: [taker('boiler', ['coal'], false), taker('stone-furnace', ['coal'], false)], sources: [] };
  const row: End = { tail: tail(['coal', 'iron-ore'], ['coal', 'iron-ore']), takers: [taker('stone-furnace', ['coal', 'iron-ore'], true)], sources: [] };
  assert.deepEqual(judge([full, row]), []);
});

test('not reported: a stub, a chest downstream, nobody waiting', () => {
  const t = tail(['iron-ore']);
  assert.deepEqual(judge([{ tail: t, takers: [], sources: [] }, { tail: t, takers: [taker('wooden-chest', 'any', false), taker('boiler', [], true)], sources: [] }, { tail: t, takers: [taker('boiler', [], false)], sources: [] }]), []);
});

test('the front: foreign on the third tile counts, on the fourth it does not', () => {
  const end = (k: number): End => ({ tail: tail(...Array.from({ length: 5 }, (_, n) => [n === k ? 'iron-ore' : 'coal'])), takers: [taker('boiler', ['coal'], true)], sources: [] });
  assert.equal(judge([end(2)]).length, 1);
  assert.equal(judge([end(3)]).length, 0);
});
