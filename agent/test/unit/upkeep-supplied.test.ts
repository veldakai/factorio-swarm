// Upkeep walks to no machine an inserter supplies, nor to an idle one of unknown state: the furnaces of a live game, replayed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { suppliedByInserter } from '../../../rig/src/fed.ts';
import type { Hovered } from '../../../rig/src/senses.ts';
import type { Burn } from '../../../rig/src/routines/refuel.ts';
import { makeUpkeep, type UpkeepHands } from '../../src/upkeep.ts';

const burn: Burn = { watts: (n) => (n === 'stone-furnace' || n === 'boiler' ? 100000 : undefined), joules: () => 4e6 };
const furnace = (x: number, y: number, over: Partial<Hovered> = {}): Hovered => ({ name: 'stone-furnace', type: 'furnace', position: { x, y }, status: 'no_ingredients', fuel: [{ name: 'coal', count: 5 }], ...over });
const see = (m: Memory, h: Hovered, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick, wall: 0 });
const ent = (name: string, x: number, y: number, direction = 0) => ({ name, position: { x, y }, direction, box: { left_top: { x: x - (name.endsWith('furnace') ? 1 : 0.5), y: y - (name.endsWith('furnace') ? 1 : 0.5) }, right_bottom: { x: x + (name.endsWith('furnace') ? 1 : 0.5), y: y + (name.endsWith('furnace') ? 1 : 0.5) } } });
/** A belt along y 102.5 and an inserter at y 101.5 under each furnace of the row at y 100 (it picks up from the south). */
const screen = (m: Memory, tick: number, xs: number[], inserters = true) => m.remember('around', 'row', { rect: { left_top: { x: -70, y: 90 }, right_bottom: { x: 0, y: 115 } }, resources: [], entities: xs.flatMap((x) => [ent('stone-furnace', x, 100), ent('transport-belt', x + 0.5, 102.5, 4), ...(inserters ? [ent('inserter', x + 0.5, 101.5, 8)] : [])]) }, { tick, wall: 0 });

function rig(b: Burn = burn) {
  const memory = new Memory();
  const st = { tick: 1000, walks: [] as string[], left: [] as string[], looks: [] as number[], pos: { x: -40, y: 110 } };
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => st.pos, look: async (e) => { st.looks.push(e.position.x); }, carried: async () => 100,
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'none' }), changed: () => {},
    round: async (o) => {
      st.walks.push(o.machines.map((m) => `${m.name}@${m.position.x}`).join(','));
      st.left.push(...o.machines.filter((m) => o.leave?.(m)).map((m) => `${m.position.x}`));
      return { ok: true, item: 'coal', target: 25, reserve: 0, carried: 100, left: 80, machines: [], unreachable: [], seconds: 1, routine: 'refuel_round', version: 2 };
    },
  };
  return { memory, st, up: makeUpkeep({ memory, tick: async () => st.tick, hands, burn: b, now: () => 0 }) };
}

test('furnaces seen idle minutes ago with fuel left bring no walk', async () => {
  const r = rig();
  for (const x of [-38, -40, -52, -54]) see(r.memory, furnace(x, 100), 1000);
  r.st.tick = 1000 + 6 * 3600;
  assert.equal(await r.up.step(), undefined);
  assert.deepEqual(r.st.walks, []);
});

test('an inserter from a belt supplies a furnace: without the inserter it does not', () => {
  const m = new Memory();
  screen(m, 10, [-38]);
  assert.equal(suppliedByInserter(m, furnace(-38, 100)), true);
  assert.equal(suppliedByInserter(m, furnace(-44, 100)), false);
  screen(m, 20, [-38], false); // a later screen of the spot without it
  assert.equal(suppliedByInserter(m, furnace(-38, 100)), false);
});

const dry = (x: number) => furnace(x, 100, { status: 'no_fuel', fuel: undefined });
const LINE = /^Fuel upkeep: no coal reaches 2 furnaces near -39,100: run a coal belt to them \(route_belt, build_smelter\) and check the inserter\.$/;

test('a supplied furnace that stays dry is looked at when near, then told every 10 minutes and fuelled by hand', async () => {
  const r = rig();
  r.st.pos = { x: -40, y: 105 };
  screen(r.memory, 500, [-38, -40]);
  for (const x of [-38, -40]) see(r.memory, dry(x), 1000);
  assert.equal(await r.up.step(), undefined);
  r.st.tick = 1000 + 7200; // exactly two minutes dry: not yet
  assert.equal(await r.up.step(), undefined);
  assert.deepEqual([r.st.walks, r.st.looks], [[], []]);
  r.st.tick += 1;
  r.st.pos = { x: -40, y: 110 };
  const rep = (await r.up.step())!;
  assert.deepEqual(r.st.looks.sort(), [-38, -40].sort());
  assert.match(rep.line, LINE);
  for (const x of [-38, -40]) see(r.memory, dry(x), r.st.tick + 1); // what the hovers read
  r.st.tick += 2;
  assert.ok((await r.up.step())!.ran);
  assert.equal(r.st.walks.length, 1);
  assert.deepEqual(r.st.left, []); // not left out: it is fuelled by hand
  r.st.tick = 1000 + 7201 + 36000;
  assert.match((await r.up.step())!.line, LINE);
});

