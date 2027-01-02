// A broken belt, pipe or pole is mended at once by one agent, whatever ordinary order it has: who is called and when, what the coded
// call does, what the model and the chat hear. The first test replays 2026-12-23, 20:21 (places and times from the board and the traces).
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { noteMobs } from '../../../rig/src/refuge.ts';
import { Board, ORDER_HELD_MS, REPORT_KEEP_MS, type LossBook } from '../../src/board.ts';
import { goClear, TeamNests, useNests } from '../../src/losses-nests.ts';
import { claimGroup, QUIET_MS, type Crew, type Loss } from '../../src/losses.ts';
import { ROBOT_WAIT_MS } from '../../src/robots-wait.ts';
import { calls, say, ScriptedModel } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { fakeHands } from './helpers.ts';
import { callTool } from '../../src/loop.ts';
import { createTracer } from '../../src/trace.ts';
import { LEASH_TILES, nestBar, Trips } from '../../src/trips.ts';
import { ToolRegistry, type Tool } from '../../src/tools.ts';
import { callFor, KEEP_NEAR_MS, KEEP_NEAR_TILES, NO_WAY_MS, CLOSED_TILES, CUTS_MAX, CUTS_MS, WALK_TEXTS, CALL_QUIET_MS, CALL_RESTS_MS, chestFor, CALLS_MAX, CALLS_MS, LEFT_SAY_MS, PRESS_MS, lineAlarm, SURVEY_MS, FETCH_TILES, LAUNCH_NEXT_MS, lineMender, ON_WAY_TILES, UNCUT, NEXT_AGENT_MS, NEARER_TILES, CALLS_ON_MAX, overdueLine, STANDS_MS, TURRETS_HOLD, type LineMenderOptions } from '../../src/losses-line.ts';

const KIND: Record<string, string> = { 'gun-turret': 'ammo-turret', 'small-electric-pole': 'electric-pole', pumpjack: 'mining-drill', 'stone-wall': 'wall' };
const lost = (name: string, x: number, y: number, at: number, more: Partial<Loss> = {}): Loss => ({ name, kind: KIND[name] ?? name, x, y, tick: 1, at, direction: 0, near: true, ...more });
type Pos = { x: number; y: number };

function setup(t0 = 10_000_000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-')), clock = { t: t0 };
  const board = new Board(dir, { now: () => clock.t });
  return {
    dir, board, clock,
    lose: (...l: Loss[]) => board.losses('lead', (b) => { b.list.push(...l); }),
    stand: (agent: string, p: Pos, more: { alive?: boolean; fighting?: boolean; busy?: boolean } = {}) => board.standing(agent, { ...p, alive: true, ...more }),
    call: (agent: string) => board.losses(agent, (b) => callFor(b, agent)?.map((l) => l.name)),
    open: () => board.losses('lead', (b) => b.list.filter((l) => !l.done)),
    end: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/** Hands with a bag; craft makes what `plates` allows. */
function hands(at: Pos, bag: Record<string, number>, canCraft = true) {
  const did: string[] = [], me = { ...at };
  const h = {
    did, me,
    self: async () => ({ position: { ...me }, crafting: [], tick: 10_000 }),
    walkTo: async (p: Pos) => { did.push(`walk ${p.x},${p.y}`); me.x = p.x; me.y = p.y; return { ok: true, position: p }; },
    craft: async (name: string, n: number) => { did.push(`craft ${n} ${name}`); return canCraft ? { ok: true } : { ok: false, reason: 'missing 1 iron plate' }; },
    nearby: async () => [],
    takeFrom: async (e: { position: Pos }, item: string, q: { count: number }) => { did.push(`take ${q.count} ${item} at ${e.position.x},${e.position.y}`); bag[item] = (bag[item] ?? 0) + q.count; return { ok: true, taken: { [item]: q.count } }; },
    looks: { memory: new Memory(), combat: async () => ({ tick: 0, enemies: [], alerts: [] }), inventory: async () => ({ ok: true, value: Object.entries(bag).map(([name, count]) => ({ name, count })) }), changed: () => {}, at: async () => ({ ok: true }) },
  };
  return h;
}
const builder = (did: string[]) => (async (_h: unknown, o: { entities: { name: string; x: number; y: number }[] }) => {
  did.push(...o.entities.map((e) => `build ${e.name}`));
  return { ok: true, placed: o.entities.map((e, index) => ({ index, name: e.name })), already: [], rotated: [], missing: {}, failed: [] };
}) as never;

function mender(s: ReturnType<typeof setup>, agent: string, h: ReturnType<typeof hands>, more: Partial<LineMenderOptions> = {}) {
  const said: string[] = [];
  const m = lineMender({ board: s.board, agent, hands: h as never, say: async (t) => { said.push(t); }, build: builder(h.did), ...more });
  return { said, m, turn: async () => { await s.board.losses(agent, (b) => m.judge(b)); return m.step(); } };
}

const at = (mmss: string) => { const [m, s] = mmss.split(':').map(Number) as [number, number]; return 10_000_000 + (m * 60 + s) * 1000; };

test('20:21 replayed: the belts of the copper ore go to mira as she passes, the crude pipe calls nobody from past what a coded walk goes, turrets wait', async () => {
  const s = setup(at('21:01'));
  const turrets = [124, 126, 128].map((y) => ({ x: -145, y, ammo: 10, tick: 1, at: s.clock.t }));
  const setTurrets = () => s.board.losses('lead', (b) => { b.turrets.push(...turrets); });
  await setTurrets();
  await s.lose(lost('gun-turret', -142, 116, at('21:01')), lost('transport-belt', -139.5, 115.5, at('21:01')), lost('transport-belt', -139.5, 114.5, at('21:01')));
  assert.ok((await s.board.postHuman('human:lead', 'mira', ['Your area is the west mines. Answer alarms only there.'])).ok);
  assert.ok((await s.board.postHuman('human:lead', 'juno', ['Three jobs for the ship.'])).ok);
  const log: string[] = [];
  const everybody = async () => {
    // walking from -264,94 to -26,110 since 21:04, about 10 tiles a second (reckoned from the start and the end of the walk)
    await s.stand('mira', { x: Math.min(-26, -264 + Math.max(0, s.clock.t - at('21:04')) / 100), y: 104 });
    await s.stand('juno', { x: -66, y: 133 });
    await s.stand('kit', { x: -45, y: 152 });
    await s.stand('otto', { x: -17, y: 104 }, { alive: s.clock.t >= at('21:21') });
  };
  for (; s.clock.t <= at('22:10'); s.clock.t += 1000) {
    if (s.clock.t === at('21:20')) await s.lose(lost('pipe', -281.5, 239.5, s.clock.t));
    if (s.clock.t === at('21:31')) await s.lose(lost('pipe', -283.5, 240.5, s.clock.t), lost('pipe', -282.5, 239.5, s.clock.t), lost('pipe', -283.5, 239.5, s.clock.t));
    if (s.clock.t === at('21:35')) await s.lose(lost('pipe-to-ground', -284.5, 240.5, s.clock.t, { direction: 4 }));
    await everybody();
    for (const a of ['juno', 'kit', 'mira', 'otto']) {
      const g = await s.call(a);
      if (!g) continue;
      log.push(`${new Date(s.clock.t - 10_000_000).toISOString().slice(14, 19)} ${a}: ${g.join(', ')}`);
      // mended half a minute later; here at once, so that the next call shows
      await s.board.losses(a, (b) => { for (const l of b.list) if (l.by === a && l.call) { l.done = true; delete l.by; } });
    }
  }
  assert.deepEqual(log, ['21:16 mira: transport-belt, transport-belt']);
  // juno, the nearest of the others, stands over 200 tiles off: its walk would be refused at once
  assert.equal((await s.open()).filter((l) => l.name === 'gun-turret' || l.name.startsWith('pipe')).length, 6);
  s.end();
});

test('lines go before turrets and walls in the rebuild job too: belts, pipes and poles, then drills, then inserters', async () => {
  const s = setup(), now = s.clock.t, old = now - 60 * 60_000 + 1000;
  await s.lose(...['gun-turret', 'inserter', 'pumpjack', 'pipe', 'stone-wall'].map((name, i) => lost(name, 10 + i * 30, 1, old)), lost('gun-turret', 13, 1, old));
  const order: string[] = [];
  for (let i = 0; i < 5; i++) await s.board.losses('kit', (b) => { const g = claimGroup(b, 'kit', { x: 0, y: 0 })!; order.push(g[0]!.name); for (const l of g) { l.done = true; delete l.by; } });
  assert.deepEqual(order, ['pipe', 'pumpjack', 'inserter', 'gun-turret', 'stone-wall']);
  assert.ok(QUIET_MS > CALL_QUIET_MS);
  s.end();
});

test('nobody is called while the attack goes on; at 15 s of quiet, or with three loaded turrets holding, one is', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(lost('pipe', 0.5, 0.5, t0));
  const step = async (ms: number) => { s.clock.t = t0 + ms; await s.stand('kit', { x: 50, y: 0 }); return s.call('kit'); };
  assert.equal(await step(CALL_QUIET_MS - 1), undefined);
  await s.board.losses('kit', (b) => { b.hot.push({ x: 10, y: 0, at: t0 + 10_000 }); });
  assert.equal(await step(CALL_QUIET_MS), undefined, 'a hit 10 s in');
  const notes = Array.from({ length: TURRETS_HOLD }, (_, i) => ({ x: 5 + i * 2, y: 5, ammo: 5, tick: 1, at: t0 }));
  const with3 = (list: unknown[]) => s.board.losses('kit', (b) => callFor({ ...b, list: structuredClone(b.list), turrets: list as never } as LossBook & Crew, 'kit')?.length);
  assert.equal(await with3(notes.slice(1)), undefined, 'two turrets do not hold');
  assert.equal(await with3(notes), 1);
  assert.equal(await step(10_000 + CALL_QUIET_MS - 1), undefined);
  assert.deepEqual(await step(10_000 + CALL_QUIET_MS), ['pipe']);
  s.end();
});

test('one agent goes: the nearest that is not fighting, dead or under an urgent order; the next one only when it takes no notice', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(lost('small-electric-pole', 0.5, 0.5, t0 - CALL_QUIET_MS));
  assert.ok((await s.board.postHuman('human:lead', 'mira', ['URGENT, look at the reactor at 900,900.'])).ok);
  await s.stand('kit', { x: 90, y: 0 });
  await s.stand('zoe', { x: 120, y: 0 });
  const sent = await poleAndOrder('URGENT, put the pole back at 0.5, 0.5.', { kit: 90, zoe: 120 });
  assert.equal(await sent.call('zoe'), undefined, 'kit is sent to this very pole');
  sent.end();
  await s.stand('mira', { x: 200, y: 0 });
  await s.stand('juno', { x: 85, y: 0 }, { fighting: true });
  await s.stand('otto', { x: 12, y: 0 }, { alive: false });
  await s.stand('kit', { x: 90, y: 0 });
  for (const a of ['mira', 'juno', 'otto', 'zoe']) assert.equal(await s.call(a), undefined, a);
  s.clock.t = t0 + NEXT_AGENT_MS - 1;
  await s.stand('juno', { x: 85, y: 0 }, { fighting: true });
  assert.equal(await s.call('zoe'), undefined, 'kit still has its time');
  s.clock.t = t0 + NEXT_AGENT_MS;
  await s.stand('juno', { x: 85, y: 0 }, { fighting: true });
  assert.deepEqual(await s.call('zoe'), ['small-electric-pole']);
  assert.equal(await s.call('kit'), undefined, 'zoe has it');
  // held up on the way: the call is free again
  await s.stand('zoe', { x: 100, y: 0 }, { fighting: true });
  assert.equal(await s.call('zoe'), undefined);
  assert.deepEqual(await s.call('kit'), ['small-electric-pole']);
  s.end();
});

