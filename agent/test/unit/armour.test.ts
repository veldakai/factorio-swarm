// The armour duty (agent/src/armour.ts) against a fake body and fake chests: after a respawn, before a trip, after the corpse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armourDuty, FETCH_TILES, RETRY_TICKS, TRIP_TILES, type ArmourOptions } from '../../src/armour.ts';
import { DutyBook, dutyChain } from '../../src/duties.ts';
import { createTracer } from '../../src/trace.ts';
import type { Chest } from '../../src/chests.ts';
import { ToolRegistry, defaultTools, validateInput, type Hands, type Tool } from '../../src/tools.ts';
import type { ArmHands } from '../../../rig/src/routines/arm.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import type { Stack } from '../../../rig/src/routines/gear-up.ts';
import { gearBody, stack } from '../../../rig/test/unit/gear-body.ts';

const recipes = loadGameData().recipes;
const COST = { 'heavy-armor': { 'copper-plate': 100, 'steel-plate': 50 } };
const COPPER: Chest = { name: 'iron-chest', x: -13.5, y: 40.5, items: { 'copper-plate': 400 }, tick: 900 };
const STEEL: Chest = { name: 'wooden-chest', x: -20.5, y: 39.5, items: { 'steel-plate': 80 }, tick: 900 };

function world(o: { bag?: Stack[]; armor?: string | null; chests?: Chest[]; over?: Partial<ArmourOptions> } = {}) {
  const b = gearBody(o.bag ?? [stack('firearm-magazine', 10)], { armor: o.armor ?? null }, { cost: COST });
  const chests = (o.chests ?? [COPPER, STEEL]).map((c) => ({ ...c, items: { ...c.items } }));
  const at = { tick: 1000 }, walks: string[] = [];
  let open: Chest | undefined;
  const take = {
    self: b.h.self, clearCursor: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), space: async () => 1000,
    walkTo: async (p: { x: number; y: number }) => { walks.push(`${p.x},${p.y}`); return { ok: true, position: p }; },
    openEntity: async (e: { position: { x: number; y: number } }) => {
      open = chests.find((c) => c.x === e.position.x && c.y === e.position.y);
      return open ? { ok: true, opened: { inventories: { contents: { items: Object.entries(open.items).map(([name, count], i) => ({ name, count, slot: i + 1 })) } } } } : { ok: false, reason: 'not found' };
    },
    pickFromSlot: async (_e: unknown, _r: string, slot: number, n: number) => {
      const item = Object.keys(open!.items)[slot - 1]!;
      open!.items[item]! -= n;
      const s = b.inv.find((x) => x.name === item);
      if (s) s.count += n; else b.inv.push(stack(item, n));
      return { ok: true };
    },
  } as unknown as ArmHands;
  const duty = armourDuty({ hands: b.h, take, tick: async () => at.tick, chests: async () => chests, recipes, ...o.over });
  return { ...b, duty, at, walks, chests, take };
}

test('after a respawn without armour: copper and steel come from the chests, heavy armour is made and worn; then nothing more', async () => {
  const w = world();
  const r = await w.duty.step();
  assert.equal(w.g.armor, 'heavy-armor');
  assert.equal(r!.ran, true);
  assert.match(r!.line, /^Armour: crafted heavy-armor/);
  assert.ok('reminder' in r!);
  assert.deepEqual([w.chests[0]!.items['copper-plate'], w.chests[1]!.items['steel-plate']], [300, 30], 'exactly what is needed');
  assert.equal(await w.duty.step(), undefined);
  assert.equal(w.walks.length, 2);
});

test('material in the bag is used at once, all of it if need be', async () => {
  const w = world({ bag: [stack('copper-plate', 100), stack('steel-plate', 50)] });
  await w.duty.step();
  assert.equal(w.g.armor, 'heavy-armor');
  assert.deepEqual(w.walks, []);
});

test('a craft that fails with the plates in the bag is not tried again at every boundary; plates that arrive later are used at once', async () => {
  const w = world({ bag: [stack('copper-plate', 100), stack('steel-plate', 50)] });
  let tries = 0;
  const craft = w.h.craft;
  w.h.craft = (async () => { tries++; return { ok: false, reason: 'no' }; }) as unknown as typeof craft;
  await w.duty.step();
  await w.duty.step();
  await w.duty.step();
  assert.equal(tries, 1);
  w.at.tick += RETRY_TICKS;
  w.h.craft = craft;
  await w.duty.step();
  assert.equal(w.g.armor, 'heavy-armor');

  const late = world({ chests: [] });
  await late.duty.step(); // nothing to fetch: the next try is due after RETRY_TICKS
  late.inv.push(stack('copper-plate', 100), stack('steel-plate', 50));
  await late.duty.step();
  assert.equal(late.g.armor, 'heavy-armor');
});

test('the best armour in the bag is worn, with equipment from the bag in its grid, and nothing is made', async () => {
  const w = world({ bag: [stack('heavy-armor'), stack('modular-armor'), stack('energy-shield-equipment', 2), stack('advanced-circuit', 200), stack('steel-plate', 500)] });
  await w.duty.step();
  assert.equal(w.g.armor, 'modular-armor');
  assert.equal(w.grids['modular-armor']!.length, 2);
  assert.deepEqual(w.calls.filter((c) => c.startsWith('craft')), []);
  assert.equal(await w.duty.step(), undefined);
});

