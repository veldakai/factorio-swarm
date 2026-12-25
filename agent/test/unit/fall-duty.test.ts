// Unit: a raw good that falls in the production window becomes one board line and one job, over a real board in a temporary folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ASK_MS, fallDuty, fallWorker, type FallHands, REST_MS, SAY_MS, WATCH_MS } from '../../src/fall-duty.ts';
import { MS_PER_TILE, OFFER_MS } from '../../src/belt-duty.ts';
import { drillDuty, LOOK_MS } from '../../src/drill-duty.ts';
import { Board } from '../../src/board.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { fakeHands } from './helpers.ts';
import type { FieldLook } from '../../../rig/src/ore-falls.ts';
import type { Flow, Flows } from '../../../rig/src/production.ts';
import type { MakerLook, Why } from '../../../rig/src/product-falls.ts';

const n = (count: number, v: number) => Array.from({ length: count }, () => v);
const hour = (...parts: number[][]) => { const l = parts.flat(); return [...l, ...n(60 - l.length, l.at(-1)!)]; };
/** Coal as it was told of on Vulcanus: 414 a minute, then 100, its use to zero. minutes: how long ago; used: how long ago its use fell. */
const fell = (minutes: number, used = minutes): Flow => ({ made: hour(n(minutes, 100), n(1, 414)), used: hour(n(used, 0), n(1, 400)) });
const runs: Flow = { made: n(60, 414), used: n(60, 400) };
const steady = (v: number): Flow => ({ made: n(60, v), used: n(60, v) });
const look = (state: string, over: Partial<FieldLook> = {}): FieldLook => ({ state, name: 'electric-mining-drill', at: { x: -88.5, y: 46.5 }, count: 8, of: 12, ...over });

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fall-duty-'));
  let at = 100_000_000;
  const board = new Board(dir, { now: () => at });
  const world = { flows: { coal: fell(4), calcite: steady(130) } as Flows | undefined, fields: [look('dry')] as FieldLook[], why: {} as Record<string, Why>, asked: [] as string[], mines: { fell: [], runs: [] } as Awaited<ReturnType<FallHands['mines']>>, looks: 0, maps: [] as string[], trouble: false, enemies: [] as object[], hot: [] as { x: number; y: number; at: number }[], during: undefined as (() => void) | undefined };
  const view = Object.assign(Object.create(board), { stocks: async (_: string, f: (b: object) => unknown) => f({ list: [], hot: world.hot }) }) as Board;
  const agent = (name: string, x = -58) => fallDuty({ agent: name, board: view, now: () => at, trouble: () => world.trouble, tick: async () => 1,
    hands: { flows: async () => { world.looks++; world.during?.(); return world.flows; }, fields: async (g) => { world.maps.push(g); return world.fields; }, why: async (g) => { world.asked.push(g); return world.why[g]; }, mines: async () => world.mines, packs: () => ['chemical-science-pack'], self: async () => ({ position: { x, y: 46.5 } }), combat: async () => ({ tick: 0, health: 250, enemies: world.enemies, alerts: [] }) as never } });
  return { board, world, agent, now: () => at, texts: () => board.events('message').map((m) => String(m.text)), pass: (ms: number) => { at += ms; }, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('8 of 12 coal drills out of ore far away: one line with the numbers, one job with the call, nobody else gets it', async () => {
  const r = rig(), a = r.agent('a1');
  assert.equal(await a.job(), undefined, 'the nearer ones come first');
  assert.deepEqual(r.texts(), ['Ore fall, coal: 100 a minute, 414 before, for 4 min. Field at -88.5, 46.5: 8 of 12 electric-mining-drill show no ore left.']);
  r.pass(ASK_MS);
  const job = (await a.job())!;
  assert.match(job.text, /^Bring back the coal before your goal\. You alone have this job\. Coal fell far below the 414 a minute before\. Field at -88\.5, 46\.5: 8 of 12 electric-mining-drill show no ore left\.\n/);
  assert.match(job.text, /The ground is empty: call build_mine with move_empty true, ore coal, x -88\.5, y 46\.5 .*first with dry_run true/);
  assert.equal(r.texts().at(-1), 'Ore fall, coal: a1 goes there.');
  assert.equal(await r.agent('a2').job(), undefined);
  assert.equal(fallWorker(r.board, { x: -80, y: 46 }, r.now()), 'a1');
  await job.done();
  assert.equal(r.texts().at(-1), 'Ore fall, coal: a1 is done there.');
  assert.equal(fallWorker(r.board, { x: -80, y: 46 }, r.now()), undefined);
  r.pass(ASK_MS);
  assert.equal(await a.job(), undefined, 'one job for one line');
  r.end();
});

test('the job names which it was: no power, a packed belt, out of sight (then all three), a pump', async () => {
  const text = async (l: FieldLook, good = 'coal', f = fell(4)) => {
    const r = rig(), a = r.agent('a1');
    r.world.flows = { [good]: f, calcite: steady(130) }; r.world.fields = [l];
    await a.job(); r.pass(ASK_MS);
    const t = (await a.job())?.text; r.end();
    return t;
  };
  assert.match((await text(look('power', { count: 12 })))!, /12 of 12 electric-mining-drill have no power\.\nThey have no power: call fix_power with name electric-mining-drill, x -88\.5, y 46\.5\.\n/);
  assert.match((await text(look('full'), 'coal', fell(6, 3)))!, /What they dig does not get through: follow the belt .*clear_belt/);
  const unseen = (await text(look('unseen', { count: 12 })))!;
  assert.match(unseen, /12 of 12 electric-mining-drill out of sight\.\nFrom here nobody sees how they stand\. Walk there/);
  for (const re of [/no minable resources: call build_mine with move_empty/, /no power: call fix_power/, /full output while the users go short: .*clear_belt/, /leave it\.\n/]) assert.match(unseen, re);
  assert.match((await text(look('power', { name: 'pump', count: 1, of: 1 }), 'crude-oil'))!, /Bring back the crude oil .*1 of 1 pump have no power\.\nThey have no power: call fix_power with name pump/);
  assert.match((await text(look('unseen', { guess: true })))!, /out of sight \(nobody knows what they dug\)/);
});

test('no line: the belt is full because the users stand, the coal runs, it came back by itself, nothing digs it here', async () => {
  for (const [flow, fields] of [[fell(4), [look('full')]], [fell(4, 6), [look('dry', { count: 3, of: 17 }), look('full')]], [fell(4, 9), [look('unseen')]], [runs, [look('dry')]], [fell(4), []],
    [{ made: hour([400], n(4, 50), n(1, 414)), used: hour(n(4, 0), n(1, 400)) }, [look('working')]]] as [Flow, FieldLook[]][]) {
    const r = rig(), a = r.agent('a1');
    r.world.flows = { coal: flow, calcite: steady(130) }; r.world.fields = fields;
    await a.job(); r.pass(WATCH_MS); assert.equal(await a.job(), undefined);
    assert.deepEqual(r.texts(), [], JSON.stringify(fields));
    r.end();
  }
});

test('a good whose drills are full after another one fell: its users want for that one, and only that one is said', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.flows = { coal: fell(7, 5), calcite: fell(4, 3), stone: steady(200) }; r.world.fields = [look('full')];
  await a.job();
  assert.deepEqual(r.texts().map((t) => t.split(':')[0]), ['Ore fall, coal']);
  r.end();
});

