// Unit tests: the tool registry, argument validation and every tool against a fake player with fake looks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../../src/loop.ts';
import { buildLayoutTool, defaultTools, hasDied, ToolRegistry, validateInput, walkTo, type Tool } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';
import { gatherTool, placeMakingRoom, type Hands } from '../../src/tools.ts';
import { seenLying } from '../../src/seen-lying.ts';
import { Memory as LookMemory } from '../../../rig/src/memory.ts';

const run = (name: string, h: any, input: Record<string, unknown> = {}): Promise<any> => defaultTools().get(name)!.run(h, input);

test('the default registry lists the tool set in a fixed order, with strict-ready schemas', () => {
  const specs = defaultTools().specs();
  assert.deepEqual(specs.map((s) => s.name), [
    'glance', 'look_inventory', 'look_around', 'look_at', 'look_map', 'find_on_map', 'area_status', 'look_soil', 'look_patch_richness', 'look_crafting', 'look_research', 'look_recipe', 'plan_rate',
    'walk_to', 'mine', 'gather', 'pick_item', 'place', 'rotate', 'pick_up_entity', 'place_inserter', 'lay_belt', 'clear_belt', 'build_plan', 'build_layout', 'upgrade', 'build_ghosts', 'route_belt', 'long_belt', 'route_pipe', 'build_smelter', 'build_mine', 'build_assemblers', 'build_coal_feed', 'setup_power', 'fix_power', 'craft', 'cancel_craft', 'chat', 'open_map', 'close_map', 'close_gui', 'limit_chest', 'set_filter', 'check_freshness', 'set_spoil_priority', 'wire', 'train', 'look_robots',
    'open_entity', 'read_opened', 'insert_into', 'take_from', 'pick_from_slot', 'put_in_slot', 'refuel_round',
    'look_technologies', 'start_research', 'set_recipe', 'feed_lab', 'look_production', 'gap_report', 'wait_until', 'finish_task', 'look_shore', 'look_threats', 'fight', 'clear_nest', 'look_by_hand', 'gear_up', 'repair_area', 'launch_rocket', 'platform_build', 'base_layout', 'orbital_drop', 'platform_go', 'ship_status', 'pad_request', 'ship_request', 'ship_wait', 'silo_auto', 'turret_targets', 'chest_request', 'bag_request', 'mall_cell', 'robot_build', 'laser_strike', 'remove_ghosts', 'robot_remove', 'drive_to', 'tank_nest', 'kill_demolisher', 'board_platform', 'drop_to_planet', 'rail_bridge', 'artillery_aim', 'artillery_auto', 'open_playbook']);
  for (const s of specs) {
    assert.ok(s.description.length > 40, s.name);
    assert.equal((s.input_schema as any).additionalProperties, false, s.name);
  }
  assert.ok(!specs.some((s) => s.name === 'self_state' || s.name === 'nearby_entities'));
});

// The keywords a strict tool schema may use (docs: build-with-claude/structured-outputs/schema-rules). Numeric bounds,
// string lengths, oneOf and the like are a 400 from the API, so a new tool cannot use them: bounds go through bounded().
const PROP_KEYS = new Set(['type', 'description', 'enum', 'items']);
const OBJECT_KEYS = new Set(['type', 'properties', 'required', 'additionalProperties']);
const MAX_OPTIONAL = 24; // optional parameters across all schemas of a request

test('every registered schema uses only the keywords strict tools accept, and stays within the API complexity limits', () => {
  let optional = 0;
  for (const s of defaultTools().specs()) {
    const sch = s.input_schema as any;
    assert.deepEqual(Object.keys(sch).filter((k) => !OBJECT_KEYS.has(k)), [], `${s.name}: schema keywords`);
    assert.equal(sch.type, 'object', s.name);
    assert.equal(sch.additionalProperties, false, s.name);
    for (const r of sch.required) assert.ok(r in sch.properties, `${s.name}: required "${r}" is not a property`);
    optional += Object.keys(sch.properties).length - sch.required.length;
    for (const [k, p] of Object.entries<any>(sch.properties)) {
      assert.deepEqual(Object.keys(p).filter((x) => !PROP_KEYS.has(x)), [], `${s.name}.${k}: keywords`);
      assert.ok(['string', 'number', 'integer', 'boolean', 'array'].includes(p.type), `${s.name}.${k}: type`); // no unions
      assert.ok(typeof p.description === 'string' && p.description.length > 5, `${s.name}.${k}: description`);
    }
  }
  assert.ok(optional <= MAX_OPTIONAL, `${optional} optional parameters`);
});

test('bounds are stated in the description and enforced at exactly the boundary values', () => {
  const s = walkTo.input_schema;
  assert.match((s.properties.tolerance as any).description, /Between 0\.3 and 20\./);
  assert.equal(validateInput(s, { x: 1, y: 2, tolerance: 0.3 }), null);
  assert.equal(validateInput(s, { x: 1, y: 2, tolerance: 20 }), null);
  assert.match(validateInput(s, { x: 1, y: 2, tolerance: 0.29 })!, /out of range \(0\.3 to 20\)/);
  assert.match(validateInput(s, { x: 1, y: 2, tolerance: 20.01 })!, /out of range/);
  const c = defaultTools().get('craft')!.input_schema;
  assert.equal(validateInput(c, { recipe: 'r', count: 100 }), null);
  assert.match(validateInput(c, { recipe: 'r', count: 101 })!, /out of range/);
});

test('a tool can be added to a registry; a duplicate name is refused', () => {
  const extra: Tool = { name: 'extra', description: 'x', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, run: async () => ({ ok: true }) };
  const r = defaultTools().add(extra);
  assert.equal(r.specs().at(-1)!.name, 'extra');
  assert.ok(r.get('extra'));
  assert.throws(() => r.add(extra), /already registered/);
  assert.equal(new ToolRegistry().get('nope'), undefined);
});

test('wait_until: max_seconds 150 is accepted, 151 refused, and the declared duration follows', () => {
  const t = defaultTools().get('wait_until')!;
  const w = { until: 'seconds', what: '', where: '', count: 0 };
  assert.equal(validateInput(t.input_schema, { ...w, max_seconds: 150 }), null);
  assert.match(validateInput(t.input_schema, { ...w, max_seconds: 151 })!, /out of range \(1 to 150\)/);
  assert.equal(t.deadlineSeconds!({ ...w, max_seconds: 150 }), 150 + 60);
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
  assert.equal(validateInput(defaultTools().get('look_inventory')!.input_schema, { refresh: true }), null);
  assert.match(validateInput(defaultTools().get('look_inventory')!.input_schema, { refresh: 'yes' })!, /boolean/);
});

test('glance shows only what the HUD shows: no inventory, no entities', async () => {
  const { hands, calls } = fakeHands();
  const g = await run('glance', hands);
  assert.deepEqual(Object.keys(g).sort(), ['cursor', 'health', 'map_open', 'mining', 'ok', 'opened', 'position', 'walking', 'you_stand_on']);
  assert.deepEqual(g.position, { x: 1, y: 2 });
  assert.equal(g.map_open, false);
  assert.deepEqual(calls.map((c) => c[0]), ['self']); // no look, no gesture
});

test('a look tool returns the age and whether it was remembered, and honours refresh', async () => {
  const { hands, calls } = fakeHands();
  const a = await run('look_inventory', hands);
  assert.deepEqual([a.ok, a.remembered, a.age_ticks], [true, false, 0]);
  assert.deepEqual(a.items, { wood: 5, stone: 9 }); // summed by name
  const b = await run('look_inventory', hands);
  assert.equal(b.remembered, true);
  assert.equal(b.age_ticks, 30);
  const c = await run('look_inventory', hands, { refresh: true });
  assert.deepEqual([c.remembered, c.age_ticks], [false, 0]);
  assert.deepEqual(calls.filter((x) => x[0] === 'looks.inventory').map((x) => (x[1] as any).refresh), [undefined, undefined, true]);
});

test('every look tool answers with age and passes its arguments to the look', async () => {
  const { hands, calls } = fakeHands();
  for (const [name, input] of [
    ['look_around', {}], ['look_at', { x: 3, y: 3, name: 'wooden-chest' }], ['look_map', { x1: 100, y1: 60, x2: 0, y2: 0 }],
    ['look_patch_richness', { resource: 'iron-ore', x: 10, y: 5 }], ['look_crafting', {}], ['look_research', {}],
    ['look_technologies', {}],
  ] as [string, Record<string, unknown>][]) {
    const r = await run(name, hands, input);
    assert.equal(r.ok, true, name);
    assert.equal(r.remembered, false, name);
    assert.equal(typeof r.age_ticks, 'number', name);
  }
  assert.deepEqual(calls.find((c) => c[0] === 'looks.at')!.slice(1), [{ name: 'wooden-chest', position: { x: 3, y: 3 } }, { refresh: undefined, onIt: true }]);
  assert.deepEqual(calls.find((c) => c[0] === 'looks.map')![1], { left_top: { x: 0, y: 0 }, right_bottom: { x: 100, y: 60 } }); // corners in any order
  assert.deepEqual(calls.find((c) => c[0] === 'looks.richness')![1], { resource: 'iron-ore', centroid: { x: 10, y: 5 } });
  assert.equal((await run('look_patch_richness', hands, { resource: 'iron-ore', x: 10, y: 5 })).amount, 1234);
  assert.deepEqual((await run('look_research', hands)).research, { name: 'automation', progress: 0.25 });
});

test('look_around lists nearest first with counts by name; look_at and look_map are summarised', async () => {
  const { hands } = fakeHands();
  const a = await run('look_around', hands, { limit: 1 });
  assert.deepEqual([a.found, a.entities.length, a.entities_omitted], [2, 1, 1]);
  assert.equal(a.entities[0].name, 'tree-01');
  assert.deepEqual(a.counts, { 'iron-ore': 1, 'tree-01': 1 });
  assert.deepEqual(a.patches, [{ resource: 'iron-ore', tiles: 40, centroid: { x: 10, y: 5 } }]);
  const m = await run('look_map', hands, { x1: 0, y1: 0, x2: 100, y2: 60 });
  assert.deepEqual(m.patches, [{ resource: 'coal', tiles: 20, centroid: { x: 40.3, y: 20 } }]);
  const at = await run('look_at', hands, { x: 3, y: 3 });
  assert.deepEqual(at.contents, [{ name: 'wood', count: 10 }]);
});

