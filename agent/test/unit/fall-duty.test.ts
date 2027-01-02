// Unit: a raw good that falls in the production window becomes one board line and one job, over a real board in a temporary folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ASK_MS, BACK_MS, ORDER_TILES, fallDuty, fallWorker, type FallHands, AGAIN_MS, HOUR_MS, REST_MS, SAY_MS, THERE_TILES, TURNS, WATCH_MS } from '../../src/fall-duty.ts';
import { MS_PER_TILE, OFFER_MS } from '../../src/belt-duty.ts';
import { drillDuty, LOOK_MS } from '../../src/drill-duty.ts';
import { Board } from '../../src/board.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { fakeHands } from './helpers.ts';
import { fieldFalls, fieldSaid, type FieldLook, type Mine } from '../../../rig/src/ore-falls.ts';
import type { Flow, Flows } from '../../../rig/src/production.ts';
import type { Brake } from '../../../rig/src/slow-belt.ts';
import type { MakerLook, Why } from '../../../rig/src/product-falls.ts';

const n = (count: number, v: number) => Array.from({ length: count }, () => v);
const hour = (...parts: number[][]) => { const l = parts.flat(); return [...l, ...n(60 - l.length, l.at(-1)!)]; };
/** An order of the lead for that agent; done: it reported it, and the report waits for the lead. */
const order = async (b: Board, agent: string, done: boolean) => {
  const { plan } = await b.addPlan('human:lead', `NOW ${agent}: send the ship`) as { plan: { id: string } };
  if (done) assert.ok((await b.report(plan.id, agent, 'done', 'it flies')).ok);
  return plan.id;
};
/** Coal as it was told of on Vulcanus: 414 a minute, then 100, its use to zero. minutes: how long ago; used: how long ago its use fell. */
const fell = (minutes: number, used = minutes): Flow => ({ made: hour(n(minutes, 100), n(1, 414)), used: hour(n(used, 0), n(1, 400)) });
const runs: Flow = { made: n(60, 414), used: n(60, 400) };
const steady = (v: number): Flow => ({ made: n(60, v), used: n(60, v) });
const look = (state: string, over: Partial<FieldLook> = {}): FieldLook => ({ state, name: 'electric-mining-drill', at: { x: -88.5, y: 46.5 }, count: 8, of: 12, ...over });

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fall-duty-'));
  let at = 100_000_000;
  const board = new Board(dir, { now: () => at });
  const world = { flows: { coal: fell(4), calcite: steady(130) } as Flows | undefined, fields: [look('dry')] as FieldLook[], why: {} as Record<string, Why>, brake: undefined as Brake | Error | undefined, braked: [] as string[], failed: [] as unknown[], asked: [] as string[], wanted: true, saidOf: [] as string[], mines: { fell: [], runs: [], dark: false } as Awaited<ReturnType<FallHands['mines']>>, looks: 0, maps: [] as string[], trouble: false, enemies: [] as object[], alerts: [] as object[], hot: [] as { x: number; y: number; at: number }[], during: undefined as (() => void) | undefined, panned: undefined as ((stop: () => Promise<boolean>) => Promise<void>) | undefined };
  const view = Object.assign(Object.create(board), { stocks: async (_: string, f: (b: object) => unknown) => f({ list: [], hot: world.hot }) }) as Board;
  const agent = (name: string, x = -58) => fallDuty({ agent: name, board: view, now: () => at, trouble: () => world.trouble, tick: async () => 1, failed: (e) => { world.failed.push(e); },
    hands: { flows: async () => { world.looks++; world.during?.(); return world.flows; }, fields: (g, gate, only) => gate(`${g} ${only?.[0]?.x}`, async () => { world.maps.push(g); return world.fields; }), why: (g, _, gate) => gate(`why ${g}`, async () => { world.asked.push(g); return world.why[g]; }), wanted: (g, gate) => gate(`users ${g}`, async () => world.wanted), brake: (g, at, gate, stop) => gate(`brake ${g}`, async () => { world.braked.push(`${g} ${at.x},${at.y}`); await world.panned?.(stop); if (world.brake instanceof Error) throw world.brake; return world.brake; }), said: async (f) => { world.saidOf.push(f.good); }, mines: async () => world.mines, packs: () => ['chemical-science-pack'], self: async () => ({ position: { x, y: 46.5 } }), combat: async () => ({ tick: 0, health: 250, position: { x, y: 46.5 }, enemies: world.enemies, alerts: world.alerts }) as never } });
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

test('the job names which it was: a packed belt, out of sight (look there, never a new mine), a guess', async () => {
  const text = async (l: FieldLook, good = 'coal', f = fell(4)) => {
    const r = rig(), a = r.agent('a1');
    r.world.flows = { [good]: f, calcite: steady(130) }; r.world.fields = [l];
    await a.job(); r.pass(ASK_MS);
    const t = (await a.job())?.text; r.end();
    return t;
  };
  assert.match((await text(look('full'), 'coal', fell(6, 3)))!, /What they dig does not get through: follow the belt .*clear_belt/);
  const unseen = (await text(look('unseen', { count: 12 })))!;
  assert.match(unseen, /12 of 12 electric-mining-drill out of sight\.\nFrom here nobody sees how they stand\. Walk there/);
  for (const re of [/no minable resources: say where with board_message/, /no power: call fix_power/, /full output while the users go short: .*clear_belt/, /leave it\.\n/]) assert.match(unseen, re);
  assert.doesNotMatch(unseen, /build_mine|ground is empty/);
  assert.match((await text(look('unseen', { guess: true })))!, /out of sight \(nobody knows what they dug\)/);
});

