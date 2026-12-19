// Unit tests for the loader's pure parts: SQL generation and escaping, upsert keys, commit-to-item matching, trace rows, metric and feed payloads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lit, upsertSql, pruneSql, dedupe } from '../../../obs/sqlgen.ts';
import { TABLES, parseGitLog, commitItem, commitRows, traceRows, parseSpans, logRows, matrixRows, sessionRows } from '../../../obs/rows.ts';
import { devMetrics, feedEvents, unsent, histogram, finishedPhaseSeconds } from '../../../obs/events.ts';
import { metricsPayload, logPayload } from '../../../obs/otlp.ts';
import { parseObsArgs } from '../../src/obs.ts';
import { makeRun } from '../../src/usage.ts';
import type { Line } from '../../src/work.ts';

test('lit escapes quotes, drops NUL, keeps backslashes and handles null, numbers, arrays', () => {
  assert.equal(lit("it's"), "'it''s'");
  assert.equal(lit("a\\b'; DROP TABLE x; --"), "'a\\b''; DROP TABLE x; --'");
  assert.equal(lit('a\0b'), "'ab'");
  assert.equal(lit(null), 'NULL');
  assert.equal(lit(undefined), 'NULL');
  assert.equal(lit(NaN), 'NULL');
  assert.equal(lit(1.5), '1.5');
  assert.equal(lit(true), 'true');
  assert.equal(lit(["a'b", 'c']), "ARRAY['a''b','c']::text[]");
  assert.equal(lit([]), "'{}'::text[]");
});

test('upsertSql uses the natural key, skips unchanged rows and quotes the table name', () => {
  const sql = upsertSql(TABLES.commit, [{ hash: 'h', committed_at: '2026-01-01T00:00:00Z', author: 'a', subject: "it's", files_changed: 1, insertions: 2, deletions: 3, item: null }]);
  assert.match(sql, /INSERT INTO swarm\."commit" AS t/);
  assert.match(sql, /ON CONFLICT \("hash"\) DO UPDATE SET/);
  assert.match(sql, /IS DISTINCT FROM/);
  assert.ok(sql.includes("'it''s'"));
  assert.equal(upsertSql(TABLES.commit, []), '');
});

test('natural keys of the tables', () => {
  assert.deepEqual(TABLES.phase_event.key, ['item', 'occurred_at', 'phase']);
  assert.deepEqual(TABLES.run_usage.key, ['run_id', 'item', 'model']);
  assert.deepEqual(TABLES.goal_result.key, ['trace_id', 'goal_id']);
  for (const t of Object.values(TABLES)) for (const k of t.key) assert.ok(t.cols.includes(k), `${t.table}.${k}`);
});

test('a table of only key columns does nothing on conflict; duplicate keys keep the last row', () => {
  assert.match(upsertSql(TABLES.loader_sent, [{ kind: 'a', key: 'b' }]), /DO NOTHING/);
  assert.deepEqual(dedupe(TABLES.item, [{ id: 'x', title: '1' }, { id: 'x', title: '2' }]).map((r) => r.title), ['2']);
});

test('pruneSql deletes only inside the loaded scopes', () => {
  const sql = pruneSql(TABLES.run_usage, 'run_id', [{ run_id: 'r1', item: '', model: 'm' }, { run_id: 'r1', item: 'x', model: 'm' }]);
  assert.match(sql, /"run_id" IN \('r1'\)/);
  assert.match(sql, /NOT IN \(\('r1', '', 'm'\), \('r1', 'x', 'm'\)\)/);
  assert.equal(pruneSql(TABLES.run_usage, 'run_id', []), '');
});

const H1 = 'a'.repeat(40), H2 = 'b'.repeat(40);
test('parseGitLog reads commits, numstat totals and binary files', () => {
  const text = `\x1e${H1}\x1f2026-12-19T16:47:35+01:00\x1fveldakai\x1fSubject with | pipe\n\n12\t3\tf.ts\n-\t-\timg.png\n\x1e${H2}\x1f2026-12-19T10:00:00+01:00\x1fx\x1fEmpty\n`;
  const c = parseGitLog(text);
  assert.equal(c.length, 2);
  assert.deepEqual([c[0].files, c[0].insertions, c[0].deletions, c[0].subject], [2, 12, 3, 'Subject with | pipe']);
  assert.deepEqual([c[1].files, c[1].insertions], [0, 0]);
});

test('commitItem: work log hash first, then the longest item id in the subject, else null', () => {
  const phases = [{ at: '2026-12-19T10:00:00Z', item: 'obs-stack', phase: 'committed' as const, commit: 'aaaaaaa' }];
  const ids = ['obs', 'obs-stack', 'registry', 'looks'];
  assert.equal(commitItem({ hash: H1, subject: 'whatever' }, phases, ids), 'obs-stack');
  assert.equal(commitItem({ hash: H2, subject: 'Add registry loader' }, phases, ids), 'registry');
  assert.equal(commitItem({ hash: H2, subject: 'obs-stack: fix' }, [], ids), 'obs-stack');
  assert.equal(commitItem({ hash: H2, subject: 'Cost measured from transcripts' }, [], ids), null);
  assert.equal(commitItem({ hash: H2, subject: 'prelooks thing' }, [], ids), null);
  assert.equal(commitItem({ hash: H2, subject: 'x' }, [{ ...phases[0], commit: 'aaaaaa' }], ids), null, 'a hash shorter than 7 never matches');
});