test('look_shore needs no coordinates: spots with facing, stand tile and walk, the one without a way on foot marked; it is a read; no shore says what to do', async () => {
  const { hands, calls } = fakeHands();
  const r = await run('look_shore', hands, {});
  assert.ok(calls.some((c) => c[0] === 'looks.shoreNearest'));
  assert.deepEqual(r.spots, [
    { x: 12.5, y: 20.5, facing: 'south', stand_x: 12.5, stand_y: 18.5, distance: 3.2, walk_tiles: 21, reachable: true },
    { x: 30.5, y: 20.5, facing: 'north', stand_x: 30.5, stand_y: 22.5, distance: 25, walk_tiles: null, reachable: false }]);
  assert.deepEqual(Object.keys(r).sort(), ['age_ticks', 'ok', 'remembered', 'seconds', 'seen_at_tick', 'spots', 'steps']);
  assert.equal(defaultTools().get('look_shore')!.effect, 'read');
  const none = (advice: string, spots: unknown[] = []) => fakeHands({}, { shoreNearest: async () => ({ ok: true, value: { steps: 3, seconds: 20, radius: 150, water: 0, spots, advice }, tick: 1, ageTicks: 0, remembered: false }) }).hands;
  const d = await run('look_shore', none('no water charted within 150 tiles of 0,0: walk east, then look_shore again'), {});
  assert.ok(!d.ok && /no water charted within 150/.test(d.reason) && !d.spots, JSON.stringify(d));
  const island = await run('look_shore', none('water is charted but no shore there can be walked to', [{ position: { x: 1.5, y: 1.5 }, direction: 'south', stand: { x: 1.5, y: -0.5 }, distance: 4, walk: null }]), {});
  assert.ok(!island.ok && island.spots[0].reachable === false, JSON.stringify(island));
});

test('long look outputs are bounded and say what was left out', async () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ name: i % 2 ? 'tree-01' : 'iron-ore', type: 'x', position: { x: i, y: 0 }, box: {}, direction: 0, minable: true, dist: 200 - i }));
  const inv = Array.from({ length: 45 }, (_, i) => ({ name: 'item-' + i, count: i + 1 }));
  const chest = Array.from({ length: 60 }, (_, i) => ({ slot: i + 1, name: 'x' + i, count: 1 }));
  const { hands } = fakeHands({ opened: async () => ({ name: 'c', type: 'container', position: { x: 0, y: 0 }, status: 'normal', recipe: null, progress: null, inventories: { contents: { size: 60, items: chest } } }) }, {
    around: async () => ({ ok: true, value: { rect: { left_top: { x: 0, y: 0 }, right_bottom: { x: 1, y: 1 } }, entities: many, resources: [] }, tick: 1, ageTicks: 0, remembered: false }),
    inventory: async () => ({ ok: true, value: inv, tick: 1, ageTicks: 0, remembered: false }),
  });
  const a = await run('look_around', hands, { limit: 5 });
  assert.deepEqual([a.found, a.entities.length, a.entities_omitted], [200, 5, 195]);
  assert.deepEqual(a.counts, { 'tree-01': 100, 'iron-ore': 100 });
  assert.equal(a.entities[0].distance, 1);
  const i = await run('look_inventory', hands);
  const o = await run('read_opened', hands);
  assert.deepEqual([o.opened.inventories.contents.items.length, o.opened.inventories.contents.omitted], [30, 30]);
  assert.ok(JSON.stringify(a).length < 3000);
});

test('look_inventory lists every kind in the bag, also the smallest stacks', async () => {
  const bulk = Array.from({ length: 60 }, (_, i) => ({ name: 'bulk-' + i, count: 100 + i }));
  const few = [{ name: 'foundry', count: 3 }, { name: 'electromagnetic-plant', count: 1 }];
  const { hands } = fakeHands({}, { inventory: async () => ({ ok: true, value: [...bulk, ...few], tick: 1, ageTicks: 0, remembered: false }) });
  const i = await run('look_inventory', hands);
  assert.deepEqual([i.items.foundry, i.items['electromagnetic-plant'], Object.keys(i.items).length, i.other_items], [3, 1, 62, undefined]);
});

test('motor tools pass the primitive result through, including {ok: false}', async () => {
  const { hands, calls } = fakeHands({ mine: async () => ({ ok: false, reason: 'not found' }) });
  assert.deepEqual(await run('walk_to', hands, { x: 3, y: 4 }), { ok: true, position: { x: 3, y: 4 }, you_stand_on: 'NAUVIS' });
  assert.deepEqual(await run('mine', hands, { name: 'tree', x: 1, y: 2 }), { ok: false, reason: 'not found' });
  await run('place', hands, { item: 'iron-chest', x: 5, y: 6 });
  await run('craft', hands, { recipe: 'iron-gear-wheel', count: 2 });
  await run('chat', hands, { text: 'hi' });
  await run('open_map', hands);
  await run('close_map', hands);
  await run('close_gui', hands);
  await run('pick_item', hands, { item: 'wood' });
  const names = calls.map((c) => c[0]).filter((n) => !String(n).startsWith('looks.') && n !== 'nearby'); // a chest place reads around it: blind-chest.ts
  assert.deepEqual(names, ['self', 'walkTo', 'mine', 'place', 'craft', 'chat', 'openMap', 'closeMap', 'closeGui', 'pickItem']);
  assert.deepEqual(calls.find((c) => c[0] === 'walkTo')![1], { x: 3, y: 4 });
  assert.deepEqual(calls.find((c) => c[0] === 'mine')![1], { name: 'tree', position: { x: 1, y: 2 } });
  assert.deepEqual(calls.find((c) => c[0] === 'place')!.slice(1), ['iron-chest', { x: 5, y: 6 }]);
});

test('machine tools call the hands with the entity, role and slot, and summarise the open window', async () => {
  const { hands, calls } = fakeHands();
  const e = { name: 'wooden-chest', position: { x: 3, y: 3 } };
  const base = { name: 'wooden-chest', x: 3, y: 3 };
  const o = await run('open_entity', hands, base);
  assert.deepEqual(o.opened.inventories.contents, { size: 16, items: [{ slot: 1, name: 'wood', count: 10 }] });
  assert.equal((await run('read_opened', hands)).opened.name, 'wooden-chest');
  assert.equal((await run('insert_into', hands, { ...base, item: 'wood', count: 5 })).moved, 5);
  assert.deepEqual((await run('take_from', hands, base)).taken, { 'iron-plate': 3 });
  await run('pick_from_slot', hands, { ...base, role: 'contents', slot: 2, n: 3 });
  await run('put_in_slot', hands, { ...base, role: 'contents', slot: 2, item: 'wood' });
  const by = (n: string) => calls.find((c) => c[0] === n)!.slice(1);
  assert.deepEqual(by('openEntity'), [e]);
  assert.deepEqual(by('insertInto'), [e, 'wood', 5]);
  assert.deepEqual(by('takeFrom'), [e, undefined]);
  assert.deepEqual(by('pickFromSlot'), [e, 'contents', 2, 3]);
  assert.deepEqual(by('putInSlot'), [e, 'contents', 2, { item: 'wood', n: undefined }]);
  const { hands: none } = fakeHands({ opened: async () => null });
  assert.deepEqual(await run('read_opened', none), { ok: false, reason: 'no entity window open' });
  const { hands: far } = fakeHands({ openEntity: async () => ({ ok: false, reason: 'out of reach' }) });
  const { not_from_map, ...none2 } = await run('open_entity', far, base); // the map was tried, too
  assert.deepEqual([none2, not_from_map], [{ ok: false, reason: 'out of reach' }, 'the fake bridge answers nothing']);
});

test("a lab's window, opened or read, is remembered with its packs; a chest's is not", async () => {
  const packs = [{ slot: 1, name: 'space-science-pack', count: 58 }];
  const lab = { name: 'lab', type: 'lab', position: { x: 3, y: 3 }, status: 'working', inventories: { input: { size: 7, items: packs } } };
  for (const tool of ['open_entity', 'read_opened']) {
    const { hands, memory } = fakeHands({ openEntity: async () => ({ ok: true, opened: lab }), opened: async () => lab, self: async () => ({ tick: 500 }) });
    assert.equal((await run(tool, hands, tool === 'open_entity' ? { name: 'lab', x: 3, y: 3 } : {})).ok, true);
    assert.deepEqual(memory.recall<any>('at', 'lab@3,3', { tick: 500, wall: 0 })?.value.contents, [{ name: 'space-science-pack', count: 58 }], tool);
  }
  const { hands, memory } = fakeHands({ self: async () => ({ tick: 500 }) });
  await run('open_entity', hands, { name: 'wooden-chest', x: 3, y: 3 });
  assert.deepEqual(memory.keys('at'), []);
});

test('a failed look passes its reason through', async () => {
  const { hands } = fakeHands({}, { at: async () => ({ ok: false, reason: 'nothing there' }) });
  assert.deepEqual(await run('look_at', hands, { x: 1, y: 1 }), { ok: false, reason: 'nothing there: nothing stands within 5 tiles of 1, 1' });
});

test('look_at with nothing there forgets the thing the point lies on, not its same-name neighbour', async () => {
  const { hands, memory } = fakeHands({}, { at: async () => ({ ok: false, reason: 'nothing there' }) });
  const stands = (name: string, x: number, y: number, direction?: number) => memory.remember('at', `${name}@${x},${y}`, { name, type: 'x', position: { x, y }, direction }, { tick: 0, wall: 0 });
  const left = () => memory.keys('at').sort();
  stands('artillery-turret', 10.5, 10.5);
  stands('artillery-turret', 13.5, 10.5);
  await run('look_at', hands, { name: 'artillery-turret', x: 11.6, y: 11.6 }); // its corner, 1.6 off the centre
  assert.deepEqual(left(), ['artillery-turret@13.5,10.5']);
  memory.forget('at', 'artillery-turret@13.5,10.5');
  stands('splitter', 0, 0.5, 0); // two wide, one high
  stands('splitter', 0, 1.5, 0);
  await run('look_at', hands, { name: 'splitter', x: 0.9, y: 0.5 });
  assert.deepEqual(left(), ['splitter@0,1.5']);
});

