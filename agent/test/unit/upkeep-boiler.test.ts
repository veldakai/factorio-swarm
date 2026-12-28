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
import { ALL_FED_LINE, makeUpkeep, boardBoilerTeam, ADVICE_TICKS, ADVICE_MODEL_TICKS, FED_PROOF_TICKS, BOILER_SOON_SECONDS, QUICK_GAP_TICKS, BLACKOUT_AGAIN_TICKS, MAX_BOILER_TRIES, TIDY_TICKS, type BoilerTeam, type UpkeepHands } from '../../src/upkeep.ts';
import { Board } from '../../src/board.ts';

const burn = burnOf(loadGameData());
const BOILER: Pos = { x: -41.5, y: -2 };
const hover = (over: Partial<Hovered>): Hovered => ({ name: 'boiler', type: 'boiler', position: BOILER, status: 'working', fuel: [{ name: 'coal', count: 5 }], ...over });
const see = (m: Memory, h: Hovered, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick, wall: 0 });
const lab = (m: Memory, tick = 0) => see(m, { name: 'lab', type: 'lab', position: { x: 5, y: 5 }, status: 'working' }, tick); // 60 kW: under the 100 kW floor, so 0.025 coal/s

/** One agent's upkeep over a fake body: it records the walk, the takes and every round. */
function agent(o: { memory?: Memory; carried?: number; board?: Board; name?: string; chestCoal?: number | 'refused'; tick?: { v: number }; takeThrows?: boolean; team?: BoilerTeam; feedChest?: { at: Pos; coal: number }; trips?: Parameters<typeof makeUpkeep>[0]['trips']; map?: (at: Pos, name: string, tick: number, memory: Memory) => boolean | void }) {
  const memory = o.memory ?? new Memory();
  const st = { tick: o.tick ?? { v: 0 }, carried: o.carried ?? 0, calls: [] as string[], puts: [] as { at: Pos; n: number }[], looks: [] as Pos[], feedCoal: o.feedChest?.coal ?? 0, rounds: [] as { machines: string[]; target: number }[], roundAt: [] as Pos[], looked: [] as Pos[], onLook: undefined as (() => void) | undefined };
  const mapLooks: { name: string; tick: number }[] = [];
  const hands: UpkeepHands = {
    ...(o.map ? { mapLook: async (e) => { mapLooks.push({ name: e.name, tick: st.tick.v }); return o.map!(e.position, e.name, st.tick.v, memory) ?? true; } } : {}),
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => st.carried,
    walkTo: async () => ({ ok: true }),
    takeFrom: async () => { st.calls.push('take'); if (o.takeThrows) throw new Error('hand broke'); if (o.chestCoal === 'refused' || o.chestCoal === undefined) return { ok: false, reason: 'off limits to you', refused: true } as never; st.carried += o.chestCoal; return { ok: true, taken: { coal: o.chestCoal } }; },
    putStacks: async (e, _item, n) => { st.puts.push({ at: e.position, n }); const moved = Math.min(n, st.carried); st.carried -= moved; st.feedCoal += moved; return { ok: true, moved }; },
    clearCursor: async () => {},
    look: async (e) => { st.looks.push(e.position); if (o.feedChest) see(memory, chestFact(o.feedChest.at, st.feedCoal), st.tick.v); },
    round: async (r) => {
      if (r.lookOnly) { // a hover, nothing is put in: by default it sees what was there
        st.looked.push(...r.machines.map((m) => m.position));
        if (st.onLook) st.onLook(); else for (const m of r.machines) see(memory, hover({ position: m.position }), st.tick.v);
        return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: st.carried, left: st.carried, machines: [], unreachable: [], seconds: 1, routine: 'refuel_round', version: 4 } as RefuelResult;
      }
      st.rounds.push({ machines: r.machines.map((m) => m.name), target: r.target }); st.roundAt.push(...r.machines.map((m) => m.position));
      const rows = r.machines.map((m) => { const added = Math.min(r.target, st.carried); st.carried -= added; return { name: m.name, x: m.position.x, y: m.position.y, had: 0, added, now: added, status: 'working' }; });
      for (const m of r.machines) if (m.name === 'boiler') see(memory, hover({ position: m.position, fuel: [{ name: 'coal', count: rows.find((x) => x.name === 'boiler')!.now }] }), st.tick.v);
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: st.carried, left: st.carried, machines: rows, unreachable: [], seconds: 1, routine: 'refuel_round', version: 4 } as RefuelResult;
    },
    changed: () => {},
  };
  const name = o.name ?? 'a';
  const up = makeUpkeep({ memory, tick: async () => st.tick.v, hands, burn, now: () => 0, ...(o.trips ? { trips: o.trips } : {}), ...(o.team ? { boilerTeam: o.team } : o.board ? { boilerTeam: boardBoilerTeam(o.board, name, async () => st.tick.v) } : {}) });
  return { memory, st, up, mapLooks };
}
const chestFact = (at: Pos, coal: number): Hovered => ({ name: 'wooden-chest', type: 'container', position: at, ...(coal > 0 ? { contents: [{ name: 'coal', count: coal }] } : {}) } as Hovered);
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
  a.st.tick.v = QUICK_GAP_TICKS + 10; // the retry: still nothing, and a new look finds it empty
  a.st.onLook = () => see(a.memory, hover({ status: 'no_fuel', fuel: undefined }), a.st.tick.v);
  const rep2 = (await a.up.step())!;
  assert.match(rep2.line, /^the boiler at -41\.5, -2 is dry; bring coal/);
  assert.equal(a.st.looked.length, 1);
  a.st.tick.v += QUICK_GAP_TICKS + 10;
  assert.equal((await a.up.step())!.quiet, true, 'the same shortage: for the trace only');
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
  assert.match(r1.line, /The boiler burns about 27 coal a minute: I am walking to it every trip\. Build a feed now: a chest beside the boiler with a burner inserter between them \(place_inserter\), then fill the chest: I keep the chest topped up/);
  a.st.tick.v = 18000 - 10; assert.equal(await a.up.step(), undefined, 'not before 5 minutes');
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 1 }] }), 17990);
  a.st.tick.v = 18000 + 10;
  const r2 = (await a.up.step())!;
  assert.ok(r2.ran, 'a trip after 5 minutes');
  // (the measured draw is 9.8 coal a minute by now: a slot lasts 5.1 minutes, so the model is not nagged; the cadence test covers repeats)
  assert.equal((await board.list('lead')).messages.filter((m) => /^boiler-feed/.test(m.text) && /Build a feed now/.test(m.text)).length, 1, 'the board once per 10 minutes');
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

