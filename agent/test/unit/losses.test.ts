// What biters destroy is noted once for the team and one agent builds it again (losses.ts). The world here is a list of
// things; a fake of the sense reads it, and the job's build_plan call is carried out on it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LossRead, Lost, Shown } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { ABSENT_MS, Board } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { beltDirections, JOB_TURNS, lossTracker, noteLosses, planOf, QUIET_MS, rebuildText, REST_MS, type Loss , noteRefusals } from '../../src/losses.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const DIR: Record<string, number> = { north: 0, east: 4, south: 8, west: 12 };
const belt = (x: number, y: number, direction: number): Shown => ({ name: 'transport-belt', x, y, direction });
const kindOf = (name: string) => (name === 'gun-turret' ? 'ammo-turret' : name);
const same = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 0.5;

/** A belt running east along y 0.5 from x 0.5 to 29.5, with an inserter beside it that picks up from the belt (north of it). */
function world() {
  const things: Shown[] = [...Array.from({ length: 30 }, (_, i) => belt(i + 0.5, 0.5, 4)), { name: 'inserter', x: 14.5, y: 1.5, direction: 0 }];
  const alerts: Lost[] = [], hot: { x: number; y: number }[] = [];
  let tick = 1000;
  const destroy = (gone: (t: Shown) => boolean) => {
    tick += 10;
    for (const t of things.filter(gone)) { things.splice(things.indexOf(t), 1); alerts.push({ name: t.name, x: t.x, y: t.y, kind: kindOf(t.name), tick }); }
  };
  /** Belts 8.5 to 19.5 and the inserter: 13 things. */
  const attack = () => destroy((t) => (t.name === 'transport-belt' && t.x > 8 && t.x < 20) || t.name === 'inserter');
  const read = async (places: Loss[]): Promise<LossRead> => ({
    tick: (tick += 1), position: { x: 0, y: 5 }, lost: [...alerts], hot: [...hot],
    places: places.map((p) => ({
      name: p.name, x: p.x, y: p.y, stands: things.some((t) => t.name === p.name && same(t, p)),
      ends: things.filter((t) => t.name === 'transport-belt' && Math.abs(t.x - p.x) + Math.abs(t.y - p.y) === 1),
    })),
  });
  return { things, alerts, hot, destroy, attack, read };
}

