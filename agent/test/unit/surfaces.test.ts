// Agents on another planet or aboard a platform: the board, the records and the duties are those of the surface each agent is on.
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import type { Place } from '../../../rig/src/place.ts';
import { Board } from '../../src/board.ts';
import { boardBoilerTeam } from '../../src/upkeep.ts';
import { PLACED } from '../../src/board-surface.ts';
import { Details } from '../../src/details.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { attackWatch } from '../../src/fight-tool.ts';
import { Ownership } from '../../src/ownership.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { readResume, ResumeKeeper } from '../../src/resume.ts';
import { executeRun } from '../../src/run.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';
import { unbuildable } from '../../src/unbuildable.ts';
import { awayText, orderFrom, Whereabouts } from '../../src/whereabouts.ts';
import { callFor } from '../../src/losses-line.ts';
import { lossTracker } from '../../src/losses.ts';
import { knownNests, TeamNests, useNests } from '../../src/losses-nests.ts';
import { ownPlaces } from '../../src/own-places.ts';
import { Team } from '../../src/team.ts';
import { defaultTools } from '../../src/tools.ts';

const VULCANUS: Place = { surface: 'vulcanus' }, HOME: Place = { surface: 'nauvis' }, SHIP: Place = { surface: 'platform-1', platform: 'Lab', over: 'nauvis' };
const armed = (x: number, y: number) => ({ x, y, alive: true, armed: true, foes: false });

/** One board file and a Board per agent, as each process has its own. */
function team(...names: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfaces-')), clock = { t: 1_000_000 };
  const boards = names.map((n) => { const board = new Board(dir, { now: () => clock.t }); return { board, at: new Whereabouts({ agent: n, board }) }; });
  const go = async (i: number, p: Place) => { boards[i]!.at.now(p); await boards[i]!.at.settled; };
  const file = () => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'));
  return { dir, clock, boards: boards.map((b) => b.board), go, file, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('an attack on Nauvis calls nobody who is on Vulcanus or aboard, however near the numbers are; one on Vulcanus calls the agent there', async () => {
  const t = team('juno', 'kit', 'mira'), [juno, kit, mira] = t.boards as [Board, Board, Board];
  await t.go(1, VULCANUS); await t.go(2, SHIP);
  await kit.standing('kit', armed(500, 500)); await mira.standing('mira', armed(500, 500));
  const place = { x: 500, y: 500, name: 'boiler', tick: 10 };
  const far = await juno.answerAttack('juno', place, 'entity_under_attack', armed(320, 500));
  assert.equal(far.by, 'juno');
  assert.equal(far.others, false, 'nobody else is on Nauvis');
  assert.deepEqual((await kit.attackLook('kit', [], armed(500, 500))).calls, []);
  assert.deepEqual((await mira.attackLook('mira', [], armed(500, 500))).calls, []);
  const there = await kit.answerAttack('kit', { ...place, x: 501 }, 'entity_under_attack', armed(500, 500));
  assert.equal(there.by, 'kit');
  assert.equal(t.file().attacks.length, 1);
  assert.equal(t.file().surfaces.vulcanus.attacks.length, 1);
  t.end();
});

test('losses, claims, requests, chests, turrets, reservations and positions stay on their surface', async () => {
  const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board];
  await t.go(1, VULCANUS);
  await juno.standing('juno', armed(1, 1)); await kit.standing('kit', armed(1, 1));
  const lost = { name: 'gun-turret', kind: 'ammo-turret', x: 5, y: 5, tick: 1, at: t.clock.t };
  await juno.losses('juno', (b) => { b.list.push(lost); });
  await juno.request('juno', 'need: 20 coal');
  await juno.turretLooks('juno', [{ x: 5, y: 5, ammo: 0, tick: 1 }]);
  await juno.chests('juno', () => [{ name: 'iron-chest', x: 3, y: 3, tick: 1, items: { coal: 5 } } as any]);
  assert.ok((await juno.claimArea('juno', { x1: 0, y1: 0, x2: 9, y2: 9 }, 'smelter')).ok);
  assert.deepEqual(await juno.claimFuel('juno', ['a@1,1'], 60_000), ['a@1,1']);

  assert.deepEqual(await kit.losses('kit', (b) => b.list), []);
  assert.deepEqual((await kit.list('kit')).requests, []);
  assert.deepEqual((await kit.list('kit')).claims, []);
  assert.deepEqual(await kit.chests('kit', (l) => l), []);
  assert.deepEqual(await kit.teamPlaces('kit'), []);
  assert.equal((await kit.turretLooks('kit', [])).length, 0);
  assert.ok((await kit.check('kit', [{ x1: 4, y1: 4, x2: 5, y2: 5 }], 'place')).ok, 'a claim on Nauvis closes nothing on Vulcanus');
  assert.deepEqual(await kit.claimFuel('kit', ['a@1,1'], 60_000), ['a@1,1']);
  assert.equal(await kit.turretJob('kit', true), 'kit');
  assert.equal(await juno.turretJob('juno', true), 'juno');
  assert.equal(juno.lastRequest('juno')?.text, 'need: 20 coal');
  assert.equal(kit.lastRequest('juno'), undefined);
  assert.equal((await juno.losses('juno', (b) => b.list)).length, 1);
  t.end();
});

test('a starved plant is kept per surface: the same place on two planets is two plants', async () => {
  const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board];
  await t.go(1, VULCANUS);
  const at = { x: 5, y: 5 };
  await boardBoilerTeam(juno, 'juno', async () => 1).ranDry!([{ position: at, tick: 1 }]);
  assert.deepEqual(await boardBoilerTeam(kit, 'kit', async () => 1).wereDry!(), []);
  assert.equal(await boardBoilerTeam(kit, 'kit', async () => 1).starved!(at, at), true);
  assert.equal(await boardBoilerTeam(juno, 'juno', async () => 1).starved!(at, at), true);
  assert.equal(t.file().starved.length, 1);
  assert.equal(t.file().surfaces.vulcanus.starved.length, 1);
  t.end();
});

