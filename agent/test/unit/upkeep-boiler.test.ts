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
import { makeUpkeep, boardBoilerTeam, BOILER_SOON_SECONDS, QUICK_GAP_TICKS, MAX_BOILER_TRIES, TIDY_TICKS, type BoilerTeam, type UpkeepHands } from '../../src/upkeep.ts';
import { Board } from '../../src/board.ts';

const burn = burnOf(loadGameData());
const BOILER: Pos = { x: -41.5, y: -2 };
const hover = (over: Partial<Hovered>): Hovered => ({ name: 'boiler', type: 'boiler', position: BOILER, status: 'working', fuel: [{ name: 'coal', count: 5 }], ...over });
const see = (m: Memory, h: Hovered, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick, wall: 0 });
const lab = (m: Memory, tick = 0) => see(m, { name: 'lab', type: 'lab', position: { x: 5, y: 5 }, status: 'working' }, tick); // 60 kW: under the 100 kW floor, so 0.025 coal/s

/** One agent's upkeep over a fake body: it records the walk, the takes and every round. */
function agent(o: { memory?: Memory; carried?: number; board?: Board; name?: string; chestCoal?: number | 'refused'; tick?: { v: number }; takeThrows?: boolean; team?: BoilerTeam }) {
  const memory = o.memory ?? new Memory();
  const st = { tick: o.tick ?? { v: 0 }, carried: o.carried ?? 0, calls: [] as string[], rounds: [] as { machines: string[]; target: number }[] };
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => st.carried,
    walkTo: async () => ({ ok: true }),
    takeFrom: async () => { st.calls.push('take'); if (o.takeThrows) throw new Error('hand broke'); if (o.chestCoal === 'refused' || o.chestCoal === undefined) return { ok: false, reason: 'off limits to you', refused: true } as never; st.carried += o.chestCoal; return { ok: true, taken: { coal: o.chestCoal } }; },
    round: async (r) => {
      st.rounds.push({ machines: r.machines.map((m) => m.name), target: r.target });
      const rows = r.machines.map((m) => { const added = Math.min(r.target, st.carried); st.carried -= added; return { name: m.name, x: m.position.x, y: m.position.y, had: 0, added, now: added, status: 'working' }; });
      for (const m of r.machines) if (m.name === 'boiler') see(memory, hover({ fuel: [{ name: 'coal', count: rows.find((x) => x.name === 'boiler')!.now }] }), st.tick.v);
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: st.carried, left: st.carried, machines: rows, unreachable: [], seconds: 1, routine: 'refuel_round', version: 4 } as RefuelResult;
    },
    changed: () => {},
  };
  const name = o.name ?? 'a';
  const up = makeUpkeep({ memory, tick: async () => st.tick.v, hands, burn, now: () => 0, ...(o.team ? { boilerTeam: o.team } : o.board ? { boilerTeam: boardBoilerTeam(o.board, name, async () => st.tick.v) } : {}) });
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

const chestOf = (m: Memory, coal: number, tick = 0) => see(m, { name: 'wooden-chest', type: 'container', position: { x: 3, y: 3 }, contents: [{ name: 'coal', count: coal }] } as Hovered, tick);

test('a refused claim that is no teammate fuelling (4 claims held, or a teammate\'s build claim over the boiler): this agent goes without the claim', async () => {
  const dryBoiler = (a: ReturnType<typeof agent>) => { lab(a.memory); see(a.memory, hover({ fuel: [{ name: 'coal', count: 2 }] }), 0); };
  // 1) it holds the most claims it may
  const b1 = tmpBoard();
  for (let i = 0; i < 4; i++) assert.ok((await b1.claimArea('juno', { x1: 100 + 10 * i, y1: 0, x2: 105 + 10 * i, y2: 5 }, 'build')).ok);
  const a = agent({ carried: 60, board: b1, name: 'juno' });
  dryBoiler(a);
  assert.ok((await a.up.step())?.ran, 'refused for "too many": it fuels');
  assert.equal(a.st.rounds.length, 1);
  // 2) a teammate's build claim overlaps the boiler
  const b2 = tmpBoard();
  assert.ok((await b2.claimArea('pax', { x1: BOILER.x - 4, y1: BOILER.y - 4, x2: BOILER.x + 4, y2: BOILER.y + 4 }, 'building the power plant')).ok);
  const c = agent({ carried: 60, board: b2, name: 'juno' });
  dryBoiler(c);
  assert.ok((await c.up.step())?.ran, 'refused by a build claim: it fuels');
  // 3) a teammate fuelling (its claim says so): it does not
  const b3 = tmpBoard();
  assert.ok((await b3.claimArea('pax', { x1: BOILER.x - 2, y1: BOILER.y - 2, x2: BOILER.x + 2, y2: BOILER.y + 2 }, 'fuelling the boiler')).ok);
  const d = agent({ carried: 60, board: b3, name: 'juno' });
  dryBoiler(d);
  assert.equal(await d.up.step(), undefined);
  assert.equal(d.st.rounds.length, 0);
});

