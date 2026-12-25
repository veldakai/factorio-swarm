// Tests for swarm work tree clean, in temporary repositories.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanTrees, type CleanOpts, type CleanRow } from '../../src/land.ts';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tree-clean-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 20_000 }).trim();
const put = (dir: string, file: string, text: string): void => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const commit = (dir: string, file: string, text: string): string => { put(dir, file, text); git(dir, 'add', '--', file); git(dir, 'commit', '-q', '-m', 'change ' + file); return git(dir, 'rev-parse', 'HEAD'); };
const branches = (main: string): string[] => git(main, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');

let n = 0;
function repo() {
  const main = path.join(tmp, 'r' + n++);
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'config', 'user.name', 't'); git(main, 'config', 'user.email', 't@t');
  put(main, '.gitignore', 'node_modules/\n.DS_Store\n*.log\nruntime/\n.claude/\n');
  git(main, 'add', '.gitignore'); git(main, 'commit', '-q', '-m', 'start');
  const wt = (name: string): string => { const p = path.join(main, '.claude/worktrees', name); git(main, 'worktree', 'add', '-q', p, '-b', name); return p; };
  /** A tree whose branch is fast-forwarded into main. */
  const landed = (name: string): string => { const w = wt(name); commit(w, name + '.txt', name); git(main, 'merge', '-q', '--ff-only', name); return w; };
  return { main, wt, landed };
}
const LATER = 3 * 3600_000, DAY_LATER = 25 * 3600_000;
const clean = (main: string, o: Partial<CleanOpts> = {}, after = LATER): Record<string, CleanRow> =>
  Object.fromEntries(cleanTrees({ cwd: main, now: Date.now() + after, ...o }).map((r) => [path.basename(r.path), r]));
const is = (row: CleanRow, action: CleanRow['action'], reason: RegExp): void => { assert.equal(row.action, action, row.reason); assert.match(row.reason, reason); };

test('a landed clean tree is removed with its branch; without yes nothing changes', () => {
  const r = repo(); const w = r.landed('done');
  put(w, 'node_modules/x/index.js', 'x'); put(w, '.DS_Store', 'x'); put(w, 'runtime/empty.log', '');
  is(clean(r.main).done, 'remove', /^landed, idle 3 h$/);
  assert.ok(fs.existsSync(w)); assert.ok(branches(r.main).includes('done'));
  is(clean(r.main, { yes: true }).done, 'removed', /branch done deleted/);
  assert.ok(!fs.existsSync(w)); assert.deepEqual(branches(r.main), ['main']);
});

test('the same patch under another hash counts as landed; its branch stays', () => {
  const r = repo(); const w = r.wt('picked');
  const c = commit(w, 'p.txt', 'p\n');
  commit(r.main, 'other.txt', 'o\n');
  git(r.main, 'cherry-pick', c);
  assert.notEqual(git(r.main, 'rev-parse', 'HEAD'), c);
  is(clean(r.main, { yes: true }).picked, 'removed', /^landed.*branch picked stays/);
  assert.ok(!fs.existsSync(w)); assert.ok(branches(r.main).includes('picked'));
});