/** This agent looked at the whole screen before the attack. */
const looked = (things: Shown[]) => {
  const m = new Memory();
  m.remember('around', 'a', { entities: things.map((t) => ({ name: t.name, position: { x: t.x, y: t.y }, direction: t.direction })) }, { tick: 1, wall: 0 });
  m.remember('placed', 'p', { name: 'transport-belt', position: { x: 0.5, y: 0.5 } }, { tick: 1, wall: 0 });
  return m;
};

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'losses-')), clock = { t: 1_000_000 };
  const board = new Board(dir, { now: () => clock.t }), w = world();
  const mk = (agent: string, memory = looked(w.things)) => lossTracker({ board, agent, memory, read: w.read, now: () => clock.t });
  const list = () => board.losses('lead', (b) => b.list.filter((l) => !l.done));
  const later = (ms: number) => { clock.t += ms; };
  return { board, clock, w, mk, list, later, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** What rebuild_losses builds for the job: the plan of the open losses. */
const entries = async (s: ReturnType<typeof setup>, text: string) => {
  assert.match(text, /call rebuild_losses with x -?\d+, y -?\d+, radius \d+/);
  return planOf(await s.list()).entries;
};
const build = async (s: ReturnType<typeof setup>, text: string) => {
  const w = s.w;
  for (const e of await entries(s, text)) if (!w.things.some((t) => t.name === e.name && same(t, e))) w.things.push({ name: e.name, x: e.x, y: e.y, ...(e.direction ? { direction: DIR[e.direction] } : {}) });
};

test('12 belt tiles and an inserter: one list, one job for one agent with the directions they had, and the list is empty afterwards', async () => {
  const s = setup();
  const mira = s.mk('mira'), kit = s.mk('kit'), ada = s.mk('ada');
  const before = structuredClone(s.w.things);
  s.w.attack();
  await Promise.all([mira.scan(), kit.scan(), ada.scan()]);
  assert.equal((await s.list()).length, 13); // three agents heard it: one entry each thing
  assert.equal(await mira.job(), undefined); // not yet quiet
  s.later(QUIET_MS);
  const text = (await kit.job())!;
  assert.match(text, /destroyed (12 transport-belt, 1 inserter|1 inserter, 12 transport-belt) /);
  assert.equal(await mira.job(), undefined); // no two agents on one group
  assert.equal(await ada.job(), undefined);
  await build(s, text);
  const key = (t: Shown) => `${t.name} ${t.x},${t.y} ${t.direction}`;
  assert.deepEqual(s.w.things.map(key).sort(), before.map(key).sort());
  s.later(6000);
  assert.equal(await kit.job(), undefined);
  assert.deepEqual(await s.list(), []);
  s.later(6000);
  await mira.scan(); // the alerts are still listed by the game: nothing comes back
  assert.deepEqual(await s.list(), []);
  s.w.attack(); // destroyed again: it counts again
  s.later(6000);
  await mira.scan();
  assert.equal((await s.list()).length, 13);
  s.end();
});

test('without any earlier look the belt directions follow from the ends that stand, round a corner too', () => {
  const lost = (x: number, y: number, ends: Shown[] = []): Loss => ({ name: 'transport-belt', kind: 'transport-belt', x, y, tick: 1, at: 1, ends });
  const of = (list: Loss[]) => { const d = beltDirections(list); return list.map((l) => d.get(l)); };
  // east, then south: a feeder at the start only
  assert.deepEqual(of([lost(1.5, 0.5, [belt(0.5, 0.5, 4)]), lost(2.5, 0.5), lost(3.5, 0.5), lost(3.5, 1.5), lost(3.5, 2.5)]), [4, 4, 8, 8, 8]);
  // the start of the line is gone too: back from where it goes on, westwards
  assert.deepEqual(of([lost(3.5, 0.5), lost(2.5, 0.5), lost(1.5, 0.5, [belt(0.5, 0.5, 12)])]), [12, 12, 12]);
  // nothing stands beside them: not guessed
  assert.deepEqual(of([lost(1.5, 0.5), lost(2.5, 0.5)]), [undefined, undefined]);
});

test('an agent that never looked gets the directions from the standing ends; an unknown inserter is said, not guessed', async () => {
  const s = setup();
  const kit = s.mk('kit', new Memory());
  s.w.attack();
  await kit.scan();
  s.later(QUIET_MS);
  const text = (await kit.job())!;
  assert.equal((await entries(s, text)).length, 12);
  assert.ok((await entries(s, text)).every((e) => e.direction === 'east'));
  assert.match(text, /not known: inserter at 14.5, 1.5/);
  s.end();
});

test('while the attack goes on nobody gets the job', async () => {
  const s = setup();
  const mira = s.mk('mira');
  s.w.attack();
  for (let i = 0; i < 20; i++) { s.w.hot.splice(0, 1, { x: 22, y: 0 }); assert.equal(await mira.job(), undefined); s.later(6000); } // two minutes of fighting
  s.w.hot.length = 0;
  s.later(QUIET_MS - 6000 - 1);
  assert.equal(await mira.job(), undefined);
  s.later(6000);
  assert.ok(await mira.job());
  s.end();
});

test('rebuilt by a teammate or a human meanwhile, or taken down by the team: it leaves the list and no job is given', async () => {
  const s = setup();
  const mira = s.mk('mira');
  s.w.attack();
  await mira.scan();
  s.w.things.push(...Array.from({ length: 12 }, (_, i) => belt(i + 8.5, 0.5, 4)));
  await s.board.noted('kit', 'touch', { act: 'pick_up_entity', entity: 'inserter', x: 14.5, y: 1.5 });
  s.later(QUIET_MS);
  assert.equal(await mira.job(), undefined);
  assert.deepEqual(await s.list(), []);
  s.end();
});

test('far from the base does not count; a silent holder loses the job; a job that brings nothing is given up', async () => {
  const s = setup();
  s.w.alerts.push({ name: 'transport-belt', kind: 'transport-belt', x: 600.5, y: 0.5, tick: 900 });
  const mira = s.mk('mira'), kit = s.mk('kit');
  s.w.attack();
  await mira.scan();
  assert.equal((await s.list()).length, 13);
  s.later(QUIET_MS);
  assert.ok(await mira.job());
  assert.equal(await kit.job(), undefined);
  s.later(ABSENT_MS);
  assert.ok(await kit.job());
  for (let i = 1; i < JOB_TURNS; i++) { s.later(6000); assert.ok(await kit.job()); }
  s.later(6000);
  assert.equal(await kit.job(), undefined);
  // one more round after the rest, then the group is offered no more: the turns are capped
  s.later(REST_MS);
  for (let i = 0; i < JOB_TURNS; i++) { assert.ok(await kit.job()); s.later(6000); }
  assert.equal(await kit.job(), undefined);
  assert.ok((await s.list()).every((l) => l.left)); // offered no more, not forgotten
  s.end();
});

test('inside one 90 s call a loss at second 10 is seen, though its alert lives 30 s only; the timer ends with the stop', async (t) => {
  const s = setup();
  t.mock.timers.enable({ apis: ['setInterval'] });
  let reads = 0, second = 0;
  const alive = () => (second >= 10 && second < 40 ? s.w.alerts : []);
  const tracker = lossTracker({ board: s.board, agent: 'mira', memory: looked(s.w.things), now: () => s.clock.t,
    read: async (p) => { reads++; const r = await s.w.read(p); return { ...r, lost: [...alive()] }; } });
  const stop = tracker.watch();
  for (second = 1; second <= 90; second++) { // nothing else calls the tracker: the agent sits in one call
    if (second === 10) s.w.attack();
    s.later(1000);
    t.mock.timers.tick(1000);
    await tracker.idle();
  }
  assert.equal((await s.list()).length, 13);
  assert.ok(reads <= 9, `${reads} reads in 90 s`);
  stop();
  const before = reads;
  s.later(60_000);
  t.mock.timers.tick(60_000);
  await tracker.idle();
  assert.equal(reads, before);
  s.end();
});

test('a run reads beside a long model call and stops reading when it ends; a failing read leaves one trace line', async () => {
  const s = setup();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'losses-run-'));
  let reads = 0;
  const scripted = new ScriptedModel([say('done')]);
  const model = { ...scripted, call: async (...a: Parameters<ScriptedModel['call']>) => { await new Promise((r) => setTimeout(r, 120)); return scripted.call(...a); } } as unknown as ScriptedModel;
  await executeRun({ agent: 'mira', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 3 }, {
    model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), board: s.board, lossEveryMs: 20,
    connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), losses: async () => { reads++; throw new Error('no sense'); } }) });
  assert.equal(reads, 1); // the other timer beats fall inside the 5 s gap
  const traces = fs.readdirSync(path.join(dir, 'traces'), { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl') && !f.includes('.model.'));
  const lines = traces.flatMap((f) => fs.readFileSync(path.join(dir, 'traces', f), 'utf8').split('\n')).filter((l) => l.includes('losses_failed'));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /no sense/);
  fs.rmSync(dir, { recursive: true, force: true });
  s.end();
});

