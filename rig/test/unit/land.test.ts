// Tests for swarm land, the main-checkout guard and the worktree list, in temporary repositories.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkedBefore, land, guardSet, guardStatus, listTrees, idleWarnings, dirtyFiles, IDLE_WARN_MS, STATUS_FILES } from '../../src/land.ts';
import { ROOT, mainCheckout } from '../../src/paths.ts';
import { lockDir } from '../../src/lock.ts';
import { takeSlot } from '../../src/test-gate.ts';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'land-')));
process.env.FSWARM_LOCKS_ROOT = path.join(tmp, 'locks'); // children inherit it
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const OK = [{ cmd: 'true', args: [] as string[] }];

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 20_000 }).trim();
const put = (dir: string, file: string, text: string): void => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const commit = (dir: string, file: string, text: string, msg = 'change ' + file): void => { put(dir, file, text); git(dir, 'add', '--', file); git(dir, 'commit', '-q', '-m', msg); };

let n = 0;
/** A main checkout (branch main) with its status files and two source files. */
function repo(): { main: string; wt: (branch: string) => string } {
  const d = path.join(tmp, 'r' + n++);
  const main = path.join(d, 'main');
  fs.mkdirSync(main, { recursive: true });
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'config', 'user.name', 't'); git(main, 'config', 'user.email', 't@t');
  put(main, 'a.txt', 'a\n'); put(main, 'b.txt', 'b\n');
  for (const f of STATUS_FILES) put(main, f, 'start\n');
  git(main, 'add', '.'); git(main, 'commit', '-q', '-m', 'start');
  fs.mkdirSync(path.join(main, '.git/info'), { recursive: true }); fs.appendFileSync(path.join(main, '.git/info/exclude'), '.claude/\n');
  const wt = (branch: string): string => { const p = path.join(main, '.claude/worktrees', branch); git(main, 'worktree', 'add', '-q', p, '-b', branch); return p; };
  return { main, wt };
}

test('mainCheckout finds the main checkout from a worktree and from itself', () => {
  const r = repo(); const w = r.wt('f1');
  assert.equal(fs.realpathSync(mainCheckout(w)), r.main);
  assert.equal(fs.realpathSync(mainCheckout(r.main)), r.main);
  assert.equal(mainCheckout(tmp), tmp); // not a repository: itself
});

test('clean land: fast-forwards main, keeps unrelated uncommitted files, commits the status files', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n'); commit(w, 'a.txt', 'a2\n');
  put(r.main, 'b.txt', 'b is edited by the lead\n'); // dirty in main, not touched by the branch
  put(r.main, STATUS_FILES[0], 'live\n');
  const before = git(r.main, 'rev-parse', 'HEAD');
  const res = await land({ cwd: w, checks: OK });
  assert.equal(res.ok, true, res.reason);
  assert.equal(fs.readFileSync(path.join(r.main, 'c.txt'), 'utf8'), 'c\n');
  assert.equal(fs.readFileSync(path.join(r.main, 'a.txt'), 'utf8'), 'a2\n');
  assert.equal(fs.readFileSync(path.join(r.main, 'b.txt'), 'utf8'), 'b is edited by the lead\n');
  assert.deepEqual(dirtyFiles(r.main), ['b.txt']); // the status files were committed, b.txt untouched
  const log = git(r.main, 'log', '--format=%s', before + '..HEAD').split('\n');
  assert.equal(log.length, 3, log.join('|')); assert.match(log[0], /^Status: live matrix/); // the two commits plus the status commit
  assert.equal(res.range, before.slice(0, 7) + '..' + git(r.main, 'rev-parse', '--short=7', 'HEAD'));
  assert.equal(res.commits?.length, 3);
});