test('the call crafts, walks and builds the line only, and the model hears one line', async () => {
  const s = setup();
  await s.lose(lost('transport-belt', 100.5, 0.5, 0), lost('transport-belt', 100.5, 1.5, 0), lost('gun-turret', 103, 1, 0));
  await s.board.losses('lead', (b) => { for (const l of b.list) l.at = b.now - CALL_QUIET_MS; });
  await s.stand('kit', { x: 0, y: 0 });
  const h = hands({ x: 0, y: 0 }, {}), k = mender(s, 'kit', h);
  assert.equal(await k.turn(), 'Biters had broken 2 transport-belt round 101, 1, and what hangs on it stood still. You were called as the nearest and have just mended it, without a call of yours. Your order or goal goes on where you left it.');
  assert.deepEqual(h.did, ['craft 1 transport-belt', 'walk 100.5,0.5', 'build transport-belt', 'build transport-belt']);
  assert.deepEqual((await s.open()).map((l) => [l.name, l.by]), [['gun-turret', undefined]]);
  assert.equal(await k.turn(), undefined);
  assert.equal(k.m.called(), false);
  s.end();
});

test('without the parts nobody walks: what is missing and the nearest chest are named, the next agent is asked, and the calls are capped', async () => {
  const s = setup();
  await s.lose(lost('pipe', 100.5, 0.5, 0));
  await s.board.losses('lead', (b) => { b.list[0]!.at = b.now - CALL_QUIET_MS; });
  await s.board.chests('lead', () => [{ name: 'iron-chest', x: -80.5, y: 0.5, items: { pipe: 40 }, tick: 9000 }, { name: 'iron-chest', x: 300.5, y: 0.5, items: { pipe: 900 }, tick: 9000 }]);
  const h = hands({ x: 0, y: 0 }, {}, false), k = mender(s, 'kit', h, { now: () => s.clock.t });
  await s.stand('kit', { x: 0, y: 0 });
  await s.stand('mira', { x: -30, y: 0 });
  const line = await k.turn();
  assert.match(line!, /still open: 1 pipe round 101, 1 \(the parts are missing; missing 1 pipe: missing 1 iron plate; nearest: 40 pipe in the iron-chest at -80\.5, 0\.5/);
  assert.match(line!, /call rebuild_losses with x 101, y 1, radius \d+; it takes a minute\. Then your order or goal goes on\.$/);
  assert.deepEqual(h.did, ['craft 1 pipe']);
  s.clock.t += CALL_RESTS_MS[0]!;
  await s.stand('kit', { x: 0, y: 0 });
  await s.stand('mira', { x: -30, y: 0 });
  assert.equal(await s.call('kit'), undefined, 'it failed: mira is asked first');
  assert.deepEqual(await s.call('mira'), ['pipe']);
  await s.board.losses('mira', (b) => { for (const l of b.list) { delete l.by; delete l.call; } });
  let calls = 1;
  for (let i = 0; i < 400; i++) { // over an hour of the same: the loss leaves the list after one
    s.clock.t += 5000;
    await s.stand('kit', { x: 0, y: 0 });
    if ((await k.turn())?.includes('You were called')) calls++; // the other lines name a place left to the rebuild job
  }
  assert.equal(calls, CALL_RESTS_MS.length + 1);
  s.end();
});

test('parts that can neither be carried nor crafted come from the nearest chest within reach or on the way', async () => {
  const s = setup();
  await s.lose(lost('pipe', 100.5, 0.5, 0), lost('pipe', 101.5, 0.5, 0), lost('transport-belt', 100.5, 1.5, 0));
  await s.board.losses('lead', (b) => { for (const l of b.list) l.at = b.now - CALL_QUIET_MS; });
  const chest = (x: number, items: Record<string, number>, more = {}) => ({ name: 'iron-chest', x, y: 0.5, items, tick: 9000, ...more });
  // one that feeds a machine, one with too few, then the one that holds them
  await s.board.chests('lead', () => [chest(5.5, { pipe: 40 }, { feeds: true }), chest(10.5, { pipe: 1 }), chest(-30.5, { pipe: 40 })]);
  await s.stand('kit', { x: 0, y: 0 });
  const h = hands({ x: 0, y: 0 }, { 'transport-belt': 1 }, false), k = mender(s, 'kit', h);
  assert.match((await k.turn())!, /have just mended it/);
  assert.deepEqual(h.did, ['craft 2 pipe', 'walk -30.5,0.5', 'take 2 pipe at -30.5,0.5', 'walk 100.5,0.5', 'build pipe', 'build pipe', 'build transport-belt']);
  const at = (x: number, y = 0) => ({ name: 'iron-chest', x, y, items: { pipe: 5 }, tick: 0 }), me = { x: 0, y: 0 };
  const found = (c: ReturnType<typeof at>, to: Pos, n = 5) => !!chestFor([c], 'pipe', n, me, to, 0);
  assert.equal(found(at(-FETCH_TILES), { x: 100, y: 0 }), true);
  assert.equal(found(at(-FETCH_TILES - 0.1), { x: 100, y: 0 }), false);
  assert.equal(found(at(-FETCH_TILES), { x: 100, y: 0 }, 6), false);
  assert.equal(found(at(200), { x: 200 - ON_WAY_TILES / 2, y: 0 }), true, 'on the way');
  assert.equal(found(at(200), { x: 200 - ON_WAY_TILES / 2 - 0.1, y: 0 }), false);
  s.end();
});

test('a place under attack: nobody sets off and nobody builds, the call is given back and comes again when it is quiet', async () => {
  const s = setup();
  await s.lose(lost('pipe', 100.5, 0.5, s.clock.t - CALL_QUIET_MS));
  const h = hands({ x: 0, y: 0 }, { pipe: 5 }), k = mender(s, 'kit', h);
  const biters = { tick: 0, enemies: [{ name: 'small-biter', kind: 'unit', count: 20, distance: 14, nearest: { x: 114, y: 0 } }], alerts: [] };
  const calm = await h.looks.combat();
  let combat: unknown = biters;
  h.looks.combat = async () => combat as typeof calm;
  await s.stand('kit', { x: 0, y: 0 });
  assert.match((await k.turn())!, /You were called to mend it, but the place is still under attack: 20 small-biter at 114, 0\. Nothing was built and the call was given back/);
  assert.deepEqual(h.did, [], 'not even set off');
  assert.deepEqual((await s.open()).map((l) => [l.by, l.calls, l.callFailed, l.callHot]), [[undefined, undefined, undefined, 1]]);
  // quiet when it sets off, biters when it is there (its walk is over before the watch looks again)
  s.clock.t += CALL_RESTS_MS[0]!;
  combat = calm;
  const walk = h.walkTo;
  h.walkTo = async (p) => { const r = await walk(p); combat = biters; return r; };
  await s.stand('kit', { x: 0, y: 0 });
  assert.match((await k.turn())!, /still under attack/);
  assert.deepEqual(h.did, ['walk 100.5,0.5']);
  assert.equal((await s.open())[0]!.callHot, 2);
  // seen on the way: the walk ends
  s.clock.t += CALL_RESTS_MS[1]!;
  combat = calm; h.me.x = 0; h.did.length = 0;
  let released = () => {}, fought = 0;
  h.walkTo = async () => { combat = biters; await new Promise<void>((r) => { released = r; }); return { ok: false, reason: 'released' } as never; };
  Object.assign(h, { releaseAll: async () => { released(); } });
  const k2 = mender(s, 'kit', h, { stop: async () => undefined, defend: async () => { fought++; } });
  await s.stand('kit', { x: 0, y: 0 });
  assert.match((await k2.turn())!, /still under attack/);
  assert.deepEqual([h.did, fought], [[], 1]);
  // quiet: it comes again, not before the rest is over
  h.walkTo = walk; combat = calm;
  s.clock.t += CALL_RESTS_MS[2]! - 1;
  await s.stand('kit', { x: 0, y: 0 });
  assert.equal(await k.turn(), undefined);
  s.clock.t += 1;
  assert.match((await k.turn())!, /have just mended it/);
  s.end();
});

test('a read during the call does not cut the tool after it', async () => {
  const s = setup();
  await s.lose(lost('pipe', 100.5, 0.5, s.clock.t - CALL_QUIET_MS));
  await s.stand('kit', { x: 0, y: 0 });
  const h = hands({ x: 0, y: 0 }, { pipe: 5 }), k = mender(s, 'kit', h), walk = h.walkTo;
  let during: boolean | undefined;
  h.walkTo = async (p) => { await s.board.losses('kit', (b) => k.m.judge(b)); during = k.m.called(); return walk(p); };
  assert.match((await k.turn())!, /have just mended it/);
  assert.equal(during, true);
  assert.equal(k.m.called(), false);
  s.end();
});

test('nobody is called out of a launch or a platform job, nor between the dry run and the launch: another agent goes, and when all are so busy it waits', async () => {
  const s = setup();
  await s.lose(lost('pipe', 0.5, 0.5, s.clock.t - CALL_QUIET_MS));
  await s.stand('kit', { x: 100, y: 0 }, { busy: true });
  await s.stand('mira', { x: 90, y: 0 }, { busy: true });
  await s.stand('zoe', { x: 300, y: 0 }, { busy: true });
  for (const a of ['kit', 'mira', 'zoe']) assert.equal(await s.call(a), undefined, a);
  await s.stand('mira', { x: 90, y: 0 });
  assert.deepEqual(await s.call('mira'), ['pipe'], 'at once, without a turn for kit');
  await s.stand('mira', { x: 90, y: 0 }, { busy: true });
  assert.equal(await s.call('mira'), undefined, 'called, then it began to launch');
  assert.equal((await s.open())[0]!.by, undefined);
  s.end();
});

test('the tools of UNCUT: no cut while one runs, an earlier call is given back, a launch is awaited after its dry run, a given-up call ends it', async () => {
  const s = setup();
  await s.lose(lost('pipe', 0.5, 0.5, s.clock.t - CALL_QUIET_MS));
  await s.stand('kit', { x: 5, y: 0 });
  const h = hands({ x: 0, y: 0 }, { pipe: 1 }), k = mender(s, 'kit', h, { now: () => s.clock.t });
  let let_go = () => {}, ok = true;
  const names = [...UNCUT, 'walk_to'];
  const fakes = names.map((name) => ({ name, description: '', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, run: () => new Promise((r) => { let_go = () => r(ok ? { ok: true } : { ok: false, reason: 'not ready' }); }) }) as unknown as Tool);
  const tools = k.m.tools(new ToolRegistry().add(...fakes));
  assert.deepEqual(tools.specs().map((t) => t.name), names);
  const judge = () => s.board.losses('kit', (b) => k.m.judge(b));
  const run = async (name: string, input = {}) => {
    const c = callTool(tools.get(name)!, h as never, input, { limitMs: 20_000, defence: { alarm: async () => k.m.called() && 'far', defend: async () => {} } as never });
    await judge();
    await new Promise((r) => setTimeout(r, 600)); // the watch asks twice a second
    const called = k.m.called();
    let_go();
    return { why: (await c).why, called };
  };
  for (const name of UNCUT) {
    await judge();
    assert.equal(k.m.called(), true, name);
    assert.deepEqual(await run(name), { why: undefined, called: false }, name);
    assert.equal((await s.open())[0]!.by, undefined, name);
  }
  await run('launch_rocket', { dry_run: true });
  s.clock.t += LAUNCH_NEXT_MS - 1;
  await s.stand('kit', { x: 5, y: 0 });
  await judge();
  assert.deepEqual([k.m.busy(), k.m.called(), await k.m.step()], [true, false, undefined]);
  s.clock.t += 1;
  assert.equal(k.m.busy(), false, 'no launch came');
  await run('launch_rocket', { dry_run: true });
  await run('launch_rocket', { dry_run: false });
  assert.equal(k.m.busy(), false, 'launched');
  ok = false;
  await run('launch_rocket', { dry_run: true });
  assert.equal(k.m.busy(), false, 'the dry run found something missing');
  const stop = new AbortController(), hung = tools.get('platform_build')!.run(h as never, {}, { signal: stop.signal });
  assert.equal(k.m.busy(), true);
  stop.abort();
  assert.equal(k.m.busy(), false, 'given up');
  let_go(); await hung;
  assert.equal(k.m.busy(), false);
  await s.stand('kit', { x: 5, y: 0 });
  assert.equal((await run('walk_to')).why, 'alarm', 'any other tool is cut');
  s.end();
});

test('biters at the agent end the call: it is free for another try, and the agent fights', async () => {
  const s = setup();
  await s.lose(lost('pipe', 100.5, 0.5, 0));
  await s.board.losses('lead', (b) => { b.list[0]!.at = b.now - CALL_QUIET_MS; });
  await s.stand('kit', { x: 0, y: 0 });
  const h = hands({ x: 0, y: 0 }, { pipe: 5 });
  let stopped!: () => void, defended = 0;
  const released = new Promise<void>((r) => { stopped = r; });
  Object.assign(h, { walkTo: () => released.then(() => ({ ok: false, reason: 'released' })), releaseAll: async () => { stopped(); } });
  const k = mender(s, 'kit', h, { stop: async () => 'alarm', defend: async () => { defended++; } });
  assert.match((await k.turn())!, /still open: 1 pipe round 101, 1 \(biters came at you\)/);
  assert.equal(defended, 1);
  assert.deepEqual(h.did, []); // nothing is built after the stop
  assert.deepEqual((await s.open()).map((l) => [l.by, l.running, l.calls]), [[undefined, undefined, 1]]);
  s.end();
});

test('still broken after 3 minutes: one chat line with the place, once for the team and over a restart', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(lost('transport-belt', -139.5, 114.5, t0), lost('transport-belt', -139.5, 115.5, t0), lost('gun-turret', -142, 116, t0), lost('pipe-to-ground', 50.5, 0.5, t0));
  const kit = mender(s, 'kit', hands({ x: 0, y: 0 }, {})), mira = mender(s, 'mira', hands({ x: 0, y: 0 }, {}));
  s.clock.t = t0 + STANDS_MS - 1;
  await kit.turn();
  assert.deepEqual(kit.said, []);
  s.clock.t = t0 + STANDS_MS;
  await mira.turn(); await kit.turn();
  assert.deepEqual([...mira.said, ...kit.said], ['Broken by biters and still not mended after 3 minutes: 2 transport belts at [gps=-139,115]; 1 underground pipe at [gps=51,1].']);
  const again = { ...s, board: new Board(s.dir, { now: () => s.clock.t }) }, later = mender(again, 'kit', hands({ x: 0, y: 0 }, {}));
  await later.turn();
  assert.deepEqual(later.said, []);
  assert.ok(overdueLine([[lost('pipe', 1, 1, 0)]]).includes('1 pipe at [gps=1,1]'));
  assert.ok(overdueLine([[lost('pipe', 1, 1, 0)]], 'vulcanus').includes('1 pipe at [gps=1,1,vulcanus]'));
  s.end();
});

