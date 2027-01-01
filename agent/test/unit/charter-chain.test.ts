// Unit: a charter may name the one that follows it (next, playbooks); a stay-mode run moves on in the same process, resumes in its stage, and ends at the first charter without --stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { charterSig, runCharter, type CharterResult, type LatchState } from '../../src/driver.ts';
import { charterChain, evaluate, latchOf, loadCharter, stageOfBase, type Charter, type Goal } from '../../src/goals.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { playbookPath } from '../../src/playbooks.ts';
import { rememberByHand } from '../../src/by-hand-tool.ts';
import { executeRun } from '../../src/run.ts';
import { RESUME_FILE, STAGE_FILE, stageFrom, teamStage } from '../../src/resume.ts';
import { Team, unitsOf, unitText } from '../../src/team.ts';
import { goalTimeline } from '../../src/trace-query.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { currentStage } from '../../../rig/src/play.ts';
import { fakeHands } from './helpers.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'chain-'));
const fuel = { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } as const;
const inv = (n: string, c: number) => ({ kind: 'state', is: 'inventory_at_least', item: n, count: c }) as const;
const tree = (id: string, check: Goal['check']): Goal[] => [{ id: 'root-' + id, title: 'Root ' + id, kind: 'milestone', children: [{ id: 'part-' + id, title: 'Part ' + id, kind: 'milestone', children: [{ id, title: 'Goal ' + id, kind: 'task', check }] }] }];
const mk = (name: string, id: string, extra: Partial<Charter> = {}): Charter => ({ name, version: 1, text: 'Stage ' + name, profile: {}, goals: tree(id, fuel), ...extra });
const A = mk('stage-a', 'fuel-a', { next: 'stage-b' }), B = mk('stage-b', 'fuel-b');
const writeAll = (dir: string, cs: Record<string, object>) => { for (const [n, c] of Object.entries(cs)) fs.writeFileSync(path.join(dir, n + '.json'), JSON.stringify(c)); };