test('no line: the belt is full because the users stand, the coal runs, it came back by itself, nothing digs it here', async () => {
  for (const [flow, fields] of [[fell(4), [look('full')]], [fell(4, 6), [look('dry', { count: 3, of: 17 }), look('full')]], [runs, [look('dry')]], [fell(4), []],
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

test('all at once: an attack is named, once, with no job and no word of the single goods; then it is over', async () => {
  for (const [fields, hot, re] of [[[look('unseen')], [{ x: 10, y: 20, at: 0 }], /An attack at 10, 20 began with it\.$/], [[look('unseen')], [], /the cause was not seen\.$/]] as [FieldLook[], { x: number; y: number; at: number }[], RegExp][]) {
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

test('after a fall of everything one good alone is told of only when REST_MS are over', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.flows = { coal: fell(4), calcite: fell(4) }; r.world.fields = [look('unseen')];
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
const UNIT = { good: 'processing-unit', makers: machines('input', [38.5, 51.5], 'assembling-machine-2', ['advanced-circuit']) };
const RED = { good: 'advanced-circuit', makers: machines('input', [34.5, 55.5], 'assembling-machine-3', ['plastic-bar']) };
const PLASTIC = { good: 'plastic-bar', makers: machines('input', [35.5, 101.5], 'chemical-plant', ['coal']) }, COAL = { good: 'coal', field: look('dry') };
const fallen = (good: string, at: { x: number; y: number }) => { const l = [{ name: 'electric-mining-drill', x: at.x, y: at.y }]; return { good, at, diggers: l, empty: l }; };
const lost = (r: ReturnType<typeof rig>) => r.texts().filter((t) => / before\. | at best /.test(t));

test('red circuits fall while the coal of the planet holds: one line from the machine that lacks them to the dry field, with what fell with them, and one job for the coal', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.flows = { coal: runs, calcite: steady(130), 'advanced-circuit': none(6), 'low-density-structure': none(5, 7), 'chemical-science-pack': none(5, 14) };
  r.world.why = { 'advanced-circuit': { chain: [UNIT, RED, PLASTIC, COAL] }, 'low-density-structure': { chain: [{ good: 'rocket-part', makers: machines('input', [70, 110], 'rocket-silo', ['low-density-structure']) }, PLASTIC, COAL] } };
  assert.equal(await a.job(), undefined);
  assert.deepEqual([r.texts(), r.world.asked], [[], ['advanced-circuit', 'low-density-structure']], 'two looks in one go');
  assert.equal(await a.offer(), undefined);
  assert.deepEqual(r.texts(), ['Product fall, advanced-circuit: 5 a minute, 12 at best in the last hour; less low density structure too. processing unit waits for advanced circuit at 38.5, 51.5, advanced circuit waits for plastic bar at 34.5, 55.5, plastic bar waits for coal at 35.5, 101.5. Cause: coal. Field at -88.5, 46.5: 8 of 12 electric-mining-drill show no ore left.']);
  assert.deepEqual(r.world.asked, ['advanced-circuit', 'low-density-structure', 'chemical-science-pack'], 'the packs the research needs are watched too');
  r.pass(WATCH_MS);
  const job = (await a.job())!;
  assert.match(job.text, /^Bring back the advanced circuit before your goal\. .*Advanced circuit: 5 a minute, 12 at best.*\nThe ground is empty: call build_mine with move_empty true, ore coal, x -88\.5, y 46\.5 .*\n.*advanced circuit was 12 a minute before/);
  await job.done();
  assert.equal(lost(r).length, 1);
  assert.equal(r.world.asked.length, 3, 'not looked at again');
  r.world.flows = { coal: runs, 'advanced-circuit': { made: hour(n(10, 9), n(8, 0), n(1, 12)), used: n(60, 9) } }; r.pass(WATCH_MS);
  await a.job();
  assert.equal(r.texts().at(-1), 'Product fall, advanced-circuit: over, 9 a minute.');
  r.end();
});

test('a product that nobody lacks is no fall, and the map is opened for it again only after REST_MS', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.flows = { coal: runs, 'rocket-fuel': none(5) };
  for (let t = 0; t < REST_MS; t += WATCH_MS) { await a.job(); r.pass(WATCH_MS); }
  assert.deepEqual([r.texts(), r.world.asked], [[], ['rocket-fuel']]);
  await a.job();
  assert.equal(r.world.asked.length, 2);
  r.end();
});

test('the last step without a field: an input that is there and does not arrive, one of which too little is made, one that nothing makes, no fuel', async () => {
  const said = async (w: Why) => {
    const r = rig(), a = r.agent('a1');
    r.world.flows = { coal: runs, 'advanced-circuit': none(5) }; r.world.why = { 'advanced-circuit': w };
    await a.job(); r.pass(WATCH_MS);
    const out = [r.texts()[0]!.split('last hour. ')[1], (await a.job())!.text.split('\n')[1]]; r.end();
    return out;
  };
  const [line, job] = await said({ chain: [RED], missing: 'plastic-bar', from: { x: 35.5, y: 101.5, full: true } });
  assert.equal(line, 'Cause: advanced-circuit. Machines at 34.5, 55.5: 1 of 1 assembling-machine-3 wait for plastic bar, there is enough at 35.5, 101.5 and it does not arrive.');
  assert.match(job!, /^They wait for plastic bar, .*Walk there and look \(look_around\): follow the belt/);
  const [thin, slow] = await said({ chain: [RED], missing: 'plastic-bar', from: { x: 35.5, y: 101.5, full: false } });
  assert.match(thin!, /it is made at 35\.5, 101\.5 and too little does arrive\.$/);
  assert.match(slow!, /follow the belt/);
  const [bare, find] = await said({ chain: [RED, { good: 'plastic-bar' }] });
  assert.equal(bare, 'advanced circuit waits for plastic bar at 34.5, 55.5. Cause: plastic-bar. Machines at 34.5, 55.5: 1 of 1 assembling-machine-3 wait for plastic bar, and nothing in sight makes it.');
  assert.match(find!, /find where it came from/);
  const [cold, fuel] = await said({ chain: [RED, { good: 'plastic-bar', makers: machines('fuel', [1, 2], 'stone-furnace', [], 24, 48) }], fuel: 'Fuel: inserter 3.5, 4.5: it has no power.' });
  assert.match(cold!, /24 of 48 stone-furnace have no fuel\. Fuel: inserter 3\.5, 4\.5: it has no power\.$/);
  assert.match(fuel!, /^They have no fuel: refuel_round/);
});

test('a long chain with less of two more products and a sentence on the fuel: fewer links, and the board cuts nothing', async () => {
  const r = rig(), a = r.agent('a1'), goods = ['low-density-structure', 'processing-unit', 'advanced-circuit'];
  const cold: Why['chain'][number] = { good: 'plastic-bar', makers: machines('fuel', [-135.5, -101.5], 'stone-furnace', [], 24, 48) };
  const fuel = 'Fuel: burner-inserter -172.5, -198.5: its filter takes only solid-fuel, the belt carries coal.';
  const why: Why = { chain: [{ ...UNIT, good: 'low-density-structure' }, UNIT, RED, PLASTIC, cold], fuel };
  r.world.flows = { coal: runs, ...Object.fromEntries(goods.map((g) => [g, none(5)])) };
  r.world.why = Object.fromEntries(goods.map((g) => [g, why]));
  for (let i = 0; i < 3 && !r.texts().length; i++) { await a.job(); r.pass(ASK_MS); }
  const text = r.texts()[0]!;
  assert.match(text, /; less .+, .+ too\. low density structure waits for processing unit at .*Cause: plastic-bar\. /);
  assert.ok(text.endsWith(` ${fuel}`) && text.length < 500, `${text.length}: ${text}`);
  r.end();
});

test('a field under the fog: with users that are full it is no fall; with one that lacks the good somebody is sent to look, not to build', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.fields = [look('unseen', { count: 12 })]; r.world.wanted = false;
  for (let i = 0; i < 10; i++) { assert.equal(await a.job(), undefined); r.pass(ASK_MS); }
  assert.deepEqual(r.texts(), []);
  r.end();
  const q = rig(), b = q.agent('a1');
  q.world.fields = [look('unseen', { count: 12 })];
  await b.job(); q.pass(ASK_MS);
  assert.match((await b.job())!.text, /out of sight\.\nFrom here nobody sees how they stand\. Walk there and look/);
  q.end();
});

test('a field said to be out of sight and then seen empty: a line and the job of moving its drills', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.fields = [look('unseen', { count: 12 })];
  await a.job(); r.pass(ASK_MS);
  await (await a.job())!.done();
  r.world.mines = { fell: [fallen('coal', { x: -88.5, y: 46.5 })], runs: [], dark: false }; r.world.fields = [look('dry')]; r.pass(WATCH_MS);
  await a.job(); r.pass(ASK_MS);
  assert.match(r.texts().at(-1)!, /^Ore fall, coal field at -88\.5, 46\.5: this one stopped/);
  assert.match((await a.job())!.text, /build_mine with move_empty true/);
  r.end();
});

test('the power is down in sight, one ore after the other falls, then all of them, then the machines: one line about the power, no line of an ore, no job', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.fields = [look('power', { count: 12 })]; r.world.mines = { fell: [fallen('iron-ore', { x: 200, y: 0 })], runs: [], dark: true };
  r.world.why = { 'advanced-circuit': { chain: [UNIT, { good: 'advanced-circuit', makers: machines('power', [34.5, 55.5], 'assembling-machine-3') }] } };
  const all = [fell(4), fell(1), steady(130)];
  for (let i = 0; i < 9; i++) {
    r.world.flows = { coal: fell(4 + 3 * i), 'iron-ore': i < 1 ? all[2]! : fell(1 + 3 * i), stone: i < 2 ? all[2]! : fell(3 * i - 2), ...(i > 2 ? { 'advanced-circuit': none(5 + i) } : {}) };
    for (let k = 0; k < 3; k++) { assert.equal(await a.job(), undefined); r.pass(ASK_MS); }
  }
  assert.equal(r.texts().length, 1, r.texts().join('\n'));
  assert.equal(r.texts()[0], 'Power down: 12 of 12 electric-mining-drill at -88.5, 46.5 have low or no power; less iron ore, coal since.');
  r.world.flows = { coal: runs, 'iron-ore': runs, stone: runs }; r.world.mines = { fell: [], runs: [], dark: false };
  await a.job();
  assert.equal(r.texts().at(-1), 'Power down: over.');
  r.pass(WATCH_MS); r.world.flows = { coal: fell(3), 'iron-ore': runs }; r.world.fields = [look('unseen')];
  await a.job();
  assert.equal(r.texts().length, 2, 'what falls right after it still hangs on it');
  r.end();
});

test('coal that fell itself is said once: the products that hang on that field get no line of their own', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.flows = { coal: fell(4), calcite: steady(130), 'advanced-circuit': none(5) }; r.world.why = { 'advanced-circuit': { chain: [UNIT, RED, PLASTIC, COAL] } };
  await a.job();
  assert.equal(r.texts().length, 1);
  assert.match(r.texts()[0]!, /^Ore fall, coal: /);
  r.end();
});

test('one field stops while the sum of the planet holds: said with a job, over when that field delivers again; not when the drill duty named it', async () => {
  const r = rig(), a = r.agent('a1'), place = { x: -87, y: 47 }, other = { good: 'coal', x: -62, y: 65 };
  r.world.flows = { coal: runs, calcite: steady(130) }; r.world.mines = { fell: [fallen('coal', place)], runs: [other], dark: false };
  await a.job();
  assert.deepEqual(r.texts(), ['Ore fall, coal field at -87, 47: this one stopped, 414 a minute in all, 414 before. Field at -88.5, 46.5: 8 of 12 electric-mining-drill show no ore left.']);
  r.world.mines = { fell: [], runs: [other], dark: false }; r.pass(WATCH_MS);
  const job = (await a.job())!;
  assert.match(job.text, /One field of coal stopped\. Field at -88\.5, 46\.5: 8 of 12 .*\nThe ground is empty/);
  await job.done();
  assert.ok(!r.texts().some((t) => /over/.test(t)), 'the other field does not count, nor the sum');
  r.world.mines = { fell: [], runs: [{ good: 'coal', ...place }], dark: false }; r.pass(WATCH_MS);
  await a.job(); r.pass(WATCH_MS); await a.job(); r.pass(WATCH_MS);
  await a.job();
  assert.equal(r.texts().at(-1), 'Ore fall, coal field at -87, 47: over, the field delivers.');
  r.end();
  const q = rig();
  q.world.flows = { coal: runs, calcite: steady(130) }; q.world.mines = { fell: [fallen('coal', { x: -90, y: 46.5 })], runs: [], dark: false };
  await q.board.message('a2', 'all', 'Empty drills at -94.5, 46.5: 6 of 10 coal drills stand on ground with no ore left.', 1, true);
  await q.agent('a1').job();
  assert.deepEqual([q.texts().length, q.world.saidOf], [1, ['coal']]);
  q.end();
});

test('a field first said to work runs dry 12 minutes later: it is said then', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.fields = [look('working', { count: 12 })];
  await a.job();
  assert.match(r.texts()[0]!, /^Ore fall, coal: .*12 of 12 electric-mining-drill in sight work\.$/);
  r.pass(12 * ASK_MS);
  r.world.mines = { fell: [fallen('coal', { x: -88.5, y: 46.5 })], runs: [], dark: false }; r.world.fields = [look('dry')];
  await a.job();
  assert.match(r.texts()[1]!, /^Ore fall, coal field at -88\.5, 46\.5: this one stopped, .* 8 of 12 electric-mining-drill show no ore left\.$/);
  r.end();
});

test('all are under orders for 35 minutes: the field is said and offered again every 30 minutes, and is a job when one is free; three times at most', async () => {
  const r = rig(), a = r.agent('a1'), said = () => lost(r).length, f = fallen('coal', { x: -88.5, y: 46.5 });
  r.world.flows = { coal: runs, calcite: steady(130) }; r.world.mines = { fell: [f], runs: [], dark: false };
  await r.board.addPlan('human:pat', 'NOW: build a wall in the north');
  let offers = 0;
  for (let m = 0; m < 35; m++) { if (await a.offer()) offers++; assert.equal(await a.job(), undefined); r.pass(ASK_MS); }
  assert.deepEqual([said(), offers], [2, 1], 'the second is not offered yet');
  assert.match(lost(r)[1]!, /^Ore fall, coal field at -88\.5, 46\.5: still so after 3\d min, 414 a minute in all, 414 before\. Field at /);
  const free = Object.assign(Object.create(r.board), { orders: async () => [], stocks: async (_: string, g: (b: object) => unknown) => g({ list: [], hot: [] }) }) as Board;
  const b = fallDuty({ agent: 'a2', board: free, now: r.now, trouble: () => false, tick: async () => 1, hands: { flows: async () => r.world.flows, why: async () => undefined, wanted: async () => true, packs: () => [], fields: async () => r.world.fields, mines: async () => r.world.mines, said: async () => {}, self: async () => ({ position: { x: -58, y: 46.5 } }), combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never } });
  assert.match((await b.job())!.text, /One field of coal stopped\. .*\nThe ground is empty/);
  r.end();
  const q = rig(), c = q.agent('a1');
  q.world.flows = r.world.flows; q.world.mines = r.world.mines;
  for (let m = 0; m < 180; m++) { await c.offer(); q.pass(ASK_MS); }
  assert.equal(lost(q).length, 4, 'three times again');
  q.end();
});

test('said again after exactly AGAIN_MS; not when nobody lacks the ore, nor when a new field delivers', async () => {
  const f = fallen('coal', { x: -88.5, y: 46.5 });
  const count = async (wait: number, over: object = {}, wanted = true) => {
    const r = rig(), a = r.agent('a1');
    r.world.flows = { coal: runs, calcite: steady(130) }; r.world.mines = { fell: [f], runs: [], dark: false };
    await a.offer(); r.pass(wait);
    r.world.mines = { fell: [{ ...f, ...over }], runs: [], dark: false }; r.world.wanted = wanted;
    await a.offer();
    const l = lost(r).length; r.end();
    return l;
  };
  assert.deepEqual([await count(AGAIN_MS - 1), await count(AGAIN_MS), await count(AGAIN_MS, { known: true }), await count(AGAIN_MS, {}, false), await count(AGAIN_MS, { moved: true })], [1, 2, 2, 1, 1]);
});

test('a field that was seen empty and is under the fog when it is looked at is said as empty', async () => {
  const r = rig(), a = r.agent('a1'), memory = new Memory(), field = (dry: number, sight: boolean): Mine[] => Array.from({ length: 8 }, (_, i) => ({ name: 'electric-mining-drill', x: 3 * i, y: 0, ores: ['coal'], ...(sight ? { seen: i < dry ? 'empty' as const : 'other' as const } : {}) }));
  const see = (l: Mine[]) => fieldFalls({ mines: l, tick: 1 }, memory, 1);
  see(field(0, true)); see(field(7, true));
  r.world.flows = { coal: runs, calcite: steady(130) }; r.world.mines = see(field(7, false)); r.world.fields = [look('unseen', { count: 8, of: 8 })];
  await a.offer();
  assert.deepEqual(r.texts(), ['Ore fall, coal field at 10.5, 0: this one stopped, 414 a minute in all, 414 before. Field at 9, 0: 7 of 8 electric-mining-drill show no ore left.']);
  r.pass(ASK_MS); r.world.flows = { coal: fell(4), calcite: steady(130) }; r.pass(WATCH_MS);
  await a.offer();
  assert.equal(lost(r).length, 1, 'no second line that sends somebody to look');
  r.end();
});

test('two hours with two coal fields 33 tiles apart, two agents: the second stops 15 minutes after the first, and each is said, and three times again while nothing comes back', async () => {
  const r = rig(), start = r.now(), memories = { a1: new Memory(), a2: new Memory() };
  const minute = () => (r.now() - start) / 60_000, stopped = { west: 10, east: 25 };
  const field = (x: number, y: number, stop: number): Mine[] => Array.from({ length: 10 }, (_, i) => ({ name: 'electric-mining-drill', x: x + 3 * (i % 5), y: y + 4 * Math.floor(i / 5), ores: minute() < stop || i > 6 ? ['coal'] : [], seen: minute() < stop || i > 6 ? 'other' as const : 'empty' as const }));
  r.world.flows = { coal: runs, calcite: steady(130) };
  const agent = (name: 'a1' | 'a2') => {
    const memory = memories[name], hands: FallHands = { flows: async () => r.world.flows, why: async () => undefined, wanted: async () => true, packs: () => [], self: async () => ({ position: { x: -75, y: 55 } }), combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never, // at both fields: a job done there is not given again
      mines: async () => fieldFalls({ mines: [...field(-94.5, 42.5, stopped.west), ...field(-68, 63.5, stopped.east)], tick: 1 }, memory, 1), said: async (f) => fieldSaid(memory, f, { tick: 1, wall: 1 }),
      fields: (g, gate, only) => gate(`${g} ${only![0]!.x}`, async () => { const l = only!.filter((d) => !d.ore); return [{ state: 'dry', name: l[0]!.name, at: { x: l[0]!.x, y: l[0]!.y }, count: l.length, of: only!.length }]; }) };
    const board = Object.assign(Object.create(r.board), { stocks: async (_: string, f: (b: object) => unknown) => f({ list: [], hot: [] }) }) as Board;
    return fallDuty({ agent: name, board, now: r.now, trouble: () => false, tick: async () => 1, hands });
  };
  const duties = [agent('a1'), agent('a2')], at: number[] = [];
  for (; minute() < 120; r.pass(ASK_MS)) for (const d of duties) { const before = lost(r).length; await (await d.job())?.done(); if (lost(r).length > before) at.push(minute()); }
  assert.equal(lost(r).length, 8, lost(r).join('\n'));
  assert.deepEqual(lost(r).filter((t) => /this one stopped/.test(t)).length, 2);
  assert.match(lost(r)[0]!, /^Ore fall, coal field at -88\.5, 44\.5: .*Field at -94\.5, 42\.5: 7 of 10 /);
  assert.match(lost(r)[1]!, /^Ore fall, coal field at -62, 65\.5: .*Field at -68, 63\.5: 7 of 10 /);
  assert.ok(at[0]! <= stopped.west + 3 && at[1]! <= stopped.east + 3, at.join(', '));
  assert.equal(r.texts().filter((t) => / goes there/.test(t)).length, 8, 'a job for each');
  r.end();
});

test('two looks at the map in one go, the rest before the next step; an attack between them stops it, and it goes on afterwards', async () => {
  const r = rig(), a = r.agent('a1'), goods = ['advanced-circuit', 'plastic-bar', 'sulfur', 'steel-plate', 'rocket-fuel'];
  r.world.flows = { coal: runs, ...Object.fromEntries(goods.map((g) => [g, none(6)])) };
  await a.offer(); assert.equal(r.world.asked.length, 2);
  await a.offer(); assert.equal(r.world.asked.length, 4);
  await a.job(); assert.equal(r.world.asked.length, 5);
  await a.job(); assert.deepEqual([r.world.asked.length, r.world.looks], [5, 1], 'done, and the window was opened once');
  r.end();
  const q = rig(), b = q.agent('a1');
  q.world.flows = r.world.flows;
  const push = q.world.asked.push.bind(q.world.asked);
  q.world.asked.push = (g) => { q.world.enemies = [{ kind: 'unit', name: 'small-biter', distance: 5, count: 1 }]; return push(g); };
  await b.offer(); assert.equal(q.world.asked.length, 1, 'the attack came during the first look');
  await b.offer(); assert.equal(q.world.asked.length, 1);
  q.world.asked.push = push; q.world.enemies = [];
  await b.offer(); assert.equal(q.world.asked.length, 3);
  q.end();
});

test('a whole run: the window is opened for the graph, the map at the field, and the fall is on the board of the planet', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fall-run-')), ctl = new AbortController(), memory = new Memory(), graphs: unknown[] = [];
  const { hands, calls } = fakeHands({}, { production: async (_: string, o: any) => { if (o.graph) graphs.push(o.graph); return { ok: true, value: { frame: '1h', rows: [], ...(o.graph ? { graph: { coal: fell(4), calcite: steady(130) } } : {}) }, tick: 1, ageTicks: 0, remembered: false }; } });
  const calm = { tick: 1, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, alerts: [], turrets: [], enemies: [], friends: [] };
  (hands as unknown as { bridge: object }).bridge = { raw: async (q: { code: string }) => ({ ok: true, result: JSON.stringify(
    q.code.includes('hidden = hidden') ? { seen: [], hidden: [], lines: [], surface: 'nauvis', tick: 1 } : q.code.includes('gives[n]') ? { diggers: [0, 3, 6].map((x) => ({ name: 'electric-mining-drill', x: 40 + x, y: 20, ore: 'good', ...(q.code.includes('"box"') ? { status: 'no_power' } : {}) })) } : calm) }) };
  const board = new Board(path.join(dir, 'board')), lines = () => board.events('message').map((m) => String(m.text)).filter((t) => /^(Ore fall|Power down)/.test(t));
  const model = { id: 'claude-sonnet-5-5', call: async (...a: Parameters<ScriptedModel['call']>) => { if (lines().length) ctl.abort(); return new ScriptedModel([say('ok')]).call(...a); } } as never;
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] }));
  const stop = setTimeout(() => ctl.abort(), 30_000);
  let tick = 100;
  try {
    await executeRun({ agent: 'juno', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 2 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board,
      connect: async () => ({ hands, close: () => {}, memory, tick: async () => (tick += 10), place: async () => ({ surface: 'nauvis' }), onPlace: () => {} }),
    } as unknown as Parameters<typeof executeRun>[1]);
    assert.deepEqual(lines().slice(0, 1), ['Power down: 3 of 3 electric-mining-drill at 43, 20 have low or no power; less coal since.']);
    assert.equal(graphs.length, 1);
    assert.ok(calls.some(([c]) => c === 'looks.map') && calls.some(([c]) => c === 'closeMap'));
  } finally { clearTimeout(stop); fs.rmSync(dir, { recursive: true, force: true }); }
});

