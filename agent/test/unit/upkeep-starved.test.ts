// Unit: a plant whose boilers run out of fuel falls to one agent, however far off (upkeep.ts, trips.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeUpkeep, type UpkeepHands, boardBoilerTeam, STARVED_HOLD_MS, STARVED_SILENT_MS, type BoilerTeam } from '../../src/upkeep.ts';
import { Board } from '../../src/board.ts';
import { Trips } from '../../src/trips.ts';
import { createTracer } from '../../src/trace.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import { Player } from '../../../rig/src/player.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import { burnOf, type RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';

type P = { x: number; y: number };
const PLANT: P = { x: 42, y: -58 };
const WHERE: Record<string, P> = { kit: { x: 272, y: -58 }, mira: { x: 42, y: 262 }, juno: { x: -458, y: -58 }, otto: { x: -718, y: -58 } };

async function rig() {
  const clock = { t: 1_000_000 };
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'starved-')), { now: () => clock.t });
  for (const [n, p] of Object.entries(WHERE)) await board.standing(n, { ...p, alive: true });
  const teams = Object.fromEntries(Object.keys(WHERE).map((n) => [n, boardBoilerTeam(board, n, async () => 1000)])) as Record<string, BoilerTeam>;
  const ask = async () => { const yes: string[] = []; for (const n of Object.keys(WHERE)) if (await teams[n]!.starved!(PLANT, WHERE[n]!)) yes.push(n); return yes; };
  return { clock, board, teams, ask };
}

test('four agents 230 to 760 tiles off: the plant falls to the nearest one alone; the next one once it refused', async () => {
  const r = await rig();
  assert.deepEqual(await r.ask(), ['kit']);
  assert.deepEqual(await r.ask(), ['kit']);
  await r.teams.kit!.passStarved!(PLANT);
  assert.deepEqual(await r.ask(), ['mira']);
});

test('the nearest in a laser strike or a fight is not taken; one that never asks is waited for only so long', async () => {
  const r = await rig();
  await r.board.strikes('kit', (book) => { book.list.push({ id: 's', by: 'kit', pid: 1, tick: 0, seen: book.now } as never); });
  await r.board.standing('mira', { ...WHERE.mira!, alive: true, fighting: true });
  assert.deepEqual(await r.ask(), ['juno']);
  const s = await rig();
  assert.equal(await s.teams.mira!.starved!(PLANT, WHERE.mira!), false);
  s.clock.t += STARVED_SILENT_MS;
  for (const [n, p] of Object.entries(WHERE)) await s.board.standing(n, { ...p, alive: true });
  assert.equal(await s.teams.mira!.starved!(PLANT, WHERE.mira!), true);
});

test('that the plant needs a belt is said once', async () => {
  const r = await rig();
  await r.teams.kit!.needsBelt!(PLANT, 1000);
  await r.teams.mira!.needsBelt!(PLANT, 2000);
  assert.equal((await r.board.list('juno')).messages.filter((m) => /needs a coal or solid fuel belt/.test(m.text)).length, 1);
});

test('a hold that ends with the plant still not fed passes it to the next agent', async () => {
  const r = await rig();
  assert.deepEqual(await r.ask(), ['kit']);
  r.clock.t += STARVED_HOLD_MS;
  for (const [n, p] of Object.entries(WHERE)) await r.board.standing(n, { ...p, alive: true });
  assert.deepEqual(await r.ask(), ['mira']);
});

test('the distance limits are lifted for the power trip it fell to, and for no other trip or plant with fuel', async () => {
  const walked: P[] = [];
  const c = { tick: 60_000, position: { x: 272, y: -58 }, health: 250, gun: 'submachine-gun', magazines: 90, spare: 0, armour: 'heavy-armor', alerts: [], enemies: [], turrets: [] } as unknown as Combat;
  const p = Object.assign(Object.create(Player.prototype), { name: 'a1', travel: async (to: P) => { walked.push(to); return { ok: true, position: to }; } }) as Player;
  const trips = new Trips({ agent: 'a1', tracer: createTracer({ sink: () => {} }), hands: {}, read: async () => structuredClone(c), orders: async () => ['p1: build at 272,-58'] });
  trips.guard(p);
  const go = (kind: string, mine?: boolean) => trips.run(kind, async () => { trips.long(mine); const r = await p.walkTo(PLANT); return r.ok ? 'there' : r.reason; });
  assert.match((await go('power')).value!, /230 tiles off \(60 at most\)/);
  assert.match((await go('power', false)).value!, /left to a nearer teammate/);
  assert.match((await go('fuel', true)).value!, /60 at most/);
  assert.equal((await go('power', true)).value, 'there');
  assert.equal(walked.length, 1);
});

const burn = burnOf(loadGameData());
const BOILER: Pos = { x: -41.5, y: -2 };
const hover = (over: Partial<Hovered>): Hovered => ({ name: 'boiler', type: 'boiler', position: BOILER, status: 'working', fuel: [{ name: 'coal', count: 5 }], ...over });
const see = (m: Memory, h: Hovered, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick, wall: 0 });
const lab = (m: Memory, tick = 0) => see(m, { name: 'lab', type: 'lab', position: { x: 5, y: 5 }, status: 'working' }, tick); // 60 kW: under the 100 kW floor, so 0.025 coal/s