test('tools that change the inventory make the remembered inventory stale, even when they fail', async () => {
  const cases: [string, Record<string, unknown>, string[]][] = [
    ['mine', { name: 'tree', x: 1, y: 1 }, []], ['craft', { recipe: 'r' }, []], ['place', { item: 'i', x: 1, y: 1 }, []], ['pick_item', { item: 'wood' }, []],
    ['insert_into', { name: 'c', x: 1, y: 1, item: 'wood' }, []], ['take_from', { name: 'c', x: 1, y: 1 }, []],
    ['pick_from_slot', { name: 'c', x: 1, y: 1, role: 'contents', slot: 1 }, []], ['put_in_slot', { name: 'c', x: 1, y: 1, role: 'contents', slot: 1 }, []],
  ];
  for (const [name, input] of cases) {
    const { hands, calls } = fakeHands();
    assert.equal((await run('look_inventory', hands)).remembered, false);
    assert.equal((await run('look_inventory', hands)).remembered, true, name);
    await run(name, hands, input);
    assert.ok(calls.some((c) => c[0] === 'looks.changed' && c[1] === 'inventory'), name);
    assert.equal((await run('look_inventory', hands)).remembered, false, name); // looked at again
  }
  // a failing tool still invalidates
  const { hands } = fakeHands({ mine: async () => ({ ok: false, reason: 'timeout' }) });
  await run('look_inventory', hands);
  await run('mine', hands, { name: 'tree', x: 1, y: 1 });
  assert.equal((await run('look_inventory', hands)).remembered, false);
  // crafting is told about craft; a pure look or walking does not invalidate
  const f = fakeHands();
  await run('craft', f.hands, { recipe: 'r' });
  assert.ok(f.calls.some((c) => c[0] === 'looks.changed' && c[1] === 'crafting'));
  await run('look_inventory', f.hands);
  await run('walk_to', f.hands, { x: 1, y: 1 });
  assert.equal((await run('look_inventory', f.hands)).remembered, true);
});

test('each changing tool marks the kinds it can change as stale, and leaves the ones it cannot', async () => {
  const input: Record<string, Record<string, unknown>> = {
    mine: { name: 'iron-ore', x: 1, y: 1 }, pick_item: { item: 'wood' }, place: { item: 'i', x: 1, y: 1 }, craft: { recipe: 'r' },
    open_entity: { name: 'c', x: 1, y: 1 }, insert_into: { name: 'c', x: 1, y: 1, item: 'wood' }, take_from: { name: 'c', x: 1, y: 1 },
    pick_from_slot: { name: 'c', x: 1, y: 1, role: 'contents', slot: 1 }, put_in_slot: { name: 'c', x: 1, y: 1, role: 'contents', slot: 1 },
    start_research: { names: ['automation'] }, set_recipe: { name: 'assembling-machine-1', x: 1, y: 1, recipe: 'iron-gear-wheel' },
    feed_lab: { name: 'lab', x: 1, y: 1, pack: 'automation-science-pack' },
    rotate: { name: 'transport-belt', x: 1, y: 1, direction: 'east' }, pick_up_entity: { name: 'transport-belt', x: 1, y: 1 },
    place_inserter: { x: 1, y: 1, carries: 'east', item: 'inserter' }, lay_belt: { from_x: 1, from_y: 1, to_x: 4, to_y: 1 }, setup_power: { name: 'lab', x: 1, y: 1 }, fix_power: { name: 'lab', x: 1, y: 1 },
  };
  const want: Record<string, string[]> = {
    mine: ['inventory', 'around', 'at', 'richness', 'map'], pick_item: ['inventory'], place: ['inventory', 'around', 'at'], craft: ['inventory', 'crafting'],
    open_entity: ['inventory'], insert_into: ['inventory', 'at'], take_from: ['inventory', 'at'], pick_from_slot: ['inventory', 'at'], put_in_slot: ['inventory', 'at'],
    start_research: ['research', 'technologies'], set_recipe: ['inventory', 'at'], feed_lab: ['inventory', 'at'],
    rotate: ['around', 'at'], pick_up_entity: ['inventory', 'around', 'at'], place_inserter: ['inventory', 'around', 'at'],
    lay_belt: ['inventory', 'around', 'at'], setup_power: ['inventory', 'around', 'at', 'shore'], fix_power: ['inventory', 'around', 'at'], // the last four fail on the fake bridge: the kinds are marked anyway
  };
  for (const [name, kinds] of Object.entries(want)) {
    const { hands, calls } = fakeHands();
    await run(name, hands, input[name]);
    assert.deepEqual(calls.filter((c) => c[0] === 'looks.changed').map((c) => c[1]).sort(), [...kinds].sort(), name);
  }
});

test('rotate on an inserter: direction is the way it carries, the answer names both ends, and standing that way already is said', async () => {
  let facing = 8; // raw south: picks up from the south, carries north
  const ends = { pickup: { name: 'transport-belt', position: { x: 1.5, y: 3.5 } }, drop: { name: 'stone-furnace', position: { x: 1.5, y: 1.5 } } };
  const { hands, calls } = fakeHands(
    { nearby: async () => [{ name: 'burner-inserter', direction: facing }], rotateEntity: async (e: any) => { facing = 0; return { ok: true, entity: e }; } },
    { at: async () => ({ ok: true, age_ticks: 0, value: { name: 'burner-inserter', type: 'inserter', position: { x: 1.5, y: 2.5 }, status: 'normal', ends } }) });
  const input = { name: 'burner-inserter', x: 1.5, y: 2.5, direction: 'south' };
  const text = 'takes from transport-belt at 1.5,3.5, puts into stone-furnace at 1.5,1.5';
  const asked: unknown[] = [];
  const turn = hands.rotateEntity.bind(hands);
  hands.rotateEntity = (async (e: any, d: any) => { asked.push(d); return turn(e, d); }) as any;
  assert.deepEqual(await run('rotate', hands, input), { ok: true, carries: 'south', ends: text });
  assert.deepEqual(asked, ['north']); // the game is asked for the side it picks up from
  assert.deepEqual(await run('rotate', hands, input), { ok: true, carries: 'south', note: 'already carries south, nothing changed', ends: text });
  assert.equal(asked.length, 1);
  assert.ok(calls.every((c) => c[0] !== 'place'));
});

test('building tools: direction reaches the primitive, rotate and pick up pass their entity, schemas take only the four directions', async () => {
  const { hands, calls } = fakeHands();
  await run('place', hands, { item: 'transport-belt', x: 5, y: 6, direction: 'west' });
  await run('place', hands, { item: 'transport-belt', x: 5, y: 6 });
  const places = calls.filter((c) => c[0] === 'place');
  assert.deepEqual(places[0].slice(1), ['transport-belt', { x: 5, y: 6 }, { direction: 'west' }]);
  assert.deepEqual(places[1].slice(1), ['transport-belt', { x: 5, y: 6 }]); // no direction: nothing extra is passed
  assert.deepEqual(await run('rotate', hands, { name: 'transport-belt', x: 1, y: 2, direction: 'south' }), { ok: true, entity: { name: 'transport-belt', position: { x: 1, y: 2 }, direction: 'south' } });
  assert.deepEqual(calls.find((c) => c[0] === 'rotateEntity')!.slice(1), [{ name: 'transport-belt', position: { x: 1, y: 2 } }, 'south']);
  assert.deepEqual((await run('pick_up_entity', hands, { name: 'transport-belt', x: 1, y: 2 })), { ok: true, gained: { 'transport-belt': 1 } });
  const specs = Object.fromEntries(defaultTools().specs().map((s) => [s.name, s.input_schema as any]));
  assert.deepEqual(specs.place.properties.direction.enum, ['', 'north', 'east', 'south', 'west']); // "": nothing to turn
  for (const [tool, prop] of [['rotate', 'direction'], ['place_inserter', 'carries']] as const)
    assert.deepEqual(specs[tool].properties[prop].enum, ['north', 'east', 'south', 'west'], tool);
  assert.deepEqual(specs.place.required, ['item', 'x', 'y', 'direction', 'reason']); // required (the optional budget is spent): an empty string for one's own things
  assert.ok('reason' in specs.take_from.properties && !('reason' in specs.insert_into.properties)); // on the acts that change or take, not on the additive ones
  assert.match(validateInput(specs.place, { item: 'i', x: 1, y: 1, reason: '', direction: 'up' })!, /one of/);
  assert.equal(validateInput(specs.place, { item: 'i', x: 1, y: 1, reason: '', direction: 'north' }), null);
  assert.equal(validateInput(specs.setup_power, { name: 'lab', x: 1, y: 1 }), null);
  assert.deepEqual(specs.place_inserter.properties.item.enum, ['inserter', 'burner-inserter', 'long-handed-inserter', 'fast-inserter', 'bulk-inserter', 'stack-inserter']);
});

test('look_at a belt says its line; what feeds the boilers is picked up only at the second call', async () => {
  const line = (feeds: string) => ({ belts: 12, loaded_by: [{ name: 'electric-mining-drill on coal', count: 1 }], feeds: [{ name: feeds, count: 3 }], ends: {} });
  const go = (feeds: string) => {
    const f = fakeHands({ pickUpEntity: async () => ({ ok: true }) }, { at: async () => ({ ok: true, value: { name: 'transport-belt', type: 'transport-belt', position: { x: 1.5, y: 1.5 } } }) });
    (f.hands.looks as any).p = { name: 'a1', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(line(feeds)) }) } };
    return f.hands;
  };
  const belt = { name: 'transport-belt', x: 1.5, y: 1.5 };
  assert.match((await run('look_at', go('boiler'), belt)).belt_line, /12 belts, loaded by 1 electric-mining-drill on coal; it feeds 3 boiler/);
  const first = await run('pick_up_entity', go('boiler'), belt);
  assert.equal(first.ok, false);
  assert.match(first.reason, /BOILERS/);
  assert.equal((await run('pick_up_entity', go('boiler'), belt)).ok, true);
  assert.equal((await run('pick_up_entity', go('stone-furnace'), { ...belt, x: 5.5 })).ok, true);
});

