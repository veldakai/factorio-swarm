// Unit: the boiler is the first machine upkeep keeps fuelled: its own trigger (about 3 minutes), a target that lasts 10 minutes, one agent of a team,
// one board line and one top line when no coal is to be had, and the rate measured from two looks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import { burnOf, boilerRate, boilerTarget, lastsSeconds, type RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { makeUpkeep, boardBoilerTeam, BOILER_SOON_SECONDS, QUICK_GAP_TICKS, type UpkeepHands } from '../../src/upkeep.ts';
import { Board } from '../../src/board.ts';

const burn = burnOf(loadGameData());
const BOILER: Pos = { x: -41.5, y: -2 };
const hover = (over: Partial<Hovered>): Hovered => ({ name: 'boiler', type: 'boiler', position: BOILER, status: 'working', fuel: [{ name: 'coal', count: 5 }], ...over });
const see = (m: Memory, h: Hovered, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick, wall: 0 });
const lab = (m: Memory, tick = 0) => see(m, { name: 'lab', type: 'lab', position: { x: 5, y: 5 }, status: 'working' }, tick); // 60 kW: under the 100 kW floor, so 0.025 coal/s

/** One agent's upkeep over a fake body: it records the walk, the takes and every round. */
function agent(o: { memory?: Memory; carried?: number; board?: Board; name?: string; chestCoal?: number | 'refused'; tick?: { v: number } }) {
  const memory = o.memory ?? new Memory();
  const st = { tick: o.tick ?? { v: 0 }, carried: o.carried ?? 0, calls: [] as string[], rounds: [] as { machines: string[]; target: number }[] };
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => st.carried,
    walkTo: async () => ({ ok: true }),
    takeFrom: async () => { st.calls.push('take'); if (o.chestCoal === 'refused' || o.chestCoal === undefined) return { ok: false, reason: 'off limits to you', refused: true } as never; st.carried += o.chestCoal; return { ok: true, taken: { coal: o.chestCoal } }; },
    round: async (r) => {
      st.rounds.push({ machines: r.machines.map((m) => m.name), target: r.target });
      const rows = r.machines.map((m) => { const added = Math.min(r.target, st.carried); st.carried -= added; return { name: m.name, x: m.position.x, y: m.position.y, had: 0, added, now: added, status: 'working' }; });
      for (const m of r.machines) if (m.name === 'boiler') see(memory, hover({ fuel: [{ name: 'coal', count: rows.find((x) => x.name === 'boiler')!.now }] }), st.tick.v);
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: st.carried, left: st.carried, machines: rows, unreachable: [], seconds: 1, routine: 'refuel_round', version: 4 } as RefuelResult;
    },
    changed: () => {},
  };
  const name = o.name ?? 'a';
  const up = makeUpkeep({ memory, tick: async () => st.tick.v, hands, burn, now: () => 0, ...(o.board ? { boilerTeam: boardBoilerTeam(o.board, name, async () => st.tick.v) } : {}) });
  return { memory, st, up };
}
const tmpBoard = () => new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'boiler-board-')));

test('a boiler reckoned to run dry in 2 minutes is fuelled in the next slot, before any drill, to a target that lasts 10 minutes', async () => {
  const a = agent({ carried: 100 });
  lab(a.memory);
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), 0); // 3 coal at 0.025 coal/s: 120 s
  see(a.memory, hover({ name: 'burner-mining-drill', type: 'mining-drill', position: { x: 9, y: 9 }, status: 'no_fuel', fuel: undefined }), 0);
  const rep = (await a.up.step({ boundary: false }))!; // even in the middle of a build
  assert.ok(rep.ran && rep.ok, JSON.stringify(rep));
  assert.deepEqual(a.st.rounds, [{ machines: ['boiler'], target: 20 }], 'one round, the boiler alone, first');
  assert.match(rep.line, /^the boiler at -41\.5, -2 runs dry in about 2 min: power will drop/);
  assert.match(rep.line, /holds 20 now, enough for about 13\.3 min at 1\.5 coal a minute/);
  // the drill is the next slot's job
  a.st.tick.v = 60;
  const next = (await a.up.step({ boundary: true }))!;
  assert.ok(next.ran, next.line);
  assert.deepEqual(a.st.rounds.map((r) => r.machines), [['boiler'], ['burner-mining-drill']]);
});

test('boundary: a boiler with exactly 180 s is left alone, one tick less is fuelled', async () => {
  const a = agent({ carried: 100 });
  lab(a.memory);
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 5 }] }), 0); // 200 s at 0.025 coal/s
  a.st.tick.v = 20 * 60; // 20 s later: exactly 180 s
  assert.equal(BOILER_SOON_SECONDS, 180);
  assert.equal(await a.up.step(), undefined);
  a.st.tick.v += 1;
  assert.ok((await a.up.step())?.ran);
});