test('a supplied furnace seen dry far away brings no walk and no hover, only the line', async () => {
  const r = rig();
  r.st.pos = { x: 200, y: 200 };
  screen(r.memory, 500, [-38, -40]);
  for (const x of [-38, -40]) see(r.memory, dry(x), 1000);
  r.st.tick = 9000;
  assert.match((await r.up.step())!.line, LINE);
  assert.deepEqual([r.st.walks, r.st.looks], [[], []]);
});

test('once the fuel last seen is spent a supplied furnace on screen is hovered, one far away is not', async () => {
  const r = rig();
  screen(r.memory, 500, [-38]);
  see(r.memory, furnace(-38, 100, { status: 'working' }), 1000); // 5 coal at 100 kW: 200 s
  r.st.tick = 1000 + 200 * 60;
  await r.up.step();
  assert.deepEqual(r.st.looks, []);
  r.st.tick += 1;
  r.st.pos = { x: 200, y: 200 };
  await r.up.step();
  assert.deepEqual(r.st.looks, []);
  r.st.pos = { x: -40, y: 110 };
  await r.up.step();
  await r.up.step();
  assert.deepEqual([r.st.looks, r.st.walks], [[-38], []]);
});

test('a belt or chest seen with ore only supplies no fuel; with coal, or unseen, it does', () => {
  const m = new Memory();
  screen(m, 10, [-38]);
  const belt = (names: string[], tick: number) => m.remember('at', 'transport-belt@-37.5,102.5', { name: 'transport-belt', type: 'transport-belt', position: { x: -37.5, y: 102.5 }, contents: names.map((name) => ({ name, count: 4 })) }, { tick, wall: 0 });
  assert.equal(suppliedByInserter(m, furnace(-38, 100)), true);
  belt(['iron-ore'], 20);
  assert.equal(suppliedByInserter(m, furnace(-38, 100)), false);
  belt(['iron-ore', 'coal'], 30);
  assert.equal(suppliedByInserter(m, furnace(-38, 100)), true);
});

test('an idle hand-fed furnace with 5 coal is visited later, not at once', async () => {
  const r = rig({ watts: () => 90000, joules: () => 4e6 }); // 5 coal: 222 s
  see(r.memory, furnace(-38, 100), 1000);
  r.st.tick = 1000 + 300 * 60;
  assert.equal(await r.up.step(), undefined);
  r.st.tick = 1000 + 410 * 60;
  assert.ok((await r.up.step())!.ran);
  assert.equal(r.st.walks.length, 1);
});

test('a hand-fed furnace run dry is walked to; a supplied one in the same round is left unfuelled', async () => {
  const r = rig();
  screen(r.memory, 500, [-38]);
  see(r.memory, furnace(-38, 100, { status: 'working' }), 1000);
  see(r.memory, furnace(-22, 127, { status: 'no_fuel', fuel: undefined }), 1000);
  await r.up.step();
  assert.deepEqual(r.st.walks, ['stone-furnace@-22']);
});

test('a dry boiler is fuelled first, inserter or not', async () => {
  const r = rig();
  screen(r.memory, 500, [-38]);
  see(r.memory, { name: 'boiler', type: 'boiler', position: { x: -38, y: 100 }, status: 'no_fuel' }, 1000);
  const rep = (await r.up.step())!;
  assert.ok(rep.ran);
  assert.match(r.st.walks[0]!, /^boiler@-38$/);
});

test('many machines are asked about with one read of the remembered screens; a change is seen at once', () => {
  const m = new Memory();
  for (let i = 0; i < 40; i++) m.remember('around', `s${i}`, { rect: { left_top: { x: i * 10, y: 90 }, right_bottom: { x: i * 10 + 10, y: 115 } }, entities: [ent('stone-furnace', i * 10 + 4, 100), ent('transport-belt', i * 10 + 4.5, 102.5, 4), ent('inserter', i * 10 + 4.5, 101.5, 8)] }, { tick: 10, wall: 0 });
  let reads = 0;
  const recall = m.recall.bind(m);
  m.recall = ((...a: Parameters<typeof recall>) => { reads++; return recall(...a); }) as typeof m.recall;
  for (let i = 0; i < 40; i++) assert.equal(suppliedByInserter(m, furnace(i * 10 + 4, 100)), true);
  assert.equal(reads, 40);
  m.remember('fed', 'x', {}, { tick: 11, wall: 0 }); // another kind of fact changes nothing here
  suppliedByInserter(m, furnace(4, 100));
  assert.equal(reads, 40);
  m.remember('around', 'later', { rect: { left_top: { x: 0, y: 90 }, right_bottom: { x: 10, y: 115 } }, entities: [] }, { tick: 20, wall: 0 });
  assert.equal(suppliedByInserter(m, furnace(4, 100)), false);
  assert.equal(suppliedByInserter(m, furnace(14, 100)), true);
});