test('what a landing checked needs no second check: same checks, same files, the status files aside', async () => {
  const r = repo(); const w = r.wt('f1');
  assert.equal(checkedBefore(r.main, OK), undefined); // no landing yet
  commit(w, 'c.txt', 'c\n');
  put(r.main, STATUS_FILES[0], 'live\n');
  assert.equal((await land({ cwd: w, checks: OK })).ok, true);
  assert.deepEqual(checkedBefore(r.main, OK), { commit: git(w, 'rev-parse', 'HEAD'), alone: [] }); // main is one status commit further
  const record = path.join(r.main, '.git/fswarm-land/checked.json'), was = fs.readFileSync(record, 'utf8');
  fs.writeFileSync(record, was.replace(process.version, 'v1.0.0'));
  assert.equal(checkedBefore(r.main, OK), undefined); // checked with another Node
  fs.writeFileSync(record, was);
  assert.equal(checkedBefore(r.main, [{ cmd: 'true', args: ['other'] }]), undefined);
  commit(w, 'a.txt', 'bad\n');
  assert.equal((await land({ cwd: w, checks: [{ cmd: 'false', args: [] }] })).ok, false); // a failed landing records nothing
  assert.equal(checkedBefore(w, OK), undefined);
  commit(r.main, 'b.txt', 'direct\n');
  assert.equal(checkedBefore(r.main, OK), undefined); // a direct commit was never checked
});

test('a landing that passed beside ignored source files leaves no record for the candidate', async () => {
  const r = repo(); const w = r.wt('f1');
  fs.appendFileSync(path.join(r.main, '.git/info/exclude'), '*.log\n');
  commit(w, 'c.txt', 'c\n'); put(w, 'rig/helps.log', 'x');
  const res = await land({ cwd: w, checks: OK });
  assert.equal(res.ok, true, res.reason);
  assert.equal(checkedBefore(r.main, OK), undefined);
});

test('what changed in the worktree while the checks ran does not land', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n');
  const before = git(r.main, 'rev-parse', 'HEAD');
  const during = (script: string) => land({ cwd: w, checks: [{ cmd: 'sh', args: ['-c', script] }] });
  const moved = await during('echo d > d.txt; git add d.txt; git commit -q -m unchecked');
  assert.equal(moved.ok, false); assert.match(moved.reason!, /changed while the checks ran \(f1 moved from/);
  const edited = await during('echo new > c.txt');
  assert.equal(edited.ok, false); assert.match(edited.reason!, /files edited/); assert.deepEqual(edited.files, ['c.txt']);
  assert.equal(git(r.main, 'rev-parse', 'HEAD'), before);
});

test('conflict: stops, aborts the rebase, leaves the branch intact and names the files', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'a.txt', 'branch\n');
  commit(r.main, 'a.txt', 'main\n');
  const tip = git(w, 'rev-parse', 'HEAD');
  const res = await land({ cwd: w, checks: OK });
  assert.equal(res.ok, false);
  assert.match(res.reason!, /conflicts/);
  assert.deepEqual(res.files, ['a.txt']);
  assert.equal(git(w, 'rev-parse', 'HEAD'), tip);
  assert.equal(git(w, 'status', '--porcelain'), '');
  assert.ok(!fs.existsSync(path.join(git(w, 'rev-parse', '--absolute-git-dir'), 'rebase-merge')));
  const dry = await land({ cwd: w, checks: OK, dryRun: true });
  assert.equal(dry.ok, false); assert.deepEqual(dry.files, ['a.txt']); // the dry run finds the same conflict
});

test('dirty main overlapping the branch: refuses and names the file; main is untouched', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'a.txt', 'a2\n');
  put(r.main, 'a.txt', 'lead edit\n');
  const before = git(r.main, 'rev-parse', 'HEAD');
  const res = await land({ cwd: w, checks: OK });
  assert.equal(res.ok, false); assert.deepEqual(res.files, ['a.txt']);
  assert.match(res.reason!, /main checkout has uncommitted changes/);
  assert.equal(git(r.main, 'rev-parse', 'HEAD'), before);
  assert.equal(fs.readFileSync(path.join(r.main, 'a.txt'), 'utf8'), 'lead edit\n');
  // the lead clears it: the next landing goes through
  git(r.main, 'checkout', '--', 'a.txt');
  assert.equal((await land({ cwd: w, checks: OK })).ok, true);
});