test('a fall that is none is looked at on the map once in SAY_MS, not at every look', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.fields = [look('full')];
  for (let t = 0; t < SAY_MS; t += WATCH_MS) { await a.job(); r.pass(WATCH_MS); }
  assert.equal(r.world.looks, SAY_MS / WATCH_MS);
  assert.deepEqual(r.world.maps, ['coal']);
  r.end();
});

test('all at once: a power cut or an attack is named, once, with no job and no word of the single goods; then it is over', async () => {
  for (const [fields, hot, re] of [[[look('power', { count: 12 })], [], /A power cut: 12 of 12 electric-mining-drill at -88\.5, 46\.5 have no power\.$/], [[look('unseen')], [{ x: 10, y: 20, at: 0 }], /An attack at 10, 20 began with it\.$/], [[look('unseen')], [], /the cause was not seen\.$/]] as [FieldLook[], { x: number; y: number; at: number }[], RegExp][]) {
    const r = rig(), a = r.agent('a1');
    r.world.flows = { coal: fell(4), calcite: fell(3), stone: { made: n(60, 0), used: n(60, 0) } }; r.world.fields = fields; r.world.hot = hot.map((h) => ({ ...h, at: r.now() - 4 * 60_000 }));
    for (let i = 0; i < 4; i++) { assert.equal(await a.job(), undefined); r.pass(WATCH_MS); }
    assert.equal(r.texts().length, 1);
    assert.match(r.texts()[0]!, /^Ore fall, everything: coal \(414 a minute before\), calcite \(414 a minute before\) fell at once, 4 min ago\. /);
    assert.match(r.texts()[0]!, re);
    r.world.flows = { coal: runs, calcite: steady(130) };
    await a.job();
    assert.equal(r.texts().at(-1), 'Ore fall, everything: over.');
    r.end();
  }
});