/** Steel as on Nauvis on 2026-12-26 at 19:46: 102 a minute, 332 at best. */
const STEEL = { chain: [{ good: 'steel-plate', makers: machines('input', [51, -17], 'steel-furnace', ['iron-plate']) }, { good: 'iron-plate', makers: machines('input', [52, 80], 'stone-furnace', ['iron-ore']) }], missing: 'iron-ore', from: { x: -301.5, y: 137.5, full: false } } as Why;
const steelFell = (now = 102): Flow => ({ made: hour(n(10, now), n(1, 332)), used: n(60, 300) });
/** The steel line is on the board and an agent far off has its job. */
async function taken(by = 'kit', x = 400) {
  const r = rig(), a = r.agent(by, x), goes = () => r.texts().filter((t) => / goes there\.$/.test(t)).map((t) => t.split(' ').at(-3));
  r.world.flows = { coal: runs, 'steel-plate': steelFell() }; r.world.why = { 'steel-plate': STEEL };
  await a.job(); r.pass(2 * ASK_MS);
  const job = (await a.job())!;
  assert.match(r.texts()[0]!, /^Product fall, steel-plate: 102 a minute, 332 at best .*it is made at -301\.5, 137\.5 and too little does arrive\.$/);
  assert.deepEqual(goes(), [by]);
  return { ...r, a, job, goes };
}