test('an agent that leaves lets go of what it held at home, and a shared task does not wait for it', async () => {
  const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board];
  const unit = await juno.post('build smelting'), all = await juno.ensureTask('keep the power up', 'lead', true);
  await kit.claimTask(unit.id, 'kit'); await kit.claimTask(all.id, 'kit'); await juno.claimTask(all.id, 'juno');
  await kit.claimArea('kit', { x1: 0, y1: 0, x2: 9, y2: 9 }, 'smelter');
  await kit.request('kit', 'need: 20 coal'); await kit.turretJob('kit', true);
  await juno.standing('juno', armed(190, 0)); await kit.standing('kit', armed(0, 0));
  assert.equal((await juno.answerAttack('juno', { x: 0, y: 0, name: 'boiler', tick: 1 }, 'entity_under_attack', armed(190, 0))).by, 'kit');
  await t.go(1, SHIP);
  const s = t.file();
  assert.deepEqual([s.claims, s.requests, s.turretJob, s.where.kit, s.away], [[], [], undefined, undefined, { kit: 'platform-1' }]);
  assert.equal(s.tasks[0].state, 'open');
  assert.match(s.tasks[0].reason, /kit left for platform-1/);
  assert.equal((await juno.answerAttack('juno', { x: 0, y: 0, name: 'boiler', tick: 2 }, 'entity_under_attack', armed(190, 0))).by, 'juno');
  const done = await juno.complete(all.id, 'juno', 'done', 'all fed');
  assert.ok(done.ok && done.task.state === 'done');
  await t.go(1, HOME);
  assert.deepEqual(t.file().away, {});
  await kit.standing('kit', armed(0, 0));
  assert.deepEqual(await juno.teamPlaces('juno'), [{ x: 0, y: 0 }]);
  t.end();
});

test('messages and plans from elsewhere name their surface; the coded lines of another surface are not taken for this one', async () => {
  const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board];
  await t.go(1, VULCANUS);
  await kit.message('kit', 'all', 'Belt jam at 3, 4: back.');
  await juno.message('juno', 'all', 'boiler-dry 1,2: bring coal');
  await juno.post('refuel the boilers at 44, 44'); await kit.post('fill the foundry at 9, 9');
  assert.deepEqual([juno, kit].map((b) => b.surface), ['nauvis', 'vulcanus']);
  assert.deepEqual((await juno.list('juno')).tasks.map((x) => x.goal), ['refuel the boilers at 44, 44']);
  assert.deepEqual((await kit.list('kit')).tasks.map((x) => x.goal), ['fill the foundry at 9, 9']);
  assert.doesNotMatch(await kit.summary('kit'), /44/);
  await kit.addPlan('kit', 'foundries', { x1: 0, y1: 0, x2: 9, y2: 9 });
  assert.equal((await juno.list('juno')).messages[0]!.text, 'On vulcanus: Belt jam at 3, 4: back.');
  assert.equal((await kit.list('kit')).messages[0]!.text, 'On nauvis: boiler-dry 1,2: bring coal');
  assert.equal(juno.events('message').length, 1);
  assert.match((await juno.planLines('juno')).join(), /from kit on vulcanus \(0,0\)-\(9,9\)/);
  t.end();
});

test('a human order to an agent on Vulcanus asks for no place on Nauvis', async () => {
  const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board];
  await juno.postHuman('human:owner', 'kit', ['build foundries at 40, 40']);
  const asked = () => juno.losses('juno', (b) => b.ordered!('kit', { x: 40, y: 40 }));
  assert.equal(await asked(), true);
  await t.go(1, VULCANUS);
  assert.equal(await asked(), true, 'given at home: its places stay on Nauvis when kit travels');
  assert.equal(await kit.losses('kit', (b) => b.ordered!('kit', { x: 40, y: 40 })), false, 'and are none on Vulcanus');
  await juno.postHuman('human:owner', 'kit', ['build foundries at 60, 60']); // kit is on Vulcanus now
  const at60 = (b: Board, n: string) => b.losses(n, (l) => l.ordered!('kit', { x: 60, y: 60 }));
  assert.deepEqual([await at60(juno, 'juno'), await at60(kit, 'kit')], [false, true]);
  await t.go(1, HOME);
  assert.equal(await at60(kit, 'kit'), false, 'an order for Vulcanus is none for Nauvis on the way back');
  t.end();
});

test('an order given at home that says to travel stays the agent\'s after it arrived: whole, open, urgent, and its places count where it names them', async () => {
  const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board];
  const r = await juno.postHuman('human:owner', 'kit', ['URGENT fly to Vulcanus, then build a smelter at 10, 20']);
  assert.ok(r.ok);
  const id = r.posted[0]!.id, before = await kit.orders('kit');
  assert.equal(kit.placesElsewhere(id), undefined);
  await kit.orderRunning('kit', id);
  await t.go(1, SHIP); await t.go(1, VULCANUS);
  assert.deepEqual((await kit.orders('kit')).map((p) => [p.id, p.text]), before.map((p) => [p.id, p.text]), 'the same id and text: a running task for it is not ended');
  assert.deepEqual((await kit.posted('kit')).map((p) => p.id), [id]);
  assert.equal(kit.placesElsewhere(id), 'nauvis');
  assert.equal(await kit.losses('kit', (b) => b.ordered!('kit', { x: 10, y: 20 })), true, 'it names Vulcanus: its places count here');
  await kit.standing('kit', armed(500, 500));
  assert.equal((await kit.losses('kit', (b) => b.who!)).find((w) => w.name === 'kit')!.urgent, true, 'it still holds the agent');
  assert.ok((await kit.orderTaskEnded(id, 'kit', { status: 'done', reason: 'the smelter runs' }, r.posted[0]!.text)).ok);
  assert.deepEqual(await kit.orders('kit'), []);
  t.end();
});