test('mine and pick_up_entity ask once before the drill or belt that feeds the boilers goes; a line that cannot be read lets it go with a note', async () => {
  const reply = JSON.stringify({ belts: 4, loaded_by: {}, also_loaded_downstream: [{ name: 'electric-mining-drill on coal', count: 2 }], feeds: [{ name: 'boiler', count: 1 }], ends: {} });
  const go = (raw: () => Promise<unknown>) => {
    const f = fakeHands({ nearby: async () => [{ name: 'electric-mining-drill', position: { x: 20.5, y: 20.5 }, direction: 4 }, { name: 'electric-mining-drill', position: { x: 30.5, y: 20.5 }, direction: 4 }] });
    (f.hands.looks as any).p = { name: 'a1', bridge: { raw } };
    return f.hands;
  };
  const hands = go(async () => ({ ok: true, result: reply }));
  for (const [tool, name, x] of [['mine', 'electric-mining-drill', 20.5], ['mine', 'transport-belt', 21.5], ['pick_up_entity', 'electric-mining-drill', 30.5], ['pick_up_entity', 'transport-belt', 31.5]] as const) {
    const first = await run(tool, hands, { name, x, y: 20.5 });
    assert.equal(first.ok, false, `${tool} ${name}`);
    assert.match(first.reason, /BOILERS.*further along, past this tile, 2 electric-mining-drill on coal also load it/);
    const again = await run(tool, hands, { name, x, y: 20.5 });
    assert.equal(again.ok, true);
    assert.equal(again.note, undefined);
  }
  const broken = go(async () => ({ ok: false, error: 'boom' }));
  for (const tool of ['mine', 'pick_up_entity']) {
    const r = await run(tool, broken, { name: 'transport-belt', x: 41.5, y: 20.5 });
    assert.equal(r.ok, true);
    assert.match(r.note, /could not be checked/);
  }
});

test('routine tools fail as results, not throws, when the game does not answer; the rotate and pick up failures pass through', async () => {
  const { hands } = fakeHands({ rotateEntity: async () => ({ ok: false, reason: 'transport-belt cannot be rotated' }), pickUpEntity: async () => ({ ok: false, reason: 'not found' }) });
  for (const [name, input] of [['place_inserter', { x: 1, y: 1, carries: 'east', item: 'inserter' }], ['lay_belt', { from_x: 1, from_y: 1, to_x: 4, to_y: 1 }], ['setup_power', { name: 'lab', x: 1, y: 1 }]] as const) {
    const r = await run(name, hands, input);
    assert.equal(r.ok, false, name);
    assert.match(r.reason, /error:|unexpected|answers nothing|missing|not found/, name);
  }
  const { belts_unchecked, ...turned } = await run('rotate', hands, { name: 'transport-belt', x: 1, y: 1, direction: 'east' });
  assert.deepEqual(turned, { ok: false, reason: 'transport-belt cannot be rotated' });
  assert.ok(belts_unchecked === undefined || /could not be checked/.test(belts_unchecked)); // said once per bridge
  assert.deepEqual(await run('pick_up_entity', hands, { name: 'x', x: 1, y: 1 }), { ok: false, reason: 'not found' });
  assert.equal(defaultTools().get('setup_power')!.routine!.name, 'power');
});

test('mining makes a remembered ore richness and map look stale', async () => {
  const { hands } = fakeHands();
  const rich = { resource: 'iron-ore', x: 10, y: 5 }, area = { x1: 0, y1: 0, x2: 100, y2: 60 };
  await run('look_patch_richness', hands, rich);
  await run('look_map', hands, area);
  assert.equal((await run('look_patch_richness', hands, rich)).remembered, true);
  assert.equal((await run('look_map', hands, area)).remembered, true);
  await run('mine', hands, { name: 'iron-ore', x: 10, y: 5 });
  assert.equal((await run('look_patch_richness', hands, rich)).remembered, false);
  assert.equal((await run('look_map', hands, area)).remembered, false);
});

test('research tools: look_technologies lists the queue and what can be started; start_research, set_recipe and feed_lab pass their arguments on', async () => {
  const { hands, calls } = fakeHands();
  const t = await run('look_technologies', hands);
  assert.deepEqual([t.current.name, t.queue, t.available[0].name, t.available[0].packs, t.by_action], ['automation', ['automation'], 'lamp', { 'automation-science-pack': 1 }, []]);
  assert.equal(t.remembered, false);
  assert.equal((await run('look_technologies', hands)).remembered, true);
  await run('start_research', hands, { names: ['lamp', 'automation-2'] });
  assert.equal((await run('look_technologies', hands)).remembered, false); // starting research makes the screen stale
  assert.deepEqual(calls.find((c) => c[0] === 'looks.startResearch')!.slice(1), [['lamp', 'automation-2']]);
  const r = await run('set_recipe', hands, { name: 'assembling-machine-1', x: 3, y: 4, recipe: 'iron-gear-wheel' });
  assert.deepEqual(calls.find((c) => c[0] === 'looks.setRecipe')!.slice(1, 3), [{ name: 'assembling-machine-1', position: { x: 3, y: 4 } }, 'iron-gear-wheel']);
  assert.equal(r.recipe, 'iron-gear-wheel');
  const l = await run('feed_lab', hands, { name: 'lab', x: 5, y: 6, pack: 'automation-science-pack', count: 10 });
  assert.deepEqual(calls.find((c) => c[0] === 'looks.feedLab')!.slice(1), [{ name: 'lab', position: { x: 5, y: 6 } }, 'automation-science-pack', 10]);
  assert.equal(l.lab.status, 'working');
  const bad = fakeHands({}, { startResearch: async () => ({ ok: false, reason: 'already researched' }) });
  assert.deepEqual(await run('start_research', bad.hands, { names: ['x'] }), { ok: false, reason: 'already researched' });
});

test('gather: arguments are checked (resource list, bounds at the edges) and the result is the routine result', async () => {
  const schema = defaultTools().get('gather')!.input_schema;
  assert.equal(validateInput(schema, { resource: 'coal', count: 1 }), null);
  assert.equal(validateInput(schema, { resource: 'coal', count: 500, max_seconds: 180 }), null);
  assert.match(validateInput(schema, { resource: 'coal', count: 0 })!, /out of range/);
  assert.match(validateInput(schema, { resource: 'coal', count: 501 })!, /out of range/);
  assert.match(validateInput(schema, { resource: 'coal', count: 5, max_seconds: 4 })!, /out of range/);
  assert.match(validateInput(schema, { resource: 'coal', count: 5, max_seconds: 181 })!, /out of range/);
  assert.match(validateInput(schema, { resource: 'gold', count: 5 })!, /one of/);
  const { hands } = fakeHands({}, { map: async () => ({ ok: true, value: { rect: {}, position: { x: 0, y: 0 }, zoom: 0.3, render_mode: 'chart', patches: [] }, tick: 1, ageTicks: 0, remembered: false }) });
  const r = await run('gather', hands, { resource: 'coal', count: 3 }); // fake world: nothing charted
  assert.equal(r.ok, false);
  assert.equal(r.routine, 'gather');
  assert.match(r.reason, /no coal charted/);
});
test('chat: the places shapes seen in the lab1 kit traces pass validation and print tags; unreadable ones answer with an example', async () => {
  const spec = defaultTools().get('chat')!;
  const sent: string[] = [];
  const h: any = { chat: async (s: string) => { sent.push(s); return { ok: true }; } };
  const shapes: unknown[] = [[{ x: -14, y: 60 }], [{ x: -10, y: 66 }, { x: -14, y: 60 }, { x: 59, y: 29 }], { x: -14, y: 60 }, [-14, 60], [{ x: -14, y: 60, label: 'furnace' }], []];
  for (const places of shapes) assert.equal(validateInput(spec.input_schema, { text: 'at {1}', places }), null, JSON.stringify(places));
  assert.equal((await spec.run(h, { text: 'furnace at {1}', places: [{ x: -14, y: 60 }] })).ok, true);
  await spec.run(h, { text: 'furnace at {1}', places: { x: -14, y: 60 } });
  await spec.run(h, { text: 'furnace at {1}', places: [-14, 60] });
  assert.deepEqual(sent, ['furnace at [gps=-14,60]', 'furnace at [gps=-14,60]', 'furnace at [gps=-14,60]']);
  const bad = await spec.run(h, { text: 'at {1}', places: [{ x: 'north' }] });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /for example "places"/);
  assert.equal(sent.length, 3);
});

// ---------- reach first: look_at, insert_into, take_from, put_in_slot walk before the job ----------

const far = { name: 'stone-furnace', x: 41, y: 2 };

test('look_at on something off screen walks within reach, then looks, and says how far it walked', async () => {
  let walked = false;
  const { hands, calls } = fakeHands({ walkTo: async (p: any) => { walked = true; return { ok: true, position: p }; } },
    { at: async () => (walked ? { ok: true, value: { name: 'stone-furnace', type: 'furnace', position: { x: 41, y: 2 }, status: 'working' }, tick: 1, ageTicks: 0, remembered: false } : { ok: false, reason: 'off screen' }) });
  const r = await run('look_at', hands, far);
  assert.equal(r.ok, true);
  assert.equal(r.status, 'working');
  assert.deepEqual(r.walked, { from: { x: 1, y: 2 }, to: { x: 41, y: 2 }, tiles: 40 });
  assert.deepEqual(calls.find((c) => c[0] === 'walkTo')!.slice(1), [{ x: 41, y: 2 }, 4]);
  assert.deepEqual(calls.map((c) => c[0]).filter((n) => n === 'walkTo' || n === 'looks.at'), ['looks.at', 'walkTo', 'looks.at']);
});

test('insert_into, take_from and put_in_slot out of reach walk first and then act', async () => {
  for (const [tool, method, input] of [
    ['insert_into', 'insertInto', { ...far, item: 'coal' }], ['take_from', 'takeFrom', far],
    ['put_in_slot', 'putInSlot', { ...far, role: 'fuel', slot: 1, item: 'coal' }],
  ] as [string, string, Record<string, unknown>][]) {
    let walked = false;
    const { hands, calls } = fakeHands({
      walkTo: async (p: any) => { walked = true; return { ok: true, position: p }; },
      [method]: async () => (walked ? { ok: true, moved: 5 } : { ok: false, reason: 'out of reach', distance: 40 }),
    });
    const r = await run(tool, hands, input);
    assert.equal(r.ok, true, tool);
    assert.equal(r.walked.tiles, 40, tool);
    assert.deepEqual(calls.map((c) => c[0]).filter((n) => n === 'walkTo' || n === method), [method, 'walkTo', method], tool);
  }
});

