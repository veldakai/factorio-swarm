// Unit: coded duties do not drag an agent across the map (belt-fed boiler looks, the nearest agent fills a boiler), and a trip leaves a line.
import { memDir } from './mem-disk.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import { burnOf, type RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { makeUpkeep, boardBoilerTeam, ALL_FED_LINE, SHORTAGE_END_TICKS, FEED_KEEP_TICKS, SHORTAGE_LOOK_TICKS, EXTRA_LOOK_TICKS, YIELD_TICKS, HOURLY_MARK_TICKS, type UpkeepHands } from '../../src/upkeep.ts';
import { Board } from '../../src/board.ts';

const burn = burnOf(loadGameData());
const boilers: Pos[] = Array.from({ length: 7 }, (_, i) => ({ x: -10.5 + 3 * i, y: -56 }));
const boiler = (p: Pos, coal = 5): Hovered => ({ name: 'boiler', type: 'boiler', position: p, status: 'working', ...(coal ? { fuel: [{ name: 'coal', count: coal }] } : {}) } as Hovered);
const see = (m: Memory, h: Hovered, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick, wall: 0 });
const inserters = (m: Memory, row = boilers) => row.forEach((p) => {
  see(m, { name: 'inserter', type: 'inserter', position: { x: p.x, y: p.y + 1.5 } } as Hovered, 0);
  see(m, { name: 'transport-belt', type: 'transport-belt', position: { x: p.x, y: p.y + 2.5 } } as Hovered, 0);
});
const tmpBoard = () => new Board(memDir('near-board-'));

function agent(board: Board, name: string, home: Pos, tick: { v: number }, coal = 5, world = { coal }, partial = () => false, row = boilers) {
  const memory = new Memory();
  inserters(memory, row);
  for (const p of row) see(memory, boiler(p, coal), 0);
  const st = { looks: 0, fills: 0, tiles: 0 };
  const walk = (p: Pos) => { st.tiles += 2 * Math.round(Math.hypot(p.x - home.x, p.y - home.y)); };
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => home, carried: async () => 200,
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'no' }), changed: () => {},
    round: async (r) => {
      for (const m of partial() ? r.machines.slice(0, 3) : r.machines) { walk(m.position); see(memory, boiler(m.position, r.lookOnly ? world.coal : r.target), tick.v); }
      r.lookOnly ? st.looks++ : st.fills++;
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 200, left: 200, machines: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: 0, added: r.lookOnly ? 0 : r.target, now: r.target, status: 'working' })), unreachable: [], seconds: 1, routine: 'refuel_round', version: 4 } as RefuelResult;
    },
  };
  const up = makeUpkeep({ memory, tick: async () => tick.v, hands, burn, now: () => 0, boilerTeam: boardBoilerTeam(board, name, async () => tick.v) });
  return { up, st, memory, home, hands };
}
/** Fakes a pole over every machine, its window, and what the window lists. seen: the clicks and reads in order. */
const fed = (hands: UpkeepHands, ...made: string[]) => {
  const seen: string[] = [];
  hands.poleOver = async () => ({ name: 'small-electric-pole', position: { x: 0.5, y: 2.5 } });
  hands.powerLook = async () => { seen.push('window'); return { satisfaction: 0, output: 0, max: 0, demand: 1 }; };
  hands.powerFeeds = async (list) => { seen.push(`producers ${list.length}`); return list.map(() => ({ network: true, producers: Object.fromEntries(made.map((n) => [n, 1000])) })); };
  return seen;
};
const stand = (board: Board, name: string, p: Pos) => board.standing(name, { x: p.x, y: p.y, alive: true });

test('an agent 400 tiles off does not walk to look at a belt-fed boiler for 20 minutes', async () => {
  const board = tmpBoard(), tick = { v: 0 };
  const kit = agent(board, 'kit', { x: -230, y: 258 }, tick);
  for (let s = 10; s <= 1200; s += 10) { tick.v = s * 60; await kit.up.step(); }
  assert.deepEqual(kit.st, { looks: 0, fills: 0, tiles: 0 });
});