test('ignored fixture under a test path refuses, also by a dry run, and git add -f lets it land', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, '.gitignore', '*.log\n');
  commit(w, 'c.txt', 'c\n');
  put(w, 'agent/test/fixtures/trace-query/play/sess/agent-kit.log', 'x\n');
  const res = await land({ cwd: w, checks: OK });
  assert.equal(res.ok, false);
  assert.deepEqual(res.files, ['agent/test/fixtures/trace-query/play/sess/agent-kit.log']);
  assert.match(res.reason!, /git add -f PATH or move the fixture/);
  const dry = await land({ cwd: w, checks: OK, dryRun: true });
  assert.equal(dry.ok, false); assert.deepEqual(dry.files, res.files);
  git(w, 'add', '-f', '--', res.files![0]); git(w, 'commit', '-q', '-m', 'fixture');
  assert.equal((await land({ cwd: w, checks: OK })).ok, true);
});

test('ignored files under runtime and node_modules do not refuse; under a source path they only warn', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, '.gitignore', '*.log\nruntime/\nnode_modules/\n');
  put(w, 'runtime/traces/x.log', 'x\n'); put(w, 'node_modules/p/test/y.log', 'y\n');
  put(w, 'rig/src/scratch.log', 'z\n');
  const dry = await land({ cwd: w, checks: OK, dryRun: true });
  assert.equal(dry.ok, true, dry.reason);
  assert.ok(dry.notes.some((n) => /warning: ignored files under source paths.*rig\/src\/scratch\.log/.test(n) && !/runtime|node_modules/.test(n)), dry.notes.join('|'));
  assert.equal((await land({ cwd: w, checks: OK })).ok, true);
});

test('an untracked source or test file refuses the landing', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n');
  put(w, 'rig/src/new.ts', 'x\n'); put(w, 'agent/test/fixtures/f.json', '{}\n');
  const res = await land({ cwd: w, checks: OK });
  assert.equal(res.ok, false); assert.match(res.reason!, /uncommitted changes/);
  assert.deepEqual(res.files, ['agent/', 'rig/']); // git reports a wholly untracked directory by its name
});

test('a failing check blocks the landing', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n');
  const before = git(r.main, 'rev-parse', 'HEAD');
  const res = await land({ cwd: w, checks: [{ cmd: 'sh', args: ['-c', 'echo tests are red; exit 3'] }] });
  assert.equal(res.ok, false); assert.match(res.reason!, /failed on the rebased branch/); assert.match(res.reason!, /tests are red/);
  const file = /whole output: (.*)$/.exec(res.reason!)![1]; // kept beside the repository, not in the worktree
  assert.equal(file, path.join(r.main, '.git/fswarm-land/f1.log')); assert.equal(fs.readFileSync(file, 'utf8'), 'tests are red\n');
  assert.deepEqual(dirtyFiles(w), []);
  assert.equal(git(r.main, 'rev-parse', 'HEAD'), before);
  assert.ok(!fs.existsSync(path.join(r.main, 'c.txt')));
});

test('a test that fails in the whole run and passes alone does not block the landing and is named; one that fails again does', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n');
  const red = "printf 'ℹ tests 9\\nℹ fail 1\\nℹ cancelled 0\\n\\n✖ failing tests:\\n\\ntest at a.test.ts:3:1\\n✖ slow (1ms)\\n'; exit 1";
  const asked: string[][] = [];
  const checks = (again: string) => [{ cmd: 'sh', args: ['-c', red], again: (files: string[]) => { asked.push(files); return { cmd: again, args: [] }; } }];
  const bad = await land({ cwd: w, checks: checks('false') });
  assert.equal(bad.ok, false); assert.ok(!fs.existsSync(path.join(r.main, 'c.txt')));
  const good = await land({ cwd: w, checks: checks('true') });
  assert.equal(good.ok, true, good.reason);
  assert.match(good.notes.join('\n'), /failed in the whole run, passed alone .*a\.test\.ts:3 {2}slow/);
  assert.deepEqual(asked, [['a.test.ts'], ['a.test.ts']]);
  assert.deepEqual(checkedBefore(r.main, checks('true'))?.alone, ['a.test.ts:3  slow']); // the candidate says it again
});

