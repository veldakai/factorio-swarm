// Unit tests for transcript usage: parsing, de-duplication, prices, attribution and the `swarm work usage` command.
// Fixtures are small synthetic transcripts written here; no real transcript is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../../src/paths.ts';
import { attribute, costUsd, loadSession, makeRun, normRunId, parseMessages, phaseCommandItem, priceFor, roleOf, sumRows, type Session } from '../../src/usage.ts';
import { parseLog, summary, type Line } from '../../src/work.ts';

const T0 = Date.parse('2026-12-19T10:00:00Z');
const MIN = 60_000;
const ts = (min: number) => new Date(T0 + min * MIN).toISOString();
/** One transcript line of a model call: usage by kind [input, output, cacheRead, cacheWrite]. */
const call = (id: string, min: number, u: number[], model = 'claude-sonnet-5-5') => JSON.stringify({
  type: 'assistant', timestamp: ts(min),
  message: { id, model, content: [{ type: 'text', text: 'SECRET TEXT' }], usage: { input_tokens: u[0], output_tokens: u[1], cache_read_input_tokens: u[2], cache_creation_input_tokens: u[3] } },
});
const text = (...lines: string[]) => lines.join('\n') + '\n';
const ph = (min: number, item: string, phase: string, run?: string) => ({ at: ts(min), item, phase, run }) as Line;
const M = 1e6;

test('parseMessages reads usage by kind and skips non-calls', () => {
  const t = text(
    JSON.stringify({ type: 'user', timestamp: ts(0), message: { content: 'hello' } }),
    call('m1', 1, [10, 20, 30, 40]),
    'not json {"usage"',
    JSON.stringify({ type: 'assistant', timestamp: ts(2), message: { id: 'syn', model: '<synthetic>', usage: { input_tokens: 5, output_tokens: 5 } } }),
    JSON.stringify({ type: 'assistant', timestamp: ts(3), message: { id: 'nousage', model: 'claude-sonnet-5-5' } }),
    JSON.stringify({ type: 'assistant', timestamp: 'bad', message: { id: 'badts', model: 'x', usage: { input_tokens: 1 } } }),
    call('m2', 4, [1, 2, 3, 4], 'claude-fable-5-2'),
  );
  const msgs = parseMessages(t);
  assert.deepEqual(msgs.map((m) => [m.id, m.model, m.at]), [['m1', 'claude-sonnet-5-5', T0 + MIN], ['m2', 'claude-fable-5-2', T0 + 4 * MIN]]);
  assert.deepEqual(msgs[0].tokens, { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 });
});

test('a message id on several lines, or repeated after a resume, counts once', () => {
  const t = text(call('m1', 1, [10, 20, 30, 40]), call('m1', 1, [10, 20, 30, 40]), call('m2', 2, [1, 1, 1, 1]), call('m1', 9, [10, 20, 30, 40]));
  const msgs = parseMessages(t);
  assert.equal(msgs.length, 2);
  assert.equal(makeRun('r', 'agent', t).msgs.reduce((a, m) => a + m.tokens.input, 0), 11);
});

test('prices: each token kind has its own rate; families match by substring; unknown is the dearest', () => {
  const one = (k: number) => [0, 1, 2, 3].map((i) => (i === k ? M : 0)) as number[];
  const t = (u: number[]) => ({ input: u[0], output: u[1], cacheRead: u[2], cacheWrite: u[3] });
  // claude-sonnet-5-5: 2, 10, 0.1, 2.5 dollars per million
  assert.equal(costUsd('claude-sonnet-5-5', t(one(0))), 2);
  assert.equal(costUsd('claude-sonnet-5-5', t(one(1))), 10);
  assert.equal(costUsd('claude-sonnet-5-5', t(one(2))), 0.1);
  assert.equal(costUsd('claude-sonnet-5-5', t(one(3))), 2.5);
  assert.equal(costUsd('claude-sonnet-5', t(one(2))), 0.2); // the older family keeps its own cache read rate
  assert.equal(costUsd('claude-fable-5-2', t([M, M, M, M])), 8 + 40 + 0.2 + 10);
  assert.equal(costUsd('claude-haiku-5-5-20260101', t(one(1))), 0.5);
  assert.equal(priceFor('claude-opus-5-5').known, true);
  assert.deepEqual(priceFor('mystery-1'), { price: priceFor('claude-fable-5-2').price, known: false });
});

