// Unit tests for the loader's pure parts: SQL generation and escaping, upsert keys, commit-to-item matching, trace rows, metric and feed payloads.
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { lit, upsertSql, pruneSql, pruneAllSql, dedupe } from '../../../obs/sqlgen.ts';
import { TABLES, parseGitLog, commitItem, commitRows, traceRows, parseSpans, logRows, matrixRows, sessionRows, lineIds } from '../../../obs/rows.ts';
import { devMetrics, feedEvents, unsent, histogram, finishedPhaseSeconds, deliver } from '../../../obs/events.ts';
import { metricsPayload, logPayload } from '../../../obs/otlp.ts';
import { loadReport, parseObsArgs } from '../../src/obs.ts';
import { applyStatements, changeLine, errorLog, loadStatusSql, readSources, type LoadResult } from '../../../obs/loader.ts';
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
  assert.deepEqual(TABLES.phase_event.key, ['line_id']);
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
  assert.match(sql, /VALUES\s+\('r1', '', 'm'\),\s+\('r1', 'x', 'm'\);/);
  assert.match(sql, /d\."run_id" IN \('r1'\) AND NOT EXISTS/);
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

test('commitItem: work log hash first, then an Item trailer, then "id:" at the start of the subject, else null', () => {
  const phases = [{ at: '2026-12-19T10:00:00Z', item: 'obs-stack', phase: 'committed' as const, commit: 'aaaaaaa' }];
  const ids = ['obs', 'obs-stack', 'registry', 'looks', 'design', 'checks', 'tracing'];
  assert.equal(commitItem({ hash: H1, subject: 'whatever' }, phases, ids), 'obs-stack');
  assert.equal(commitItem({ hash: H2, subject: 'Add the thing', trailer: 'registry' }, phases, ids), 'registry');
  assert.equal(commitItem({ hash: H2, subject: 'Registry: add loader' }, [], ids), 'registry');
  assert.equal(commitItem({ hash: H2, subject: 'obs-stack: fix' }, [], ids), 'obs-stack');
  assert.equal(commitItem({ hash: H2, subject: 'obs: x' }, [], ids), 'obs');
  assert.equal(commitItem({ hash: H2, subject: 'Cost measured from transcripts' }, [], ids), null);
  assert.equal(commitItem({ hash: H2, subject: 'x' }, [{ ...phases[0], commit: 'aaaaaa' }], ids), null, 'a hash shorter than 7 never matches');
});