test('one agent alone 400 tiles off looks once nobody has for 20 minutes', async () => {
  const board = tmpBoard(), tick = { v: 0 };
  const kit = agent(board, 'kit', { x: -230, y: 258 }, tick);
  for (let s = 10; s <= 1200; s += 10) { tick.v = s * 60; await kit.up.step(); }
  assert.equal(kit.st.looks, 0);
  tick.v += 10 * 60;
  await kit.up.step();
  assert.equal(kit.st.looks, 1);
});

/** A proven belt is cut and one agent sees low power: seconds until somebody is on the way to a boiler. */
async function onTheWay(c: { agents: Record<string, Pos>; seer: string; idle?: string[]; dead?: string[]; every?: number }): Promise<number> {
  const board = tmpBoard(), tick = { v: 0 }, world = { coal: 5 };
  const team = Object.entries(c.agents).map(([name, p]) => ({ name, ...agent(board, name, p, tick, 5, world) }));
  const run = async () => {
    for (const a of team) await board.standing(a.name, { ...a.home, alive: !c.dead?.includes(a.name) });
    for (const a of team) if (!c.idle?.includes(a.name) && !c.dead?.includes(a.name)) await a.up.step();
  };
  const trips = () => team.reduce((n, a) => n + a.st.looks + a.st.fills, 0);
  await run();
  tick.v = 60 * 60; // the belt brought coal meanwhile: proven
  for (const a of team) for (const p of boilers) see(a.memory, boiler(p), tick.v);
  await run();
  world.coal = 0;
  const before = trips(), t0 = tick.v = 120 * 60;
  see(team.find((a) => a.name === c.seer)!.memory, { name: 'lab', type: 'lab', position: { x: 0, y: 0 }, status: 'low_power' } as Hovered, t0);
  for (let s = 0; s <= 600; s += c.every ?? 10) {
    tick.v = t0 + s * 60;
    await run();
    if (trips() > before) return s;
  }
  return Infinity;
}
const FAR = { x: -10, y: 244 }, NEAR = { x: -10, y: -40 };
const cases: [string, Parameters<typeof onTheWay>[0]][] = [
  ['everybody 300 tiles away', { agents: { ada: FAR, kit: { x: -310, y: -56 }, pax: { x: 300, y: -56 } }, seer: 'pax' }],
  ['the nearer teammate busy for 5 minutes', { agents: { ada: NEAR, kit: FAR }, seer: 'kit', idle: ['ada'] }],
  ['the nearer teammate busy, steps 30 s', { agents: { ada: NEAR, kit: FAR }, seer: 'kit', idle: ['ada'], every: 30 }],
  ['the nearer teammate dead', { agents: { ada: NEAR, kit: FAR }, seer: 'kit', dead: ['ada'] }],
  ['one agent alone at 400 tiles', { agents: { kit: { x: -230, y: 258 } }, seer: 'kit' }],
  ['steps 130 s apart, nearer teammate busy', { agents: { ada: NEAR, kit: FAR }, seer: 'kit', idle: ['ada'], every: 130 }],
];
for (const [name, c] of cases) {
  test(`dry plant, ${name}: somebody is on the way within 3 minutes`, async () => {
    const s = await onTheWay(c);
    if (process.env.NEAR_PRINT) console.log(name, s);
    assert.ok(s <= 180, String(s));
  });
}

test('low power one agent saw is said once and sends the nearest, who saw nothing', async () => {
  const board = tmpBoard(), tick = { v: 3 * 3600 };
  const kit = agent(board, 'kit', { x: -230, y: 258 }, tick), ada = agent(board, 'ada', NEAR, tick);
  see(kit.memory, { name: 'lab', type: 'lab', position: { x: 0, y: 0 }, status: 'no_power' } as Hovered, tick.v);
  for (let i = 0; i < 6; i++, tick.v += 600) {
    await stand(board, 'kit', kit.home); await stand(board, 'ada', ada.home);
    await kit.up.step(); await ada.up.step();
  }
  assert.ok(ada.st.looks > 0);
  assert.equal(kit.st.looks, 0);
  assert.deepEqual((await board.list('pax')).messages.filter((m) => m.text.startsWith('low-power')).map((m) => m.text), ['low-power: the lab at 0, 0 shows no power']);
});

