// Work isolation: `swarm land` (rebase a worktree branch onto main, check it, fast-forward main), the guard that keeps
// commits out of the main checkout, and `swarm work tree list`. Every git call has a timeout.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { mainCheckout } from './paths.ts';
import { lockDir, takeLock } from './lock.ts';
import { failureText, runCheck } from './run-check.ts';
import { gateDir, slotCount, takeSlot } from './test-gate.ts';

/** The live status files: always read and written in the main checkout, committed by the landing command only. */
export const STATUS_FILES = ['status/build-matrix.json', 'status/work-log.jsonl'];
const GIT_MS = 60_000;

export type Out = { ok: boolean; out: string };
/** Runs a command with a timeout; ok is exit status 0. stderr is merged into out. */
export function run(cmd: string, args: string[], cwd: string, opts: { env?: Record<string, string>; timeoutMs?: number } = {}): Out {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: opts.timeoutMs ?? GIT_MS, maxBuffer: 64 << 20, env: { ...process.env, GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0', ...opts.env } });
  const timedOut = r.error && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT';
  return { ok: r.status === 0 && !r.error, out: ((r.stdout ?? '') + (r.stderr ?? '')).trimEnd() + (timedOut ? `\n(timed out after ${(opts.timeoutMs ?? GIT_MS) / 1000} s)` : '') };
}
const git = (cwd: string, args: string[], opts?: { env?: Record<string, string>; timeoutMs?: number }): Out => run('git', args, cwd, opts);
const lines = (s: string): string[] => s.split('\n').map((l) => l.trim()).filter(Boolean);
const real = (p: string): string => { try { return fs.realpathSync(p); } catch { return p; } };

/** Paths with uncommitted changes (tracked or untracked) in a checkout. */
export function dirtyFiles(dir: string): string[] {
  const r = git(dir, ['status', '--porcelain', '-z', '--no-renames']);
  if (!r.ok) throw new Error(`git status failed in ${dir}: ${r.out}`);
  return r.out.split('\0').filter((e) => e.length > 3).map((e) => e.slice(3));
}

/** Paths the tree shares or links from the main checkout, never source. */
const SHARED = /^(node_modules|runtime|\.claude\/worktrees)(\/|$)|(^|\/)\.DS_Store$/;
/** Directories whose files the checks read: ignored files here pass in the tree and fail on main. */
const SOURCE = /^(rig|agent|obs|bridge|charters|playbooks|reflexes|eval|docs|data|githooks|stream|\.claude\/(skills|agents))\//;
const TESTISH = /(^|\/)(tests?|fixtures?|__fixtures__)\//;
/** Ignored files (.gitignore, .git/info/exclude) in a checkout under source paths: testFiles are test or fixture files, others are source. */
export function ignoredFiles(dir: string): { testFiles: string[]; other: string[] } {
  const r = git(dir, ['ls-files', '-o', '-i', '--exclude-standard', '-z']);
  if (!r.ok) throw new Error(`git ls-files failed in ${dir}: ${r.out}`);
  const all = r.out.split('\0').filter((f) => f && !SHARED.test(f) && SOURCE.test(f));
  return { testFiles: all.filter((f) => TESTISH.test(f)), other: all.filter((f) => !TESTISH.test(f)) };
}

/** git notes ref of the landing record: every landed commit is noted with its branch (swarm play candidate reads it). */
export const LAND_NOTES = 'swarm-land';
export type Check = { cmd: string; args: string[] };
/** The checks every landing passes: types, then unit tests. node_modules is the main checkout's. */
export function defaultChecks(main: string): Check[] {
  const tsc = path.join(main, 'node_modules/.bin/tsc');
  return [fs.existsSync(tsc) ? { cmd: tsc, args: ['--noEmit', '-p', '.'] } : { cmd: 'npx', args: ['tsc', '--noEmit', '-p', '.'] }, { cmd: 'npm', args: ['test'] }];
}

export type LandResult = { ok: boolean; reason?: string; files?: string[]; range?: string; commits?: string[]; notes: string[] };

export type LandOpts = {
  cwd: string; dryRun?: boolean; checks?: Check[];
  /** For each check, from its own start: queueing for a test slot and for the landing lock comes before and does not count. */ checkTimeoutMs?: number; lockWaitMs?: number;
  log?: (line: string) => void;
  /** Where to queue for a test slot; by default the repository's gate, and none when the checks are given. */
  testGate?: { dir: string; slots: number; maxWaitMs?: number };
};

/** Lands the branch checked out in the worktree cwd on main. Never throws for an expected refusal: ok false and a reason. */
export async function land(o: LandOpts): Promise<LandResult> {
  const log = o.log ?? (() => {});
  const notes: string[] = [];
  const refuse = (reason: string, files?: string[]): LandResult => ({ ok: false, reason, files, notes });
  const top = git(o.cwd, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return refuse(`${o.cwd} is not in a git repository`);
  const tree = real(top.out);
  const main = real(mainCheckout(tree));
  if (tree === main) return refuse('this is the main checkout: run swarm land inside a worktree (git worktree add ../NAME -b BRANCH)');
  const branch = git(tree, ['symbolic-ref', '--short', 'HEAD']);
  if (!branch.ok) return refuse('the worktree has no branch checked out (detached HEAD)');
  const mainBranch = git(main, ['symbolic-ref', '--short', 'HEAD']);
  if (!mainBranch.ok) return refuse('the main checkout has no branch checked out (detached HEAD)');
  const b = branch.out, m = mainBranch.out;
  if (!o.checks && !(tree + path.sep).startsWith(path.join(main, '.claude/worktrees') + path.sep)) {
    return refuse(`this worktree is outside ${path.join(main, '.claude/worktrees')}, so it has no node_modules and the checks (tsc, npm test) would fail: create it there (git worktree add .claude/worktrees/NAME -b NAME)`);
  }
  const checkMs = o.checkTimeoutMs ?? 10 * 60_000;

  const preflight = (): LandResult | null => {
    const dirty = dirtyFiles(tree);
    if (dirty.length) return refuse(`uncommitted changes in the worktree: commit them first`, dirty);
    const ign = ignoredFiles(tree);
    if (ign.testFiles.length) return refuse('ignored files under test or fixture paths exist here but would not be on main, so the checks pass here and fail there: git add -f PATH or move the fixture', ign.testFiles);
    if (ign.other.length) notes.push(`warning: ignored files under source paths are not committed and not on main: ${ign.other.join(', ')}`);
    const changed = lines(git(tree, ['diff', '--name-only', `${m}...${b}`]).out);
    const status = changed.filter((f) => STATUS_FILES.includes(f));
    if (status.length) return refuse('the branch changes the live status files, which are shared and never branched: restore them (git checkout main -- ...) and commit', status);
    return null;
  };
  const overlap = (): LandResult | null => {
    const changed = new Set(lines(git(tree, ['diff', '--name-only', `${m}...${b}`]).out));
    const hit = dirtyFiles(main).filter((f) => changed.has(f));
    return hit.length ? refuse('the main checkout has uncommitted changes to files the branch changes: the lead must commit or move them', hit) : null;
  };

  if (o.dryRun) {
    const bad = preflight() ?? overlap();
    if (bad) return bad;
    const ahead = Number(git(tree, ['rev-list', '--count', `${m}..${b}`]).out);
    const mt = git(tree, ['merge-tree', '--write-tree', '--name-only', m, b]);
    if (!mt.ok) return refuse('rebasing onto ' + m + ' would conflict', mt.out.split('\n\n')[0].split('\n').slice(1));
    notes.push(`dry run: ${b} has ${ahead} commit(s) ahead of ${m}; it would rebase cleanly. Not run: checks (${(o.checks ?? defaultChecks(main)).map((c) => path.basename(c.cmd) + ' ' + c.args.join(' ')).join('; ')}), fast-forward, status commit`);
    return { ok: true, notes };
  }

  // The test slot is taken before the landing lock, so a landing that queues for tests holds up no other one.
  // npm test below then runs with the gate off.
  const dir = o.testGate?.dir ?? (o.checks ? null : gateDir(tree));
  let slot = () => {};
  let release: () => void;
  try {
    if (dir) slot = await takeSlot({ dir, slots: o.testGate?.slots ?? slotCount(), maxWaitMs: o.testGate?.maxWaitMs, log });
    release = await takeLock(lockDir('land', 'main'), { what: 'another landing', timeoutMs: o.lockWaitMs ?? 15 * 60_000 });
  } catch (e) { slot(); return refuse((e as Error).message); }
  try {
    const bad = preflight();
    if (bad) return bad;
    if (Number(git(tree, ['rev-list', '--count', `${m}..${b}`]).out) === 0) return refuse(`nothing to land: ${b} has no commits ahead of ${m}`);

    log(`rebasing ${b} onto ${m}`);
    const rb = git(tree, ['rebase', m]);
    if (!rb.ok) {
      const conflicts = lines(git(tree, ['diff', '--name-only', '--diff-filter=U']).out);
      git(tree, ['rebase', '--abort']);
      return refuse(`rebase onto ${m} conflicts; the rebase is aborted and ${b} is unchanged: rebase it yourself and resolve`, conflicts.length ? conflicts : lines(rb.out).slice(-5));
    }
    const early = overlap();
    if (early) return early;

    const outFile = path.join(git(main, ['rev-parse', '--path-format=absolute', '--git-common-dir']).out, 'fswarm-land', `${b.replaceAll('/', '-')}.log`);
    fs.rmSync(outFile, { force: true }); // the last landing of this branch
    for (const c of o.checks ?? defaultChecks(main)) {
      const label = `${path.basename(c.cmd)} ${c.args.join(' ')}`;
      log(`running ${label}; output in ${outFile}`);
      const r = await runCheck(c.cmd, c.args, { cwd: tree, outFile, timeoutMs: checkMs, env: { GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0', ...(dir ? { FSWARM_TEST_SLOTS: '0' } : {}), PATH: `${path.join(main, 'node_modules/.bin')}:${process.env.PATH ?? ''}` } });
      if (!r.ok) return refuse(`${label} failed on the rebased branch; main is untouched (${b} is rebased)\n${failureText(r.out)}\nwhole output: ${outFile}`);
    }

    const late = overlap();
    if (late) return late;
    const before = git(main, ['rev-parse', 'HEAD']).out;
    const ff = git(main, ['merge', '--ff-only', b]);
    if (!ff.ok) return refuse(`fast-forward of ${m} failed: ${ff.out}`);

    for (const c of lines(git(main, ['rev-list', `${before}..HEAD`]).out)) {
      const n = git(main, ['notes', `--ref=${LAND_NOTES}`, 'add', '-f', '-m', b, c]);
      if (!n.ok) notes.push(`warning: could not record the landing of ${c.slice(0, 7)}: ${n.out}`);
    }

    // The live status files are committed on main together with what lands.
    const statusLock = await takeLock(lockDir('status', 'live'), { what: 'status files', timeoutMs: 30_000 });
    try {
      const changed = lines(git(main, ['status', '--porcelain', '--', ...STATUS_FILES]).out);
      if (changed.length) {
        const add = git(main, ['add', '--', ...STATUS_FILES]);
        const msg = `Status: live matrix and work log at landing of ${b}`;
        const cm = add.ok ? git(main, ['commit', '-m', msg, '--', ...STATUS_FILES], { env: { FSWARM_LAND: '1' } }) : add;
        notes.push(cm.ok ? 'committed the status files on ' + m : `could not commit the status files: ${cm.out}`);
      }
    } finally { statusLock(); }

    const end = git(main, ['rev-parse', 'HEAD']).out;
    return { ok: true, range: `${before.slice(0, 7)}..${end.slice(0, 7)}`, commits: lines(git(main, ['log', '--oneline', `${before}..${end}`]).out), notes };
  } finally { release(); slot(); }
}

/** The core.hooksPath guard: the versioned githooks directory of the main checkout. */
export type GuardState = { set: boolean; hooksPath: string | null; hook: boolean; message: string };
export function guardStatus(main: string): GuardState {
  const want = path.join(main, 'githooks');
  const cfg = git(main, ['config', '--get', 'core.hooksPath']);
  const hooksPath = cfg.ok ? cfg.out : null;
  const set = hooksPath !== null && real(path.resolve(main, hooksPath)) === real(want);
  let hook = false;
  try { fs.accessSync(path.join(want, 'pre-commit'), fs.constants.X_OK); hook = true; } catch { /* missing or not executable */ }
  const message = set && hook ? `guard is ON: core.hooksPath = ${hooksPath}; commits in the main checkout need swarm land or FSWARM_LEAD_OVERRIDE=1`
    : set ? `guard is set but ${want}/pre-commit is missing or not executable`
    : `guard is OFF: core.hooksPath is ${hooksPath ?? 'not set'}; run: swarm guard set`;
  return { set, hooksPath, hook, message };
}
/** Sets core.hooksPath to the main checkout's githooks directory (an absolute path: worktrees share the setting). */
export function guardSet(main: string): GuardState {
  const r = git(main, ['config', 'core.hooksPath', path.join(main, 'githooks')]);
  if (!r.ok) throw new Error(`git config failed: ${r.out}`);
  return guardStatus(main);
}

export type TreeRow = { path: string; branch: string; isMain: boolean; ahead: number | null; uncommitted: number; lastCommitMs: number; idleMs: number };
/** Every worktree with its unlanded work. idleMs counts from the latest of: last commit, newest uncommitted file, creation. */
export function listTrees(cwd: string, now = Date.now()): TreeRow[] {
  const main = real(mainCheckout(real(git(cwd, ['rev-parse', '--show-toplevel']).out || cwd)));
  const mainBranch = git(main, ['symbolic-ref', '--short', 'HEAD']).out || 'main';
  const porcelain = git(main, ['worktree', 'list', '--porcelain']);
  if (!porcelain.ok) throw new Error(`git worktree list failed: ${porcelain.out}`);
  const rows: TreeRow[] = [];
  for (const block of porcelain.out.split(/\n\n+/)) {
    const wt = /^worktree (.+)$/m.exec(block)?.[1];
    if (!wt || /^bare$/m.test(block)) continue;
    const br = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    const isMain = real(wt) === main;
    const dirty = fs.existsSync(wt) ? dirtyFiles(wt) : [];
    const ct = Number(git(wt, ['log', '-1', '--format=%ct']).out) * 1000 || 0;
    let touched = ct;
    for (const f of dirty) { try { touched = Math.max(touched, fs.statSync(path.join(wt, f)).mtimeMs); } catch { /* deleted file */ } }
    if (!isMain) { try { touched = Math.max(touched, fs.statSync(path.join(wt, '.git')).mtimeMs); } catch { /* none */ } }
    rows.push({ path: wt, branch: br ?? '(detached)', isMain, ahead: isMain || !br ? null : Number(git(main, ['rev-list', '--count', `${mainBranch}..${br}`]).out), uncommitted: dirty.length, lastCommitMs: ct, idleMs: Math.max(0, now - touched) });
  }
  return rows;
}
export const IDLE_WARN_MS = 24 * 3600_000;
/** The warning lines for worktrees untouched for a day. */
export function idleWarnings(rows: TreeRow[]): string[] {
  return rows.filter((r) => !r.isMain && r.idleMs >= IDLE_WARN_MS).map((r) => `warning: ${path.basename(r.path)} (${r.branch}) untouched for ${Math.floor(r.idleMs / 3600_000)}h with ${r.ahead ?? 0} unlanded commit(s) and ${r.uncommitted} uncommitted file(s): land it or remove it (git worktree remove)`);
}