test('a job that an order cut off, with nobody there and the number as low: 5 minutes after it was taken it is a teammate\'s, then the first one\'s again', async () => {
  const r = await taken();
  r.pass(40_000); await r.job.left!();
  assert.equal(r.texts().at(-1), 'Product fall, steel-plate: kit left it undone.');
  r.pass(BACK_MS - 40_000 - 1);
  assert.equal(await r.agent('otto', 0).job(), undefined, 'not a moment before');
  r.pass(1);
  assert.equal(await r.agent('kit', 0).job(), undefined, 'a teammate first');
  const second = (await r.agent('otto', 400).job())!;
  assert.match(second.text, /^Bring back the steel plate before your goal/);
  await second.done(); // a report without a visit and without more steel is no end either
  r.pass(BACK_MS - 1);
  assert.equal(await r.agent('kit', 0).job(), undefined);
  r.pass(1);
  assert.ok(await r.agent('kit', 0).job());
  assert.deepEqual(r.goes(), ['kit', 'otto', 'kit']);
  r.end();
});

test('nobody else is free: the same one has it again after twice the time; the holder of the fighter\'s role comes after the others too', async () => {
  const r = await taken();
  await r.job.left!(); r.pass(2 * BACK_MS - 1);
  assert.equal(await r.agent('kit').job(), undefined);
  r.pass(1);
  assert.ok(await r.agent('kit').job());
  r.end();
  const q = await taken('otto');
  await q.board.setCombat('kit');
  await q.job.left!(); q.pass(BACK_MS);
  assert.equal(await q.agent('kit').job(), undefined);
  assert.ok(await q.agent('juno').job());
  q.end();
});

