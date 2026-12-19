// Unit tests for the work log arithmetic and the `swarm work` commands (on temporary files only).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../../src/paths.ts';
import { parseMatrix, writeMatrix, type Matrix } from '../../src/matrix.ts';
import { costOf, matrixState, parseLog, summary, type Line } from '../../src/work.ts';

const MIN = 60_000;
const T0 = Date.parse('2026-12-19T10:00:00Z');
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const ph = (min: number, item: string, phase: string, extra = {}) => ({ at: at(min), item, phase, ...extra }) as Line;
const sp = (min: number, item: string, role: string, tokens: number, model?: string) => ({ at: at(min), item, role, tokens, model }) as Line;
const get = (lines: Line[], nowMin: number, item = 'a') => summary(lines, T0 + nowMin * MIN).items.find((i) => i.item === item)!;

test('phase history gets durations; the open phase runs to now', () => {
  const i = get([ph(0, 'a', 'brief', { agent: 'lead' }), ph(2, 'a', 'build', { agent: 'rig-engineer', model: 'claude-sonnet-5-5', note: 'go' })], 5);
  assert.deepEqual(i.history.map((h) => [h.phase, h.ms]), [['brief', 2 * MIN], ['build', 3 * MIN]]);
  assert.deepEqual([i.phase, i.since, i.agent, i.model, i.note], ['build', at(2), 'rig-engineer', 'claude-sonnet-5-5', 'go']);
});

test('a review-fix-review loop keeps every pass', () => {
  const lines = [ph(0, 'a', 'build'), ph(8, 'a', 'review'), ph(11, 'a', 'fix'), ph(14, 'a', 'review')];
  const i = get(lines, 15);
  assert.deepEqual(i.history.map((h) => [h.phase, h.ms]), [['build', 8 * MIN], ['review', 3 * MIN], ['fix', 3 * MIN], ['review', MIN]]);
  assert.equal(i.phase, 'review');
});

test('defaults: time left is the phase default minus time spent plus the phases still ahead', () => {
  assert.equal(get([ph(0, 'a', 'build')], 3).etaMs, (8 - 3 + 3) * MIN); // build left + review
  assert.equal(get([ph(0, 'a', 'brief')], 1).etaMs, (1 + 8 + 3) * MIN);
  assert.equal(get([ph(0, 'a', 'fix')], 1).etaMs, (2 + 3) * MIN);
  assert.equal(get([ph(0, 'a', 'review')], 1).etaMs, 2 * MIN);
  assert.equal(get([ph(0, 'a', 'build')], 3).overdue, false);
});

test('overdue: the phase ran past its estimate, later phases are still added', () => {
  const i = get([ph(0, 'a', 'build')], 10);
  assert.equal(i.overdue, true);
  assert.equal(i.etaMs, 3 * MIN);
  assert.equal(i.phaseLeftMs, -2 * MIN);
});

test('three finished phases of a name switch the estimate to their median', () => {
  const done = (id: string, buildMin: number) => [ph(0, id, 'build'), ph(buildMin, id, 'review'), ph(buildMin + 1, id, 'accepted')];
  const lines = [...done('x', 4), ...done('y', 6), ...done('z', 20), ph(0, 'a', 'build')];
  const i = get(lines, 1);
  assert.equal(i.etaMs, (6 - 1) * MIN + 1 * MIN); // build median 6 min; review median 1 min (three samples)
  const two = get([...done('x', 4), ...done('y', 6), ph(0, 'a', 'build')], 1);
  assert.equal(two.etaMs, (8 - 1 + 3) * MIN); // two samples: still the defaults
});

test('review median uses the review samples when there are three', () => {
  const rev = (id: string, m: number) => [ph(0, id, 'review'), ph(m, id, 'accepted')];
  const lines = [...rev('x', 1), ...rev('y', 2), ...rev('z', 9), ph(0, 'a', 'review')];
  assert.equal(get(lines, 0.5).etaMs, 1.5 * MIN);
});

test('finished, accepted and blocked items have no estimate', () => {
  assert.equal(get([ph(0, 'a', 'build'), ph(1, 'a', 'accepted')], 5).etaMs, null);
  assert.equal(get([ph(0, 'a', 'accepted'), ph(1, 'a', 'committed', { commit: 'abc' })], 5).etaMs, null);
  assert.equal(get([ph(0, 'a', 'blocked')], 5).etaMs, null);
  assert.equal(get([ph(0, 'a', 'blocked')], 5).overdue, false);
  assert.equal(get([ph(0, 'a', 'build'), ph(1, 'a', 'committed')], 5).history[1].ms, 0);
});

test('cost is an estimate from tokens by model family; unknown models use the sonnet rate', () => {
  assert.equal(costOf(1_000_000, 'claude-haiku-5-5'), 0.15);
  assert.equal(costOf(1_000_000, 'claude-sonnet-5-5'), 3);
  assert.equal(costOf(1_000_000, 'claude-OPUS-5'), 6);
  assert.equal(costOf(500_000, 'fable-1'), 6);
  assert.equal(costOf(1_000_000, 'mystery-9'), 3);
  assert.equal(costOf(1_000_000), 3);
  const s = summary([sp(1, 'a', 'builder', 1_000_000, 'claude-haiku-5-5'), sp(2, 'a', 'reviewer', 2_000_000, 'opus-x'), sp(3, 'b', 'builder', 1_000_000, 'zzz'), sp(4, 'b', 'lead', 1_000_000)], T0 + 10 * MIN);
  assert.equal(s.total.tokens, 5_000_000);
  assert.ok(Math.abs(s.total.costUsd - (0.15 + 12 + 3 + 3)) < 1e-9);
  assert.equal(s.items.find((i) => i.item === 'a')!.tokens, 3_000_000);
  assert.deepEqual(s.byRole.builder, { tokens: 2_000_000, costUsd: 0.15 + 3 });
  assert.deepEqual(Object.keys(s.byModel).sort(), ['claude-haiku-5-5', 'opus-x', 'unknown', 'zzz']);
  assert.equal(s.byModel.unknown.costUsd, 3);
  assert.equal(s.items[0].phase, null); // spend without phase lines still shows the item
});