test('after a cut one good alone is told of only when REST_MS are over', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.flows = { coal: fell(4), calcite: fell(4) }; r.world.fields = [look('power')];
  await a.job(); r.pass(WATCH_MS);
  r.world.flows = { coal: fell(7), calcite: steady(130) }; r.world.fields = [look('dry')];
  await a.job();
  assert.equal(r.texts().length, 1);
  r.pass(REST_MS);
  await a.job();
  assert.match(r.texts().at(-1)!, /^Ore fall, coal: 100 a minute/);
  r.end();
});

test('an attack beside the field with nothing else wrong there is named, and is no job; an old or far one is not the cause', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.fields = [look('unseen')]; r.world.hot = [{ x: -60, y: 60, at: r.now() - 5 * 60_000 }];
  await a.job(); r.pass(ASK_MS);
  assert.equal(await a.job(), undefined);
  assert.match(r.texts()[0]!, /An attack at -60, 60 began with it, near the field at -88\.5, 46\.5\.$/);
  r.end();
  const q = rig();
  q.world.fields = [look('unseen')]; q.world.hot = [{ x: -60, y: 60, at: q.now() - 7 * 60_000 }, { x: 300, y: 60, at: q.now() }];
  await q.agent('a1').job();
  assert.match(q.texts()[0]!, /out of sight\.$/);
  q.end();
});

test('said again after 30 minutes with a new job, not before; when it came back and fell again, at once; also after a restart', async () => {
  const r = rig(), said = () => r.texts().filter((t) => /a minute, \d+ before/.test(t)).length;
  for (let t = 0; t < SAY_MS; t += ASK_MS) { await (await r.agent(t % (2 * ASK_MS) ? 'a1' : 'a2').job())?.done(); r.pass(ASK_MS); } // a new process each time
  assert.equal(said(), 1);
  assert.equal(r.texts().filter((t) => / goes there/.test(t)).length, 1);
  for (let i = 0; i < 5; i++) { await (await r.agent('a1').job())?.done(); r.pass(ASK_MS); }
  assert.equal(said(), 2);
  assert.equal(r.texts().filter((t) => / goes there/.test(t)).length, 2);
  r.world.flows = { coal: runs, calcite: steady(130) }; r.pass(WATCH_MS);
  await r.agent('a1').job();
  assert.equal(r.texts().at(-1), 'Ore fall, coal: over, 414 a minute.');
  r.world.flows = { coal: fell(4), calcite: steady(130) }; r.pass(WATCH_MS);
  await r.agent('a1').job();
  assert.equal(said(), 3);
  r.end();
});

test('one look in WATCH_MS for the whole team; one that would disturb is given to the next', async () => {
  const r = rig(), a = r.agent('a1'), b = r.agent('a2');
  r.world.flows = { coal: runs };
  for (let i = 0; i < 6; i++) { await a.job(); await b.offer(); r.pass(ASK_MS); }
  assert.equal(r.world.looks, 6 * ASK_MS / WATCH_MS);
  r.world.flows = undefined; r.pass(WATCH_MS);
  await a.job();
  r.world.flows = { coal: runs };
  const before = r.world.looks;
  await b.job();
  assert.equal(r.world.looks, before + 1);
  r.end();
});

test('the nearer agent may take it first; in trouble or under attack nobody looks', async () => {
  const r = rig(), far = r.agent('a1', 511.5);
  r.world.trouble = true;
  assert.equal(await far.job(), undefined);
  r.world.trouble = false; r.world.enemies = [{ kind: 'unit', name: 'small-biter', distance: 5, count: 1 }];
  assert.equal(await far.job(), undefined);
  assert.equal(r.world.looks, 0);
  r.world.enemies = [];
  await far.job(); r.pass(600 * MS_PER_TILE - 1);
  assert.equal(await far.job(), undefined);
  r.pass(ASK_MS);
  assert.ok(await far.job());
  r.end();
});

