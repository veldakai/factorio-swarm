// Unit: a boiler that a belt keeps in any fuel raises no alarm, and a dry one names its cause. The plant and the looks are those of a live
// game (2026-12-25): six boilers on solid fuel, destroyed and rebuilt, called dry about 20 times while every look showed fuel in them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memDir } from './mem-disk.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { coalSupply, fuelBesidesCoal } from '../../../rig/src/fed.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import { burnOf, type RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { makeUpkeep, boardBoilerTeam, FILL_TICKS, QUICK_GAP_TICKS, type UpkeepHands } from '../../src/upkeep.ts';
import { Board } from '../../src/board.ts';

const burn = burnOf(loadGameData());
const T = 13_468_180; // 07:44 CET
const XS = [-168.5, -165.5, -162.5, -159.5, -156.5, -153.5];
type Ent = { name: string; type: string; position: Pos; direction: number; dist?: number };
const ent = (name: string, x: number, y: number, direction = 0): Ent => ({ name, type: name, position: { x, y }, direction });
/** The belt comes from the east, goes under the turrets and past the inserters. */
const LINE = [ent('transport-belt', -146.5, 122.5, 12), ent('underground-belt', -147.5, 122.5, 12), ent('underground-belt', -153.5, 122.5, 12), ...Array.from({ length: 15 }, (_, i) => ent('transport-belt', -154.5 - i, 122.5, 12))];
const ARMS = XS.map((x) => ent('burner-inserter', x, 123.5));
const plant = () => [...XS.map((x) => ent('boiler', x, 125, 8)), ...ARMS, ...LINE];
const see = (m: Memory, h: Partial<Hovered> & { name: string; position: Pos }, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, { type: h.name, ...h } as Hovered, { tick, wall: 0 });
const boiler = (x: number, status: string, n: number, item = 'solid-fuel') => ({ name: 'boiler', position: { x, y: 125 }, status, ...(n ? { fuel: [{ name: item, count: n }] } : {}) });
const screen = (m: Memory, tick: number, entities: Ent[], key = 'plant') => m.remember('around', key, { rect: { left_top: { x: -205, y: 90 }, right_bottom: { x: -97, y: 150 } }, resources: [], entities }, { tick, wall: 0 });

/** An agent of the team; world: what a hover shows now. */
function agent(name: string, board: Board, world: { tick: number; fuel: number; item?: string; lies?: boolean; screen?: Ent[]; coal?: number; me?: Pos }) {
  const memory = new Memory(), looks: number[] = [], fills: number[] = [];
  const now = (x: number) => see(memory, boiler(x, world.fuel ? 'full_output' : 'no_fuel', world.fuel, world.item), world.tick);
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => world.me ?? { x: -160, y: 121 }, carried: async () => world.coal ?? 0,
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'nothing' }), changed: () => {}, look: async () => {},
    screen: async () => { if (world.screen) screen(memory, world.tick, world.screen); }, beltCoal: async () => world.lies,
    round: async (r) => {
      for (const m of r.machines) { (r.lookOnly ? looks : fills).push(m.position.x); now(m.position.x); }
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 0, left: 0, machines: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: world.fuel, added: 0, now: world.fuel })), unreachable: [], seconds: 1, routine: 'refuel_round', version: 7 } as RefuelResult;
    },
  };
  const up = makeUpkeep({ memory, tick: async () => world.tick, hands, burn, now: () => 0, boilerTeam: boardBoilerTeam(board, name, async () => world.tick) });
  const said = async (seconds: number) => {
    const lines: string[] = [];
    for (const end = world.tick + seconds * 60; world.tick <= end; world.tick += 300) { const r = await up.step(); if (r && !r.quiet && !r.line.startsWith('Biter check')) lines.push(r.line); }
    return lines;
  };
  return { memory, looks, fills, up, said };
}
const posts = async (b: Board) => (await b.list('lead')).messages.map((m) => m.text);

test('kit, 07:44: looks 15 minutes and 2 hours old, the belt known from its own build only, one inserter at an underground belt: no alarm', async () => {
  const board = new Board(memDir('alarm-')), world = { tick: T, fuel: 6, lies: true };
  const a = agent('kit', board, world);
  for (const e of LINE) a.memory.remember('built', `${e.position.x},${e.position.y}`, { name: e.name, position: e.position, direction: e.direction }, { tick: 12_456_234, wall: 0 });
  for (const e of ARMS) see(a.memory, { ...e, status: 'waiting_for_space_in_destination' }, 12_457_028);
  see(a.memory, boiler(-153.5, 'full_output', 50), 13_414_695);
  see(a.memory, boiler(-156.5, 'working', 6), 13_001_344);
  see(a.memory, boiler(-168.5, 'full_output', 6), 12_941_495);
  assert.deepEqual(await a.said(1200), []);
  assert.deepEqual(await posts(board), []);
  assert.deepEqual(a.fills, []);
});

