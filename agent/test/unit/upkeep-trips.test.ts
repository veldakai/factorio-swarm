// Unit: the automatic walks are worth it: far hand-fed machines wait, and a machine that is gone is forgotten. Fake clock and body.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import type { Burn, RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { Board } from '../../src/board.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { fakeHands } from './helpers.ts';
import { makeUpkeep, boardRoundTeam, FAR_TILES, GAP_TICKS, WAITING_TICKS, type RoundTeam, type UpkeepHands, type UpkeepOptions } from '../../src/upkeep.ts';

const burn: Burn = { watts: (n) => (n === 'boiler' ? 1.8e6 : 100000), joules: () => 4e6 };

function rig(o: { team?: RoundTeam; gone?: boolean; trips?: UpkeepOptions['trips'] } = {}) {
  const memory = new Memory(), st = { tick: 1000, pos: { x: 0, y: 0 } as Pos, rounds: [] as string[][] };
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => st.pos, carried: async () => 100,
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'no' }), changed: () => {},
    round: async (r) => {
      st.rounds.push(r.machines.map((m) => `${m.name}@${m.position.x}`));
      const rows = r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: 0, added: 25, now: 25, status: 'working' }));
      const unreachable = o.gone ? r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, reason: 'nothing there any more' })) : [];
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 100, left: 50, unreachable, seconds: 1, routine: 'refuel', version: 1, machines: o.gone ? [] : rows } as RefuelResult;
    },
  };
  const up = makeUpkeep({ memory, tick: async () => st.tick, hands, burn, now: () => 0, ...(o.team ? { roundTeam: o.team } : {}), ...(o.trips ? { trips: o.trips } : {}) });
  const see = (name: string, x: number, over: Partial<Hovered> = {}, wall = 0) =>
    memory.remember('at', `${name}@${x},0`, { name, type: 'furnace', position: { x, y: 0 }, status: 'no_fuel', fuel: [], ...over } as Hovered, { tick: st.tick, wall });
  return { memory, st, up, see };
}

test('a far furnace and burner drill wait; one line says where, once per 10 minutes', async () => {
  const r = rig();
  r.see('stone-furnace', 150); r.see('burner-mining-drill', 140, { type: 'mining-drill', mining_target: { name: 'iron-ore' } } as Partial<Hovered>);
  const first = await r.up.step();
  assert.match(first!.line, /2 hand-fed machines wait.*stone-furnace at 150, 0 \(150 tiles\)/);
  assert.equal((first as { reminder?: boolean }).reminder, true);
  r.st.tick += WAITING_TICKS - 1;
  assert.equal(await r.up.step(), undefined);
  r.st.tick += 1;
  assert.match((await r.up.step())!.line, /wait for coal/);
  assert.deepEqual(r.st.rounds, []);
});

test('at the limit the machine is walked to, one tile further it waits; near anyway or idle it is served', async () => {
  const r = rig();
  r.see('stone-furnace', FAR_TILES); r.see('stone-furnace', FAR_TILES + 1);
  await r.up.step();
  assert.deepEqual(r.st.rounds, [[`stone-furnace@${FAR_TILES}`]]);
  r.st.tick += GAP_TICKS; r.st.pos = { x: 100, y: 0 };
  await r.up.step();
  assert.ok(r.st.rounds[1]!.includes(`stone-furnace@${FAR_TILES + 1}`));
  const idle = rig();
  idle.see('stone-furnace', 150);
  await idle.up.step({ idle: true });
  assert.deepEqual(idle.st.rounds, [['stone-furnace@150']]);
});

test('a far coal drill and a far boiler are served as before', async () => {
  const drill = rig();
  drill.see('burner-mining-drill', 150, { type: 'mining-drill', mining_target: { name: 'coal' } } as Partial<Hovered>);
  await drill.up.step();
  assert.deepEqual(drill.st.rounds, [['burner-mining-drill@150']]);
  const boiler = rig();
  boiler.see('boiler', 150.5, { type: 'boiler', status: 'no_fuel' });
  await boiler.up.step({ boundary: false });
  assert.deepEqual(boiler.st.rounds, [['boiler@150.5']]);
});

test('a machine a teammate took down is forgotten; a new one at the same spot counts again', async () => {
  const clock = { ms: 5000 };
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'trips-board-')), { now: () => clock.ms });
  const r = rig({ team: boardRoundTeam(board, 'a') });
  r.see('stone-furnace', 20, {}, 1000);
  r.memory.remember('placed', 'stone-furnace@20,0', { name: 'stone-furnace', position: { x: 20, y: 0 } }, { tick: 1000, wall: 1000 });
  await board.noted('b', 'touch', { act: 'rotate', entity: 'stone-furnace', x: 20, y: 0 });
  assert.deepEqual(await board.removals('a'), []);
  await board.noted('b', 'touch', { act: 'pick_up_entity', entity: 'stone-furnace', x: 20, y: 0 });
  assert.equal(await r.up.step(), undefined);
  assert.deepEqual(r.st.rounds, []);
  assert.deepEqual([...r.memory.keys('at'), ...r.memory.keys('placed')], []);
  r.see('stone-furnace', 20, {}, clock.ms + 1);
  await r.up.step();
  assert.deepEqual(r.st.rounds, [['stone-furnace@20']]);
});

test('a far burner drill whose last look shows no mining target is walked to', async () => {
  const r = rig();
  r.see('burner-mining-drill', 150, { type: 'mining-drill' });
  await r.up.step();
  assert.deepEqual(r.st.rounds, [['burner-mining-drill@150']]);
});

test('removing its own machine by the guarded hands is on the board, without chat: a teammate forgets it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trips-own-'));
  const board = new Board(dir), said: string[] = [];
  const hands = guardHands(fakeHands().hands, { board, agent: 'b', own: new Ownership(dir, 'b'), mode: 'norm', say: async (t) => { said.push(t); } }) as any;
  for (const [x, take] of [[20, 'pickUpEntity'], [30, 'mine']] as const) {
    assert.equal((await hands.place('stone-furnace', { x, y: 0 })).ok, true);
    assert.equal((await hands[take]({ name: 'stone-furnace', position: { x, y: 0 } })).ok, true);
  }
  assert.deepEqual((await board.removals('a')).map((m) => m.x), [20, 30]);
  assert.deepEqual(said, []);
  assert.equal(hands.touches().changing, 0);
  const r = rig({ team: boardRoundTeam(board, 'a') });
  r.see('stone-furnace', 20);
  assert.equal(await r.up.step(), undefined);
  assert.deepEqual([...r.memory.keys('at')], []);
});

test('arriving and finding nothing forgets the machine: no second trip, no "cannot reach"', async () => {
  const r = rig({ gone: true });
  r.see('stone-furnace', 20);
  await r.up.step();
  assert.deepEqual([...r.memory.keys('at')], []);
  r.st.tick += GAP_TICKS;
  assert.equal(await r.up.step(), undefined);
  assert.equal(r.st.rounds.length, 1);
});

test('a far, driest boiler no trip goes to does not hold up a near dry one', async () => {
  const r = rig({ trips: { waits: async () => false, beyond: async (p) => p.x > 300, anyway: (work) => work() } });
  r.see('boiler', 600.5, { type: 'boiler', status: 'no_fuel' });
  r.see('boiler', 40.5, { type: 'boiler', status: 'working', fuel: [{ name: 'coal', count: 1 }] });
  await r.up.step({ boundary: false });
  assert.deepEqual(r.st.rounds, [['boiler@40.5']]);
});