// ---- no empty trips: a trip is due only when it adds a worthwhile fill ----
const ROW: Pos = { x: 5, y: 5 };
/** A plant of lab, 6 assembling-machine-2 and an inserter: 973 kW, 14.6 coal a minute. */
const plant146 = (m: Memory) => { lab(m); for (let i = 0; i < 6; i++) see(m, { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 10 + 4 * i, y: ROW.y }, status: 'working' }, 0); see(m, { name: 'inserter', type: 'inserter', position: { x: 7, y: 6 }, status: 'working' }, 0); };
const rate146 = (m: Memory) => boilerRate(m, { tick: 0, wall: 0 }, burn);
const visited = async (setup: (m: Memory) => void, coal: number, ageSeconds: number) => {
  const a = agent({ carried: 200 });
  setup(a.memory);
  see(a.memory, hover({ fuel: [{ name: 'coal', count: coal }] }), 0);
  a.st.tick.v = ageSeconds * 60;
  return { rep: await a.up.step(), a };
};

test('14.6 coal a minute: a boiler at 49 of 50 is not visited (the old trigger fired at 176 s left), at 20 of 50 it is', async () => {
  const probe = new Memory(); plant146(probe);
  assert.equal(Math.round(rate146(probe) * 600) / 10, 14.6);
  assert.equal((await visited(plant146, 49, 25)).rep, undefined, '49 coal seen 25 s ago: about 43 left, over half: no trip for 7 coal');
  const low = await visited(plant146, 20, 0);
  assert.ok(low.rep?.ran && low.rep.ok, 'dry in 82 s: visited');
  assert.deepEqual(low.a.st.rounds, [{ machines: ['boiler'], target: 50 }], 'a full slot as the target');
});

test('14.6 coal a minute: the line is what burns in 150 s (36.5 coal): 37 does not go, 36 does, and the fill is 14', async () => {
  assert.equal((await visited(plant146, 37, 0)).rep, undefined);
  const r = await visited(plant146, 36, 0);
  assert.ok(r.rep?.ran, 'under the line: due');
  assert.match(r.rep!.line, /added 50 coal|it holds 50 now/);
});

test('dry within 90 s goes whatever the half-slot rule says (27 coal a minute: 40 coal last 89 s, 41 last 91 s)', async () => {
  const hot = (m: Memory) => { see(m, { name: 'lab', type: 'lab', position: { x: 5, y: 5 }, status: 'working' }, 0); for (let i = 0; i < 40; i++) see(m, { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 10 + 4 * i, y: 5 }, status: 'working' }, 0); };
  assert.ok((await visited(hot, 40, 0)).rep?.ran, '89 s left: due though 40 is over half');
  assert.equal((await visited(hot, 41, 0)).rep, undefined, '91 s left and over half: not yet');
});

test('early base, 2 coal a minute: the trigger and the fill are what they were (6 coal go at 178 s, a 10 minute target of 21)', async () => {
  const base = (m: Memory) => { lab(m); see(m, { name: 'assembling-machine-1', type: 'assembling-machine', position: { x: 8, y: 5 }, status: 'working' }, 0); }; // 135 kW
  assert.equal((await visited(base, 7, 0)).rep, undefined, '207 s: not yet');
  const r = await visited(base, 6, 0);
  assert.ok(r.rep?.ran && r.rep.ok, '178 s: due');
  assert.deepEqual(r.a.st.rounds, [{ machines: ['boiler'], target: 21 }]);
  assert.match(r.rep!.line, /added 21 coal, it holds 21 now/);
});

/** Trips over 10 minutes by a plant: the boiler as a look would show it (full at each fill, burning at the plant's rate), looked at every 5 s. */
const cycle = async (setup: (m: Memory) => void) => {
  const a = agent({ carried: 5000 });
  setup(a.memory);
  const rate = rate146(a.memory), goal = boilerTarget(rate, 20);
  const trips: { at: number; coal: number }[] = [];
  let last = 0, atFill = goal;
  for (let sec = 5; sec <= 600; sec += 5) {
    a.st.tick.v = sec * 60;
    const coal = Math.max(0, Math.floor(atFill - (sec - last) * rate));
    see(a.memory, hover({ fuel: [{ name: 'coal', count: coal }] }), a.st.tick.v);
    if ((await a.up.step())?.ran) { trips.push({ at: sec, coal }); last = sec; atFill = goal; }
  }
  return { trips, per: Math.round(rate * 600) / 10, goal };
};
const plantOf = (n: number) => (m: Memory) => { lab(m); for (let i = 0; i < n; i++) see(m, { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 10 + 4 * i, y: ROW.y }, status: 'working' }, 0); };

test('trip intervals by draw: 2, 7.7 and 14.6 coal a minute (the line grows with the draw, a fill is always 10 or more)', async () => {
  const early = await cycle((m) => { lab(m); see(m, { name: 'assembling-machine-1', type: 'assembling-machine', position: { x: 8, y: 5 }, status: 'working' }, 0); });
  const mid = await cycle(plantOf(3)), high = await cycle(plant146);
  const gaps = (c: { trips: { at: number }[] }) => c.trips.map((t, i) => t.at - (i ? c.trips[i - 1].at : 0));
  assert.equal(early.per, 2.0);
  // intervals in seconds: 2/min every 415 s (fill 14 of 20); 7.7/min every 215 s (fills of 28 to 50); 14.6/min every 55 s (fills of 14: a slot of 50 lasts 205 s, a trip needs about 40 s plus the fetch)
  assert.ok(early.trips.length === 1 && early.trips[0].coal <= 6, JSON.stringify(early.trips));
  assert.ok(mid.trips.length === 2 && mid.trips.every((t) => t.coal <= 24), JSON.stringify(mid.trips));
  assert.equal(high.per, 14.6);
  assert.ok(high.trips.length === 10, JSON.stringify(high.trips));
  for (const c of [mid, high]) for (const t of c.trips) assert.ok(c.goal - t.coal >= 10, 'a fill of 10 or more');
  for (let i = 1; i < high.trips.length; i++) assert.ok(high.trips[i].at - high.trips[i - 1].at >= 55, 'gap ' + (high.trips[i].at - high.trips[i - 1].at));
});

test('hand-feeding that cannot keep up: the advice (chest, burner inserter) reaches the model once per 3 minutes and the board once per 10', async () => {
  const board = tmpBoard();
  const a = agent({ carried: 5000, board, name: 'juno' });
  plant146(a.memory);
  const advised: number[] = [];
  for (let tick = 0; tick <= 40 * 3600; tick += 6000) { // a look every 100 s: the boiler nearly dry at each
    a.st.tick.v = tick;
    see(a.memory, hover({ fuel: [{ name: 'coal', count: 10 }] }), tick);
    const r = await a.up.step();
    if (r && /Build a feed now: a chest beside the boiler with a burner inserter between them \(place_inserter\)/.test(r.line)) advised.push(tick);
  }
  assert.equal(advised[0], 0, 'at the first trip: a full slot lasts 205 s, under 5 minutes');
  for (let i = 1; i < advised.length; i++) assert.ok(advised[i] - advised[i - 1] >= ADVICE_MODEL_TICKS, 'not before 3 minutes: ' + advised.join(','));
  assert.equal(advised.length, Math.floor(40 * 3600 / 12000) + 1, 'every second look (200 s) is past the 3 minutes');
  const posted = (await board.list('lead')).messages.filter((m) => /^boiler-feed/.test(m.text));
  assert.ok(posted.length >= 1 && posted.length <= Math.floor(40 * 3600 / ADVICE_TICKS) + 1, 'the board hears it once per 10 minutes: ' + posted.length);
  assert.match(posted[0].text, /The boiler burns about 14\.6 coal a minute: I am walking to it every trip/);
});

