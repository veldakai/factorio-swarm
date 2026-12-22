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

function rig() {
  const memory = new Memory();
  const st = { tick: 1000, walks: [] as string[], left: [] as string[] };
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: -40, y: 110 }), carried: async () => 100,
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'none' }), changed: () => {},
    round: async (o) => {
      st.walks.push(o.machines.map((m) => `${m.name}@${m.position.x}`).join(','));
      st.left.push(...o.machines.filter((m) => o.leave?.(m)).map((m) => `${m.position.x}`));
      return { ok: true, item: 'coal', target: 25, reserve: 0, carried: 100, left: 80, machines: [], unreachable: [], seconds: 1, routine: 'refuel_round', version: 2 };
    },
  };
  return { memory, st, up: makeUpkeep({ memory, tick: async () => st.tick, hands, burn, now: () => 0 }) };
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

test('a supplied furnace run dry is not walked to; the belt is named once, again only after it had fuel', async () => {
  const r = rig();
  screen(r.memory, 500, [-38, -40]);
  for (const x of [-38, -40]) see(r.memory, furnace(x, 100, { status: 'no_fuel', fuel: undefined }), 1000);
  const rep = (await r.up.step())!;
  assert.equal(rep.line, 'Fuel upkeep: coal does not reach 2 furnaces near -39,100: look at the belt.');
  r.st.tick += 36000;
  assert.equal(await r.up.step(), undefined);
  assert.deepEqual(r.st.walks, []);
  see(r.memory, furnace(-38, 100, { status: 'working' }), r.st.tick);
  assert.equal(await r.up.step(), undefined);
  see(r.memory, furnace(-38, 100, { status: 'no_fuel', fuel: undefined }), r.st.tick + 1);
  r.st.tick += 2;
  assert.match((await r.up.step())!.line, /coal does not reach 1 furnace near -38,100/);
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
