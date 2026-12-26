import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beltDuty, stow, CLEARS, SAY_MS, GAP_TICKS, SKIP_TICKS, type BeltHands, type StowHands } from '../../src/belt-duty.ts';
import { Team } from '../../src/team.ts';
import { Board } from '../../src/board.ts';
import type { End } from '../../../rig/src/belt-junk.ts';

const jam: End = { tail: [{ x: 0.5, y: -58, items: ['iron-ore'], lanes: [['iron-ore'], []] }, { x: 1.5, y: -58, items: ['coal'], lanes: [['coal'], []] }], takers: [{ name: 'boiler', x: 0, y: -56, takes: ['coal'], waiting: true }], sources: [{ name: 'inserter', x: 9, y: -58, from: 'wooden-chest', items: ['iron-ore'] }] };

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'belt-duty-'));
  const board = new Board(dir);
  let tick = 0;
  const cleared: unknown[] = [];
  const hands: BeltHands = {
    ends: async () => [jam],
    self: async () => ({ position: { x: 0, y: 0 }, opened: 'none', cursor: null }),
    combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never,
    walkTo: async () => ({ ok: true }),
    clear: async (a, z) => { cleared.push([a, z]); return { ok: true } as never; },
  };
  const duty = beltDuty({ agent: 'bj1', hands, board, tick: async () => tick, trouble: () => false, clears: true });
  return { dir, board, hands, duty, cleared, pass: (t: number) => { tick += t; } };
}

test('clears the jam and says so on the board; a second clog becomes one team job, not another clearing', async () => {
  const r = rig();
  const first = await r.duty();
  assert.equal(first!.ran, true);
  assert.equal(r.cleared.length, 1);
  const msgs = (await r.board.list('bj2')).messages.map((m) => m.text);
  assert.deepEqual(msgs, ['Belt unblocked at 0.5, -58: took iron-ore off (boiler was waiting); it comes from the inserter at 9, -58 (from wooden-chest).']);
  assert.equal(await r.duty(), undefined, 'not again before the gap');
  r.pass(GAP_TICKS);
  const second = await r.duty();
  assert.match(second!.line, /Stop the source of iron-ore .*ends at 0.5, -58: .*inserter at 9, -58/);
  assert.equal(r.cleared.length, 1);
  assert.equal((await r.board.allTasks('bj1')).filter((t) => t.state === 'open').length, 1);
  fs.rmSync(r.dir, { recursive: true, force: true });
});

test('clearing is off: one quiet line per place in 30 minutes, also after a restart; nothing is walked to or lifted', async () => {
  assert.equal(CLEARS, false);
  const r = rig();
  let walked = 0, at = Date.now();
  r.hands.walkTo = async () => { walked++; return { ok: true }; };
  let tick = 0;
  const duty = () => beltDuty({ agent: 'bj1', hands: r.hands, board: r.board, tick: async () => (tick += GAP_TICKS), trouble: () => false, now: () => at });
  const a = duty();
  assert.equal(await a(), undefined);
  await a();
  await duty()(); // restarted
  const msgs = () => r.board.events('message');
  assert.deepEqual(msgs().map((m) => m.text), ['Belt blocked at 0.5, -58: iron-ore stands there, boiler waits; likely from the inserter at 9, -58 (from wooden-chest).']);
  assert.equal((await r.board.list('bj2')).messages[0]!.quiet, true);
  at = msgs()[0]!.at + SAY_MS - 1;
  await duty()();
  assert.equal(msgs().length, 1);
  at += 1;
  await duty()();
  assert.equal(msgs().length, 2);
  assert.equal(walked, 0);
  assert.equal(r.cleared.length, 0);
  fs.rmSync(r.dir, { recursive: true, force: true });
});

test('a jam more than 100 tiles off is left, without a claim', async () => {
  const r = rig();
  r.hands.self = async () => ({ position: { x: 101, y: -58 }, opened: 'none', cursor: null });
  assert.equal(await r.duty(), undefined);
  assert.equal((await r.board.claimFuel('bj2', ['belt-junk'], 1000)).length, 1);
  r.pass(GAP_TICKS);
  r.hands.self = async () => ({ position: { x: 100.5, y: -58 }, opened: 'none', cursor: null });
  assert.equal(await r.duty(), undefined, 'bj2 holds the claim now');
  assert.equal(r.cleared.length, 0);
  fs.rmSync(r.dir, { recursive: true, force: true });
});

test('a jam that cannot be cleared goes on the board once, quietly', async () => {
  const r = rig();
  r.hands.clear = async () => ({ ok: false, reason: 'no room' }) as never;
  await r.duty();
  r.pass(SKIP_TICKS);
  await r.duty();
  const msgs = (await r.board.list('bj2')).messages;
  assert.deepEqual(msgs.map((m) => [m.text, m.quiet]), [['Belt blocked at 0.5, -58: could not take iron-ore off: no room.', true]]);
  fs.rmSync(r.dir, { recursive: true, force: true });
});

