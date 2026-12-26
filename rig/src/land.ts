// Work isolation: `swarm land` (rebase a worktree branch onto main, check it, fast-forward main), the guard that keeps
// commits out of the main checkout, and `swarm work tree list` and
// `swarm work tree clean`. Every git call has a timeout.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { mainCheckout, writeJson } from './paths.ts';
import { lockDir, takeLock } from './lock.ts';
import { failedTests, failureText, filesAgain, runCheck } from './run-check.ts';
import { gateDir, slotCount, takeSlot } from './test-gate.ts';

/** The live status files: always read and written in the main checkout, committed by the landing command only. */
export const STATUS_FILES = ['status/build-matrix.json', 'status/work-log.jsonl'];
const GIT_MS = 60_000;

export type Out = { ok: boolean; out: string };
/** One check (tsc, npm test) of a landing or a candidate: 6 minutes on a quiet Mac, up to 20 beside a game session and builders. */
export const CHECK_MS = 25 * 60_000;
/** Runs a command with a timeout; ok is exit status 0. stderr is merged into out. */
export function run(cmd: string, args: string[], cwd: string, opts: { env?: Record<string, string>; timeoutMs?: number } = {}): Out {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: opts.timeoutMs ?? GIT_MS, maxBuffer: 64 << 20, env: { ...process.env, GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0', ...opts.env } });
  const timedOut = r.error && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT';
  return { ok: r.status === 0 && !r.error, out: ((r.stdout ?? '') + (r.stderr ?? '')).trimEnd() + (timedOut ? `\n(timed out after ${(opts.timeoutMs ?? GIT_MS) / 1000} s)` : '') };
}
const git = (cwd: string, args: string[], opts?: { env?: Record<string, string>; timeoutMs?: number }): Out => run('git', args, cwd, opts);
export const lines = (s: string): string[] => s.split('\n').map((l) => l.trim()).filter(Boolean);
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
/** What the checks of the last landing were run on: the same content needs them only once (candidate.ts). */
const labels = (cs: Check[]): string[] => cs.map((c) => [path.basename(c.cmd), ...c.args].join(' '));
const checkedFile = (tree: string): string => path.join(git(tree, ['rev-parse', '--path-format=absolute', '--git-common-dir']).out, 'fswarm-land', 'checked.json');
function recordChecked(tree: string, commit: string, checks: Check[], alone: string[]): void {
  const file = checkedFile(tree);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (ignoredFiles(tree).other.length) fs.rmSync(file, { force: true }); // they may have helped the checks to pass, and are nowhere else
  else writeJson(file, { commit, checks: labels(checks), node: process.version, alone });
}
/** The last landing whose checks passed, when these are the same checks and tree holds the same files, the status files aside; alone: its tests that passed only alone. */
export function checkedBefore(tree: string, checks: Check[]): { commit: string; alone: string[] } | undefined {
  let was: { commit?: string; checks?: string[]; node?: string; alone?: string[] };
  try { was = JSON.parse(fs.readFileSync(checkedFile(tree), 'utf8')) as typeof was; } catch { return undefined; }
  if (!was.commit || was.node !== process.version || labels(checks).join('\n') !== was.checks?.join('\n')) return undefined;
  return git(tree, ['diff', '--quiet', was.commit, 'HEAD', '--', '.', ...STATUS_FILES.map((f) => `:(exclude)${f}`)]).ok ? { commit: was.commit, alone: was.alone ?? [] } : undefined;
}

export type Check = { cmd: string; args: string[]; /** The same check for these test files only, one after the other. */ again?: (files: string[]) => Check };
/** The checks every landing passes: types, then unit tests. node_modules is the main checkout's. */
export function defaultChecks(main: string): Check[] {
  const tsc = path.join(main, 'node_modules/.bin/tsc');
  return [fs.existsSync(tsc) ? { cmd: tsc, args: ['--noEmit', '-p', '.'] } : { cmd: 'npx', args: ['tsc', '--noEmit', '-p', '.'] }, { cmd: 'npm', args: ['test'], again: (files) => ({ cmd: 'npm', args: ['test', '--', '--test-concurrency=1', ...files] }) }];
}

/** What is said about tests that needed a run of their own. */
export const aloneText = (tests: string[]): string => `failed in the whole run, passed alone (they depend on time or load, mend them): ${tests.join('; ')}`;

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
  const checkMs = o.checkTimeoutMs ?? CHECK_MS;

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
    const tip = git(tree, ['rev-parse', 'HEAD']).out, alone: string[] = [];
    for (const c of o.checks ?? defaultChecks(main)) {
      const label = `${path.basename(c.cmd)} ${c.args.join(' ')}`;
      log(`running ${label}; output in ${outFile}`);
      const check = (k: Check): Promise<Out> => runCheck(k.cmd, k.args, { cwd: tree, outFile, timeoutMs: checkMs, env: { GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0', ...(dir ? { FSWARM_TEST_SLOTS: '0' } : {}), PATH: `${path.join(main, 'node_modules/.bin')}:${process.env.PATH ?? ''}` } });
      let r = await check(c);
      const files = r.ok || !c.again ? [] : filesAgain(r.out);
      if (files.length) {
        const first = failedTests(r.out);
        log(`${first.length} test(s) failed; running their files once more, alone: ${files.join(' ')}`);
        r = await check(c.again!(files));
        if (r.ok) { alone.push(...first); notes.push(`warning: ${aloneText(first)}`); }
      }
      if (!r.ok) return refuse(`${label} failed on the rebased branch; main is untouched (${b} is rebased)\n${failureText(r.out)}\nwhole output: ${outFile}`);
    }

    // Only what the checks saw lands: they take minutes, and somebody may have worked in the tree meanwhile.
    const now = git(tree, ['rev-parse', b]).out, touched = dirtyFiles(tree);
    if (now !== tip || git(tree, ['rev-parse', 'HEAD']).out !== tip || touched.length) return refuse(`the worktree changed while the checks ran (${touched.length ? 'files edited' : `${b} moved from ${tip.slice(0, 7)} to ${now.slice(0, 7)}`}): land again`, touched);
    recordChecked(tree, tip, o.checks ?? defaultChecks(main), alone);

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

// ----- swarm work tree clean: remove the worktrees whose work has landed and that nobody uses -----
// Few processes (many short-lived ones can freeze this Mac): everything is read with one git call each and decided
// in memory; git status runs only for a tree that no cheap fact has ruled out. One after the other.

export type CleanOpts = { cwd: string; yes?: boolean; unlanded?: boolean; ignored?: boolean; idleHours?: number; now?: number };
export type CleanRow = { path: string; action: 'keep' | 'remove' | 'removed' | 'failed'; reason: string };
export const CLEAN_IDLE_HOURS = 2;

/** A git call that has to succeed, as bytes: file contents are not always UTF-8. A failure or a timeout throws. */
export function call(cwd: string, args: string[], input?: Buffer): { stdout: Buffer; stderr: string } {
  const r = spawnSync('git', args, { cwd, input, timeout: GIT_MS, maxBuffer: 512 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if (r.status !== 0 || r.error) throw new Error(`git ${args.find((a) => !a.startsWith('-'))} failed in ${cwd}: ${r.error?.message ?? String(r.stderr)}`);
  return { stdout: r.stdout, stderr: String(r.stderr).trim() };
}
export const read = (cwd: string, args: string[]): string => call(cwd, args).stdout.toString('utf8');
/** The path as the file system spells it, so that paths differing only in letter case compare equal. */
export const onDisk = (p: string): string => { try { return fs.realpathSync.native(p); } catch { return p; } };
/** Commit hash to patch id, for the non-merge commits git log selects. An empty commit has none. */
export function patchIds(main: string, range: string[]): Map<string, string> {
  const log = call(main, ['log', '-p', '--no-merges', '--no-color', '--no-ext-diff', '--no-textconv', '--full-index', '--format=commit %H', ...range]).stdout;
  // --verbatim: a change of whitespace alone is a change
  return new Map(lines(call(main, ['patch-id', '--verbatim'], log).stdout.toString('utf8')).map((l) => { const [id, hash] = l.split(' '); return [hash, id]; }));
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; } };

/** Which of these locks are held by a process that still runs. A pid with another start time was reused and does not count. */
function liveLocks(cwd: string, reasons: string[]): Set<string> {
  const held = reasons.map((reason) => ({ reason, m: /\bpid (\d+)(?: start ([^)]+))?/.exec(reason) })).filter((h) => h.m && alive(Number(h.m[1])));
  const timed = held.filter((h) => h.m![2]);
  const started = new Map<string, number>();
  if (timed.length) {
    const ps = run('ps', ['-o', 'pid=,lstart=', '-p', timed.map((h) => h.m![1]).join(',')], cwd, { env: { TZ: 'UTC', LC_ALL: 'C' } });
    for (const l of lines(ps.out)) { const m = /^(\d+)\s+(.+)$/.exec(l); if (m) started.set(m[1], Date.parse(m[2] + ' UTC')); }
  }
  return new Set(held.filter(({ m }) => {
    const at = started.get(m![1]);
    if (!m![2] || at === undefined) return true; // no start time to compare: in use
    // the lock may give the time in UTC or in local time
    return [Date.parse(m![2] + ' UTC'), Date.parse(m![2])].some((t) => Number.isNaN(t) || Math.abs(t - at) < 2000);
  }).map((h) => h.reason));
}

/** The trees play sessions run from (session.json root, else the running supervisor's command line, as candidate.ts reads it). */
function sessionTrees(main: string): Map<string, string> {
  const dir = path.join(main, 'runtime/play');
  const out = new Map<string, string>();
  // whatever cannot be read stops the whole command: a session's tree would be unprotected
  const unlessAbsent = <V>(get: () => V): V | undefined => {
    try { return get(); } catch (e) { if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined; throw e; }
  };
  for (const name of unlessAbsent(() => fs.readdirSync(dir)) ?? []) {
    const text = unlessAbsent(() => fs.readFileSync(path.join(dir, name, 'session.json'), 'utf8'));
    if (text === undefined) continue;
    const s = JSON.parse(text) as { root?: string; supervisor?: number };
    let tree = s.root;
    if (!tree && s.supervisor && s.supervisor > 0 && alive(s.supervisor)) {
      const ps = run('ps', ['-ww', '-o', 'command=', '-p', String(s.supervisor)], main);
      tree = ps.ok ? /(\/[^ ]+)\/rig\/src\/cli\.ts/.exec(ps.out)?.[1] : undefined;
      // the path must exist: one with a space in it would be read as another path
      if (!tree || !fs.existsSync(path.join(tree, 'rig/src/cli.ts'))) throw new Error(`play session ${name} is running (pid ${s.supervisor}) but its tree cannot be read from its command line: nothing is cleaned`);
    }
    if (tree) out.set(onDisk(tree), name);
  }
  return out;
}

/** Ignored entries of git status that hold something: a non-empty file outside node_modules and .DS_Store. */
function holds(p: string): boolean {
  const base = path.basename(p);
  if (base === 'node_modules' || base === '.DS_Store') return false;
  const st = fs.lstatSync(p, { throwIfNoEntry: false });
  if (st?.isDirectory()) return fs.readdirSync(p).some((f) => holds(path.join(p, f)));
  return !!st?.isFile() && st.size > 0;
}

/** One git status: where HEAD is, the uncommitted or untracked paths, and the ignored paths with content. */
function treeState(tree: string): { head: string; dirty: string[]; ignored: string[] } {
  // --no-optional-locks: status must not rewrite the index, whose time counts as use of the tree
  const r = call(tree, ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-z', '--no-renames', '--untracked-files=normal', '--ignored']);
  // git exits 0 when it could not look into a directory, and only says so
  if (r.stderr) throw new Error(`git status in ${tree} may be incomplete: ${r.stderr}`);
  const out = r.stdout.toString('utf8').split('\0').filter(Boolean);
  return {
    head: out.find((e) => e.startsWith('# branch.oid '))?.slice(13) ?? '',
    dirty: out.filter((e) => /^[12u?] /.test(e)).map((e) => e.startsWith('? ') ? e.slice(2) : e.split(' ').slice(e[0] === 'u' ? 10 : 8).join(' ')),
    ignored: out.filter((e) => e.startsWith('! ')).map((e) => e.slice(2)).filter((f) => holds(path.join(tree, f))),
  };
}

const some = (files: string[]): string => files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '');
/** Why git status keeps a tree, or undefined. */
function stateReason(st: ReturnType<typeof treeState>, head: string, ignoredOk: boolean): string | undefined {
  if (st.dirty.length) return `uncommitted: ${some(st.dirty)}`;
  if (st.head !== head) return 'HEAD moved while this ran';
  if (st.ignored.length && !ignoredOk) return `ignored files (--ignored removes them): ${some(st.ignored)}`;
  return undefined;
}

/** When the tree was made, or last had something checked out or staged: file times only, no git process. */
function usedMs(tree: string): number {
  const link = path.join(tree, '.git');
  const gitDir = /^gitdir: (.+)$/m.exec(fs.readFileSync(link, 'utf8'))?.[1];
  if (!gitDir) throw new Error(`${link} names no git directory`);
  const dir = path.resolve(tree, gitDir);
  const index = fs.statSync(path.join(dir, 'index'), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return Math.max(fs.statSync(link).mtimeMs, fs.statSync(path.join(dir, 'HEAD')).mtimeMs, index);
}

/** Every worktree but the main checkout, with what happens to it. Without yes nothing changes. */
export function cleanTrees(o: CleanOpts): CleanRow[] {
  const now = o.now ?? Date.now();
  const idleHours = o.idleHours ?? CLEAN_IDLE_HOURS;
  if (!(idleHours >= 0)) throw new Error('--idle-hours needs a number of hours, 0 or more');
  const [top, common] = lines(read(o.cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']));
  const own = onDisk(top);
  const main = onDisk(path.dirname(common));
  const trees = read(main, ['worktree', 'list', '--porcelain']).split(/\n\n+/).flatMap((block) => {
    const wt = /^worktree (.+)$/m.exec(block)?.[1];
    const head = /^HEAD ([0-9a-f]+)$/m.exec(block)?.[1];
    return wt && head ? [{ path: wt, head, branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1], lock: /^locked(?: (.*))?$/m.exec(block) ? (/^locked (.*)$/m.exec(block)?.[1] ?? '') : undefined }] : [];
  });
  const mainTree = trees.find((t) => onDisk(t.path) === main);
  // "landed" means on main: with another branch checked out here, work only on that one would count
  if (mainTree?.branch !== 'main') throw new Error(`the main checkout is not on the branch main (${mainTree?.branch ?? 'no branch checked out'}): nothing is cleaned`);
  const base = mainTree.branch;
  const others = trees.filter((t) => t !== mainTree);
  if (!others.length) return [];

  const heads = [...new Set(others.map((t) => t.head))];
  const committed = new Map(lines(read(main, ['log', '--no-walk', '--format=%H %ct', ...heads])).map((l) => { const [h, t] = l.split(' '); return [h, Number(t) * 1000]; }));
  // the commits the trees have beyond main; a head that is not among them is reachable from main
  const beyond = new Map(lines(read(main, ['log', '--format=%H %at %P', ...heads, `^refs/heads/${base}`])).map((l) => { const [h, at, ...parents] = l.split(' '); return [h, { at: Number(at) * 1000, parents }]; }));
  const ahead = (head: string): string[] => {
    const seen = new Set<string>(), todo = [head];
    for (let h = todo.pop(); h; h = todo.pop()) {
      const c = beyond.get(h);
      if (c && !seen.has(h)) { seen.add(h); todo.push(...c.parents); }
    }
    return [...seen];
  };
  let mine = new Map<string, string>(), onMain = new Set<string>();
  if (beyond.size) {
    mine = patchIds(main, [...heads, `^refs/heads/${base}`]);
    // a commit reaches main as the same patch only after it was written
    const since = new Date(Math.min(...[...beyond.values()].map((c) => c.at)) - 24 * 3600_000);
    onMain = new Set(patchIds(main, [`--since=${since.toISOString()}`, `refs/heads/${base}`]).values());
  }
  /** Commits whose patch is not on main; a merge or an empty commit has no patch and counts. */
  const unlanded = (head: string): number => ahead(head).filter((h) => !onMain.has(mine.get(h) ?? '')).length;

  const sessions = sessionTrees(main);
  const live = liveLocks(main, others.flatMap((t) => t.lock ? [t.lock] : []));
  const rows: CleanRow[] = [];
  for (const t of others) {
    const row = (action: CleanRow['action'], reason: string): void => { rows.push({ path: t.path, action, reason }); };
    const keep = (reason: string): void => row('keep', reason);
    const dir = onDisk(t.path);
    if (dir === own) { keep('the tree this command runs in'); continue; }
    if (!dir.startsWith(path.join(main, '.claude/worktrees') + path.sep)) { keep('outside .claude/worktrees'); continue; }
    if (!fs.existsSync(t.path)) { keep('its directory is gone (git worktree prune)'); continue; }
    const session = sessions.get(dir);
    if (session !== undefined) { keep(`tree of play session ${session}`); continue; }
    if (t.lock !== undefined && !/\bpid \d+/.test(t.lock)) { keep(`locked${t.lock ? ': ' + t.lock : ''}`); continue; }
    if (t.lock !== undefined && live.has(t.lock)) { keep(`in use: ${t.lock}`); continue; }
    let used: number;
    try { used = usedMs(t.path); } catch (e) { keep(`cannot tell when it was last used: ${(e as Error).message}`); continue; }
    const idleMs = now - Math.max(committed.get(t.head) ?? 0, used);
    const idle = `idle ${Math.max(0, Math.floor(idleMs / 3600_000))} h`;
    if (idleMs < idleHours * 3600_000) { keep(`${idle}, under ${idleHours} h`); continue; }
    const left = unlanded(t.head);
    if (left && !o.unlanded) { keep(`not landed: ${left} commit(s)`); continue; }
    if (left && idleMs < IDLE_WARN_MS) { keep(`not landed: ${left} commit(s), ${idle}, under ${IDLE_WARN_MS / 3600_000} h`); continue; }
    const why = `${left ? `not landed: ${left} commit(s)` : 'landed'}, ${idle}`;
    try {
      const kept = stateReason(treeState(t.path), t.head, !!o.ignored);
      if (kept) keep(kept);
      else if (!o.yes) row('remove', why);
      else row('removed', why + removeTree(main, t, { inMain: !beyond.has(t.head), base, ignored: !!o.ignored }));
    } catch (e) { row('failed', (e as Error).message.trim()); }
  }
  return rows;
}

/** Removes one tree without force and returns what else was done. Throws when the tree stays or its branch cannot be deleted. */
function removeTree(main: string, t: { path: string; head: string; branch?: string; lock?: string }, o: { inMain: boolean; base: string; ignored: boolean }): string {
  const changed = stateReason(treeState(t.path), t.head, o.ignored);
  if (changed) throw new Error(`not removed, ${changed}`);
  let done = '';
  // a detached head outside main must stay reachable, also when its patches count as landed
  if (!o.inMain && !t.branch && !read(main, ['for-each-ref', '--count=1', '--contains', t.head, 'refs/heads', 'refs/tags']).trim()) {
    const name = `archive/detached-${t.head.slice(0, 8)}`;
    read(main, ['branch', name, t.head]);
    if (read(main, ['rev-parse', '--verify', `refs/heads/${name}`]).trim() !== t.head) throw new Error(`not removed, ${name} does not hold ${t.head}`);
    done = `; kept as branch ${name}`;
  }
  if (t.lock !== undefined) read(main, ['worktree', 'unlock', t.path]);
  read(main, ['worktree', 'remove', t.path]);
  if (t.branch && t.branch !== o.base) {
    if (!o.inMain) return done + `; branch ${t.branch} stays`;
    try { read(main, ['branch', '-d', t.branch]); } catch (e) { throw new Error(`tree removed, branch ${t.branch} not deleted: ${(e as Error).message.trim()}`); }
    done += `; branch ${t.branch} deleted`;
  }
  return done;
}