test('waiting for a test slot takes nothing from the time limit of the checks', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n');
  const testGate = { dir: path.join(tmp, 'gate-wait'), slots: 1 };
  const free = await takeSlot({ ...testGate, who: 'somebody' });
  setTimeout(free, 4500);
  const t0 = Date.now();
  const res = await land({ cwd: w, checks: OK, testGate, checkTimeoutMs: 4000 });
  assert.equal(res.ok, true, res.reason); assert.ok(Date.now() - t0 >= 4500);
});

test('a check that hangs is stopped by its timeout', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n');
  const res = await land({ cwd: w, checks: [{ cmd: 'sleep', args: ['30'] }], checkTimeoutMs: 300 });
  assert.equal(res.ok, false); assert.match(res.reason!, /timed out/);
});

test('refusals: uncommitted worktree, the main checkout, no commits, status files in the branch, detached', async () => {
  const r = repo(); const w = r.wt('f1');
  put(w, 'new.txt', 'x\n');
  let res = await land({ cwd: w, checks: OK });
  assert.equal(res.ok, false); assert.match(res.reason!, /uncommitted changes in the worktree/); assert.deepEqual(res.files, ['new.txt']);
  fs.rmSync(path.join(w, 'new.txt'));
  res = await land({ cwd: w, checks: OK });
  assert.match(res.reason!, /nothing to land/);
  commit(w, STATUS_FILES[1], 'branched\n');
  res = await land({ cwd: w, checks: OK });
  assert.match(res.reason!, /live status files/); assert.deepEqual(res.files, [STATUS_FILES[1]]);
  res = await land({ cwd: r.main, checks: OK });
  assert.match(res.reason!, /main checkout: run swarm land inside a worktree/);
  const w2 = r.wt('f2'); git(w2, 'checkout', '-q', '--detach');
  assert.match((await land({ cwd: w2, checks: OK })).reason!, /detached/);
});

test('a worktree outside .claude/worktrees is refused with the node_modules reason, also by a dry run', async () => {
  const r = repo(); const out = path.join(path.dirname(r.main), 'elsewhere');
  git(r.main, 'worktree', 'add', '-q', out, '-b', 'out'); commit(out, 'c.txt', 'c\n');
  for (const dryRun of [false, true]) {
    const res = await land({ cwd: out, dryRun });
    assert.equal(res.ok, false); assert.match(res.reason!, /outside .*\.claude\/worktrees.*no node_modules.*checks.*would fail/);
  }
  assert.ok(!fs.existsSync(path.join(r.main, 'c.txt')));
});

test('a landing queues for a test slot before it takes the landing lock, and its checks run with the gate off', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n');
  const testGate = { dir: path.join(path.dirname(r.main), 'gate'), slots: 1 };
  const free = await takeSlot({ ...testGate, who: 'other-tree' });
  const lines: string[] = [];
  const landing = land({ cwd: w, testGate, log: (l) => lines.push(l), checks: [{ cmd: 'sh', args: ['-c', 'test "$FSWARM_TEST_SLOTS" = 0'] }] });
  while (!lines.some((l) => l.includes('waiting for a test slot'))) await new Promise((res) => setTimeout(res, 20));
  assert.ok(!fs.existsSync(lockDir('land', 'main')));
  free();
  const res = await landing;
  assert.equal(res.ok, true, res.reason);
  (await takeSlot({ ...testGate, log: () => assert.fail('the landing kept its slot') }))();
});

