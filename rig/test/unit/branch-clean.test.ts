// Tests for swarm work branch clean, in temporary repositories.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanBranches, type BranchCleanOpts, type BranchRow } from '../../src/branch-clean.ts';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-clean-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const cli = path.join(import.meta.dirname, '../../src/cli.ts');

const git = (cwd: string, args: string[], env: Record<string, string> = {}): string => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 20_000, stdio: 'pipe', env: { ...process.env, ...env } }).trim();
const text = (tag: string, count: number, from = 0): string => Array.from({ length: count }, (_, i) => `${tag} line number ${from + i} of it\n`).join('');

let n = 0;
function repo() {
  const main = path.join(tmp, 'r' + n++);
  fs.mkdirSync(main);
  git(main, ['init', '-q', '-b', 'main']);
  git(main, ['config', 'user.name', 't']); git(main, ['config', 'user.email', 't@t']);
  const commit = (file: string, body: string | Buffer, at?: string): string => {
    fs.writeFileSync(path.join(main, file), body);
    git(main, ['add', '--', file]);
    git(main, ['commit', '-q', '-m', 'change ' + file], at ? { GIT_COMMITTER_DATE: at } : {});
    return git(main, ['rev-parse', 'HEAD']);
  };
  commit('start.txt', 'start\n');
  /** A branch from the given start with one commit, and back to main. */
  const branch = (name: string, body: string | Buffer = text(name, 3), o: { at?: string; from?: string; file?: string } = {}): string => {
    git(main, ['checkout', '-q', '-b', name, o.from ?? 'main']);
    const c = commit(o.file ?? name.replaceAll('/', '_') + '.txt', body, o.at);
    git(main, ['checkout', '-q', 'main']);
    return c;
  };
  const names = (): string[] => git(main, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
  return { main, commit, branch, names };
}
const DAY_LATER = 25 * 3600_000;
const clean = (main: string, o: Partial<BranchCleanOpts> = {}) => {
  const res = cleanBranches({ cwd: main, now: Date.now() + DAY_LATER, ...o });
  return { bundle: res.bundle, row: Object.fromEntries(res.rows.map((x) => [x.branch, x])) as Record<string, BranchRow> };
};
const is = (row: BranchRow, action: BranchRow['action'], reason: RegExp): void => { assert.equal(row.action, action, `${row.branch}: ${row.reason}`); assert.match(row.reason, reason); };
const bundles = (main: string): string[] => fs.existsSync(path.join(main, 'runtime/keep')) ? fs.readdirSync(path.join(main, 'runtime/keep')) : [];

test('fully in main and same patch are stale; without yes nothing changes; the bundle restores the hash', () => {
  const r = repo();
  git(r.main, ['branch', 'merged']);
  const c = r.branch('picked');
  r.commit('other.txt', 'o\n');
  git(r.main, ['cherry-pick', c]);
  const dry = clean(r.main);
  is(dry.row.merged, 'remove', /^fully in main$/);
  is(dry.row.picked, 'remove', /same patch/);
  assert.deepEqual(r.names(), ['main', 'merged', 'picked']); assert.deepEqual(bundles(r.main), []);
  const done = clean(r.main, { yes: true });
  is(done.row.picked, 'removed', /same patch/);
  assert.deepEqual(r.names(), ['main']);
  assert.match(path.basename(done.bundle!), /^branches-removed-\d{8}-\d{6}\.bundle$/);
  assert.equal(bundles(r.main).length, 1);
  git(r.main, ['fetch', '-q', done.bundle!, 'refs/heads/picked:refs/heads/picked']);
  assert.equal(git(r.main, ['rev-parse', 'picked']), c);
});

test('a difference of whitespace is not the same patch', () => {
  const r = repo();
  r.branch('space', 'a  = 1\n', { file: 'a.txt' });
  r.commit('a.txt', 'a = 1\n');
  is(clean(r.main, { yes: true }).row.space, 'keep', /1 commit\(s\) beyond main/);
});

test('an older round is stale only when the later one is not older; letters and other names are no round', () => {
  const r = repo();
  const early = '2026-01-01T10:00:00Z', late = '2026-01-02T10:00:00Z';
  for (const name of ['item', 'item-2', 'nest-large-lab', 'item-2a']) r.branch(name, undefined, { at: early });
  r.branch('item-3', undefined, { at: late });
  r.branch('nest-large-2', undefined, { at: late });
  r.branch('back-3', undefined, { at: early });
  r.branch('back-2', undefined, { at: late });
  const { row } = clean(r.main);
  is(row.item, 'remove', /older round/);
  is(row['item-2'], 'remove', /older round, item-3/);
  for (const name of ['item-3', 'item-2a', 'nest-large-lab', 'nest-large-2', 'back-2', 'back-3']) assert.equal(row[name].kind, 'unlanded', name);
});

test('landed in another form needs 80 percent and 20 lines of over 12 characters', () => {
  const r = repo();
  r.branch('enough', text('a', 20) + text('x', 5) + 'short\n'.repeat(50));
  r.branch('percent79', text('b', 79) + text('y', 21));
  r.branch('nineteen', text('c', 19));
  r.commit('all.txt', text('a', 20) + text('b', 79) + text('c', 19));
  const { row } = clean(r.main);
  is(row.enough, 'remove', /another form: 80% of 25/);
  is(row.percent79, 'keep', /79% of 100 added line/);
  is(row.nineteen, 'keep', /100% of 19 added line/);
});

test('an added line with bytes that are not UTF-8 is never found in main', () => {
  const r = repo();
  const bytes = (byte: number): Buffer => Buffer.concat(Array.from({ length: 25 }, (_, i) => Buffer.from([...Buffer.from(`line number ${i} of it `), byte, 10])));
  r.branch('latin', bytes(0xe9), { file: 'l.txt' });
  r.commit('l.txt', bytes(0xe8));
  is(clean(r.main, { yes: true }).row.latin, 'keep', /0% of 25 added line/);
  assert.ok(r.names().includes('latin'));
});

test('a worktree on LOW keeps the branch low, where letter case is ignored', () => {
  const r = repo();
  git(r.main, ['branch', 'low']);
  const wt = path.join(tmp, 'wt-low' + n);
  git(r.main, ['worktree', 'add', '-q', wt, 'low']);
  git(wt, ['checkout', '-q', 'LOW']);
  is(clean(r.main, { yes: true }).row.low, 'keep', /checked out in/);
  assert.ok(r.names().includes('low'));
});

test('a later round counts only with commits beyond main or a recorded landing', () => {
  const r = repo();
  const at = '2026-01-01T10:00:00Z';
  for (const name of ['empty', 'landed', 'own']) r.branch(name, undefined, { at });
  r.branch('own-2');
  const c = r.commit('o.txt', 'o\n');
  for (const name of ['empty-2', 'landed-2']) git(r.main, ['branch', name]);
  git(r.main, ['notes', '--ref=swarm-land', 'add', '-m', 'landed-2', c]);
  const { row } = clean(r.main);
  is(row.empty, 'keep', /beyond main/);
  is(row.landed, 'remove', /older round, landed-2/);
  is(row.own, 'remove', /older round, own-2/);
});

test('contained in a kept branch is stale, also with the same tip as a checked out one', () => {
  const r = repo();
  r.branch('inner');
  r.branch('outer', undefined, { from: 'inner' });
  r.branch('held');
  git(r.main, ['branch', 'twin', 'held']);
  const wt = path.join(tmp, 'wt' + n);
  git(r.main, ['worktree', 'add', '-q', wt, 'held']);
  const { row } = clean(r.main, { yes: true });
  is(row.inner, 'removed', /contained in outer/);
  is(row.outer, 'keep', /beyond main/);
  is(row.held, 'keep', /checked out in/);
  is(row.twin, 'removed', /contained in held/);
  assert.deepEqual(r.names(), ['held', 'main', 'outer']);
});

test('a branch in a worktree is never touched, also when in main or in a rebase', () => {
  const r = repo();
  git(r.main, ['branch', 'there']);
  git(r.main, ['worktree', 'add', '-q', path.join(tmp, 'wt-there' + n), 'there']);
  r.branch('rebasing', 'mine\n', { file: 'c.txt' });
  r.commit('c.txt', 'theirs\n');
  const wt = path.join(tmp, 'wt-rebase' + n);
  git(r.main, ['worktree', 'add', '-q', wt, 'rebasing']);
  assert.throws(() => git(wt, ['rebase', 'main']));
  const { row } = clean(r.main, { yes: true });
  is(row.there, 'keep', /checked out/);
  is(row.rebasing, 'keep', /rebased/);
});

test('a young branch that is not in main is kept; the boundary is not young', () => {
  const r = repo();
  const at = '2026-01-01T10:00:00Z', then = Date.parse(at);
  const c = r.branch('picked', undefined, { at });
  r.commit('o.txt', 'o\n');
  git(r.main, ['cherry-pick', c]);
  git(r.main, ['branch', 'merged']);
  const young = clean(r.main, { now: then + 24 * 3600_000 - 1000 }).row;
  is(young.picked, 'keep', /under 24 h/);
  is(young.merged, 'remove', /fully in main/);
  is(clean(r.main, { now: then + 24 * 3600_000 }).row.picked, 'remove', /same patch/);
  is(clean(r.main, { now: then + 3600_000, idleHours: 1 }).row.picked, 'remove', /same patch/);
});

test('refused unless the main checkout is on main', () => {
  const r = repo();
  git(r.main, ['branch', 'merged']);
  git(r.main, ['checkout', '-q', '-b', 'other']);
  assert.throws(() => clean(r.main, { yes: true }), /not on the branch main \(other\)/);
  assert.ok(r.names().includes('merged'));
});

/** Runs fn with a git on PATH that does something first when the arguments start with the given ones. */
function withGit(when: string, then: string, fn: () => void): void {
  const real = execFileSync('which', ['git'], { encoding: 'utf8', timeout: 10_000 }).trim();
  const bin = path.join(tmp, 'bin' + n++);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in "${when}"*) ${then.replaceAll('GIT', real)} ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  try { fn(); } finally { process.env.PATH = before; }
}

