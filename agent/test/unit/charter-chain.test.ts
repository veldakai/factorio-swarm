// Unit: a charter may name the one that follows it (next, playbooks); a stay-mode run moves on in the same process, resumes in its stage, and ends at the first charter without --stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { runCharter, type CharterResult, type LatchState } from '../../src/driver.ts';
import { charterChain, loadCharter, type Charter, type Goal } from '../../src/goals.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { PLAYBOOKS_DIR } from '../../src/playbooks.ts';
import { executeRun } from '../../src/run.ts';
import { RESUME_FILE, STAGE_FILE, stageFrom, teamStage } from '../../src/resume.ts';
import { Team } from '../../src/team.ts';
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

test('the shipped chain: electric-start-1 has next starter-base-60, the burner charters have none, and the signature is unchanged', () => {
  assert.equal(loadCharter('electric-start-1').next, 'starter-base-60');
  assert.deepEqual(charterChain(loadCharter('electric-start-1')).map((c) => c.name), ['electric-start-1', 'starter-base-60']);
  assert.deepEqual(loadCharter('electric-start-1').playbooks, ['electric-start', 'burner-power', 'burner-city', 'road-to-the-edge']);
  assert.deepEqual(loadCharter('science-line-1').playbooks, ['science-line']);
  for (const n of ['electric-start-1', 'science-line-1', 'starter-base-60']) for (const p of loadCharter(n).playbooks ?? []) assert.ok(fs.existsSync(path.join(PLAYBOOKS_DIR, p + '.md')), n + ': playbook file ' + p);
  for (const n of ['burner-city-2', 'burner-city-3', 'science-line-1', 'starter-base-60']) assert.equal(loadCharter(n).next, undefined, n);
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
async function go(dir: string, o: { tick: number; /** Game ticks that pass between two reads of the clock. */ step?: number; identity?: string; stay?: boolean; abortMs?: number; charter?: string }) {
  const h = fakeHands();
  h.memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }, { name: 'stone', count: 3 }], { tick: o.tick, wall: 0 });
  const ctl = new AbortController();
  const model = new ScriptedModel(Array.from({ length: 8 }, () => say('looked')));
  const run = 'r' + ++runs;
  const d = { model, run, tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: path.join(dir, 'charters'), agentDir: path.join(dir, 'agent'), signal: ctl.signal, saveEveryMs: 50,
    connect: async () => ({ hands: h.hands, close() {}, memory: h.memory, tick: async () => (o.tick += o.step ?? 0), identity: async () => o.identity ?? ID }) };
  if (o.stay !== false) setTimeout(() => ctl.abort(), o.abortMs ?? 400);
  const lines = await executeRun({ agent: 'a1', charter: o.charter ?? 'stage-a', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 3, resume: true, ...(o.stay !== false ? { stay: true } : {}) }, d);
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