test('low power sends the nearest agent to look, from any distance', async () => {
  const board = tmpBoard(), tick = { v: 3 * 3600 };
  const kit = agent(board, 'kit', { x: -230, y: 258 }, tick);
  see(kit.memory, { name: 'lab', type: 'lab', position: { x: 0, y: 0 }, status: 'low_power' } as Hovered, tick.v);
  const r = (await kit.up.step())!;
  assert.equal(r.line, `looked at the boilers (machines have low or no power): ${ALL_FED_LINE}`);
  assert.equal(kit.st.looks, 1);
});

test('three agents, seven belt-fed boilers, one hour: one near agent looks, each boiler about every 10 minutes', async () => {
  const board = tmpBoard(), tick = { v: 0 };
  const team = [agent(board, 'ada', { x: -10, y: -20 }, tick), agent(board, 'kit', { x: -230, y: 258 }, tick), agent(board, 'pax', { x: 120, y: 40 }, tick)];
  const names = ['ada', 'kit', 'pax'];
  for (let s = 10; s <= 3600; s += 10) {
    tick.v = s * 60;
    for (const [i, a] of team.entries()) { await stand(board, names[i]!, a.home); await a.up.step(); }
  }
  const sum = (k: 'looks' | 'fills' | 'tiles') => team.reduce((n, a) => n + a.st[k], 0);
  if (process.env.NEAR_PRINT) console.log('looks', team.map((a) => a.st.looks), 'fills', sum('fills'), 'tiles', sum('tiles'));
  assert.equal(sum('fills'), 0);
  assert.equal(team[1]!.st.looks + team[2]!.st.looks, 0, 'the far two never walk');
  assert.ok(sum('looks') <= 28 && sum('tiles') <= 2100, `${sum('looks')} ${sum('tiles')}`);
});

test('steps 130 s apart: the yield to a nearer teammate still ends', async () => {
  const board = tmpBoard(), tick = { v: 100 };
  const kit = agent(board, 'kit', { x: -10, y: 80 }, tick, 0);
  for (let i = 0; i < 2; i++, tick.v += 130 * 60) { await stand(board, 'ada', NEAR); await kit.up.step(); }
  assert.equal(kit.st.fills, 1);
});

test('a dry boiler is left to a clearly nearer teammate, and fuelled after all when nobody takes it', async () => {
  const board = tmpBoard(), tick = { v: 100 };
  const kit = agent(board, 'kit', { x: -10, y: 80 }, tick, 0);
  await stand(board, 'ada', { x: -10, y: -40 });
  await kit.up.step(); // the look of an unproven boiler is too far
  assert.deepEqual(kit.st, { looks: 0, fills: 0, tiles: 0 });
  tick.v += YIELD_TICKS - 1;
  await stand(board, 'ada', { x: -10, y: -40 });
  await kit.up.step();
  assert.equal(kit.st.fills, 0);
  tick.v += 1;
  await stand(board, 'ada', { x: -10, y: -40 });
  await kit.up.step();
  assert.equal(kit.st.fills, 1);
});

const lab = (status: string, x = 0): Hovered => ({ name: 'lab', type: 'lab', position: { x, y: 0 }, status } as Hovered);
/** An hour of three agents at 10 s steps (in turn, or all in the same moment); `sees` puts what they see into memory before each step. */
async function hour(sees: (team: ReturnType<typeof agent>[], tick: number) => void, o: { homes?: Pos[]; atOnce?: boolean; coal?: number } = {}) {
  const board = tmpBoard(), tick = { v: 0 }, world = { coal: o.coal ?? 5 };
  const homes = o.homes ?? [{ x: -10, y: -20 }, { x: -230, y: 258 }, { x: 120, y: 40 }];
  const names = ['ada', 'kit', 'pax'];
  const team = homes.map((p, i) => agent(board, names[i]!, p, tick, 5, world));
  for (let s = 10; s <= 3600; s += 10) {
    tick.v = s * 60;
    sees(team, tick.v);
    for (const [i, a] of team.entries()) await stand(board, names[i]!, a.home);
    if (o.atOnce) await Promise.all(team.map((a) => a.up.step()));
    else for (const a of team) await a.up.step();
  }
  const sum = (k: 'looks' | 'fills' | 'tiles') => team.reduce((n, a) => n + a.st[k], 0);
  const messages = (await board.list('reader')).messages;
  const got = { looks: sum('looks'), fills: sum('fills'), tiles: sum('tiles') };
  if (process.env.NEAR_PRINT) console.log(JSON.stringify(got));
  return { ...got, team, messages };
}