test('the chat line on a broken line of another planet names the planet', async () => {
  const s = setup();
  s.board.surface = 'vulcanus';
  await s.lose(lost('pipe', 7, 8, s.clock.t - STANDS_MS));
  const kit = mender(s, 'kit', hands({ x: 0, y: 0 }, {}));
  await kit.turn();
  assert.deepEqual(kit.said, ['Broken by biters and still not mended after 3 minutes: 1 pipe at [gps=7,8,vulcanus].']);
  s.end();
});

/** A run whose model calls one tool that walks: the belts break meanwhile. The walk ends at a release, or by itself after ms. */
async function cutRun(tool: string, input: Record<string, unknown>, ms = 60_000, more = 0): Promise<{ walks: number[]; heard: string }> {
  const s = setup(Date.now()), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-run-'));
  s.clock.t = Date.now();
  const board = new Board(s.dir);
  const h = fakeHands().hands as unknown as Record<string, unknown>;
  const walks: Pos[] = [];
  const breaks = () => board.losses('lead', (b) => { b.list.push(lost('transport-belt', 100.5, 0.5, Date.now() - 60_000)); });
  let end = () => {};
  Object.assign(h, {
    self: async () => ({ position: { x: 0, y: 0 }, crafting: [], tick: 100, inventory: [{ name: 'transport-belt', count: 1 }], reach: { build: 10, reach: 10 }, opened: 'none', cursor: null }),
    releaseAll: async () => { end(); }, nearby: async (_r: number, q?: { names?: string[] }) => (q?.names?.includes('rocket-silo') ? [{ name: 'rocket-silo', type: 'rocket-silo', position: { x: 200, y: 0 }, reachable: false }] : []),
    // the first walk is the model's; the second is the coded one
    walkTo: async (p: Pos) => { walks.push(p); if (more && walks.length > 1 && p.x === input.x) { await new Promise((r) => setTimeout(r, 800)); return { ok: false, reason: 'ran to its end' }; } if (walks.length > 1) return { ok: false, reason: 'no path' }; await breaks(); let timer; const why = await Promise.race([new Promise<string>((r) => { end = () => r('released'); }), new Promise<string>((r) => { timer = setTimeout(r, ms, 'a cliff'); })]); clearTimeout(timer); return { ok: false, reason: why }; },
  });
  const combat = async () => ({ tick: 100, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 50, loadedSlot: 1, selectedSlot: 1, spare: 50, armour: 'heavy-armor', alerts: [], turrets: [], enemies: [] });
  Object.assign(h.looks as object, { combat }); // the call looks for biters
  const heard: string[] = [];
  const last = async (m: { messages: { content: unknown }[] }) => { heard.push(JSON.stringify(m.messages)); return say('done'); };
  const model = new ScriptedModel([calls(Array.from({ length: 1 + more }, () => [tool, input] as [string, Record<string, unknown>])), last as never]);
  await executeRun({ agent: 'kit', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 3, stay: true } as never, {
    model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), board, lossEveryMs: 50,
    connect: async () => ({ hands: h as never, close: () => {}, memory: new Memory(), tick: async () => 100, combat: combat as never, losses: async () => ({ tick: 100, position: { x: 0, y: 0 }, lost: [], hot: [], places: [] }) }) });
  fs.rmSync(dir, { recursive: true, force: true });
  s.end();
  return { walks: walks.map((p) => p.x), heard: heard[0]! };
}

