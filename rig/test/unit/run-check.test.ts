// The checks of a landing: output kept, failed tests named first, and nothing left running after the time limit or a signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../../src/paths.ts';
import { endFamily, failedTests, failureText, filesAgain, runCheck } from '../../src/run-check.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'run-check-'));
const RUN_CHECK = path.join(ROOT, 'rig/src/run-check.ts'), GATE = path.join(ROOT, 'rig/src/test-gate.ts');
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (what: () => boolean, label: string): Promise<void> => {
  for (const end = Date.now() + 20_000; !what(); await new Promise((r) => setTimeout(r, 30))) if (Date.now() > end) throw new Error('timed out waiting for ' + label);
};
const pids = (file: string): number[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number) : []);
const all: string[] = [];
test.after(() => {
  for (const f of all) for (const p of pids(f)) { try { process.kill(p, 'SIGKILL'); } catch { /* gone, as it should be */ } }
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A script that notes its pid, starts a child in a group of its own that notes its pid too, and hangs. */
function hanging(tag: string, stubborn = false): { args: string[]; file: string } {
  const file = path.join(tmp, tag + '.pids'), script = path.join(tmp, tag + '.cjs');
  all.push(file);
  fs.writeFileSync(script, `const fs = require('fs'), top = process.argv[2] !== 'below';
${stubborn ? "process.on('SIGTERM', () => {});" : ''}
fs.appendFileSync(${JSON.stringify(file)}, process.pid + '\\n');
if (top) { console.log('begun'); require('child_process').spawn(process.execPath, [__filename, 'below'], { detached: true, stdio: 'inherit' }); }
setTimeout(() => {}, 120000);`);
  return { args: [script], file };
}

test('the output of all checks is kept in the file, and only its own is returned', async () => {
  const outFile = path.join(tmp, 'deep/kept.log');
  assert.deepEqual(await runCheck('sh', ['-c', 'echo one; echo two >&2'], { cwd: tmp, timeoutMs: 20_000, outFile }), { ok: true, out: 'one\ntwo' });
  assert.deepEqual(await runCheck('sh', ['-c', 'echo "$X"; exit 3'], { cwd: tmp, timeoutMs: 20_000, outFile, env: { X: 'three' } }), { ok: false, out: 'three' });
  assert.equal(fs.readFileSync(outFile, 'utf8'), 'one\ntwo\nthree\n');
  const none = await runCheck(path.join(tmp, 'no-such-program'), [], { cwd: tmp, timeoutMs: 20_000, outFile });
  assert.equal(none.ok, false); assert.match(none.out, /cannot run .*no-such-program/);
});

for (const stubborn of [false, true]) {
  test(`every process of a check is stopped, also in another group${stubborn ? ' and deaf to SIGTERM' : ''}; no other one is`, { timeout: 60_000 }, async () => {
    const h = hanging(stubborn ? 'deaf' : 'plain', stubborn);
    const bystander = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }); // ours, but not of the check
    try {
      const root = spawn(process.execPath, h.args, { detached: true, stdio: 'ignore' });
      await until(() => pids(h.file).length === 2, 'both running');
      await endFamily(root.pid!, stubborn ? 600 : 20_000);
      await until(() => !pids(h.file).some(alive), 'both gone');
      assert.ok(alive(bystander.pid!));
    } finally { bystander.kill('SIGKILL'); }
  });
}

test('the time limit stops the check and says so', { timeout: 60_000 }, async () => {
  const outFile = path.join(tmp, 'limit.log');
  const r = await runCheck('sh', ['-c', 'echo $$ > limit.pids; echo begun; sleep 100 & sleep 100'], { cwd: tmp, timeoutMs: 1500, outFile });
  all.push(path.join(tmp, 'limit.pids'));
  assert.equal(r.ok, false); assert.match(r.out, /\(timed out after 1.5 s; its processes are stopped\)$/);
  await until(() => !pids(path.join(tmp, 'limit.pids')).some(alive), 'the shell gone');
});

test('a signal to the landing ends its check first and leaves nothing running', { timeout: 60_000 }, async () => {
  const h = hanging('signal'), script = path.join(tmp, 'runner.ts');
  fs.writeFileSync(script, `import { runCheck } from ${JSON.stringify(RUN_CHECK)};
await runCheck(process.execPath, ${JSON.stringify(h.args)}, { cwd: '.', timeoutMs: 60000, graceMs: 2000, outFile: ${JSON.stringify(path.join(tmp, 'signal.log'))} }); console.log('went on');`);
  const p = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; p.stdout.on('data', (d) => (out += d));
  const done = new Promise<number | null>((res) => p.on('close', res));
  await until(() => pids(h.file).length === 2, 'the check running');
  p.kill('SIGTERM');
  assert.equal(await done, 143); assert.equal(out, '');
  await until(() => !pids(h.file).some(alive), 'both gone');
});

