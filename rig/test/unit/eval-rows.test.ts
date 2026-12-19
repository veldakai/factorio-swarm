// Evaluation result lines become eval_episode rows; only episode lines do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABLES, evalRows } from '../../../obs/rows.ts';
import { upsertSql } from '../../../obs/sqlgen.ts';

const ep = { kind: 'episode', id: 's:act-x', suite: 's', level: 'action', case: 'act-x', version: 2, hash: 'sha256:ab', seed: 4101, slot: 'ev1', verdict: 'fail', pass: false,
  reason: "it's bad", ticks: 40, wallMs: 1800, modelCalls: 0, costUsd: 0, attempts: 3, passes: 0, commit: 'abc1234', dirty: true, startedAt: '2026-12-19T16:00:00.000Z', checks: [] };

test('episode lines map to rows; suite, malformed and blank lines are skipped', () => {
  const rows = evalRows([JSON.stringify({ kind: 'suite', id: 's' }), JSON.stringify(ep), 'not json', '', JSON.stringify({ ...ep, id: 's:act-y', case: 'act-y', pass: true, verdict: 'pass', reason: '' })].join('\n'));
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].case_id, rows[0].case_version, rows[0].seed, rows[0].wall_ms, rows[0].git_commit, rows[0].pass], ['act-x', 2, 4101, 1800, 'abc1234', false]);
  assert.equal(rows[1].reason, null);
});

test('every column of the table is filled by the row mapper, and the SQL escapes the reason', () => {
  const [row] = evalRows(JSON.stringify(ep));
  assert.deepEqual(Object.keys(row).sort(), [...TABLES.eval_episode.cols].sort());
  assert.ok(upsertSql(TABLES.eval_episode, [row]).includes("'it''s bad'"));
});