test('an urgent order given at home holds its agent from an attack on Vulcanus also when the numbers of its place are near', async () => {
  const t = team('juno', 'kit', 'mira'), [juno, kit, mira] = t.boards as [Board, Board, Board];
  await juno.postHuman('human:owner', 'kit', ['URGENT rebuild the wall at 100, 0']);
  await t.go(1, VULCANUS); await t.go(2, VULCANUS);
  await kit.standing('kit', armed(20, 0)); await mira.standing('mira', armed(290, 0));
  const v = await kit.answerAttack('kit', { x: 100, y: 0, name: 'boiler', tick: 1 }, 'entity_under_attack', armed(20, 0));
  assert.equal(v.by, 'mira');
  t.end();
});

test('alarm areas of an order count on the surface it was given for', async () => {
  const t = team('juno', 'kit', 'mira'), [juno, kit, mira] = t.boards as [Board, Board, Board];
  const area = { x1: -30, y1: -30, x2: 30, y2: 30 }, attack = { x: 100, y: 0, name: 'boiler', tick: 1 };
  await juno.postHuman('human:owner', 'kit', ['hold the middle'], false, [area]);
  await kit.standing('kit', armed(60, 0)); await mira.standing('mira', armed(200, 0));
  assert.equal((await kit.answerAttack('kit', attack, 'entity_under_attack', armed(60, 0))).by, 'mira');
  assert.match(await kit.summary('kit'), /Alarms call you only inside/);
  await t.go(1, VULCANUS); await t.go(2, VULCANUS);
  await kit.standing('kit', armed(60, 0)); await mira.standing('mira', armed(200, 0));
  assert.equal((await kit.answerAttack('kit', attack, 'entity_under_attack', armed(60, 0))).by, 'kit');
  assert.doesNotMatch(await kit.summary('kit'), /Alarms call you only inside/);
  t.end();
});