test('a stopped npm-test gate takes its test processes with it', { timeout: 60_000 }, async () => {
  const file = path.join(tmp, 'gate.pids'), t = path.join(tmp, 'hang.test.mjs');
  all.push(file);
  fs.writeFileSync(t, `import test from 'node:test'; import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(file)}, process.pid + '\\n'); test('hangs', async () => { await new Promise((r) => setTimeout(r, 120000)); });`);
  const { NODE_TEST_CONTEXT: _, ...env } = process.env; // set, node would skip the tests of a runner below another one
  const root = spawn('sh', ['-c', `nice -n 15 "${process.execPath}" "${GATE}" "${t}"; true`], { cwd: ROOT, env: { ...env, FSWARM_TEST_SLOTS: '0' }, detached: true, stdio: 'ignore' });
  await until(() => pids(file).length === 1, 'the test running');
  await endFamily(root.pid!, 10_000);
  await until(() => !pids(file).some(alive), 'the test process gone');
});

test('failed tests are named first with file and line, from what node really prints', () => {
  const t = path.join(tmp, 'red.test.mjs');
  fs.writeFileSync(t, "import test from 'node:test';\ntest('fine', () => {});\ntest('is red (twice)', () => { console.log('✖ not a test'); throw new Error('boom'); });\ntest('outer', async (t) => { await t.test('inner red', () => { throw new Error('deep'); }); });\n");
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  let out = '';
  try { execFileSync(process.execPath, ['--test', '--test-reporter=spec', t], { cwd: tmp, env, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { out = (e as { stdout: string }).stdout; }
  const names = failedTests(out);
  assert.match(names[0], /red\.test\.mjs:3  is red \(twice\)$/); assert.ok(names.some((n) => /red\.test\.mjs:4  inner red$/.test(n)), names.join('|'));
  const text = failureText('noise\n'.repeat(5000) + out).split('\n');
  assert.match(text[0], /^\d failed tests:$/); assert.match(text[1], /is red \(twice\)$/); assert.ok(text.length < 60); assert.ok(text.some((l) => l.includes('boom')));
});

test('run once more alone: only a run that came to its end, with every failure named, in at most five files', () => {
  const out = (files: string[], o: { fail?: number; cancelled?: number; end?: string } = {}): string =>
    `✖ x (1ms)\nℹ tests 900\nℹ fail ${o.fail ?? files.length}\nℹ cancelled ${o.cancelled ?? 0}\n\n✖ failing tests:\n\n${files.map((f, i) => `test at ${f}:${i + 1}:1\n✖ t${i} (1ms)\n  Error: no\n`).join('\n')}${o.end ?? ''}`;
  assert.deepEqual(filesAgain(out(['a.test.ts', 'b.test.ts', 'a.test.ts'])), ['a.test.ts', 'b.test.ts']);
  const six = Array.from({ length: 6 }, (_, i) => `f${i}.test.ts`);
  assert.equal(filesAgain(out(six.slice(1))).length, 5);
  assert.deepEqual(filesAgain(out(six)), []);
  assert.deepEqual(filesAgain(out(['a.test.ts'], { fail: 2 })), []); // a failure without a name
  assert.deepEqual(filesAgain(out(['a.test.ts'], { cancelled: 1 })), []);
  for (const end of ['(timed out after 1500 s)', 'ended by SIGTERM']) assert.deepEqual(filesAgain(out(['a.test.ts'], { end })), []);
  assert.deepEqual(filesAgain('test gate: the run took more than 24 min, ending it\n' + out(['a.test.ts'])), []); // printed at the limit, before the summary
  assert.deepEqual(filesAgain('x.ts(1,2): error TS1'), []);
});

test('a run that was stopped names what had failed so far; without any failed test the end of the output is shown; long lists are cut', () => {
  assert.match(failureText('✔ a (1ms)\n✖ b (2.5ms)\nmore\n(timed out)'), /^1 failed test:\n  b\n/);
  assert.equal(failureText('x.ts(1,2): error TS1\nend'), 'x.ts(1,2): error TS1\nend');
  const many = failureText(Array.from({ length: 21 }, (_, i) => `✖ t${i} (1ms)`).join('\n')).split('\n');
  assert.equal(many[0], '21 failed tests:'); assert.equal(many[20], '  t19'); assert.equal(many[21], '  and 1 more');
});
