// Team play: units of the charter, who takes which, the wait, failure, and the driver running only its own unit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import { loadCharter, type Charter, type Results } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { ownView, placedByMe, Team, unitsOf } from '../../src/team.ts';
import { fakeHands } from './helpers.ts';
import { parseRunArgs } from '../../src/args.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
const done = (...ids: string[]): Results => new Map(ids.map((i) => [i, { status: 'done' as const, reason: 'x' }]));
const inv = (n: string, c: number) => ({ kind: 'state', is: 'inventory_at_least', item: n, count: c }) as const;
const charter: Charter = {
  name: 'two', version: 1, text: 'Two parts.', profile: {},
  goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'wood-part', title: 'Wood part', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }] },
    { id: 'stone-part', title: 'Stone part', kind: 'milestone', children: [{ id: 'stone', title: 'Carry 3 stone', kind: 'task', check: inv('stone', 3) }] },
  ] }],
};

test('the units of burner-city-2 are its seven task groups, placement ones open to all', () => {
  const u = unitsOf(loadCharter('burner-city-2'));
  assert.deepEqual(u.map((x) => [x.id, x.building]), [['iron-line', true], ['coal-supply', true], ['copper-line', true], ['running', false], ['coal-reserve', false], ['materials', false], ['first-research', false]]);
});

test('two agents take different units; a unit that needs the base waits for the earlier ones', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const real = unitsOf(loadCharter('burner-city-2'));
  const mk = (agent: string) => new Team({ board, agent, charter: loadCharter('burner-city-2') });
  const a = mk('a1'), b = mk('a2');
  const ta = await a.assign(new Map()), tb = await b.assign(new Map());
  assert.deepEqual([ta.kind === 'work' && ta.unit.id, tb.kind === 'work' && tb.unit.id], ['iron-line', 'coal-supply']);
  const tc = await a.assign(new Map()); // still holding iron-line
  assert.equal(tc.kind === 'work' && tc.unit.id, 'iron-line');
  // a1 finishes its unit and its claims go back; a2 takes the third placement unit meanwhile
  await board.claimArea('a1', { x1: 0, y1: 0, x2: 5, y2: 5 }, 'iron');
  const t2 = await a.assign(done('iron-line'));
  assert.equal(t2.kind === 'work' && t2.unit.id, 'copper-line');
  assert.equal((await board.myClaims('a1')).length, 0);
  // nothing else may start: running needs every earlier unit done, and coal-supply is still held
  const t3 = await mk('a3').assign(done('iron-line'));
  assert.equal(t3.kind, 'wait');
  assert.match(t3.kind === 'wait' ? t3.reason : '', /coal-supply \(a2\)/);
  assert.equal(real.length, 7);
  fs.rmSync(dir, { recursive: true, force: true });
});

const seen = (n: string) => ({ kind: 'state', is: 'seen_at_least', entity: n, count: 1 }) as const;
const parallel: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'p1', title: 'Part 1', kind: 'milestone', children: [{ id: 'f1', title: 'A furnace', kind: 'task', check: seen('stone-furnace') }] },
  { id: 'p2', title: 'Part 2', kind: 'milestone', children: [{ id: 'f2', title: 'A chest', kind: 'task', check: seen('wooden-chest') }] },
] }] };