test('a run in the middle of a long tool: the tool ends, the call goes out before the next model step, and the same task goes on', async () => {
  const { walks, heard } = await cutRun('walk_to', { x: 200, y: 0 });
  assert.deepEqual(walks, [200, 100.5]);
  assert.match(heard, /stopped: a broken line at 101, 1 calls you/);
  assert.match(heard, /Biters had broken 1 transport-belt round 101, 1, .*still open.*could not walk there: no path.*Then your order or goal goes on/);
});

test('three calls in one model step: the mender cuts one, the others run, and it goes out before the next step', async () => {
  const { walks, heard } = await cutRun('walk_to', { x: 200, y: 0 }, 60_000, 2);
  assert.deepEqual(walks, [200, 200, 200, 100.5]);
  assert.equal(heard.match(/stopped: a broken line/g)!.length, 1);
  assert.equal(heard.match(/ran to its end/g)!.length, 2);
});

test('a cut by an attack takes neither the mender\'s one cut nor its words', async () => {
  const s = setup();
  await s.lose(lost('pipe', 0.5, 0.5, s.clock.t - CALL_QUIET_MS));
  await s.stand('kit', { x: 5, y: 0 });
  const k = mender(s, 'kit', carrying({ x: 0, y: 0 }, { pipe: 1 }));
  await look(s, 'kit', k.m);
  let rung: boolean | 'far' = 'far';
  const g = lineAlarm(async () => rung, () => k.m);
  for (rung of ['far', true] as const) {
    assert.equal(await g.alarm(), rung);
    assert.equal(g.words(), undefined);
    assert.equal(k.m.due(), true);
  }
  rung = false;
  assert.equal(await g.alarm(), 'far');
  assert.equal(g.words(), 'a broken line at 1, 1 calls you');
  assert.equal(await g.alarm(), false, 'one cut');
  assert.equal(k.m.called(), true);
  await k.m.step();
  assert.equal(k.m.due(), false);
  s.end();
});

test('a run in the middle of launch_rocket: the call does not end it', async () => {
  const { heard } = await cutRun('launch_rocket', { x: 200, y: 0, target: 'new platform', cargo: [], count: 0, dry_run: false, wait_seconds: 0 }, 7500); // the losses are read every 5 s
  assert.match(heard, /could not walk to the silo: a cliff/);
  assert.doesNotMatch(heard, /something needs you at once|calls you/);
});

test('nobody is called for what the robots have in their chests until ROBOT_WAIT_MS after the loss; for the rest at once; a second fall waits anew', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000_000 });
  const s = setup();
  const view = { ports: [{ name: 'roboport', position: { x: 0, y: 0 }, construction: 55, logistic: 25, network: 1, on: true, robots: { construction: 4, logistic: 0 } }], chests: [], networks: [{ id: 1, construction: { free: 4, all: 4 }, logistic: { free: 0, all: 0 }, items: [{ name: 'transport-belt', count: 1 }] }], omitted: { ports: 0, chests: 0 } };
  const h = hands({ x: 0, y: 0 }, {});
  Object.assign(h.looks, { p: { name: 'a1', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(view) }) } } });
  const a = mender(s, 'a1', h);
  await s.stand('a1', { x: 0, y: 0 });
  await s.lose(lost('transport-belt', 5, 5, s.clock.t), lost('pipe', 60, 0, s.clock.t));
  const called = async (ms: number) => {
    t.mock.timers.setTime(s.clock.t = 10_000_000 + ms);
    await s.stand('a1', { x: 0, y: 0 });
    for (let i = 0; i < 2; i++) { await s.board.losses('a1', (b) => a.m.judge(b)); await new Promise((r) => setImmediate(r)); } // the first begins the read
    return s.board.losses('lead', (b) => { const o = b.list.filter((l) => l.by).map((l) => l.name); for (const l of b.list) { delete l.by; delete l.call; if (l.name === 'pipe' && o.includes('pipe')) l.done = true; } return o; });
  };
  assert.deepEqual(await called(1000), []);
  assert.deepEqual(await called(CALL_QUIET_MS), ['pipe']);
  assert.deepEqual(await called(ROBOT_WAIT_MS - 1), []);
  assert.deepEqual(await called(ROBOT_WAIT_MS), ['transport-belt']);
  await s.board.losses('lead', (b) => { b.list[0]!.at = s.clock.t; });
  await called(ROBOT_WAIT_MS + 5000); // the losses are read every 5 s: the networks are read again long before the call
  assert.deepEqual(await called(ROBOT_WAIT_MS + CALL_QUIET_MS), []);
  s.end();
});

/** Hands whose self() shows the bag, as the real Player does. */
function carrying(p: Pos, bag: Record<string, number>) {
  const h = hands(p, bag), self = h.self;
  h.self = async () => ({ ...(await self()), inventory: Object.entries(bag).map(([name, count]) => ({ name, count })) });
  return h;
}
/** What a read of the losses does for one agent: the survey, then the judgement. */
const look = async (s: ReturnType<typeof setup>, agent: string, m: ReturnType<typeof mender>['m']) => { await m.survey(); await s.board.losses(agent, (b) => m.judge(b)); };

test('ten places without parts and three agents over 10 minutes: no tool is cut, one line names the parts and each place', async () => {
  const s = setup(), t0 = s.clock.t, names = ['juno', 'kit', 'mira'];
  await s.lose(...Array.from({ length: 10 }, (_, i) => lost('pipe', 0.5 + i * 40, 0.5, t0)));
  const all = names.map((n) => ({ n, ...mender(s, n, carrying({ x: 0, y: 0 }, {}), { now: () => s.clock.t }) }));
  let cuts = 0;
  const lines: string[] = [];
  for (; s.clock.t < t0 + LEFT_SAY_MS; s.clock.t += 5000) {
    for (const a of all) { await s.stand(a.n, { x: 0, y: 0 }); await look(s, a.n, a.m); }
    for (const a of all) { if (a.m.called()) cuts++; const line = await a.m.step(); if (line) lines.push(line); }
  }
  assert.equal(cuts, 0);
  const said = lines.join(' ').match(/A broken line at/g) ?? [];
  assert.equal(said.length, 10, lines.join(' '));
  assert.match(lines.join(' '), /A broken line at 1, 1 .*left to the rebuild job.*the parts are missing: 1 pipe/);
  s.end();
});

test('a place that can be mended is called at the same time as before; parts to craft or in a chest count', async () => {
  for (const [bag, chest] of [[{ pipe: 1 }, false], [{ 'iron-plate': 1 }, false], [{}, true]] as const) {
    const s = setup(), t0 = s.clock.t;
    await s.lose(lost('pipe', 30.5, 0.5, t0));
    if (chest) await s.board.chests('kit', () => [{ name: 'iron-chest', x: 5.5, y: 5.5, items: { pipe: 4 }, tick: 10_000 }]);
    const k = mender(s, 'kit', carrying({ x: 0, y: 0 }, { ...bag }), { now: () => s.clock.t });
    await s.stand('kit', { x: 0, y: 0 });
    s.clock.t = t0 + CALL_QUIET_MS - 1;
    await look(s, 'kit', k.m);
    assert.equal(k.m.called(), false);
    s.clock.t = t0 + CALL_QUIET_MS;
    await look(s, 'kit', k.m);
    assert.equal(k.m.called(), true, JSON.stringify(bag));
    assert.equal(k.m.calledFor(), 'a broken line at 31, 1 calls you');
    s.end();
  }
});

test('a place the trip rules bar calls nobody', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(lost('pipe', 100.5, 0.5, t0));
  const k = mender(s, 'kit', carrying({ x: 0, y: 0 }, { pipe: 1 }), { now: () => s.clock.t, barred: async () => 'not walked to 101, 1: no coded trip goes there' });
  await s.stand('kit', { x: 0, y: 0 });
  s.clock.t = t0 + CALL_QUIET_MS;
  await look(s, 'kit', k.m);
  assert.equal(k.m.called(), false);
  assert.match((await k.m.step()) ?? '', /no coded trip goes there/);
  s.end();
});

test('one agent is called out at most 3 times in 10 minutes, unless a cut stops machines now', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(...Array.from({ length: CALLS_MAX + 1 }, (_, i) => lost('pipe', 0.5 + i * 40, 0.5, t0)));
  const h = carrying({ x: 0, y: 0 }, { pipe: 20 }), k = mender(s, 'kit', h, { now: () => s.clock.t });
  const turn = async () => { await s.stand('kit', h.me); await look(s, 'kit', k.m); const c = k.m.called(); await k.m.step(); return c; };
  s.clock.t = t0 + CALL_QUIET_MS;
  const got: boolean[] = [];
  for (let i = 0; i <= CALLS_MAX; i++, s.clock.t += 1000) got.push(await turn());
  assert.deepEqual(got, [true, true, true, false]);
  s.clock.t = t0 + CALL_QUIET_MS + CALLS_MS - 1;
  assert.equal(await turn(), false);
  await s.board.losses('kit', (b) => { for (const l of b.list) if (!l.done) l.cut = { first: true } as never; });
  await look(s, 'kit', k.m);
  assert.equal(k.m.called(), true, 'a cut line is not counted out');
  s.end();
});