test('a bundle that fails, or a branch that moved, deletes nothing', () => {
  const r = repo();
  git(r.main, ['branch', 'merged']);
  const c = r.branch('picked');
  r.commit('o.txt', 'o\n');
  git(r.main, ['cherry-pick', c]);
  const all = ['main', 'merged', 'picked'];
  for (const [when, then, error] of [
    ['bundle create', 'exit 1', /bundle failed/],
    ['bundle verify', 'exit 1', /bundle failed/],
    ['bundle list-heads', 'exit 0', /does not hold picked/],
    ['bundle create', 'GIT update-ref refs/heads/picked refs/heads/main', /./],
    ['update-ref --stdin', 'GIT update-ref refs/heads/merged refs/heads/picked', /update-ref failed/],
  ] as const) {
    withGit(when, then, () => assert.throws(() => clean(r.main, { yes: true }), error, when));
    assert.deepEqual(r.names(), all, when);
    git(r.main, ['update-ref', 'refs/heads/picked', c]);
  }
});

test('an existing bundle is never overwritten', () => {
  const r = repo();
  const now = Date.now() + DAY_LATER;
  const again = (): void => { const c = r.branch('picked'); r.commit(`o${n++}.txt`, 'o\n'); git(r.main, ['cherry-pick', c]); };
  again();
  const first = clean(r.main, { yes: true, now }).bundle!;
  const bytes = fs.readFileSync(first);
  git(r.main, ['rm', '-q', 'picked.txt']); git(r.main, ['commit', '-q', '-m', 'drop']);
  again();
  assert.throws(() => clean(r.main, { yes: true, now }), /never overwritten/);
  assert.ok(r.names().includes('picked'));
  assert.deepEqual(fs.readFileSync(first), bytes);
});