for (const status of ['low_power', 'no_power']) {
  for (const atOnce of [false, true]) {
    test(`lasting ${status}, fed boilers, one hour${atOnce ? ', two agents in the same second' : ''}: at most 7 looks for the team`, async () => {
      const r = await hour((team, t) => team.forEach((a) => see(a.memory, lab(status), t)), { atOnce, ...(atOnce ? { homes: [{ x: -10, y: -20 }, { x: 0, y: -20 }] } : {}) });
      assert.ok(r.looks >= 1 && r.looks <= 7, String(r.looks));
      assert.equal(r.fills, 0);
      const low = r.messages.filter((m) => m.text.startsWith('low-power'));
      assert.deepEqual([low.length, low[0]!.quiet], [1, true]);
      assert.equal(r.messages.filter((m) => m.text === ALL_FED_LINE).length, 1);
    });
  }
}

test('one machine without a pole beside working ones, one hour: no shortage, no looks beyond a healthy hour', async () => {
  const beside = { name: 'assembling-machine-1', type: 'assembling-machine', position: { x: 5, y: 0 }, status: 'working' } as Hovered;
  const healthy = await hour((team, t) => team.forEach((a) => { see(a.memory, beside, t); see(a.memory, lab('working'), t); }));
  const r = await hour((team, t) => team.forEach((a) => {
    see(a.memory, beside, t);
    see(a.memory, lab('no_power'), t);
  }));
  assert.deepEqual([r.looks, r.fills, r.tiles], [healthy.looks, healthy.fills, healthy.tiles]);
  assert.equal(r.messages.length, healthy.messages.length);
  // and from a distance, within the first 20 minutes, nobody walks at all
  const board = tmpBoard(), tick = { v: 3 * 3600 };
  const kit = agent(board, 'kit', { x: -230, y: 258 }, tick);
  see(kit.memory, beside, tick.v);
  see(kit.memory, lab('no_power'), tick.v);
  await kit.up.step();
  assert.equal(kit.st.looks, 0);
});

test('a machine no pole reaches, with nothing working beside it: no walk to the boilers, no line; on a dry network there is one', async () => {
  for (const [connected, looks] of [[false, 0], [true, 1]] as const) {
    const board = tmpBoard(), tick = { v: 3 * 3600 };
    const kit = agent(board, 'kit', { x: -10, y: -20 }, tick);
    see(kit.memory, { ...lab('no_power'), electric: { connected } } as Hovered, tick.v);
    await kit.up.step();
    assert.equal(kit.st.looks, looks);
    assert.equal((await board.list('pax')).messages.filter((m) => m.text.startsWith('low-power')).length, looks);
  }
});

test('three dark inserters beside a panel, the boilers 56 tiles off and empty: still one look and one fill', async () => {
  const board = tmpBoard(), tick = { v: 3 * 3600 };
  const kit = agent(board, 'kit', { x: -10, y: -20 }, tick, 5, { coal: 0 }); // full when last seen, empty now
  see(kit.memory, { name: 'solar-panel', type: 'solar-panel', position: { x: 16.5, y: 0.5 } } as Hovered, tick.v);
  fed(kit.hands, 'steam-engine', 'solar-panel'); // no engine was ever looked at: the network says it
  for (const x of [0.5, 2.5, -2.5]) see(kit.memory, { name: 'inserter', type: 'inserter', position: { x, y: 0.5 }, status: 'no_power', electric: { connected: true } } as Hovered, tick.v);
  await kit.up.step();
  tick.v += 10 * 60;
  await kit.up.step();
  assert.deepEqual([kit.st.looks, kit.st.fills], [1, 1]);
});

test('a dark machine beside solar panels, the only boilers 400 tiles off, sends nobody to the boilers', async () => {
  const board = tmpBoard(), tick = { v: 3 * 3600 };
  const old = boilers.map((p) => ({ x: p.x, y: p.y - 400 }));
  const kit = agent(board, 'kit', { x: -10, y: -20 }, tick, 5, { coal: 5 }, () => false, old);
  fed(kit.hands, 'solar-panel');
  see(kit.memory, { ...lab('no_power'), electric: { connected: true } } as Hovered, tick.v);
  await kit.up.step();
  assert.equal(kit.st.looks, 0);
  assert.equal((await board.list('pax')).messages.filter((m) => m.text.startsWith('low-power')).length, 0);
});