test('somebody was at the machines, or where the ore is made: it does not come back before the next line; one tile too far is not there', async () => {
  for (const [x, y, again] of [[52, 80 + THERE_TILES, false], [-301.5 + THERE_TILES, 137.5, false], [52, 80 + THERE_TILES + 1, true]] as const) {
    const r = await taken(), at = { x: 400, y: 0 }, view = Object.assign(Object.create(r.board), { stocks: async (_: string, f: (b: object) => unknown) => f({ list: [], hot: [] }) }) as Board;
    await r.job.left!(); r.pass(BACK_MS);
    const c = fallDuty({ agent: 'juno', board: view, now: r.now, trouble: () => false, tick: async () => 1, hands: { flows: async () => r.world.flows, why: async () => STEEL, wanted: async () => true, packs: () => [], fields: async () => [], mines: async () => r.world.mines, said: async () => {}, self: async () => ({ position: { ...at } }), combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never } });
    const job = (await c.job())!;
    await c.offer();
    assert.ok(!r.texts().some((t) => / is there\.$/.test(t)));
    Object.assign(at, { x, y }); await c.offer(); await c.offer();
    assert.equal(r.texts().filter((t) => /: juno is there\.$/.test(t)).length, again ? 0 : 1);
    Object.assign(at, { x: 400, y: 0 }); await job.done(); r.pass(BACK_MS);
    assert.equal(!!await r.agent('otto', 0).job(), again);
    r.end();
  }
});