test('equipment that finds no use in the grid does not open its window again and again', async () => {
  const w = world({ armor: 'modular-armor', bag: [stack('energy-shield-equipment', 3)] });
  await w.duty.step();
  await w.duty.step();
  await w.duty.step();
  assert.equal(w.calls.filter((c) => c === 'open grid').length, 1);
});

test('one item without a chest: no walk, the line says what is missing, once; tried again after RETRY_TICKS', async () => {
  const w = world({ chests: [COPPER] });
  const r = await w.duty.step();
  assert.match(r!.line, /you wear no good armour; heavy-armor needs 100 more copper-plate, 50 more steel-plate; no chest within 150 tiles is known to hold enough steel-plate/);
  assert.deepEqual(w.walks, []);
  assert.equal(await w.duty.step(), undefined);
  w.chests.push({ ...STEEL, items: { ...STEEL.items } });
  w.at.tick += RETRY_TICKS - 1;
  assert.equal(await w.duty.step(), undefined);
  w.at.tick += 1;
  assert.equal((await w.duty.step())!.ran, true);
  assert.equal(w.g.armor, 'heavy-armor');
});

test('a chest that holds less than was seen: what was taken stays in the bag, and the line names only the rest', async () => {
  const w = world({ bag: [], chests: [COPPER, STEEL] }), seen = w.chests.map((c) => ({ ...c, items: { ...c.items } }));
  w.chests[1]!.items['steel-plate'] = 20;
  const duty = armourDuty({ hands: w.h, take: w.take, tick: async () => 1000, chests: async () => seen, recipes });
  const r = await duty.step();
  assert.match(r!.line, /heavy-armor needs 30 more steel-plate; could not take 50 steel-plate from the wooden-chest at -20.5, 39.5: only 20/);
  assert.equal(w.has('copper-plate'), 100);
});

test('chests left alone: one that feeds a machine, one too far, one behind biters, one with too little', async () => {
  for (const [why, chests, over] of [
    ['feeds', [COPPER, { ...STEEL, feeds: true as const }], {}],
    ['far', [COPPER, { ...STEEL, x: FETCH_TILES + 1, y: 0 }], {}],
    ['biters', [COPPER, STEEL], { safe: (_: unknown, to: { x: number }) => to.x !== STEEL.x }],
    ['little', [COPPER, { ...STEEL, items: { 'steel-plate': 49 } }], {}],
  ] as [string, Chest[], Partial<ArmourOptions>][]) {
    const w = world({ chests, over });
    await w.duty.step();
    assert.deepEqual(w.walks, [], why);
  }
  const edge = world({ chests: [COPPER, { ...STEEL, x: FETCH_TILES, y: 0 }] });
  await edge.duty.step();
  assert.equal(edge.g.armor, 'heavy-armor', 'at the limit it is fetched');
});

test('an enemy on the screen, an open window and a full hand: not now', async () => {
  const w = world({ over: { enemies: async () => true } });
  assert.equal(await w.duty.step(), undefined);
  const busy = world();
  const self = busy.h.self;
  busy.h.self = async () => ({ ...(await self()), opened: 'entity' });
  assert.equal(await busy.duty.step(), undefined);
  assert.deepEqual([...w.walks, ...busy.walks], []);
});

test('a dead body: no error, nothing done', async () => {
  const w = world();
  w.h.gear = async () => { throw new Error('there is no character (dead or in remote view)'); };
  assert.equal(await w.duty.step(), undefined);
});

const tool = (name: string, run: Tool['run'] = async () => ({ ok: true })): Tool => ({ name, description: name, run,
  input_schema: { type: 'object', properties: { name: { type: 'string', description: '' }, x: { type: 'number', description: '' }, y: { type: 'number', description: '' } }, required: ['x', 'y'], additionalProperties: false } });
const call = (w: ReturnType<typeof world>, t: Tool, i: Record<string, unknown>) => w.duty.tools(new ToolRegistry().add(t)).get(t.name)!.run({} as Hands, i);

test('a trip over TRIP_TILES puts armour on before the tool runs; at the limit and for a fight it does not', async () => {
  const w = world();
  let worn: string | null = '';
  const walk = tool('walk_to', async () => { worn = w.g.armor; return { ok: true }; });
  assert.deepEqual(await call(w, walk, { x: TRIP_TILES, y: 0 }), { ok: true });
  assert.equal(worn, null);
  assert.deepEqual(await call(w, tool('fight'), { x: 900, y: 0 }), { ok: true });
  assert.equal(w.g.armor, null);
  const r = await call(w, walk, { x: TRIP_TILES + 1, y: 0 });
  assert.equal(worn, 'heavy-armor');
  assert.match(String((r as { armour?: string }).armour), /crafted heavy-armor/);
});