test('a take that throws releases the boiler claim, and the next try waits', async () => {
  const board = tmpBoard();
  const a = agent({ carried: 0, board, name: 'juno', takeThrows: true });
  lab(a.memory); chestOf(a.memory, 40); see(a.memory, hover({ fuel: [{ name: 'coal', count: 2 }] }), 0);
  await assert.rejects(() => a.up.step(), /hand broke/);
  assert.equal((await board.list('juno')).claims.length, 0, 'claim released');
  assert.equal(await a.up.step(), undefined, 'waits the quick gap');
  // the teammate can take it at once
  const p = agent({ carried: 60, board, name: 'pax', tick: a.st.tick });
  lab(p.memory); see(p.memory, hover({ fuel: [{ name: 'coal', count: 2 }] }), 0);
  assert.ok((await p.up.step())?.ran);
});

test('the final supply reckons the boiler as the step does, not at 1.8 MW: a boiler that lasts is not urgent', async () => {
  const a = agent({ carried: 0, chestCoal: 'refused' });
  lab(a.memory); chestOf(a.memory, 10); // at the keep: the chest goal leaves it alone unless something is urgent
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 20 }] }), 0); // 20 coal at 0.025 coal/s: 800 s; at 1.8 MW it would read 44 s
  const rep = await a.up.supply();
  assert.match(rep.line, /holds 10 coal, the chest goal keeps 10/);
  assert.equal(a.st.calls.length, 0, 'no take for a boiler that is not urgent');
});

test('high draw: a full slot lasting under 180 s says hand-fuelling cannot keep up once, tells the board once, and trips are 5 minutes apart', async () => {
  const board = tmpBoard();
  const a = agent({ carried: 100, board, name: 'juno' });
  see(a.memory, { name: 'lab', type: 'lab', position: { x: 5, y: 5 }, status: 'working' }, 0);
  for (let i = 0; i < 40; i++) see(a.memory, { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 10 + 4 * i, y: 5 }, status: 'working' }, 0); // a plant at the boiler's full 1.8 MW
  assert.ok(boilerRate(a.memory, { tick: 0, wall: 0 }, burn) * 180 > 50, 'a full slot lasts under 180 s');
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 5 }] }), 0);
  const r1 = (await a.up.step())!;
  assert.ok(r1.ran, r1.line);
  assert.match(r1.line, /the boiler burns 27 coal per minute: hand-fuelling cannot keep up, build a coal feed \(a burner inserter from a coal chest, or a belt\)/);
  a.st.tick.v = 18000 - 10; assert.equal(await a.up.step(), undefined, 'not before 5 minutes');
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 1 }] }), 17990);
  a.st.tick.v = 18000 + 10;
  const r2 = (await a.up.step())!;
  assert.ok(r2.ran, 'a trip after 5 minutes');
  assert.doesNotMatch(r2.line, /cannot keep up/, 'said once');
  assert.equal((await board.list('lead')).messages.filter((m) => /^boiler-feed/.test(m.text) && /cannot keep up/.test(m.text)).length, 1);
});

test('the attempt cap resets after a fill that lasts', async () => {
  assert.equal(MAX_BOILER_TRIES, 40);
  const a = agent({ carried: 5000 });
  lab(a.memory);
  for (let i = 0; i < MAX_BOILER_TRIES + 5; i++) {
    see(a.memory, hover({ fuel: [{ name: 'coal', count: 2 }] }), a.st.tick.v);
    const r = await a.up.step();
    assert.ok(r?.ran, 'try ' + i + ': a fill that lasts does not use the cap up');
    a.st.tick.v += 7 * 3600;
  }
});