test('upkeep opens one window for the machines under a pole, then reads, and does not click again for 2 game minutes', async () => {
  const tick = { v: 3 * 3600 };
  const kit = agent(tmpBoard(), 'kit', { x: -10, y: -20 }, tick);
  const seen = fed(kit.hands, 'solar-panel');
  const dark = () => { for (const x of [0.5, 2.5]) see(kit.memory, { name: 'inserter', type: 'inserter', position: { x, y: 0.5 }, status: 'no_power', electric: { connected: true } } as Hovered, tick.v); };
  const at = async (t: number) => { tick.v = t; dark(); await kit.up.step(); return [...seen]; };
  const t0 = 3 * 3600;
  assert.deepEqual(await at(t0), ['window', 'producers 2']);
  assert.equal((await at(t0 + 60)).length, 2);
  assert.equal((await at(t0 + FEED_KEEP_TICKS)).length, 2); // still trusted at exactly 2 minutes
  assert.deepEqual((await at(t0 + FEED_KEEP_TICKS + 1)).slice(2), ['window', 'producers 2']);
});

test('upkeep reads no producers without a window or a pole in view: unknown, so the dark machine counts for the boilers', async () => {
  for (const [pole, clicks] of [[true, 1], [false, 0]] as const) {
    const board = tmpBoard(), tick = { v: 3 * 3600 };
    const kit = agent(board, 'kit', { x: -10, y: -20 }, tick);
    const seen = fed(kit.hands, 'solar-panel');
    kit.hands.powerLook = async () => { seen.push('window'); return undefined; };
    if (!pole) kit.hands.poleOver = async () => undefined;
    see(kit.memory, lab('no_power'), tick.v);
    await kit.up.step();
    tick.v += 60;
    await kit.up.step();
    assert.equal(seen.length, clicks); // no second click a moment later, and no read at all
    assert.ok(await board.shortage((b) => b.shortage?.since), 'taken as a possible shortage');
  }
});

test('a shortage ends after 5 minutes without a sighting; the next look waits 10 minutes inside one episode', async () => {
  const board = tmpBoard(), tick = { v: 3 * 3600 };
  const kit = agent(board, 'kit', { x: -10, y: -20 }, tick);
  const step = async (t: number, dark = false) => { tick.v = t; if (dark) see(kit.memory, lab('low_power'), t); await kit.up.step(); return kit.st.looks; };
  const t0 = 3 * 3600, since = async () => board.shortage((b) => b.shortage?.since);
  assert.equal(await step(t0, true), 1);
  await step(t0 + SHORTAGE_END_TICKS - 1);
  assert.equal(await since(), t0);
  await step(t0 + SHORTAGE_END_TICKS);
  assert.equal(await since(), undefined);
  const t1 = 20 * 3600;
  assert.equal(await step(t1, true), 2);
  for (let t = t1 + 3600; t < t1 + SHORTAGE_LOOK_TICKS; t += 3600) assert.equal(await step(t, true), 2);
  assert.equal(await step(t1 + SHORTAGE_LOOK_TICKS, true), 3);
});

test('a shortage look that finds boilers without fuel: they are fuelled, and nothing says all boilers have fuel', async () => {
  const board = tmpBoard(), tick = { v: 3 * 3600 };
  const kit = agent(board, 'kit', { x: -10, y: -20 }, tick, 5, { coal: 0 });
  see(kit.memory, lab('no_power'), tick.v);
  await kit.up.step();
  tick.v += 600;
  await kit.up.step();
  assert.deepEqual([kit.st.looks, kit.st.fills], [1, 1]);
  assert.equal((await board.list('pax')).messages.filter((m) => m.text === ALL_FED_LINE).length, 0);
});

