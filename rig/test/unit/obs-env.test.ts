// Unit tests for the environment rows and gauges (pure parts; no podman, no game).
import test from 'node:test';
import assert from 'node:assert/strict';
import { envRows, envMetrics } from '../../../obs/env.ts';
import { TABLES } from '../../../obs/rows.ts';
import { upsertSql } from '../../../obs/sqlgen.ts';

const servers = [{ name: 's1', port: 34197, rconPort: 27015, pid: 10, running: true }, { name: 's2', port: 34198, rconPort: 27016, running: false }];
const clients = [{ agent: 'a1', connect: '127.0.0.1:34197', pid: 11, running: true, bridge: true }, { agent: 'a2', connect: '127.0.0.1:34197', running: true, bridge: false }];

test('envRows: one row per server and client with the time it was seen', () => {
  const rows = envRows(servers, clients, '2026-01-01T00:00:00.000Z');
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => [r.kind, r.name, r.running, r.bridge]), [['server', 's1', true, null], ['server', 's2', false, null], ['client', 'a1', true, true], ['client', 'a2', true, false]]);
  assert.ok(rows.every((r) => r.last_seen === '2026-01-01T00:00:00.000Z'));
  assert.equal(rows[1].pid, null);
  for (const r of rows) for (const k of TABLES.env_status.cols) assert.ok(k in r, k);
});

test('envMetrics: counts per kind, a bridge gauge per client; counts are sent when zero', () => {
  const by = Object.fromEntries(envMetrics(envRows(servers, clients, 'x')).map((m) => [m.name, m.points]));
  assert.deepEqual(by['swarm.env.running'].map((p) => [p.attrs?.kind, p.value]), [['server', 1], ['client', 2]]);
  assert.deepEqual(by['swarm.env.known'].map((p) => p.value), [2, 2]);
  assert.deepEqual(by['swarm.env.bridge_up'].map((p) => [p.attrs?.agent, p.value]), [['a1', 1], ['a2', 0]]);
  const none = Object.fromEntries(envMetrics([]).map((m) => [m.name, m.points]));
  assert.deepEqual(none['swarm.env.running'].map((p) => p.value), [0, 0]);
  assert.deepEqual(none['swarm.env.bridge_up'], []);
});

test('env_status upsert keys on kind and name', () => {
  assert.deepEqual(TABLES.env_status.key, ['kind', 'name']);
  assert.match(upsertSql(TABLES.env_status, envRows(servers, [], 't')), /ON CONFLICT \("kind", "name"\)/);
});