test('a landing that gets no test slot in time is refused and names the holder', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n');
  const testGate = { dir: path.join(path.dirname(r.main), 'gate'), slots: 1 };
  const free = await takeSlot({ ...testGate, who: 'other-tree' });
  try {
    const res = await land({ cwd: w, checks: OK, testGate: { ...testGate, maxWaitMs: 100 } });
    assert.equal(res.ok, false);
    assert.match(res.reason!, /no test slot .*held by other-tree/);
  } finally { free(); }
});

test('dry run changes nothing', async () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n'); commit(r.main, 'b.txt', 'b2\n');
  const [wt0, main0] = [git(w, 'rev-parse', 'HEAD'), git(r.main, 'rev-parse', 'HEAD')];
  const res = await land({ cwd: w, checks: [{ cmd: 'false', args: [] }], dryRun: true });
  assert.equal(res.ok, true); assert.match(res.notes[0], /dry run: f1 has 1 commit/);
  assert.equal(git(w, 'rev-parse', 'HEAD'), wt0); assert.equal(git(r.main, 'rev-parse', 'HEAD'), main0);
});

test('two landings racing: they take turns and main ends up with both, in a line', async () => {
  const r = repo(); const w1 = r.wt('f1'); const w2 = r.wt('f2');
  commit(w1, 'one.txt', '1\n'); commit(w2, 'two.txt', '2\n');
  const script = path.join(tmp, 'land-child.ts');
  fs.writeFileSync(script, `import { land } from ${JSON.stringify(path.join(ROOT, 'rig/src/land.ts'))};
const t0 = Date.now();
const r = await land({ cwd: process.argv[2], checks: [{ cmd: 'sleep', args: ['1'] }] });
console.log(JSON.stringify({ ok: r.ok, reason: r.reason, from: t0, to: Date.now() }));
process.exit(r.ok ? 0 : 1);`);
  const child = (w: string) => new Promise<{ code: number | null; out: string }>((res) => {
    const c = spawn(process.execPath, [script, w], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
    let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));
    c.on('close', (code) => res({ code, out }));
  });
  const [a, b] = await Promise.all([child(w1), child(w2)]);
  assert.equal(a.code, 0, a.out); assert.equal(b.code, 0, b.out);
  assert.ok(fs.existsSync(path.join(r.main, 'one.txt')) && fs.existsSync(path.join(r.main, 'two.txt')));
  assert.equal(git(r.main, 'rev-list', '--merges', '--count', 'HEAD'), '0'); // linear
  assert.equal(git(r.main, 'rev-list', '--count', 'HEAD'), '3');
  const [ta, tb] = [a, b].map((x) => JSON.parse(x.out.trim().split('\n').pop()!) as { from: number; to: number });
  const [first, second] = ta.to < tb.to ? [ta, tb] : [tb, ta];
  assert.ok(second.to - first.to >= 900, 'the second landing waited for the first (its checks ran after, not beside)');
});

const HOOK = path.join(ROOT, 'githooks/pre-commit');
function withHook(r: { main: string }): void {
  fs.mkdirSync(path.join(r.main, 'githooks'), { recursive: true });
  fs.copyFileSync(HOOK, path.join(r.main, 'githooks/pre-commit'));
  fs.chmodSync(path.join(r.main, 'githooks/pre-commit'), 0o755);
}
const tryCommit = (cwd: string, env: Record<string, string> = {}): { ok: boolean; out: string } => {
  fs.appendFileSync(path.join(cwd, 'a.txt'), 'x\n'); git(cwd, 'add', 'a.txt');
  const clean = { ...process.env }; delete clean.FSWARM_LAND; delete clean.FSWARM_LEAD_OVERRIDE;
  try { execFileSync('git', ['commit', '-q', '-m', 'x'], { cwd, env: { ...clean, ...env }, encoding: 'utf8', stdio: 'pipe', timeout: 20_000 }); return { ok: true, out: '' }; }
  catch (e) { return { ok: false, out: String((e as { stderr?: string }).stderr) }; }
};

