// Unit: a boiler that a belt keeps in any fuel raises no alarm, and a dry one names its cause. The plant and the looks are those of a live
// game (2026-12-25): six boilers on solid fuel, destroyed and rebuilt, called dry about 20 times while every look showed fuel in them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memDir } from './mem-disk.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { coalSupply, fuelBesidesCoal, isFuel } from '../../../rig/src/fed.ts';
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
function agent(name: string, board: Board, world: { tick: number; fuel: number; item?: string; lies?: boolean; screen?: Ent[]; coal?: number; me?: Pos; /** Why no machine can be reached. */ unseen?: string; /** What a hover shows of an inserter. */ arm?: string; /** What a fill by hand adds. */ gives?: number }) {
  const memory = new Memory(), looks: number[] = [], fills: number[] = [];
  const now = (x: number) => see(memory, boiler(x, world.fuel ? 'full_output' : 'no_fuel', world.fuel, world.item), world.tick);
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => world.me ?? { x: -160, y: 121 }, carried: async () => world.coal ?? 0,
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'nothing' }), changed: () => {}, look: async (e) => { if (world.arm && /inserter$/.test(e.name)) see(memory, { ...e, status: world.arm }, world.tick); },
    screen: async () => { if (world.screen) screen(memory, world.tick, world.screen); }, beltCoal: async () => world.lies,
    round: async (r) => {
      if (world.unseen === 'throws') throw new Error('bridge timeout');
      if (world.unseen) return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 0, left: world.coal ?? 0, machines: [], unreachable: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, reason: world.unseen })), seconds: 1, routine: 'refuel_round', version: 7 } as RefuelResult;
      const had = world.fuel;
      if (!r.lookOnly) world.fuel += world.gives ?? 0;
      for (const m of r.machines) { (r.lookOnly ? looks : fills).push(m.position.x); now(m.position.x); }
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 0, left: 0, machines: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had, added: world.fuel - had, now: world.fuel })), unreachable: [], seconds: 1, routine: 'refuel_round', version: 7 } as RefuelResult;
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
  const world: Parameters<typeof agent>[2] = { tick: T, fuel: 0, lies: false, screen: left };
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
  // 5 solid fuel last half a minute at full load, and the belt is still torn: no longer dry, but nothing is well
  world.tick += 600; world.fuel = 5;
  const look = async () => { see(otto!.memory, boiler(-168.5, 'working', 5), world.tick); await otto!.up.step(); };
  const told = async () => (await posts(board)).filter((t) => /^boiler-(dry|low|fed) -168/.test(t));
  await look();
  assert.match((await told()).join('|'), /^boiler-low -168\.5,125: [^|]* the transport-belt at -160\.5, 122\.5 on the way of its fuel is gone[^|]*$/);
  assert.doesNotMatch((await told())[0]!, /bring nothing/);
  // the belt stands again with fuel on it, but the inserter does not move
  world.tick += 600; world.screen = plant(); world.lies = true; world.arm = 'no_fuel';
  await look();
  assert.deepEqual((await told()).map((t) => t.slice(0, 11)), ['boiler-low ']);
  world.tick += 600; world.arm = 'working';
  await look();
  assert.match((await told())[0]!, /its feed works: bring nothing$/);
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