test('the loader follows next: an unknown name and a cycle fail at load with a clear message; a chain loads in order', () => {
  const dir = tmp();
  try {
    writeAll(dir, { 'stage-a': A, 'stage-b': B, lost: mk('lost', 'x', { next: 'nowhere' }), ping: mk('ping', 'p', { next: 'pong' }), pong: mk('pong', 'q', { next: 'ping' }), self: mk('self', 's', { next: 'self' }), badpb: mk('badpb', 'b', { playbooks: ['Bad Name'] }), nxt: mk('nxt', 'n', { next: 'Not A Name' }) });
    assert.deepEqual(charterChain(loadCharter('stage-a', dir), dir).map((c) => c.name), ['stage-a', 'stage-b']);
    assert.deepEqual(charterChain(loadCharter('stage-b', dir), dir).map((c) => c.name), ['stage-b']);
    assert.throws(() => loadCharter('lost', dir), /charter "lost": next "nowhere" cannot be loaded: charter "nowhere": no such file/);
    assert.throws(() => loadCharter('ping', dir), /charter "pong": next "ping" makes a cycle \(ping -> pong -> ping\)/);
    assert.throws(() => loadCharter('self', dir), /next "self" makes a cycle/);
    assert.throws(() => loadCharter('badpb', dir), /playbooks must be a list of playbook names/);
    assert.throws(() => loadCharter('nxt', dir), /next must be a charter name/);
    writeAll(dir, { withpb: mk('withpb', 'w', { playbooks: ['science-line', 'science-line'] }) });
    assert.deepEqual(loadCharter('withpb', dir).playbooks, ['science-line']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the shipped chain: electric-start-1, starter-base-60, automated-base-1; the burner charters have no next, and the signature is unchanged', () => {
  assert.equal(loadCharter('electric-start-1').next, 'starter-base-60');
  assert.deepEqual(charterChain(loadCharter('electric-start-1')).map((c) => c.name), ['electric-start-1', 'starter-base-60', 'automated-base-1']);
  assert.equal(loadCharter('starter-base-60').version, 16, 'another version drops the saved goals of a running game');
  assert.deepEqual(loadCharter('electric-start-1').playbooks, ['electric-start', 'burner-power', 'burner-city', 'road-to-the-edge']);
  assert.deepEqual(loadCharter('science-line-1').playbooks, ['science-line']);
  for (const n of ['electric-start-1', 'science-line-1', 'starter-base-60', 'automated-base-1']) for (const p of loadCharter(n).playbooks ?? []) assert.ok(fs.existsSync(playbookPath(p)), n + ': playbook file ' + p);
  for (const n of ['burner-city-2', 'burner-city-3', 'science-line-1', 'automated-base-1']) assert.equal(loadCharter(n).next, undefined, n);
});

const silo = (m: Memory, tick = 0) => m.remember('at', 'rocket-silo@9,9', { name: 'rocket-silo', type: 'rocket-silo', position: { x: 9, y: 9 } }, { tick, wall: 0 });

test('the stage of a base: with a rocket silo, or Vulcanus known, it is the automated base; a young one is not', () => {
  const chain = charterChain(loadCharter('electric-start-1')), m = new Memory();
  assert.equal(stageOfBase(chain, m, 100), 0, 'nothing seen');
  const known = (researched: string[]) => m.remember('technologies', 'me', { current: null, queue: [], researched }, { tick: 50, wall: 0 });
  m.remember('at', 'lab@1,1', { name: 'lab', type: 'lab', position: { x: 1, y: 1 } }, { tick: 50, wall: 0 });
  known(['automation', 'logistic-science-pack', 'rocket-silo']);
  assert.equal(stageOfBase(chain, m, 100), 0, 'a silo that is only researched is none');
  silo(m);
  assert.equal(stageOfBase(chain, m, 10_000_000), 2, 'an old look at the silo does');
  const other = new Memory();
  other.remember('technologies', 'me', { current: null, queue: [], researched: ['planet-discovery-vulcanus'] }, { tick: 50, wall: 0 });
  assert.equal(stageOfBase(chain, other, 100), 2);
});

test('entry is checked at load', () => {
  const dir = tmp();
  try {
    for (const entry of [[], 'x', [{ kind: 'rate', item: 'coal', perMinute: 1, windowMinutes: 1 }], [{ kind: 'state', is: 'seen_at_least', entity: 'lab' }]]) {
      writeAll(dir, { e: { ...mk('e', 'e'), entry } });
      assert.throws(() => loadCharter('e', dir), /entry/);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('dead_at_most: done only by 60 drills seen in the last 30 minutes; a final check', () => {
  const m = new Memory(), min = 3600, c = mk('d', 'dead', { goals: tree('dead', { kind: 'state', is: 'dead_at_most', count: 5 }) });
  const at = (tick: number) => evaluate(c, { memory: m, events: [], tick }).get('dead')!;
  const drill = (i: number, tick: number, dead = false) => m.remember('byhand', `electric-mining-drill@${i},0`, { name: 'electric-mining-drill', position: { x: i, y: 0 }, makes: [], missing: [], ...(dead ? { output: 'mines nothing: no ore left under it' } : {}) }, { tick, wall: 0 });
  for (let i = 0; i < 59; i++) drill(i * 4, 0);
  assert.equal(at(0).status, 'unknown', '59 drills');
  assert.match(at(0).look!, /several looks of radius 60/);
  drill(59 * 4, 0);
  assert.equal(at(0).status, 'done', '60 drills');
  assert.equal(at(30 * min).status, 'done', 'exactly 30 minutes old');
  assert.equal(at(30 * min + 1).status, 'unknown', 'old looks prove nothing');
  assert.match(at(30 * min + 1).reason, /^0 drills seen/);
  for (let i = 0; i < 28; i++) drill(i * 4, 40 * min, true);
  assert.equal(at(41 * min).status, 'not_done', '28 dead ones are too many, however few were seen');
  assert.match(at(41 * min).reason, /^28 drills without ore stand, 5 at most/);
  assert.equal(latchOf({ kind: 'state', is: 'dead_at_most', count: 5 }), 'final');
});

test('dead_at_most: a dead drill counts at any age until a look shows it gone', () => {
  const m = new Memory(), min = 3600, c = mk('d', 'dead', { goals: tree('dead', { kind: 'state', is: 'dead_at_most', count: 5 }) });
  const at = (tick: number) => evaluate(c, { memory: m, events: [], tick }).get('dead')!;
  const seen = (x: number, dead = false) => ({ name: 'electric-mining-drill', x, y: 0, makes: [], inputs: 0, missing: [], ...(dead ? { output: 'mines nothing: no ore left under it' } : {}) });
  const box = (from: number, to: number) => ({ left_top: { x: from, y: -5 }, right_bottom: { x: to, y: 5 } });
  const row = (from: number, n: number, dead = false) => Array.from({ length: n }, (_, i) => seen(from + 4 * i, dead));
  rememberByHand(m, box(0, 200), row(0, 30, true), { tick: 0, wall: 0 });
  rememberByHand(m, box(1000, 1300), row(1000, 60), { tick: 31 * min, wall: 0 });
  assert.equal(at(31 * min).status, 'not_done', '30 dead ones of 31 minutes ago still stand');
  assert.match(at(31 * min).reason, /^30 drills without ore stand/);
  // a cut look at their place shows five other machines: nothing says that the dead ones are gone
  rememberByHand(m, box(0, 200), row(2, 5), { tick: 32 * min, wall: 0 }, true);
  assert.match(at(32 * min).reason, /^30 drills without ore stand/);
  // a cut look that reads another machine in the place of one replaces that one only
  rememberByHand(m, box(0, 200), [{ ...seen(0), name: 'assembling-machine-1' }], { tick: 32 * min, wall: 0 }, true);
  assert.match(at(32 * min).reason, /^29 drills without ore stand/);
  rememberByHand(m, box(0, 200), [], { tick: 33 * min, wall: 0 });
  assert.equal(at(33 * min).status, 'done', 'a whole look shows them gone');
});

test('the units of automated-base-1 are claimed in this order: the labs, then plastic, the lab modules last', () => {
  assert.deepEqual(unitsOf(loadCharter('automated-base-1')).map((u) => u.id), ['labs-supplied', 'scarce-item', 'laser-defence', 'robot-supply', 'clean-base', 'late-science', 'to-the-edge', 'labs-modules']);
});

test('the new checks of automated-base-1: modules, limits and spent drills', () => {
  const m = new Memory(), c = loadCharter('automated-base-1'), at = (id: string) => evaluate(c, { memory: m, events: [], tick: 100 }).get(id)!;
  assert.deepEqual(['plastic-modules', 'chests-limited', 'dead-drills-gone'].map((id) => at(id).status), ['unknown', 'unknown', 'unknown']);
  const saw = (name: string, x: number, o: object) => m.remember('byhand', `${name}@${x},0`, { name, position: { x, y: 0 }, makes: [], missing: [], ...o }, { tick: 0, wall: 0 });
  saw('chemical-plant', 1, { makes: ['plastic-bar'], modules: 3 }); saw('chemical-plant', 2, { makes: ['plastic-bar'] }); saw('chemical-plant', 3, { makes: ['sulfur'], modules: 3 });
  assert.match(at('plastic-modules').reason, /^1 of 2 /);
  saw('chemical-plant', 2, { makes: ['plastic-bar'], modules: 1 });
  assert.equal(at('plastic-modules').status, 'done');
  for (let i = 0; i < 6; i++) saw('electric-mining-drill', 10 + i, { output: 'mines nothing: no ore left under it' });
  assert.equal(at('dead-drills-gone').status, 'not_done');
  assert.match(at('dead-drills-gone').reason, /electric-mining-drill at 10, 0/);
  m.forget('byhand', 'electric-mining-drill@10,0');
  assert.equal(at('dead-drills-gone').status, 'unknown', 'exactly 5, but of 5 seen');
  for (let i = 0; i < 55; i++) saw('electric-mining-drill', 100 + i, {});
  assert.equal(at('dead-drills-gone').status, 'done', 'exactly 5 of 60');
  const chest = (i: number, limit?: number) => m.remember('at', `iron-chest@${i},50`, { name: 'iron-chest', type: 'container', position: { x: i, y: 50 }, ...(limit === undefined ? {} : { limit }) }, { tick: 0, wall: 0 });
  for (let i = 0; i < 39; i++) chest(i, 0);
  chest(39);
  assert.equal(at('chests-limited').status, 'not_done');
  chest(39, 4);
  m.invalidate('at');
  assert.equal(at('chests-limited').status, 'done', 'a tool that changed something elsewhere takes no limit away');
});

// ----- the driver: two agents, one board -----
const world = () => {
  const memory = new Memory();
  memory.remember('at', 'd0', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 10, y: 1 }, fuel: [{ name: 'coal', count: 5 }], status: 'working' }, { tick: 100, wall: 0 });
  return memory;
};
const isStand = (p: string) => /Every goal of the charter holds: all goals are done/.test(p);
type Agent = { name: string; memory: Memory; spans: SpanRecord[]; said: string[]; prompts: string[]; results: CharterResult[]; latches: LatchState[] };

/** One agent plays the chain A then B on the shared board (the loop of run.ts, with a fake model turn): returns after maxSleeps in the last stage. */
async function play(board: Board, name: string, chain: Charter[], o: { clock: { t: number }; empty?: boolean; start?: number; seed?: LatchState; maxSleeps?: number; noStay?: boolean; helpEveryMs?: number }): Promise<Agent> {
  const a: Agent = { name, memory: o.empty ? new Memory() : world(), spans: [], said: [], prompts: [], results: [], latches: [] };
  const tracer = createTracer({ sink: (r) => a.spans.push(r) });
  let seed = o.seed;
  for (let stage = o.start ?? 0; ; stage++) {
    const ctl = new AbortController();
    let sleeps = 0;
    const c = chain[stage]!;
    const r = await runCharter({
      agent: name, charter: c, memory: a.memory, events: [], tracer, clock: { tick: async () => 100 + stage }, signal: ctl.signal, team: new Team({ board, agent: name, charter: c, now: () => o.clock.t }),
      ...(seed ? { seed } : {}), onLatch: (s) => { a.latches.push(s); },
      ...(o.noStay ? {} : { stay: { chatWaiting: async () => false, waitMs: 0, helpEveryMs: o.helpEveryMs ?? 0, say: async (l: string) => { a.said.push(l); } } }),
      sleep: async () => { o.clock.t += 5000; sleeps++; await new Promise((res) => setImmediate(res)); if (sleeps >= (o.maxSleeps ?? 60)) ctl.abort(); },
      runOne: async (goal) => { a.prompts.push(goal); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any; },
    });
    a.results.push(r);
    seed = undefined;
    if (!r.advance || !chain[stage + 1]) return a;
  }
}

test('two agents finish stage A at nearly the same time: both move to B, one chat line by the first-named, one set of B units, free play only after B', async () => {
  const dir = tmp(), board = new Board(dir), clock = { t: 1_000_000 };
  try {
    const [juno, pax] = await Promise.all([play(board, 'juno', [A, B], { clock }), play(board, 'pax', [A, B], { clock })]);
    for (const x of [juno, pax]) {
      assert.deepEqual(x.results.map((r) => r.outcome), ['complete', 'stopped'], x.name + ': A completes, B is still playing when stopped');
      assert.equal(x.results[0]!.advance, 'stage-b');
      assert.equal(x.results[1]!.advance, undefined);
      assert.equal(x.spans.filter((s) => s.name === 'charter').map((s) => s.attributes['swarm.charter']).join(), 'stage-a,stage-b');
    }
    const all = [...juno.said, ...pax.said];
    assert.deepEqual(all.filter((l) => /^Stage done/.test(l)), ['Stage done: Stage a. Next: Stage b.'], 'once, by the first-named agent');
    assert.equal(all.filter((l) => /^All planned work is done/.test(l)).length, 1, 'the end line after B only');
    const goals = (await board.allTasks('juno')).map((t) => t.goal);
    assert.equal(goals.filter((g) => g === 'part-fuel-b: Part fuel-b').length, 1, 'B unit posted once: ' + goals.join(' | '));
    assert.equal(goals.length, new Set(goals).size, 'no unit twice');
    for (const x of [juno, pax]) {
      const freeIdx = x.spans.findIndex((s) => s.name === 'free_play'), bStart = x.spans.findIndex((s) => s.name === 'charter' && s.attributes['swarm.charter'] === 'stage-b');
      assert.ok(x.prompts.some(isStand), x.name + ' played free after B');
      assert.ok(freeIdx < 0 || freeIdx > x.spans.findIndex((s) => s.name === 'charter' && s.attributes['swarm.charter'] === 'stage-a'), 'sanity');
      assert.equal(x.spans.filter((s) => s.name === 'free_play' && s.attributes['swarm.free_play_state'] === 'after_done').length > 0, true);
      assert.ok(bStart >= 0);
    }
    const aSpan = (x: Agent) => x.spans.filter((s) => s.name === 'charter' && s.attributes['swarm.charter'] === 'stage-a');
    assert.equal(aSpan(juno).length, 1);
    // nothing of stage A ran as free play: the first stand-by prompt comes after the stage-b charter span started
    for (const x of [juno, pax]) assert.ok(x.prompts.findIndex(isStand) >= 0 && x.results[0]!.tasks === 0, 'no stand-by turn in A');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an agent whose own look says stage A does not hold does not move on, and the teammate waits for its verdict instead of skipping the stage', async () => {
  const dir = tmp(), board = new Board(dir), clock = { t: 1_000_000 };
  try {
    const broken = play(board, 'pax', [A, B], { clock, maxSleeps: 30, empty: true, helpEveryMs: 600_000 }); // juno may retry the unit pax failed and then wait for pax: a wait that wakes at once (0) would spin with the fake model
    const juno = play(board, 'juno', [A, B], { clock, maxSleeps: 30, helpEveryMs: 600_000 });
    const [pax, j] = [await broken, await juno];
    // pax has looked at no fuelled drill: its own check of fuel-a is not done (unknown), so it stays in stage A, and juno needs pax's verdict of the shared unit
    for (const x of [pax, j]) {
      assert.equal(x.results.every((r) => r.advance === undefined), true, x.name + ' did not advance');
      assert.equal(x.spans.filter((s) => s.name === 'charter' && s.attributes['swarm.charter'] === 'stage-b').length, 0, x.name + ' never started stage B');
    }
    assert.equal((await board.allTasks('juno')).some((t) => /fuel-b/.test(t.goal)), false, 'no unit of B on the board');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/** One agent alone in a stay run whose only goal is runs_itself; every model turn looks and the supply cannot be told (or, with hands, is by hand). */
async function untoldRun(o: { minutes: number; hands?: boolean; /** Building after the look made it invalid. */ built?: boolean; everDone?: boolean; next?: string; outgrown?: () => boolean }) {
  const memory = new Memory(), spans: SpanRecord[] = [], ctl = new AbortController(), state = { tick: 100 }, at: number[] = [], said: string[] = [];
  const c = mk('u', 'smelter', { goals: tree('smelter', { kind: 'state', is: 'runs_itself', entity: 'stone-furnace', count: 1 }), ...(o.next ? { next: o.next } : {}) });
  const seed: LatchState | undefined = o.everDone ? { charter: 'u', version: 1, sig: charterSig(c), goals: { smelter: { done: true, reason: 'ran', tick: 1, attempts: 0, lookTurns: 0 } } } : undefined;
  const look = () => memory.remember('byhand', 'f', { name: 'stone-furnace', position: { x: 1, y: 1 }, makes: ['iron-plate'], missing: [o.hands ? 'fuel: no inserter puts it in, only hands bring it' : 'fuel: unknown, a belt runs in from outside'] }, { tick: state.tick, wall: 0 });
  const r = await runCharter({
    agent: 'juno', charter: c, memory, events: [], tracer: createTracer({ sink: (s) => spans.push(s) }), clock: { tick: async () => state.tick }, signal: ctl.signal, ...(seed ? { seed } : {}),
    ...(o.outgrown ? { outgrown: async () => o.outgrown!() } : {}),
    stay: { chatWaiting: async () => false, waitMs: 0, helpEveryMs: 3_600_000, say: async (l) => { said.push(l); } },
    sleep: async () => { state.tick += 1800; await new Promise((res) => setImmediate(res)); if (state.tick > o.minutes * 3600) ctl.abort(); },
    runOne: async (goal) => { if (/Your goal/.test(goal)) at.push(state.tick / 3600); state.tick += 600; look(); if (o.built) memory.invalidate('byhand'); return { kind: 'done', steps: 1, costUsd: 0, text: 'looked', messages: [] } as any; },
  });
  return { r, at, said, spans };
}

test('a runs_itself goal nobody can tell is handed out once in 30 minutes; one that is fed by hand is tried again as before', async () => {
  const { at } = await untoldRun({ minutes: 65 });
  assert.ok(at.length >= 2 && at.length <= 3, at.join());
  for (let i = 1; i < at.length; i++) assert.ok(at[i]! - at[i - 1]! >= 30, at.join());
  const hand = await untoldRun({ minutes: 65, hands: true });
  assert.ok(hand.at.length > 5, hand.at.join());
  const built = await untoldRun({ minutes: 65, built: true });
  assert.deepEqual(built.at, hand.at, 'a look that building made invalid is no reason to rest');
});

test('a stage moves on although its runs_itself goal reads unknown now: at once when it held earlier, else as an open duty', async () => {
  const held = await untoldRun({ minutes: 60, everDone: true, next: 'stage-b' });
  assert.equal(held.r.advance, 'stage-b');
  const never = await untoldRun({ minutes: 60, next: 'stage-b' });
  assert.equal(never.r.advance, 'stage-b');
  assert.equal(never.r.outcome, 'partial');
  assert.equal(never.at.length, 1);
});

test('a base that is past its stage leaves it, whatever is open, with one plain line', async () => {
  let grown = false;
  const x = await untoldRun({ minutes: 60, hands: true, next: 'automated-base-1', outgrown: () => { const g = grown; grown = true; return g; } });
  assert.equal(x.r.advance, 'automated-base-1');
  assert.equal(x.at.length, 1);
  assert.deepEqual(x.said, ['This base is past its first goals. Next: Automated base.']);
});

test('swarm trace goals: the goals of both stages are listed, and "all done" is the time the last stage was done', () => {
  const t = (s: number) => String(BigInt(s) * 1_000_000_000n);
  const span = (name: string, s: number, attributes: Record<string, unknown>) => ({ name, endTimeUnixNano: t(s), startTimeUnixNano: t(s), attributes });
  const run = { run: 'r', agent: 'a', t0: 0, spans: [
    span('evaluate', 10, { 'swarm.verdict.g1': 'done', 'swarm.goals_done': 1, 'swarm.goals_total': 1 }),
    span('stage_change', 11, { 'swarm.stage_from': 'a', 'swarm.stage_to': 'b' }),
    span('evaluate', 20, { 'swarm.verdict.g2': 'not_done', 'swarm.goals_done': 0, 'swarm.goals_total': 1 }),
    span('evaluate', 30, { 'swarm.verdict.g2': 'done', 'swarm.goals_done': 1, 'swarm.goals_total': 1 }),
  ] } as any;
  const g = goalTimeline(run);
  assert.deepEqual(g.goals.map((x) => [x.goal, x.end]), [['g1', 'done'], ['g2', 'done']]);
  assert.equal(g.allDone, 30);
});

test('without --stay the run ends at the first charter: complete, no advance, no line', async () => {
  const dir = tmp(), board = new Board(dir), clock = { t: 1_000_000 };
  try {
    const x = await play(board, 'juno', [A, B], { clock, noStay: true });
    assert.deepEqual(x.results.map((r) => [r.outcome, r.advance]), [['complete', undefined]]);
    assert.equal(x.said.length, 0);
    assert.equal(x.spans.filter((s) => s.name === 'charter').length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the stage of a saved latch: its charter in the chain; no file, another charter or no latch is stage 1', () => {
  const l = (charter: string): LatchState => ({ charter, version: 1, goals: {} });
  assert.equal(stageFrom(l('stage-b'), [A, B]), 1);
  assert.equal(stageFrom(l('stage-a'), [A, B]), 0);
  assert.equal(stageFrom(l('burner-city-2'), [A, B]), 0);
  assert.equal(stageFrom(undefined, [A, B]), 0);
});

test('an agent that joins later starts at the stage its team plays in the same game', () => {
  const root = tmp();
  try {
    const put = (n: string, s: object) => { fs.mkdirSync(path.join(root, n), { recursive: true }); fs.writeFileSync(path.join(root, n, STAGE_FILE), JSON.stringify(s)); };
    const chain = [{ name: 'stage-a' }, { name: 'stage-b' }], juno = path.join(root, 'juno');
    assert.equal(teamStage(juno, ['mira', 'kit'], 'g1', chain), 0, 'nobody has played');
    put('mira', { stage: 1, of: 2, charter: 'stage-a', game: 'g1' });
    put('kit', { stage: 2, of: 2, charter: 'stage-b', game: 'g1' });
    assert.equal(teamStage(juno, ['mira', 'kit'], 'g1', chain), 1);
    assert.equal(teamStage(juno, ['mira', 'kit'], 'g2', chain), 0, 'another game');
    assert.equal(teamStage(juno, ['mira', 'kit'], 'g1', [{ name: 'other' }]), 0, 'another chain');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ----- executeRun: the real caller -----
const ID = 'localhost:34197|seed 42';
let runs = 0;
async function go(dir: string, o: { /** What the agent remembers at the start. */ knows?: (m: Memory) => void; board?: Board; tick: number; /** Game ticks that pass between two reads of the clock. */ step?: number; identity?: string; stay?: boolean; abortMs?: number; charter?: string; playbooks?: string[] }) {
  const h = fakeHands();
  h.memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }, { name: 'stone', count: 3 }], { tick: o.tick, wall: 0 });
  o.knows?.(h.memory);
  const ctl = new AbortController();
  const model = new ScriptedModel(Array.from({ length: 8 }, () => say('looked')));
  const run = 'r' + ++runs;
  const d = { model, run, tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: path.join(dir, 'charters'), agentDir: path.join(dir, 'agent'), signal: ctl.signal, saveEveryMs: 50, ...(o.board ? { board: o.board, agentNames: ['a1'] } : {}),
    connect: async () => ({ hands: h.hands, close() {}, memory: h.memory, tick: async () => (o.tick += o.step ?? 0), identity: async () => o.identity ?? ID }) };
  if (o.stay !== false) setTimeout(() => ctl.abort(), o.abortMs ?? 400);
  const lines = await executeRun({ agent: 'a1', charter: o.charter ?? 'stage-a', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 3, resume: true, ...(o.playbooks ? { playbooks: o.playbooks } : {}), ...(o.board ? { team: true } : {}), ...(o.stay !== false ? { stay: true } : {}) }, d);
  const traceFile = path.join(dir, 'traces', run, 'a1.jsonl');
  const spans = fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { lines, spans, model };
}
const names = (spans: any[], n: string) => spans.filter((s) => s.name === n);
const attrs = (s: any) => s.attributes ?? {};

test('executeRun --stay: stage A completes and B is played in the same process (stage_change span, stage file, latch of B saved); a restart resumes in B; a new game starts at A; without --stay A ends the run', async () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'charters'), { recursive: true });
    const a = mk('stage-a', 'wood-a', { next: 'stage-b' }), b = mk('stage-b', 'stone-b');
    a.goals = tree('wood-a', inv('wood', 2)); b.goals = tree('stone-b', inv('stone', 3));
    writeAll(path.join(dir, 'charters'), { 'stage-a': a, 'stage-b': b });
    const first = await go(dir, { tick: 1000 });
    assert.deepEqual(names(first.spans, 'charter').map((s) => attrs(s)['swarm.charter']), ['stage-a', 'stage-b']);
    const sc = names(first.spans, 'stage_change');
    assert.equal(sc.length, 1);
    assert.equal(attrs(sc[0])['swarm.stage_from'], 'stage-a'); assert.equal(attrs(sc[0])['swarm.stage_to'], 'stage-b');
    assert.equal(typeof attrs(sc[0])['swarm.stage_seconds'], 'number');
    const { game, ...note } = JSON.parse(fs.readFileSync(path.join(dir, 'agent', STAGE_FILE), 'utf8'));
    assert.deepEqual(note, { stage: 2, of: 2, charter: 'stage-b' });
    assert.match(game, /^localhost:34197\|/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'agent', RESUME_FILE), 'utf8')).latch.charter, 'stage-b');
    assert.ok(first.lines.some((l) => /stage 1 of 2: stage-a complete after \d+ s/.test(l)), first.lines.join('\n'));
    // a restart in the same game: stage B at once, its goals carried
    const again = await go(dir, { tick: 1600 });
    assert.deepEqual(names(again.spans, 'charter').map((s) => attrs(s)['swarm.charter']), ['stage-b']);
    assert.equal(names(again.spans, 'stage_change').length, 0);
    assert.match(String(attrs(names(again.spans, 'evaluate')[0])['swarm.goal.stone-b']), /^done/, 'its goals are read in stage B at the first evaluation');
    // a new game (another map seed): stage A again
    const fresh = await go(dir, { tick: 1000, identity: 'localhost:34197|seed 43' });
    assert.deepEqual(names(fresh.spans, 'charter').map((s) => attrs(s)['swarm.charter']), ['stage-a', 'stage-b']);
    // the evaluation path: no --stay, A ends the run
    const eval1 = await go(dir, { tick: 1000, stay: false, identity: 'localhost:34197|seed 44' });
    assert.deepEqual(names(eval1.spans, 'charter').map((s) => attrs(s)['swarm.charter']), ['stage-a']);
    assert.match(eval1.lines[0]!, /^complete: charter stage-a v1/);
    // an unknown next fails before anything is touched
    writeAll(path.join(dir, 'charters'), { 'stage-a': { ...a, next: 'nowhere' } });
    await assert.rejects(go(dir, { tick: 1000, stay: false }), /next "nowhere" cannot be loaded/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the stage list replaces the session\'s playbooks; a stage without a list gets the session\'s', async () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'charters'), { recursive: true });
    const goals = tree('wood', inv('wood', 99));
    writeAll(path.join(dir, 'charters'), { listed: mk('listed', 'w', { goals, playbooks: ['science-line'] }), bare: mk('bare', 'w', { goals }) });
    const used = async (charter: string) => attrs(names((await go(dir, { tick: 1000, stay: false, charter, playbooks: ['burner-city'], identity: 'localhost:1|' + charter })).spans, 'task')[0])['swarm.playbooks'].map((p: string) => p.split('@')[0]);
    assert.deepEqual(await used('listed'), ['science-line']);
    assert.deepEqual(await used('bare'), ['burner-city']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('executeRun --stay: a base with a rocket silo starts in the stage whose entry it meets; a young base starts at the first', async () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'charters'), { recursive: true });
    const a = mk('stage-a', 'wood-a', { next: 'stage-b' }), b = mk('stage-b', 'stone-b', { entry: loadCharter('automated-base-1').entry! });
    a.goals = tree('wood-a', inv('wood', 99)); b.goals = tree('stone-b', inv('stone', 99));
    writeAll(path.join(dir, 'charters'), { 'stage-a': a, 'stage-b': b });
    const stages = async (o: Parameters<typeof go>[1]) => names((await go(dir, o)).spans, 'charter').map((s) => attrs(s)['swarm.charter']);
    assert.deepEqual(await stages({ tick: 1000, identity: 'localhost:1|seed 1' }), ['stage-a']);
    assert.deepEqual(await stages({ tick: 1000, identity: 'localhost:1|seed 2', knows: (m) => silo(m, 900) }), ['stage-b']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a later stage closes the team tasks of the earlier ones, held, failed or of an older charter; other jobs and its own units stay', async () => {
  const dir = tmp(), board = new Board(dir);
  try {
    const old = await board.ensureTask('labs-5: Labs fed by inserters', 'team'), own = unitText(unitsOf(B)[0]!);
    const held = await board.ensureTask('red-30: Red science', 'team'), failed = await board.ensureTask('green-30: Green science', 'team'), shared = await board.ensureTask('fuel: Fuel', 'team', true);
    const recheck = await board.ensureTask('recheck red-30 #1', 'team'), mine = await board.ensureTask('recheck part-fuel-b #1', 'team');
    const next = await board.ensureTask(own, 'team'), job = await board.ensureTask('End the carrying of coal to boiler: 5 loads', 'team'), lead = await board.post('red-30: look at it');
    for (const t of [held, failed, shared]) await board.claimTask(t.id, 'pax');
    await board.complete(failed.id, 'pax', 'failed', 'no ore');
    assert.deepEqual((await board.closePast('juno', [own], 'the team plays a later stage')).sort(), [old, held, failed, shared, recheck].map((t) => t.id).sort());
    const all = await board.allTasks('juno');
    for (const t of all) assert.equal(t.state, [next, job, lead, mine].some((x) => x.id === t.id) ? 'open' : 'done', t.goal);
    assert.equal(all.find((t) => t.id === held.id)!.agent, undefined, 'nobody is said to have finished it');
    assert.equal((await board.claimTask(held.id, 'pax')).ok, false);
    assert.deepEqual(await board.closePast('juno', [own], 'x'), [], 'once');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('executeRun with a team: entering a later stage, or starting in it, closes what the earlier stage left on the board', async () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'charters'), { recursive: true });
    const a = mk('stage-a', 'wood-a', { next: 'stage-b' }), b = mk('stage-b', 'stone-b', { entry: loadCharter('automated-base-1').entry! });
    a.goals = tree('wood-a', inv('wood', 2)); b.goals = tree('stone-b', inv('stone', 99));
    const stateOf = async (board: Board, id: string) => (await board.allTasks('lead')).find((t) => t.goal.startsWith(id))?.state;
    writeAll(path.join(dir, 'charters'), { 'stage-a': a, 'stage-b': b });
    // moves on by itself: the first stage's goal holds, a unit of an older charter is still open
    const one = new Board(path.join(dir, 'board1'));
    await one.ensureTask('red-30: Red science', 'team');
    const moved = await go(dir, { tick: 1000, identity: 'localhost:1|seed 1', board: one, abortMs: 1500 });
    assert.deepEqual(names(moved.spans, 'charter').map((s) => attrs(s)['swarm.charter']), ['stage-a', 'stage-b']);
    assert.equal(await stateOf(one, 'red-30'), 'done');
    assert.notEqual(await stateOf(one, 'part-stone-b'), 'done');
    // starts in the later stage: the base is that far
    const two = new Board(path.join(dir, 'board2'));
    await two.ensureTask(unitText(unitsOf(a)[0]!), 'team');
    const started = await go(dir, { tick: 1000, identity: 'localhost:1|seed 2', board: two, knows: (m) => silo(m, 900) });
    assert.deepEqual(names(started.spans, 'charter').map((s) => attrs(s)['swarm.charter']), ['stage-b']);
    assert.equal(await stateOf(two, 'part-wood-a'), 'done');
    // the first stage closes nothing
    const three = new Board(path.join(dir, 'board3'));
    await three.ensureTask('red-30: Red science', 'team');
    a.goals = tree('wood-a', inv('wood', 99)); writeAll(path.join(dir, 'charters'), { 'stage-a': a });
    await go(dir, { tick: 1000, identity: 'localhost:1|seed 3', board: three });
    assert.equal(await stateOf(three, 'red-30'), 'open');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('executeRun with a team: packs in a chest only a teammate looked into end a rate goal of this agent', async () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'charters'), { recursive: true });
    const a = mk('stage-a', 'red'); a.goals = tree('red', { kind: 'rate', item: 'automation-science-pack', perMinute: 60, windowMinutes: 10 });
    writeAll(path.join(dir, 'charters'), { 'stage-a': a });
    const board = new Board(path.join(dir, 'board'));
    await board.chests('mira', () => [{ name: 'steel-chest', x: 9, y: 9, items: { 'automation-science-pack': 5000 }, tick: 900 }]);
    const r = await go(dir, { tick: 1000, board });
    assert.match(String(attrs(names(r.spans, 'evaluate')[0])['swarm.goal.red']), /^done: not needed: 5000 automation-science-pack in the team's chests/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('executeRun --stay: a stage that moved on with a goal still open is printed as partial, not complete', async () => {
  const dir = tmp();
  try {
    const a = mk('stage-a', 'wood-a', { next: 'stage-b' }), b = mk('stage-b', 'stone-b');
    fs.mkdirSync(path.join(dir, 'charters'), { recursive: true });
    a.goals = tree('wood-a', inv('wood', 99)); b.goals = tree('stone-b', inv('stone', 3));
    writeAll(path.join(dir, 'charters'), { 'stage-a': a, 'stage-b': b });
    const r = await go(dir, { tick: 1000, step: 5 * 3600 }); // every read of the clock is 5 game minutes later: the blocked goal stops holding the stage
    assert.equal(names(r.spans, 'stage_change').length, 1);
    assert.ok(r.lines.some((l) => /stage 1 of 2: stage-a partial after \d+ s/.test(l)), r.lines.join('\n'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the status line shows the stage per agent when the chain has more than one; a one-charter run shows none', () => {
  const root = tmp();
  try {
    fs.mkdirSync(path.join(root, 'agents', 'mira'), { recursive: true });
    fs.writeFileSync(path.join(root, 'agents', 'mira', STAGE_FILE), JSON.stringify({ stage: 2, of: 2, charter: 'science-line-1' }));
    fs.mkdirSync(path.join(root, 'agents', 'kit'), { recursive: true });
    fs.writeFileSync(path.join(root, 'agents', 'kit', STAGE_FILE), JSON.stringify({ stage: 1, of: 1, charter: 'burner-city-2' }));
    assert.deepEqual(currentStage('mira', 0, root), { stage: 2, of: 2, charter: 'science-line-1' });
    assert.equal(currentStage('kit', 0, root), undefined);
    assert.equal(currentStage('mira', Date.now() + 60_000, root), undefined, 'a file from before this session');
    assert.equal(currentStage('nobody', 0, root), undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
