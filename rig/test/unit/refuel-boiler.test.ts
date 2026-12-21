// Unit: refuel_round covers the boiler first, to a target that lasts about 10 minutes, and names its fuel and how long it lasts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../src/memory.ts';
import { refuelRound, burnOf, type RefuelHands } from '../../src/routines/refuel.ts';
import { loadGameData } from '../../src/gamedata.ts';
import type { Pos } from '../../src/senses.ts';

type M = { name: string; type: string; position: Pos; fuel: number };
function world(machines: M[], coal: number) {
  const memory = new Memory();
  const log: string[] = [];
  let me: Pos = { x: 0, y: 0 }, left = coal, hovers = 0;
  const at = (p: Pos) => machines.find((m) => Math.hypot(m.position.x - p.x, m.position.y - p.y) < 0.5)!;
  const hands = {
    self: async () => ({ position: me }),
    walkTo: async (p: Pos) => { log.push(`walk ${p.x}`); me = { ...p }; return { ok: true }; },
    insertInto: async (e: { position: Pos }, _i: string, n?: number) => { const m = at(e.position); log.push(`insert ${m.name} ${n}`); m.fuel += n!; left -= n!; return { ok: true, moved: n!, requested: n! }; },
    releaseAll: async () => {},
    looks: {
      memory, changed: () => {},
      inventory: async () => ({ ok: true, value: [{ name: 'coal', count: left }], tick: 1, ageTicks: 0, remembered: false }),
      at: async (t: { position: Pos }) => {
        const m = at(t.position); hovers++;
        const v = { name: m.name, type: m.type, position: m.position, status: 'working', ...(m.fuel ? { fuel: [{ name: 'coal', count: m.fuel }] } : {}) };
        memory.remember('at', `${m.name}@${m.position.x},${m.position.y}`, v, { tick: 100 + hovers, wall: 0 });
        return { ok: true, value: v, tick: 100 + hovers, ageTicks: 0, remembered: false };
      },
    },
  } as unknown as RefuelHands;
  return { hands, memory, log, machines };
}
const drill = (x: number, fuel = 0): M => ({ name: 'burner-mining-drill', type: 'mining-drill', position: { x, y: 0 }, fuel });
const boiler = (x: number, fuel = 0): M => ({ name: 'boiler', type: 'boiler', position: { x, y: 0 }, fuel });
const burn = burnOf(loadGameData());

test('the boiler is visited first, though a drill is nearer, and filled to the 10 minute target whatever target was asked', async () => {
  const w = world([drill(5), boiler(40), drill(10)], 200);
  const r = await refuelRound(w.hands, { target: 5, reserve: 0, burn, machines: w.machines.map((m) => ({ name: m.name, position: m.position })) });
  assert.ok(r.ok);
  assert.equal(r.machines[0].name, 'boiler', 'first row');
  assert.deepEqual(w.log.filter((l) => l.startsWith('insert')), ['insert boiler 20', 'insert burner-mining-drill 5', 'insert burner-mining-drill 5']);
  assert.equal(r.machines[0].now, 20);
  assert.equal(r.machines[0].lastsMinutes, 13.3); // 20 coal at 0.025 coal/s (the 100 kW floor)
  assert.match(r.boiler!, /^the boiler at 40, 0 holds 20 coal, enough for about 13\.3 min at 1\.5 coal a minute$/);
});

test('a plant that draws a lot gets a full stack, and a short bag shares what is left after the boiler', async () => {
  const w = world([drill(5), boiler(40)], 60);
  for (let i = 0; i < 3; i++) w.memory.remember('at', `ed${i}`, { name: 'electric-mining-drill', type: 'mining-drill', position: { x: 100 + i, y: 3 }, status: 'working' }, { tick: 1, wall: 0 }); // 3 x 90 kW
  const r = await refuelRound(w.hands, { target: 20, reserve: 10, burn, machines: w.machines.map((m) => ({ name: m.name, position: m.position })) });
  assert.ok(r.ok);
  assert.equal(r.machines[0].name, 'boiler');
  assert.equal(r.machines[0].added, 41, 'priority: 270 kW = 0.0675 coal/s x 600 s = 40.5: 41 coal, within what the bag can spare (60 - 10 reserve)');
  assert.equal(r.machines[1].added, 9, 'the drill gets the rest: 50 - 41');
});