/** A rate measured as 0.0125 coal/s (half the reckoned 0.025) at tick 4800, the boiler then holding 4 coal: 320 s measured, 160 s reckoned. */
function measuredAgent() {
  const a = agent({ carried: 100 });
  lab(a.memory);
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 40 }] }), 0);
  return a;
}
test('a measured rate ages out after 10 game minutes (exactly 36000 ticks)', async () => {
  const a = measuredAgent();
  await a.up.step();
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 39 }] }), 4800); // 1 coal in 80 s
  a.st.tick.v = 4800; await a.up.step();
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 4 }], status: 'full_output' }), 4800);
  assert.equal(await a.up.step(), undefined, 'measured: 4 coal last 320 s');
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 4 }], status: 'full_output' }), 4800 + 35999);
  a.st.tick.v = 4800 + 35999;
  assert.equal(await a.up.step(), undefined, 'one tick short of 10 minutes: still measured');
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 4 }], status: 'full_output' }), 4800 + 36000);
  a.st.tick.v = 4800 + 36000;
  assert.ok((await a.up.step())?.ran, 'aged out: reckoned 0.025 coal/s, 160 s, due');
});
test('a measured rate ends when the set of electric machines changes', async () => {
  const a = measuredAgent();
  await a.up.step();
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 39 }] }), 4800);
  a.st.tick.v = 4800; await a.up.step();
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 4 }], status: 'full_output' }), 4800);
  assert.equal(await a.up.step(), undefined, 'measured: not due');
  see(a.memory, { name: 'lab', type: 'lab', position: { x: 9, y: 5 }, status: 'working' }, 4800); // a second lab: 120 kW, 0.03 coal/s, 133 s
  assert.ok((await a.up.step())?.ran, 'the plant changed: reckoned again');
});

test('tidy job: a boiler with no water for over 2 minutes while another works is offered once, never picked up', async () => {
  const a = agent({ carried: 0 });
  lab(a.memory);
  const work = hover({ position: { x: 25, y: 32.5 }, fuel: [{ name: 'coal', count: 50 }] });
  const dead = hover({ position: { x: 31.5, y: 29 }, status: 'no_input_fluid', fuel: [{ name: 'coal', count: 50 }] });
  see(a.memory, work, 0); see(a.memory, dead, 0);
  a.st.tick.v = TIDY_TICKS; // exactly 2 minutes: not yet
  assert.equal(await a.up.step(), undefined);
  a.st.tick.v = TIDY_TICKS + 1;
  const rep = (await a.up.step())!;
  assert.equal(rep.ran, false);
  assert.match(rep.line, /^Tidy job: the boiler at 31\.5, 29 is not connected to the pump \(no water for over 2 min\) while another boiler works: pick it up\./);
  assert.equal(await a.up.step(), undefined, 'said once');
  assert.deepEqual(a.st.rounds, [], 'no coded pick-up or fuelling');
});

test('tidy job: not offered when no other boiler works', async () => {
  const a = agent({ carried: 0 });
  lab(a.memory);
  see(a.memory, hover({ position: { x: 31.5, y: 29 }, status: 'no_input_fluid', fuel: [{ name: 'coal', count: 50 }] }), 0);
  see(a.memory, hover({ position: { x: 25, y: 32.5 }, status: 'no_fuel', fuel: [{ name: 'coal', count: 50 }] }), 0);
  a.st.tick.v = TIDY_TICKS + 100;
  assert.equal(await a.up.step(), undefined);
});

test('a boiler last seen with no water and no coal is not fuelled: the round goes to the working boiler with low coal', async () => {
  const a = agent({ carried: 100 });
  lab(a.memory);
  see(a.memory, hover({ position: { x: 31.5, y: 29 }, status: 'no_input_fluid', fuel: undefined }), 0); // 0 coal: secsOf 0, it would sort first
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), 0);
  const rep = (await a.up.step({ boundary: false }))!;
  assert.ok(rep.ran && rep.ok, JSON.stringify(rep));
  assert.deepEqual(a.st.rounds, [{ machines: ['boiler'], target: 20 }]);
  assert.match(rep.line, /^the boiler at -41\.5, -2 runs dry/);
});

test('only a boiler with no water: no round, and one line per 3 minutes', async () => {
  const a = agent({ carried: 100 });
  lab(a.memory);
  see(a.memory, hover({ status: 'no_input_fluid', fuel: undefined }), 0);
  const rep = (await a.up.step())!;
  assert.equal(rep.ran, false);
  assert.equal(rep.line, 'the boiler at -41.5, -2 has no water: connect it to the pump');
  a.st.tick.v = 3 * 3600 - 1;
  assert.equal(await a.up.step(), undefined, 'said once');
  a.st.tick.v = 3 * 3600;
  assert.match((await a.up.step())!.line, /has no water/);
  assert.deepEqual(a.st.rounds, []);
  assert.deepEqual(a.st.calls, []);
});

test('a boiler of unknown status (remembered, never hovered) is treated as before', async () => {
  const a = agent({ carried: 100 });
  lab(a.memory);
  see(a.memory, hover({ status: undefined, fuel: [{ name: 'coal', count: 3 }] }), 0);
  const rep = (await a.up.step({ boundary: false }))!;
  assert.ok(rep.ran && rep.ok, JSON.stringify(rep));
  assert.deepEqual(a.st.rounds, [{ machines: ['boiler'], target: 20 }]);
});
