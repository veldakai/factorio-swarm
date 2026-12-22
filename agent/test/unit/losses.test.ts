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
import { beltDirections, JOB_TURNS, lossTracker, QUIET_MS, REST_MS, type Loss } from '../../src/losses.ts';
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

const entries = (text: string): { name: string; x: number; y: number; direction?: string }[] => JSON.parse(/entities (\[.*\])$/m.exec(text)![1]!);
const build = (w: ReturnType<typeof world>, text: string) => {
  for (const e of entries(text)) if (!w.things.some((t) => t.name === e.name && same(t, e))) w.things.push({ name: e.name, x: e.x, y: e.y, ...(e.direction ? { direction: DIR[e.direction] } : {}) });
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
  build(s.w, text);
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
  assert.equal(entries(text).length, 12);
  assert.ok(entries(text).every((e) => e.direction === 'east'));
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
  // one more round after the rest, then the group is dropped: the turns are capped
  s.later(REST_MS);
  for (let i = 0; i < JOB_TURNS; i++) { assert.ok(await kit.job()); s.later(6000); }
  assert.equal(await kit.job(), undefined);
  assert.deepEqual(await s.list(), []);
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