test('the task text says where the places of an order are, and the order itself is unchanged', async () => {
  const prompts: string[] = [], ended: string[] = [], ctl = new AbortController();
  await runCharter({
    agent: 'kit', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ctl.signal, stay: { waitMs: 0 },
    orders: async () => (ended.length ? [] : ['p1: NOW kit: fly to Vulcanus and build at 10, 20']), orderPlace: (id) => (id === 'p1' ? orderFrom('nauvis', VULCANUS, 'NOW kit: fly to Vulcanus and build at 10, 20') : undefined),
    orderEnded: async (id, _c, text) => { ended.push(`${id} ${text}`); ctl.abort(); },
    runOne: async (goal) => { prompts.push(goal); if (prompts.length > 5) ctl.abort(); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', claim: { status: 'done', reason: 'built' }, messages: [] } as any; },
  });
  assert.match(prompts[0]!, /Your task now is this order[^\n]*fly to Vulcanus and build at 10, 20"\. You are on Vulcanus now\. This order is still yours\./);
  assert.deepEqual(ended, ['p1 NOW kit: fly to Vulcanus and build at 10, 20']);
  assert.match(orderFrom('platform-1', HOME), /files it under aboard a space platform/);
});

test('an order that names no planet is not said to be for any: the agent asks or looks; a named one holds; the ship is mentioned', () => {
  const unnamed = orderFrom('nauvis', VULCANUS, 'NOW kit: build the base there');
  assert.match(unnamed, /^You are on Vulcanus now\. This order is still yours, but the planet of its places is not named .*ask or look before you act/);
  assert.doesNotMatch(unnamed, /given for|positions are there|ship/);
  assert.match(orderFrom('nauvis', VULCANUS, 'NOW kit: fly with the ship, build the base there'), /not named.*the ship is bound for may be taken, if you can see that in your own client\.$/);
  const named = orderFrom('nauvis', VULCANUS, 'NOW kit: fly to Vulcanus and build at 10, 20');
  assert.match(named, /It names Vulcanus: take its places to be on the planet it names/);
  assert.doesNotMatch(named, /not named|under Nauvis/);
});

test('a whole run: an order given at home without a planet says so beside it on Vulcanus', { timeout: 60_000 }, async () => {
  const r = await wholeRun({ place: VULCANUS, seconds: 10, order: 'build the base there' });
  assert.match(r.sent[0]!, /build the base there.{0,80}the planet of its places is not named/);
});

test('a death on another surface is told as out of reach by the driver', async () => {
  const memory = new Memory(), prompts: string[] = [], ctl = new AbortController();
  memory.remember('death', 'me', { tick: 90, at: { x: 1, y: 1 }, surface: 'vulcanus', enemies: {}, cause: 'cause unknown', corpse: { x: 2, y: 1 }, respawnS: 10 }, { tick: 90, wall: 1 });
  await runCharter({
    agent: 'kit', charter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ctl.signal, stay: { waitMs: 0 },
    death: { check: async () => undefined } as never,
    runOne: async (goal) => { prompts.push(goal); ctl.abort(); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', claim: { status: 'done', reason: 'ok' }, messages: [] } as any; },
  });
  assert.match(prompts[0]!, /on vulcanus, and you are on nauvis now: it cannot be reached on foot/);
});

test('a new map drops the records of every surface, also when only one away from home shows it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfaces-owned-')), own = new Ownership(dir, 'kit'), other = new Ownership(dir, 'juno');
  own.record('lab', { x: 1, y: 1 }, 100);
  own.moveTo('vulcanus'); own.record('foundry', { x: 1, y: 1 }, 5000);
  other.moveTo('vulcanus'); other.record('foundry', { x: 9, y: 9 }, 5000);
  assert.equal(new Ownership(dir, 'kit').validate(5000), 0, 'the same map');
  const back = new Ownership(dir, 'kit');
  assert.equal(back.validate(200), 2);
  assert.equal(back.count(), 0);
  back.moveTo('vulcanus');
  assert.equal(back.count(), 0);
  assert.deepEqual(fs.readdirSync(dir), ['owned-juno@vulcanus.json'], 'a teammate drops its own');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('with all agents away an order to all waits for each of them', async () => {
  const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board];
  await juno.list('juno'); await kit.list('kit');
  await t.go(0, VULCANUS); await t.go(1, VULCANUS);
  const r = await juno.addPlan('human:owner', 'NOW: fuel every drill'); assert.ok(r.ok);
  const closed = () => t.file().plans[0].closedAt !== undefined;
  await juno.report(r.plan.id, 'juno', 'done', 'fuelled');
  assert.equal(closed(), false);
  await kit.report(r.plan.id, 'kit', 'done', 'fuelled');
  assert.equal(closed(), true);
  t.end();
});

test('an order to all is closed when everybody at home has reported it; one that is away is not waited for', async () => {
  const t = team('juno', 'kit', 'mira'), [juno, kit, mira] = t.boards as [Board, Board, Board];
  for (const [b, n] of [[juno, 'juno'], [kit, 'kit'], [mira, 'mira']] as const) await b.list(n);
  const post = async () => { const r = await juno.addPlan('human:owner', 'NOW: fuel every drill'); assert.ok(r.ok); return r.plan.id; };
  const closed = (id: string) => t.file().plans.find((p: { id: string }) => p.id === id).closedAt !== undefined;
  const first = await post();
  await juno.report(first, 'juno', 'done', 'fuelled'); await kit.report(first, 'kit', 'done', 'fuelled');
  assert.equal(closed(first), false, 'mira is at home and has not said');
  await t.go(2, VULCANUS);
  const second = await post();
  await juno.report(second, 'juno', 'done', 'fuelled');
  assert.equal(closed(second), false);
  await kit.report(second, 'kit', 'done', 'fuelled');
  assert.equal(closed(second), true);
  t.end();
});

test('the end of a stage waits for the word of a teammate at home, not of one that is away', async () => {
  const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board];
  const shared: Charter = { name: 's', version: 1, text: 'x', profile: {}, goals: [{ id: 'run', title: 'All fuelled', kind: 'milestone', shared: true, children: [{ id: 'fuel', title: 'Drills with coal', kind: 'task', check: fuel }] }] } as never;
  const mk = (board: Board, agent: string) => new Team({ board, agent, charter: shared, now: () => t.clock.t });
  const a = mk(juno, 'juno'), b = mk(kit, 'kit');
  assert.equal(a.units[0]!.mode, 'shared', JSON.stringify(a.units));
  assert.equal((await a.assign(new Map())).kind, 'work'); assert.equal((await b.assign(new Map())).kind, 'work');
  assert.match((await a.completion([])).waiting.join(), /no fresh verdict from kit/);
  await t.go(1, SHIP);
  assert.deepEqual(await a.completion([]), { open: [], waiting: [] });
  await t.go(1, HOME);
  assert.match((await a.completion([])).waiting.join(), /no fresh verdict from kit/);
  t.end();
});

/** A belt broken a minute ago, on the page of this agent's surface. */
const breakLine = (b: Board, by: string, at: number) => b.losses(by, (l) => { l.list.push({ name: 'transport-belt', kind: 'transport-belt', x: 50, y: 0, tick: 1, at, direction: 0, near: true }); });
const callOf = (b: Board, n: string) => b.losses(n, (l) => callFor(l, n)?.map((x) => x.name));
for (const [there, name] of [[VULCANUS, 'Nauvis'], [HOME, 'Vulcanus']] as const) {
  test(`a broken line on ${name} calls nobody of the other surface, however near the numbers are`, async () => {
    const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board];
    await t.go(there === HOME ? 0 : 1, VULCANUS);
    await breakLine(juno, 'juno', t.clock.t - 60_000);
    await juno.standing('juno', armed(190, 0)); await kit.standing('kit', armed(50, 1));
    assert.equal(await callOf(kit, 'kit'), undefined);
    assert.deepEqual(await callOf(juno, 'juno'), ['transport-belt'], 'the only one there goes, at once');
    t.end();
  });
}

test('a call for a broken line is given back whole by the agent that leaves, and the next one is called', async () => {
  const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board];
  await breakLine(juno, 'juno', t.clock.t - 60_000);
  await juno.standing('juno', armed(190, 0)); await kit.standing('kit', armed(50, 1));
  assert.deepEqual(await callOf(kit, 'kit'), ['transport-belt']);
  assert.deepEqual([t.file().losses[0].by, t.file().losses[0].call], ['kit', true]);
  await t.go(1, SHIP);
  const l = t.file().losses[0];
  assert.deepEqual([l.by, l.call, l.byAt, l.since], [undefined, undefined, undefined, undefined]);
  assert.deepEqual(await callOf(juno, 'juno'), ['transport-belt']);
  t.end();
});