test('malformed lines are skipped and counted', () => {
  const text = [
    JSON.stringify(ph(0, 'a', 'build')),
    '{not json',
    JSON.stringify({ at: at(1), item: 'a', phase: 'nonsense' }),
    JSON.stringify({ at: 'yesterday', item: 'a', phase: 'build' }),
    JSON.stringify({ at: at(1), item: 'a', role: 'boss', tokens: 5 }),
    JSON.stringify({ at: at(1), item: 'a', role: 'builder', tokens: -5 }),
    '',
    JSON.stringify(sp(2, 'a', 'builder', 10)),
  ].join('\n');
  const { lines, skipped } = parseLog(text);
  assert.equal(lines.length, 2);
  assert.equal(skipped, 5);
  assert.equal(summary(lines, T0, skipped).skipped, 5);
});

test('every phase maps to a matrix state', () => {
  for (const p of ['brief', 'build', 'review', 'fix', 'verify'] as const) assert.equal(matrixState(p), 'doing');
  assert.equal(matrixState('accepted'), 'done');
  assert.equal(matrixState('committed'), 'done');
  assert.equal(matrixState('blocked'), 'blocked');
});

// CLI, on temporary files.
const sample = (): Matrix => ({
  project: 'p', updated: '2000-01-01', states: ['todo', 'doing', 'done', 'blocked'],
  stages: [{ id: 's0', title: 'One', goal: 'g' }], tracks: [{ id: 't', title: 'T' }],
  cells: [{ track: 't', stage: 's0', items: [{ id: 'a', title: 'A', state: 'todo', note: 'old' }, { id: 'b', title: 'B', state: 'todo' }] }],
});

test('swarm work phase, spend and list keep the matrix in step', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-'));
  const mfile = path.join(dir, 'm.json');
  const wfile = path.join(dir, 'w.jsonl');
  writeMatrix(sample(), mfile);
  const swarm = (...args: string[]) => spawnSync('node', [path.join(ROOT, 'rig/src/cli.ts'), 'work', ...args], { env: { ...process.env, FSWARM_MATRIX: mfile, FSWARM_WORKLOG: wfile }, encoding: 'utf8', timeout: 20_000 });
  const state = (id: string) => parseMatrix(fs.readFileSync(mfile, 'utf8')).cells[0].items.find((i) => i.id === id)!;
  const logLines = () => (fs.existsSync(wfile) ? fs.readFileSync(wfile, 'utf8').split('\n').filter(Boolean) : []);

  for (const [phase, want] of [['brief', 'doing'], ['build', 'doing'], ['review', 'doing'], ['fix', 'doing'], ['accepted', 'done'], ['committed', 'done'], ['blocked', 'blocked']] as const) {
    const r = swarm('phase', 'a', phase, '--agent', 'rig-engineer', '--model', 'claude-sonnet-5-5');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(state('a').state, want, phase);
  }
  assert.equal(state('a').note, 'old'); // no --note given: matrix note untouched
  assert.equal(swarm('phase', 'a', 'build', '--note', 'again', '--commit', 'abc123').status, 0);
  assert.equal(state('a').note, 'again');
  const last = JSON.parse(logLines().pop()!);
  assert.deepEqual([last.item, last.phase, last.agent, last.note, last.commit], ['a', 'build', undefined, 'again', 'abc123']);

  const sp = swarm('spend', 'a', '--role', 'builder', '--tokens', '2000000', '--ms', '90000', '--model', 'claude-haiku-5-5');
  assert.equal(sp.status, 0, sp.stderr);
  const list = swarm('list');
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /^a\s+build\s+\d+m\s+2000000\s+\$0\.30\s+\d+m/m);
  assert.match(list.stdout, /total: 2000000 tokens, about \$0\.30 \(estimate\)/);

  // errors: one line each, nothing written
  const before = [logLines().length, fs.readFileSync(mfile, 'utf8')];
  const fails: [string[], RegExp][] = [
    [['phase', 'zz', 'build'], /unknown item zz/],
    [['phase', 'a', 'finished'], /unknown phase finished/],
    [['phase', 'a'], /usage/],
    [['phase'], /usage/],
    [['spend', 'a', '--tokens', '5'], /usage/],
    [['spend', 'a', '--role', 'boss', '--tokens', '5'], /unknown role boss/],
    [['spend', 'a', '--role', 'builder', '--tokens', 'lots'], /--tokens/],
    [['spend', 'a', '--role', 'builder', '--tokens', '5', '--ms', '-1'], /--ms/],
    [['spend', 'zz', '--role', 'builder', '--tokens', '5'], /unknown item zz/],
    [['nonsense'], /usage/],
  ];
  for (const [args, re] of fails) {
    const r = swarm(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
    assert.match(r.stderr, re);
  }
  assert.deepEqual([logLines().length, fs.readFileSync(mfile, 'utf8')], before);
  fs.rmSync(dir, { recursive: true });
});