test('a tool cut by the mender says why', async () => {
  const slow: Tool = { name: 'slow', description: '', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, run: (_h, _i, ctx) => new Promise((r) => ctx!.signal.addEventListener('abort', () => r({ ok: false, reason: 'ended' }))) };
  const defence = { alarm: async () => 'far' as const, words: () => 'a broken line at 3, 4 calls you', defend: async () => {}, whileIdle: () => async () => {}, lines: () => undefined };
  const c = await callTool(slow, {} as never, {}, { limitMs: 5000, defence });
  assert.match((c.result as { reason: string }).reason, /^stopped: a broken line at 3, 4 calls you \(ended\)/);
});

test('a pole carried and a belt missing: the agent is called, the pole can be built', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(lost('small-electric-pole', 30.5, 0.5, t0 - CALL_QUIET_MS), lost('transport-belt', 31.5, 0.5, t0 - CALL_QUIET_MS));
  const k = mender(s, 'kit', carrying({ x: 0, y: 0 }, { 'small-electric-pole': 1 }), { now: () => s.clock.t });
  await s.stand('kit', { x: 0, y: 0 });
  await look(s, 'kit', k.m);
  assert.equal(k.m.called(), true);
  s.end();
});

test('a survey of 100 places reads the client once, and nothing more for SURVEY_MS; a place new in between is judged by that look', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(...Array.from({ length: 100 }, (_, i) => lost('pipe', 100.5 + i * 40, 0.5, t0 - CALL_QUIET_MS)));
  const h = carrying({ x: 0, y: 0 }, { pipe: 200 }), reads = { self: 0, combat: 0, barred: 0 };
  const self = h.self, combat = h.looks.combat;
  h.self = async () => { reads.self++; return self(); };
  h.looks.combat = async () => { reads.combat++; return combat(); };
  const k = mender(s, 'kit', h, { now: () => s.clock.t, barred: async (_to, seen) => { assert.ok(seen, 'the one look is handed on'); reads.barred++; return undefined; } });
  await k.m.survey();
  assert.deepEqual(reads, { self: 1, combat: 1, barred: 100 });
  s.clock.t += SURVEY_MS - 1;
  await k.m.survey();
  assert.deepEqual(reads, { self: 1, combat: 1, barred: 100 });
  await s.lose(lost('gun-turret', 9000, 900, s.clock.t - CALL_QUIET_MS), lost('pipe', 9000, 0.5, s.clock.t - CALL_QUIET_MS), lost('transport-belt', 9500, 0.5, s.clock.t - CALL_QUIET_MS));
  await k.m.survey();
  assert.deepEqual(reads, { self: 1, combat: 1, barred: 101 });
  assert.match((await s.open()).find((l) => l.name === 'transport-belt')!.fits!.kit!.no!, /1 transport-belt/);
  s.clock.t += 1;
  await k.m.survey();
  assert.deepEqual([reads.self, reads.combat], [2, 2]);
  s.end();
});

test('when every agent was called out CALLS_MAX times the place is named to a model, once in LEFT_SAY_MS', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(...Array.from({ length: CALLS_MAX + 1 }, (_, i) => lost('pipe', 0.5 + i * 40, 0.5, t0)));
  const h = carrying({ x: 0, y: 0 }, { pipe: 20 }), k = mender(s, 'kit', h, { now: () => s.clock.t });
  const lines: string[] = [];
  const turn = async () => { await s.stand('kit', h.me); await look(s, 'kit', k.m); lines.push((await k.m.step()) ?? ''); };
  s.clock.t = t0 + CALL_QUIET_MS;
  for (let i = 0; i < CALLS_MAX + 4; i++, s.clock.t += 1000) await turn();
  assert.equal(lines.join(' ').match(/left to the rebuild job[^.]*called out 3 times/g)?.length, 1, lines.join('\n'));
  s.end();
});

/** A lost pole at 0.5, 0.5, ready for a call; the agents stand where told, with the order given. */
async function poleAndOrder(order: string | undefined, at: Record<string, number>) {
  const s = setup();
  await s.lose(lost('small-electric-pole', 0.5, 0.5, s.clock.t - CALL_QUIET_MS));
  if (order) assert.ok((await s.board.postHuman('human:lead', 'kit', [order])).ok);
  const stand = async () => { for (const [n, x] of Object.entries(at)) await s.stand(n, { x, y: 0.5 }); };
  await stand();
  return { ...s, stand };
}

test('an open urgent order holds its agent from a far line until it is reported, also after its first task; a free one goes', async () => {
  const s = await poleAndOrder('URGENT, build the mall.', { kit: 100, zoe: 120 });
  const id = (await s.board.orders('kit'))[0]!.id;
  await s.board.orderRunning('kit', id); // its first task on it has ended since
  await s.board.orderRunning('kit');
  await s.stand();
  assert.equal(await s.call('kit'), undefined);
  assert.deepEqual(await s.call('zoe'), ['small-electric-pole']);
  s.end();
});

test('with an urgent order open an agent still goes to a line 60 tiles off or less, and to one the order names', async () => {
  for (const [order, x, goes] of [['URGENT, build the mall.', 30, true], ['URGENT, build the mall.', 60.5, true], ['URGENT, build the mall.', 61, false]] as const) {
    const s = await poleAndOrder(order, { kit: x });
    assert.deepEqual(await s.call('kit'), goes ? ['small-electric-pole'] : undefined, `${order} ${x}`);
    s.end();
  }
});

test('an order that names the place: its agent is on the way by itself, and is called only when the line still stands after STANDS_MS', async () => {
  const s = await poleAndOrder('URGENT, put the pole back at 0.5, 0.5.', { kit: 400 });
  assert.equal(await s.call('kit'), undefined);
  s.clock.t += STANDS_MS;
  await s.stand();
  assert.deepEqual(await s.call('kit'), ['small-electric-pole']);
  s.end();
});

test('an order that names a nearer place keeps a far line from its agent: the walk there would be refused', async () => {
  const s = await poleAndOrder('Fetch gears at 90, 0.', { kit: 100, zoe: 120 });
  assert.equal(await s.call('kit'), undefined);
  assert.deepEqual(await s.call('zoe'), ['small-electric-pole']);
  s.end();
});

test('a place that every agent failed at rests longer each time and after CALL_RESTS_MS is left to the rebuild job', async () => {
  const s = setup(), names = ['juno', 'kit', 'mira'];
  await s.lose(lost('pipe', 100.5, 0.5, s.clock.t - CALL_QUIET_MS));
  const all = names.map((n) => mender(s, n, hands({ x: 0, y: 0 }, {}, false), { now: () => s.clock.t }));
  const t0 = s.clock.t, at: number[] = [];
  for (; s.clock.t < t0 + 50 * 60_000; s.clock.t += 5000) {
    for (const [i, a] of all.entries()) {
      await s.stand(names[i]!, { x: 0, y: 0 });
      if ((await a.turn())?.includes('You were called')) at.push(s.clock.t - t0);
    }
  }
  assert.equal(at.length, 4, String(at));
  assert.equal(at[0], 0);
  assert.ok(at[3]! - at[2]! >= 300_000, String(at));
  s.end();
});

/** A cut belt at 0.5, 0.5 that stops machines; each of these agents stands that many tiles off under an urgent order of its own. */
async function cutAndOrders(at: Record<string, number>, stops = true) {
  const s = setup(), t0 = s.clock.t;
  const cut = { id: 'c1', x: 0.5, y: 0.5, line: 'belt' as const, gone: { 'fast-transport-belt': 1 }, behind: { 'steel-furnace': 34 }, spots: [], since: t0 };
  await s.lose(lost('fast-transport-belt', 0.5, 0.5, t0, stops ? { kind: 'transport-belt', cut } : { kind: 'transport-belt' }));
  for (const n of Object.keys(at)) assert.ok((await s.board.postHuman('human:lead', n, ['URGENT, build the mall.'])).ok);
  /** Who of them gets the call ms after the loss. The farther ones ask first. */
  const after = async (ms: number, more: Record<string, { busy?: boolean; fighting?: boolean }> = {}) => {
    s.clock.t = t0 + ms;
    for (const [n, x] of Object.entries(at)) await s.stand(n, { x, y: 0.5 }, more[n]);
    const got: string[] = [];
    for (const n of Object.keys(at).reverse()) if (await s.call(n)) got.push(n);
    return got;
  };
  return { ...s, t0, after };
}
const FOUR = { kit: 300, mira: 310, juno: 320, otto: 330 };

test('all agents under urgent orders: a cut that stops machines calls the nearest, and only it, after PRESS_MS; a line that stops nothing calls nobody', async () => {
  const s = await cutAndOrders(FOUR);
  assert.deepEqual(await s.after(PRESS_MS - 1), []);
  assert.deepEqual(await s.after(PRESS_MS), ['kit']);
  assert.deepEqual(await s.after(PRESS_MS + 60_000), ['kit'], 'it stays its own');
  const idle = await cutAndOrders(FOUR, false);
  assert.deepEqual(await idle.after(PRESS_MS), []);
  assert.deepEqual(await idle.after(STANDS_MS * 2), []);
  s.end(); idle.end();
});

test('the pressing call skips an agent at laser_strike or fighting: the next nearest goes', async () => {
  for (const more of [{ busy: true }, { fighting: true }]) {
    const s = await cutAndOrders(FOUR);
    assert.deepEqual(await s.after(PRESS_MS, { kit: more }), ['mira']);
    s.end();
  }
});

test('a free agent has its turn first; when it takes no notice the nearest held one goes', async () => {
  const s = await cutAndOrders({ kit: 300, mira: 310 });
  s.clock.t = s.t0 + PRESS_MS;
  const stand = async () => { await s.stand('kit', { x: 300, y: 0.5 }); await s.stand('mira', { x: 310, y: 0.5 }); await s.stand('zoe', { x: 500, y: 0.5 }); };
  await stand();
  assert.equal(await s.call('mira'), undefined);
  assert.deepEqual(await s.call('kit'), ['fast-transport-belt'], 'zoe has had its turn');
  s.end();
});