test('a read of another surface than the list\'s is on no page', async () => {
  const t = team('juno'), [juno] = t.boards as [Board], memory = new Memory();
  let surface = 'platform-1', during: (() => Promise<void>) | undefined;
  const read = async () => { await during?.(); return { tick: 100, surface, position: { x: 0, y: 0 }, hot: [{ x: 5, y: 5 }], places: [], lost: [{ name: 'boiler', kind: 'boiler', x: 5, y: 5, tick: 90 }] }; };
  const tracker = () => lossTracker({ board: juno, agent: 'juno', memory, read, now: () => t.clock.t });
  await tracker().fresh(); // aboard already, and no look has shown it yet
  assert.deepEqual((t.file().losses ?? []), []);
  surface = 'nauvis';
  during = () => t.go(0, VULCANUS); // the move is noticed while the read is under way
  await tracker().fresh();
  assert.deepEqual([t.file().losses ?? [], t.file().surfaces?.vulcanus?.losses ?? []], [[], []]);
  during = undefined;
  await t.go(0, HOME);
  await tracker().fresh();
  assert.equal(t.file().losses.length, 1);
  t.end();
});

test('nests, and what is ours for a long walk, are those of the agent\'s own surface', async () => {
  const t = team('juno', 'kit'), [juno, kit] = t.boards as [Board, Board], memory = new Memory();
  memory.remember('threats', 'me', { nests: [{ x: 9, y: 9, worm: false }] }, { tick: 1, wall: 0 });
  new TeamNests(t.dir).add(memory, 1);
  assert.equal(new TeamNests(t.dir, 'nauvis').list().length, 1);
  assert.equal(new TeamNests(t.dir, 'gleba').list().length, 0);
  const away = new Memory(); // what gathering keeps away from: the team's nests of the planet the agent is on
  for (const [surface, n] of [['nauvis', 1], ['vulcanus', 0]] as const) {
    useNests(away, { dir: t.dir, surface, losses: juno.losses.bind(juno) }, 'juno');
    assert.equal(knownNests(away).length, n, surface);
  }
  memory.remember('at', 'a', { name: 'iron-chest', position: { x: 400, y: 0 } }, { tick: 1, wall: 0 });
  await juno.chests('juno', () => [{ name: 'steel-chest', x: 500, y: 0, tick: 1, items: { coal: 50 } } as any, { name: 'steel-chest', x: 20, y: 0, tick: 1, items: { coal: 50 } } as any]);
  await juno.turretLooks('juno', [{ x: 600, y: 0, ammo: 5, tick: 1 }]);
  const own = new Ownership(t.dir, 'kit'), places = ownPlaces({ agent: 'kit', memory, board: kit, own });
  own.record('lab', { x: 700, y: 0 });
  const ask = async () => [await places.own('iron-chest', { x: 400, y: 0 }), await places.own('steel-chest', { x: 500, y: 0 }), await places.own('gun-turret', { x: 600, y: 0 }), await places.own('lab', { x: 700, y: 0 }), !!(await places.nearer({ x: 500, y: 0 }, { x: 0, y: 0 }))];
  assert.deepEqual(await ask(), [true, true, true, true, true]);
  await t.go(1, VULCANUS); memory.moveTo('vulcanus'); own.moveTo('vulcanus');
  assert.deepEqual(await ask(), [false, false, false, false, false]);
  t.end();
});

test('a board file from before surfaces is Nauvis, unchanged as long as nobody leaves', async () => {
  const t = team('juno'), [juno] = t.boards as [Board];
  const old = { seq: 4, tasks: [], claims: [], messages: [], agents: ['juno'], requests: [{ id: 'r1', from: 'kit', text: 'need: coal', state: 'open', at: t.clock.t }], losses: [{ name: 'lab', kind: 'lab', x: 1, y: 1, tick: 1, at: t.clock.t }], turrets: [{ x: 1, y: 1, ammo: 5, tick: 1, at: t.clock.t }] };
  fs.writeFileSync(path.join(t.dir, 'board.json'), JSON.stringify(old));
  assert.equal((await juno.list('juno')).requests.length, 1);
  assert.equal((await juno.losses('juno', (b) => b.list)).length, 1);
  assert.ok(!('surfaces' in t.file()) && !('away' in t.file()));
  await t.go(0, VULCANUS); await t.go(0, HOME);
  assert.equal(t.file().turrets.length, 1);
  assert.ok(PLACED.every((k) => !(k in t.file().surfaces.vulcanus) || ['claims', 'requests'].includes(k)));
  t.end();
});

test('records beside the board: what is owned, how things faced and what cannot be built are kept per surface', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfaces-'));
  const juno = new Ownership(dir, 'juno'), kit = new Ownership(dir, 'kit');
  juno.record('lab', { x: 1, y: 1 }); kit.moveTo('vulcanus'); kit.record('foundry', { x: 1, y: 1 });
  assert.equal(juno.ownerOf('foundry', { x: 1, y: 1 }), undefined);
  juno.moveTo('vulcanus');
  assert.equal(juno.owns('lab', { x: 1, y: 1 }), false);
  assert.equal(juno.ownerOf('foundry', { x: 1, y: 1 }), 'kit');
  juno.moveTo('nauvis');
  assert.equal(juno.owns('lab', { x: 1, y: 1 }), true);

  const home = new Details(dir), away = new Details(dir, undefined, undefined, 'vulcanus');
  await home.add([{ name: 'inserter', direction: 4, tick: 1, x: 1, y: 1 }], 1);
  assert.ok(fs.existsSync(path.join(dir, 'layout.json')));
  await away.add([{ name: 'inserter', direction: 8, tick: 1, x: 1, y: 1 }], 1);
  assert.ok(fs.existsSync(path.join(dir, 'layout@vulcanus.json')));

  const fail = [{ name: 'pipe', at: { x: 1, y: 1 }, reason: 'water in the way' }];
  await unbuildable(dir).failed(fail, 1); await unbuildable(dir).failed(fail, 1);
  assert.equal(unbuildable(dir).left('pipe@1,1', 1), 'water in the way');
  assert.equal(unbuildable(dir, undefined, 'vulcanus').left('pipe@1,1', 1), undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a screen of the old surface is no news after the move', async () => {
  const memory = new Memory();
  const c = (surface: string): Combat => ({ tick: 100, position: { x: 0, y: 0 }, place: { surface }, health: 250, maxHealth: 250, gun: null, ammo: null, magazines: 0, loadedSlot: null, selectedSlot: 1, spare: 0, armour: null, enemies: [], turrets: [], alerts: [{ type: 'entity_under_attack', name: 'boiler', x: 9, y: 9, tick: 99 }] });
  const watch = attackWatch(async () => c('nauvis'), memory);
  memory.moveTo('vulcanus');
  assert.equal(await watch.line(), undefined);
  memory.moveTo('nauvis');
  assert.match((await watch.line())!, /9, 9/);
});