test('the advice stops when a feed pair is remembered, and is not given when a full slot lasts 5 minutes or more', async () => {
  const f = chestFed({ chestCoal: 300, boilerCoal: 1, carried: 100 });
  plant146(f.memory);
  const rf = (await f.up.step())!;
  assert.ok(rf.ran, 'hand-fed meanwhile: 1 coal is nearly dry');
  assert.doesNotMatch(rf.line, /Build a feed now/, 'a feed pair stands beside the boiler');
  const slow = agent({ carried: 100 });
  lab(slow.memory); see(slow.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), 0); // 1.5 coal a minute: a slot lasts 33 minutes
  assert.doesNotMatch((await slow.up.step())!.line, /Build a feed now/);
});

// ---- a feed chest beside the boiler ----
const INS: Pos = { x: -41.5, y: -0.5 }, CHEST: Pos = { x: -41.5, y: 0.5 }, SOURCE: Pos = { x: 3, y: 3 };
/** A map look that works: it shows the thing as it was, now. */
const seeAgain = (p: Pos, name: string, tick: number, m: Memory) => { const last = m.recall<Hovered>('at', `${name}@${p.x},${p.y}`, { tick, wall: 0 }); if (last) see(m, last.value, tick); };
const chestFed = (o: { chestCoal: number; boilerCoal: number; insStatus?: string; carried?: number; board?: Board; name?: string; tick?: { v: number }; placedOnly?: boolean; map?: boolean }) => {
  const a = agent({ carried: o.carried ?? 0, chestCoal: 400, feedChest: { at: CHEST, coal: o.chestCoal }, ...(o.map ? { map: seeAgain } : {}), ...(o.board ? { board: o.board } : {}), ...(o.name ? { name: o.name } : {}), ...(o.tick ? { tick: o.tick } : {}) });
  lab(a.memory); chestOf(a.memory, 500);
  see(a.memory, hover({ fuel: [{ name: 'coal', count: o.boilerCoal }] }), 0);
  see(a.memory, { name: 'burner-inserter', type: 'inserter', position: INS, status: o.insStatus ?? 'working' } as Hovered, 0);
  if (o.placedOnly) a.memory.remember('placed', `wooden-chest@${CHEST.x},${CHEST.y}`, { name: 'wooden-chest', position: CHEST }, { tick: 0, wall: 0 });
  else see(a.memory, chestFact(CHEST, o.chestCoal), 0);
  return a;
};

test('feed chest reckoned above 100: no boiler trip, even with the boiler nearly dry in the look', async () => {
  const a = chestFed({ chestCoal: 150, boilerCoal: 3 }); // 3 coal would be 120 s: due without the chest
  assert.equal(await a.up.step(), undefined);
  assert.deepEqual(a.st.calls, []);
  assert.deepEqual(a.st.rounds, []);
});

test('feed chest drains at the measured rate since its look: 130 coal at 0.025 coal/s are under 100 after 20 minutes', async () => {
  const a = chestFed({ chestCoal: 130, boilerCoal: 50 });
  a.st.tick.v = 19 * 3600; assert.equal(await a.up.step(), undefined, '130 - 28.5 = 101');
  a.st.tick.v = 21 * 3600;
  assert.match((await a.up.step())!.line, /^feed chest topped up/);
});

test('feed chest under 100: one trip brings up to 400 from the source chest into it, looks at it, posts one line; the boiler is not touched', async () => {
  const board = tmpBoard();
  const a = chestFed({ chestCoal: 50, boilerCoal: 3, board, name: 'juno' });
  const rep = (await a.up.step())!;
  assert.ok(rep.ran && rep.ok, rep.line);
  assert.match(rep.line, /^feed chest topped up: 400 coal into the wooden-chest at -41\.5, 0\.5 \(it held about 50\)/);
  assert.deepEqual(a.st.puts, [{ at: CHEST, n: 400 }]);
  assert.deepEqual(a.st.looks.filter((p) => p.x === CHEST.x && p.y === CHEST.y).length, 1, 'the hover that makes the fact fresh');
  assert.equal(a.st.calls.length, 1, 'one take, from the source: never from the feed chest');
  assert.deepEqual(a.st.rounds, [], 'the boiler is not hand-fuelled');
  assert.deepEqual((await board.list('lead')).messages.filter((m) => /^feed chest topped up: 400 coal/.test(m.text)).length, 1);
  assert.equal(await a.up.step(), undefined, 'now 450: nothing to do');
});

test('a chest known only from placing it (never looked at) counts as empty: it is served', async () => {
  const a = chestFed({ chestCoal: 0, boilerCoal: 50, placedOnly: true });
  assert.match((await a.up.step())!.line, /^feed chest topped up/);
});

test('feed chest empty and the boiler nearly dry: the boiler is hand-fed first, the chest next', async () => {
  const a = chestFed({ chestCoal: 0, boilerCoal: 3, carried: 100 });
  const first = (await a.up.step())!;
  assert.match(first.line, /^the boiler at -41\.5, -2 runs dry/);
  assert.equal(a.st.rounds.length, 1);
  assert.doesNotMatch(first.line, /put a chest of coal/, 'it has a feed: no advice to build one');
  a.st.tick.v = 60;
  const second = (await a.up.step())!;
  assert.match(second.line, /^feed chest topped up/);
  assert.equal(a.st.rounds.length, 1);
});

test('feed chest empty, boiler not dry: the chest first', async () => {
  const a = chestFed({ chestCoal: 0, boilerCoal: 40 });
  assert.match((await a.up.step())!.line, /^feed chest topped up/);
  assert.equal(a.st.rounds.length, 0);
});

test('a burner inserter with no fuel is said once, and the boiler is hand-fed meanwhile', async () => {
  const a = chestFed({ chestCoal: 300, boilerCoal: 3, carried: 100, insStatus: 'no_fuel' });
  const first = (await a.up.step())!;
  assert.match(first.line, /^the burner-inserter at -41\.5, -0\.5 that feeds the boiler has no fuel/);
  assert.equal(first.ran, false);
  a.st.tick.v = 30;
  assert.match((await a.up.step())!.line, /^the boiler at -41\.5, -2 runs dry/);
  assert.equal(a.st.rounds.length, 1);
});

