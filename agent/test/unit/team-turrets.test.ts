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
import { FEED_MIN_TURNS, FEED_TURNS, LOW_TURRET, ROUND_TURNS, TURRET_LOAD, TURRET_FACT_MS, TURRET_REST_MS, TURRET_TURNS, Team, type Turn } from '../../src/team.ts';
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
  assert.match(k.kind === 'turrets' ? k.job.text : '', /1 gun turrets are empty or nearly empty: \[gps=5,0\] has 0/);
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

test('driver: the owner\'s order stands before the turret text', async () => {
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
    stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 0 }, orders: async () => ['build a wall north'], sleep: async () => {},
    runOne: async (goal, t) => {
      prompts.push(goal); ctl.abort();
      return runTask({ agent: 'mira', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 2, timeoutMs: 5000 });
    },
  });
  const p = prompts[0]!;
  assert.ok(p.indexOf('build a wall north') >= 0 && p.indexOf('build a wall north') < p.indexOf('Turrets come first'), p);
  assert.equal(p.split('build a wall north').length, 2);
  s.end();
});

const textOf = (t: Turn) => (t.kind === 'turrets' ? t.job.text : '');
const loading = (t: Turn) => /Turrets come first/.test(textOf(t));

test('ten feed turns with loaded turrets do not give the job up', async () => {
  const s = setup();
  const mira = s.mk('mira');
  mira.look(5, 0);
  assert.ok(loading(await mira.team.assign(nothing)));
  s.clock.t += 1000;
  mira.look(5, TURRET_LOAD);
  for (let i = 0; i < 10; i++) {
    s.clock.t += 60_000;
    const t = await mira.team.assign(nothing);
    assert.match(textOf(t), /work on their feed/, `feed turn ${i}`);
  }
  assert.equal(await s.board.turretHolder('x'), 'mira');
  s.end();
});

test(`turrets used up again at once: a round, then feed turns; an empty one ends them only after ${FEED_MIN_TURNS}`, async () => {
  const s = setup();
  const mira = s.mk('mira');
  const kinds: string[] = [];
  for (let i = 0; i < 24; i++) {
    s.clock.t += 60_000;
    mira.look(5, 0); // never loaded for long
    mira.look(6 + (i % 2), 10); mira.look(7 - (i % 2), 0); // one of the two was loaded
    kinds.push(loading(await mira.team.assign(nothing)) ? 'L' : 'f');
  }
  assert.equal(kinds.join(''), ('L'.repeat(ROUND_TURNS) + 'f'.repeat(FEED_MIN_TURNS)).repeat(4));
  s.end();
});

test(`nearly empty only: after the round the feed gets all ${FEED_TURNS} turns while the low ones are not empty`, async () => {
  const s = setup();
  const mira = s.mk('mira');
  mira.look(5, LOW_TURRET - 1);
  for (let i = 0; i < ROUND_TURNS; i++) { s.clock.t += 1; assert.ok(loading(await mira.team.assign(nothing))); }
  for (let i = 0; i < FEED_TURNS; i++) { s.clock.t += 1; assert.ok(!loading(await mira.team.assign(nothing))); }
  s.clock.t += 1;
  assert.ok(loading(await mira.team.assign(nothing)));
  s.end();
});