test('roleOf maps agent types to the work log roles', () => {
  assert.deepEqual(['rig-engineer', 'bridge-engineer', 'work-reviewer', 'council-member', 'Explore', undefined].map(roleOf), ['builder', 'builder', 'reviewer', 'council', 'Explore', 'agent']);
  assert.equal(normRunId(' agent-A1B2 '), 'a1b2');
});

const session = (): Session => ({
  dir: 'd', id: 's1', runs: [
    makeRun('s1', 'lead', text(call('l1', 0, [0, 0, M, 0], 'claude-fable-5-2'), call('l2', 30, [0, M, 0, 0], 'claude-fable-5-2')), undefined),
    // r1 built item a, then (at minute 10) item b: its calls split by the time of its phase lines
    makeRun('r1', 'agent', text(call('a1', 1, [M, 0, 0, 0]), call('a2', 5, [M, 0, 0, 0]), call('a3', 11, [M, 0, 0, 0]), call('a4', 12, [M, 0, 0, 0])), 'rig-engineer'),
    makeRun('r2', 'agent', text(call('b1', 2, [0, M, 0, 0])), 'work-reviewer'), // no phase line names it
  ],
});

test('attribution by run id and by time split; lead and unnamed runs have no item', () => {
  const lines = [ph(1, 'a', 'build', 'agent-r1'), ph(10, 'b', 'build', 'r1'), ph(0, 'x', 'brief')];
  const att = attribute(session(), lines);
  const of = (item: string | null, role: string) => att.rows.filter((r) => r.item === item && r.role === role).reduce((a, r) => a + r.tokens.input + r.tokens.output + r.tokens.cacheRead, 0);
  assert.equal(of('a', 'builder'), 2 * M);
  assert.equal(of('b', 'builder'), 2 * M);
  assert.equal(of(null, 'reviewer'), M); // unattributed
  assert.equal(of(null, 'lead'), 2 * M);
  assert.equal(of('x', 'builder'), 0);
  assert.deepEqual([att.linkedRuns, att.unlinkedRuns], [1, 1]);
  assert.equal(sumRows(att.rows).costUsd, 4 * 2 + 10 /*reviewer output*/ + 0.2 + 40 /*lead*/);
});

test('a call before the first phase line goes to its item; lines are used in time order whatever their file order', () => {
  const att = attribute(session(), [ph(10, 'b', 'build', 'r1'), ph(6, 'a', 'build', 'r1')]);
  const b = att.rows.filter((r) => r.item === 'b').reduce((a, r) => a + r.tokens.input, 0);
  const a = att.rows.filter((r) => r.item === 'a').reduce((x, r) => x + r.tokens.input, 0);
  assert.deepEqual([a, b], [2 * M, 2 * M]); // minutes 1 and 5 (before or after the first line at 6) go to a; 11 and 12 follow the line at 10
});

test('since counts only calls at or after the given time', () => {
  const att = attribute(session(), [], T0 + 11 * MIN);
  assert.equal(att.since.tokens.input, 2 * M);
});

