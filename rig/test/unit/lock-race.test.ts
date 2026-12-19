// Taking over a dead owner's lock is atomic: many processes at once, the lock is never held by two.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { takeLock } from '../../src/lock.ts';

const lockTs = fileURLToPath(new URL('../../src/lock.ts', import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-race-'));

function contenders(dir: string, log: string, n: number): Promise<void[]> {
  return Promise.all(Array.from({ length: n }, () => new Promise<void>((resolve, reject) => {
    const code = `import fs from 'node:fs'; import { takeLock } from ${JSON.stringify(lockTs)};
      const release = await takeLock(${JSON.stringify(dir)}, { timeoutMs: 20000 });
      fs.appendFileSync(${JSON.stringify(log)}, 'in ' + process.pid + '\\n');
      await new Promise((r) => setTimeout(r, 150));
      fs.appendFileSync(${JSON.stringify(log)}, 'out ' + process.pid + '\\n');
      release();`;
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'inherit' });
    c.on('exit', (s) => (s === 0 ? resolve() : reject(new Error('contender exited ' + s))));
  })));
}

function assertExclusive(log: string, n: number): void {
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2 * n);
  lines.forEach((l, i) => assert.equal(l.startsWith(i % 2 ? 'out' : 'in'), true, 'enter and leave alternate: ' + lines.join(' | ')));
  for (let i = 0; i < lines.length; i += 2) assert.equal(lines[i].slice(3), lines[i + 1].slice(4), 'the one that entered leaves');
}

test('eight processes racing for a lock whose owner died take it one at a time', async () => {
  const d = tmp(), dir = path.join(d, 'x.lock'), log = path.join(d, 'log');
  fs.mkdirSync(dir);
  fs.writeFileSync(dir + '/pid', '2147483646');
  await contenders(dir, log, 8);
  assertExclusive(log, 8);
  assert.equal(fs.existsSync(dir), false);
});

test('a lock directory that never got a pid is taken over once it is older than 5 s, not before', async () => {
  const d = tmp(), dir = path.join(d, 'y.lock');
  fs.mkdirSync(dir);
  await assert.rejects(takeLock(dir, { timeoutMs: 600 }), /locked/);
  const old = new Date(Date.now() - 6000);
  fs.utimesSync(dir, old, old);
  const release = await takeLock(dir, { timeoutMs: 2000 });
  release();
});

test('a stuck takeover guard of a dead process does not block for ever', async () => {
  const d = tmp(), dir = path.join(d, 'z.lock');
  fs.mkdirSync(dir);
  fs.writeFileSync(dir + '/pid', '2147483646');
  fs.mkdirSync(dir + '.takeover');
  const old = new Date(Date.now() - 11_000);
  fs.utimesSync(dir + '.takeover', old, old);
  const release = await takeLock(dir, { timeoutMs: 3000 });
  release();
});