test('a chest with no inserter, or an inserter on the wrong side, is no feed: the boiler is hand-fed as before', async () => {
  const a = agent({ carried: 100 });
  lab(a.memory); see(a.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), 0);
  see(a.memory, chestFact({ x: -41.5, y: 0.5 }, 300), 0);
  assert.ok((await a.up.step())?.ran, 'chest only');
  const b = agent({ carried: 100 });
  lab(b.memory); see(b.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), 0);
  see(b.memory, { name: 'burner-inserter', type: 'inserter', position: INS, status: 'working' } as Hovered, 0);
  see(b.memory, chestFact({ x: -41.5, y: -1.5 }, 300), 0); // between the inserter and the boiler: not on the other side
  assert.ok((await b.up.step())?.ran, 'wrong side');
  assert.equal(b.st.rounds.length, 1);
});

test('two agents, one chest service: one claims, the other does nothing', async () => {
  const board = tmpBoard(), tick = { v: 0 };
  const a = chestFed({ chestCoal: 50, boilerCoal: 40, board, name: 'juno', tick }), b = chestFed({ chestCoal: 50, boilerCoal: 40, board, name: 'pax', tick });
  const out = await Promise.all([a.up.step(), b.up.step()]);
  assert.equal(out.filter((r) => r?.ran).length, 1);
  assert.equal(a.st.puts.length + b.st.puts.length, 1);
  assert.equal((await board.list('lead')).claims.length, 0, 'the claim is let go');
});

test('a chest reckoned at 300 and a boiler dry in 60 s: the boiler is hand-fed whatever the chest state', async () => {
  const a = chestFed({ chestCoal: 300, boilerCoal: 1, carried: 100 }); // 1 coal at 0.025 coal/s: 40 s
  const r = (await a.up.step())!;
  assert.match(r.line, /^the boiler at -41\.5, -2 runs dry in about/);
  assert.equal(a.st.rounds.length, 1);
  const b = chestFed({ chestCoal: 300, boilerCoal: 2, carried: 100 }); // 80 s: still under 90
  assert.ok((await b.up.step())?.ran && b.st.rounds.length === 1);
  const c = chestFed({ chestCoal: 300, boilerCoal: 3, carried: 100 }); // 120 s: the chest feeds it
  assert.equal(await c.up.step(), undefined);
});

test('the coal falls to 3 or under across two looks 30 s apart while the chest is reckoned above 100: the belief is dropped for 10 minutes, once, and hand-feeding resumes by the normal rule', async () => {
  const a = chestFed({ chestCoal: 300, boilerCoal: 8, carried: 100 });
  assert.equal(await a.up.step(), undefined, 'first look: nothing yet');
  a.st.tick.v = 20 * 60; see(a.memory, hover({ fuel: [{ name: 'coal', count: 6 }] }), a.st.tick.v);
  assert.equal(await a.up.step(), undefined, '20 s apart: too soon to tell');
  a.st.tick.v = 40 * 60; see(a.memory, hover({ fuel: [{ name: 'coal', count: 2 }] }), a.st.tick.v);
  const said = (await a.up.step())!;
  assert.equal(said.ran, false);
  assert.match(said.line, /the chest beside the boiler at -41\.5, -2 does not feed it: check the inserter/);
  const next = (await a.up.step())!; // 2 coal: 80 s left
  assert.match(next.line, /^the boiler at/);
  assert.equal(a.st.rounds.length, 1);
  a.st.tick.v = 20 * 3600; // 10 minutes on: the chest is believed again
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 40 }] }), a.st.tick.v);
  assert.equal(await a.up.step(), undefined);
});

test('a boiler above 5 coal that falls is no sign of a dead feed (an inserter holds it at 5): no belief dropped', async () => {
  const a = chestFed({ chestCoal: 300, boilerCoal: 49 });
  await a.up.step();
  a.st.tick.v = 40 * 60; see(a.memory, hover({ fuel: [{ name: 'coal', count: 35 }] }), a.st.tick.v);
  assert.equal(await a.up.step(), undefined);
});

test('two hand fills within 10 minutes beside a chest believed to feed: the belief is dropped (a boiler dry in 90 s is always hand-fed meanwhile)', async () => {
  const a = chestFed({ chestCoal: 300, boilerCoal: 1, carried: 200 });
  assert.match((await a.up.step())!.line, /^the boiler at/);
  a.st.tick.v = 150 * 60; see(a.memory, hover({ fuel: [{ name: 'coal', count: 1 }] }), a.st.tick.v);
  assert.match((await a.up.step())!.line, /^the boiler at/, 'the second fill');
  a.st.tick.v = 151 * 60; see(a.memory, hover({ fuel: [{ name: 'coal', count: 30 }] }), a.st.tick.v);
  assert.match((await a.up.step())!.line, /does not feed it: check the inserter/);
});

test('a feed seen working keeps the boiler from hand-feeding: it is remembered, and the chest coal counts into the time to run dry', async () => {
  const a = chestFed({ map: true, chestCoal: 300, boilerCoal: 60, carried: 100 });
  plant146(a.memory); // 14.6 coal a minute: 3 coal last 12 s
  assert.equal(await a.up.step(), undefined, 'a full boiler');
  a.st.tick.v = 40 * 60; see(a.memory, chestFact(CHEST, 290), a.st.tick.v); see(a.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), a.st.tick.v);
  assert.equal(await a.up.step(), undefined, 'the chest fell by 10 in 40 s: the feed works, 3 coal are not hand-fed');
  assert.equal(a.st.rounds.length, 0);
  a.st.tick.v = 40 * 60 + 2 * 3600 + 1; see(a.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), a.st.tick.v);
  assert.equal(await a.up.step(), undefined, '2 minutes later the feed is still remembered: 290 coal stand behind the inserter');
  assert.equal(a.st.rounds.length, 0);
  const b = chestFed({ chestCoal: 300, boilerCoal: 60, carried: 100 });
  plant146(b.memory);
  await b.up.step();
  b.st.tick.v = 40 * 60; see(b.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), b.st.tick.v); // the chest did not fall: no proof
  assert.ok((await b.up.step())?.ran, 'unproven: dry in 12 s, hand-fed');
});

test('a boiler that holds steady while the chest is above 100 keeps the belief', async () => {
  const a = chestFed({ chestCoal: 300, boilerCoal: 5 });
  await a.up.step();
  for (let i = 1; i <= 5; i++) { a.st.tick.v = i * 40 * 60 / 2; see(a.memory, hover({ fuel: [{ name: 'coal', count: i % 2 ? 5 : 4 }] }), a.st.tick.v); assert.equal(await a.up.step(), undefined); }
});