test('the walk limits and the order do not stop the pressing call: by car first, then the walk', async () => {
  const s = await cutAndOrders({ kit: 300 });
  s.clock.t = s.t0 + PRESS_MS;
  await s.stand('kit', { x: 300, y: 0.5 });
  const h = hands({ x: 300, y: 0.5 }, { 'fast-transport-belt': 1 }), drove: Pos[] = [];
  const trips = new Trips({ agent: 'kit', tracer: createTracer({ sink: () => {} }), hands: {}, now: () => s.clock.t,
    read: async () => ({ tick: 0, position: { ...h.me }, health: 250, enemies: [], alerts: [], turrets: [] }) as never,
    orders: async () => ['p1: go to 310, 0'] });
  trips.guard(h);
  const k = mender(s, 'kit', h, { now: () => s.clock.t, drive: async (to) => { drove.push({ x: to.x, y: to.y }); } });
  const r = await trips.run('line mender', () => k.turn());
  assert.match(r.value!, /have just mended it/);
  assert.deepEqual(drove, [{ x: 0.5, y: 0.5 }]);
  assert.ok(h.did.includes('walk 0.5,0.5'), String(h.did));
  s.end();
});

test('a place given back as under attack is called at most five times in an hour', async () => {
  const s = setup(), names = ['juno', 'kit', 'mira'];
  await s.lose(lost('pipe', 100.5, 0.5, s.clock.t - CALL_QUIET_MS));
  const biters = { tick: 0, enemies: [{ name: 'small-biter', kind: 'unit', count: 20, distance: 14, nearest: { x: 114, y: 0 } }], alerts: [] };
  const all = names.map((n) => {
    const h = hands({ x: 0, y: 0 }, { pipe: 5 });
    h.looks.combat = async () => biters as never;
    return mender(s, n, h, { now: () => s.clock.t });
  });
  const t0 = s.clock.t, at: number[] = [];
  for (; s.clock.t < t0 + 60 * 60_000; s.clock.t += 5000) {
    for (const [i, a] of all.entries()) {
      await s.stand(names[i]!, { x: 0, y: 0 });
      if ((await a.turn())?.includes('still under attack')) at.push(s.clock.t - t0);
    }
  }
  assert.equal(at.length, 5, String(at));
  assert.ok(at[4]! - at[3]! >= 15 * 60_000, String(at));
  s.end();
});

/** A walk that runs out of time after `covers` tiles towards its target. */
function slow(x: number, bag: Record<string, number>, covers: number) {
  const h = hands({ x, y: 0.5 }, bag);
  h.walkTo = async (p: Pos) => {
    const d = Math.hypot(p.x - h.me.x, p.y - h.me.y), k = d > covers ? covers / d : 1;
    h.did.push(`walk ${p.x},${p.y}`);
    h.me.x += (p.x - h.me.x) * k; h.me.y += (p.y - h.me.y) * k;
    return { ok: k === 1, position: { ...h.me }, ...(k === 1 ? {} : { reason: 'timed out' }) };
  };
  return h;
}
const BAG = () => ({ 'fast-transport-belt': 1 });

/** Every agent of `at` takes a turn, each CALL_RESTS_MS[0] after the last; who was called and what it heard. */
async function rounds(at: Record<string, number>, covers: number, turns: number) {
  const s = await cutAndOrders(at);
  s.clock.t = s.t0 + PRESS_MS;
  const all = Object.entries(at).map(([n, x]) => {
    const h = slow(x, BAG(), covers);
    return { n, h, ...mender(s, n, h, { now: () => s.clock.t }) };
  });
  const heard: [string, string][] = [];
  for (let i = 0; i < turns; i++, s.clock.t += CALL_RESTS_MS[0]!) {
    for (const a of all) await s.stand(a.n, a.h.me);
    for (const a of all) { const r = await a.turn(); if (r) { heard.push([a.n, r]); break; } }
  }
  return { ...s, heard };
}

test('a walk too long for one call: the same agent is called again from where it stands, and mends', async () => {
  const s = await rounds({ kit: 600, mira: 610, juno: 620, otto: 630 }, 445, 2);
  assert.deepEqual(s.heard.map(([n]) => n), ['kit', 'kit']);
  assert.match(s.heard[0]![1], /now 155 tiles from it: the call goes on/);
  assert.match(s.heard[1]![1], /have just mended it/);
  s.end();
});

test('a far call that got 100 tiles nearer keeps its hold and counts nothing; 99 tiles count as failed', async () => {
  for (const [covers, kept] of [[NEARER_TILES, true], [NEARER_TILES - 1, false], [0, false]] as const) {
    const s = await rounds({ kit: 600 }, covers, 1);
    const [l] = await s.open();
    assert.deepEqual([l!.by, l!.call, l!.running, l!.calls, l!.callRest !== undefined, l!.callFailed], kept
      ? ['kit', true, undefined, undefined, false, undefined] : [undefined, undefined, undefined, 1, true, ['kit']], String(covers));
    s.end();
  }
});

test('a far call is continued at most four times for one cut and agent, then it counts as failed', async () => {
  const s = await rounds({ kit: 900 }, NEARER_TILES, CALLS_ON_MAX + 1);
  assert.equal(s.heard.length, CALLS_ON_MAX + 1);
  assert.equal(s.heard.filter(([, r]) => r.includes('the call goes on')).length, CALLS_ON_MAX);
  const [l] = await s.open();
  assert.deepEqual([l!.by, l!.calls, l!.callFailed], [undefined, 1, ['kit']]);
  s.end();
});

test('way points round a nest farther off than a coded trip goes are walked on the pressing call', async () => {
  const s = await cutAndOrders({ kit: 400 });
  s.clock.t = s.t0 + PRESS_MS;
  await s.stand('kit', { x: 400, y: 0.5 });
  fs.writeFileSync(path.join(s.dir, 'nests.json'), JSON.stringify({ tick: 0, nests: [{ x: 150, y: 0.5, worm: false }], gone: [] }));
  const h = hands({ x: 400, y: 0.5 }, BAG());
  const trips = new Trips({ agent: 'kit', tracer: createTracer({ sink: () => {} }), hands: {}, now: () => s.clock.t,
    read: async () => ({ tick: 0, position: { ...h.me }, health: 250, enemies: [], alerts: [], turrets: [] }) as never,
    orders: async () => [] });
  trips.guard(h);
  const k = mender(s, 'kit', h, { now: () => s.clock.t, drive: async () => {} });
  const r = await trips.run('line mender', () => k.turn());
  assert.match(r.value!, /have just mended it/, String(h.did));
  assert.ok(h.did.filter((d) => d.startsWith('walk')).length > 1, `way points: ${h.did}`);
  s.end();
});

test('no call for a walk that would be refused: past what a coded trip goes, or into the reach of a nest; a cut that stops machines still calls from far off', async () => {
  const far = await poleAndOrder(undefined, { kit: LEASH_TILES + 1 });
  assert.equal(await far.call('kit'), undefined);
  far.end();
  const edge = await poleAndOrder(undefined, { kit: LEASH_TILES });
  assert.deepEqual(await edge.call('kit'), ['small-electric-pole']);
  edge.end();
  const s = setup(), t0 = s.clock.t;
  new TeamNests(s.board.dir, s.board.surface).saw([{ name: 'biter-spawner', x: 100, y: 3, worm: false }], 1);
  await s.lose(lost('pipe', 100.5, 0.5, t0 - CALL_QUIET_MS));
  const k = mender(s, 'kit', carrying({ x: 0, y: 0 }, { pipe: 1 }), { now: () => s.clock.t });
  await s.stand('kit', { x: 0, y: 0 });
  await look(s, 'kit', k.m);
  assert.equal(k.m.called(), false);
  s.end();
});

test('a walk stopped by a nest or for want of a way closes the place for every agent for NO_WAY_MS, and the board hears it once', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(lost('pipe', 100.5, 0.5, t0 - CALL_QUIET_MS));
  const h = hands({ x: 0, y: 0 }, { pipe: 5 }), walk = h.walkTo;
  h.walkTo = async () => ({ ok: false, reason: 'no way round the nest at 50,0 was found' }) as never;
  const k = mender(s, 'kit', h, { now: () => s.clock.t });
  await s.stand('kit', { x: 0, y: 0 });
  assert.match((await k.turn())!, /could not walk there/);
  h.walkTo = walk;
  for (const ms of [CALL_RESTS_MS[0]!, NO_WAY_MS - 1]) {
    s.clock.t = t0 + ms;
    for (const a of ['kit', 'mira']) { await s.stand(a, { x: 0, y: 0 }); assert.equal(await s.call(a), undefined, `${a} ${ms}`); }
  }
  const said = (await s.board.list('mira')).messages.map((m) => m.text);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /^Nobody is called for the broken line at 101, 1 for 30 minutes: could not walk there: no way round the nest/);
  s.clock.t = t0 + NO_WAY_MS;
  await s.stand('mira', { x: 0, y: 0 });
  assert.deepEqual(await s.call('mira'), ['pipe']);
  s.end();
});

test('a connected agent within 80 tiles of the cut keeps it for 5 minutes', async () => {
  for (const [x, ms, goes] of [[KEEP_NEAR_TILES, KEEP_NEAR_MS - 1, false], [KEEP_NEAR_TILES, KEEP_NEAR_MS, true], [KEEP_NEAR_TILES + 1, KEEP_NEAR_MS - 1, true]] as const) {
    const s = setup(), t0 = s.clock.t;
    await s.lose(lost('pipe', 0.5, 0.5, t0));
    s.clock.t = t0 + ms;
    await s.stand('kit', { x: x + 0.5, y: 0.5 }, { busy: true });
    await s.stand('mira', { x: 120, y: 0.5 });
    assert.deepEqual(await s.call('mira'), goes ? ['pipe'] : undefined, `${x} ${ms}`);
    s.end();
  }
});

