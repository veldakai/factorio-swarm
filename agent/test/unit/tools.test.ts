// Unit tests: the tool registry, argument validation and the first tool set against a fake player.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools, ToolRegistry, validateInput, walkTo, type Tool } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

test('the default registry lists the first tool set, in a fixed order, with strict-ready schemas', () => {
  const specs = defaultTools().specs();
  assert.deepEqual(specs.map((s) => s.name), ['self_state', 'nearby_entities', 'walk_to', 'mine', 'pick_item', 'place', 'craft', 'chat', 'open_map', 'close_map', 'close_gui']);
  for (const s of specs) {
    assert.ok(s.description.length > 40, s.name);
    assert.equal((s.input_schema as any).additionalProperties, false, s.name);
  }
});

test('a tool can be added to a registry; a duplicate name is refused', () => {
  const extra: Tool = { name: 'look', description: 'x', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, run: async () => ({ ok: true }) };
  const r = defaultTools().add(extra);
  assert.equal(r.specs().at(-1)!.name, 'look');
  assert.ok(r.get('look'));
  assert.throws(() => r.add(extra), /already registered/);
  assert.equal(new ToolRegistry().get('nope'), undefined);
});

test('validateInput checks required, unknown, type, range and enum', () => {
  const s = walkTo.input_schema;
  assert.equal(validateInput(s, { x: 1, y: 2 }), null);
  assert.match(validateInput(s, { x: 1 })!, /missing "y"/);
  assert.match(validateInput(s, { x: 1, y: 2, z: 3 })!, /unknown argument "z"/);
  assert.match(validateInput(s, { x: '1', y: 2 })!, /"x" must be a number/);
  assert.match(validateInput(s, { x: 1, y: 2, tolerance: 0 })!, /out of range/);
  assert.match(validateInput(s, [])!, /object/);
  assert.match(validateInput(defaultTools().get('craft')!.input_schema, { recipe: 'x', count: 1.5 })!, /integer/);
  assert.match(validateInput(defaultTools().get('nearby_entities')!.input_schema, { names: [1] })!, /list of strings/);
});

test('handlers pass the primitive result through, including {ok: false}', async () => {
  const t = defaultTools();
  const { hands, calls } = fakeHands({ mine: async () => ({ ok: false, reason: 'not found' }) });
  assert.deepEqual(await t.get('walk_to')!.run(hands, { x: 3, y: 4 }), { ok: true, position: { x: 3, y: 4 } });
  assert.deepEqual(await t.get('mine')!.run(hands, { name: 'tree', x: 1, y: 2 }), { ok: false, reason: 'not found' });
  await t.get('place')!.run(hands, { item: 'stone-furnace', x: 5, y: 6 });
  await t.get('craft')!.run(hands, { recipe: 'iron-gear-wheel', count: 2 });
  await t.get('chat')!.run(hands, { text: 'hi' });
  await t.get('open_map')!.run(hands, {});
  await t.get('close_map')!.run(hands, {});
  await t.get('close_gui')!.run(hands, {});
  await t.get('pick_item')!.run(hands, { item: 'wood' });
  assert.deepEqual(calls.map((c) => c[0]), ['walkTo', 'mine', 'place', 'craft', 'chat', 'openMap', 'closeMap', 'closeGui', 'pickItem']);
  assert.deepEqual(calls[0][1], { x: 3, y: 4 });
  assert.deepEqual(calls[1][1], { name: 'tree', position: { x: 1, y: 2 } });
  assert.deepEqual(calls[2].slice(1), ['stone-furnace', { x: 5, y: 6 }]);
});

test('self_state and nearby_entities return compact views', async () => {
  const { hands, calls } = fakeHands();
  const t = defaultTools();
  const me: any = await t.get('self_state')!.run(hands, {});
  assert.equal(me.ok, true);
  assert.deepEqual(me.position, { x: 1, y: 2 });
  assert.equal('resolution' in me, false);
  const n: any = await t.get('nearby_entities')!.run(hands, { radius: 10, names: ['iron-ore'] });
  assert.deepEqual(n.entities, [{ name: 'iron-ore', type: 'resource', position: { x: 10, y: 5.1 }, distance: 3.1, amount: 300 }]);
  assert.equal(calls.at(-1)![1], 10);
  assert.equal((calls.at(-1)![2] as any).limit, 200); // asks for more than it shows, to count what is left out
  assert.deepEqual([n.found, n.shown, n.omitted, n.counts], [1, 1, 0, { 'iron-ore': 1 }]);
  assert.deepEqual(me.inventory, { wood: 4 });
});

test('long outputs are bounded by the tool and say what was left out', async () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ name: i % 2 ? 'tree-01' : 'iron-ore', type: 'x', position: { x: i, y: 0 }, box: {}, direction: 0, minable: true, dist: i }));
  const inv = Array.from({ length: 45 }, (_, i) => ({ name: 'item-' + i, count: i + 1 }));
  const { hands } = fakeHands({ nearby: async () => many, self: async () => ({ ...(await fakeHands().hands.self()), inventory: inv, crafting: Array.from({ length: 14 }, () => ({ recipe: 'r', count: 1 })) }) });
  const t = defaultTools();
  const n: any = await t.get('nearby_entities')!.run(hands, { limit: 5 });
  assert.deepEqual([n.found, n.found_is_a_minimum, n.shown, n.omitted, n.entities.length], [200, true, 5, 195, 5]);
  assert.deepEqual(n.counts, { 'tree-01': 100, 'iron-ore': 100 });
  assert.equal(n.entities[0].distance, 0); // nearest first, as the sense returns them
  const me: any = await t.get('self_state')!.run(hands, {});
  assert.equal(Object.keys(me.inventory).length, 30);
  assert.equal(me.inventory['item-44'], 45);
  assert.equal(me.inventory_other_items, (1 + 15) * 15 / 2);
  assert.deepEqual([me.crafting.length, me.crafting_omitted], [10, 4]);
  assert.ok(JSON.stringify(me).length < 2000);});