test('an inserter that feeds an assembler 2 tiles away, with a chest behind it, is no feed pair', async () => {
  const a = agent({ carried: 100 });
  lab(a.memory); see(a.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), 0);
  see(a.memory, { name: 'inserter', type: 'inserter', position: { x: -41.5, y: 1 }, status: 'working' } as Hovered, 0); // 2 tiles from the box edge, assembler side
  see(a.memory, chestFact({ x: -41.5, y: 2 }, 300), 0);
  assert.ok((await a.up.step())?.ran, 'hand-fed');
  assert.equal(a.st.rounds.length, 1);
  const b = agent({ carried: 100 }); // beside the box but dropping elsewhere (look carries its drop target)
  lab(b.memory); see(b.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), 0);
  see(b.memory, { name: 'burner-inserter', type: 'inserter', position: INS, status: 'working', drop_target: { name: 'assembling-machine-2', position: { x: -41.5, y: 3 } } } as Hovered, 0);
  see(b.memory, chestFact(CHEST, 300), 0);
  assert.ok((await b.up.step())?.ran);
});

test('an inserter seen waiting for room in its destination is a feed seen working, and stays one; the hand fill and the chest trip each look at it', async () => {
  const a = chestFed({ map: true, chestCoal: 300, boilerCoal: 60, carried: 100 });
  plant146(a.memory);
  see(a.memory, { name: 'burner-inserter', type: 'inserter', position: INS, status: 'waiting_for_space_in_destination' } as Hovered, 30 * 60);
  a.st.tick.v = 40 * 60; see(a.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), a.st.tick.v);
  assert.equal(await a.up.step(), undefined, 'vouched for: 3 coal are not hand-fed');
  a.st.tick.v = 30 * 60 + 2 * 3600 + 1; see(a.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), a.st.tick.v);
  assert.equal(await a.up.step(), undefined, 'the look is over 2 minutes old: still remembered');
  assert.equal(a.st.rounds.length, 0);
  const b = chestFed({ map: true, chestCoal: 50, boilerCoal: 40 });
  await b.up.step();
  assert.ok(b.st.looks.some((p) => p.x === INS.x && p.y === INS.y), 'the chest trip looked at the inserter');
});

test('a feed seen working does not lapse after 2 minutes: no hand fill while the chest holds coal', async () => {
  const a = chestFed({ map: true, chestCoal: 300, boilerCoal: 60, carried: 200 });
  plant146(a.memory);
  await a.up.step();
  const t0 = 40 * 60;
  for (const at of [t0, t0 + FED_PROOF_TICKS, t0 + 3 * FED_PROOF_TICKS]) {
    a.st.tick.v = at; see(a.memory, chestFact(CHEST, 290), at); see(a.memory, hover({ fuel: [{ name: 'coal', count: 5 }] }), at);
    assert.equal(await a.up.step(), undefined);
  }
  assert.equal(a.st.rounds.length, 0);
});

test('two boilers, one feed: the proof and the hand-fed state are per boiler', async () => {
  const BOILER2: Pos = { x: -20.5, y: -2 };
  const a = chestFed({ chestCoal: 300, boilerCoal: 60, carried: 200 });
  plant146(a.memory);
  for (let i = 0; i < 6; i++) see(a.memory, { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 10 + 4 * i, y: 90 }, status: 'working' }, 0); // twice the draw: the two boilers share it
  await a.up.step();
  a.st.tick.v = 40 * 60; see(a.memory, chestFact(CHEST, 290), a.st.tick.v);
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 5 }] }), a.st.tick.v); // boiler 1: proven by the chest falling
  see(a.memory, hover({ position: BOILER2, fuel: [{ name: 'coal', count: 5 }] }), a.st.tick.v); // boiler 2: no feed beside it
  const r = (await a.up.step())!;
  assert.ok(r.ran, 'boiler 2 is hand-fed');
  assert.deepEqual(a.st.roundAt, [BOILER2], 'only boiler 2: the proof of boiler 1 does not cover it, and its own hand fill leaves boiler 1 alone');
  assert.match(r.line, /Build a feed now/, 'the pair beside boiler 1 is no feed for boiler 2: it is advised');
});

// ---- a belt feeds the boiler through an inserter ----
const beltFed = (coal: number, over: { carried?: number } = {}) => {
  const a = agent({ carried: over.carried ?? 100 });
  lab(a.memory);
  const e = (name: string, type: string, position: Pos) => ({ name, type, position, box: { left_top: position, right_bottom: position }, direction: 0, minable: true });
  a.memory.remember('around', 'here', { rect: { left_top: { x: -70, y: -20 }, right_bottom: { x: -10, y: 20 } }, resources: [], entities: [e('boiler', 'boiler', BOILER), e('burner-inserter', 'inserter', INS), e('transport-belt', 'transport-belt', CHEST)] }, { tick: 0, wall: 0 });
  see(a.memory, hover({ fuel: [{ name: 'coal', count: coal }] }), 0);
  return a;
};

test('a boiler that a belt feeds: looked at until fed looks 10 minutes apart prove it, then only after an hour, never fuelled', async () => {
  const a = beltFed(5); // 5 coal at 0.025 coal/s: 200 s
  const at = async (s: number) => { a.st.tick.v = s * 60; const r = await a.up.step(); assert.ok(!r || r.quiet, `after ${s} s: ${r?.line}`); };
  await at(190); assert.equal(a.st.looked.length, 0);
  await at(210); assert.equal(a.st.looked.length, 1, 'one look: still 5, so the belt brings it');
  await at(420); assert.equal(a.st.looked.length, 2, 'fed looks 3.5 minutes apart prove nothing yet');
  await at(630); assert.equal(a.st.looked.length, 3, 'proven: fed from 0 to 630 s');
  await at(1500); assert.equal(a.st.looked.length, 3, 'proven and 41 tiles off: no walk');
  await at(4230); assert.equal(a.st.looked.length, 3, 'exactly an hour: not yet');
  await at(4231); assert.equal(a.st.looked.length, 4);
  assert.deepEqual(a.st.rounds, []);
});

test('a dead belt: the boiler is found empty when its coal must have burnt, filled by hand, and the belt is named after the second time', async () => {
  const a = beltFed(5);
  const empty = () => see(a.memory, hover({ status: 'no_fuel', fuel: undefined }), a.st.tick.v);
  a.st.onLook = empty;
  a.st.tick.v = 210 * 60; await a.up.step(); // the look: empty
  assert.equal(a.st.looked.length, 1);
  a.st.tick.v += 60;
  const first = (await a.up.step())!;
  assert.match(first.line, /^the boiler at -41\.5, -2 is dry; fuel upkeep went/); // nobody saw the power short
  assert.doesNotMatch(first.line, /Build a feed now/);
  const lasts = a.st.rounds[0]!.target / 0.025; // what was filled burns
  a.st.tick.v += (lasts + 10) * 60; await a.up.step();
  assert.equal(a.st.looked.length, 2);
  a.st.tick.v += 60; assert.ok((await a.up.step())!.ran, 'the second fill');
  a.st.tick.v += 60;
  assert.match((await a.up.step())!.line, /^the coal belt at the boiler at -41\.5, -2 does not keep it fed: look whether coal comes to the burner-inserter at -41\.5, -0\.5/);
});