test('the number rises by a quarter of what was lost: the job does not come back; by less it does', async () => {
  for (const [rate, again] of [[160, false], [159, true]] as const) {
    const r = await taken();
    await r.job.left!(); r.world.flows = { coal: runs, 'steel-plate': steelFell(rate) }; r.pass(BACK_MS);
    assert.equal(!!await r.agent('otto', 0).job(), again);
    assert.equal(r.texts().includes('Product fall, steel-plate: it rises, 160 a minute.'), !again);
    r.end();
  }
});

test('while its task goes on a job is nobody else\'s; after a restart of its agent it is open again', async () => {
  const r = await taken();
  r.pass(2 * BACK_MS);
  assert.equal(await r.agent('otto', 0).job(), undefined);
  await r.a.offer();
  assert.ok(!r.texts().some((t) => /left it undone/.test(t)), 'its own steps do not end it');
  await r.agent('kit').offer(); // a new process
  assert.equal(r.texts().filter((t) => /kit left it undone\.$/.test(t)).length, 1);
  assert.ok(await r.agent('otto', 0).job());
  r.end();
});

test('all under orders after the job was cut off: one of them gets the line, once', async () => {
  const r = await taken(), otto = r.agent('otto', 0);
  await r.board.addPlan('human:pat', 'NOW: build a wall in the north');
  await r.job.left!(); r.pass(BACK_MS);
  assert.match((await otto.offer())!, /^Steel plate: 102 a minute.* Your order stays first/);
  r.pass(BACK_MS);
  assert.equal(await otto.offer(), undefined);
  r.end();
});

