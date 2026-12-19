// The cross-process lock: exclusion, timeout, release, and takeover from a dead owner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeLock } from '../../src/lock.ts';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-lock-')), 'x.lock');

test('a held lock excludes a second taker until released', async () => {
  const dir = tmp();
  const release = await takeLock(dir);
  fs.writeFileSync(dir + '/pid', '1'); // another live process (init) holds it
  await assert.rejects(takeLock(dir, { timeoutMs: 400, what: 'thing' }), /thing is locked by pid 1/);
  release();
  assert.equal(fs.existsSync(dir), false);
  const again = await takeLock(dir, { timeoutMs: 400 });
  again();
  again(); // releasing twice is harmless
});

test('the process that holds a lock may take it again', async () => {
  const dir = tmp();
  const release = await takeLock(dir);
  const again = await takeLock(dir, { timeoutMs: 400 });
  again();
  assert.ok(fs.existsSync(dir));
  release();
});

test('a lock whose owner died is taken over', async () => {
  const dir = tmp();
  fs.mkdirSync(dir);
  fs.writeFileSync(dir + '/pid', '2147483646'); // no such process
  const release = await takeLock(dir, { timeoutMs: 1000 });
  assert.equal(fs.readFileSync(dir + '/pid', 'utf8'), String(process.pid));
  release();
});