test('every reach tool walks on either reason, and says where it ended up', async () => {
  const tools: [string, string, Record<string, unknown>][] = [
    ['look_at', 'looks.at', far], ['insert_into', 'insertInto', { ...far, item: 'coal' }], ['take_from', 'takeFrom', far],
    ['put_in_slot', 'putInSlot', { ...far, role: 'fuel', slot: 1, item: 'coal' }],
    ['pick_from_slot', 'pickFromSlot', { ...far, role: 'output', slot: 1 }], ['open_entity', 'openEntity', far],
  ];
  for (const [tool, method, input] of tools) for (const reason of ['off screen', 'out of reach']) {
    let walked = false;
    const ok = { ok: true, moved: 1, opened: { name: 'stone-furnace', type: 'furnace', position: { x: 41, y: 2 }, inventories: {} }, value: { name: 'stone-furnace', type: 'furnace', position: { x: 41, y: 2 } }, tick: 1, ageTicks: 0, remembered: false };
    const fail = { ok: false, reason };
    const walkTo = async (p: any) => { walked = true; return { ok: true, position: p }; };
    const act = async () => (walked ? ok : fail);
    const { hands, calls } = method === 'looks.at' ? fakeHands({ walkTo }, { at: act }) : fakeHands({ walkTo, [method]: act });
    const r = await run(tool, hands, input);
    assert.equal(r.ok, true, tool + ' ' + reason);
    assert.deepEqual(r.now_at, { x: 41, y: 2 }, tool + ' ' + reason);
    assert.ok(calls.some((c) => c[0] === 'walkTo'), tool + ' ' + reason);
  }
});

test('nothing walks when the target is on screen and in reach', async () => {
  const { hands, calls } = fakeHands();
  assert.equal((await run('look_at', hands, { x: 3, y: 3 })).walked, undefined);
  const r = await run('insert_into', hands, { name: 'wooden-chest', x: 3, y: 3, item: 'wood' });
  assert.deepEqual([r.ok, r.walked], [true, undefined]);
  assert.ok(!calls.some((c) => c[0] === 'walkTo'));
  const { hands: h2, calls: c2 } = fakeHands({ insertInto: async () => ({ ok: false, reason: 'not found' }) }); // another failure is not a reason to walk
  assert.deepEqual(await run('insert_into', h2, { ...far, item: 'coal' }), { ok: false, reason: 'not found' });
  assert.ok(!c2.some((c) => c[0] === 'walkTo'));
});

test('a failed walk fails the tool with the walk reason and the place it got to', async () => {
  const { hands } = fakeHands({
    insertInto: async () => ({ ok: false, reason: 'out of reach' }),
    walkTo: async () => ({ ok: false, reason: 'no path' }),
    self: async () => ({ position: { x: 20, y: 2 } }),
  });
  assert.deepEqual(await run('insert_into', hands, { ...far, item: 'coal' }), { ok: false, reason: 'could not walk there first: no path', stopped_at: { x: 20, y: 2 }, tiles_from_target: 21 });
});

test('the walk is limited to 250 tiles, exactly at the boundary', async () => {
  const mk = () => fakeHands({ takeFrom: async () => ({ ok: false, reason: 'out of reach' }) });
  const a = mk();
  const tooFar = await run('take_from', a.hands, { name: 'stone-furnace', x: 252, y: 2 }); // 251 tiles from x = 1.04... rounded below
  assert.equal(tooFar.ok, false);
  assert.match(tooFar.reason, /too far to walk first: \d+ tiles \(at most 250\)/);
  assert.ok(!a.calls.some((c) => c[0] === 'walkTo'));
  const b = mk();
  await run('take_from', b.hands, { name: 'stone-furnace', x: 251, y: 2 }); // 249.96 tiles: still walked
  assert.ok(b.calls.some((c) => c[0] === 'walkTo'));
});


// ---------- fresh after act: the look the tool makes after the change is the machine's fresh look ----------

const DRILL_AT = { x: 10, y: 4 };
const keyOf = (name: string, p: { x: number; y: number }) => `${name}@${p.x},${p.y}`;
const drillFact = (fuel: number, extra: object = {}) => ({ name: 'burner-mining-drill', type: 'mining-drill', position: DRILL_AT, status: 'working', fuel: [{ name: 'coal', count: fuel }], ...extra });
const FAR = { name: 'stone-furnace', type: 'furnace', position: { x: 80, y: 4 }, status: 'working', fuel: [{ name: 'coal', count: 9 }] };

/** A drill holding 5 coal that a tool fuels to 20; the hover reads what it holds when it is made. */
function drillWorld(tool: string) {
  const st = { fuel: 5 };
  const changeIt = async () => { st.fuel = 20; return { ok: true }; };
  const over: Record<string, any> = { insertInto: async () => { st.fuel = 20; return { ok: true, moved: 15, requested: 15 }; }, takeFrom: changeIt, pickFromSlot: changeIt, putInSlot: changeIt };
  const calls0: any[] = [];
  const { hands, calls, memory } = fakeHands(
    { ...over, self: async () => ({ tick: 3000, position: { x: 10, y: 6 } }), opened: async () => ({ name: 'burner-mining-drill', type: 'mining-drill', position: DRILL_AT, status: 'working', recipe: null, progress: null,
        inventories: { fuel: { size: 1, items: [{ slot: 1, name: 'coal', count: st.fuel }] } } }) },
    { feedLab: changeIt as any, at: async (t: any) => { // the hover: reads the machine as it is now and remembers it, as Looks.at does
      const v = drillFact(st.fuel); memory.remember('at', keyOf(v.name, v.position), v, { tick: 3000, wall: 0 }); calls0.push('hover'); return { ok: true, value: v, tick: 3000, ageTicks: 0, remembered: false }; } });
  memory.remember('at', keyOf('burner-mining-drill', DRILL_AT), drillFact(5, { drop_target: { name: 'stone-furnace', position: { x: 10, y: 2 } } }), { tick: 1000, wall: 0 });
  memory.remember('at', keyOf(FAR.name, FAR.position), FAR, { tick: 1000, wall: 0 });
  const input: Record<string, any> = {
    insert_into: { name: 'burner-mining-drill', x: 10, y: 4, item: 'coal', count: 15 }, take_from: { name: 'burner-mining-drill', x: 10, y: 4, reason: '' },
    pick_from_slot: { name: 'burner-mining-drill', x: 10, y: 4, role: 'fuel', slot: 1, reason: '' }, put_in_slot: { name: 'burner-mining-drill', x: 10, y: 4, role: 'fuel', slot: 1, item: 'coal' },
    feed_lab: { name: 'burner-mining-drill', x: 10, y: 4, pack: 'coal' },
  };
  return { hands, calls, calls0, memory, st, input: input[tool], now: { tick: 3100, wall: 0 } };
}

for (const [tool, how] of [['insert_into', 'hover'], ['take_from', 'hover'], ['feed_lab', 'hover'], ['pick_from_slot', 'window'], ['put_in_slot', 'window']] as const) {
  test(`${tool}: afterwards the machine's fact is fresh at the current tick and holds the values after the change; other machines' facts stay fresh`, async () => {
    const w = drillWorld(tool);
    const r = await run(tool, w.hands, w.input);
    assert.equal(r.ok, true);
    const f = w.memory.recall<any>('at', keyOf('burner-mining-drill', DRILL_AT), w.now)!;
    assert.equal(f.stale, false);
    assert.equal(f.tick, 3000);
    assert.deepEqual(f.value.fuel, [{ name: 'coal', count: 20 }], 'after the change, not the 5 before it');
    assert.deepEqual(r.now_in_it.fuel, [{ name: 'coal', count: 20 }]);
    assert.equal(w.memory.recall('at', keyOf(FAR.name, FAR.position), w.now)!.stale, false, "another machine's look is not voided");
    // the order is act, then look: nothing was recorded for the target between the change and the look
    const names = w.calls.map((c) => c[0]);
    const act = ({ insert_into: 'insertInto', take_from: 'takeFrom', feed_lab: 'looks.feedLab', pick_from_slot: 'pickFromSlot', put_in_slot: 'putInSlot' } as Record<string, string>)[tool];
    const look = how === 'hover' ? 'looks.at' : 'opened';
    assert.ok(names.lastIndexOf(look) > names.indexOf(act), 'the look comes after the act');
    if (how === 'window') {
      assert.ok(!names.includes('looks.at') && !names.includes('closeGui'), 'the open window is read, not closed or hovered');
      assert.deepEqual(f.value.drop_target, { name: 'stone-furnace', position: { x: 10, y: 2 } }, 'what a drill drops on does not change by moving items');
    }
  });
}

test('a failed tool records no look, and the look of the changed machine stays stale', async () => {
  for (const tool of ['insert_into', 'put_in_slot']) {
    const w = drillWorld(tool);
    const bad = fakeHands({ insertInto: async () => ({ ok: false, reason: 'not in inventory' }), putInSlot: async () => ({ ok: false, reason: 'hand is empty' }) });
    bad.memory.remember('at', keyOf('burner-mining-drill', DRILL_AT), drillFact(5), { tick: 1000, wall: 0 });
    const r = await run(tool, bad.hands, w.input);
    assert.equal(r.ok, false);
    assert.equal(bad.memory.recall('at', keyOf('burner-mining-drill', DRILL_AT), w.now)!.stale, true, tool);
    assert.ok(!bad.calls.some((c) => c[0] === 'looks.at' || c[0] === 'opened'), tool);
  }
});

test('a window of another machine is not recorded as the target; a look that throws leaves the fact stale and the result ok', async () => {
  const w = drillWorld('put_in_slot');
  const other = fakeHands({ opened: async () => ({ name: 'wooden-chest', type: 'container', position: { x: 3, y: 3 }, status: 'normal', recipe: null, progress: null, inventories: {} }) });
  other.memory.remember('at', keyOf('burner-mining-drill', DRILL_AT), drillFact(5), { tick: 1000, wall: 0 });
  assert.equal((await run('put_in_slot', other.hands, w.input)).ok, true);
  assert.equal(other.memory.recall('at', keyOf('burner-mining-drill', DRILL_AT), w.now)!.stale, true);
  const t = fakeHands({}, { at: async () => { throw new Error('character is nil'); } });
  t.memory.remember('at', keyOf('burner-mining-drill', DRILL_AT), drillFact(5), { tick: 1000, wall: 0 });
  const r = await run('insert_into', t.hands, w.input);
  assert.equal(r.ok, true);
  assert.equal(t.memory.recall('at', keyOf('burner-mining-drill', DRILL_AT), w.now)!.stale, true);
});

test('hasDied: true once the character is dead or a new body appears, one read a second, a failed read is no signal, no life read means it cannot tell', async () => {
  let alive = true, body: number | null = 5, reads = 0, boom = false;
  const h = { life: async () => { reads++; if (boom) throw new Error('x'); return { alive, body }; } };
  const hook = hasDied(h)!;
  assert.equal(await hook(), false);
  assert.equal(await hook(), false); assert.equal(reads, 1, 'one read a second');
  assert.equal(hasDied({}), undefined);
  const dead = hasDied(h)!; await dead(); alive = false; await new Promise((r) => setTimeout(r, 1050));
  assert.equal(await dead(), true);
  assert.equal(await dead(), true, 'stays true');
  alive = true; boom = true;
  const flaky = hasDied(h)!; assert.equal(await flaky(), false);
  boom = false; body = 5; const renewed = hasDied(h)!; await renewed(); body = 6; await new Promise((r) => setTimeout(r, 1050));
  assert.equal(await renewed(), true, 'a new body is a death too');
});