test('an order under an hour old holds its agent from a far line also after it was reported', async () => {
  for (const [ms, x, goes] of [[ORDER_HELD_MS - 1, 61, false], [ORDER_HELD_MS - 1, 60, true], [ORDER_HELD_MS, 61, true]] as const) {
    const s = await poleAndOrder('Build the mall.', { kit: x + 0.5 });
    const id = (await s.board.orders('kit'))[0]!.id;
    assert.ok((await s.board.report(id, 'kit', 'done', 'The mall is built.')).ok);
    await s.stand();
    assert.equal(await s.call('kit') !== undefined, x <= 60, 'at once'); // the board still shows the order
    s.clock.t += REPORT_KEEP_MS; // it is gone from the board, the hold is not
    await s.board.losses('kit', (b) => { for (const l of b.list) { delete l.by; delete l.call; } });
    s.clock.t += ms - REPORT_KEEP_MS;
    await s.stand();
    assert.equal(await s.call('kit') !== undefined, goes, `${ms} ${x}`);
    s.end();
  }
});

/** A fast belt at 100.5 whose loss stops machines. */
const stopping = (t: number) => lost('fast-transport-belt', 100.5, 0.5, t, { kind: 'transport-belt', cut: { id: 'c1', x: 100.5, y: 0.5, line: 'belt', gone: { 'fast-transport-belt': 1 }, behind: { 'steel-furnace': 34 }, spots: [], since: t } });

test('stale nests beside a cut that stops machines, or across the way: it is still called, the map is looked at and it is mended', async () => {
  const wall = Array.from({ length: 41 }, (_, i) => ({ x: 50, y: (i - 20) * 20 }));
  for (const stale of [[{ x: 100, y: 5 }], wall]) {
  const s = setup(), t0 = s.clock.t, nests = new TeamNests(s.board.dir, s.board.surface);
  nests.saw(stale.map((p) => ({ name: 'spitter-spawner', worm: false, ...p })), 1);
  await s.lose(stopping(t0));
  s.clock.t = t0 + PRESS_MS;
  const h = carrying({ x: 0, y: 0.5 }, BAG());
  const trips = new Trips({ agent: 'kit', tracer: createTracer({ sink: () => {} }), hands: {}, now: () => s.clock.t,
    read: async () => ({ tick: 0, position: { ...h.me }, health: 250, enemies: [], alerts: [], turrets: [] }) as never,
    orders: async () => [], nests: () => nests.list(), recheck: async () => { nests.drop(nests.list(), 2); } });
  trips.guard(h);
  // trips.ts barred beyond the turrets, by a remembered nest near the way
  const k = mender(s, 'kit', h, { now: () => s.clock.t, drive: async () => {}, barred: async () => 'not walked to 101, 1: it lies 80 tiles beyond the outermost loaded turrets; missing for that: a gun' });
  await s.stand('kit', { x: 0, y: 0.5 });
  await look(s, 'kit', k.m);
  assert.equal(k.m.called(), true);
  const r = await trips.run('line mender', () => k.m.step());
  assert.match(r.value!, /have just mended it/, String(h.did));
  assert.deepEqual(nests.list(), []);
  s.end();
  }
});

test('a walk that ends by the walker\'s own trouble closes the place for nobody: another agent is called within 60 seconds', async () => {
  for (const [reason, shut] of [['enclosed at 1.0,0.0 by stone-wall', false], ['stuck near you', false], ['walled in, no path: the ring round you is stone-wall', false],
    ['no way 40 tiles off the demolisher at 50,0 was found, and a body in its way dies: wait', false], ['stuck near you; no way there keeps 30 tiles from the nests and worms', true]] as const) {
    const s = setup(), t0 = s.clock.t;
    await s.lose(lost('pipe', 100.5, 0.5, t0 - CALL_QUIET_MS));
    const h = hands({ x: 0, y: 0 }, { pipe: 5 });
    h.walkTo = async () => ({ ok: false, reason }) as never;
    const k = mender(s, 'kit', h, { now: () => s.clock.t });
    await s.stand('kit', { x: 0, y: 0 });
    assert.match((await k.turn())!, /could not walk there/);
    s.clock.t = t0 + 60_000;
    await s.stand('mira', { x: 0, y: 0 });
    assert.deepEqual(await s.call('mira'), shut ? undefined : ['pipe'], reason);
    s.end();
  }
});

const PLAYER = fs.readFileSync(new URL('../../../rig/src/player.ts', import.meta.url), 'utf8');
/** A text of player.ts walkTo with its places filled in; fails when player.ts no longer says it. */
function said(template: string, ...values: string[]): string {
  assert.ok(PLAYER.includes(template), `player.ts no longer says: ${template}`);
  return template.replace(/\$\{[^}]*\}(?:\})?/g, () => values.shift()!);
}
const ENCLOSED = () => said('enclosed at ${pos.x.toFixed(1)},${pos.y.toFixed(1)} by ', '1.0', '0.0') + 'stone-wall';

test('the texts of trips.ts, goClear and player.ts that close a place, and those that do not', async () => {
  const nest = { name: 'spitter-spawner', worm: false, x: 100, y: 5 }, worm = { name: 'medium-worm-turret', worm: true, x: 100, y: 5 };
  const wall = Array.from({ length: 41 }, (_, i) => ({ x: 50, y: (i - 20) * 20, worm: false }));
  const round = await goClear({ walkTo: async () => ({ ok: false, reason: 'no path near the target' }) } as never, { x: 0, y: 0 }, { x: 100, y: 0 }, [{ x: 50, y: 0, worm: false }]);
  const closes: [string, Pos | undefined][] = [
    [nestBar({ x: 400, y: 0 }, { x: 100, y: 0 }, [nest], false)!, nest],
    [nestBar({ x: 400, y: 0 }, { x: 100, y: 0 }, [worm], false)!, worm],
    [nestBar({ x: 0, y: 0 }, { x: 200, y: 0 }, wall, false)!, { x: 50, y: 0 }],
    [(await goClear({ walkTo: async () => ({ ok: true }) } as never, { x: 0, y: 0 }, { x: 200, y: 0 }, wall))!, { x: 50, y: 0 }],
    [round!, { x: 50, y: 0 }],
    [said('no way round ${nest} was found, and the walk does not pass it', 'the nest at 50,0'), { x: 50, y: 0 }],
    [said('no way round ${nest} was found, and the walk does not pass it', 'the place at 50,0 where juno was killed'), { x: 50, y: 0 }],
    [`stuck near you${said('; no way there keeps ${this.shy ? ', '')}30 tiles from the nests and worms`, undefined],
    [said('no path${describeBlock(obs, target, 4, ', ' near the target'), undefined],
  ];
  for (const [text, at] of closes) {
    assert.ok(WALK_TEXTS.place.test(text) && (!WALK_TEXTS.own.test(text) || WALK_TEXTS.ownNest.test(text)), text);
    if (!at) continue;
    const found = text.match(WALK_TEXTS.at)!;
    assert.ok(found && Math.abs(Number(found[1]) - at.x) <= 1 && Math.abs(Number(found[2]) - at.y) <= 1, text);
  }
  for (const text of [ENCLOSED(), said('walled in, no path: the ring round you is ${describeRing(at, way.ring, found.names)}', 'stone-wall'), `${said('stuck${describeBlock(', '')}near you`,
    said('and a body in its way dies: wait a minute until it has moved on'), 'not walked to 1, 1: an attack 5 tiles from it, at 2, 2, 3 s ago', 'the parts are missing']) {
    assert.ok(!WALK_TEXTS.place.test(text) || (WALK_TEXTS.own.test(text) && !WALK_TEXTS.ownNest.test(text)), text);
  }
});

/** A fast belt at 0.5, y whose loss stops machines. */
const trunk = (y: number, t: number, x = 0.5) => lost('fast-transport-belt', x, y + 0.5, t, { kind: 'transport-belt', cut: { id: `c${x},${y}`, x, y: y + 0.5, line: 'belt', gone: { 'fast-transport-belt': 1 }, behind: { 'steel-furnace': 34 }, spots: [], since: t } });

/** Agents as in a run: real Trips and TeamNests, the survey and the judge every 5 s, a tool running that is cut when the mender asks. */
async function play(s: ReturnType<typeof setup>, at: Record<string, number>, until: () => Promise<boolean>, more: { walk?: (name: string) => string | undefined; ms?: number } = {}) {
  const nests = new TeamNests(s.board.dir, s.board.surface), t0 = s.clock.t;
  let cuts = 0;
  const all = [];
  for (const [name, x] of Object.entries(at)) {
    assert.ok((await s.board.postHuman('human:lead', name, ['Build the mall.'])).ok);
    const h = carrying({ x, y: 0 }, { 'fast-transport-belt': 50 }), walk = h.walkTo;
    h.walkTo = async (p: Pos) => { const no = more.walk?.(name); return (no ? { ok: false, reason: no } : walk(p)) as never; };
    const trips = new Trips({ agent: name, tracer: createTracer({ sink: () => {} }), hands: {}, now: () => s.clock.t,
      read: async () => ({ tick: 0, position: { ...h.me }, health: 250, enemies: [], alerts: [], turrets: [] }) as never,
      orders: async () => ['p1: build the mall'], nests: () => nests.list() });
    trips.guard(h);
    all.push({ name, h, trips, k: mender(s, name, h, { now: () => s.clock.t, drive: async () => {}, barred: (to, seen) => trips.barred(to, false, seen) }) });
  }
  for (; s.clock.t < t0 + (more.ms ?? CUTS_MS) && !(await until()); s.clock.t += 5000) {
    for (const a of all) {
      await s.stand(a.name, a.h.me);
      await look(s, a.name, a.k.m);
      if (a.k.m.due() && a.k.m.cut()) cuts++;
      await a.trips.run('line mender', () => a.k.m.step());
    }
  }
  return { cuts, seconds: (s.clock.t - t0) / 1000 };
}