test('a dry second boiler does not halve the reckoned draw of the one that works', async () => {
  const a = agent({ carried: 200 });
  plant146(a.memory);
  see(a.memory, hover({ position: { x: -20.5, y: -2 }, status: 'no_fuel', fuel: undefined }), 0);
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 50 }] }), 0);
  assert.match((await a.up.step())!.line, /at 14\.6 coal a minute/);
});

test('a starved plant that falls to this agent: fuel for every empty boiler in one round; with fuel for an hour nobody is asked', async () => {
  const asked: Pos[] = [], long: (boolean | undefined)[] = [], said: Pos[] = [];
  const team: BoilerTeam = { claim: async () => true, report: async () => false, release: async () => {}, advise: async () => {},
    starved: async (p) => { asked.push(p); return true; }, needsBelt: async (p) => { said.push(p); dry.length = 0; },
    ranDry: async (b) => { dry.push(...b); }, wereDry: async () => [...dry] };
  const dry: { position: Pos; tick: number }[] = [];
  const trips = { waits: async () => false, beyond: async () => false, anyway: <T>(w: () => Promise<T>) => w(), long: (mine?: boolean) => { long.push(mine); } };
  const full = agent({ carried: 100, team, trips });
  lab(full.memory); see(full.memory, hover({ fuel: [{ name: 'coal', count: 90 }] }), 0); // an hour at 0.025 coal/s
  assert.equal(await full.up.step(), undefined);
  assert.deepEqual([asked, long], [[], []]);
  const a = agent({ carried: 100, team, trips });
  lab(a.memory);
  for (const x of [0, 3, 6]) see(a.memory, hover({ position: { x: BOILER.x + x, y: BOILER.y }, status: 'no_fuel', fuel: undefined }), 0);
  assert.ok((await a.up.step())?.ran);
  assert.deepEqual(long, [true]);
  assert.equal(a.st.roundAt.length, 3);
  assert.ok(a.st.rounds[0]!.target >= 15);
  assert.equal(said.length, 1);
});

// The case of 27 Dec 2026 on fulgora: three boilers, each with a burner inserter and a requester chest that robots keep at 50 solid fuel.
const ROW3 = [-60.5, -57.5, -54.5];
function fulgora(o: { board?: Board; blind?: boolean; memory?: Memory; tick?: { v: number } } = {}) {
  const w = { chest: 50, insStatus: 'waiting_for_space_in_destination', inserter: true, boilerFuel: 6 };
  const inserter = (x: number): Hovered => ({ name: 'burner-inserter', type: 'inserter', position: { x, y: 53.5 }, status: w.insStatus } as Hovered);
  const chest = (x: number): Hovered => ({ name: 'requester-chest', type: 'logistic-container', position: { x, y: 54.5 }, ...(w.chest ? { contents: [{ name: 'solid-fuel', count: w.chest }] } : {}) } as Hovered);
  const boiler = (x: number) => hover({ position: { x, y: 52 }, fuel: w.boilerFuel ? [{ name: 'solid-fuel', count: w.boilerFuel }] : [], status: w.boilerFuel ? 'working' : 'no_fuel' });
  const a = agent({ carried: 100, ...(o.board ? { board: o.board } : {}), ...(o.memory ? { memory: o.memory } : {}), ...(o.tick ? { tick: o.tick } : {}), map: (p, name, tick, m) => { if (o.blind) return false; if (name !== 'burner-inserter' || w.inserter) see(m, name === 'burner-inserter' ? inserter(p.x) : chest(p.x), tick); } });
  if (!o.memory) { // a restart: nothing new was seen
    lab(a.memory);
    for (const x of ROW3) { see(a.memory, boiler(x), 0); see(a.memory, inserter(x), 0); see(a.memory, chest(x), 0); }
  }
  a.st.onLook = () => { for (const x of ROW3) see(a.memory, boiler(x), a.st.tick.v); };
  const lines: string[] = [];
  const run = async (from: number, to: number) => {
    for (let s = from; s <= to; s += 30) {
      a.st.tick.v = s * 60;
      const r = await a.up.step();
      if (r && !r.quiet && !r.line.startsWith('Biter check')) lines.push(r.line);
    }
  };
  /** The boilers come into view once. */
  const seeBoilers = (s: number) => { for (const x of ROW3) see(a.memory, boiler(x), s * 60); };
  return { ...a, w, lines, run, seeBoilers };
}

test('requester-chest feeds seen working: an hour gives no line, no walk, no load, also after a restart; the chests are looked at on the map at most every 15 minutes', async () => {
  const board = tmpBoard(), a = fulgora({ board });
  await a.run(0, 3600);
  assert.deepEqual(a.lines, []);
  assert.deepEqual([a.st.rounds, a.st.looked, a.st.calls, a.st.puts], [[], [], [], []]);
  const again = fulgora({ board, memory: a.memory, tick: a.st.tick }); // restarted 20 minutes later: the feeds were last checked long ago
  await again.run(4800, 8400);
  assert.deepEqual(again.lines, []);
  assert.deepEqual([again.st.rounds, again.st.looked, again.st.calls, again.st.puts], [[], [], [], []]);
  assert.deepEqual((await board.list('lead')).messages.filter((m) => /^boiler-(dry|low)/.test(m.text)), []);
  const chestLooks = a.mapLooks.filter((l) => l.name === 'requester-chest').length;
  assert.ok(chestLooks >= 9 && chestLooks <= 15, `${chestLooks} chest looks for 3 boilers in 60 minutes`);
});

test('a requester feed chest seen empty: one line with the cause and the robot repair, no hand load', async () => {
  const a = fulgora();
  await a.run(0, 60);
  a.w.chest = 0;
  await a.run(90, 1800);
  assert.equal(a.lines.length, 3, a.lines.join('\n')); // one for each boiler's chest
  assert.match(a.lines[0]!, /^the feed chest at -60\.5, 54\.5 beside the boiler at -60\.5, 52 is empty: get fuel into it by robots/);
  assert.deepEqual([a.st.rounds, a.st.looked], [[], []]);
});

test('the inserter gone: said once with the repair, no hand load', async () => {
  const a = fulgora();
  await a.run(0, 60);
  a.w.inserter = false;
  a.memory.remember('around', 'here', { rect: { left_top: { x: -70, y: 40 }, right_bottom: { x: -40, y: 60 } }, resources: [], entities: ROW3.flatMap((x) => [{ name: 'boiler', type: 'boiler', position: { x, y: 52 } }, { name: 'requester-chest', type: 'logistic-container', position: { x, y: 54.5 } }]) }, { tick: 90 * 60, wall: 0 });
  await a.run(120, 900);
  assert.equal(a.lines.length, 3, a.lines.join('\n'));
  assert.match(a.lines[0]!, /^the burner-inserter at -60\.5, 53\.5 that feeds the boiler at -60\.5, 52 is gone: build it again/);
  assert.deepEqual(a.st.rounds, []);
});

