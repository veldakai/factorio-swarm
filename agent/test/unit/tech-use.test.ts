// New technology is put to use: one review for the team, one decision, one upgrade job at a time (tech-use.ts, board.ts, team.ts, driver.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import type { ResearchView } from '../../../rig/src/research.ts';
import { Board } from '../../src/board.ts';
import { CARRY_OPEN_MS, CARRY_TRIES } from '../../src/carry.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { FINISHED_MS, researchDuty } from '../../src/research-duty.ts';
import { Team } from '../../src/team.ts';
import { betterThan, nextReview, REVIEW, REVIEW_EVERY_MS, standing, USE, USE_REST_MS, USE_TRIES } from '../../src/tech-use.ts';
import { createTracer } from '../../src/trace.ts';

const MIN = 60_000, data = loadGameData();
/** 90 technologies as a long game has them: the ones that need the fewest others first. */
const depth = (n: string): number => 1 + Math.max(0, ...data.techs[n]!.prerequisites.map(depth));
const NINETY = Object.keys(data.techs).sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1)).slice(0, 90);
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tech-')), clock = { t: 100 * 3600_000 };
  const open = () => new Board(dir, { now: () => clock.t }), board = open();
  const say = (researched: string[], stands: Record<string, number> = {}, b = board, agent = 'a1') => b.newTech(agent, researched, () => new Map(Object.entries(stands)), () => data);
  const jobs = async (what = REVIEW) => (await board.allTasks('lead')).filter((t) => t.goal.startsWith(what));
  const book = () => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).techs;
  const end = async (what: 'done' | 'failed', reason: string, b = board, agent = 'a1') => { const j = await b.carryJob(agent, true); assert.ok(j, 'a job is there'); const r = await b.complete(j.id, agent, what, reason); assert.ok(r.ok); return j; };
  return { dir, clock, open, board, say, jobs, book, end, over: () => fs.rmSync(dir, { recursive: true, force: true }) };
};

test('a better one is told by the prototypes: speed, tier, reach, what it works on, and whether the game swaps it', () => {
  const how = (b: string, a: string) => betterThan(data.tiers[b]!, data.tiers[a]!, data.tiers);
  assert.equal(how('steel-furnace', 'stone-furnace'), 'in place');
  assert.equal(how('electric-furnace', 'stone-furnace'), 'rebuild');
  assert.equal(how('electric-furnace', 'steel-furnace'), undefined, 'the same speed');
  assert.equal(how('assembling-machine-3', 'assembling-machine-1'), 'in place');
  assert.equal(how('assembling-machine-1', 'assembling-machine-2'), undefined);
  assert.equal(how('foundry', 'assembling-machine-2'), undefined, 'it does other work');
  assert.equal(how('big-mining-drill', 'electric-mining-drill'), 'rebuild');
  assert.equal(how('electric-mining-drill', 'pumpjack'), undefined);
  assert.equal(how('fast-transport-belt', 'transport-belt'), 'in place');
  assert.equal(how('bulk-inserter', 'fast-inserter'), 'in place');
  assert.equal(how('long-handed-inserter', 'inserter'), undefined, 'made for something else');
  assert.equal(how('flamethrower-turret', 'gun-turret'), undefined, 'it needs a fluid');
  assert.equal(how('laser-turret', 'gun-turret'), 'rebuild');
  assert.equal(how('substation', 'medium-electric-pole'), 'rebuild');
  assert.equal(how('substation', 'big-electric-pole'), undefined, 'its wires reach less far');
  assert.equal(how('speed-module-2', 'speed-module'), 'rebuild');
  assert.equal(how('speed-module-2', 'productivity-module'), undefined);
});

test('a new unlock gives exactly one job with two agents at once, and only one of them gets it', async () => {
  const s = setup(), other = s.open();
  s.board.surface = other.surface;
  await s.say(['automation'], { 'assembling-machine-1': 30, 'long-handed-inserter': 3 });
  assert.equal((await s.jobs()).length, 0, 'what is in use everywhere is no job');
  s.clock.t += REVIEW_EVERY_MS;
  const now = ['automation', 'automation-2'], stands = { 'assembling-machine-1': 64, 'long-handed-inserter': 3 };
  await Promise.all([s.say(now, stands), s.say(now, stands, other, 'a2')]);
  const [job, ...more] = await s.jobs();
  assert.equal(more.length, 0);
  assert.match(job!.goal, /^Review the new technology automation-2: .*\n- assembling-machine-2 \(0\.75 speed\), made of .*better than assembling-machine-1 \(0\.5 speed; 64 remembered; swapped where it stands by upgrade\)/);
  const got = await Promise.all([s.board.carryJob('a1', true), other.carryJob('a2', true)]);
  assert.equal(got.filter(Boolean).length, 1);
  s.over();
});

