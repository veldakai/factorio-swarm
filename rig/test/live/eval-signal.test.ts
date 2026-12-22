// SIGINT during a running suite closes the slot: the runner exits 130 and leaves no slot lock, server or client of its own.
// Needs slot ev1 (swarm eval run starts and stops it). Run: FSWARM_LIVE=1 node --test rig/test/live/eval-signal.test.ts
import '../../src/live-guard.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, RUNTIME } from '../../src/paths.ts';

const mine = (): number => spawnSync('ps', ['-axo', 'command'], { encoding: 'utf8', timeout: 10_000 }).stdout.split('\n').filter((l) => /factorio/.test(l) && /(\bev1\b|\be11\b)/.test(l)).length;

test('SIGINT in a running suite leaves nothing of its own: exit 130, no slot lock, no ev1 server or e11 client', { timeout: 120_000 }, async () => {
  const c = spawn(process.execPath, ['rig/src/cli.ts', 'eval', 'run', '--level', 'action', '--slot', 'ev1'], { cwd: ROOT, stdio: 'ignore' });
  const exit = new Promise<number | null>((r) => c.on('exit', (s) => r(s)));
  const lock = path.join(RUNTIME, 'eval/slots/ev1.lock');
  const t0 = Date.now();
  while (!fs.existsSync(lock) && Date.now() - t0 < 30_000) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 8000)); // the slot is being started
  assert.ok(mine() > 0 || fs.existsSync(lock), 'the suite had started its slot');
  c.kill('SIGINT');
  const status = await Promise.race([exit, new Promise<string>((r) => setTimeout(() => r('hung'), 60_000))]);
  assert.equal(status, 130);
  assert.equal(fs.existsSync(lock), false, 'slot lock released');
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(mine(), 0, 'no ev1 server or e11 client left');
});