test('a burner inserter without fuel of its own: said once; an empty boiler is loaded by hand only when power is short', async () => {
  const a = fulgora();
  await a.run(0, 60);
  a.w.insStatus = 'no_fuel';
  for (const x of ROW3) see(a.memory, { name: 'burner-inserter', type: 'inserter', position: { x, y: 53.5 }, status: 'no_fuel' } as Hovered, 90 * 60);
  await a.run(90, 300);
  assert.equal(a.lines.length, 3, a.lines.join('\n'));
  assert.match(a.lines[0]!, /has no fuel of its own: put a few coal or solid-fuel in it$/);
  a.w.boilerFuel = 0;
  a.seeBoilers(300);
  await a.run(330, 600);
  assert.deepEqual(a.st.rounds, [], 'dry, and no sign that power is short');
  see(a.memory, { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 5, y: 9 }, status: 'no_power', electric: { connected: true } } as Hovered, 630 * 60);
  await a.run(630, 900);
  assert.ok(a.st.rounds.length > 0, 'power short and the boiler empty: by hand');
});

test('a chest feed that no map look can check is believed for 17 minutes only: the chest stops and a boiler trip comes within 20 minutes', async () => {
  const a = fulgora({ blind: true });
  plant146(a.memory);
  await a.run(0, 960);
  assert.equal(a.memory.keys('feeding').length, 3, 'remembered as working');
  assert.deepEqual([a.st.rounds, a.st.looked], [[], []]);
  await a.run(990, 1200);
  assert.ok(a.st.rounds.length > 0, JSON.stringify([a.lines, a.st.looked, a.st.calls, a.mapLooks.length]));
});

test('an inserter seen without power or switched off is no working feed: the boiler is fuelled by hand', async () => {
  for (const status of ['no_power', 'disabled_by_control_behavior']) {
    const a = chestFed({ map: true, chestCoal: 300, boilerCoal: 60, carried: 100 });
    plant146(a.memory);
    see(a.memory, { name: 'burner-inserter', type: 'inserter', position: INS, status: 'waiting_for_space_in_destination' } as Hovered, 30 * 60);
    a.st.tick.v = 40 * 60; see(a.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), a.st.tick.v);
    assert.equal(await a.up.step(), undefined);
    a.st.tick.v = 30 * 60 + 2 * 3600 + 1;
    see(a.memory, hover({ fuel: [{ name: 'coal', count: 3 }] }), a.st.tick.v);
    see(a.memory, { name: 'burner-inserter', type: 'inserter', position: INS, status } as Hovered, a.st.tick.v);
    const r = await a.up.step();
    assert.ok(r?.ran, `${status} ${JSON.stringify(r)}`);
  }
});

test('a belt that is doubted loses its feeding memory: after a hand fill the dry line is not cleared with "its feed works"', async () => {
  const said: (string | undefined)[] = [];
  const team: BoilerTeam = { claim: async () => true, report: async () => false, release: async () => {}, advise: async () => {}, looked: async (_b, _coal, _tick, holds) => { said.push(holds); return false; } };
  const a = agent({ carried: 200, team });
  lab(a.memory);
  const e = (name: string, type: string, position: Pos) => ({ name, type, position, box: { left_top: position, right_bottom: position }, direction: 0, minable: true });
  a.memory.remember('around', 'here', { rect: { left_top: { x: -70, y: -20 }, right_bottom: { x: -10, y: 20 } }, resources: [], entities: [e('boiler', 'boiler', BOILER), e('burner-inserter', 'inserter', INS), e('transport-belt', 'transport-belt', CHEST)] }, { tick: 0, wall: 0 });
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 5 }] }), 0);
  a.memory.remember('feeding', `boiler@${BOILER.x},${BOILER.y}`, { inserter: { name: 'burner-inserter', position: INS }, checked: 0 }, { tick: 0, wall: 0 });
  a.st.onLook = () => see(a.memory, hover({ status: 'no_fuel', fuel: undefined }), a.st.tick.v);
  let doubted = false;
  for (let s = 210; s < 3000 && !doubted; s += 60) {
    a.st.tick.v = s * 60;
    if (a.st.rounds.length && s % 600 === 30) a.st.onLook();
    const r = await a.up.step();
    doubted = !!r && /does not keep it fed/.test(r.line);
    if (!doubted && a.st.rounds.length === 1) see(a.memory, hover({ status: 'no_fuel', fuel: undefined }), a.st.tick.v); // on screen: empty again
  }
  assert.ok(doubted);
  assert.equal(a.memory.keys('feeding').length, 0);
  said.length = 0;
  a.st.tick.v += 60; see(a.memory, hover({ fuel: [{ name: 'coal', count: 5 }] }), a.st.tick.v); // seen after the hand fill
  await a.up.step();
  assert.ok(said.length && !said.some((h) => /its feed works/.test(h ?? '')), String(said));
});

/** A dry boiler this many tiles from the body (at 0, 0), on a board. */
function farDry(tiles: number, carried: number, chest?: number) {
  const board = tmpBoard(), at = { x: -tiles, y: 0 };
  const a = agent({ carried, board, name: 'kit', ...(chest === undefined ? {} : { chestCoal: chest }) });
  lab(a.memory); see(a.memory, hover({ position: at, status: 'no_fuel', fuel: undefined }), 0);
  const said = async () => (await board.list('lead')).messages.filter((m) => /^boiler-dry/.test(m.text));
  return { ...a, board, at, said };
}

for (const [what, carried, chest] of [['coal in the bag', 60, undefined], ['coal in a known chest', 0, 40], ['no coal anywhere', 0, undefined]] as const) {
  test(`a dry boiler 240 tiles off, ${what}: nobody walks, it is told once`, async () => {
    const a = farDry(240, carried, chest);
    if (chest !== undefined) chestOf(a.memory, chest);
    const rep = (await a.up.step())!;
    assert.equal(rep.ran, false);
    assert.match(rep.line, /^the boiler at -240, 0 is dry and lies 240 tiles from you \(about \d+ coal are needed\): fuel upkeep walks at most 150 tiles/);
    for (let i = 1; i <= 3; i++) {
      a.st.tick.v = i * (QUICK_GAP_TICKS + 10);
      const again = await a.up.step();
      assert.ok(!again || !/240 tiles/.test(again.line), again?.line);
    }
    assert.deepEqual([a.st.rounds.length, a.st.looked.length, a.st.calls.length], [0, 0, 0], 'no fill, no look, no take');
    assert.equal((await a.said()).length, 1);
    assert.match((await a.said())[0]!.text, /bring coal/);
  });
}

test('the leash of a dry boiler: fuelled at 20 and at 150 tiles, told at 151', async () => {
  for (const [tiles, rounds] of [[20, 1], [150, 1], [151, 0]] as const) {
    const a = farDry(tiles, 60);
    await a.up.step();
    assert.equal(a.st.rounds.length, rounds, String(tiles));
  }
});

