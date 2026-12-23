// Unit: coded duties do not drag an agent across the map (belt-fed boiler looks, the nearest agent fills a boiler), and a trip leaves a line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import { burnOf, type RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { makeUpkeep, boardBoilerTeam, YIELD_TICKS, type UpkeepHands } from '../../src/upkeep.ts';
import { Board } from '../../src/board.ts';

const burn = burnOf(loadGameData());
const boilers: Pos[] = Array.from({ length: 7 }, (_, i) => ({ x: -10.5 + 3 * i, y: -56 }));
const boiler = (p: Pos, coal = 5): Hovered => ({ name: 'boiler', type: 'boiler', position: p, status: 'working', ...(coal ? { fuel: [{ name: 'coal', count: coal }] } : {}) } as Hovered);
const see = (m: Memory, h: Hovered, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick, wall: 0 });
const inserters = (m: Memory) => boilers.forEach((p) => {
  see(m, { name: 'inserter', type: 'inserter', position: { x: p.x, y: p.y + 1.5 } } as Hovered, 0);
  see(m, { name: 'transport-belt', type: 'transport-belt', position: { x: p.x, y: p.y + 2.5 } } as Hovered, 0);
});
const tmpBoard = () => new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'near-board-')));

function agent(board: Board, name: string, home: Pos, tick: { v: number }, coal = 5, world = { coal }) {
  const memory = new Memory();
  inserters(memory);
  for (const p of boilers) see(memory, boiler(p, coal), 0);
  const st = { looks: 0, fills: 0, tiles: 0 };
  const walk = (p: Pos) => { st.tiles += 2 * Math.round(Math.hypot(p.x - home.x, p.y - home.y)); };
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => home, carried: async () => 200,
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'no' }), changed: () => {},
    round: async (r) => {
      for (const m of r.machines) { walk(m.position); see(memory, boiler(m.position, r.lookOnly ? world.coal : r.target), tick.v); }
      r.lookOnly ? st.looks++ : st.fills++;
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 200, left: 200, machines: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: 0, added: r.lookOnly ? 0 : r.target, now: r.target, status: 'working' })), unreachable: [], seconds: 1, routine: 'refuel_round', version: 4 } as RefuelResult;
    },
  };
  const up = makeUpkeep({ memory, tick: async () => tick.v, hands, burn, now: () => 0, boilerTeam: boardBoilerTeam(board, name, async () => tick.v) });
  return { up, st, memory, home };
}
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
  assert.match(r.line, /^looked at the belt-fed boiler at .*, \d+ tiles away \(machines have low or no power\): it holds 5 coal$/);
  assert.equal(r.quiet, true);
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
  assert.ok(sum('looks') <= 7 * 7, String(sum('looks')));
});

test('steps 130 s apart: the yield to a nearer teammate still ends', async () => {
  const board = tmpBoard(), tick = { v: 100 };
  const kit = agent(board, 'kit', { x: -230, y: 258 }, tick, 0);
  for (let i = 0; i < 2; i++, tick.v += 130 * 60) { await stand(board, 'ada', NEAR); await kit.up.step(); }
  assert.equal(kit.st.fills, 1);
});

test('a dry boiler is left to a clearly nearer teammate, and fuelled after all when nobody takes it', async () => {
  const board = tmpBoard(), tick = { v: 100 };
  const kit = agent(board, 'kit', { x: -230, y: 258 }, tick, 0);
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