/** One agent's upkeep over a fake body: it records the walk, the takes and every round. */
function agent(o: { memory?: Memory; carried?: number; board?: Board; name?: string; chestCoal?: number | 'refused'; tick?: { v: number }; takeThrows?: boolean; team?: BoilerTeam; feedChest?: { at: Pos; coal: number }; trips?: Parameters<typeof makeUpkeep>[0]['trips'] }) {
  const memory = o.memory ?? new Memory();
  const st = { tick: o.tick ?? { v: 0 }, carried: o.carried ?? 0, calls: [] as string[], puts: [] as { at: Pos; n: number }[], looks: [] as Pos[], feedCoal: o.feedChest?.coal ?? 0, rounds: [] as { machines: string[]; target: number }[], roundAt: [] as Pos[], looked: [] as Pos[], onLook: undefined as (() => void) | undefined };
  const hands: UpkeepHands = {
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
  return { memory, st, up, hands };
}
const chestFact = (at: Pos, coal: number): Hovered => ({ name: 'wooden-chest', type: 'container', position: at, ...(coal > 0 ? { contents: [{ name: 'coal', count: coal }] } : {}) } as Hovered);

// A plant run through the real upkeep: agents over fake bodies, one board, the board's clock following the game's.
const trips = { waits: async () => false, beyond: async () => false, anyway: <T>(w: () => Promise<T>) => w(), long: () => {} };
const boilers = (n: number) => Array.from({ length: n }, (_, i) => ({ x: -41.5 + (i % 12) * 3, y: -2 - Math.floor(i / 12) * 4 }));
function plant(names: string[], n: number) {
  const tick = { v: 0 };
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'starved-up-')), { now: () => 1_000_000 + tick.v * 1000 / 60 });
  const at = boilers(n);
  const agents = names.map((name) => {
    const a = agent({ name, board, tick, trips });
    lab(a.memory);
    for (const p of at) see(a.memory, hover({ position: p, status: 'no_fuel', fuel: undefined }), 0);
    a.st.onLook = () => { for (const p of at) see(a.memory, hover({ position: p, status: 'no_fuel', fuel: undefined }), tick.v); };
    return a;
  });
  const stand = async () => { for (const name of names) await board.standing(name, { x: names.indexOf(name) * 100, y: 0, alive: true }); };
  const step = async (i: number) => { await stand(); return agents[i]!.up.step(); };
  return { tick, board, agents, at, step };
}
const asks = async (board: Board) => (await board.list('lead')).messages.filter((m) => m.text.startsWith('boiler-dry')).map((m) => m.text);

test('an ignored ask: the chosen agent hears it although a teammate posted it, once in 10 minutes, then it passes on', async () => {
  const p = plant(['kit', 'mira'], 1);
  for (const a of p.agents) see(a.memory, { name: 'iron-chest', type: 'container', position: { x: 10, y: 10 }, contents: [{ name: 'solid-fuel', count: 100 }] } as Hovered, 0);
  await p.board.boilerLine('zed', 'dry', p.at[0]!, 'dry in about 0 s: bring coal', 0);
  const first = (await p.step(0))!;
  assert.match(first.line, /take about 7 solid-fuel/);
  assert.ok(!first.quiet);
  const theirs = await p.step(1);
  assert.ok(!theirs || theirs.quiet, 'not the chosen one');
  p.tick.v = 5 * 3600; // the hold is over
  const next = (await p.step(1))!, former = await p.step(0);
  assert.ok(!next.quiet && (!former || former.quiet), 'passed to the next');
  p.tick.v = 9 * 3600;
  const again = await p.step(1);
  assert.ok(!again || again.quiet, 'not aloud twice within 10 minutes');
});

test('35 empty boilers: every ask names at least 15 coal or 5 solid fuel for each, also from one the plant did not fall to', async () => {
  for (const [solid, want] of [[false, /about 525 coal/], [true, /about 175 solid-fuel/]] as const) {
    const p = plant(['kit', 'mira'], 35);
    if (solid) for (const a of p.agents) see(a.memory, { name: 'iron-chest', type: 'container', position: { x: 10, y: 10 }, contents: [{ name: 'solid-fuel', count: 500 }] } as Hovered, 0);
    const line = (await p.step(0))!.line;
    assert.match(line, want);
    assert.match((await asks(p.board)).join('|'), want);
    await p.board.boilerLine('mira', 'fed', p.at[0]!, 'gone', 0);
    for (const at of p.at) await p.board.boilerLine('mira', 'fed', at, 'gone', 0);
    const other = plant(['kit', 'mira'], 35); // the second agent asks first here: the plant falls to the other
    if (solid) see(other.agents[1]!.memory, { name: 'iron-chest', type: 'container', position: { x: 10, y: 10 }, contents: [{ name: 'solid-fuel', count: 500 }] } as Hovered, 0);
    await other.step(1);
    for (const text of await asks(other.board)) assert.match(text, want);
  }
});