test('a far dry boiler does not hold up a near one, and is told after it', async () => {
  const a = farDry(240, 100);
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 1 }] }), 0);
  await a.up.step();
  assert.deepEqual(a.st.roundAt, [BOILER]);
  a.st.tick.v = QUICK_GAP_TICKS + 10;
  assert.match((await a.up.step())!.line, /-240, 0 is dry and lies 240 tiles/);
});

test('in a power shortage a far dry boiler is left out of the look, and the rest are not called all fed', async () => {
  const a = farDry(240, 0);
  see(a.memory, hover({ fuel: [{ name: 'coal', count: 30 }] }), 0);
  see(a.memory, { name: 'lab', type: 'lab', position: { x: 5, y: 5 }, status: 'no_power' }, 0);
  for (let i = 0; i < 3; i++) { a.st.tick.v = i * 600; await a.up.step(); }
  assert.ok(a.st.looked.length > 0, 'the near one is looked at');
  assert.ok(a.st.looked.every((p) => p.x === BOILER.x), JSON.stringify(a.st.looked));
  assert.ok(!(await a.board.list('lead')).messages.some((m) => m.text === ALL_FED_LINE));
});

/** A dead network whose alarm is open, with its boiler this many tiles from the body. */
async function alarmed(tiles: number) {
  const a = farDry(tiles, 60);
  a.memory.forget('at', `boiler@${a.at.x},${a.at.y}`);
  await a.board.powerSeen(1, true, [a.at], 0, 0);
  return a;
}

test('a blackout alarm 240 tiles off: no walk, told at once, again after 10 minutes and not before', async () => {
  const a = await alarmed(240);
  const first = (await a.up.step())!;
  assert.match(first.line, /^ALL POWER IS OUT at -240, 0, 240 tiles from you/);
  assert.match(first.line, /walk_to is open to you: going there now, against your order, is your decision/);
  assert.ok(!first.quiet);
  a.st.tick.v = BLACKOUT_AGAIN_TICKS - 1;
  assert.doesNotMatch((await a.up.step())?.line ?? '', /ALL POWER/);
  a.st.tick.v = BLACKOUT_AGAIN_TICKS;
  assert.match((await a.up.step())!.line, /^ALL POWER IS OUT/);
  assert.deepEqual([a.st.rounds.length, a.st.looked.length], [0, 0]);
  assert.equal((await a.board.powerAlarm())?.net, 1, 'left open for a nearer agent');
  await a.board.powerSeen(1, false, [], BLACKOUT_AGAIN_TICKS + 10, 1);
  a.st.tick.v = 2 * BLACKOUT_AGAIN_TICKS + 10;
  assert.doesNotMatch((await a.up.step())?.line ?? '', /ALL POWER/);
});

test('a blackout that gets some power back is not repeated, and is again when the network is dead again', async () => {
  const a = await alarmed(240);
  assert.match((await a.up.step())!.line, /^ALL POWER IS OUT/);
  await a.board.powerSeen(1, true, [a.at], 600, 0.6);
  for (const n of [1, 2]) {
    a.st.tick.v = n * BLACKOUT_AGAIN_TICKS;
    assert.doesNotMatch((await a.up.step())?.line ?? '', /ALL POWER/);
  }
  a.st.tick.v = 3 * BLACKOUT_AGAIN_TICKS;
  await a.board.powerSeen(1, true, [a.at], a.st.tick.v, 0);
  assert.match((await a.up.step())!.line, /^ALL POWER IS OUT/);
});

/** A healthy boiler and network (1) 200 tiles off, and a dead outpost network (2) with its empty boiler 400 tiles off. */
async function twoNets(deadAt: number, mainAt: number, mainDead = false) {
  const a = farDry(400, 60), main = { x: -200, y: 0 };
  see(a.memory, hover({ position: main, fuel: [{ name: 'coal', count: 30 }] }), 0);
  await a.board.powerSeen(2, true, [main, a.at], deadAt, 0, a.at);
  await a.board.powerSeen(1, mainDead, [main, a.at], mainAt, mainDead ? 0 : 1, main);
  return { ...a, main };
}
/** The blackout texts of one simulated hour, a step every 20 seconds. */
async function hour(a: Awaited<ReturnType<typeof twoNets>>) {
  const said: string[] = [];
  for (let t = 1200; t <= 60 * 3600; t += 1200) {
    a.st.tick.v = t;
    const line = (await a.up.step())?.line ?? '';
    if (/ALL POWER/.test(line)) said.push(line);
  }
  return said;
}

test('a dead outpost network beside a main network read healthy later: no blackout for an hour', async () => {
  assert.deepEqual(await hour(await twoNets(0, 60)), []);
});

test('the main network read dead last: the blackout names its plant, not a fed boiler, and repeats', async () => {
  // Here network 2 is the one with power, at the far place with the fed boiler; network 1 is dead and read last.
  const a = farDry(200, 60), dead = { x: -400, y: 0 }; // the fed boiler is the nearer one
  see(a.memory, hover({ position: a.at, fuel: [{ name: 'coal', count: 30 }] }), 0);
  see(a.memory, hover({ position: dead, status: 'no_fuel', fuel: undefined }), 0);
  await a.board.powerSeen(2, false, [], 0, 1, a.at);
  await a.board.powerSeen(1, true, [a.at, dead], 60, 0, dead);
  const said = await hour(a as Awaited<ReturnType<typeof twoNets>>);
  assert.ok(said.length >= 5, String(said.length));
  for (const line of said) assert.match(line, /^ALL POWER IS OUT at -400, 0,/);
});

test('a dead network with no boiler but a fed one known: the pole read is named', async () => {
  const a = farDry(400, 60), pole = { x: -300, y: 40 };
  see(a.memory, hover({ position: a.at, fuel: [{ name: 'coal', count: 30 }] }), 0);
  await a.board.powerSeen(1, true, [a.at], 60, 0, pole);
  assert.match((await a.up.step())!.line, /^ALL POWER IS OUT at -300, 40, \d+ tiles from you \(a pole read without power there\)/);
});

test('a blackout alarm 20 tiles off: walks and looks as before', async () => {
  const a = await alarmed(20);
  for (let i = 0; i < 4; i++) { a.st.tick.v = i * 600; await a.up.step(); }
  assert.ok(a.st.looked.some((p) => p.x === -20));
});

test('an ordinary far dry boiler: one report that the model reads, with walk_to open and no order to stay', async () => {
  const a = farDry(240, 0);
  const rep = (await a.up.step())!;
  assert.match(rep.line, /walk_to is open to you\.$/);
  assert.doesNotMatch(rep.line, /Stay with your work|ALL POWER/);
  assert.ok(!rep.quiet);
  a.st.tick.v = BLACKOUT_AGAIN_TICKS + 10;
  assert.doesNotMatch((await a.up.step())?.line ?? '', /240 tiles/);
});