test('juno, 07:46: a crowded screen that lists its nearest 500 things does not make the feed unknown; 6 solid fuel are not nearly dry', async () => {
  const board = new Board(memDir('alarm-')), world = { tick: T, fuel: 6, lies: true, coal: 8 };
  const a = agent('juno', board, world);
  screen(a.memory, T - 6000, plant());
  screen(a.memory, T - 600, Array.from({ length: 500 }, (_, i) => ({ ...ent('stone-wall', -140 + (i % 25), 105 + Math.floor(i / 25)), dist: i / 25 })), 'crowded');
  for (const x of XS) see(a.memory, boiler(x, 'no_input_fluid', 6), T - 300);
  see(a.memory, boiler(-168.5, 'working', 6), T - 200);
  assert.deepEqual((await a.said(900)).filter((l) => /dry|coal/.test(l)), []);
  assert.deepEqual(await posts(board), []);
  assert.deepEqual(a.fills, []);
});

test('otto, 07:47: a feed chest with 350 solid fuel is not empty', async () => {
  const board = new Board(memDir('alarm-')), world = { tick: T, fuel: 49 };
  const a = agent('otto', board, world);
  see(a.memory, { name: 'iron-chest', position: { x: -152.5, y: 122.5 }, contents: [{ name: 'solid-fuel', count: 350 }] }, T - 100_000);
  see(a.memory, { name: 'burner-inserter', position: { x: -152.5, y: 123.5 }, status: 'waiting_for_space_in_destination' }, T - 100_000);
  see(a.memory, boiler(-153.5, 'full_output', 49), T);
  assert.deepEqual(await a.said(300), []);
});

test('just rebuilt and still empty, fuel on the belt: nothing is said while the inserter fills it; after a minute the inserter is named', async () => {
  const board = new Board(memDir('alarm-')), world = { tick: T, fuel: 0, lies: true, screen: plant() };
  const a = agent('juno', board, world);
  screen(a.memory, T - 60, plant());
  see(a.memory, boiler(-168.5, 'no_fuel', 0), T);
  assert.match((await a.up.step())!.line, /fuel lies before its inserter/);
  world.tick += QUICK_GAP_TICKS; world.fuel = 5; // the look 90 s later
  assert.deepEqual(await a.said(600), []);
  assert.deepEqual(await posts(board), []);
  world.fuel = 0;
  see(a.memory, boiler(-168.5, 'no_fuel', 0), world.tick);
  assert.ok(QUICK_GAP_TICKS >= FILL_TICKS);
  const lines = await a.said(300);
  assert.match(lines[0]!, /^the boiler at -168\.5, 125 is dry; fuel lies on the belt at -168\.5, 122\.5 but the burner-inserter at -168\.5, 123\.5 does not put it in: look at it/);
});

test('the belt is torn: one line for the team with the place, and the fuel that is there instead of coal; a look with fuel takes it back', async () => {
  const board = new Board(memDir('alarm-')), left = plant().filter((e) => e.position.x !== -160.5);
  const world = { tick: T, fuel: 0, lies: false, screen: left };
  const team = ['kit', 'otto'].map((n) => {
    const a = agent(n, board, world);
    screen(a.memory, T - 6000, plant());
    see(a.memory, { name: 'steel-chest', position: { x: -90, y: 120 }, contents: [{ name: 'solid-fuel', count: 288 }] }, T - 6000);
    for (const x of XS) see(a.memory, boiler(x, 'no_fuel', 0), T);
    return a;
  });
  const [kit, otto] = team;
  const line = (await kit!.up.step())!.line;
  assert.match(line, /^the boiler at -168\.5, 125 \(and -165\.5, 125; .*\) is dry; the transport-belt at -160\.5, 122\.5 on the way of its fuel is gone: build it again \(rebuild_losses\); no coal is known: take about \d+ solid-fuel from the steel-chest at -90, 120/);
  assert.doesNotMatch(line, /power is down|bring coal|Build a feed/);
  assert.deepEqual(await otto!.said(20), []);
  assert.deepEqual(await kit!.said(600), [], 'said once, for all six');
  const dry = (await posts(board)).filter((t) => t.startsWith('boiler-dry -168.5,125:'));
  assert.equal(dry.length, 1);
  assert.match(dry[0]!, /seen dry; the transport-belt at -160\.5, 122\.5 .* is gone/);
  world.tick += 600; world.fuel = 5; world.screen = plant(); world.lies = true;
  see(otto!.memory, boiler(-168.5, 'working', 5), world.tick);
  await otto!.up.step();
  assert.deepEqual((await posts(board)).filter((t) => /^boiler-(dry|fed) -168/.test(t)).map((t) => t.slice(0, 11)), ['boiler-fed ']);
});