test('a start with 90 researched technologies gives one job, the one that replaces most; the next after 15 minutes and not while one is open', async () => {
  const s = setup(), stands = { 'stone-furnace': 206, 'assembling-machine-1': 64 };
  for (let i = 0; i < 5; i++) await s.say(NINETY, stands, s.open());
  assert.equal((await s.jobs()).length, 1);
  assert.match((await s.jobs())[0]!.goal, /stone-furnace \(1 speed; 206 remembered/);
  s.clock.t += 10 * REVIEW_EVERY_MS;
  await s.say(NINETY, stands, s.open());
  assert.equal((await s.jobs()).length, 1, 'the first is still open');
  await s.end('done', 'NOT NOW steel-furnace: steel goes into rails');
  await s.say(NINETY, stands, s.open());
  assert.equal((await s.jobs()).length, 2);
  await s.end('done', 'NOT NOW: x');
  s.clock.t += REVIEW_EVERY_MS - 1;
  await s.say(NINETY, stands, s.open());
  assert.equal((await s.jobs()).length, 2);
  s.clock.t++;
  await s.say(NINETY, stands, s.open());
  assert.equal((await s.jobs()).length, 3);
  s.over();
});

test('a decision is on the board and is not asked again, also after a restart; what was researched later comes first', async () => {
  const s = setup(), stands = { 'stone-furnace': 206 }, first = ['advanced-material-processing', 'effect-transmission'];
  await s.say(first, stands);
  await s.end('done', 'NOT NOW steel-furnace: electric ones come');
  assert.deepEqual(s.book().said, { 'advanced-material-processing': 'NOT NOW steel-furnace: electric ones come' });
  s.clock.t += REVIEW_EVERY_MS;
  await s.say([...first, 'cliff-explosives'], stands, s.open());
  assert.match((await s.jobs()).at(-1)!.goal, /technology cliff-explosives/);
  await s.end('failed', 'no word');
  for (let i = 0; i < 12; i++) { s.clock.t += REVIEW_EVERY_MS; await s.say([...first, 'cliff-explosives'], stands, s.open()); if ((await s.jobs()).some((t) => t.state === 'open')) await s.end('done', 'NOT NOW x: y'); }
  const asked = (await s.jobs()).map((t) => /technology (\S+):/.exec(t.goal)![1]);
  assert.deepEqual(asked, ['advanced-material-processing', 'cliff-explosives', 'effect-transmission']);
  assert.match(s.book().said['cliff-explosives'], /^no decision: no word/);
  s.over();
});

test('a decision to use it becomes one upgrade job in batches; one that moves nothing rests and is given up; reviews of old ones wait meanwhile', async () => {
  const s = setup(), stands = { 'stone-furnace': 206 }, all = ['advanced-material-processing', 'effect-transmission'];
  await s.say(all, stands);
  await s.end('done', 'USE steel-furnace: iron field; instead of stone-furnace; 206; 1236 steel');
  await s.say(all, stands);
  assert.match((await s.jobs(USE))[0]!.goal, /team decided \(data\): "USE steel-furnace: iron field/);
  s.clock.t += REVIEW_EVERY_MS;
  await s.say(all, stands);
  assert.equal((await s.jobs()).length, 1, 'beacons wait');
  await s.end('done', '20 swapped, 186 left');
  await s.say(all, stands);
  assert.equal((await s.jobs(USE)).length, 2);
  assert.match((await s.jobs(USE))[1]!.goal, /186 old ones were left/);
  assert.ok(await s.board.carryJob('a2', 'unit'), 'the next batch goes on at once');
  await s.board.carryJob('a2', false);
  for (let i = 0; i < USE_TRIES; i++) {
    await s.end('failed', 'waits for steel-plate, needed by rails');
    const n = (await s.jobs(USE)).length;
    s.clock.t += USE_REST_MS - 1;
    await s.say(['advanced-material-processing'], stands);
    assert.equal((await s.jobs(USE)).length, n, 'it rests');
    s.clock.t++;
    await s.say(['advanced-material-processing'], stands);
  }
  assert.equal((await s.jobs(USE)).length, 1 + USE_TRIES);
  assert.match(s.book().said['advanced-material-processing'], /given up: waits for steel-plate, needed by rails/);
  s.over();
});

test('the last batch ends the upgrade; "0 swapped" and a number that does not fall are no progress', async () => {
  const s = setup(), t = ['advanced-material-processing'], stands = { 'stone-furnace': 40 };
  await s.say(t, stands); await s.end('done', 'USE steel-furnace: here'); await s.say(t, stands);
  await s.end('done', '20 swapped, 20 left'); assert.equal(s.book().uses[0].left, 20);
  await s.say(t, stands); await s.end('done', '3 swapped, 20 left'); assert.equal(s.book().uses[0].failed, 1);
  s.clock.t += USE_REST_MS;
  await s.say(t, stands); await s.end('done', '20 swapped, 0 left');
  assert.deepEqual(s.book().uses, []);
  s.over();
});

test('a job for what is carried by hand comes before those of new technology and is not held up by them', async () => {
  const s = setup();
  await s.say(['effect-transmission']);
  await s.board.mallLacks('a1', ['pipe']);
  assert.ok(await s.board.carryJob('a1', true).then((j) => /mall lacks/.test(j!.goal)));
  assert.ok(await s.board.carryJob('a2', true).then((j) => j!.goal.startsWith(REVIEW)));
  await s.board.carryJob('a1', false);
  s.clock.t += CARRY_OPEN_MS;
  await s.board.heartbeat('a2');
  assert.match((await s.board.carryJob('a3', 'unit'))!.goal, /mall lacks/);
  s.over();
});

test('nothing is posted from another planet, and what is remembered is counted by place, the newest sight first', async () => {
  const s = setup(), there = s.open(); there.surface = 'vulcanus';
  await s.say(['effect-transmission'], {}, there);
  assert.equal((await s.jobs()).length, 0);
  const m = new Memory(), e = (name: string, x: number) => ({ name, position: { x, y: 0 } });
  m.remember('around', 'a', { entities: [e('stone-furnace', 1), e('stone-furnace', 3), e('beacon', 9)] }, { tick: 5, wall: 0 });
  m.remember('built', '1,0', e('steel-furnace', 1), { tick: 9, wall: 0 });
  assert.deepEqual([...standing(m, new Map([['3,0', { name: 'gun-turret', tick: 1 }], ['7,0', { name: 'stone-furnace', tick: 1 }]]))].sort(), [['beacon', 1], ['steel-furnace', 1], ['stone-furnace', 2]]);
  s.over();
});

test('an unlock outdone by a better one that is researched too is not asked for when it replaces nothing', () => {
  const book = { first: [], said: {} };
  assert.equal(nextReview(book, ['speed-module', 'speed-module-2'], new Map(), data)!.tech, 'speed-module-2');
  assert.equal(nextReview({ first: [], said: { 'speed-module-2': 'x' } }, ['speed-module', 'speed-module-2'], new Map(), data), undefined);
});

test('a technology of the queue that is over gives one look when the team\'s last is 15 minutes old', async () => {
  let t = 1e9, looks = 0, at = 0;
  const queue = ['a', 'b', 'c', 'd'], rec = {} as any;
  const view = (): ResearchView => ({ current: { name: queue[at]!, progress: 0.1 }, queue: queue.slice(at), available: [], by_action: [], researched: queue.slice(0, at) });
  const duty = researchDuty({ now: () => t, glance: async () => view().current, view: async () => { looks++; return view(); }, packs: async () => [], goals: async () => [], record: async (f) => f(rec) });
  await duty.job(); assert.equal(looks, 1);
  at = 1; t += FINISHED_MS - 1; await duty.job(); assert.equal(looks, 1);
  t += FINISHED_MS; await duty.job(); assert.equal(looks, 2);
  t += FINISHED_MS * 3; await duty.job(); assert.equal(looks, 2, 'nothing more was finished');
});

const charter = { name: 'c', version: 1, text: 'T', profile: {}, goals: [{ id: 'wood-part', title: 'Wood part', kind: 'milestone', children: [{ id: 'wood', title: 'Wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] }] } as unknown as Charter;
/** An hour of play of two agents without a part of their own, whose upgrade can never be finished: every turn costs two minutes and one runOne (one model task). */
const hour = async (o: { order?: boolean; every?: boolean; none?: boolean } = {}) => {
  const s = setup(), from = s.clock.t, turns: { agent: string; what: string; goal: string }[] = [], ctl = new AbortController();
  const unit = await s.board.ensureTask('wood-part: Wood part', 'team');
  await s.board.claimTask(unit.id, 'juno');
  const names = ['ada', 'pax'], waiting = new Map<string, { at: number; go: () => void }>();
  const pass = (who: string, ms: number) => new Promise<void>((go) => {
    waiting.set(who, { at: s.clock.t + ms, go });
    if (waiting.size < names.length) return;
    const [next, w] = [...waiting].sort(([, a], [, b]) => a.at - b.at)[0]!;
    s.clock.t = w.at;
    if (s.clock.t - from >= 60 * MIN) { ctl.abort(); for (const x of waiting.values()) x.go(); return; }
    waiting.delete(next); w.go();
  });
  await Promise.all(names.map(async (agent) => {
    const board = s.open(), memory = new Memory(), tick = () => 5000 + Math.round((s.clock.t - from) * 0.06);
    if (!o.none) memory.remember('technologies', 'me', { current: null, queue: [], researched: NINETY }, { tick: 1, wall: 0 });
    memory.remember('around', 'x', { entities: Array.from({ length: 206 }, (_, i) => ({ name: 'stone-furnace', position: { x: 2 * i, y: 0 } })) }, { tick: 1, wall: 0 });
    const team = new Team({ board, agent, charter, memory, now: () => s.clock.t });
    await runCharter({
      agent, charter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick() }, team, signal: ctl.signal,
      stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 30_000 }, sleep: (ms) => pass(agent, Math.max(ms, 1000)),
      ...(o.order ? { orders: async () => ['p9: NOW all: build a wall'] } : {}),
      runOne: async (goal) => {
        const what = goal.includes('Your build job for the team') ? 'use' : goal.includes('A job for you alone in the team') ? 'review' : /this order/.test(goal) ? 'order' : 'other';
        turns.push({ agent, what, goal });        await board.heartbeat('juno');
        await pass(agent, 2 * MIN);
        if (what === 'review') { const id = /\((t\d+)\)/.exec(goal)![1]!; await board.complete(id, agent, 'done', o.every || goal.includes('advanced-material-processing-2:') ? 'USE steel-furnace: iron field; instead of stone-furnace; 206; steel' : 'NOT NOW x: the bottleneck is elsewhere'); }
        return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', claim: { status: 'blocked', reason: 'no steel' }, messages: [] } as any;
      },
    });
  }));
  const jobs = [...await s.jobs(), ...await s.jobs(USE)], said = s.book()?.uses;
  s.over();
  return { turns, jobs, said };
};

test('an hour with an upgrade that can never be finished: a few turns, then it rests; the worst is when none of them can', async () => {
  const count = (h: Awaited<ReturnType<typeof hour>>) => (what: string) => h.turns.filter((t) => t.what === what).length;
  const r = await hour(), n = count(r), worst = count(await hour({ every: true })), none = await hour({ none: true });
  console.log(`ℹ model turns of two agents in the hour: without ${none.turns.length}; with ${r.turns.length}, of them review ${n('review')}, upgrade ${n('use')}; every upgrade impossible: review ${worst('review')}, upgrade ${worst('use')}`);
  assert.equal(n('use'), CARRY_TRIES);
  assert.equal(n('review'), 4, 'one in 15 minutes');
  assert.equal(worst('use'), 4 * CARRY_TRIES);
  assert.equal(worst('review'), 4);
  assert.equal(new Set(r.turns.filter((t) => t.what === 'use').map((t) => t.agent)).size, 1);
  assert.match(r.said[0].why, /not built in 4 turns/);
  assert.match(r.turns.find((t) => t.what === 'review')!.goal, /Look, decide, and say in chat/);
});

test('with an order of the owner nobody is given a review or an upgrade', async () => {
  const r = await hour({ order: true });
  assert.ok(r.turns.some((t) => t.what === 'order'));
  const first = r.turns.findIndex((t) => t.what === 'review' || t.what === 'use');
  assert.ok(first < 0 || r.turns.slice(0, first).filter((t) => t.what === 'order').length >= 5, 'only once the order rests');
});
