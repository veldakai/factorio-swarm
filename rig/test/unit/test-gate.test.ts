// The gate of npm test, with fake commands in place of the test run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expired, HOLD_MS, needsSlot, slotCount, takeSlot } from '../../src/test-gate.ts';

const GATE = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/test-gate.ts')).href;

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-gate-'));
  const started: ChildProcess[] = [];
  /** A gate process running the fake command (node -e code) with 2 slots. */
  const gate = (name: string, code: string, opts: { runMs?: number; graceMs?: number } = {}) => {
    const script = `import { runGated } from ${JSON.stringify(GATE)};
await runGated(process.execPath, ['-e', ${JSON.stringify(code)}], { dir: ${JSON.stringify(path.join(tmp, 'gate'))}, slots: 2, who: ${JSON.stringify(name)}, pollMs: 20, reportMs: 200 }, ${JSON.stringify(opts)});`;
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
  return { tmp, gate, until, end, cleanup };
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

const gone = (pid: number): boolean => { try { process.kill(pid, 0); return false; } catch { return true; } };
/** A fake run with a child of its own that ignores SIGHUP and SIGTERM; prints both pids and never ends. */
const FAMILY = `const c = require('child_process').spawn(process.execPath, ['-e', "process.on('SIGHUP', () => {}); process.on('SIGTERM', () => {}); process.stdout.write('up'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
c.stdout.once('data', () => console.log('running', process.pid, c.pid)); setInterval(() => {}, 1000)`;
const family = async (r: { out: string }): Promise<number[]> => {
  await waitFor(() => /running \d+ \d+\n/.test(r.out), 'running');
  return r.out.trim().split(' ').slice(1).map(Number);
};

test('a wait for a slot ends with an error that names the holders', { timeout: 30_000 }, async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-gate-')), 'gate');
  const free = await takeSlot({ dir, slots: 1, who: 'tree-a' });
  try {
    await assert.rejects(takeSlot({ dir, slots: 1, pollMs: 20, maxWaitMs: 200, log: () => {} }), /no test slot after 0 min; 1 slot\(s\), held by tree-a \(pid \d+, 0 min\)/);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'queue')), []);
  } finally { free(); fs.rmSync(path.dirname(dir), { recursive: true, force: true }); }
});

test('a holder older than 30 minutes loses its slot, though its pid is alive', { timeout: 30_000 }, async () => {
  assert.equal(expired(0, HOLD_MS, HOLD_MS), false);
  assert.equal(expired(0, HOLD_MS, HOLD_MS + 1), true);
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-gate-')), 'gate');
  try {
    fs.mkdirSync(path.join(dir, 'holders'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'holders', String(process.ppid)), JSON.stringify({ who: 'hung', since: Date.now() - HOLD_MS - 1000 }));
    (await takeSlot({ dir, slots: 1, pollMs: 20, maxWaitMs: 2000, log: () => {} }))();
    assert.deepEqual(fs.readdirSync(path.join(dir, 'holders')), []);
  } finally { fs.rmSync(path.dirname(dir), { recursive: true, force: true }); }
});

test('a run over its limit is ended with its children', { timeout: 30_000 }, async () => {
  const s = setup();
  try {
    const a = s.gate('tree-a', FAMILY, { runMs: 1500, graceMs: 200 });
    const pids = await family(a);
    assert.deepEqual(await a.done, { code: 1, signal: null });
    assert.match(a.err, /the run took more than .* ending it/);
    await waitFor(() => pids.every(gone), 'the run and its child gone');
  } finally { s.cleanup(); }
});

for (const sig of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
  test(`${sig} to the gate alone ends the whole group of the run`, { timeout: 30_000 }, async () => {
    const s = setup();
    try {
      const a = s.gate('tree-a', FAMILY, { graceMs: 200 });
      const pids = await family(a);
      a.p.kill(sig);
      assert.deepEqual(await a.done, { code: null, signal: sig });
      await waitFor(() => pids.every(gone), 'the run and its child gone');
    } finally { s.cleanup(); }
  });
}

test('a run that found no tests fails', { timeout: 60_000 }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-none-'));
  try {
    fs.mkdirSync(path.join(tmp, 'empty'));
    fs.writeFileSync(path.join(tmp, 'one.test.js'), "require('node:test')('x', () => {});");
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // set by the run this test is part of
    const gate = (...args: string[]) => spawnSync(process.execPath, [fileURLToPath(GATE), ...args], { cwd: tmp, env, encoding: 'utf8', timeout: 20_000 });
    for (const arg of ['empty', 'nomatch/*.js']) {
      const r = gate(arg);
      assert.equal(r.status, 1, arg + r.stderr);
      assert.match(r.stderr, /found no tests/);
    }
    for (const args of [['one.test.js'], ['--test-reporter=dot', 'one.test.js']]) {
      const r = gate(...args);
      assert.equal(r.status, 0, r.stderr);
      assert.notEqual(r.stdout, '');
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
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