test('one hour, four agents, 35 empty boilers and no fuel anywhere: a walk every 10 minutes at most; one that gets fuel goes at once', async () => {
  const p = plant(['kit', 'mira', 'juno', 'otto'], 35);
  let walks = 0;
  const walked = () => p.agents.reduce((n, a) => n + a.st.looked.length + a.st.roundAt.length, 0);
  for (let s = 0; s <= 3600; s += 30) {
    p.tick.v = s * 60;
    for (let i = 0; i < 4; i++) { const before = walked(); await p.step(i); if (walked() > before) { walks++; } }
  }
  assert.ok(walks >= 1 && walks <= 7, `walks: ${walks}`);
  p.tick.v += 60 * 60;
  await p.step(0); // the last empty visit may be fresh
  p.agents[2]!.st.carried = 600;
  p.tick.v += 6 * 3600;
  for (let i = 0; i < 4; i++) await p.step(i);
  assert.ok(p.agents[2]!.st.roundAt.length > 0, 'the one with fuel goes');
});

test('a boiler seen empty and then fuelled by anybody: the belt notice once; none when a belt with fuel feeds it', async () => {
  for (const belt of [false, true]) {
    const p = plant(['kit'], 1), a = p.agents[0]!, at = p.at[0]!;
    await p.step(0);
    p.tick.v = 3600;
    if (belt) {
      const e = (name: string, type: string, y: number) => ({ name, type, position: { x: at.x, y } });
      a.memory.remember('around', 'here', { rect: { left_top: { x: -70, y: -20 }, right_bottom: { x: -10, y: 20 } }, resources: [], entities: [e('boiler', 'boiler', at.y), e('inserter', 'inserter', at.y + 1.5), e('transport-belt', 'transport-belt', at.y + 2.5)] }, { tick: p.tick.v, wall: 0 });
      a.hands.position = async () => at;
      a.hands.beltCoal = async () => true;
    }
    see(a.memory, hover({ position: at, fuel: [{ name: 'coal', count: 30 }] }), p.tick.v); // filled by hand, not by upkeep
    await p.step(0); p.tick.v += 3600; await p.step(0);
    const said = (await p.board.list('lead')).messages.filter((m) => /needs a coal or solid fuel belt/.test(m.text));
    assert.equal(said.length, belt ? 0 : 1);
  }
});

test('one hour with only solid fuel known and the ask ignored: nobody walks', async () => {
  const p = plant(['kit', 'mira', 'juno', 'otto'], 3);
  for (const a of p.agents) see(a.memory, { name: 'iron-chest', type: 'container', position: { x: 10, y: 10 }, contents: [{ name: 'solid-fuel', count: 100 }] } as Hovered, 0);
  for (let s = 0; s <= 3600; s += 30) {
    p.tick.v = s * 60;
    for (let i = 0; i < 4; i++) await p.step(i);
  }
  assert.equal(p.agents.reduce((n, a) => n + a.st.looked.length + a.st.roundAt.length, 0), 0);
  assert.match((await asks(p.board)).join('|'), /solid-fuel/);
});

test('one under an order is passed over for a free one, and taken when all that can go have orders', async () => {
  const r = await rig();
  await r.board.addPlan('human:lead', 'NOW kit: build the smelter');
  assert.deepEqual(await r.ask(), ['mira']);
  const s = await rig();
  assert.deepEqual(await s.ask(), ['kit']);
  await s.board.addPlan('human:lead', 'NOW kit: build the smelter'); // an order that comes during the hold
  assert.deepEqual(await s.ask(), ['mira']);
  const all = await rig();
  await all.board.addPlan('human:lead', 'NOW: everybody build');
  assert.deepEqual(await all.ask(), ['kit']);
});

test('one in a laser strike is taken only when it is the only one alive there', async () => {
  const r = await rig();
  await r.board.strikes('kit', (book) => { book.list.push({ id: 's', by: 'kit', pid: 1, tick: 0, seen: book.now } as never); });
  for (const n of ['mira', 'juno', 'otto']) await r.board.standing(n, { ...WHERE[n]!, alive: true, fighting: true });
  assert.equal(await r.teams.kit!.starved!(PLANT, WHERE.kit!), false, 'the others live, though they fight');
  for (const n of ['mira', 'juno', 'otto']) await r.board.standing(n, { ...WHERE[n]!, alive: false });
  assert.equal(await r.teams.kit!.starved!(PLANT, WHERE.kit!), true);
});

test('35 empty boilers are one write to the board, and the same looks again are none', async () => {
  const r = await rig();
  const real = r.board.shortage.bind(r.board);
  let writes = 0;
  r.board.shortage = ((f) => { writes++; return real(f); }) as Board['shortage'];
  const looks = (tick: number) => boilers(35).map((position) => ({ position, tick }));
  await r.teams.kit!.ranDry!(looks(100));
  assert.equal(writes, 1);
  await r.teams.kit!.ranDry!(looks(100));
  assert.equal(writes, 1);
  await r.teams.kit!.ranDry!(looks(200));
  assert.equal(writes, 2);
  assert.equal((await r.teams.kit!.wereDry!()).length, 35);
});