test('each kind of failure is told once, and job() does not throw', async () => {
  const s = setup();
  const told: string[] = [];
  let reads = 0;
  const tracker = lossTracker({ board: s.board, agent: 'mira', memory: new Memory(), now: () => s.clock.t, failed: (k) => told.push(k),
    read: async () => { reads++; throw new Error('gone'); } });
  for (let i = 0; i < 3; i++) { assert.equal(await tracker.job(), undefined); s.later(6000); }
  assert.ok(reads >= 3);
  assert.deepEqual(told, ['read']);
  s.end();
});

const lostBelt = (x: number, y: number, ends: Shown[] = []): Loss => ({ name: 'transport-belt', kind: 'transport-belt', x, y, tick: 1, at: 1, ends });
const row = (from: number, to: number, y: number) => Array.from({ length: to - from + 1 }, (_, i) => lostBelt(from + i + 0.5, y));

test('two lanes side by side: never turned into the other one', () => {
  const lanes = (beyond: boolean) => {
    const list = [...row(8, 19, 0.5), ...row(8, 19, 1.5)];
    list[0]!.ends = [belt(7.5, 0.5, 4)];
    list[12]!.ends = [belt(7.5, 1.5, 4)];
    if (beyond) { list[11]!.ends = [belt(20.5, 0.5, 4)]; list[23]!.ends = [belt(20.5, 1.5, 4)]; }
    const d = beltDirections(list);
    return list.map((l) => d.get(l));
  };
  assert.deepEqual(lanes(true), Array(24).fill(4));
  const open = lanes(false); // the line ends were taken too
  assert.ok(open.every((d) => d === 4 || d === undefined), String(open));
  assert.equal(open.filter((d) => d === 4).length >= 22, true);
  // only the far lane stands beyond: the same from the back, where the start was taken
  const back = [...row(8, 19, 0.5), ...row(8, 19, 1.5)];
  back[11]!.ends = [belt(20.5, 0.5, 4)]; back[23]!.ends = [belt(20.5, 1.5, 4)];
  const d = beltDirections(back);
  assert.ok(back.every((l) => d.get(l) === 4 || d.get(l) === undefined));
  assert.equal(d.get(back[11]!), 4);
});

test('a line that ends beside another belt: not known, and the job says what stands there', () => {
  const list = row(8, 10, 0.5);
  list[0]!.ends = [belt(7.5, 0.5, 4)];
  list[2]!.ends = [belt(10.5, 1.5, 4)];
  const d = beltDirections(list);
  assert.deepEqual(list.map((l) => d.get(l)), [4, 4, undefined]);
  assert.match(rebuildText(list), /not known: transport-belt at 10.5, 0.5 \(standing beside it: transport-belt at 10.5, 1.5 running east\)/);
});