test('a unit given back releases its own claims, not the kept unit\'s, and says what stands half built', async () => {
  const s = setup();
  const mira = s.mk('mira'), kit = s.mk('kit');
  const tasks = await (async () => { await mira.team.assign(nothing); return s.board.allTasks('lead'); })(); // mira: wood
  const claim = (x: number) => s.board.claimArea('mira', { x1: x, y1: 0, x2: x + 5, y2: 5 }, 'work');
  await claim(0); // wood's
  await s.board.claimTask(tasks.find((t) => t.goal.startsWith('stone'))!.id, 'mira');
  await mira.team.assign(nothing); // wood kept, stone given back: it had no claim
  assert.equal((await s.board.myClaims('mira')).length, 1);
  mira.look(5, 0);
  mira.memory.remember('at', '9,9', { name: 'gun-turret', position: { x: 9, y: 9 } }, { tick: 1, wall: 0 });
  assert.equal((await mira.team.assign(nothing)).kind, 'turrets'); // wood given back
  assert.equal((await s.board.myClaims('mira')).length, 0);
  await claim(20); // the job's own claim stays
  await mira.team.assign(nothing);
  assert.equal((await s.board.myClaims('mira')).length, 1);
  // the defence unit, held and then left, names its parts
  const def = (await s.board.allTasks('lead')).find((t) => t.goal.startsWith('defence'))!;
  await s.board.claimTask(def.id, 'mira');
  await mira.team.assign(nothing);
  const after = (await s.board.allTasks('lead')).find((t) => t.id === def.id)!;
  assert.match(after.reason!, /half built: gun-turret at /);
  const unitDef = kit.team.units.find((u) => u.id === 'defence')!;
  assert.match((await kit.team.promptLines(unitDef)).join('\n'), /Started before \(data\).*half built: gun-turret/);
  s.end();
});

/**
 * One hour, 40 turrets in six groups 100 tiles apart; those of two groups use one magazine per two minutes. Assumed: every turret's count is
 * seen at each turn; a loading turn takes 40 s of model time, the walk at 8.9 tiles/s and 5 s a turret; a feed turn takes 120 s.
 */
test('a simulated hour under fire: little carrying, the feed gets its turns, no turret stays empty for long', async (ctx) => {
  const s = setup();
  const mira = s.mk('mira');
  const turrets = Array.from({ length: 40 }, (_, i) => { const g = i % 6; return { x: (g % 3) * 100 + Math.floor(i / 6) * 3, y: Math.floor(g / 3) * 100, used: g < 2, ammo: g < 2 ? 8 : 10, empty: 0, worst: 0 }; });
  let sec = 0, carrying = 0, other = 0, feedTurns = 0, loadTurns = 0, at = { x: 0, y: 0 };
  const pass = (n: number) => {
    for (let i = 0; i < n; i++) {
      sec++; s.clock.t += 1000;
      for (const t of turrets) {
        if (t.used && sec % 120 === 0 && t.ammo > 0) t.ammo--;
        t.empty = t.ammo ? 0 : t.empty + 1; t.worst = Math.max(t.worst, t.empty);
      }
    }
  };
  while (sec < 3600) {
    for (const t of turrets) mira.memory.remember('at', `${t.x},${t.y}`, { name: 'gun-turret', position: { x: t.x, y: t.y }, ammo: [{ name: 'firearm-magazine', count: t.ammo }] }, { tick: s.clock.t, wall: 0 });
    const turn = await mira.team.assign(nothing);
    if (turn.kind !== 'turrets') { other++; pass(120); continue; }
    if (!loading(turn)) { feedTurns++; assert.match(textOf(turn), /work on their feed/); pass(120); continue; }
    loadTurns++;
    const start = sec;
    pass(40);
    for (const [, x, y] of textOf(turn).matchAll(/\[gps=(\d+),(\d+)\]/g)) {
      const t = turrets.find((o) => o.x === Number(x) && o.y === Number(y))!;
      pass(Math.ceil(Math.hypot(t.x - at.x, t.y - at.y) / 8.9) + 5);
      at = t; t.ammo = TURRET_LOAD;
    }
    carrying += sec - start;
  }
  const worst = Math.max(...turrets.map((t) => t.worst));
  ctx.diagnostic(`carrying ${Math.round((100 * carrying) / sec)}% (${loadTurns} turns), feed turns ${feedTurns}, other turns ${other}, longest empty ${worst} s`);
  assert.ok(carrying / sec < 0.2, `carrying ${carrying} s`);
  assert.ok(feedTurns >= 20, `${feedTurns} feed turns`);
  assert.ok(worst <= 5 * 60, `empty for ${worst} s`);
  s.end();
});