test('target and duration: the draw of the plant sets the rate, 10 minutes sets the target, a stack caps it', () => {
  const m = new Memory();
  assert.equal(boilerRate(m, { tick: 0, wall: 0 }, burn), 100_000 / 4e6, 'nothing looked at: the floor of 100 kW');
  lab(m); see(m, { name: 'assembling-machine-1', type: 'assembling-machine', position: { x: 8, y: 5 }, status: 'working' }, 0);
  see(m, { name: 'inserter', type: 'inserter', position: { x: 7, y: 5 }, status: 'working' }, 0); see(m, { name: 'inserter', type: 'inserter', position: { x: 7, y: 6 }, status: 'working' }, 0);
  const rate = boilerRate(m, { tick: 0, wall: 0 }, burn);
  assert.ok(Math.abs(rate - (60_000 + 75_000 + 2 * 13_200) / 4e6) < 1e-12); // 161.4 kW: 0.04 coal/s, 2.4 a minute
  assert.equal(boilerTarget(rate), 25); // 0.04035 x 600 = 24.2: 25 coal
  assert.equal(Math.round(lastsSeconds(25, rate)), 620);
  assert.equal(boilerTarget(0.2), 50, 'a bigger plant: a stack of 50 is all the slot holds (250 s)');
  assert.equal(boilerTarget(0.45), 50, 'one boiler at full load');
  assert.equal(boilerTarget(0.001), 20, 'never under the plain target');
});

test('a rate measured from two looks that saw the boiler working replaces the reckoned one', async () => {
  const a = agent({ carried: 100 });
  lab(a.memory);
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 40 }] }), 0);
  assert.equal(await a.up.step(), undefined); // first sample
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 34 }] }), 7200); // 6 coal in 120 s: 0.05 coal/s
  a.st.tick.v = 7200;
  assert.equal(await a.up.step(), undefined); // 34 coal, 680 s at the measured rate
  a.st.tick.v = 7200 + 500 * 60; // 500 s later: 180 s left at 0.05, still 860 s at the reckoned 0.025
  assert.equal(await a.up.step(), undefined);
  a.st.tick.v += 61;
  assert.ok((await a.up.step())?.ran, 'due only because the measured rate is double the reckoned one');
});

test('two agents, one boiler: exactly one goes, the other does not repeat it', async () => {
  const board = tmpBoard();
  const tick = { v: 0 };
  const a = agent({ carried: 60, board, name: 'juno', tick }), b = agent({ carried: 60, board, name: 'pax', tick });
  for (const x of [a, b]) { lab(x.memory); see(x.memory, hover({ fuel: [{ name: 'coal', count: 2 }] }), 0); }
  const [ra, rb] = await Promise.all([a.up.step(), b.up.step()]);
  assert.equal(a.st.rounds.length + b.st.rounds.length, 1, 'one round in all');
  assert.equal([ra, rb].filter((r) => r?.ran).length, 1);
  tick.v = 600; // the other still remembers the boiler as nearly dry: its claim finds the post of the first
  const again = await Promise.all([a.up.step(), b.up.step()]);
  assert.equal(a.st.rounds.length + b.st.rounds.length, 1, 'still one: the post says it lasts');
  assert.deepEqual(again, [undefined, undefined]);
  assert.ok((await board.list('lead')).messages.some((m) => /^boiler-fuelled -41\.5,-2 coal=20 lasts=13\.3 min/.test(m.text)));
});

test('no coal anywhere: the model hears it first, the board hears it once', async () => {
  const board = tmpBoard();
  const a = agent({ carried: 0, board, name: 'pax' });
  lab(a.memory); see(a.memory, hover({ fuel: [{ name: 'coal', count: 2 }] }), 0); // 80 s
  see(a.memory, hover({ name: 'burner-mining-drill', type: 'mining-drill', position: { x: 9, y: 9 }, status: 'no_fuel', fuel: undefined }), 0);
  const rep = (await a.up.step())!;
  assert.equal(rep.ran, false);
  assert.match(rep.line, /^the boiler at -41\.5, -2 runs dry in about 80 s: power will drop; bring coal/);
  assert.match(rep.line, /about 18 coal fill it for 10 min/);
  assert.equal(a.st.rounds.length, 0);
  a.st.tick.v = QUICK_GAP_TICKS + 10; // the retry: still nothing
  const rep2 = (await a.up.step())!;
  assert.match(rep2.line, /^the boiler at -41\.5, -2 is dry: power is down; bring coal/);
  const dry = (await board.list('lead')).messages.filter((m) => /^boiler-dry/.test(m.text));
  assert.equal(dry.length, 1, 'said once');
  assert.match(dry[0].text, /about 18 coal are needed: bring coal/);
});