test('what the chat tool says of teammates holds: a request stays on its planet, a message reaches all; a plain chat line reaches none', async () => {
  const t = team('kit', 'juno', 'mira'), [kit, juno, mira] = t.boards as [Board, Board, Board];
  await t.go(1, SHIP);
  await juno.request('juno', 'start the ship'); await kit.request('kit', 'need: 20 coal');
  await juno.message('juno', 'all', 'I am aboard, start the ship');
  const seen = await mira.list('mira');
  assert.deepEqual([seen.requests.map((r) => r.text), seen.messages.map((m) => m.text)], [['need: 20 coal'], ['On platform-1: I am aboard, start the ship']]);
  assert.deepEqual((await juno.list('juno')).requests.map((r) => r.text), ['start the ship']);
  t.end();
  const said = defaultTools().get('chat')!.description;
  assert.match(said, /Teammates do not read it, except a line that begins with their name or answers them: board_request reaches those on your planet, board_message all of them\./);
});

test('what the model reads: nothing on Nauvis; the planet, the platform with what can be done there, and the change once', async () => {
  const memory = new Memory(), w = new Whereabouts({ agent: 'juno', memory, has: (t) => t === 'drop_to_planet' });
  await w.start(HOME);
  assert.equal(w.away(), undefined);
  assert.equal(w.news(), undefined);
  w.now(SHIP);
  assert.equal(memory.surface, 'platform-1');
  assert.match(w.news()!, /aboard the space platform "Lab", which stands over Nauvis\. There is no walking.*drop to Nauvis \(drop_to_planet\)/);
  assert.equal(w.news(), undefined);
  assert.doesNotMatch(w.away()!.text, /platform_look/, 'only tools it has are named');
  assert.match(w.away()!.text, /An order to travel to a planet is done when you stand on it, not when you are aboard/);
  assert.equal(w.away()!.over, 'nauvis');
  w.now({ surface: 'platform-1', platform: 'Lab' });
  assert.equal(w.away()!.over, undefined);
  assert.match(w.away()!.text, /on its way/);
  assert.doesNotMatch(w.away()!.text, /drop/);
  w.now(VULCANUS);
  assert.match(w.away()!.text, /^You are on Vulcanus, not on Nauvis/);
  assert.equal(w.away()!.aboard, false);
  w.now(HOME);
  assert.equal(w.news(), 'You are back on Nauvis.');
  assert.match(awayText(VULCANUS), /never walk to them/);
  assert.match(awayText(VULCANUS), /You stand on Vulcanus\. Coordinates in an order, a plan or a message are on the planet it names for them, or on Vulcanus when it names none for them/);
  assert.doesNotMatch(awayText(VULCANUS), /are on Nauvis unless/);
});

const fuel = { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } as const;
const charter: Charter = { name: 'one', version: 1, text: 'Keep a drill fuelled.', profile: {}, goals: [{ id: 'fuel', title: 'A drill with coal', kind: 'task', check: fuel }] };

/** Half an hour of the driver in stay mode at this place; the goal at home is open the whole time. */
async function stayAt(place: Place, o: { chatAt?: number; homeAt?: number } = {}) {
  const spans: SpanRecord[] = [], prompts: string[] = [], ctl = new AbortController(), w = new Whereabouts({ agent: 'juno' });
  w.now(place);
  let sleeps = 0, chat = false;
  await runCharter({
    agent: 'juno', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: (r) => spans.push(r) }), clock: { tick: async () => 100 + sleeps * 300 }, signal: ctl.signal,
    away: () => w.away(), stay: { chatWaiting: async () => chat, waitMs: 0, helpEveryMs: 3_600_000 },
    sleep: async () => { sleeps++; if (sleeps === o.chatAt) chat = true; if (sleeps === o.homeAt) w.now(HOME); if (sleeps >= 360) ctl.abort(); },
    runOne: async (goal) => { prompts.push(goal); chat = false; if (prompts.length > 20) ctl.abort(); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any; },
  });
  return { prompts, spans, sleeps };
}

test('aboard: half an hour without a model call; a chat line gets one; no goal of the base is worked', async () => {
  const quiet = await stayAt(SHIP);
  assert.deepEqual(quiet.prompts, []);
  assert.ok(quiet.sleeps >= 360);
  assert.ok(quiet.spans.some((s) => /aboard a platform/.test(String(s.attributes['swarm.team_wait_reason']))));
  const asked = await stayAt(SHIP, { chatAt: 5 });
  assert.equal(asked.prompts.length, 1);
  assert.match(asked.prompts[0]!, /A player said something in chat/);
  assert.doesNotMatch(asked.prompts[0]!, /drill/);
});