test('an agent whose orders all wait takes a fall job close by, one with an order to fight or one that may go on does not; drills give none', async () => {
  for (const [order, waits, gets] of [['send the ship', true, true], ['send the ship', false, false], ['attack the nest', true, false]] as const) {
    const r = rig(), a = r.agent('mira');
    await r.board.addPlan('human:pat', `NOW: ${order}`);
    await a.job(waits); await a.offer(); r.pass(ASK_MS);
    assert.equal(!!await a.job(waits), gets, order);
    const dry = drillDuty({ agent: 'mira', board: r.board, now: r.now, trouble: () => false, tick: async () => 1, hands: { self: async () => ({ position: { x: 0, y: 0 } }), combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never,
      drills: async () => Array.from({ length: 4 }, (_, i) => ({ name: 'electric-mining-drill', x: 3 * i, y: 0, drop: { x: 3 * i, y: 2 }, empty: true, ore: 'calcite' })) } });
    await r.board.message('juno', 'all', 'Empty drills at 4.5, 0: 4 of 4 calcite drills stand on ground with no ore left.', 1, true); r.pass(ASK_MS);
    assert.equal(await dry.job(waits), undefined, `${order}, drills`);
    r.end();
  }
});

test('with an order not reported done the job is given only within ORDER_TILES; one reported done holds nothing back', async () => {
  for (const [tiles, done, gets] of [[ORDER_TILES, false, true], [ORDER_TILES + 1, false, false], [500, false, false], [500, true, true]] as const) {
    const r = rig(), a = r.agent('mira', -88.5 + tiles);
    const id = await order(r.board, 'mira', done);
    await a.job(true); r.pass(ASK_MS + 500 * MS_PER_TILE);
    assert.equal(!!await a.job(true), gets, `${tiles} tiles, order ${id} done ${done}`);
    r.end();
  }
});

test('an offer to an agent that holds a job keeps its claim: no teammate gets a second job beside it', async () => {
  const r = await taken();
  await r.board.addPlan('human:pat', 'NOW: send the ship');
  r.world.flows = { coal: fell(4), 'steel-plate': steelFell() };
  r.pass(WATCH_MS); await r.agent('juno').offer(); // coal is said, by another
  r.pass(OFFER_MS + 500 * MS_PER_TILE);
  assert.equal(await r.a.offer(), undefined, 'kit has its job');
  assert.equal((await r.board.claimFuel('juno', ['ore-job'], 1)).length, 0, 'the claim is still kit\'s');
  r.end();
});

test('two hours with a fall that nobody can end and nobody goes to: TURNS jobs in an hour for the whole team, never two in BACK_MS', async () => {
  const r = rig(), team = ['kit', 'otto', 'juno'].map((a) => r.agent(a, 400)), at: number[] = [], start = r.now();
  r.world.flows = { coal: runs, 'steel-plate': steelFell() }; r.world.why = { 'steel-plate': STEEL };
  for (; r.now() - start < 2 * HOUR_MS; r.pass(30_000)) for (const d of team) { const job = await d.job(true); if (job) { at.push(r.now()); await job.done(); } }
  assert.ok(at.length <= 2 * TURNS && at.length > TURNS, String(at.length));
  assert.ok(at.every((t, i) => !i || t - at[i - 1]! >= BACK_MS));
  assert.ok(at.every((t) => at.filter((u) => u >= t && u - t < HOUR_MS).length <= TURNS));
  r.end();
});

test('where the missing thing is made is under attack: neither a job nor an offer; a raid elsewhere holds neither back', async () => {
  const hit = (x: number, y: number) => [{ type: 'entity_destroyed', name: 'stone-furnace', x, y, tick: 0 }];
  for (const [alerts, gets] of [[hit(-301.5, 137.5), false], [hit(-900, 900), true]] as const) for (const offer of [false, true]) {
    const r = rig(), a = r.agent('kit', 400);
    if (offer) await r.board.addPlan('human:pat', 'NOW: send the ship');
    r.world.flows = { coal: runs, 'steel-plate': steelFell() }; r.world.why = { 'steel-plate': STEEL };
    await (offer ? a.offer() : a.job()); r.pass(OFFER_MS + 500 * MS_PER_TILE);
    r.world.alerts = [...alerts];
    assert.equal(!!await (offer ? a.offer() : a.job()), gets, `offer ${offer}, given ${gets}`);
    r.end();
  }
});

const SLOW: Brake = { drills: 53, full: 22, furnaces: 29, name: 'transport-belt', x: -120.5, y: 130.5, count: 230, better: ['fast-transport-belt'], item: 'fast-transport-belt', stored: 5911 };
const SAID = 'Brake: 22 of 53 drills wait with a full output, 29 furnaces have no ore; the slowest belt between them is transport-belt at -120.5, 130.5 (230 of it), 5911 fast-transport-belt lie in store.';
test('steel falls for want of ore while the ore line is jammed: the line names the slow belt, the job the call that swaps it, and who stands there is there', async () => {
  const r = rig(), a = r.agent('kit', -120.5);
  r.world.flows = { coal: runs, 'steel-plate': steelFell() }; r.world.why = { 'steel-plate': STEEL }; r.world.brake = SLOW;
  await a.job(); r.pass(3 * ASK_MS);
  assert.deepEqual(r.world.braked, ['iron-ore -301.5,137.5']);
  assert.ok(r.texts()[0]!.endsWith(`wait for iron ore, it is made at -301.5, 137.5 and too little does arrive. ${SAID}`), r.texts()[0]);
  assert.ok(r.texts()[0]!.length <= 500);
  const job = (await a.job())!;
  assert.match(job.text, /\nThe belt holds it up, not the ore: get fast-transport-belt from the store into your bag, 230 for all of it, and call upgrade with fast-transport-belt, name transport-belt and an area round -120\.5, 130\.5, /);
  await job.done(); // 84 tiles from the belt
  assert.ok(!r.texts().some((t) => / is there\.$/.test(t)));
  r.end();
});

test('the look for a brake is told of trouble as the duty sees it: the trouble signal, or an attack', async () => {
  const r = rig(), seen: boolean[] = [];
  r.world.flows = { coal: runs, 'steel-plate': steelFell() }; r.world.why = { 'steel-plate': STEEL };
  r.world.panned = async (stop) => {
    seen.push(await stop());
    r.world.trouble = true; seen.push(await stop());
    r.world.trouble = false; r.world.enemies = [{ kind: 'unit', name: 'small-biter', distance: 5, count: 1 }]; seen.push(await stop());
  };
  await r.agent('a1').job();
  assert.deepEqual(seen, [false, true, true]);
  r.end();
});

