// Turrets come first for one agent, and a claimed unit its holder is not working goes back to open (stay mode, team.ts rule 9).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { ABSENT_MS, Board } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter, Results } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { LOW_TURRET, TURRET_FACT_MS, TURRET_REST_MS, TURRET_TURNS, Team, type Turn } from '../../src/team.ts';
import { fakeHands } from './helpers.ts';

const bag = (id: string) => ({ id: `${id}-part`, title: id, kind: 'milestone', children: [{ id, title: `Carry ${id}`, kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: id, count: 2 } }] }) as const;
const defence = { id: 'defence', title: 'Defence', kind: 'milestone', children: [{ id: 'turrets-fed', title: 'Turrets are fed by themselves', kind: 'task', check: { kind: 'state', is: 'runs_itself', entity: 'gun-turret', count: 1 } }] } as const;
const charter = { name: 'guard', version: 1, text: 'Wood, stone, defence.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [bag('wood'), bag('stone'), defence] }] } as unknown as Charter;
const nothing: Results = new Map();
const fed: Results = new Map([['turrets-fed', { status: 'done', reason: 'x' }]]);

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turrets-')), clock = { t: 1_000_000 };
  const board = new Board(dir, { now: () => clock.t });
  const mk = (agent: string) => {
    const memory = new Memory();
    const team = new Team({ board, agent, charter, memory, now: () => clock.t });
    team.enableIdleWork(true);
    return { team, memory, look: (x: number, ammo: number) => memory.remember('at', `${x},0`, { name: 'gun-turret', position: { x, y: 0 }, ammo: [{ name: 'firearm-magazine', count: ammo }] }, { tick: clock.t, wall: 0 }) };
  };
  const held = async (agent: string) => (await board.allTasks('lead')).filter((t) => t.agent === agent && t.state === 'claimed').map((t) => t.goal.split(':')[0]!.replace('-part', ''));
  return { dir, clock, board, mk, held, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
};
const unit = (t: Turn) => (t.kind === 'work' ? t.unit.id.replace('-part', '') : t.kind);
/** Claims all three units for one agent, as a restart that takes back its failed units did. */
const hoard = async (board: Board, team: Team, agent: string) => {
  await team.assign(nothing);
  for (const t of await board.allTasks(agent)) await board.claimTask(t.id, agent);
};

test('a holder works one unit: the others it holds go back to open and the next free agent takes one', async () => {
  const s = setup();
  const mira = s.mk('mira'), kit = s.mk('kit');
  await hoard(s.board, mira.team, 'mira');
  assert.equal((await s.held('mira')).length, 3);
  assert.equal(unit(await mira.team.assign(nothing)), 'wood');
  assert.deepEqual(await s.held('mira'), ['wood']);
  assert.equal(unit(await kit.team.assign(nothing)), 'stone');
  // and what is really worked stays: many turns on, nothing moves
  const before = s.board.events('task_reopened').length;
  for (let i = 0; i < 10; i++) { s.clock.t += 60_000; assert.equal(unit(await mira.team.assign(nothing)), 'wood'); assert.equal(unit(await kit.team.assign(nothing)), 'stone'); }
  assert.equal(s.board.events('task_reopened').length, before);
  s.end();
});

test('turrets empty while the holder of defence works another unit: one agent gets the job, the other does not', async () => {
  const s = setup();
  const mira = s.mk('mira'), kit = s.mk('kit');
  await hoard(s.board, mira.team, 'mira');
  await mira.team.assign(nothing);
  kit.look(5, 0);
  const k = await kit.team.assign(nothing);
  assert.equal(k.kind, 'turrets');
  assert.match(k.kind === 'turrets' ? k.job.text : '', /1 gun turrets are low on magazines: \[gps=5,0\] has 0/);
  assert.equal(unit(await mira.team.assign(nothing)), 'wood');
  assert.equal((await kit.team.assign(nothing)).kind, 'turrets');
  s.end();
});

test('the job holder gives its units back and takes the turrets; the defence unit is left to it', async () => {
  const s = setup();
  const mira = s.mk('mira'), kit = s.mk('kit');
  await mira.team.assign(nothing); // mira: wood
  mira.look(5, 0);
  assert.equal((await mira.team.assign(nothing)).kind, 'turrets');
  assert.deepEqual(await s.held('mira'), []);
  assert.equal(unit(await kit.team.assign(nothing)), 'wood');
  s.clock.t += 1000;
  const others = (await s.board.allTasks('kit')).filter((t) => t.state === 'claimed').map((t) => t.goal.split(':')[0]);
  assert.ok(!others.includes('defence'));
  s.end();
});

test(`all turrets loaded changes nothing; low is under ${LOW_TURRET} exactly; an old look does not count`, async () => {
  const s = setup();
  const mira = s.mk('mira');
  mira.look(5, LOW_TURRET);
  assert.equal(unit(await mira.team.assign(fed)), 'wood');
  mira.look(6, LOW_TURRET - 1);
  s.clock.t += 1;
  assert.equal((await mira.team.assign(fed)).kind, 'turrets');
  s.clock.t += TURRET_FACT_MS;
  assert.equal((await mira.team.assign(fed)).kind, 'work');
  s.end();
});

test('a silent holder loses the job to the next free agent', async () => {
  const s = setup();
  const mira = s.mk('mira'), kit = s.mk('kit');
  mira.look(5, 0);
  assert.equal((await mira.team.assign(nothing)).kind, 'turrets');
  s.clock.t += ABSENT_MS - 1;
  assert.notEqual((await kit.team.assign(nothing)).kind, 'turrets');
  s.clock.t += 1;
  assert.equal((await kit.team.assign(nothing)).kind, 'turrets');
  s.end();
});

/** One hour, each agent asking once a minute. loads: whether the holder manages to load what is empty (a turret drains every 10 minutes). */
const hour = async (loads: boolean) => {
  const s = setup();
  const agents = { mira: s.mk('mira'), kit: s.mk('kit') };
  const got: string[] = [];
  for (let m = 0; m < 60; m++) {
    for (const a of Object.values(agents)) if (m % 10 === 0) a.look(5, 0);
    let now = 0;
    for (const [name, a] of Object.entries(agents)) {
      const t = await a.team.assign(fed);
      if (t.kind === 'turrets') { now++; got.push(name); if (loads) { s.clock.t += 1000; for (const b of Object.values(agents)) b.look(5, 10); } }
    }
    assert.ok(now <= 1, `two agents on the turrets in minute ${m}`);
    s.clock.t += 60_000;
  }
  s.end();
  return got;
};

test('a simulated hour: the job stays with one agent while it gets the turrets loaded', async () => {
  const got = await hour(true);
  assert.equal(got.length, 6);
  assert.deepEqual([...new Set(got)], ['mira']);
});

test(`a simulated hour with turrets nobody can load: handed on after ${TURRET_TURNS} turns, the giver rests ${TURRET_REST_MS / 60_000} minutes`, async () => {
  const got = await hour(false);
  const changes = got.filter((n, i) => i && n !== got[i - 1]).length;
  assert.ok(changes >= 1 && changes <= 60 / TURRET_TURNS, `${changes} handovers in ${got.length} turns`);
});

test('driver, stay mode: a low turret gives a turrets turn with its text, and the agent holds no unit meanwhile', async () => {
  const s = setup();
  const mira = s.mk('mira');
  mira.look(5, 0);
  const prompts: string[] = [], ctl = new AbortController();
  const tracer = createTracer({ sink: () => {} });
  const model = new ScriptedModel(Array.from({ length: 4 }, () => say('ok')));
  const hands = fakeHands().hands;
  let tick = 100;
  await runCharter({
    agent: 'mira', charter, memory: mira.memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, team: mira.team, signal: ctl.signal,
    stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 0 },
    sleep: async () => {},
    runOne: async (goal, t) => {
      prompts.push(goal); ctl.abort();
      return runTask({ agent: 'mira', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 2, timeoutMs: 5000 });
    },
  });
  assert.match(prompts[0]!, /Turrets come first/);
  assert.deepEqual(await s.held('mira'), []);
  s.end();
});