test('the belt stands but is empty: the plant that should fill it is named', async () => {
  const world = { tick: T, fuel: 0, lies: false, screen: undefined };
  const a = agent('kit', new Board(memDir('alarm-')), world);
  screen(a.memory, T - 6000, [...plant(), ent('inserter', -145.5, 122.5, 4), { ...ent('chemical-plant', -143.5, 122.5), box: { left_top: { x: -145, y: 121 }, right_bottom: { x: -142, y: 124 } } } as Ent]);
  see(a.memory, { name: 'chemical-plant', position: { x: -143.5, y: 122.5 }, status: 'no_ingredients' }, T - 6000);
  see(a.memory, boiler(-162.5, 'no_fuel', 0), T);
  assert.match((await a.up.step())!.line, /is dry; no fuel lies on its belt, which is filled by the chemical-plant at -143\.5, 122\.5 \(last seen: no_ingredients\)/);
});

test('the inserter rebuilt after the last screen that showed it gone: the feed is found again', async () => {
  const world = { tick: T, fuel: 5, lies: true, screen: plant() };
  const a = agent('juno', new Board(memDir('alarm-')), world);
  screen(a.memory, T - 6000, plant(), 'before');
  screen(a.memory, T - 3000, plant().filter((e) => !/boiler|inserter/.test(e.name)), 'destroyed');
  see(a.memory, boiler(-168.5, 'no_fuel', 0), T - 1200);
  assert.deepEqual(await a.said(600), []);
  assert.deepEqual(a.fills, []);
});

test('a feed that no memory holds, rebuilt beside an empty boiler: the screen of the moment shows it before anything is said', async () => {
  const board = new Board(memDir('alarm-')), world = { tick: T, fuel: 0, lies: true, screen: plant() };
  const a = agent('mira', board, world);
  screen(a.memory, T - 180, LINE); // boilers and inserters destroyed
  see(a.memory, boiler(-168.5, 'no_fuel', 0), T);
  const r = (await a.up.step())!;
  assert.match(r.line, /fuel lies before its inserter/);
  assert.equal(r.quiet, true);
  assert.deepEqual(await posts(board), []);
});

test('no feed at all: an old look only sends somebody to look; seen dry it is said, and power is down only when a machine was seen without', async () => {
  for (const dark of [false, true]) {
    const board = new Board(memDir('alarm-')), world = { tick: T, fuel: 0 };
    const a = agent('kit', board, world);
    see(a.memory, boiler(-10.5, 'working', 5, 'coal'), T - 3600);
    if (dark) see(a.memory, { name: 'lab', position: { x: 0, y: 0 }, status: 'no_power', electric: { connected: true } } as never, T - 60);
    const lines = await a.said(10);
    assert.ok(a.looks.includes(-10.5));
    assert.match(lines[0]!, dark ? /^the boiler at -10\.5, 125 is dry: power is down; bring coal/ : /^the boiler at -10\.5, 125 is dry; bring coal/);
    assert.equal((await posts(board)).filter((t) => /^boiler-dry/.test(t)).length, 1);
    const n = a.looks.length;
    await a.said(240);
    assert.equal(a.looks.length, n, 'nothing to put in: no walk for another look at once');
  }
});

test('an old look, and the boiler holds fuel: nothing is said', async () => {
  const board = new Board(memDir('alarm-')), world = { tick: T, fuel: 50 };
  const a = agent('kit', board, world);
  see(a.memory, boiler(-10.5, 'full_output', 50), T - 600_000);
  assert.deepEqual(await a.said(60), []);
  assert.deepEqual([a.looks, await posts(board)], [[-10.5], []]);
});

test('a lost belt that carried solid fuel is part of the supply; the other fuel is found in a chest before a belt', () => {
  const m = new Memory();
  see(m, { name: 'transport-belt', position: { x: 50, y: 50 }, contents: [{ name: 'solid-fuel', count: 28 }] as never }, 10);
  assert.equal(coalSupply(m, [{ x: 0, y: 0 }])({ name: 'transport-belt', position: { x: 50, y: 50 } }), true);
  assert.equal(fuelBesidesCoal(m, { x: 0, y: 0 })?.name, 'transport-belt');
  see(m, { name: 'steel-chest', position: { x: 90, y: 50 }, contents: [{ name: 'solid-fuel', count: 5 }] as never }, 10);
  assert.deepEqual(fuelBesidesCoal(m, { x: 0, y: 0 }), { name: 'steel-chest', position: { x: 90, y: 50 }, item: 'solid-fuel' });
});