test('standing belts beside a loss that no screen shows come from an earlier look', () => {
  const s = setup();
  s.w.attack();
  const book = { now: 1, list: [], hot: [], removals: [], turrets: [], assault: [], anchors: [], absent: () => false } as Parameters<typeof noteLosses>[0];
  const memory = looked([belt(7.5, 0.5, 4)]);
  noteLosses(book, { tick: 5000, position: { x: 0, y: 0 }, lost: [{ name: 'transport-belt', kind: 'transport-belt', x: 8.5, y: 0.5, tick: 2 }], hot: [], places: [] }, memory);
  assert.deepEqual(book.list[0]!.ends, [belt(7.5, 0.5, 4)]);
  assert.equal(beltDirections(book.list).get(book.list[0]!), 4);
  s.end();
});

test('a new loss that joins two claimed groups leaves the whole to one of them', async () => {
  const s = setup();
  const mira = s.mk('mira'), kit = s.mk('kit');
  s.w.destroy((t) => t.name === 'transport-belt' && (t.x < 2 || (t.x > 16 && t.x < 18)));
  await mira.scan();
  s.later(QUIET_MS);
  assert.ok(await mira.job());
  assert.ok(await kit.job());
  s.w.destroy((t) => t.name === 'transport-belt' && t.x > 2 && t.x < 16);
  s.later(6000);
  await mira.scan();
  s.later(QUIET_MS);
  const got = [await mira.job(), await kit.job()].filter(Boolean);
  assert.equal(got.length, 1);
  assert.equal((await entries(s, got[0]!)).length, 18);
  s.end();
});

test('a tile that holds another thing now leaves the list', async () => {
  const s = setup();
  const tracker = lossTracker({ board: s.board, agent: 'mira', memory: new Memory(), now: () => s.clock.t,
    read: async (p) => { const r = await s.w.read(p); return { ...r, places: r.places.map((q) => ({ ...q, taken: q.x === 8.5 })) }; } });
  s.w.attack();
  await tracker.scan();
  s.later(6000);
  await tracker.scan();
  const left = await s.list();
  assert.equal(left.length, 12);
  assert.ok(!left.some((l) => l.x === 8.5));
  s.end();
});

test('twenty lone walls get one job turn each, then a line on the board', async () => {
  const s = setup();
  for (let i = 0; i < 20; i++) s.w.alerts.push({ name: 'stone-wall', kind: 'wall', x: 0.5 + (i % 5) * 20, y: 30.5 + Math.floor(i / 5) * 20, tick: 900 });
  const mira = s.mk('mira', new Memory()); // knows no building: the walls are not judged lone, only worth one try
  await mira.scan();
  s.later(QUIET_MS);
  let turns = 0;
  for (let i = 0; i < 120; i++) { if (await mira.job()) turns++; s.later(6000); }
  s.later(REST_MS);
  assert.equal(await mira.job(), undefined);
  assert.equal(turns, 20);
  assert.deepEqual(await s.list(), []);
  const lines = (await s.board.list('lead')).messages.filter((m) => /Not rebuilt after one try/.test(m.text));
  assert.equal(lines.length, 20);
  s.end();
});

test('a lone wall refused for a passing reason only rests: it is offered again later', async () => {
  const s = setup();
  s.w.alerts.push({ name: 'stone-wall', kind: 'wall', x: 0.5, y: 30.5, tick: 900 });
  const mira = s.mk('mira', new Memory());
  await mira.scan();
  s.later(QUIET_MS);
  assert.ok(await mira.job());
  await s.board.losses('mira', (book) => { noteRefusals(book, 'mira', [{ loss: book.list[0]!, reason: 'kit stands on the spot' }]); return undefined; });
  let turns = 0;
  for (let i = 0; i < 600; i++) { if (await mira.job()) turns++; s.later(6000); } // one hour
  assert.ok(turns >= 3 && turns <= 8, `${turns} turns`);
  assert.ok(!(await s.board.list('lead')).messages.some((m) => /Not rebuilt after one try/.test(m.text)));
  s.end();
});

test('a stay run takes the job as a model turn', async () => {
  const s = setup();
  const prompts: string[] = [], ctl = new AbortController();
  const model = new ScriptedModel([say('ok'), say('ok')]);
  const hands = fakeHands().hands;
  const charter = { name: 'c', version: 1, text: 'Wood.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] } as unknown as Charter;
  const tracer = createTracer({ sink: () => {} });
  let tick = 100;
  await runCharter({
    agent: 'mira', charter, memory: new Memory(), events: [], tracer, clock: { tick: async () => (tick += 10) }, signal: ctl.signal,
    stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 0 }, sleep: async () => {},
    mend: async () => 'Rebuild first: THE JOB',
    runOne: async (goal, t) => { prompts.push(goal); ctl.abort(); return runTask({ agent: 'mira', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 2, timeoutMs: 5000 }); },
  });
  assert.match(prompts[0]!, /^Rebuild first: THE JOB/);
  s.end();
});