test('hand-entered spend is used only for items without a linked run, and never counted twice', () => {
  const lines: Line[] = [
    ph(1, 'a', 'build', 'r1'), ph(1, 'c', 'build'),
    { at: ts(3), item: 'a', role: 'builder', model: 'claude-sonnet-5-5', tokens: M } as Line, // a has a linked run: ignored
    { at: ts(3), item: 'c', role: 'builder', model: 'claude-sonnet-5-5', tokens: M } as Line, // c has none, inside the session
    { at: ts(-60), item: 'c', role: 'builder', model: 'claude-sonnet-5-5', tokens: M } as Line, // before the session began
  ];
  const att = attribute(session(), lines.filter((l) => 'phase' in l) as never);
  const s = summary(lines, T0 + 60 * MIN, 0, att);
  const item = (id: string) => s.items.find((i) => i.item === id)!;
  assert.equal(item('a').costSource, 'measured');
  assert.equal(item('a').costUsd, 8); // 4 calls of one million input tokens at 2 dollars
  assert.equal(item('c').costSource, 'estimate');
  assert.equal(item('c').costUsd, 2 * 3); // two typed lines at the blended 3 dollars per million for sonnet
  const u = s.usage!;
  assert.equal(u.measured.costUsd, 8 + 10 + 40.2);
  assert.equal(u.lead.costUsd, 40.2);
  assert.equal(u.unattributed.costUsd, 10);
  assert.equal(u.covered.costUsd, 3); // inside the session: not added again
  assert.equal(u.estimate.costUsd, 3); // before the session: counted
  assert.ok(Math.abs(s.total.costUsd - (u.measured.costUsd + 3)) < 1e-9);
  assert.equal(s.byRole.lead.costUsd, 40.2);
  assert.equal(s.byRole.reviewer.costUsd, 10);
  // without transcripts the typed numbers are all there is, and nothing changes shape
  const plain = summary(lines, T0 + 60 * MIN);
  assert.equal(plain.usage, null);
  assert.equal(plain.items.find((i) => i.item === 'a')!.costSource, 'estimate');
});