test('wait_until ends at once when the character dies (the watch of the tool stops the call)', async () => {
  let alive = true;
  const fh = fakeHands().hands as any;
  fh.life = async () => ({ alive, body: alive ? 1 : null });
  setTimeout(() => { alive = false; }, 1500);
  const t0 = Date.now();
  const { result: r } = await callTool(defaultTools().get('wait_until')!, fh, { until: 'seconds', what: '', where: '', count: 0, max_seconds: 60 }, { limitMs: 90_000 });
  assert.equal(r.ok, true);
  assert.equal(r.interrupted, 'died');
  assert.ok(Date.now() - t0 < 12_000, String(Date.now() - t0));
});

// ---------- tools-walk-first: set_recipe and feed_lab walk like insert_into; turret ammunition ----------

test('set_recipe and feed_lab 30 tiles away walk first, then act; in reach they do not walk', async () => {
  const cases: [string, 'setRecipe' | 'feedLab', Record<string, unknown>][] = [
    ['set_recipe', 'setRecipe', { name: 'assembling-machine-1', x: 31, y: 2, recipe: 'iron-gear-wheel', reason: '' }],
    ['feed_lab', 'feedLab', { name: 'lab', x: 31, y: 2, pack: 'automation-science-pack', count: 5 }],
  ];
  for (const [tool, method, input] of cases) {
    let walked = false;
    const out = { ok: true, moved: 5, recipe: 'iron-gear-wheel', changed: true };
    const { hands, calls } = fakeHands({ walkTo: async (p: any) => { walked = true; return { ok: true, position: p }; } },
      { [method]: async () => (walked ? out : { ok: false, reason: 'out of reach', distance: 0 }) });
    const r = await run(tool, hands, input);
    assert.equal(r.ok, true, tool);
    assert.deepEqual(r.walked, { from: { x: 1, y: 2 }, to: { x: 31, y: 2 }, tiles: 30 }, tool);
    assert.deepEqual(calls.find((c) => c[0] === 'walkTo')!.slice(1), [{ x: 31, y: 2 }, 4], tool); // the stand point: within reach and on screen
    assert.deepEqual(calls.map((c) => c[0]).filter((n) => n === 'walkTo' || n === 'looks.' + method), ['looks.' + method, 'walkTo', 'looks.' + method], tool);
    const near = fakeHands();
    const n = await run(tool, near.hands, { ...input, x: 3, y: 3 });
    assert.equal(n.ok, true, tool);
    assert.equal(n.walked, undefined, tool);
    assert.ok(!near.calls.some((c) => c[0] === 'walkTo'), tool + ' in reach: no walk');
    // a failed walk gives the existing walk failure text; too far gives the existing too-far text
    const bad = fakeHands({ walkTo: async () => ({ ok: false, reason: 'no path' }) }, { [method]: async () => ({ ok: false, reason: 'out of reach' }) });
    assert.match((await run(tool, bad.hands, input)).reason, /^could not walk there first: no path/, tool);
    const farAway = fakeHands({}, { [method]: async () => ({ ok: false, reason: 'out of reach' }) });
    assert.match((await run(tool, farAway.hands, { ...input, x: 500 })).reason, /^too far to walk first: 499 tiles/, tool);
    const other = fakeHands({}, { [method]: async () => ({ ok: false, reason: 'unknown recipe' }) }); // another failure does not walk
    assert.equal((await run(tool, other.hands, input)).reason, 'unknown recipe');
    assert.ok(!other.calls.some((c) => c[0] === 'walkTo'));
  }
});

test('insert_into: "not in inventory" says when the item is still in the crafting queue', async () => {
  const notThere = { insertInto: async () => ({ ok: false, reason: 'not in inventory', moved: 0 }) };
  const input = { name: 'gun-turret', x: 3, y: 3, item: 'firearm-magazine', count: 10 };
  const queued = fakeHands(notThere, { crafting: async () => ({ ok: true, value: [{ recipe: 'firearm-magazine', count: 6 }, { recipe: 'firearm-magazine', count: 4 }, { recipe: 'iron-gear-wheel', count: 2 }], tick: 1, ageTicks: 0, remembered: false }) });
  const a = await run('insert_into', queued.hands, input);
  assert.equal(a.ok, false);
  assert.match(a.reason, /^firearm-magazine is still being crafted: 10 in the queue: wait_until it is in your bag/);
  assert.deepEqual(queued.calls.find((c) => c[0] === 'looks.crafting')!.slice(1), [{ refresh: true }]); // a fresh look at the HUD queue
  const other = fakeHands(notThere, { crafting: async () => ({ ok: true, value: [{ recipe: 'iron-gear-wheel', count: 2 }], tick: 1, ageTicks: 0, remembered: false }) });
  assert.equal((await run('insert_into', other.hands, input)).reason, 'not in inventory'); // the queue does not hold it: the plain reason
  const empty = fakeHands(notThere, { crafting: async () => ({ ok: true, value: [], tick: 1, ageTicks: 0, remembered: false }) });
  assert.equal((await run('insert_into', empty.hands, input)).reason, 'not in inventory');
  const unreadable = fakeHands(notThere, { crafting: async () => { throw new Error('no bridge'); } });
  assert.equal((await run('insert_into', unreadable.hands, input)).reason, 'not in inventory');
  const noQueue = fakeHands(notThere, { crafting: async () => ({ ok: false, reason: 'not in game view' }) });
  assert.equal((await run('insert_into', noQueue.hands, input)).reason, 'not in inventory');
  const fine = fakeHands(); // no failure: the queue is not looked at
  await run('insert_into', fine.hands, input);
  assert.ok(!fine.calls.some((c) => c[0] === 'looks.crafting'));
});

test('insert_into passes any ammunition item to a turret as the normal insert (no item filter in the tool)', async () => {
  for (const item of ['firearm-magazine', 'piercing-rounds-magazine', 'uranium-rounds-magazine']) {
    const { hands, calls } = fakeHands();
    const r = await run('insert_into', hands, { name: 'gun-turret', x: 3, y: 3, item, count: 10 });
    assert.equal(r.ok, true, item);
    assert.deepEqual(calls.find((c) => c[0] === 'insertInto')!.slice(1), [{ name: 'gun-turret', position: { x: 3, y: 3 } }, item, 10, { level: true }]);
  }
});