test('commitItem gives no false match on common words', () => {
  const ids = ['design', 'checks', 'looks', 'tracing', 'registry'];
  for (const s of ['Fix design doc typo', 'Add checks for the loader', 'Tweak looks of the table', 'tracing is slow', 'Update the registry docs', 'Registry loader: x', 'design-doc: typo']) {
    assert.equal(commitItem({ hash: H2, subject: s }, [], ids), null, s);
  }
  assert.equal(commitItem({ hash: H2, subject: 'design: tokens' }, [], ids), 'design');
  assert.equal(commitItem({ hash: H2, subject: 'x', trailer: 'nosuch' }, [], ids), null);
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

test('a running run: goal_result holds the latest evaluation only, one row per goal', () => {
  const ev = (id: string, end: string, attrs: Record<string, unknown>) => span({ traceId: 't2', spanId: id, parentSpanId: 'step1', name: 'evaluate', startTimeUnixNano: end, endTimeUnixNano: end, attributes: attrs });
  const text = [
    ev('e2', '5000000000', { 'swarm.goal.a': 'done: 1 of 1', 'swarm.goal.b': 'unknown: not looked at', 'swarm.goal.c': 'not_done: 0 of 2' }),
    ev('e1', '2000000000', { 'swarm.goal.a': 'unknown: not looked at', 'swarm.goal.b': 'unknown: not looked at', 'swarm.goal.c': 'unknown: not looked at' }),
    span({ traceId: 't2', spanId: 'step1', parentSpanId: 'root-not-written-yet', name: 'step 1', startTimeUnixNano: '0', endTimeUnixNano: '1000000000' }),
  ].join('\n');
  const r = traceRows(parseSpans(text));
  assert.equal(r.agent_run[0].status, 'running');
  const by = Object.fromEntries(r.goal_result.map((g) => [g.goal_id, g.status]));
  assert.deepEqual(by, { a: 'done', b: 'unknown', c: 'not_done' });
  assert.equal(r.goal_result.length, 3);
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
    [{ line_id: 'l1', item: 'x', phase: 'build', occurred_at: '2026-12-19T10:00:00Z', agent: 'a', model: 'm', note: 'line\nbreak' }],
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

test('escaping: trailing backslash, a line that starts with a backslash, dollar quoting and semicolons stay data', () => {
  assert.equal(lit('ends with \\'), "'ends with \\'");
  assert.equal(lit('first\n\\! echo pwned\n\\copy x to stdout'), "'first\n\\! echo pwned\n\\copy x to stdout'");
  assert.equal(lit('$$; DROP TABLE swarm.item; $$'), "'$$; DROP TABLE swarm.item; $$'");
  assert.equal(lit('$tag$ x $tag$'), "'$tag$ x $tag$'");
  assert.equal(lit("''"), "''''''");
  const sql = upsertSql(TABLES.item, [{ id: 'x', title: "\\' ; DROP TABLE x; --", track: 't', stage: 's', state: 'todo', note: null, changed: null }]);
  assert.ok(sql.includes("'\\'' ; DROP TABLE x; --'"));
});

test('pruneAllSql deletes by key and never on an empty read', () => {
  const sql = pruneAllSql(TABLES.commit, [{ hash: 'a' }, { hash: 'b' }]);
  assert.match(sql, /VALUES\s+\('a'\),\s+\('b'\);/);
  assert.match(sql, /DELETE FROM swarm\."commit" AS d WHERE NOT EXISTS .* k\."hash" = d\."hash"/);
  assert.equal(pruneAllSql(TABLES.commit, []), '');
});

test('two lines of one item and phase in the same millisecond keep separate ids; identical lines too', () => {
  const l: Line[] = [
    { at: '2026-12-19T10:00:00.000Z', item: 'a', phase: 'review', note: 'one' },
    { at: '2026-12-19T10:00:00.000Z', item: 'a', phase: 'review', note: 'two' },
    { at: '2026-12-19T10:00:00.000Z', item: 'a', phase: 'review', note: 'two' },
  ];
  const ids = lineIds(l);
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(lineIds(l), ids, 'stable');
  assert.equal(logRows(l).phase_event.length, 3);
  const ev = feedEvents(logRows(l).phase_event, []);
  assert.equal(new Set(ev.map((e) => e.key)).size, 3);
  assert.equal(ev[0].key, 'a|2026-12-19T10:00:00.000Z|review', 'the first keeps the plain key, so nothing already sent is sent again');
});

test('deliver marks each event right after its send; a crash in the mark loses nothing', async () => {
  const mk = (k: string) => ({ kind: 'phase' as const, key: k, item: 'x', atMs: 0, body: k });
  const events = [mk('1'), mk('2'), mk('3')];
  const log: string[] = [];
  const marked = new Set<string>();
  await assert.rejects(deliver(events, async (e) => { log.push('send ' + e.key); return true; }, (e) => { if (e.key === '2') throw new Error('crash'); log.push('mark ' + e.key); marked.add('phase\0' + e.key); }), /crash/);
  assert.deepEqual(log, ['send 1', 'mark 1', 'send 2'], 'one at a time, mark right after send');
  const again = unsent(events, marked);
  assert.deepEqual(again.map((e) => e.key), ['2', '3'], 'event 2 was sent but not marked: it goes again (twice at worst), event 3 is not lost');
});

test('deliver stops after repeated failed sends and marks nothing that failed', async () => {
  const events = ['1', '2', '3', '4', '5'].map((k) => ({ kind: 'commit' as const, key: k, item: '', atMs: 0, body: k }));
  const marked: string[] = [];
  const r = await deliver(events, async (e) => e.key === '1', (e) => void marked.push(e.key), 3);
  assert.deepEqual(r, { sent: 1, failed: 3 });
  assert.deepEqual(marked, ['1']);
});

test('parseGitLog reads the Item trailer', () => {
  const c = parseGitLog(`\x1e${H1}\x1f2026-12-19T16:47:35+01:00\x1fa\x1fSubject\x1fRegistry\n\n1\t0\tf\n`);
  assert.equal(c[0].trailer, 'registry');
  assert.equal(c[0].files, 1);
});

test('a trace whose root span is not written yet loads as a running agent_run', () => {
  const lines = TRACE.split('\n').filter((l) => !l.includes('"parentSpanId":null'));
  const r = traceRows(parseSpans(lines.join('\n')));
  assert.equal(r.agent_run.length, 1);
  assert.deepEqual([r.agent_run[0].status, r.agent_run[0].outcome, r.agent_run[0].ended_at, r.agent_run[0].steps, r.agent_run[0].cost_usd], ['running', null, null, 1, 0.01]);
  assert.equal(r.agent_run[0].run, 'r1');
  assert.equal(r.tool_call.length, 1);
  const full = traceRows(parseSpans(TRACE));
  assert.equal(full.agent_run[0].status, 'OK', 'once the root exists the same trace id is updated');
  assert.equal(full.agent_run[0].trace_id, r.agent_run[0].trace_id);
});

test('a prune of 20000 rows anti-joins a temp table and has no tuple list', () => {
  const rows = Array.from({ length: 20000 }, (_, i) => ({ trace_id: `t${i % 500}`, goal_id: `g${i}` }));
  for (const sql of [pruneSql(TABLES.goal_result, 'trace_id', rows), pruneAllSql(TABLES.goal_result, rows)]) {
    assert.doesNotMatch(sql, /NOT IN/);
    assert.match(sql, /NOT EXISTS \(SELECT 1 FROM "keep_goal_result"/);
    assert.ok(sql.includes("('t499', 'g19999')"));
  }
  assert.equal(pruneAllSql(TABLES.goal_result, []), '');
});

test('one failing table does not stop the others', () => {
  const exec = (sql: string) => (sql.includes('BAD') ? { ok: false, out: 'a|1|0\nERROR:  boom\nHINT: x' } : { ok: true, out: `INSERT 0 1\n${sql}|1|0` });
  assert.deepEqual(applyStatements([['a', 'a'], ['b', 'BAD'], ['c', 'c']], exec), { lines: ['a|1|0', 'c|1|0'], failed: { b: 'ERROR:  boom' } });
  const sql = loadStatusSql(['a', 'b', 'a'], { b: 'ERROR:  boom' });
  assert.equal(sql.split('\n').length, 2);
  assert.match(sql, /'a', now\(\)\) ON CONFLICT .* ok_at = now\(\), error = NULL/);
  assert.match(sql, /'b', now\(\), 'ERROR:  boom'/);
});

test('a repeated error is logged once, and once more when it is gone', () => {
  const lines: string[] = [];
  const report = errorLog((l) => lines.push(l));
  for (const e of [['x'], ['x'], ['x'], [], []]) report(e);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /load failed: x$/);
  assert.match(lines[1], /no longer failing: x$/);
});

test('a source that is missing leaves only its own tables unread, with the reason', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-load-'));
  const env = { FSWARM_MATRIX: path.join(dir, 'matrix.json'), FSWARM_WORKLOG: path.join(dir, 'log.jsonl'), FSWARM_TRANSCRIPTS: path.join(dir, 'gone'), FSWARM_TRACES: dir };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, env);
  fs.writeFileSync(env.FSWARM_MATRIX, JSON.stringify({ stages: [], tracks: [], cells: [] }));
  fs.writeFileSync(env.FSWARM_WORKLOG, '');

  const a = readSources();
  for (const n of ['session', 'run', 'run_usage']) {
    assert.match(a.unread[n], /ENOENT.*gone/);
    assert.equal(n in a.rows, false);
  }
  for (const n of ['item', 'phase_event', 'commit', 'agent_run'] as const) assert.ok(a.rows[n] && !(n in a.unread), n);
  const sql = loadStatusSql(['item', ...Object.keys(a.unread)], a.unread);
  for (const line of sql.split('\n').filter((l) => l.includes("'session'"))) assert.doesNotMatch(line, /ok_at/);

  fs.rmSync(env.FSWARM_WORKLOG); // the tables that need the work log are not read either; the others are
  const b = readSources();
  for (const n of ['phase_event', 'spend_line', 'commit', 'run']) assert.ok(n in b.unread, n);
  assert.ok(b.rows.item && b.rows.agent_run);
});

test('a failed pass keeps the active table errors', () => {
  const lines: string[] = [];
  const report = errorLog((l) => lines.push(l));
  report(['t: boom']);
  report(['psql gone'], true);
  report(['t: boom']);
  assert.equal(lines.filter((l) => l.endsWith('load failed: t: boom')).length, 1);
  assert.equal(lines.some((l) => l.endsWith('no longer failing: t: boom')), false);
  assert.match(lines.at(-1)!, /no longer failing: psql gone$/);
});

test('a changed pass is one line naming the tables; env_status alone is quiet', () => {
  const r = (tables: string[]): LoadResult => ({ counts: new Map(tables.map((n) => [n, { inserted: 1, updated: 0, deleted: 0 }])), rows: {}, metricsOk: true, logsSent: 0, logsFailed: 0, ms: 1, warnings: [], failed: {} });
  assert.equal(changeLine(r(['run', 'env_status', 'run_usage'])), 'changed: run, run_usage');
  assert.equal(changeLine(r(['env_status'])), null);
});

test('loadReport says stale over 10 minutes or without a loader, and failing', () => {
  const t = (ageS: number | null, error = '') => [{ name: 'commit', ageS, error }];
  const said = (tables: ReturnType<typeof t>, running = true, pass = '') => loadReport(tables, running, pass).join('\n');
  assert.match(said(t(600)), /data fresh/);
  assert.match(said(t(601)), /data STALE: commit/);
  assert.match(said(t(null)), /data STALE: commit/);
  assert.match(said(t(5), false), /data STALE: the loader is not running/);
  assert.match(said(t(5, 'ERROR: boom')), /loader FAILING: commit/);
  assert.match(said(t(5), true, 'git log failed'), /loader FAILING: git log failed/);
});