test('one hour, 10 stopping side lines behind real spawners, four agents 400 to 700 tiles off under fresh orders: at most 6 tools are cut', async () => {
  const s = setup(), t0 = s.clock.t, ys = Array.from({ length: 10 }, (_, i) => (i - 5) * 70);
  new TeamNests(s.board.dir, s.board.surface).saw(ys.map((y) => ({ name: 'spitter-spawner', worm: false, x: -10, y })), 1);
  await s.lose(...ys.map((y) => trunk(y, t0)));
  const r = await play(s, { juno: 400, kit: 500, mira: 600, otto: 700 }, async () => false);
  assert.equal(r.cuts, CUTS_MAX);
  const capped = (await s.board.list('mira')).messages.filter((m) => m.text.startsWith('No broken line cuts'));
  assert.equal(capped.length, 1);
  assert.match(capped[0]!.text, /^No broken line cuts a running tool for \d+ minutes: 6 line calls in the last hour cut one and mended nothing\. Cuts that stand open: /);
  s.end();
});

test('a far main cut with a stale nest beside it is mended within 3 minutes', async () => {
  const s = setup(), t0 = s.clock.t;
  new TeamNests(s.board.dir, s.board.surface).saw([{ name: 'spitter-spawner', worm: false, x: 5, y: 5 }], 1);
  await s.lose(trunk(0, t0));
  // trips.ts looks at the map before the nest refuses: it is gone
  const nests = new TeamNests(s.board.dir, s.board.surface), recheck = Trips.prototype as unknown as { recheck: () => Promise<boolean> }, was = recheck.recheck;
  recheck.recheck = async () => { if (!nests.list().length) return false; nests.drop(nests.list(), 2); return true; };
  try {
    const r = await play(s, { juno: 400, kit: 500, mira: 600, otto: 700 }, async () => !(await s.open()).length);
    assert.equal((await s.open()).length, 0);
    assert.ok(r.seconds <= 180, `${r.seconds}`);
  } finally { recheck.recheck = was; }
  s.end();
});

test('a first walker who ends enclosed: the next one mends within 3 minutes', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(trunk(0, t0));
  let first: string | undefined;
  const r = await play(s, { juno: 400, kit: 500, mira: 600, otto: 700 }, async () => !(await s.open()).length, { walk: (name) => ((first ??= name) === name ? ENCLOSED() : undefined) });
  assert.equal((await s.open()).length, 0);
  assert.ok(r.seconds <= 180, `${r.seconds}`);
  s.end();
});

test('a nest refusal closes every cut within 60 tiles of the place for 30 minutes, also one that falls later; nothing opens again before', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(trunk(0, t0 - PRESS_MS), trunk(CLOSED_TILES, t0 - PRESS_MS + 1), trunk(3 * CLOSED_TILES, t0 - PRESS_MS + 2));
  const h = hands({ x: -50, y: 0 }, BAG()), walk = h.walkTo;
  h.walkTo = async () => ({ ok: false, reason: said('no way round ${nest} was found, and the walk does not pass it', 'the nest at -5,0') }) as never;
  const k = mender(s, 'kit', h, { now: () => s.clock.t });
  await s.stand('kit', { x: -50, y: 0 });
  assert.match((await k.turn())!, /could not walk there/);
  h.walkTo = walk;
  await s.lose(trunk(-CLOSED_TILES + 1, t0));
  const calledAt = async (ms: number, agent: string) => {
    s.clock.t = t0 + ms;
    await s.stand(agent, { x: 0, y: 0 });
    const m = mender(s, agent, hands({ x: 0, y: 0 }, BAG()), { now: () => s.clock.t }).m;
    await s.board.losses(agent, (b) => m.judge(b));
    const got = (await s.open()).filter((l) => l.by === agent).map((l) => l.y);
    await m.drop();
    await s.board.losses(agent, (b) => { for (const l of b.list) if (l.by === agent) { delete l.by; delete l.call; } });
    return got;
  };
  assert.deepEqual(await calledAt(20_000, 'mira'), [3 * CLOSED_TILES + 0.5]);
  await s.board.losses('lead', (b) => { for (const l of b.list) if (l.y > 2 * CLOSED_TILES) l.done = true; });
  assert.deepEqual(await calledAt(NO_WAY_MS - 1, 'juno'), []);
  assert.equal((await calledAt(NO_WAY_MS, 'juno')).length, 1);
  s.end();
});

test('after 6 cut tools that mended nothing no call cuts one until the oldest is an hour old, also after a restart; a mend does not count', async () => {
  const s = setup(), t0 = s.clock.t;
  await s.lose(...Array.from({ length: 10 }, (_, i) => trunk(i * 100, t0 - PRESS_MS + i)));
  const h = hands({ x: 0, y: 0 }, { 'fast-transport-belt': 50 }), walk = h.walkTo;
  const stuck = async () => ({ ok: false, reason: 'stuck near you' }) as never;
  let k = mender(s, 'kit', h, { now: () => s.clock.t });
  const call = async (ok = false) => {
    h.walkTo = ok ? walk : stuck;
    h.me.x = 0; h.me.y = -50;
    await s.stand('kit', h.me);
    await s.board.losses('kit', (b) => k.m.judge(b));
    const cut = !!k.m.due() && !!k.m.cut();
    assert.ok(await k.m.step());
    s.clock.t += 1000;
    return cut;
  };
  assert.equal(await call(true), true); // mends: not counted
  for (let i = 0; i < CUTS_MAX; i++) assert.equal(await call(), true, `${i}`);
  assert.equal(await call(), false);
  k = mender(s, 'kit', h, { now: () => s.clock.t });
  s.clock.t = t0 + CUTS_MS;
  assert.equal(await call(), false, 'the oldest is not an hour old');
  s.clock.t = t0 + CUTS_MS + 1000;
  await s.lose(trunk(2000, s.clock.t - PRESS_MS));
  assert.equal(await call(), true);
  s.end();
});

test('a missing, empty or damaged line-calls.json starts empty: the cut is still called', async () => {
  for (const text of [undefined, '', '{', '{}', 'null', '[]', '{"shut":[]}', '{"cuts":5,"shut":{}}']) {
    const s = setup(), t0 = s.clock.t;
    if (text !== undefined) fs.writeFileSync(path.join(s.dir, 'line-calls.json'), text);
    await s.lose(trunk(0, t0 - PRESS_MS));
    await s.stand('kit', { x: 0, y: 0 });
    const k = mender(s, 'kit', hands({ x: 0, y: 0 }, BAG()), { now: () => s.clock.t });
    await s.board.losses('kit', (b) => k.m.judge(b));
    assert.equal((await s.open()).filter((l) => l.by === 'kit').length, 1, String(text));
    await k.m.drop();
    s.end();
  }
});

for (const [armour, called] of [[null, false], ['heavy-armor', true]] as const) {
  test(`${called ? 'an armed agent is called to a broken line as before' : 'one that cannot fight is not called, its walk is not cut, and the board says why once'}`, async () => {
    const s = setup(), h = hands({ x: 30, y: 0 }, { pipe: 5 });
    h.looks.combat = (async () => ({ tick: 0, health: 250, armour, loadedSlot: 1, enemies: [], alerts: [] })) as never;
    await s.lose(lost('pipe', 10, 0, s.clock.t, { behind: 1 } as never));
    s.clock.t += 5 * 60_000;
    await s.stand('mira', { x: 30, y: 0 });
    const { m } = mender(s, 'mira', h);
    for (let i = 0; i < 2; i++) {
      await m.survey();
      await s.board.losses('mira', (b) => m.judge(b));
      assert.equal(m.calledFor() !== undefined, called);
      assert.equal(m.due(), called && i === 0); // one cut for a model step
      assert.equal(m.cut() !== undefined, called && i === 0);
      s.clock.t += SURVEY_MS;
      await s.stand('mira', { x: 30, y: 0 });
    }
    const said = (await s.board.list('juno')).messages.filter((p) => p.text.includes('cannot fight'));
    assert.equal(said.length, called ? 0 : 1);
    s.end();
  });
}

// The line at 100,0; mira stands at 30,0 unarmed.
for (const [what, called, turret, nest, mob] of [
  ['a loaded turret covers it', true, 'gun', undefined, undefined],
  ['a powered laser covers it', true, 'laser', undefined, undefined],
  ['the only turret is far off', false, 'far', undefined, undefined],
  ['a nest reaches the way there', false, 'gun', { x: 60, y: 10 }, undefined],
  ['an enemy was seen by the line', false, 'gun', undefined, { x: 120, y: 0 }],
] as const) {
  test(`one that cannot fight and a broken line where ${what}: ${called ? 'called' : 'left'}`, async () => {
    const s = setup(), h = hands({ x: 30, y: 0 }, { pipe: 5 }), bridge = {};
    useNests(h.looks.memory, s.board, 'mira');
    Object.assign(h.looks, { p: { bridge } });
    h.looks.combat = (async () => ({ tick: 0, health: 250, armour: null, loadedSlot: 1, enemies: [], alerts: [] })) as never;
    await s.lose(lost('pipe', 100, 0, s.clock.t, { behind: 1 } as never));
    if (turret === 'laser') await s.board.laserLooks('lead', [{ x: 105, y: 0, tick: 1, power: true }]);
    else await s.board.turretLooks('lead', [{ x: turret === 'far' ? 150 : 105, y: 0, ammo: 10, tick: 1 }]);
    if (nest) new TeamNests(s.dir, s.board.surface).saw([{ ...nest, worm: false }], 1);
    if (mob) noteMobs(bridge, 10_000, [mob], () => false);
    s.clock.t += 5 * 60_000;
    await s.stand('mira', { x: 30, y: 0 });
    const { m } = mender(s, 'mira', h);
    await m.survey();
    await s.board.losses('mira', (b) => m.judge(b));
    assert.equal(m.calledFor() !== undefined, called);
    const said = (await s.board.list('juno')).messages.filter((p) => p.text.includes('cannot fight'));
    assert.equal(said.length, called ? 0 : 1);
    s.end();
  });
}