test('under an order: the look is made and said, no job; after OFFER_MS one line that leaves the order first, once; none under a fight', async () => {
  const r = rig(), a = r.agent('a1');
  await r.board.addPlan('human:pat', 'NOW: build a wall in the north');
  assert.equal(await a.job(), undefined);
  assert.equal(r.texts().length, 0);
  assert.equal(await a.offer(), undefined);
  assert.equal(r.texts().length, 1);
  r.pass(OFFER_MS + 40 * MS_PER_TILE);
  assert.match((await a.offer())!, /^Coal fell far below the 414 a minute before\. .* Nobody is free\. Your order stays first; when it allows: The ground is empty: call build_mine/);
  r.pass(ASK_MS);
  assert.equal(await a.offer(), undefined);
  r.end();
  const q = rig(), b = q.agent('a1');
  await b.offer(); q.pass(OFFER_MS + 40 * MS_PER_TILE);
  await q.board.addPlan('human:pat', 'NOW: attack the nest');
  assert.equal(await b.offer(), undefined);
  q.end();
});

test('a step made a moment ago keeps the job from nobody: the look in the middle of a task, the job at its end', async () => {
  const r = rig(), a = r.agent('a1');
  assert.equal(await a.offer(), undefined);
  assert.equal(r.texts().length, 1);
  r.pass(ASK_MS);
  assert.equal(await a.offer(), undefined);
  r.pass(1000);
  assert.ok(await a.job());
  r.end();
});

test('a field the drill duty named is its own; one with somebody there for the fall is not given out by it', async () => {
  const r = rig(), a = r.agent('a1');
  await r.board.message('a2', 'all', 'Empty drills at -94.5, 46.5: 6 of 10 coal drills stand on ground with no ore left.', 1, true);
  await a.job(); r.pass(ASK_MS);
  assert.equal(await a.job(), undefined);
  assert.equal(r.texts().length, 2, 'the fall is said all the same');
  r.end();
  const q = rig(), b = q.agent('a1');
  const drills = Array.from({ length: 4 }, (_, i) => ({ name: 'electric-mining-drill', x: -94.5 + 3 * i, y: 46.5, drop: { x: -95 + 3 * i, y: 48 }, empty: true, ore: 'coal' }));
  const dry = (name: string) => drillDuty({ agent: name, board: q.board, now: q.now, trouble: () => false, tick: async () => 1, taken: (at) => fallWorker(q.board, at, q.now()),
    hands: { drills: async () => drills, self: async () => ({ position: { x: -90, y: 46 } }), combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never } });
  await b.job(); q.pass(ASK_MS);
  const job = (await b.job())!;
  assert.equal(await dry('a2').job(), undefined);
  await job.done(); q.pass(LOOK_MS);
  assert.ok(await dry('a2').job());
  q.end();
});

test('a look under way when the agent leaves for another surface says nothing, and a job that ends there neither', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.during = () => a.moved();
  await a.job();
  assert.deepEqual(r.texts(), []);
  r.world.during = undefined;
  r.pass(WATCH_MS); await a.job(); r.pass(ASK_MS);
  const job = (await a.job())!, said = r.texts().length;
  a.moved();
  await job.done();
  assert.equal(r.texts().length, said);
  r.end();
});

/** Red circuits as on Vulcanus on 2026-12-25: 12 a minute, then none. */
const none = (minutes: number, v = 12): Flow => ({ made: hour(n(minutes, 0), n(1, v)), used: hour(n(minutes, 0), n(1, v)) });
const machines = (state: MakerLook['state'], at: [number, number], name: string, lacks: string[] = [], count = 1, of = 1): MakerLook => ({ state, name, at: { x: at[0], y: at[1] }, count, of, lacks });
const PLASTIC = { good: 'plastic-bar', makers: machines('input', [35.5, 101.5], 'chemical-plant', ['coal']) }, COAL = { good: 'coal', field: look('dry', { map: true }) };
const RED = { good: 'advanced-circuit', makers: machines('input', [34.5, 55.5], 'assembling-machine-3', ['plastic-bar']) };