test('loadSession reads the lead file, sub-agent files and agent types from a directory layout', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  fs.writeFileSync(path.join(dir, 'old.jsonl'), text(call('o1', 0, [1, 1, 1, 1])));
  fs.utimesSync(path.join(dir, 'old.jsonl'), new Date(T0 - 1e7), new Date(T0 - 1e7));
  fs.writeFileSync(path.join(dir, 'new.jsonl'), text(call('n1', 0, [1, 0, 0, 0], 'claude-fable-5-2')));
  fs.mkdirSync(path.join(dir, 'new/subagents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'new/subagents/agent-abc.jsonl'), text(call('s1', 1, [2, 0, 0, 0])));
  fs.writeFileSync(path.join(dir, 'new/subagents/agent-abc.meta.json'), JSON.stringify({ agentType: 'rig-engineer' }));
  fs.writeFileSync(path.join(dir, 'new/subagents/agent-nometa.jsonl'), text(call('s2', 1, [3, 0, 0, 0])));
  for (const p of [dir, path.join(dir, 'new'), path.join(dir, 'new.jsonl')]) {
    const s = loadSession(p);
    assert.equal(s.id, 'new');
    assert.deepEqual(s.runs.map((r) => [r.id, r.role]), [['new', 'lead'], ['abc', 'builder'], ['nometa', 'agent']]);
  }
  fs.rmSync(dir, { recursive: true });
});

test('a missing or empty transcripts directory is one clear line', () => {
  assert.throws(() => loadSession('/nonexistent/transcripts'), /^Error: no transcripts at \/nonexistent\/transcripts/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  assert.throws(() => loadSession(dir), /no session transcripts/);
  fs.rmSync(dir, { recursive: true });
});

test('swarm work usage prints tables with the source of every number and never message text', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  const tr = path.join(dir, 'tr');
  fs.mkdirSync(path.join(tr, 's/subagents'), { recursive: true });
  fs.writeFileSync(path.join(tr, 's.jsonl'), text(call('l1', 0, [0, M, 0, 0], 'claude-fable-5-2')));
  fs.writeFileSync(path.join(tr, 's/subagents/agent-r1.jsonl'), text(call('a1', 1, [M, 0, 0, 0])));
  fs.writeFileSync(path.join(tr, 's/subagents/agent-r2.jsonl'), text(call('b1', 1, [M, 0, 0, 0])));
  const mfile = path.join(dir, 'm.json');
  fs.writeFileSync(mfile, JSON.stringify({ project: 'p', updated: 'u', states: [], stages: [{ id: 's0', title: 'S', goal: 'g' }], tracks: [{ id: 't', title: 'T' }], cells: [{ track: 't', stage: 's0', items: [{ id: 'a', title: 'A', state: 'doing' }, { id: 'c', title: 'C', state: 'doing' }] }] }));
  const wfile = path.join(dir, 'w.jsonl');
  fs.writeFileSync(wfile, [ph(1, 'a', 'build', 'r1'), { at: ts(2), item: 'c', role: 'builder', tokens: 500000, model: 'claude-sonnet-5-5' }].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const run = (extra: string[], env = {}) => spawnSync('node', [path.join(ROOT, 'rig/src/cli.ts'), 'work', 'usage', ...extra], { env: { ...process.env, FSWARM_MATRIX: mfile, FSWARM_WORKLOG: wfile, ...env }, encoding: 'utf8', timeout: 20_000 });
  const r = run(['--session', tr]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1 run\(s\) linked to items, 1 sub-agent run\(s\) not named/);
  assert.match(r.stdout, /a\s+measured\s+1\.0M\s+0\s+0\s+0\s+\$2\.00/);
  assert.match(r.stdout, /c\s+estimate\s+-.*\$1\.50/);
  assert.match(r.stdout, /lead\s+claude-fable-5-2\s+0\s+1\.0M.*\$40\.00/);
  assert.match(r.stdout, /lead's own:\s+\$40\.00/);
  assert.match(r.stdout, /unattributed:\s+\$2\.00/);
  assert.doesNotMatch(r.stdout + r.stderr, /SECRET TEXT/);
  const viaEnv = run([], { FSWARM_TRANSCRIPTS: tr });
  assert.equal(viaEnv.stdout, r.stdout); // same output from the environment variable
  const missing = run(['--session', path.join(dir, 'nope')]);
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr.trim().split('\n').length, 1);
  assert.match(missing.stderr, /no transcripts at/);
  fs.rmSync(dir, { recursive: true });
});

test('swarm work phase --run stores the run id on the phase line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  const mfile = path.join(dir, 'm.json');
  fs.writeFileSync(mfile, JSON.stringify({ project: 'p', updated: 'u', states: [], stages: [{ id: 's0', title: 'S', goal: 'g' }], tracks: [{ id: 't', title: 'T' }], cells: [{ track: 't', stage: 's0', items: [{ id: 'a', title: 'A', state: 'todo' }] }] }));
  const wfile = path.join(dir, 'w.jsonl');
  const r = spawnSync('node', [path.join(ROOT, 'rig/src/cli.ts'), 'work', 'phase', 'a', 'build', '--run', 'agent-abc123'], { env: { ...process.env, FSWARM_MATRIX: mfile, FSWARM_WORKLOG: wfile }, encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(wfile, 'utf8')).run, 'agent-abc123');
  fs.rmSync(dir, { recursive: true });
});

/** A line carrying one content block of a call: a Bash tool use (same message id as the call's usage line, as in real transcripts). */
const bash = (id: string, min: number, command: string) => JSON.stringify({
  type: 'assistant', timestamp: ts(min), message: { id, model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', name: 'Bash', input: { command } }] },
});

test('phaseCommandItem matches only a real phase command', () => {
  assert.equal(phaseCommandItem('./swarm work phase work-usage build --agent x'), 'work-usage');
  assert.equal(phaseCommandItem('cd /x && swarm work phase a1 fix --note "y"'), 'a1');
  assert.equal(phaseCommandItem('./swarm work phase ITEM PHASE'), undefined); // the syntax in docs
  assert.equal(phaseCommandItem('./swarm work phase a committedx'), undefined);
  assert.equal(phaseCommandItem('./swarm work spend a --role builder'), undefined);
  assert.equal(phaseCommandItem('echo swarm work phases'), undefined);
});

test('a run links itself by its own phase command, and a later command moves the link', () => {
  const t = text(
    call('c1', 1, [M, 0, 0, 0]),
    call('c2', 2, [M, 0, 0, 0]), bash('c2', 2, './swarm work phase first build --agent rig-engineer'), // the command sits on another line of the same call
    call('c3', 5, [M, 0, 0, 0]),
    call('c4', 6, [M, 0, 0, 0]), bash('c4', 6, './swarm work phase second fix --note "x"'),
    call('c5', 9, [M, 0, 0, 0]),
  );
  const run = makeRun('r9', 'agent', t, 'rig-engineer');
  assert.deepEqual(run.links.map((l) => [l.at - T0, l.item]), [[2 * MIN, 'first'], [6 * MIN, 'second']]);
  const att = attribute({ dir: 'd', id: 's', runs: [run] }, []);
  const inp = (item: string) => att.rows.filter((r) => r.item === item).reduce((a, r) => a + r.tokens.input, 0);
  assert.deepEqual([inp('first'), inp('second')], [3 * M, 2 * M]); // c1 (before the first link), c2, c3 | c4, c5
  assert.deepEqual([att.linkedRuns, att.unlinkedRuns, att.loose.length], [1, 0, 0]);
});

test('a link in a user or tool-result line, or a Read tool, is not a link', () => {
  const user = JSON.stringify({ type: 'user', timestamp: ts(1), message: { content: [{ type: 'tool_result', content: './swarm work phase a build' }] } });
  const read = JSON.stringify({ type: 'assistant', timestamp: ts(1), message: { id: 'x', content: [{ type: 'tool_use', name: 'Read', input: { command: './swarm work phase a build' } }] } });
  assert.deepEqual(makeRun('r', 'agent', text(user, read, call('c1', 1, [1, 0, 0, 0]))).links, []);
});

test('an explicit --run line or link line (full id or 8+ character prefix) overrides the run\'s own links; the lead is never linked', () => {
  const run = makeRun('abcdef123456', 'agent', text(call('c1', 1, [M, 0, 0, 0]), bash('c1', 1, './swarm work phase own build'), call('c2', 8, [M, 0, 0, 0])), 'rig-engineer');
  const lead = makeRun('s', 'lead', text(call('l1', 1, [M, 0, 0, 0], 'claude-fable-5-2'), bash('l1', 1, './swarm work phase own build')));
  const s: Session = { dir: 'd', id: 's', runs: [lead, run] };
  const own = attribute(s, []);
  assert.deepEqual(own.rows.filter((r) => r.item === 'own').map((r) => r.role), ['builder']);
  const over = attribute(s, [{ at: ts(0), item: 'x', run: 'abcdef12' }, { at: ts(5), item: 'y', run: 'agent-abcdef123456' }, { at: ts(0), item: 'z', run: 'abcdef1' }]);
  const inp = (i: string) => over.rows.filter((r) => r.item === i && r.role === 'builder').reduce((a, r) => a + r.tokens.input, 0);
  assert.deepEqual([inp('x'), inp('y'), inp('z'), inp('own')], [M, M, 0, 0]); // 7 characters is too short a prefix
  assert.equal(over.rows.find((r) => r.role === 'lead')!.item, null);
});

test('runs nothing names are listed by type and start time', () => {
  const att = attribute(session(), []);
  assert.deepEqual(att.loose.map((r) => [r.id, r.agentType, r.first, r.calls]), [['r1', 'rig-engineer', T0 + MIN, 4], ['r2', 'work-reviewer', T0 + 2 * MIN, 1]]);
  assert.equal(att.rows.reduce((n, r) => n + r.calls, 0), 7); // calls are counted per row too
});

test('swarm work link validates and logs; the log still parses and summary ignores link lines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  const mfile = path.join(dir, 'm.json');
  fs.writeFileSync(mfile, JSON.stringify({ project: 'p', updated: 'u', states: [], stages: [{ id: 's0', title: 'S', goal: 'g' }], tracks: [{ id: 't', title: 'T' }], cells: [{ track: 't', stage: 's0', items: [{ id: 'a', title: 'A', state: 'todo' }] }] }));
  const wfile = path.join(dir, 'w.jsonl');
  const link = (...args: string[]) => spawnSync('node', [path.join(ROOT, 'rig/src/cli.ts'), 'work', 'link', ...args], { env: { ...process.env, FSWARM_MATRIX: mfile, FSWARM_WORKLOG: wfile }, encoding: 'utf8', timeout: 20_000 });
  assert.equal(link('a', '--run', 'abcdef123456', '--at', '2026-12-19T14:00:00Z').status, 0);
  for (const bad of [['zz', '--run', 'abcdef123456'], ['a', '--run', 'abc'], ['a', '--run', 'abcdef123456', '--at', 'soon'], ['a']]) {
    const r = link(...bad);
    assert.equal(r.status, 1);
    assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  }
  const { lines, skipped } = parseLog(fs.readFileSync(wfile, 'utf8'));
  assert.deepEqual([lines.length, skipped], [1, 0]);
  assert.equal(summary(lines, T0).total.costUsd, 0);
  fs.rmSync(dir, { recursive: true });
});
