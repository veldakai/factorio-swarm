// Unit: look_recipe's shaping, on the recipe data in the repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools, validateInput } from '../../src/tools.ts';
import { LOOK_TOOLS } from '../../src/tool-work.ts';
import { fakeHands } from './helpers.ts';

const tool = defaultTools().get('look_recipe')!;
const look = async (item: string): Promise<any> => {
  const { hands, calls } = fakeHands();
  const r = await tool.run(hands, { item });
  assert.deepEqual(calls, [], 'no game read and no gesture');
  return r;
};

test('it is a read, counted as a look', () => {
  assert.equal(tool.effect, 'read');
  assert.ok(LOOK_TOOLS.has('look_recipe'));
  assert.equal(validateInput(tool.input_schema, { item: 'electrolyte' }), null);
});

test('holmium-plate: a foundry or assembling machines 2 and 3, from a fluid, and never by hand; recycling is left out', async () => {
  const r = await look('holmium-plate');
  assert.deepEqual(r.recipes, [{
    recipe: 'holmium-plate', made_in: ['assembling-machine-2', 'assembling-machine-3', 'foundry'],
    ingredients: [{ name: 'holmium-solution', amount: 20, fluid: true }], products: [{ name: 'holmium-plate', amount: 1 }], seconds: 1,
  }]);
});

test('electrolyte and the electromagnetic science pack: electromagnetic plant, with the fluids marked', async () => {
  const e = (await look('electrolyte')).recipes[0];
  assert.deepEqual(e.made_in, ['electromagnetic-plant']);
  assert.deepEqual(e.ingredients, [{ name: 'stone', amount: 1 }, { name: 'heavy-oil', amount: 10, fluid: true }, { name: 'holmium-solution', amount: 10, fluid: true }]);
  const s = (await look('electromagnetic-science-pack')).recipes[0];
  assert.deepEqual(s.ingredients.map((i: any) => [i.name, !!i.fluid]), [['supercapacitor', false], ['accumulator', false], ['electrolyte', true], ['holmium-solution', true]]);
});

test('a fluid with several recipes, hand crafting, and scrap', async () => {
  const oil = await look('heavy-oil');
  assert.deepEqual(oil.recipes.map((r: any) => r.recipe), ['advanced-oil-processing', 'coal-liquefaction', 'simple-coal-liquefaction']);
  assert.ok((await look('iron-gear-wheel')).recipes.find((r: any) => r.recipe === 'iron-gear-wheel').made_in.includes('your own hands (craft)'));
  assert.deepEqual((await look('holmium-ore')).recipes.map((r: any) => [r.recipe, r.made_in.includes('recycler')]), [['scrap-recycling', true]]);
});

test('advanced-crafting is for machines only: no hands for it, hands for plain crafting', async () => {
  const hands = async (item: string) => (await look(item)).recipes.find((r: any) => r.recipe === item).made_in.includes('your own hands (craft)');
  for (const item of ['engine-unit', 'electromagnetic-plant', 'cryogenic-plant']) assert.equal(await hands(item), false, item);
  assert.equal(await hands('iron-gear-wheel'), true);
});

test('an unknown name is refused; a thing nothing makes says so', async () => {
  assert.equal((await look('holmium plate')).ok, false);
  const s = await look('scrap');
  assert.deepEqual([s.ok, s.recipes], [true, []]);
  assert.match(s.note, /mined/);
});