test('red circuits fall while the coal of the planet holds: one line up to the dry field, with what fell with it, and one job for the coal', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.flows = { coal: runs, calcite: steady(130), 'advanced-circuit': none(4), 'low-density-structure': none(3, 7), 'chemical-science-pack': none(3, 14) };
  r.world.why = { 'advanced-circuit': { chain: [RED, PLASTIC, COAL] }, 'low-density-structure': { chain: [{ good: 'low-density-structure', makers: machines('input', [47.5, 137.5], 'foundry', ['plastic-bar']) }, PLASTIC, COAL] } };
  assert.equal(await a.job(), undefined);
  assert.deepEqual(r.texts(), ['Product fall, advanced-circuit: 0 a minute, 12 before, for 4 min; low density structure fell with it. advanced circuit waits for plastic bar at 34.5, 55.5, plastic bar waits for coal at 35.5, 101.5. Cause: coal. Field at -88.5, 46.5: 8 of 12 electric-mining-drill show no ore left on the map.']);
  assert.deepEqual(r.world.asked, ['advanced-circuit', 'low-density-structure', 'chemical-science-pack'], 'the packs the research needs are watched too');
  r.pass(WATCH_MS);
  const job = (await a.job())!;
  assert.match(job.text, /^Bring back the advanced circuit before your goal\. .*Advanced circuit: 0 a minute, 12 before.*\nThe ground is empty: call build_mine with move_empty true, ore coal, x -88\.5, y 46\.5 .*\n.*advanced circuit was 12 a minute before/);
  await job.done();
  assert.equal(r.texts().filter((t) => / a minute, /.test(t)).length, 1);
  assert.equal(r.world.asked.length, 3, 'not looked at again');
  r.world.flows = { coal: runs, 'advanced-circuit': { made: hour(n(3, 9), n(8, 0), n(1, 12)), used: n(60, 9) } }; r.pass(WATCH_MS);
  await a.job();
  assert.equal(r.texts().at(-1), 'Product fall, advanced-circuit: over, 9 a minute.');
  r.end();
});

test('a product whose machines do not wait is no fall, and its machines are looked at again only after REST_MS', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.flows = { coal: runs, 'rocket-fuel': none(4) };
  for (let t = 0; t < REST_MS; t += WATCH_MS) { await a.job(); r.pass(WATCH_MS); }
  assert.deepEqual([r.texts(), r.world.asked], [[], ['rocket-fuel']]);
  await a.job();
  assert.equal(r.world.asked.length, 2);
  r.end();
});

test('the last step without a field: an input that is there and does not arrive, one that nothing makes, no fuel, no power', async () => {
  const said = async (w: Why) => {
    const r = rig(), a = r.agent('a1');
    r.world.flows = { coal: runs, 'advanced-circuit': none(4) }; r.world.why = { 'advanced-circuit': w };
    await a.job(); r.pass(WATCH_MS);
    const out = [r.texts()[0]!.split('for 4 min. ')[1], (await a.job())!.text.split('\n')[1]]; r.end();
    return out;
  };
  const [line, job] = await said({ chain: [RED], missing: 'plastic-bar', from: { x: 35.5, y: 101.5 } });
  assert.equal(line, 'Cause: advanced-circuit. Machines at 34.5, 55.5: 1 of 1 assembling-machine-3 wait for plastic bar, there is enough at 35.5, 101.5 and it does not arrive.');
  assert.match(job!, /^They wait for plastic bar, .*Walk there and look \(look_around\): follow the belt/);
  const [bare, find] = await said({ chain: [RED, { good: 'plastic-bar' }] });
  assert.equal(bare, 'advanced circuit waits for plastic bar at 34.5, 55.5. Cause: plastic-bar. Machines at 34.5, 55.5: 1 of 1 assembling-machine-3 wait for plastic bar, and nothing in sight makes it.');
  assert.match(find!, /find where it came from/);
  assert.match((await said({ chain: [RED, { good: 'plastic-bar', makers: machines('fuel', [1, 2], 'stone-furnace', [], 24, 48) }] }))[1]!, /^They have no fuel: refuel_round/);
  assert.match((await said({ chain: [RED, { good: 'plastic-bar', makers: machines('power', [1, 2], 'chemical-plant') }] }))[1]!, /^They have no power: call fix_power with name chemical-plant, x 1, y 2/);
});

test('coal that fell itself is said once: the products that hang on that field get no line of their own', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.flows = { coal: fell(4), calcite: steady(130), 'advanced-circuit': none(4) }; r.world.why = { 'advanced-circuit': { chain: [RED, PLASTIC, COAL] } };
  await a.job();
  assert.equal(r.texts().length, 1);
  assert.match(r.texts()[0]!, /^Ore fall, coal: /);
  r.end();
});