test('commitRows carries the matched item', () => {
  const rows = commitRows([{ hash: H1, at: '2026-12-19T10:00:00Z', author: 'a', subject: 'registry: x', files: 1, insertions: 2, deletions: 3 }], [], ['registry']);
  assert.equal(rows[0].item, 'registry');
  assert.equal(rows[0].files_changed, 1);
});

test('matrix and log rows', () => {
  const m = matrixRows({ project: 'p', updated: '', states: [], stages: [{ id: 's', title: 'S', goal: 'g' }], tracks: [{ id: 't', title: 'T' }], cells: [{ track: 't', stage: 's', items: [{ id: 'i', title: "It's", state: 'doing', note: 'n' }] }] });
  assert.deepEqual([m.stage.length, m.item[0].note, m.item[0].changed, m.item[0].track], [1, 'n', null, 't']);
  const lines: Line[] = [{ at: '2026-12-19T10:00:00Z', item: 'i', phase: 'build', note: "it's" }, { at: '2026-12-19T10:01:00Z', item: 'i', role: 'builder', tokens: 1000000, model: 'sonnet' }];
  const r = logRows(lines);
  assert.equal(r.phase_event.length, 1);
  assert.equal(r.spend_line[0].est_cost_usd, 3);
});

const span = (o: Record<string, unknown>) => JSON.stringify({ kind: 'INTERNAL', status: { code: 'OK' }, resource: { 'swarm.run': 'r1', 'swarm.agent': 'a1' }, attributes: {}, ...o });
const TRACE = [
  span({ traceId: 't1', spanId: 'tool1', parentSpanId: 's1', name: 'tool walk_to', startTimeUnixNano: '1000000000', endTimeUnixNano: '1500000000', attributes: { 'gen_ai.tool.name': 'walk_to', 'swarm.tool.ok': false, 'swarm.tool.reason': 'out of reach' } }),
  span({ traceId: 't1', spanId: 'chat1', parentSpanId: 's1', name: 'chat claude-x', startTimeUnixNano: '0', endTimeUnixNano: '900000000', attributes: { 'gen_ai.request.model': 'claude-x', 'gen_ai.usage.input_tokens': 5, 'gen_ai.usage.output_tokens': 7, 'gen_ai.usage.cache_read.input_tokens': 11, 'gen_ai.usage.cache_creation.input_tokens': 13, 'swarm.cost_usd': 0.01, 'swarm.stop_reason': 'tool_use', 'swarm.rung': 'large' } }),
  span({ traceId: 't1', spanId: 's1', parentSpanId: 'task1', name: 'step 1', startTimeUnixNano: '0', endTimeUnixNano: '2000000000', attributes: { 'swarm.step': 1 } }),
  span({ traceId: 't1', spanId: 'task1', parentSpanId: null, name: 'task', startTimeUnixNano: '0', endTimeUnixNano: '3000000000', attributes: { 'swarm.agent': 'a1', 'swarm.goal': "get wood", 'swarm.outcome': 'done', 'swarm.steps': 1, 'swarm.cost_usd': 0.01, 'swarm.playbooks': ['p@1#abc'], 'swarm.goal.g1': 'done: all 2 done' } }),
  '{ half written',
].join('\n');

test('traceRows reads the run, steps, model calls, tool calls and goal results', () => {
  const r = traceRows(parseSpans(TRACE));
  assert.equal(parseSpans(TRACE).length, 4);
  assert.deepEqual([r.agent_run[0].run, r.agent_run[0].agent, r.agent_run[0].outcome, r.agent_run[0].steps, r.agent_run[0].goal, r.agent_run[0].playbooks], ['r1', 'a1', 'done', 1, 'get wood', ['p@1#abc']]);
  assert.deepEqual([r.tool_call[0].tool, r.tool_call[0].ok, r.tool_call[0].reason, r.tool_call[0].duration_ms, r.tool_call[0].step_span], ['walk_to', false, 'out of reach', 500, 's1']);
  assert.deepEqual([r.model_call[0].model, r.model_call[0].input, r.model_call[0].cache_write, r.model_call[0].stop_reason, r.model_call[0].rung], ['claude-x', 5, 13, 'tool_use', 'large']);
  assert.deepEqual([r.agent_step[0].step, r.agent_step[0].duration_ms], [1, 2000]);
  assert.deepEqual([r.goal_result[0].goal_id, r.goal_result[0].status, r.goal_result[0].reason], ['g1', 'done', 'all 2 done']);
});

