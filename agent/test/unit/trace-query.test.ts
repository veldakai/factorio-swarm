// Unit tests: swarm trace queries (failures, board, goals, runs, timeline) on a small fixture of two runs and a play session.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { normaliseReason, resolveRuns, traceQuery } from '../../src/trace-query.ts';

const FX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'trace-query');
const opts = { tracesDir: path.join(FX, 'traces'), playDir: path.join(FX, 'play') };
const q = (target: string, sub: string, extra: object = {}): string[] => traceQuery(target, sub, { ...opts, ...extra });
const json = (target: string, sub: string, extra: object = {}): any => JSON.parse(q(target, sub, { ...extra, json: true })[0]);

test('normaliseReason replaces numbers and coordinates', () => {
  assert.equal(normaliseReason('blocked at -6.5, 63 by 2 furnaces'), 'blocked at N, N by N furnaces');
});

test('failures: grouped by tool and reason, counts, window, examples, total line', () => {
  const lines = q('20990101-000001', 'failures');
  assert.equal(lines[0], '4 of 7 tool calls failed');
  const f = json('20990101-000001', 'failures');
  assert.equal(f.failed, 4);
  assert.equal(f.total, 7);
  const look = f.groups[0];
  assert.deepEqual([look.tool, look.reason, look.count, look.examples.length], ['look_at', 'off screen', 3, 2]);
  assert.equal(look.first, 10);
  assert.equal(look.last, 20);
  assert.match(look.examples[0].arguments, /furnace/);
  assert.equal(f.groups[1].reason, 'not placed (blocked at N, N)');
});

test('failures: one agent only, and the model sidecar is never read', () => {
  assert.equal(json('20990101-000001', 'failures', { name: 'mira' }).failed, 1);
  assert.equal(json('20990101-000001', 'failures', { name: 'kit' }).total, 5);
});

test('board: events in time order, touch left out, duplicates once, counts per kind', () => {
  const b = json('20990101-000001', 'board');
  assert.deepEqual(b.events.map((e: any) => e.label), ['task taken', 'claim', 'message', 'request', 'request met', 'violation refused', 'reopened', 'done', 'release']);
  assert.equal(b.counts.message, 1);
  assert.equal(b.events[0].at, 2);
  const text = q('20990101-000001', 'board');
  assert.match(text[0], /^\s+2s kit\s+task taken\s+t1$/);
  assert.match(text[text.length - 1], /^counts: .*message 1/);
});

test('goals: first done, later changes, end state, all done', () => {
  const g = json('20990101-000001', 'goals', { name: 'kit' })[0];
  const a = g.goals.find((x: any) => x.goal === 'a');
  assert.equal(a.firstDone, 15);
  assert.deepEqual(a.changes, [{ at: 25, state: 'unknown' }, { at: 35, state: 'done' }]);
  assert.equal(a.end, 'done');
  assert.equal(g.allDone, null);
  const m = json('20990101-000001', 'goals', { name: 'mira' })[0];
  assert.equal(m.allDone, 30);
  assert.match(q('20990101-000001', 'goals', { name: 'mira' })[0], /2 of 2 goals done at the end; all done at 30s/);
});

test('runs: a session lists every run per agent in time order with outcome and reason', () => {
  const r = json('sess', 'runs');
  assert.deepEqual(r.map((x: any) => x.run + ' ' + x.agent), ['20990101-000001 kit', '20990101-000001 mira', '20990101-010001 kit']);
  assert.equal(r[0].how, 'stuck');
  assert.equal(r[0].reason, 'stuck: team: nothing to take');
  assert.equal(r[0].steps, 12);
  assert.equal(r[1].how, 'complete');
  assert.equal(r[2].how, 'stopped');
  assert.match(r[2].reason, /SIGTERM/);
  assert.equal(json('sess', 'runs', { name: 'mira' }).length, 1);
});

test('failures over a session sums all its runs', () => {
  const f = json('sess', 'failures');
  assert.deepEqual([f.failed, f.total], [4, 8]);
});

test('timeline: spans in the window, one line each', () => {
  const l = json('20990101-000001', 'timeline', { name: 'kit', from: 9, to: 21 });
  assert.deepEqual(l.map((x: any) => [x.at, x.kind, x.name, x.ok]), [[10, 'tool', 'look_at', 'FAIL'], [15, 'evaluate', 'evaluate', ''], [20, 'tool', 'look_at', 'FAIL']]);
  assert.match(q('20990101-000001', 'timeline', { name: 'kit', from: 9, to: 11 })[0], /10\.0s tool\s+look_at\s+FAIL\s+off screen/);
  assert.ok(q('20990101-000001', 'timeline', { from: 0, to: 60 }).every((s) => s.length <= 120));
});

test('errors are one line: unknown run, unknown subcommand, timeline without a window', () => {
  assert.throws(() => q('nope', 'runs'), /no run, trace file or play session called nope/);
  assert.throws(() => q('sess', 'bogus'), /unknown subcommand/);
  assert.throws(() => q('sess', 'timeline'), /usage: swarm trace/);
  assert.throws(() => resolveRuns('20990101-000001', 'ghost', opts), /no trace files/);
});

test('goals: a verdict that came from a teammate\'s word reads done (told by NAME) at the end; an own verdict does not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tq-told-'));
  fs.mkdirSync(path.join(dir, '20990202-000001'));
  const span = (id: string, sec: number, attributes: object) => JSON.stringify({ traceId: 't', spanId: id, parentSpanId: null, name: 'evaluate', kind: 'INTERNAL', startTimeUnixNano: String(sec) + '000000000', endTimeUnixNano: String(sec) + '000000000', status: { code: 'UNSET' }, attributes, resource: {} });
  fs.writeFileSync(path.join(dir, '20990202-000001', 'juno.jsonl'), [
    span('a', 1900000005, { 'swarm.goals_done': 0, 'swarm.goals_total': 2, 'swarm.verdict.boiler': 'unknown', 'swarm.verdict.wood': 'unknown' }),
    span('b', 1900000015, { 'swarm.goals_done': 2, 'swarm.goals_total': 2, 'swarm.verdict.boiler': 'done', 'swarm.verdict_source.boiler': 'told', 'swarm.told_by.boiler': 'pax', 'swarm.told_age_s.boiler': 30, 'swarm.verdict.wood': 'done' }),
  ].join('\n') + '\n');
  const o = { tracesDir: dir, playDir: dir };
  const text = traceQuery('20990202-000001', 'goals', o);
  assert.match(text.find((l) => l.includes('boiler'))!, /end done \(told by pax\)/);
  assert.doesNotMatch(text.find((l) => l.includes('wood'))!, /told/);
  const j = JSON.parse(traceQuery('20990202-000001', 'goals', { ...o, json: true })[0]!)[0];
  assert.equal(j.goals.find((x: any) => x.goal === 'boiler').toldBy, 'pax');
  assert.equal(j.goals.find((x: any) => x.goal === 'wood').toldBy, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});