test('the board line is no news to a teammate', async () => {
  const r = rig();
  const team = new Team({ board: r.board, agent: 'bj2', charter: { goals: [], text: '' } } as never);
  const before = await team.changeSig();
  await r.duty();
  assert.equal(await team.changeSig(), before);
  await r.board.message('bj1', 'all', 'hello');
  assert.notEqual(await team.changeSig(), before);
  fs.rmSync(r.dir, { recursive: true, force: true });
});

test('what came off is stowed, away from the source', async () => {
  const r = rig();
  r.hands.clear = async () => ({ ok: true, gained: { 'iron-ore': 7 } }) as never;
  const asked: unknown[] = [];
  r.hands.stow = async (items, avoid) => { asked.push([items, avoid.length]); return 'put 7 iron-ore into the chest at 1, 2'; };
  assert.match((await r.duty())!.line, /Then put 7 iron-ore into the chest at 1, 2\.$/);
  assert.deepEqual(asked, [[{ 'iron-ore': 7 }, 1]]);
  fs.rmSync(r.dir, { recursive: true, force: true });
});

test('stow: only a chest that holds the item, never an empty one, one at the source or a teammate\'s', async () => {
  const chest = (x: number) => ({ name: 'wooden-chest', position: { x, y: 0 } });
  const holds: Record<number, string[]> = { 1: ['coal'], 5: [], 9: ['iron-ore'], 20: ['iron-ore'] };
  const put: [number, string][] = [];
  const h = {
    nearby: async () => [1, 5, 9, 20].map(chest),
    looks: { at: async (c: { position: { x: number } }) => ({ ok: true, value: { contents: holds[c.position.x]!.map((name) => ({ name, count: 1 })) } }) },
    walkTo: async () => ({ ok: true }),
    stashInto: async (c: { position: { x: number } }, item: string, n: number) => { put.push([c.position.x, item]); return { ok: true, moved: n }; },
  } as unknown as StowHands;
  await stow(h, { 'iron-ore': 7 }, [{ x: 20, y: 0 }]);
  await stow(h, { 'steel-plate': 1, 'stone': 2 }, []);
  assert.deepEqual(put, [[9, 'iron-ore']]);
  assert.equal(await stow(h, { 'iron-ore': 7 }, [{ x: 20, y: 0 }], async (p) => p.x !== 9), 'kept in the bag');
  assert.equal(put.length, 1);
});

test('one holder: a teammate with the claim keeps the others off', async () => {
  const r = rig();
  await r.board.claimFuel('bj2', ['belt-junk'], 60_000);
  assert.equal(await r.duty(), undefined);
  assert.equal(r.cleared.length, 0);
  fs.rmSync(r.dir, { recursive: true, force: true });
});

test('clearing on, a lane packed over 13 tiles: a team task for the drain, once, and nothing is lifted', async () => {
  const r = rig(), ore = ['iron-ore'];
  r.hands.ends = async () => [{ ...jam, dead: true, whole: true, tail: Array.from({ length: 13 }, (_, k) => ({ x: 0.5 + k, y: -58, items: ore, lanes: [ore, []] })),
    takers: [{ name: 'boiler', x: 0, y: -56, takes: ['coal'], lacks: ['coal'], only: true, on: 0, waiting: true }] }];
  assert.match((await r.duty())!.line, /Cure the jam on the belt that ends at 0.5, -58: boiler waits\. Clearing does not last.*filter for iron-ore and a chest at the end of the belt, and a filter on what lets it in: the inserter at 9, -58/);
  r.pass(SKIP_TICKS);
  await r.duty();
  assert.equal(r.cleared.length, 0);
  assert.equal((await r.board.allTasks('bj1')).filter((t) => t.state === 'open').length, 1);
  fs.rmSync(r.dir, { recursive: true, force: true });
});

test('a repeated jam of foreign and shared items: the team task says to stop only what brings the foreign one', async () => {
  const r = rig();
  // a line not known whole is judged as a dead end: the ore and what the machine further up takes stand there together
  const mixed: End = { dead: true, whole: false, tail: [{ x: 0.5, y: -58, items: ['iron-ore', 'pipe'], lanes: [['iron-ore', 'pipe'], []] }, { x: 1.5, y: -58, items: ['iron-ore'], lanes: [['iron-ore'], []] }, { x: 2.5, y: -58, items: ['coal'], lanes: [['coal'], []] }],
    takers: [{ name: 'boiler', x: 0, y: -56, takes: ['coal'], waiting: true, on: 1 }, { name: 'assembling-machine-2', x: 5, y: -56, takes: ['pipe'], waiting: false }], sources: jam.sources };
  r.hands.ends = async () => [mixed];
  await r.duty();
  r.pass(GAP_TICKS);
  assert.match((await r.duty())!.line, /Stop the source of iron-ore on the belt/);
  fs.rmSync(r.dir, { recursive: true, force: true });
});
