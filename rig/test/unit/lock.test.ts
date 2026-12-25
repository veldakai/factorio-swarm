// The cross-process lock: exclusion, timeout, release, and takeover from a dead owner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { QUICK_RETRY_MS, takeLock } from '../../src/lock.ts';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-lock-')), 'x.lock');

test('a held lock excludes a second taker until released', async () => {
  const dir = tmp();
  const release = await takeLock(dir);
  fs.writeFileSync(dir + '/pid', '1'); // another live process (init) holds it
  await assert.rejects(takeLock(dir, { timeoutMs: 400, what: 'thing' }), /thing is locked by pid 1/);
  fs.writeFileSync(dir + '/pid', String(process.pid));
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

test('retryMs: a waiter has the lock a moment after it is free; without it, at its next look after 300 ms', async () => {
  const dir = tmp(), waited = async (o: object) => {
    fs.mkdirSync(dir);
    fs.writeFileSync(dir + '/pid', '1');
    let free = 0;
    setTimeout(() => { free = Date.now(); fs.rmSync(dir, { recursive: true }); }, 320);
    const release = await takeLock(dir, { timeoutMs: 5000, ...o }), ms = Date.now() - free;
    release();
    return ms;
  };
  const quick = await waited({ retryMs: QUICK_RETRY_MS }), usual = await waited({});
  assert.ok(quick < usual && quick < 200, `${quick} ms, ${usual} ms`);
});

test('a lock from before the machine started is taken over, also when its pid is that of a live process now; one from after the start is not', async () => {
  const dir = tmp(), boot = Date.now() / 1000 - os.uptime();
  fs.mkdirSync(dir);
  fs.writeFileSync(dir + '/pid', '1'); // alive
  fs.utimesSync(dir, boot + 5, boot + 5);
  await assert.rejects(takeLock(dir, { timeoutMs: 50 }), /locked by pid 1/);
  fs.utimesSync(dir, boot - 60, boot - 60);
  (await takeLock(dir, { timeoutMs: 50 }))();
});

test('a lock from before the machine started that has this process\'s own pid is taken anew, and its release removes it', async () => {
  const dir = tmp(), boot = Date.now() / 1000 - os.uptime();
  fs.mkdirSync(dir);
  fs.writeFileSync(dir + '/pid', String(process.pid));
  fs.utimesSync(dir, boot - 60, boot - 60);
  (await takeLock(dir, { timeoutMs: 400 }))();
  assert.equal(fs.existsSync(dir), false);
});

test('release leaves a lock that another process has taken over meanwhile', async () => {
  const dir = tmp();
  const release = await takeLock(dir);
  fs.writeFileSync(dir + '/pid', '1'); // the new holder
  release();
  assert.equal(fs.readFileSync(dir + '/pid', 'utf8'), '1');
});

test('a lock whose owner died is taken over', async () => {
  const dir = tmp();
  fs.mkdirSync(dir);
  fs.writeFileSync(dir + '/pid', '2147483646'); // no such process
  const release = await takeLock(dir, { timeoutMs: 1000 });
  assert.equal(fs.readFileSync(dir + '/pid', 'utf8'), String(process.pid));
  release();
});