test('put_in_slot accepts and ignores a reason, and refuses a turret with the way to arm it', async () => {
  const specs = Object.fromEntries(defaultTools().specs().map((s: any) => [s.name, s.input_schema]));
  assert.equal(validateInput(specs.put_in_slot, { name: 'wooden-chest', x: 1, y: 1, role: 'contents', slot: 1, item: 'wood', reason: 'feed it' }), null);
  assert.equal(validateInput(specs.put_in_slot, { name: 'wooden-chest', x: 1, y: 1, role: 'contents', slot: 1, item: 'wood', reason: '' }), null); // an empty string is a valid reason, as for take_from
  assert.ok(specs.put_in_slot.required.includes('reason')); // required like take_from and pick_from_slot: the optional-parameter budget is spent
  const { hands, calls } = fakeHands();
  assert.equal((await run('put_in_slot', hands, { name: 'wooden-chest', x: 3, y: 3, role: 'contents', slot: 1, item: 'wood', reason: 'feed it' })).ok, true);
  assert.deepEqual(calls.find((c) => c[0] === 'putInSlot')!.slice(1, 4), [{ name: 'wooden-chest', position: { x: 3, y: 3 } }, 'contents', 1]);
  const t = fakeHands();
  const r = await run('put_in_slot', t.hands, { name: 'gun-turret', x: 3, y: 3, role: 'inventory1', slot: 1, item: 'firearm-magazine', n: 10, reason: 'feed turret ammo' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /use insert_into for ammunition/);
  assert.ok(!t.calls.some((c) => c[0] === 'putInSlot' || c[0] === 'openEntity'), 'nothing is clicked');
});

test('feed_lab: "not in inventory" says when the packs are still in the crafting queue', async () => {
  const hands = fakeHands({}, {
    feedLab: async () => ({ ok: false, reason: 'not in inventory', moved: 0 }),
    crafting: async () => ({ ok: true, value: [{ recipe: 'automation-science-pack', count: 3 }], tick: 1, ageTicks: 0, remembered: false }),
  });
  const r = await run('feed_lab', hands.hands, { name: 'lab', x: 3, y: 3, pack: 'automation-science-pack' });
  assert.match(r.reason, /^automation-science-pack is still being crafted: 3 in the queue/);
});

test('insert_into says what moved against what was asked, and where it came from', async () => {
  const more = fakeHands({ insertInto: async () => ({ ok: true, moved: 20, requested: 10 }) });
  const a = await run('insert_into', more.hands, { name: 'gun-turret', x: 3, y: 3, item: 'firearm-magazine', count: 10 });
  assert.deepEqual([a.moved, a.requested, a.note], [20, 10, 'moved 20 of 10 asked: a round number near it takes far fewer clicks (exact true for just that many)']);
  const exact = fakeHands({ insertInto: async () => ({ ok: true, moved: 10, requested: 10 }) });
  assert.equal((await run('insert_into', exact.hands, { name: 'gun-turret', x: 3, y: 3, item: 'firearm-magazine', count: 10 })).note, undefined); // boundary: equal needs no note
  const less = fakeHands({ insertInto: async () => ({ ok: true, moved: 4, requested: 10 }) });
  assert.equal((await run('insert_into', less.hands, { name: 'gun-turret', x: 3, y: 3, item: 'firearm-magazine', count: 10 })).note, 'moved 4 of 10 asked');
  const slot = fakeHands({ insertInto: async () => ({ ok: true, moved: 12, requested: null, kept: '10 firearm-magazine stay in your own gun' }) });
  const s = await run('insert_into', slot.hands, { name: 'gun-turret', x: 3, y: 3, item: 'firearm-magazine' });
  assert.deepEqual([s.kept, s.note], ['10 firearm-magazine stay in your own gun', undefined]); // what stayed in the gun reaches the agent
  const bag = fakeHands({ insertInto: async () => ({ ok: true, moved: 12, requested: null }) });
  assert.equal((await run('insert_into', bag.hands, { name: 'gun-turret', x: 3, y: 3, item: 'firearm-magazine' })).note, undefined); // nothing to add
});

test('look_inventory shows the weapon slots apart from the bag, and nothing else new', async () => {
  const { hands } = fakeHands();
  const r = await run('look_inventory', hands);
  assert.deepEqual(Object.keys(r).sort(), ['age_ticks', 'ammo_slot', 'guns', 'items', 'ok', 'remembered', 'seen_at_tick']);
  assert.deepEqual(r.ammo_slot, { 'firearm-magazine': 12 });
  assert.deepEqual(r.guns, { pistol: 1 });
  assert.equal(r.items['firearm-magazine'], undefined);
  const none = fakeHands({}, { weapons: async () => null });
  assert.equal((await run('look_inventory', none.hands)).ammo_slot, undefined); // nothing remembered: no field
});

test('look_inventory counts the free slots when fewer than 5 are left', async () => {
  const slots = async (free: number) => (await run('look_inventory', fakeHands({}, { weapons: async () => ({ guns: [], ammo: [], free }) }).hands)).free_slots;
  assert.equal(await slots(0), 0);
  assert.equal(await slots(4), 4);
  assert.equal(await slots(5), undefined);
});

test('look_at and look_around say which way belts and splitters run and inserters carry, and nothing for other things', async () => {
  const things = [['transport-belt', 'transport-belt', 4, { direction: 'east' }], ['underground-belt', 'underground-belt', 8, { direction: 'south' }], ['splitter', 'splitter', 12, { direction: 'west' }], ['inserter', 'inserter', 0, { carries: 'south' }], ['stone-furnace', 'furnace', 0, {}]] as const;
  const entities = things.map(([name, type, direction], i) => ({ name, type, position: { x: i, y: 0 }, box: {}, direction, minable: true, dist: i }));
  const { hands } = fakeHands({}, { around: async () => ({ ok: true, value: { rect: { left_top: { x: 0, y: 0 }, right_bottom: { x: 9, y: 9 } }, entities, resources: [] }, tick: 1, ageTicks: 0, remembered: false }) });
  const a = await run('look_around', hands, {});
  things.forEach(([name, , , want], i) => {
    const { name: _n, type: _t, position: _p, distance: _d, ...rest } = a.entities[i];
    assert.deepEqual(rest, want, name);
  });
  for (const [name, type, direction, want] of things) {
    const f = fakeHands({}, { at: async () => ({ ok: true, value: { name, type, position: { x: 3, y: 3 }, ...(type === 'furnace' ? {} : { direction }) }, tick: 1, ageTicks: 0, remembered: false }) });
    const r = await run('look_at', f.hands, { x: 3, y: 3 });
    assert.deepEqual({ direction: r.direction, carries: r.carries }, { direction: undefined, carries: undefined, ...want }, name);
  }
});

test('place: a turret on ore is told to move beside the patch; a drill on ore is not', async () => {
  const h = { place: async (item: string, p: { x: number; y: number }) => ({ ok: true, entity: { name: item, position: p } }), nearby: async () => [{ name: 'iron-ore', type: 'resource', position: { x: 1, y: 1 } }] } as unknown as Hands;
  assert.match(String((await placeMakingRoom(h, 'gun-turret', { x: 1, y: 1 }, undefined) as Record<string, unknown>).on_ore), /stands on iron-ore/);
  assert.equal((await placeMakingRoom(h, 'burner-mining-drill', { x: 1, y: 1 }, undefined) as Record<string, unknown>).on_ore, undefined);
});

test('gather: a chest the agent saw with enough of it is offered first; too little there is not', async () => {
  const memory = new LookMemory();
  memory.remember('at', 'iron-chest@-47.5,51.5', { name: 'iron-chest', type: 'container', position: { x: -47.5, y: 51.5 }, contents: [{ name: 'stone', count: 100 }] }, { tick: 1, wall: Date.now() });
  assert.equal(seenLying(memory, 'stone', Date.now(), 101), '');
  assert.match(seenLying(memory, 'stone', Date.now() + 3600_000, 90), /100 stone .*60 min ago/, 'drills keep such a chest full: it is remembered for long');
  assert.equal(seenLying(memory, 'stone', Date.now() + 4 * 3600_000, 90), '');
  const r = await gatherTool().run({ looks: { memory, changed: () => {} } } as unknown as Hands, { resource: 'stone', count: 25 });
  assert.equal(r.ok, false);
  assert.match(String((r as { reason?: string }).reason), /you saw 100 stone in the iron-chest at -47\.5, 51\.5 \(\d s ago\)\. take_from there/);
});

test('craft queue: look_crafting says when each entry is ready, place says a queued item is not lost, cancel_craft passes count 0 as all', async () => {
  const q = async () => ({ ok: true, value: [{ recipe: 'rocket-silo', count: 1, ready_in: 100 }], tick: 1, ageTicks: 600, remembered: true });
  const f = fakeHands({ place: async () => ({ ok: false, reason: 'not in inventory' }) }, { crafting: q });
  assert.deepEqual((await run('look_crafting', f.hands)).queue, [{ recipe: 'rocket-silo', count: 1, ready_in_seconds: 90 }]); // 10 s old
  const p = await run('place', f.hands, { item: 'rocket-silo', x: 3, y: 3, direction: '' });
  assert.equal(p.reason, 'not in inventory yet: 1 rocket silo already in the crafting queue, ready in about 100 s: wait for it, its ingredients are there, not lost');
  assert.equal((await run('place', f.hands, { item: 'steam-engine', x: 3, y: 3, direction: '' })).reason, 'not in inventory');
  await run('cancel_craft', f.hands, { recipe: 'rocket-silo', count: 0 });
  await run('cancel_craft', f.hands, { recipe: 'rocket-silo', count: 3 });
  assert.deepEqual(f.calls.filter((c) => c[0] === 'cancelCraft').map((c) => c.slice(1)), [['rocket-silo', 'all'], ['rocket-silo', 3]]);
});

test('insert_into and take_from: a count is about that many, exact only on request or where one too many harms', async () => {
  const chest = { name: 'iron-chest', x: 3, y: 3 }, e = { name: 'iron-chest', position: { x: 3, y: 3 } };
  const asked = async (tool: string, input: Record<string, unknown>) => {
    const f = fakeHands();
    await run(tool, f.hands, { ...chest, ...input });
    return f.calls.find((c) => c[0] === (tool === 'insert_into' ? 'insertInto' : 'takeFrom'))!.slice(1);
  };
  assert.deepEqual(await asked('insert_into', { item: 'stone-brick', count: 614 }), [e, 'stone-brick', 614, { about: true }]);
  assert.deepEqual(await asked('insert_into', { item: 'stone-brick', count: 614, exact: true }), [e, 'stone-brick', 614, { about: false }]);
  assert.deepEqual(await asked('insert_into', { item: 'stone-brick', count: 9 }), [e, 'stone-brick', 9]);
  assert.deepEqual(await asked('insert_into', { item: 'stone-brick', count: 10 }), [e, 'stone-brick', 10, { about: true }]);
  assert.deepEqual(await asked('insert_into', { item: 'speed-module', count: 20 }), [e, 'speed-module', 20, { about: false }]); // else up to a fifth may stay out of a machine's slot
  assert.deepEqual(await asked('insert_into', { item: 'stone-brick', count: 0 }), [e, 'stone-brick', undefined]);
  assert.deepEqual(await asked('insert_into', { name: 'gun-turret', item: 'firearm-magazine', count: 20, exact: true }), [{ ...e, name: 'gun-turret' }, 'firearm-magazine', 20, { level: true, about: false }]);
  assert.deepEqual(await asked('insert_into', { name: 'lab', item: 'automation-science-pack', count: 20 }), [{ ...e, name: 'lab' }, 'automation-science-pack', 20, { about: false }]);
  assert.deepEqual(await asked('insert_into', { name: 'centrifuge', item: 'uranium-235', count: 40 }), [{ ...e, name: 'centrifuge' }, 'uranium-235', 40, { about: false }]); // 35 would start nothing
  assert.deepEqual(await asked('insert_into', { name: 'rocket-silo', item: 'low-density-structure', count: 30 }), [{ ...e, name: 'rocket-silo' }, 'low-density-structure', 30, { about: false }]);
  assert.deepEqual(await asked('insert_into', { name: 'stone-furnace', item: 'coal', count: 50, also: ['5,3'] }), [{ ...e, name: 'stone-furnace' }, 'coal', 50, { also: [{ x: 5, y: 3 }], about: true }]);
  assert.deepEqual(await asked('take_from', { item: 'iron-plate', count: 200 }), [e, 'iron-plate', { count: 200, about: true }]);
  assert.deepEqual(await asked('take_from', { item: 'iron-plate', count: 200, exact: true }), [e, 'iron-plate', { count: 200 }]);
  assert.deepEqual(await asked('take_from', { item: 'construction-robot', count: 18 }), [e, 'construction-robot', { count: 18 }]);
  assert.deepEqual(await asked('take_from', { count: 200 }), [e, undefined, { count: 200 }]); // which item is not known yet
  assert.deepEqual(await asked('take_from', { item: 'iron-plate', count: 0 }), [e, 'iron-plate']);
});

test('a round number near the count is named as such, both ways', async () => {
  const chest = { name: 'iron-chest', x: 3, y: 3, item: 'iron-plate', count: 40 };
  const put = fakeHands({ insertInto: async () => ({ ok: true, moved: 50, requested: 40 }) }), got = fakeHands({ takeFrom: async () => ({ ok: true, taken: { 'iron-plate': 50 }, requested: 40 }) });
  assert.equal((await run('insert_into', put.hands, chest)).note, 'moved 50 of 40 asked: a round number near it takes far fewer clicks (exact true for just that many)');
  assert.equal((await run('take_from', got.hands, chest)).note, 'took 50 of 40 asked: a round number near it takes far fewer clicks (exact true for just that many)');
  const few = fakeHands({ takeFrom: async () => ({ ok: true, taken: { 'iron-plate': 5 }, requested: 40, why: 'it holds no more iron-plate' }) });
  assert.equal((await run('take_from', few.hands, chest)).note, 'took 5 of 40 asked; it holds no more iron-plate');
});

test('look_at a waiting silo names each part the next rocket part lacks and where it lies; an inserter that fills the wrong chest does not "stand"', async () => {
  const at = (value: object) => fakeHands({}, { at: async () => ({ ok: true, value: { position: { x: 3, y: 3 }, status: 'item_ingredient_shortage', ...value }, tick: 1, ageTicks: 0, remembered: true }) }).hands;
  const rocket = { stage: 'building_rocket', needs: [{ name: 'processing-unit', count: 10, lies: { count: 59, most: 59, chest: 'passive-provider-chest', x: 1.5, y: 2.5 } }, { name: 'rocket-fuel', count: 4, lies: { count: 0 } }] };
  const silo = await run('look_at', at({ name: 'rocket-silo', type: 'rocket-silo', rocket }), { x: 3, y: 3 });
  assert.match(silo.rocket, /; the next part waits for 10 processing-unit \(59 in the passive-provider-chest at 1\.5, 2\.5\), 4 rocket-fuel \(none in this network\)$/);
  assert.doesNotMatch((await run('look_at', at({ name: 'rocket-silo', type: 'rocket-silo', rocket: { stage: 'building_rocket' } }), { x: 3, y: 3 })).rocket, /waits for/);
  const hand = await run('look_at', at({ name: 'inserter', type: 'inserter', status: 'working', stands: { k: 'sink', sink: 'requester-chest' } }), { x: 3, y: 3 });
  assert.deepEqual([hand.stands, hand.wrong_chest], [undefined, 'robots do not take from the requester-chest it puts into, and nothing else does: use a passive-provider-chest there']);
});

test('build_layout sets filters and chest limits through the guarded hands', async () => {
  const did: unknown[] = [];
  const tool = buildLayoutTool(undefined, (async (_h: unknown, o: any) => {
    await o.setFilter({ name: 'fast-inserter', position: { x: 1.5, y: 2.5 } }, 'ice');
    await o.limit({ name: 'steel-chest', position: { x: 3.5, y: 2.5 } }, 2);
    return { ok: true, settings: { set: 2, open: 0 } };
  }) as never);
  const { hands } = fakeHands();
  const r = await tool.run(Object.assign(hands, { setItemFilter: async (e: any, w: unknown) => { did.push([e.name, w]); return { ok: true }; }, limitChest: async (e: any, n: unknown) => { did.push([e.name, n]); return { ok: true }; } }), { name: 'fulgora-scrap' });
  assert.deepEqual(did, [['fast-inserter', { items: ['ice'], mode: 'whitelist' }], ['steel-chest', 2]]);
  assert.deepEqual((r as any).settings, { set: 2, open: 0 });
});

test('build_layout asks for the claim on the ground of every entity, as the guard does for robot_build', async () => {
  const asked: unknown[] = [];
  let got: unknown;
  const tool = buildLayoutTool(undefined, (async (_h: unknown, o: any) => {
    got = await o.claimed([{ name: 'oil-refinery', x: 10, y: 20 }, { name: 'pipe', x: 0.5, y: 1.5 }]);
    return { ok: true };
  }) as never);
  const { hands } = fakeHands();
  await tool.run(Object.assign(hands, { claimOn: async (rects: unknown) => { asked.push(rects); return { owner: 'a2', reason: 'claimed' }; } }), { name: 'liquefaction-nauvis' });
  assert.deepEqual(asked, [[{ x1: 8, y1: 18, x2: 12, y2: 22 }, { x1: -0.5, y1: 0.5, x2: 1.5, y2: 2.5 }]]);
  assert.deepEqual(got, { owner: 'a2', reason: 'claimed' });
});

test('build_layout moves its claim cells and the plan by offset_x and offset_y', async () => {
  let got: unknown;
  const tool = buildLayoutTool(undefined, (async (_h: unknown, o: any) => { got = o.offset; return { ok: true }; }) as never);
  const cells = (i: object) => (tool.effect as { cells: (i: any) => { x1: number; y1: number; x2: number; y2: number }[] }).cells(i);
  const name = 'liquefaction-nauvis';
  assert.deepEqual(cells({ name, offset_x: 7, offset_y: -3 }), cells({ name }).map((c) => ({ x1: c.x1 + 7, y1: c.y1 - 3, x2: c.x2 + 7, y2: c.y2 - 3 })));
  await tool.run(fakeHands().hands, { name, offset_x: 7, offset_y: -3 });
  assert.deepEqual(got, { x: 7, y: -3 });
});

/** A game where taking up the inserter leaves what `supply` says. */
const supplied = (supply: unknown, over: Parameters<typeof fakeHands>[0] = {}) => {
  const f = fakeHands({ pickUpEntity: async () => ({ ok: true }), ...over });
  let reads = 0;
  (f.hands.looks as any).p = { name: 'a1', bridge: { raw: async () => { reads++; return { ok: true, result: JSON.stringify({ asked: true, supply }) }; } } };
  return { ...f, reads: () => reads };
};
const engines = [{ name: 'assembling-machine-2', count: 8 }];
const INSERTER = { name: 'inserter', x: 13.5, y: 154.5 };

test('pick_up_entity asks once before the only supply of an item is taken up; with a second source it does not', async () => {
  const only = supplied({ items: [{ item: 'pipe', other: false, feeds: engines }], ends: [{ x: 59.5, y: 141.5 }] });
  const first = await run('pick_up_entity', only.hands, INSERTER);
  assert.equal(first.ok, false);
  assert.match(first.reason, /^not done yet: this inserter is the only supply of pipe for 8 assembling-machine-2 further down the belt \(end at 59.5, 141.5\).*again within 2 minutes$/);
  assert.equal((await run('pick_up_entity', only.hands, INSERTER)).ok, true);
  const two = supplied({ items: [{ item: 'pipe', other: true, feeds: engines }], ends: {} });
  assert.equal((await run('pick_up_entity', two.hands, INSERTER)).ok, true);
});

test('pick_up_entity: an inserter straight from a chest into a machine says that machine would stand', async () => {
  const f = supplied({ items: [{ item: 'iron-plate', other: false, feeds: [{ name: 'assembling-machine-1', count: 1 }] }], ends: {}, into: { name: 'assembling-machine-1', x: 3.5, y: 4.5 } });
  const r = await run('pick_up_entity', f.hands, { name: 'fast-inserter', x: 3.5, y: 6.5 });
  assert.match(r.reason, /only supply of iron-plate into the assembling-machine-1 at 3.5, 4.5: that machine would stand/);
});

test('pick_up_entity: what the agent placed itself in the last 10 minutes, and chests, are not asked about', async () => {
  const only = { items: [{ item: 'pipe', other: false, feeds: engines }], ends: {} };
  const at = async (tick: number) => {
    const f = supplied(only, { self: async () => ({ tick }) });
    f.memory.remember('placed', 'inserter@13.5,154.5', { name: 'inserter', position: { x: 13.5, y: 154.5 } }, { tick: 1000, wall: 0 });
    return { r: await run('pick_up_entity', f.hands, INSERTER), reads: f.reads() };
  };
  assert.deepEqual(await at(1000 + 36_000), { r: { ok: true }, reads: 0 });
  assert.equal((await at(1000 + 36_001)).r.ok, false);
  const chest = supplied(only);
  assert.equal((await run('pick_up_entity', chest.hands, { ...INSERTER, name: 'iron-chest' })).ok, true);
  assert.equal(chest.reads(), 0);
});

test('pick_up_entity: a belt the agent placed itself is still asked about for who lives on it', async () => {
  const f = fakeHands({ pickUpEntity: async () => ({ ok: true }), self: async () => ({ tick: 2000 }) });
  const stakes = { asked: true, cut: { at: { x: 13.5, y: 154.5 }, feeds: [{ name: 'stone-furnace', count: 4 }], ends: {}, items: ['coal'], other: {} } };
  (f.hands.looks as any).p = { name: 'a1', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(stakes) }) } };
  f.memory.remember('placed', 'transport-belt@13.5,154.5', { name: 'transport-belt', position: { x: 13.5, y: 154.5 } }, { tick: 1000, wall: 0 });
  const r = await run('pick_up_entity', f.hands, { ...INSERTER, name: 'transport-belt' });
  assert.match(r.reason, /^not done yet: machines live on the belt/);
});

