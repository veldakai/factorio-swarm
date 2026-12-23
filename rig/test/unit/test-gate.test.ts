// The gate of npm test, with fake commands in place of the test run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { needsSlot, slotCount } from '../../src/test-gate.ts';

const GATE = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/test-gate.ts')).href;

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-gate-'));
  const started: ChildProcess[] = [];
  /** A gate process running the fake command (node -e code) with 2 slots. */
  const gate = (name: string, code: string) => {
    const script = `import { runGated } from ${JSON.stringify(GATE)};
await runGated(process.execPath, ['-e', ${JSON.stringify(code)}], { dir: ${JSON.stringify(path.join(tmp, 'gate'))}, slots: 2, who: ${JSON.stringify(name)}, pollMs: 20, reportMs: 200 });`;
    const p = spawn(process.execPath, ['--input-type=module', '-e', script]);
    started.push(p);
    const r = { p, out: '', err: '', done: new Promise<{ code: number | null; signal: string | null }>((res) => p.on('close', (code, signal) => res({ code, signal }))) };
    p.stdout!.on('data', (d) => { r.out += d; });
    p.stderr!.on('data', (d) => { r.err += d; });
    return r;
  };
  /** A fake run that says it started and ends when the file appears. */
  const until = (file: string) => `console.log('running', process.pid); setInterval(() => { if (require('fs').existsSync(${JSON.stringify(path.join(tmp, file))})) process.exit(0); }, 20)`;
  const end = (file: string) => fs.writeFileSync(path.join(tmp, file), '');
  const cleanup = () => { for (const p of started) p.kill('SIGKILL'); for (const f of ['a', 'b', 'c']) end(f); setTimeout(() => fs.rmSync(tmp, { recursive: true, force: true }), 100); };
  return { gate, until, end, cleanup };
}

async function waitFor(what: () => boolean, label: string): Promise<void> {
  const end = Date.now() + 15_000;
  while (!what()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('two run at once, the third waits its turn and says why', { timeout: 30_000 }, async () => {
  const s = setup();
  try {
    const a = s.gate('tree-a', s.until('a')), b = s.gate('tree-b', s.until('b'));
    await waitFor(() => a.out.includes('running') && b.out.includes('running'), 'both running');
    const c = s.gate('tree-c', s.until('c'));
    await waitFor(() => c.err.split('waiting').length > 2, 'repeated waiting lines');
    assert.match(c.err, /place 1 in the queue; 2 slot\(s\), held by tree-[ab] \(pid \d+, 0 min\), tree-[ab]/);
    assert.equal(c.out, '');
    s.end('a');
    await waitFor(() => c.out.includes('running'), 'the third running');
    s.end('b'); s.end('c');
    for (const r of [a, b, c]) assert.deepEqual(await r.done, { code: 0, signal: null });
  } finally { s.cleanup(); }
});

test('the slot of a killed run is taken over', { timeout: 30_000 }, async () => {
  const s = setup();
  try {
    const a = s.gate('tree-a', s.until('a')), b = s.gate('tree-b', s.until('b'));
    await waitFor(() => a.out.includes('running') && b.out.includes('running'), 'both running');
    const c = s.gate('tree-c', s.until('c'));
    await waitFor(() => c.err.includes('waiting'), 'the third waiting');
    a.p.kill('SIGKILL');
    await waitFor(() => c.out.includes('running'), 'the third running');
    s.end('a'); s.end('b'); s.end('c');
    assert.equal((await c.done).code, 0);
  } finally { s.cleanup(); }
});

test('output and exit code pass through', { timeout: 30_000 }, async () => {
  const s = setup();
  try {
    const a = s.gate('tree-a', `console.log('out'); console.error('err'); process.exitCode = 3`);
    assert.deepEqual(await a.done, { code: 3, signal: null });
    assert.equal(a.out, 'out\n');
    assert.equal(a.err, 'err\n');
  } finally { s.cleanup(); }
});

test('a signal reaches the run, ends the gate the same way and frees the slot', { timeout: 30_000 }, async () => {
  const s = setup();
  try {
    const a = s.gate('tree-a', s.until('a'));
    await waitFor(() => /running \d+\n/.test(a.out), 'running');
    const run = Number(a.out.split(' ')[1]);
    a.p.kill('SIGTERM');
    assert.deepEqual(await a.done, { code: null, signal: 'SIGTERM' });
    assert.throws(() => process.kill(run, 0), 'the run is gone');
    const b = s.gate('tree-b', s.until('b')), c = s.gate('tree-c', s.until('c'));
    await waitFor(() => b.out.includes('running') && c.out.includes('running'), 'both slots free');
  } finally { s.cleanup(); }
});

test('which runs need a slot, and the number of slots', () => {
  assert.equal(needsSlot([]), true);
  assert.equal(needsSlot(['--test-reporter=dot']), true);
  assert.equal(needsSlot(['1', '2', '3', '4', '5']), false);
  assert.equal(needsSlot(['1', '2', '3', '4', '5', '6']), true);
  assert.equal(needsSlot([os.tmpdir()]), true);
  assert.equal(needsSlot(['rig/test/unit/*.test.ts']), true);
  assert.deepEqual([undefined, '0', '3', '', 'x'].map((v) => slotCount(v ?? 'unset')), [2, 0, 3, 2, 2]);
});