test('a dry boiler that nobody can look at: after the second failed look it is told as not seen, with the reason; seen dry later it is told again', async () => {
  for (const [name, unseen, torn, coal] of [['no feed', 'no way through the wall', false, 0], ['torn belt', 'no way through the wall', true, 0], ['fuel in the bag', 'no way through the wall', false, 50], ['the round breaks', 'throws', false, 0], ['the fill breaks', 'throws', false, 50]] as const) {
    const board = new Board(memDir('alarm-')), world: Parameters<typeof agent>[2] = { tick: T, fuel: 0, unseen, coal, lies: false };
    const a = agent('kit', board, world), why = unseen === 'throws' ? 'bridge timeout' : unseen;
    if (torn) { screen(a.memory, T - 90_000, plant()); screen(a.memory, T - 80_000, plant().filter((e) => e.type !== 'burner-inserter')); world.screen = plant().filter((e) => e.type !== 'burner-inserter'); }
    see(a.memory, boiler(-168.5, 'working', 5, 'coal'), T - 72_000);
    const first = await a.said(20);
    if (!coal) assert.deepEqual(first, [], name + ': one failed look may be chance');
    assert.deepEqual((await posts(board)).filter((t) => /^boiler-dry/.test(t)), [], name);
    const lines = await a.said(60);
    if (!coal) { assert.equal(lines.length, 1, name); assert.match(lines[0]!, /^the boiler at -168\.5, 125 was not seen \(/, name); assert.ok(lines[0]!.includes(why), name); assert.doesNotMatch(lines[0]!, / is dry/); }
    const dry = (await posts(board)).filter((t) => /^boiler-dry/.test(t));
    assert.equal(dry.length, 1, name + JSON.stringify(dry));
    assert.match(dry[0]!, /^boiler-dry -168\.5,125: not seen, reckoned dry /, name);
    assert.ok(dry[0]!.includes(why), name);
    // somebody gets there
    delete world.unseen; world.coal = 0; world.tick += 600;
    see(a.memory, boiler(-168.5, 'no_fuel', 0), world.tick);
    assert.match((await a.said(100)).join('|'), /the boiler at -168\.5, 125 is dry/, name);
    assert.equal((await posts(board)).filter((t) => /^boiler-dry -168\.5,125: seen dry/.test(t)).length, 1, name);
  }
});

test('seen dry this moment, and the look at the rest of its row fails: told at once as seen', async () => {
  const board = new Board(memDir('alarm-')), a = agent('kit', board, { tick: T, fuel: 0, unseen: 'no way' });
  for (const x of XS.slice(0, 2)) see(a.memory, boiler(x, 'no_fuel', 0), T);
  assert.match((await a.said(1))[0]!, /^the boiler at -168\.5, 125 \(and -165\.5, 125\) is dry; bring coal/);
  assert.match((await posts(board)).join('|'), /boiler-dry -168\.5,125: seen dry/);
});

test('a boiler that is not there any more is no dry boiler', async () => {
  const board = new Board(memDir('alarm-')), a = agent('kit', board, { tick: T, fuel: 0, unseen: 'nothing there any more' });
  see(a.memory, boiler(-168.5, 'working', 5, 'coal'), T - 72_000);
  assert.deepEqual(await a.said(200), []);
  assert.deepEqual(await posts(board), []);
});

test('a dry line is taken back by fuel for 3 minutes at full load, or at a measured rate; a rate only reckoned does not count', async () => {
  // 81 coal last 180 s at 1.8 MW; 50 coal last 111 s, or 5 min at the measured 10 coal a minute
  for (const [n, item, before, words] of [[26, 'solid-fuel', undefined, undefined], [27, 'solid-fuel', undefined, 'fuel for about 3 min'], [50, 'coal', undefined, undefined], [40, 'coal', 50, 'fuel for about 4 min'], [29, 'coal', 39, undefined], [30, 'coal', 40, 'fuel for about 3 min']] as const) {
    const board = new Board(memDir('alarm-')), b = { name: 'boiler', position: { x: -10.5, y: 125 } };
    await boardBoilerTeam(board, 'kit', async () => T - 7200).report(b, { short: { runsDryInSeconds: 0, wanted: 'bring coal' } });
    const world = { tick: T - 3600, fuel: 0 }, a = agent('otto', board, world), all = async () => (await posts(board)).filter((t) => /^boiler-(dry|low|fed)/.test(t));
    if (before) { see(a.memory, boiler(-10.5, 'working', before, item), T - 3600); await a.up.step(); assert.match((await all()).join('|'), /^boiler-low [^|]*$/, 'not measured yet'); }
    world.tick = T;
    see(a.memory, boiler(-10.5, 'working', n, item), T);
    await a.up.step();
    if (words) assert.deepEqual(await all(), [`boiler-fed -10.5,125: a look shows ${words}`]); else assert.match((await all()).join('|'), /^boiler-low -10\.5,125: a look shows fuel in it \(\d+ coal\), which does not last; bring coal$/, `${n} ${item}`);
  }
});

test('a small fill ends the dry line; dry again within 10 minutes is a new line, and the teammate who sees it says so', async () => {
  for (const gives of [2, 6, 12]) {
    const board = new Board(memDir('alarm-')), world: Parameters<typeof agent>[2] = { tick: T, fuel: 0, item: 'coal' }, mk = (n: string) => {
      const a = agent(n, board, world);
      for (let i = 0; i < 40; i++) see(a.memory, { name: 'lab', position: { x: 300 + 3 * i, y: 0 }, status: 'working' }, T); // full load
      see(a.memory, boiler(-10.5, 'no_fuel', 0), T);
      return a;
    };
    const kit = mk('kit'), otto = mk('otto'), told = async () => (await posts(board)).filter((t) => /^boiler-(dry|low|fed)/.test(t));
    assert.match((await kit.up.step())!.line, /is dry/);
    assert.deepEqual(await otto.said(1), [], 'the teammate has said it');
    world.tick = T + 18_600; world.coal = gives; world.gives = gives; // at full load it goes every 5 minutes
    see(kit.memory, boiler(-10.5, 'no_fuel', 0), world.tick);
    await kit.up.step();
    assert.deepEqual(kit.fills, [-10.5]);
    assert.ok(!(await told()).some((t) => t.startsWith('boiler-dry -10.5,125: seen dry')), `${gives} coal: ${JSON.stringify(await told())}`);
    assert.doesNotMatch((await told()).join('|'), /boiler-fed|bring nothing/);
    world.tick += QUICK_GAP_TICKS + 600; world.fuel = 0; world.coal = 0; world.gives = 0; // dry again, 7 minutes after the first line
    see(otto.memory, boiler(-10.5, 'no_fuel', 0), world.tick);
    assert.match((await otto.said(1)).join('|'), /^the boiler at -10\.5, 125 is dry/, `${gives} coal`);
    assert.deepEqual((await told()).map((t) => t.slice(0, 31)), ['boiler-dry -10.5,125: seen dry;']);
  }
});

test('fuel left before the inserter, but the feed is known to be broken further up: the part is named, and nobody says bring nothing', async () => {
  const feeder = ent('burner-inserter', -145.5, 122.5, 4), all = [...plant(), feeder], left = all.filter((e) => e.position.x !== -146.5);
  for (const [how, part] of [['a screen', /the transport-belt at -146\.5, 122\.5 on the way of its fuel is gone/], ['the losses', /the transport-belt at -146\.5, 122\.5 on the way of its fuel was destroyed/], ['a stopped inserter', /the burner-inserter at -145\.5, 122\.5 on the way of its fuel shows no_fuel/]] as const) {
    const board = new Board(memDir('alarm-')), world: Parameters<typeof agent>[2] = { tick: T, fuel: 5, lies: true, arm: 'working', screen: how === 'a screen' ? left : all }, a = agent('otto', board, world);
    await boardBoilerTeam(board, 'kit', async () => T - 7200).report({ name: 'boiler', position: { x: -168.5, y: 125 } }, { short: { runsDryInSeconds: 0, wanted: 'bring coal' } });
    screen(a.memory, T - 9000, all, 'before');
    if (how === 'a screen') screen(a.memory, T - 3000, left);
    if (how === 'the losses') await board.losses('kit', (book) => { book.list.push({ name: 'transport-belt', kind: 'transport-belt', x: -146.5, y: 122.5, tick: T - 3000, at: Date.now() } as never); });
    if (how === 'a stopped inserter') see(a.memory, { ...feeder, status: 'no_fuel' }, T - 3000);
    const told = async () => (await posts(board)).filter((t) => /^boiler-(dry|low|fed)/.test(t));
    if (how === 'the losses') world.screen = undefined;
    for (let i = 0; i < 2; i++) { // the second look: the new screen no longer shows that a belt stood there
      see(a.memory, boiler(-168.5, 'working', 5), world.tick);
      await a.up.step();
      assert.equal((await told()).length, 1, how);
      assert.match((await told())[0]!, part, how);
      assert.match((await told())[0]!, /^boiler-low .*by hand/, how);
      if (how === 'a screen') a.memory.forget('around', 'before');
      world.tick += 600;
    }
    world.screen = all; screen(a.memory, world.tick, all);
    if (how === 'the losses') await board.losses('kit', (book) => { for (const l of book.list) l.done = true; });
    if (how === 'a stopped inserter') see(a.memory, { ...feeder, status: 'working' }, world.tick);
    see(a.memory, boiler(-168.5, 'working', 5), world.tick);
    await a.up.step();
    assert.match((await told()).join('|'), /^boiler-fed [^|]*its feed works: bring nothing$/, how);
  }
});

test('what a boiler burns comes from the game data: carbon counts, a nuclear cell and a fluid do not', async () => {
  for (const i of ['coal', 'carbon', 'spoilage', 'wood', 'solid-fuel', 'tree-seed']) assert.ok(isFuel(i), i);
  for (const i of ['uranium-fuel-cell', 'fusion-power-cell', 'nutrients', 'thruster-fuel', 'iron-plate']) assert.ok(!isFuel(i), i);
  const board = new Board(memDir('alarm-')), a = agent('kit', board, { tick: T, fuel: 50, item: 'carbon' });
  see(a.memory, boiler(-10.5, 'working', 50, 'carbon'), T);
  assert.deepEqual(await a.said(60), []);
  assert.deepEqual([a.looks, a.fills, await posts(board)], [[], [], []]);
});

test('a chest-fed boiler seen dry a minute ago: its inserter is named', async () => {
  const a = agent('kit', new Board(memDir('alarm-')), { tick: T, fuel: 0 });
  see(a.memory, { name: 'iron-chest', position: { x: -10.5, y: 122.5 }, contents: [{ name: 'coal', count: 200 }] }, T - 3600);
  see(a.memory, { name: 'burner-inserter', position: { x: -10.5, y: 123.5 }, status: 'working' }, T - 3600);
  see(a.memory, boiler(-10.5, 'no_fuel', 0), T - 3600);
  assert.match((await a.up.step())!.line, /^the boiler at -10\.5, 125 was seen dry 60 s ago although its feed chest at -10\.5, 122\.5 .*look at the burner-inserter at -10\.5, 123\.5/);
});

test('an inserter without fuel or power before a full belt will not fill the boiler: said at once', async () => {
  for (const arm of ['no_fuel', 'no_power']) {
    const a = agent('juno', new Board(memDir('alarm-')), { tick: T, fuel: 0, lies: true, screen: plant(), arm });
    screen(a.memory, T - 60, plant());
    see(a.memory, boiler(-168.5, 'no_fuel', 0), T);
    const r = (await a.up.step())!;
    assert.ok(!r.quiet);
    assert.ok(r.line.includes(`the burner-inserter at -168.5, 123.5 does not put it in (${arm})`), r.line);
  }
});

test('the advice names solid fuel before wood, wherever it lies, and nothing else that burns', () => {
  const m = new Memory(), chest = (x: number, ...items: string[]) => see(m, { name: 'steel-chest', position: { x, y: 50 }, contents: items.map((name) => ({ name, count: 50 })) as never }, 10);
  chest(1, 'biter-egg', 'nuclear-fuel', 'jellynut-seed', 'carbon', 'rocket-fuel');
  assert.equal(fuelBesidesCoal(m, { x: 0, y: 0 }), undefined);
  chest(2, 'nuclear-fuel', 'wood');
  assert.deepEqual(fuelBesidesCoal(m, { x: 0, y: 0 }), { name: 'steel-chest', position: { x: 2, y: 50 }, item: 'wood' });
  see(m, { name: 'transport-belt', position: { x: 90, y: 50 }, contents: [{ name: 'solid-fuel', count: 4 }] as never }, 10);
  assert.equal(fuelBesidesCoal(m, { x: 0, y: 0 })?.item, 'solid-fuel');
  chest(95, 'biter-egg', 'wood', 'solid-fuel');
  assert.deepEqual(fuelBesidesCoal(m, { x: 0, y: 0 }), { name: 'steel-chest', position: { x: 95, y: 50 }, item: 'solid-fuel' });
});
