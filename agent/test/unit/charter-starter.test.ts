// Unit: starter-base-60 asks for builds that run with nobody carrying: unfed machines fail its goals, fed ones pass; mall before science.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { assess, type HandRead, type Part } from '../../../rig/src/by-hand.ts';
import { rememberByHand } from '../../src/by-hand-tool.ts';
import { evaluate, loadCharter, tasksOf, type Goal } from '../../src/goals.ts';

const charter = loadCharter('starter-base-60');
const tasks = charter.goals.flatMap(tasksOf);
const working = tasks.filter((g) => g.check?.kind === 'state' && g.check.is === 'runs_itself');
type Runs = { entity: string; count: number; item?: string };

/** count machines of the goal, their inputs fed by drill, belt and inserter (fed) or from a chest only hands fill. */
function build(c: Runs, fed: boolean): HandRead {
  let id = 0;
  const parts: Part[] = [];
  const part = (type: string, name: string, o: Partial<Part> = {}) => { const p: Part = { id: ++id, type, name, x: id, y: 0, ...o }; parts.push(p); return p; };
  const type = c.entity === 'gun-turret' ? 'ammo-turret' : c.entity === 'stone-furnace' ? 'furnace' : c.entity.startsWith('assembling') ? 'assembling-machine' : c.entity;
  const inputs = type === 'boiler' || type === 'furnace' ? ['coal', 'iron-ore'] : type === 'lab' ? ['automation-science-pack'] : type === 'ammo-turret' ? ['firearm-magazine'] : ['iron-plate'];
  const sources = (type === 'boiler' ? ['coal'] : inputs).map((item) => {
    const box = part(fed ? 'transport-belt' : 'container', fed ? 'transport-belt' : 'iron-chest');
    if (fed) part('mining-drill', 'electric-mining-drill', { makes: [item], drop: box.id });
    return box;
  });
  for (let i = 0; i < c.count; i++) {
    const m = part(type, c.entity, { ...(type === 'boiler' || type === 'furnace' ? { burner: true } : {}),
      ...(type === 'assembling-machine' ? { needs: inputs, makes: [c.item!] } : {}), ...(type === 'furnace' ? { makes: ['iron-plate'] } : {}) });
    for (const s of sources) part('inserter', 'inserter', { pick: s.id, drop: m.id });
  }
  return { parts, fuels: ['coal'], ammo: ['firearm-magazine'], packs: ['automation-science-pack'] };
}

const verdict = (g: Goal, fed: boolean) => {
  const m = new Memory();
  const box = { left_top: { x: -1e4, y: -1e4 }, right_bottom: { x: 1e4, y: 1e4 } };
  rememberByHand(m, box, assess(build(g.check as unknown as Runs, fed)), { tick: 10, wall: 0 });
  return evaluate(charter, { memory: m, events: [], tick: 20 }).get(g.id)!.status;
};

test('every goal that means a working build: unfed machines fail it, fed ones pass', () => {
  assert.deepEqual(working.map((g) => g.id), ['boilers-fed', 'boilers-2', 'array-stands', 'array-stands-2', 'mall-belts', 'mall-inserters', 'mall-machines',
    'mall-drills', 'mall-magazines', 'turrets-4-fed', 'turrets-12-armed', 'red-machines', 'labs-5-work', 'green-machines', 'labs-10']);
  for (const g of working) {
    assert.equal(verdict(g, false), 'not_done', g.id + ' unfed');
    assert.equal(verdict(g, true), 'done', g.id + ' fed');
  }
});

test('labs-5-work is about red packs: green not yet made does not fail it, red by hand does; labs-10 wants every pack', () => {
  const judge = (id: string, fed: boolean) => {
    const g = tasks.find((t) => t.id === id)!;
    const read = build(g.check as unknown as Runs, fed);
    read.packs = ['automation-science-pack', 'logistic-science-pack'];
    const m = new Memory();
    rememberByHand(m, { left_top: { x: -1e4, y: -1e4 }, right_bottom: { x: 1e4, y: 1e4 } }, assess(read), { tick: 10, wall: 0 });
    return evaluate(charter, { memory: m, events: [], tick: 20 }).get(id)!.status;
  };
  assert.equal(judge('labs-5-work', true), 'done');
  assert.equal(judge('labs-5-work', false), 'not_done');
  assert.equal(judge('labs-10', true), 'not_done');
});

test('machines only seen do not pass them', () => {
  const m = new Memory();
  for (let i = 0; i < 40; i++) m.remember('at', `am${i}`, { name: 'assembling-machine-1', type: 'assembling-machine', position: { x: i * 3, y: 0 }, status: 'working' }, { tick: 10, wall: 0 });
  const r = evaluate(charter, { memory: m, events: [], tick: 20 });
  for (const id of ['mall-belts', 'red-machines', 'green-machines']) assert.notEqual(r.get(id)!.status, 'done', id);
});

test('order: plates, first turrets, the mall, then what needs the magazine belt, then science', () => {
  const at = (id: string) => { const i = tasks.findIndex((g) => g.id === id); assert.ok(i >= 0, id); return i; };
  const order = ['iron-rate-225', 'copper-rate-75', 'turrets-4', 'turrets-4-armed', 'mall-belts', 'mall-magazines', 'turrets-4-fed', 'turrets-12-armed', 'red-machines', 'damage-known'];
  assert.deepEqual(order.map(at), order.map(at).toSorted((a, b) => a - b));
});