for (const off of [2, -2, 120, -120]) {
  test(`a second agent ${off} ticks off does not reset the episode: one look, one line`, async () => {
    const board = tmpBoard(), a = { v: 0 }, b = { v: 0 };
    const team = [agent(board, 'ada', { x: -10, y: -20 }, a), agent(board, 'kit', { x: 0, y: -20 }, b)];
    for (let s = 0; s < 540; s += 10) {
      a.v = 3 * 3600 + s * 60; b.v = a.v + off;
      for (const [i, x] of team.entries()) { see(x.memory, lab('low_power'), [a, b][i]!.v); await x.up.step(); }
    }
    assert.equal(team[0]!.st.looks + team[1]!.st.looks, 1);
    assert.equal((await board.list('pax')).messages.filter((m) => m.text.startsWith('low-power')).length, 1);
  });
}

test('a look that saw only some boilers does not close the question: a teammate goes', async () => {
  const board = tmpBoard(), tick = { v: 3 * 3600 };
  let partial = true;
  const ada = agent(board, 'ada', NEAR, tick, 5, undefined, () => partial), kit = agent(board, 'kit', NEAR, tick);
  see(ada.memory, lab('low_power'), tick.v);
  see(kit.memory, lab('low_power'), tick.v);
  await ada.up.step();
  partial = false;
  tick.v += 600;
  await kit.up.step();
  assert.deepEqual([ada.st.looks, kit.st.looks], [1, 1]);
});

test('after all were full, a worsening allows one more look at once, at most one in 3 minutes', async () => {
  const board = tmpBoard(), tick = { v: 3 * 3600 };
  const kit = agent(board, 'kit', { x: -10, y: -20 }, tick);
  const engine = (x: number, status: string) => ({ name: 'steam-engine', type: 'generator', position: { x, y: -60 }, status } as Hovered);
  const step = async (...seen: Hovered[]) => { tick.v += 600; see(kit.memory, lab('low_power'), tick.v); for (const h of seen) see(kit.memory, h, tick.v); await kit.up.step(); return kit.st.looks; };
  assert.equal(await step(engine(0, 'working')), 1);
  assert.equal(await step(), 1);
  assert.equal(await step(engine(0, 'no_input_fluid')), 2); // turned dry
  assert.equal(await step(lab('no_power', 40)), 2); // never seen low there
  assert.equal(await step(lab('low_power', 40)), 2);
  assert.equal(await step(lab('no_power', 40)), 2); // worse, but inside 3 minutes
  tick.v += EXTRA_LOOK_TICKS;
  assert.equal(await step(), 3);
  tick.v += EXTRA_LOOK_TICKS;
  assert.equal(await step(engine(0, 'no_input_fluid')), 3); // still dry is not worse
});

test('lasting low power with engines that stay without steam, one hour: at most 7 looks', async () => {
  const r = await hour((team, t) => team.forEach((a) => {
    see(a.memory, lab('low_power'), t);
    for (let x = 0; x < Math.min(8, Math.floor(t / 7200)); x++) see(a.memory, { name: 'steam-engine', type: 'generator', position: { x, y: -60 }, status: 'no_input_fluid' } as Hovered, t);
  }));
  assert.ok(r.looks <= 7, String(r.looks));
});

test('one inserter alone without power while the last click on a pole found it good: nobody walks', async () => {
  const board = tmpBoard(), tick = { v: 3 * 3600 };
  const kit = agent(board, 'kit', { x: -230, y: 258 }, tick);
  for (let t = 3 * 3600; t <= 18 * 3600; t += 600) {
    tick.v = t;
    await board.powerSeen(1, false, [], t); // the window was read: a dead island leaves the network not short
    see(kit.memory, { name: 'inserter', type: 'inserter', position: { x: 0, y: 0 }, status: 'no_power' } as Hovered, t);
    await kit.up.step();
  }
  assert.equal(kit.st.looks, 0);
  assert.equal((await board.list('pax')).messages.filter((m) => m.text.startsWith('low-power')).length, 0);
});