test('a failed unit is not taken again, and the team ends when every unit is done or failed', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const a = new Team({ board, agent: 'a1', charter: parallel }), b = new Team({ board, agent: 'a2', charter: parallel });
  const ta = await a.assign(new Map()), tb = await b.assign(new Map());
  assert.ok(ta.kind === 'work' && tb.kind === 'work' && ta.unit.id !== tb.unit.id);
  await a.fail((ta as any).unit, 'blocked');
  assert.equal((await a.assign(new Map())).kind, 'wait'); // the partner's unit is still open work, a1 has nothing to take
  const end = await b.assign(done((tb as any).unit.id));
  assert.deepEqual(end, { kind: 'end', failed: [(ta as any).unit.id] });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('two processes posting at once make one task per unit', async () => {
  const dir = tmp();
  const [x, y] = [new Board(dir), new Board(dir)];
  await Promise.all([new Team({ board: x, agent: 'a1', charter: parallel }).assign(new Map()), new Team({ board: y, agent: 'a2', charter: parallel }).assign(new Map())]);
  assert.equal((await x.allTasks('a1')).length, 2);
  assert.deepEqual((await x.allTasks('a1')).map((t) => t.agent).sort(), ['a1', 'a2']); // one each, none twice
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ownView shows only hovered machines this agent placed; placedByMe agrees', () => {
  const m = new Memory(), now = { tick: 1, wall: 0 };
  m.remember('placed', 'mine', { name: 'stone-furnace', position: { x: 1, y: 1 } }, now);
  m.remember('at', 'k1', { name: 'stone-furnace', position: { x: 1.2, y: 1 } }, now);
  m.remember('at', 'k2', { name: 'stone-furnace', position: { x: 9, y: 9 } }, now);
  m.remember('inventory', 'me', [], now);
  assert.deepEqual(ownView(m).keys('at'), ['k1']);
  assert.deepEqual(ownView(m).keys('inventory'), ['me']);
  assert.equal(placedByMe(m)('stone-furnace', { x: 9, y: 9 }), false);
  assert.equal(placedByMe(m)('stone-furnace', { x: 1, y: 1.5 }), true);
});

test('--team needs a charter and no planner', () => {
  assert.equal(parseRunArgs(['a1', '--charter', 'c', '--team']).team, true);
  assert.throws(() => parseRunArgs(['a1', '--goal', 'g', '--team']), /--team needs --charter/);
  assert.throws(() => parseRunArgs(['a1', '--charter', 'c', '--planner', '--team']), /--team/);
});

test('the driver does only its own unit, waits while the partner works, and completes when the partner is done', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const spans: SpanRecord[] = [];
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  const team = new Team({ board, agent: 'a1', charter });
  // the partner took the stone part before this agent started
  await board.ensureTask('wood-part: Wood part', 'team');
  const stone = await board.ensureTask('stone-part: Stone part', 'team');
  await board.claimTask(stone.id, 'a2');
  let tick = 100, sleeps = 0;
  const model = new ScriptedModel([say('got wood')]);
  const hands = fakeHands().hands;
  const out = await runCharter({
    agent: 'a1', charter, memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, team,
    sleep: async () => { if (++sleeps === 2) await board.complete(stone.id, 'a2', 'done', 'stone'); },
    runOne: async (goal, t) => {
      memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick, wall: 0 });
      assert.match(goal, /Your goal now: Carry 2 wood/);
      assert.match(goal, /Team: you are a1/);
      assert.match(goal, /stone-part held by a2/);
      return runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  assert.equal(out.outcome, 'complete');
  assert.equal(out.tasks, 1);
  assert.ok(sleeps >= 2);
  assert.ok(spans.some((s) => s.name === 'team_wait'));
  assert.deepEqual((await board.allTasks('a1')).map((t) => t.state), ['done', 'done']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a unit whose goal is never done is failed on the board and the run ends stuck, not endlessly', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const tracer = createTracer({ sink: () => {} });
  let tick = 100;
  const model = new ScriptedModel([say('no'), say('no'), say('no')]);
  const hands = fakeHands().hands;
  const out = await runCharter({
    agent: 'a1', charter, memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, team: new Team({ board, agent: 'a1', charter }),
    limits: { maxAttempts: 1 }, sleep: async () => {},
    runOne: (goal, t) => runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }),
  });
  assert.equal(out.outcome, 'stuck');
  assert.match(out.detail, /unit\(s\) failed: wood-part, stone-part/); // the second one could never open
  assert.deepEqual((await board.allTasks('a1')).map((t) => t.state), ['failed', 'open']);
  fs.rmSync(dir, { recursive: true, force: true });
});