test('kept: modified, untracked, ignored content, own tree, session tree, outside .claude/worktrees', () => {
  const r = repo();
  const dirty = r.landed('dirty'), untracked = r.landed('untracked'), ignored = r.landed('ignored'), own = r.landed('own'), played = r.landed('played');
  put(dirty, 'dirty.txt', 'edited');
  put(untracked, 'new.txt', 'new');
  put(ignored, 'runtime/traces/a.log', 'data');
  put(r.main, 'runtime/play/first/session.json', JSON.stringify({ root: played }));
  const outside = path.join(tmp, 'outside' + n);
  git(r.main, 'worktree', 'add', '-q', outside, '-b', 'outside');
  const rows = clean(r.main, { yes: true, cwd: own });
  is(rows.dirty, 'keep', /uncommitted: dirty\.txt/);
  is(rows.untracked, 'keep', /uncommitted: new\.txt/);
  is(rows.ignored, 'keep', /ignored files.*runtime\//);
  is(rows.own, 'keep', /this command runs in/);
  is(rows.played, 'keep', /play session first/);
  is(rows[path.basename(outside)], 'keep', /outside/);
  for (const t of [dirty, untracked, ignored, own, played, outside]) assert.ok(fs.existsSync(t), t);
  is(clean(r.main, { yes: true, ignored: true, cwd: own }).ignored, 'removed', /landed/);
});

test('idle: kept just under the limit, removed at it; --idle-hours changes it', () => {
  const r = repo(); const w = r.landed('young');
  const from = Math.max(fs.statSync(path.join(w, '.git')).mtimeMs, Number(git(w, 'log', '-1', '--format=%ct')) * 1000);
  const at = (ms: number, idleHours?: number): CleanRow => cleanTrees({ cwd: r.main, now: from + ms, idleHours })[0];
  is(at(2 * 3600_000 - 1), 'keep', /under 2 h/);
  is(at(2 * 3600_000), 'remove', /landed/);
  is(at(3 * 3600_000, 4), 'keep', /under 4 h/);
  assert.throws(() => at(0, NaN), /idle-hours/);
});

test('locks: a live pid and a lock without pid keep the tree; a dead or reused pid does not', () => {
  const r = repo();
  const utc = (pid: number): string => execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' }, encoding: 'utf8', timeout: 5000 }).trim();
  const dead = Number(execFileSync('sh', ['-c', 'echo $$'], { encoding: 'utf8', timeout: 5000 }));
  const lock = (name: string, reason?: string): void => { const w = r.landed(name); git(r.main, 'worktree', 'lock', ...(reason ? ['--reason', reason] : []), w); };
  lock('live', `claude agent x (pid ${process.pid} start ${utc(process.pid)})`);
  lock('nostart', `claude agent x (pid ${process.pid})`);
  lock('nopid', 'keep this one');
  lock('bare');
  lock('dead', `claude agent x (pid ${dead} start Thu Dec 24 20:44:31 2026)`);
  lock('reused', `claude agent x (pid ${process.pid} start Thu Jan  1 10:00:00 2015)`);
  const rows = clean(r.main, { yes: true });
  is(rows.live, 'keep', /in use/); is(rows.nostart, 'keep', /in use/);
  is(rows.nopid, 'keep', /locked: keep this one/); is(rows.bare, 'keep', /^locked$/);
  is(rows.dead, 'removed', /landed/); is(rows.reused, 'removed', /landed/);
});

test('unlanded: kept without the flag, removed with it after a day, commits still reachable, a detached one archived', () => {
  const r = repo();
  const b = r.wt('open'); const open = commit(b, 'open.txt', 'o');
  const d = r.wt('loose'); git(d, 'checkout', '-q', '--detach'); git(r.main, 'branch', '-q', '-D', 'loose');
  const loose = commit(d, 'loose.txt', 'l');
  is(clean(r.main, { yes: true }, DAY_LATER).open, 'keep', /not landed: 1 commit/);
  is(clean(r.main, { yes: true, unlanded: true }).open, 'keep', /under 24 h/);
  is(clean(r.main, { unlanded: true }, DAY_LATER).loose, 'remove', /not landed/);
  assert.ok(!branches(r.main).some((x) => x.startsWith('archive/')));
  const rows = clean(r.main, { yes: true, unlanded: true }, DAY_LATER);
  is(rows.open, 'removed', /branch open stays/);
  is(rows.loose, 'removed', /kept as branch archive\/detached-/);
  assert.equal(git(r.main, 'rev-parse', 'open'), open);
  assert.equal(git(r.main, 'rev-parse', `archive/detached-${loose.slice(0, 8)}`), loose);
  assert.ok(!fs.existsSync(b) && !fs.existsSync(d));
});

test('a merge beyond main is not landed; one failure is reported and the rest go on', () => {
  const r = repo();
  const d = r.wt('aaa'); git(d, 'checkout', '-q', '--detach');
  const loose = commit(d, 'loose.txt', 'l');
  git(r.main, 'branch', '-q', `archive/detached-${loose.slice(0, 8)}`, 'main'); // the name is taken
  r.landed('zzz');
  const m = r.wt('merged'); commit(m, 'm.txt', 'm');
  commit(r.main, 'side.txt', 's'); git(m, 'merge', '-q', '--no-edit', 'main');
  const rows = clean(r.main, { yes: true, unlanded: true }, DAY_LATER);
  is(rows.aaa, 'failed', /branch/);
  assert.ok(fs.existsSync(d));
  is(rows.zzz, 'removed', /landed/);
  is(rows.merged, 'removed', /not landed: 2 commit/);
});