test('one field stops while the sum of the planet holds: said with a job, over when that field delivers again; not when the drill duty named it', async () => {
  const r = rig(), a = r.agent('a1'), drills = [{ name: 'electric-mining-drill', x: -88.5, y: 46.5 }], place = { x: -87, y: 47 };
  r.world.flows = { coal: runs, calcite: steady(130) }; r.world.mines = { fell: [{ good: 'coal', at: place, diggers: drills }], runs: [{ good: 'coal', x: -20, y: 47 }] };
  await a.job();
  assert.deepEqual(r.texts(), ['Ore fall, coal: one field stopped, 414 a minute in all, 414 before. Field at -88.5, 46.5: 8 of 12 electric-mining-drill show no ore left.']);
  r.world.mines = { fell: [], runs: [{ good: 'coal', x: -20, y: 47 }] }; r.pass(WATCH_MS);
  const job = (await a.job())!;
  assert.match(job.text, /One field of coal stopped\. Field at -88\.5, 46\.5: 8 of 12 .*\nThe ground is empty/);
  await job.done();
  assert.ok(!r.texts().some((t) => /over/.test(t)), 'the other field does not count, nor the sum');
  r.world.mines = { fell: [], runs: [{ good: 'coal', ...place }] }; r.pass(WATCH_MS);
  await a.job();
  assert.equal(r.texts().at(-1), 'Ore fall, coal: over, the field delivers.');
  r.end();
  const q = rig();
  q.world.flows = { coal: runs, calcite: steady(130) }; q.world.mines = { fell: [{ good: 'coal', at: place, diggers: drills }], runs: [] };
  await q.board.message('a2', 'all', 'Empty drills at -94.5, 46.5: 6 of 10 coal drills stand on ground with no ore left.', 1, true);
  await q.agent('a1').job();
  assert.equal(q.texts().length, 1);
  q.end();
});

test('a whole run: the window is opened for the graph, the map at the field, and the fall is on the board of the planet', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fall-run-')), ctl = new AbortController(), memory = new Memory(), graphs: unknown[] = [];
  const { hands, calls } = fakeHands({}, { production: async (_: string, o: any) => { if (o.graph) graphs.push(o.graph); return { ok: true, value: { frame: '1h', rows: [], ...(o.graph ? { graph: { coal: fell(4), calcite: steady(130) } } : {}) }, tick: 1, ageTicks: 0, remembered: false }; } });
  const calm = { tick: 1, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, alerts: [], turrets: [], enemies: [], friends: [] };
  (hands as unknown as { bridge: object }).bridge = { raw: async (q: { code: string }) => ({ ok: true, result: JSON.stringify(
    q.code.includes('hidden = hidden') ? { seen: [], hidden: [], lines: [], surface: 'nauvis', tick: 1 } : q.code.includes('gives[n]') ? { diggers: [0, 3, 6].map((x) => ({ name: 'electric-mining-drill', x: 40 + x, y: 20, ore: 'good', ...(q.code.includes('"box"') ? { status: 'no_power' } : {}) })) } : calm) }) };
  const board = new Board(path.join(dir, 'board')), lines = () => board.events('message').map((m) => String(m.text)).filter((t) => t.startsWith('Ore fall'));
  const model = { id: 'claude-sonnet-5-5', call: async (...a: Parameters<ScriptedModel['call']>) => { if (lines().length) ctl.abort(); return new ScriptedModel([say('ok')]).call(...a); } } as never;
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] }));
  const stop = setTimeout(() => ctl.abort(), 30_000);
  let tick = 100;
  try {
    await executeRun({ agent: 'juno', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 2 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board,
      connect: async () => ({ hands, close: () => {}, memory, tick: async () => (tick += 10), place: async () => ({ surface: 'nauvis' }), onPlace: () => {} }),
    } as unknown as Parameters<typeof executeRun>[1]);
    assert.deepEqual(lines().slice(0, 1), ['Ore fall, coal: 100 a minute, 414 before, for 4 min. Field at 43, 20: 3 of 3 electric-mining-drill have no power.']);
    assert.equal(graphs.length, 1);
    assert.ok(calls.some(([c]) => c === 'looks.map') && calls.some(([c]) => c === 'closeMap'));
  } finally { clearTimeout(stop); fs.rmSync(dir, { recursive: true, force: true }); }
});
