// Unit tests for the pure parts of swarm obs and the OTLP emitter. Nothing here needs podman.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseObsArgs, migrationFiles, pendingMigrations, migrationScript, checksum, envText, parseEnv, newSecrets, podCreateArgs, PORTS } from '../../src/obs.ts';
import { spanPayload, metricPayload, logPayload, attrList, newTraceId } from '../../../obs/otlp.ts';

test('parseObsArgs accepts the four commands', () => {
  for (const c of ['up', 'down', 'status']) assert.deepEqual(parseObsArgs(c, []), { cmd: c });
  assert.deepEqual(parseObsArgs('reset', ['--yes']), { cmd: 'reset' });
});

test('reset refuses without --yes, and unknown input fails', () => {
  assert.throws(() => parseObsArgs('reset', []), /--yes/);
  assert.throws(() => parseObsArgs('reset', ['--force']), /--yes/);
  assert.throws(() => parseObsArgs('up', ['x']), /no arguments/);
  assert.throws(() => parseObsArgs(undefined, []), /usage/);
  assert.throws(() => parseObsArgs('wipe', []), /usage/);
});

test('migrationFiles keeps NNNN_name.sql in order and ignores the rest', () => {
  assert.deepEqual(migrationFiles(['0002_b.sql', 'README.md', '0001_a.sql', '1_x.sql', '0003_c.sql.bak']), ['0001_a.sql', '0002_b.sql']);
});

test('pendingMigrations skips applied ones', () => {
  assert.deepEqual(pendingMigrations(['0001_a.sql', '0002_b.sql'], ['0001_a.sql']), ['0002_b.sql']);
  assert.deepEqual(pendingMigrations(['0001_a.sql'], ['0001_a.sql']), []);
});

test('migrationScript records the migration after its SQL', () => {
  const s = migrationScript('0001_a.sql', 'SELECT 1;');
  assert.ok(s.startsWith('SELECT 1;'));
  assert.ok(s.includes(`VALUES ('0001_a.sql', '${checksum('SELECT 1;')}')`));
  assert.notEqual(checksum('a'), checksum('b'));
});

test('secrets are generated, differ, and round-trip through the env file', () => {
  const a = newSecrets();
  assert.notEqual(a.grafanaPassword, a.pgPassword);
  assert.notEqual(newSecrets().pgPassword, a.pgPassword);
  const e = parseEnv(envText(a));
  assert.equal(e.GF_SECURITY_ADMIN_PASSWORD, a.grafanaPassword);
  assert.equal(e.POSTGRES_PASSWORD, a.pgPassword);
  assert.equal(e.SWARM_PG_PASSWORD, a.pgPassword);
});

test('every published port is on 127.0.0.1 and avoids the status dashboard and game ports', () => {
  const args = podCreateArgs();
  const published = args.filter((_, i) => args[i - 1] === '-p');
  assert.equal(published.length, Object.keys(PORTS).length);
  for (const p of published) assert.ok(p.startsWith('127.0.0.1:'), p);
  for (const [h] of Object.values(PORTS)) assert.ok(![8787, 34297, 34298, 27115, 27116].includes(h), String(h));
});

test('OTLP payloads have the shapes the collector expects', () => {
  const r = { service: 't', attrs: { a: 1 } };
  const sp = spanPayload(r, { name: 's', startMs: 1000, endMs: 2000, traceId: newTraceId() }).resourceSpans[0].scopeSpans[0].spans[0];
  assert.equal(sp.traceId.length, 32);
  assert.equal(sp.spanId.length, 16);
  assert.equal(sp.startTimeUnixNano, '1000000000');
  assert.equal(sp.endTimeUnixNano, '2000000000');
  const m = metricPayload(r, { name: 'x', value: 2.5, kind: 'sum' }).resourceMetrics[0].scopeMetrics[0].metrics[0] as { sum: { isMonotonic: boolean } };
  assert.equal(m.sum.isMonotonic, true);
  const l = logPayload(r, { body: 'hi', traceId: 'ab' }).resourceLogs[0].scopeLogs[0].logRecords[0];
  assert.equal(l.body.stringValue, 'hi');
  assert.equal(l.traceId, 'ab');
});

test('attrList types values', () => {
  assert.deepEqual(attrList({ s: 'x', i: 3, d: 1.5, b: true }).map((a) => Object.keys(a.value)[0]), ['stringValue', 'intValue', 'doubleValue', 'boolValue']);
});