test('guard: status reports off, set turns it on, the hook refuses commits in main only', () => {
  const r = repo(); withHook(r); const w = r.wt('f1');
  assert.equal(guardStatus(r.main).set, false); assert.match(guardStatus(r.main).message, /guard is OFF.*swarm guard set/);
  assert.equal(tryCommit(r.main).ok, true); // not installed yet
  const g = guardSet(r.main);
  assert.equal(g.set, true); assert.equal(g.hook, true); assert.match(g.message, /guard is ON/);
  assert.equal(guardStatus(r.main).set, true);
  const refused = tryCommit(r.main);
  assert.equal(refused.ok, false); assert.match(refused.out, /swarm land/); assert.match(refused.out, /FSWARM_LEAD_OVERRIDE=1/); assert.match(refused.out, /git worktree add/);
  git(r.main, 'reset', '-q', '--hard');
  assert.equal(tryCommit(w).ok, true, 'commits in a worktree are allowed (the setting is shared)');
  assert.equal(tryCommit(r.main, { FSWARM_LEAD_OVERRIDE: '1' }).ok, true);
  git(r.main, 'reset', '-q', '--hard');
  for (const v of ['0', '', 'yes']) assert.equal(tryCommit(r.main, { FSWARM_LEAD_OVERRIDE: v }).ok, false, 'override value ' + JSON.stringify(v) + ' must not bypass');
  git(r.main, 'reset', '-q', '--hard');
  assert.equal(tryCommit(r.main, { FSWARM_LAND: '1' }).ok, true);
});

test('guard: a landing still commits the status files and fast-forwards with the guard on', async () => {
  const r = repo(); withHook(r); git(r.main, 'add', '.'); git(r.main, 'commit', '-q', '-m', 'hook'); guardSet(r.main);
  const w = r.wt('f1'); commit(w, 'c.txt', 'c\n');
  put(r.main, STATUS_FILES[0], 'live\n');
  const res = await land({ cwd: w, checks: OK });
  assert.equal(res.ok, true, res.reason); assert.deepEqual(dirtyFiles(r.main), []);
});

test('guard: a hook that is missing or not executable is reported', () => {
  const r = repo(); git(r.main, 'config', 'core.hooksPath', path.join(r.main, 'githooks'));
  const g = guardStatus(r.main);
  assert.equal(g.set, true); assert.equal(g.hook, false); assert.match(g.message, /missing or not executable/);
});

test('work tree list: branch, commits ahead, uncommitted files, age; main has no ahead count', () => {
  const r = repo(); const w = r.wt('f1');
  commit(w, 'c.txt', 'c\n'); commit(w, 'd.txt', 'd\n'); put(w, 'e.txt', 'e\n');
  const rows = listTrees(w);
  assert.equal(rows.length, 2);
  const m = rows.find((x) => x.isMain)!, f = rows.find((x) => !x.isMain)!;
  assert.equal(fs.realpathSync(m.path), r.main); assert.equal(m.ahead, null); assert.equal(m.branch, 'main');
  assert.equal(f.branch, 'f1'); assert.equal(f.ahead, 2); assert.equal(f.uncommitted, 1);
  assert.ok(f.idleMs < 60_000); assert.deepEqual(idleWarnings(rows), []);
});

test('work tree list warns for a worktree untouched for a day, exactly at the boundary', () => {
  const r = repo(); const w = r.wt('f1'); commit(w, 'c.txt', 'c\n');
  const touched = Date.now();
  const just = listTrees(w, touched + IDLE_WARN_MS - 5000);
  assert.deepEqual(idleWarnings(just), []);
  const rows = listTrees(w, touched + IDLE_WARN_MS + 5000);
  const warn = idleWarnings(rows);
  assert.equal(warn.length, 1); assert.match(warn[0], /f1 \(f1\) untouched for 24h with 1 unlanded commit\(s\) and 0 uncommitted/);
  assert.ok(!warn[0].includes('main (main)'));
});
