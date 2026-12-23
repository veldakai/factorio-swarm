// A broken belt, pipe or pole is mended at once by one agent, whatever ordinary order it has: who is called and when, what the coded
// call does, what the model and the chat hear. The first test replays 2026-12-23, 20:21 (places and times from the board and the traces).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, type LossBook } from '../../src/board.ts';
import { claimGroup, QUIET_MS, type Crew, type Loss } from '../../src/losses.ts';
import { calls, say, ScriptedModel } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { fakeHands } from './helpers.ts';
import { callFor, CALL_QUIET_MS, CALL_RESTS_MS, lineMender, NEXT_AGENT_MS, overdueLine, STANDS_MS, TURRETS_HOLD, type LineMenderOptions } from '../../src/losses-line.ts';

const KIND: Record<string, string> = { 'gun-turret': 'ammo-turret', 'small-electric-pole': 'electric-pole', pumpjack: 'mining-drill', 'stone-wall': 'wall' };
const lost = (name: string, x: number, y: number, at: number, more: Partial<Loss> = {}): Loss => ({ name, kind: KIND[name] ?? name, x, y, tick: 1, at, direction: 0, near: true, ...more });
type Pos = { x: number; y: number };

function setup(t0 = 10_000_000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-')), clock = { t: t0 };
  const board = new Board(dir, { now: () => clock.t });
  return {
    dir, board, clock,
    lose: (...l: Loss[]) => board.losses('lead', (b) => { b.list.push(...l); }),
    stand: (agent: string, p: Pos, more: { alive?: boolean; fighting?: boolean } = {}) => board.standing(agent, { ...p, alive: true, ...more }),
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
    looks: { memory: new Memory(), combat: async () => ({ tick: 0, enemies: [], alerts: [] }), inventory: async () => ({ ok: true, value: Object.entries(bag).map(([name, count]) => ({ name, count })) }), changed: () => {} },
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

test('20:21 replayed: the belts of the copper ore go to mira as she passes, the crude pipe to the nearest of the others, turrets wait', async () => {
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
  assert.deepEqual(log, ['21:16 mira: transport-belt, transport-belt', '21:50 juno: pipe, pipe-to-ground, pipe, pipe, pipe']);
  assert.deepEqual((await s.open()).map((l) => l.name), ['gun-turret']);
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
  await s.stand('kit', { x: 80, y: 0 });
  await s.stand('zoe', { x: 120, y: 0 });
  assert.ok((await s.board.postHuman('human:lead', 'kit', ['URGENT, put the pole back at 0.5, 0.5.'])).ok);
  assert.equal(await s.call('zoe'), undefined, 'kit is sent to this very pole');
  assert.ok((await s.board.postHuman('human:lead', 'kit', ['Build the mall.'])).ok);
  await s.stand('mira', { x: 5, y: 0 });
  await s.stand('juno', { x: 10, y: 0 }, { fighting: true });
  await s.stand('otto', { x: 12, y: 0 }, { alive: false });
  await s.stand('kit', { x: 80, y: 0 });
  for (const a of ['mira', 'juno', 'otto', 'zoe']) assert.equal(await s.call(a), undefined, a);
  s.clock.t = t0 + NEXT_AGENT_MS - 1;
  await s.stand('juno', { x: 10, y: 0 }, { fighting: true });
  assert.equal(await s.call('zoe'), undefined, 'kit still has its time');
  s.clock.t = t0 + NEXT_AGENT_MS;
  await s.stand('juno', { x: 10, y: 0 }, { fighting: true });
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
  await s.board.chests('lead', () => [{ name: 'iron-chest', x: 30.5, y: 0.5, items: { pipe: 40 }, tick: 9000 }, { name: 'iron-chest', x: 300.5, y: 0.5, items: { pipe: 900 }, tick: 9000 }]);
  const h = hands({ x: 0, y: 0 }, {}, false), k = mender(s, 'kit', h);
  await s.stand('kit', { x: 0, y: 0 });
  await s.stand('mira', { x: -200, y: 0 });
  const line = await k.turn();
  assert.match(line!, /still open: 1 pipe round 101, 1 \(the parts are missing; missing 1 pipe: missing 1 iron plate; nearest: 40 pipe in the iron-chest at 30\.5, 0\.5/);
  assert.match(line!, /call rebuild_losses with x 101, y 1, radius \d+; it takes a minute\. Then your order or goal goes on\.$/);
  assert.deepEqual(h.did, ['craft 1 pipe']);
  s.clock.t += CALL_RESTS_MS[0]!;
  await s.stand('kit', { x: 0, y: 0 });
  await s.stand('mira', { x: -200, y: 0 });
  assert.equal(await s.call('kit'), undefined, 'it failed: mira is asked first');
  assert.deepEqual(await s.call('mira'), ['pipe']);
  await s.board.losses('mira', (b) => { for (const l of b.list) { delete l.by; delete l.call; } });
  let calls = 1;
  for (let i = 0; i < 400; i++) { // over an hour of the same: the loss leaves the list after one
    s.clock.t += 5000;
    await s.stand('kit', { x: 0, y: 0 });
    if (await k.turn()) calls++;
  }
  assert.equal(calls, CALL_RESTS_MS.length + 1);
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
  s.end();
});

test('a run in the middle of a long tool: the tool ends, the call goes out before the next model step, and the same task goes on', async () => {
  const s = setup(Date.now()), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-run-'));
  s.clock.t = Date.now();
  const board = new Board(s.dir);
  const h = fakeHands().hands as unknown as Record<string, unknown>;
  const walks: Pos[] = [];
  const breaks = () => board.losses('lead', (b) => { b.list.push(lost('transport-belt', 100.5, 0.5, Date.now() - 60_000)); });
  let end = () => {};
  Object.assign(h, {
    self: async () => ({ position: { x: 0, y: 0 }, crafting: [], tick: 100, inventory: [], reach: { build: 10, reach: 10 }, opened: 'none', cursor: null }),
    releaseAll: async () => { end(); }, nearby: async () => [],
    // the first walk is the model's and would never end; the second is the coded one
    walkTo: async (p: Pos) => { walks.push(p); if (walks.length > 1) return { ok: false, reason: 'no path' }; await breaks(); await new Promise<void>((r) => { end = r; }); return { ok: false, reason: 'released' }; },
  });
  const combat = async () => ({ tick: 100, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 50, loadedSlot: 1, selectedSlot: 1, spare: 50, armour: null, alerts: [], turrets: [], enemies: [] });
  const heard: string[] = [];
  const last = async (m: { messages: { content: unknown }[] }) => { heard.push(JSON.stringify(m.messages)); return say('done'); };
  const model = new ScriptedModel([calls([['walk_to', { x: 200, y: 0 }]]), last as never]);
  await executeRun({ agent: 'kit', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 3, stay: true } as never, {
    model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), board, lossEveryMs: 50,
    connect: async () => ({ hands: h as never, close: () => {}, memory: new Memory(), tick: async () => 100, combat: combat as never, losses: async () => ({ tick: 100, position: { x: 0, y: 0 }, lost: [], hot: [], places: [] }) }) });
  assert.deepEqual(walks.map((p) => p.x), [200, 100.5]);
  assert.match(heard[0]!, /stopped: something needs you at once/);
  assert.match(heard[0]!, /Biters had broken 1 transport-belt round 101, 1, .*still open.*could not walk there: no path.*Then your order or goal goes on/);
  fs.rmSync(dir, { recursive: true, force: true });
  s.end();
});