test('exit codes through the command line', () => {
  const r = repo();
  git(r.main, ['branch', 'merged']);
  const swarm = (args: string[]) => spawnSync(process.execPath, [cli, 'work', ...args], { cwd: r.main, encoding: 'utf8', timeout: 30_000 });
  const dry = swarm(['branch', 'clean']);
  assert.equal(dry.status, 0, dry.stderr); assert.match(dry.stdout, /would remove  merged: fully in main/);
  for (const bad of [['--idle-hours', '-1'], ['--idle-hours'], ['--force']]) assert.equal(swarm(['branch', 'clean', '--yes', ...bad]).status, 1, bad.join(' '));
  assert.ok(r.names().includes('merged'));
  const done = swarm(['branch', 'clean', '--yes']);
  assert.equal(done.status, 0, done.stderr); assert.match(done.stdout, /1 removed, 0 kept/);

  // tree clean with a FAILED row: a tree that cannot be looked through
  const wt = path.join(r.main, '.claude/worktrees/closed');
  git(r.main, ['worktree', 'add', '-q', wt, '-b', 'closed']);
  fs.mkdirSync(path.join(wt, 'sealed')); fs.writeFileSync(path.join(wt, 'sealed/a'), 'a'); fs.chmodSync(path.join(wt, 'sealed'), 0);
  try {
    const failed = swarm(['tree', 'clean', '--idle-hours', '0']);
    assert.match(failed.stdout, /FAILED/);
    assert.equal(failed.status, 1);
  } finally { fs.chmodSync(path.join(wt, 'sealed'), 0o755); }
});