test('a trip that must start bare is not refused: the result says what is missing, every time', async () => {
  const w = world({ chests: [] });
  for (let i = 0; i < 2; i++) {
    const r = await call(w, tool('walk_to'), { x: 800, y: 0 });
    assert.equal(r.ok, true);
    assert.match(String((r as { armour?: string }).armour), /you wear no good armour; heavy-armor needs 100 more copper-plate, 50 more steel-plate/);
  }
});

test('back at the corpse: the armour it held is worn again as soon as it is emptied, its grid as it was', async () => {
  const w = world({ armor: 'heavy-armor' });
  w.grids['modular-armor'] = [{ name: 'energy-shield-equipment', x: 0, y: 0, w: 2, h: 2 }];
  const mine = tool('mine', async () => { w.inv.push(stack('modular-armor')); return { ok: true }; });
  const r = await call(w, mine, { name: 'character-corpse', x: 5, y: 5 });
  assert.equal(w.g.armor, 'modular-armor');
  assert.match(String((r as { armour?: string }).armour), /put on modular-armor/);
  assert.equal(w.grids['modular-armor'].length, 1);
  const w2 = world({ armor: 'heavy-armor' }); // the same by the quick way
  const r2 = await call(w2, tool('take_from', async () => { w2.inv.push(stack('modular-armor')); return { ok: true }; }), { name: 'character-corpse', x: 5, y: 5 });
  assert.match(String((r2 as { armour?: string }).armour), /put on modular-armor/);
  assert.deepEqual(await call(world({ armor: null }), tool('mine'), { name: 'tree-01', x: 5, y: 5 }), { ok: true }, 'a tree is no corpse');
});

test('gear_up says where the missing material lies', async () => {
  const w = world({ armor: 'heavy-armor', chests: [{ ...STEEL, items: { 'steel-plate': 200, 'advanced-circuit': 20 } }] });
  const t = { ...tool('gear_up'), run: async () => ({ ok: true, missing: { 'modular-armor': { 'advanced-circuit': 30, 'steel-plate': 50 }, '2 energy-shield-equipment': { 'steel-plate': 20, battery: 5 } } }) } as Tool;
  const r = await call(w, t, {}) as unknown as { lies_at: string[] };
  assert.match(r.lies_at[0]!, /^30 advanced-circuit: 20 advanced-circuit in the wooden-chest at -20.5, 39.5/);
  assert.match(r.lies_at[1]!, /^70 steel-plate: 200 steel-plate in/);
  assert.equal(r.lies_at[2], '5 battery: no chest seen with it');
});

test('gear_up takes heavy and heavy-armor for heavy armour', async () => {
  const gear = defaultTools().get('gear_up')!;
  for (const armour of ['heavy', 'heavy-armor']) assert.equal(validateInput(gear.input_schema, { armour }), null, armour);
  assert.match(String(validateInput(gear.input_schema, { armour: 'steel' })), /must be one of/);
});

test('insert_into on a nearly empty turret says where the magazines it needs lie', async () => {
  const w = world({ chests: [{ ...STEEL, items: { 'piercing-rounds-magazine': 200 } }] });
  const t = { ...tool('insert_into'), run: async () => ({ ok: false, reason: 'only 1 left', missing: { 'the gun turret at 5, 5': { 'piercing-rounds-magazine': 9 } } }) } as Tool;
  const r = await call(w, t, { name: 'gun-turret', x: 5, y: 5 }) as unknown as { lies_at: string[] };
  assert.match(r.lies_at[0]!, /^9 piercing-rounds-magazine: 200 piercing-rounds-magazine in the wooden-chest at -20.5, 39.5/);
});

test('in the chain of the duties it comes before a fuel notice, which is kept', async () => {
  const w = world();
  const up = dutyChain({ book: new DutyBook({ agent: 'a1', tracer: createTracer({ sink: () => {} }) }), first: { name: 'armour', run: (s) => w.duty.step(s) }, turns: [], ordered: async () => false,
    fuel: { step: async () => ({ line: 'Fuel upkeep: no coal.', ran: false, ok: false }) } as never });
  const r = await up.step({ boundary: true });
  assert.equal(w.g.armor, 'heavy-armor');
  assert.match(r!.line, /^Armour: .* Fuel upkeep: no coal\.$/);
});

test('the real tool set: walk_to and mine are wrapped, look_at is not, gear_up takes the armour by name and power armour names its price', () => {
  const w = world(), plain = defaultTools(), armoured = w.duty.tools(plain);
  assert.deepEqual(armoured.specs().map((s) => s.name), plain.specs().map((s) => s.name));
  for (const n of ['walk_to', 'mine', 'take_from']) assert.notEqual(armoured.get(n)!.run, plain.get(n)!.run, n);
  for (const n of ['look_at', 'fight', 'clear_nest']) assert.equal(armoured.get(n), plain.get(n), n);
  const p = plain.get('gear_up')!.input_schema;
  assert.deepEqual(p.properties.armour!.enum, ['', 'heavy', 'heavy-armor', 'modular-armor', 'power-armor']);
  assert.match(p.properties.armour!.description!, /energy-shield-equipment is researched.*power-armor: only when an order says so/);
});