test('a brake found on a line that was not read to its end says so', async () => {
  const r = rig();
  r.world.flows = { coal: runs, 'steel-plate': steelFell() }; r.world.why = { 'steel-plate': STEEL }; r.world.brake = { ...SLOW, cut: true };
  await r.agent('a1').job();
  assert.match(r.texts()[0]!, /lie in store\. Not all of the line was read\./);
  r.end();
});

test('ore falls, less than half of the drills are full: with a brake that is said and is a job; without one the line is as before', async () => {
  for (const [brake, re, gets] of [[SLOW, /Field at -88\.5, 46\.5: 22 of 53 electric-mining-drill wait with a full output, and its users go short\. Brake: /, true], [undefined, /12 of 12 electric-mining-drill in sight work\.$/, false], [new Error('no read'), /in sight work\.$/, false]] as const) {
    const r = rig(), a = r.agent('a1');
    r.world.flows = { 'iron-ore': fell(4), calcite: steady(130) }; r.world.fields = [look('working', { count: 12 })]; r.world.brake = brake;
    await a.job(); r.pass(ASK_MS);
    assert.match(r.texts()[0]!, re);
    assert.equal(!!await a.job(), gets);
    assert.equal(r.world.failed.length, brake instanceof Error ? 1 : 0);
    r.end();
  }
});

/** As the game told it on 2026-12-27: a field of 6 drills stands, and a working neighbour of its ore is within SAME_FIELD. */
const FIELD_TOLD = { x: -231, y: 121.5 }, NEIGHBOUR = { good: 'iron-ore', x: -252, y: 121.5 };
const night = (made: Flow = { made: hour(n(3, 3074), n(1, 2972)), used: n(60, 2900) }) => {
  const r = rig();
  r.world.flows = { 'iron-ore': made, calcite: steady(130) }; r.world.fields = [look('dry', { at: { x: -235.5, y: 121.5 }, count: 4, of: 6 })];
  r.world.mines = { fell: [fallen('iron-ore', FIELD_TOLD)], runs: [NEIGHBOUR], dark: false };
  return r;
};
const starts = (r: ReturnType<typeof rig>) => r.texts().filter((t) => /: this one stopped, /.test(t));

test('the night: 60 minutes, two agents by turns and a restart, a worn-out field beside a working one: at most 3 lines', async () => {
  const r = night();
  let duties = [r.agent('otto'), r.agent('kit')];
  for (let m = 0; m < 60; m++, r.pass(ASK_MS)) { if (m === 30) duties = [r.agent('otto'), r.agent('kit')]; for (const d of duties) await d.offer(); }
  assert.ok(r.texts().length <= 3, r.texts().join('\n'));
  assert.equal(starts(r).length, 1);
  assert.ok(!r.texts().some((t) => /: over/.test(t)));
  r.end();
});

test('a field seen dry 12, 55 and 90 minutes late is told and is a job', async () => {
  for (const late of [12, 55, 90]) {
    const r = night({ made: hour(n(12, 2000), n(1, 3000)), used: n(60, 1900) }), a = r.agent('a1'), dry = r.world.fields;
    r.world.fields = [look('working', { at: { x: -235.5, y: 121.5 } })]; r.world.mines.fell[0]!.empty = [];
    for (let m = 0; m < late; m++, r.pass(ASK_MS)) await a.offer();
    assert.equal(starts(r).length, 0);
    r.world.fields = dry; r.world.mines.fell[0]!.empty = r.world.mines.fell[0]!.diggers; r.pass(SAY_MS);
    await a.job(); r.pass(2 * ASK_MS);
    assert.match((await a.job())!.text, /build_mine with move_empty true, ore iron-ore/, String(late));
    assert.equal(starts(r).length, 1);
    r.end();
  }
});

test('two fields 23 tiles apart, the second stops 10 minutes later: both told; a centre that shifts 4 tiles stays one story', async () => {
  const r = night(), a = r.agent('a1');
  await a.offer(); r.pass(10 * ASK_MS);
  r.world.mines = { fell: [fallen('iron-ore', FIELD_TOLD), fallen('iron-ore', { x: -208, y: 121.5 })], runs: [], dark: false };
  r.world.fields = [look('dry', { at: { x: -208, y: 121.5 } })];
  await a.offer();
  assert.deepEqual(starts(r).map((t) => t.split(':')[0]), ['Ore fall, iron-ore field at -231, 121.5', 'Ore fall, iron-ore field at -208, 121.5']);
  r.pass(WATCH_MS); r.world.mines = { fell: [fallen('iron-ore', { x: -227, y: 121.5 })], runs: [], dark: false };
  await a.offer();
  assert.equal(starts(r).length, 2);
  r.end();
});

test('over after that field delivered for 5 minutes; it starts anew within 30 minutes only when 5 % less is made than at that end', async () => {
  for (const [rate, again] of [[2850, false], [2820, true]] as const) {
    const r = night({ made: n(60, 2970), used: n(60, 2900) }), a = r.agent('a1'), fell = r.world.mines.fell;
    await a.offer();
    r.world.mines = { fell: [], runs: [NEIGHBOUR, { good: 'iron-ore', ...FIELD_TOLD }], dark: false };
    r.pass(WATCH_MS); await a.offer();
    r.pass(WATCH_MS - ASK_MS); await a.offer();
    assert.ok(!r.texts().some((t) => /: over/.test(t)), 'exactly 5 minutes, not before');
    r.pass(WATCH_MS); await a.offer();
    assert.equal(r.texts().at(-1), 'Ore fall, iron-ore field at -231, 121.5: over, the field delivers.');
    r.world.mines = { fell, runs: [NEIGHBOUR], dark: false }; r.world.flows = { 'iron-ore': { made: [...n(3, rate), ...n(57, 2970)], used: n(60, 2900) }, calcite: steady(130) };
    r.pass(WATCH_MS); await a.offer();
    assert.equal(starts(r).length, again ? 2 : 1, String(rate));
    r.end();
  }
});