/** An hour aboard with this order, worked by a model that ends each task as told; where the ship stands at which sleep. */
async function aboardWith(order: string | string[], stands: Record<number, Place>, claim: (n: number) => 'done' | 'blocked') {
  const prompts: { at: number; text: string }[] = [], ended: string[] = [], ctl = new AbortController(), w = new Whereabouts({ agent: 'juno', has: () => true });
  w.now(SHIP);
  let sleeps = 0, open = [order].flat().map((x, i) => `p${i + 1}: ${x}`);
  await runCharter({
    agent: 'juno', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 + sleeps * 300 }, signal: ctl.signal,
    away: () => w.away(), stay: { waitMs: 0, helpEveryMs: 36_000_000 }, orders: async () => open, orderEnded: async (id, c) => { ended.push(`${id} ${c.status}`); if (c.status === 'done') open = []; },
    sleep: async () => { sleeps++; if (stands[sleeps]) w.now(stands[sleeps]!); if (sleeps >= 720) ctl.abort(); },
    runOne: async (goal) => { prompts.push({ at: sleeps, text: goal }); if (prompts.length > 60) ctl.abort(); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [], claim: { status: claim(prompts.length), reason: 'aboard' } } as any; },
  });
  return { prompts, ended };
}
const FLYING: Place = { surface: 'platform-1', platform: 'Lab' }, ARRIVED: Place = { ...FLYING, over: 'vulcanus' };

test('aboard with an open order that waits: the arrival over a planet gives it a task within a poll, once per arrival', async () => {
  const r = await aboardWith('travel to vulcanus', { 100: FLYING, 160: ARRIVED, 400: FLYING, 430: SHIP }, () => 'blocked');
  assert.deepEqual(r.prompts.map((p) => p.at), [0, 160, 430]);
  assert.match(r.prompts[1]!.text, /Your task now is this order.*travel to vulcanus/);
  assert.deepEqual(r.ended, ['p1 blocked', 'p1 blocked', 'p1 blocked']);
  assert.deepEqual((await aboardWith('travel to vulcanus', {}, () => 'blocked')).prompts.map((p) => p.at), [0], 'no arrival: no task');
});

test('a shuttling hour, 14 arrivals: an order that waits for no arrival gets one task; a journey one per flight until it rests, then only over the planet it names', async () => {
  const stands: Record<number, Place> = {};
  for (let i = 1; i < 15; i++) { stands[i * 48 - 24] = FLYING; stands[i * 48] = i % 2 ? ARRIVED : SHIP; } // over Vulcanus at 48, 144, 240 ...
  const tasks = async (...orders: string[]) => { const r = await aboardWith(orders, stands, () => 'blocked'); return orders.map((x) => r.prompts.filter((p) => p.text.includes(`from the owner's side: "`) && p.text.includes(JSON.stringify(x).slice(1, -1))).map((p) => p.at)); };
  const plain = ['build a wall round the smelters', 'make 200 gears', 'send steel to gleba'];
  assert.deepEqual(await tasks(...plain), [[0], [0], [0]]);
  const go = [0, 48, 96, 144, 192, 240, 336, 432, 528, 624];
  assert.deepEqual(await tasks('travel to vulcanus', plain[0]!, plain[1]!), [go, [0], [0]]);
  const [unload] = await tasks('unload Lab');
  assert.deepEqual(unload!.slice(0, 5), [0, 48, 96, 144, 192], 'it names the platform');
  assert.ok(!unload!.includes(240), 'and rests after MAX_ORDER_TURNS');
});

test('an order to travel to a planet is not finished by being aboard: reported done there, it gets one more task that says so', async () => {
  const r = await aboardWith('travel to vulcanus', {}, (n) => (n === 1 ? 'done' : 'blocked'));
  assert.deepEqual([r.prompts.length, r.ended], [2, ['p1 blocked']]);
  assert.doesNotMatch(r.prompts[0]!.text, /You reported this order done/);
  assert.match(r.prompts[1]!.text, /You reported this order done, but you are still aboard/);
  assert.deepEqual((await aboardWith('travel to vulcanus', {}, () => 'done')).ended, ['p1 done'], 'said twice it counts');
  const load = await aboardWith('load the ship for vulcanus', {}, () => 'done');
  assert.deepEqual([load.prompts.length, load.ended], [1, ['p1 done']]);
});

test('on another planet: one turn on arrival, none about the goals at home; back home the goal is worked at once', async () => {
  const there = await stayAt(VULCANUS);
  assert.equal(there.prompts.length, 1);
  assert.doesNotMatch(there.prompts[0]!, /drill/);
  const back = await stayAt(VULCANUS, { homeAt: 10 });
  assert.match(back.prompts[1]!, /A drill with coal/);
});