test('sessionRows: ids and numbers only, usage per run and item, lead is a run of role lead', () => {
  const line = (id: string, t: string) => JSON.stringify({ type: 'assistant', timestamp: t, message: { id, model: 'claude-sonnet-5-5', usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 }, content: [{ type: 'text', text: 'SECRET TEXT' }] } });
  const lead = makeRun('s1', 'lead', line('m1', '2026-12-19T10:00:00Z'));
  const agent = makeRun('abcdef1234567890', 'agent', line('m2', '2026-12-19T10:05:00Z'), 'rig-engineer');
  const r = sessionRows({ dir: '', id: 's1', runs: [lead, agent] }, [{ at: '2026-12-19T10:04:00Z', item: 'x', phase: 'build', run: 'abcdef12' }]);
  assert.equal(r.run.length, 2);
  assert.deepEqual([r.run[0].role, r.run[1].role, r.run[1].agent_type], ['lead', 'builder', 'rig-engineer']);
  assert.deepEqual(r.run_usage.map((u) => [u.run_id, u.item]), [['s1', ''], ['abcdef1234567890', 'x']]);
  assert.equal(r.run_usage[0].cache_write, 40);
  assert.ok(!JSON.stringify(r).includes('SECRET'));
  assert.equal(r.session[0].ended_at, '2026-12-19T10:05:00.000Z');
});

test('histogram buckets are cumulative-per-bucket counts with a +Inf bucket', () => {
  const h = histogram([10, 30, 31, 5000], [30, 60]);
  assert.deepEqual(h.counts, [2, 1, 1]);
  assert.deepEqual([h.count, h.sum], [4, 5071]);
});

test('finishedPhaseSeconds counts only phases followed by another line of the same item', () => {
  const l: Line[] = [
    { at: '2026-12-19T10:00:00Z', item: 'a', phase: 'build' }, { at: '2026-12-19T10:02:00Z', item: 'a', phase: 'review' },
    { at: '2026-12-19T10:01:00Z', item: 'b', phase: 'build' },
  ];
  assert.deepEqual(finishedPhaseSeconds(l), { build: [120] });
});

test('devMetrics: labels are only role, model, kind, state, phase; sums are monotonic', () => {
  const ms = devMetrics({
    usage: [{ role: 'lead', model: 'm', input: 1, output: 2, cache_read: 3, cache_write: 4, cost_usd: 0.5 }, { role: 'lead', model: 'm', input: 1, output: 0, cache_read: 0, cache_write: 0, cost_usd: 0.25 }],
    itemStates: ['done', 'done', 'doing'], currentPhases: ['build', null], phaseSeconds: { build: [10] }, commits: 7,
  });
  const by = Object.fromEntries(ms.map((m) => [m.name, m]));
  assert.equal(by['swarm.dev.cost_usd'].points[0].value, 0.75);
  assert.equal(by['swarm.dev.tokens'].points.length, 4);
  assert.equal(by['swarm.dev.tokens'].points.find((p) => p.attrs?.kind === 'input')?.value, 2);
  assert.deepEqual(by['swarm.dev.items'].points.map((p) => [p.attrs?.state, p.value]), [['done', 2], ['doing', 1]]);
  assert.deepEqual(by['swarm.dev.items_in_phase'].points.map((p) => p.attrs?.phase), ['build', 'none']);
  assert.equal(by['swarm.dev.commits'].points[0].value, 7);
  const allowed = new Set(['role', 'model', 'kind', 'state', 'phase']);
  for (const m of ms) for (const p of m.points) for (const k of Object.keys(p.attrs ?? {})) assert.ok(allowed.has(k), k);
  const p = metricsPayload({ service: 's' }, ms).resourceMetrics[0].scopeMetrics[0].metrics;
  assert.equal((p[0] as { sum: { isMonotonic: boolean } }).sum.isMonotonic, true);
  assert.deepEqual((p[4] as { histogram: { dataPoints: { bucketCounts: string[] }[] } }).histogram.dataPoints[0].bucketCounts.length, 9);
});

test('feedEvents: one per phase and commit, ordered, sent once', () => {
  const ev = feedEvents(
    [{ item: 'x', phase: 'build', occurred_at: '2026-12-19T10:00:00Z', agent: 'a', model: 'm', note: 'line\nbreak' }],
    [{ hash: H1, committed_at: '2026-12-19T09:00:00Z', subject: 'S', item: 'x', insertions: 1, deletions: 2, files_changed: 3 }],
  );
  assert.deepEqual(ev.map((e) => e.kind), ['commit', 'phase']);
  assert.ok(ev[1].body.includes('x: build (a m) - line break'));
  assert.ok(ev[0].body.startsWith('commit aaaaaaa [x]: S'));
  assert.equal(unsent(ev, new Set([`commit\0${H1}`])).length, 1);
  assert.equal(unsent(ev, new Set()).length, 2);
  const lp = logPayload({ service: 's' }, { body: 'b', atMs: 1000, attrs: { kind: 'phase', item: 'x' } }).resourceLogs[0].scopeLogs[0].logRecords[0];
  assert.equal(lp.timeUnixNano, '1000000000');
});

test('parseObsArgs load', () => {
  assert.deepEqual(parseObsArgs('load', []), { cmd: 'load', watch: false });
  assert.deepEqual(parseObsArgs('load', ['--watch']), { cmd: 'load', watch: true });
  assert.throws(() => parseObsArgs('load', ['--x']), /usage/);
});