test('mine says how grown a plant was, looked at before it is gone; other things are not looked up', async () => {
  const calls: string[] = [];
  const hands = {
    looks: { memory: new LookMemory(), changed: () => {} },
    nearby: async (_r: number, o: { names: string[] }) => { calls.push(`look ${o.names[0]}`); return [{ name: o.names[0], grown: 40 }]; },
    mine: async (t: { name: string }) => { calls.push(`mine ${t.name}`); return { ok: true, gained: {} }; },
  };
  assert.equal((await run('mine', hands, { name: 'yumako-tree', x: 1, y: 2 })).grown_percent, 40);
  assert.equal((await run('mine', hands, { name: 'tree-01', x: 1, y: 2 })).grown_percent, undefined);
  assert.deepEqual(calls, ['look yumako-tree', 'mine yumako-tree', 'mine tree-01']);
});

test('route_pipe takes a fluid name, empty for none', () => {
  const s = defaultTools().get('route_pipe')!.input_schema;
  const run = { from_x: 0, from_y: 0, to_x: 1, to_y: 0, dry_run: true, reason: 'r' };
  assert.equal(validateInput(s, run), null);
  assert.equal(validateInput(s, { ...run, fluid: '' }), null);
  assert.equal(validateInput(s, { ...run, fluid: 'water' }), null);
});

test('look_soil warns that a truncated read may count taken cells as free', async () => {
  const soil = (truncated: boolean) => () => ({ ok: true, tick: 1, ageTicks: 0, remembered: false, value: {
    area: { left_top: { x: 0, y: 0 }, right_bottom: { x: 80, y: 80 } }, total: { yumako: { soil_tiles: 0, covered_tiles: 0 }, jellynut: { soil_tiles: 0, covered_tiles: 0 } },
    yumako: [], jellynut: [], towers: [], ...(truncated ? { truncated: true } : {}),
  } });
  const cut = await run('look_soil', fakeHands({}, { soil: soil(true) }).hands, { x: 1, y: 2 });
  assert.match(String(cut.warning), /cells counted free may be taken/);
  assert.equal((await run('look_soil', fakeHands({}, { soil: soil(false) }).hands, { x: 1, y: 2 })).warning, undefined);
});

test('a waiting chat line cuts ship_status as it cuts platform_go', async () => {
  const watch = defaultTools({ interrupted: async () => true }).get('ship_status')!.watch!;
  assert.equal(await watch(fakeHands().hands)(), 'chat');
});