test('a window that gave nothing is no sign of health: one dark inserter and dry boilers are looked at and fuelled', async () => {
  const board = tmpBoard(), tick = { v: 3 * 3600 }, world = { coal: 0 };
  const kit = agent(board, 'kit', { x: -10, y: -20 }, tick, 5, world);
  let asked = 0;
  Object.assign(kit.hands, { pole: async () => ({ name: 'small-electric-pole', position: { x: -10, y: -22 }, network: 1 }), powerLook: async () => { asked++; return undefined; } });
  see(kit.memory, { name: 'inserter', type: 'inserter', position: { x: 0, y: 0 }, status: 'no_power' } as Hovered, tick.v);
  await kit.up.step();
  assert.equal(asked, 1, 'the pole was clicked');
  assert.equal(kit.st.looks, 1, 'looked in the first step');
  tick.v += 600;
  await kit.up.step();
  assert.equal(kit.st.fills, 1, 'fuelled in the next');
});

test('the hourly look: two agents at opposite ends of a long row, one walk; after 2 minutes the other may go', async () => {
  const board = tmpBoard(), tick = { v: 0 };
  const row: Pos[] = Array.from({ length: 10 }, (_, i) => ({ x: 6 * i + 0.5, y: -56 }));
  const west = agent(board, 'ada', { x: -120, y: -56 }, tick, 5, undefined, undefined, row);
  const east = agent(board, 'kit', { x: 174, y: -56 }, tick, 5, undefined, undefined, row);
  for (const t of [0, 660 * 60]) for (const p of row) await board.boilerLook(p, 5, t); // proven: fed 11 minutes apart
  const start = (660 + 3601) * 60;
  const run = async (from: number, to: number) => {
    for (tick.v = from; tick.v <= to; tick.v += 600) for (const a of [west, east]) await a.up.step();
  };
  const claim = board.claimArea.bind(board);
  let claims = 0;
  board.claimArea = ((...a: Parameters<Board['claimArea']>) => { claims++; return claim(...a); }) as Board['claimArea'];
  await run(start, start + HOURLY_MARK_TICKS - 600);
  assert.deepEqual([west.st.looks, east.st.looks], [1, 0]);
  assert.equal(claims, 1, 'skipped looks claim nothing');
  tick.v = start + HOURLY_MARK_TICKS - 1;
  await east.up.step();
  assert.equal(east.st.looks, 0, 'one tick short');
  tick.v = start + HOURLY_MARK_TICKS;
  await east.up.step();
  assert.equal(east.st.looks, 1, 'the far end is still unseen');
});

test('a real outage is noticed at once: several machines dark beside a good pole, or one inserter beside a short one; empty boilers are fuelled', async () => {
  for (const [short, dark] of [[false, 3], [true, 1]] as const) {
    const board = tmpBoard(), tick = { v: 3 * 3600 }, world = { coal: 0 };
    const kit = agent(board, 'kit', { x: -10, y: -20 }, tick, 5, world);
    await board.powerDue(1, tick.v);
    if (short) await board.shortage((box) => { box.power!['1']!.out = true; });
    for (let i = 0; i < dark; i++) see(kit.memory, { name: 'inserter', type: 'inserter', position: { x: 3 * i, y: 0 }, status: 'no_power' } as Hovered, tick.v);
    await kit.up.step();
    assert.equal(kit.st.looks, 1, 'looked in the first step');
    tick.v += 600;
    await kit.up.step();
    assert.equal(kit.st.fills, 1, 'fuelled in the next');
  }
});

test('a boiler on solid fuel is not dry: one item counts as three coal, and between two items it still works', async () => {
  for (const [fuel, status, fills] of [[[{ name: 'solid-fuel', count: 1 }], 'working', 0], [[], 'working', 0], [[], 'no_fuel', 1]] as const) {
    const board = tmpBoard(), tick = { v: 600 };
    const kit = agent(board, 'kit', { x: -10, y: -40 }, tick);
    for (const p of boilers) {
      see(kit.memory, { name: 'burner-inserter', type: 'inserter', position: { x: p.x, y: p.y + 1.5 }, filter: { mode: 'whitelist', items: ['solid-fuel'] } } as Hovered, tick.v);
      see(kit.memory, { name: 'transport-belt', type: 'transport-belt', position: { x: p.x, y: p.y + 2.5 } } as Hovered, tick.v);
      see(kit.memory, { ...boiler(p, 0), status, ...(fuel.length ? { fuel: [...fuel] } : {}) }, tick.v);
    }
    await kit.up.step();
    assert.equal(kit.st.fills, fills, `${status} ${fuel.length}`);
  }
});