/** A whole stay run with a team (fake hands, real clock) for some seconds; the board holds work and losses on Nauvis. */
async function wholeRun(o: { place?: Place; seconds: number; then?: Place; losses?: boolean; line?: boolean; order?: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfaces-run-')), boardDir = path.join(dir, 'board');
  const home = new Board(boardDir);
  await home.losses('kit', (b) => { b.list.push({ name: 'gun-turret', kind: 'ammo-turret', x: 44, y: 44, tick: 1, at: Date.now() - 600_000 }); });
  if (o.line) await breakLine(home, 'kit', Date.now() - 60_000);
  await home.request('kit', 'need: 20 coal at 44, 44');
  if (o.order) await home.postHuman('human:owner', 'juno', [o.order]);
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'fuel', title: 'A drill with coal', kind: 'task', check: fuel }] }));
  const ctl = new AbortController(), { hands, calls } = fakeHands(), sent: string[] = [], t0 = Date.now();
  const scripted = new ScriptedModel([say('ok')]);
  const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => { sent.push(JSON.stringify(a[0])); if (!o.line) ctl.abort(); else await new Promise((r) => setTimeout(r, 500)); return scripted.call(...a); } } as never;
  // the call for a broken line goes to an agent the board knows the place of
  const combat = async () => ({ tick: 100, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 50, loadedSlot: 1, selectedSlot: 1, spare: 50, armour: 'heavy-armor', alerts: [], turrets: [], enemies: [], friends: [] }) as Combat;
  if (o.line) { Object.assign(hands.looks as object, { combat }); const self = hands.self.bind(hands); Object.assign(hands, { self: async () => ({ ...(await self()), inventory: [{ name: 'transport-belt', count: 1 }] }), craft: async () => ({ ok: false, reason: 'missing 1 iron plate' }) }); }
  let place = o.place, told: ((p: Place) => void) | undefined, tick = 100;
  const timer = setTimeout(() => { if (o.then) told?.(place = o.then); else ctl.abort(); }, o.seconds * 1000);
  const stop = setTimeout(() => ctl.abort(), (o.seconds + (o.line ? 8 : 15)) * 1000); // a line: the losses are read every 5 s
  await executeRun({ agent: 'juno', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 2 }, {
    model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: new Board(boardDir),
    connect: async () => ({ hands, close: () => {}, memory: new Memory(), tick: async () => (tick += 10), ...(o.line ? { combat } : {}), ...(o.losses ? { losses: async () => ({ tick: (tick += 10), surface: place!.surface, position: { x: 0, y: 0 }, lost: [], hot: [], places: [] }) } : {}), ...(place ? { place: async () => place!, onPlace: (f: (p: Place) => void) => { told = f; } } : {}) }) });
  clearTimeout(timer); clearTimeout(stop);
  const traces = fs.readdirSync(path.join(dir, 'traces'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('juno.jsonl')).map((f) => fs.readFileSync(path.join(dir, 'traces', f), 'utf8')).join('');
  fs.rmSync(dir, { recursive: true, force: true });
  return { sent, traces, ms: Date.now() - t0, moved: calls.map(([n]) => n).filter((n) => /^(walkTo|mine|place|insertInto|takeFrom|openEntity|craft)$/.test(n)) };
}

test('a whole run aboard: no model call and no step of a duty; back on Nauvis the work goes on and the model is told', { timeout: 60_000 }, async () => {
  const r = await wholeRun({ place: SHIP, seconds: 6, then: HOME });
  assert.ok(r.ms >= 6000, `the model was asked after ${r.ms} ms`);
  assert.deepEqual(r.moved, []);
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0]!, /You are back on Nauvis/);
  assert.doesNotMatch(r.sent[0]!, /You are aboard/);
});

test('a whole run on Vulcanus: the task names the place and no place, loss or request of Nauvis; at home the prompt is as without the sense', { timeout: 60_000 }, async () => {
  const there = await wholeRun({ place: VULCANUS, seconds: 10 });
  assert.match(there.sent[0]!, /You are on Vulcanus, not on Nauvis/);
  assert.doesNotMatch(there.sent[0]!, /44, ?44|A drill with coal/);
  const plain = (s: string) => s.replace(/\d+/g, '#');
  const home = await wholeRun({ place: HOME, seconds: 10 }), before = await wholeRun({ seconds: 10 });
  assert.equal(plain(home.sent[0]!), plain(before.sent[0]!));
  assert.doesNotMatch(home.sent[0]!, /You are (on|back on|aboard)/);
});

test('a whole run that starts aboard: the rebuild job of Nauvis is given once it is home, not before', { timeout: 60_000 }, async () => {
  const r = await wholeRun({ place: SHIP, seconds: 4, then: HOME, losses: true });
  assert.ok(r.ms >= 4000, `the model was asked after ${r.ms} ms`);
  assert.match(r.sent[0]!, /Rebuild first, before your goal: biters destroyed 1 gun-turret round 44, 44/);
  assert.match(r.sent[0]!, /You are back on Nauvis/);
});

test('a whole run that starts aboard is called to a broken line once it is home', { timeout: 60_000 }, async () => {
  const r = await wholeRun({ place: SHIP, seconds: 4, then: HOME, losses: true, line: true });
  const at = (name: string) => r.traces.split('\n').findIndex((l) => l.includes(`"${name}"`));
  assert.ok(at('line_mended') > at('moved') && at('moved') >= 0, `moved ${at('moved')}, line_mended ${at('line_mended')}`);
  assert.match(r.traces, /transport-belt round 50, 0/);
});

test('memory.json packs the looks of Nauvis also when it is saved and read on Vulcanus, and those of Vulcanus are kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfaces-resume-')), file = path.join(dir, 'memory.json'), m = new Memory(), warned: string[] = [];
  const look = (name: string) => ({ rect: { left_top: { x: 0, y: 0 }, right_bottom: { x: 9, y: 9 } }, entities: [{ name, type: 'furnace', position: { x: 1, y: 1 } }] });
  for (const k of ['a', 'b']) m.remember('around', k, look('stone-furnace'), { tick: 10, wall: 1 });
  m.moveTo('vulcanus');
  m.remember('around', 'c', look('foundry'), { tick: 20, wall: 1 });
  const keeper = new ResumeKeeper({ file, identity: 'g', memory: m, tick: async () => 30, warn: (l) => warned.push(l) });
  keeper.start(); m.remember('at', 'x', { name: 'foundry' }, { tick: 21, wall: 1 }); await keeper.stop();
  const back = new Memory();
  back.moveTo('vulcanus');
  assert.ok(readResume(file, 'g', 40, back, (l) => warned.push(l)));
  assert.deepEqual([back.keys('around'), warned], [['c'], []]);
  back.moveTo('nauvis');
  assert.deepEqual(back.keys('around').sort(), ['a', 'b']);
  assert.deepEqual(back.recall('around', 'a', { tick: 40, wall: 1 })!.value, look('stone-furnace'));
  fs.rmSync(dir, { recursive: true, force: true });
});
