// swarm play candidate: the state to load into a running session. Main, minus the commits of the matrix items that are
// not cleared for loading (swarm work loadable), checked with tsc and the unit tests. Every git call has a timeout.
import fs from 'node:fs';
import path from 'node:path';
import { aloneText, CHECK_MS, checkedBefore, defaultChecks, run, LAND_NOTES, type Check, type Out } from './land.ts';
import type { Item } from './matrix.ts';
import { writeJson } from './paths.ts';
import { failedTests, failureText, filesAgain } from './run-check.ts';

export type Commit = { hash: string; subject: string; body: string; branch?: string };
export type Left = { item: string; title: string; why: string; commits: string[] };
export type Candidate = { hash: string; running: string; main: string; fresh: string[]; left: Left[]; direct: string[]; allowed: string[]; warnings: string[] };
export type CandidateOpts = { main: string; tree: string; running: string; items: Item[]; without?: string[]; allow?: string[]; checks?: Check[]; /** For the checks. */ env?: Record<string, string>; log?: (l: string) => void };

const git = (cwd: string, args: string[]): string => {
  const r = run('git', args, cwd);
  if (!r.ok) throw new Error(`git ${args.join(' ')} failed: ${r.out}`);
  return r.out;
};

/** The commits of a range, oldest first, each with the branch that landed it: swarm land's note; for landings
 *  from before the notes, main's reflog, else the next "Status: ... at landing of BRANCH" commit. */
function commits(main: string, range: string[]): Commit[] {
  const out = git(main, ['log', '--reverse', '--topo-order', `--notes=${LAND_NOTES}`, '--format=%H%x1f%s%x1f%b%x1f%N%x1e', ...range]);
  const all = out.split('\x1e').map((e) => e.replace(/^\n/, '')).filter((e) => /^[0-9a-f]{40}\x1f/.test(e)).map((e): Commit => { // git's warnings (no notes ref yet) follow the last record
    const [hash, subject, body, note] = e.split('\x1f');
    return { hash, subject, body, branch: note?.trim() || undefined };
  });
  // main's reflog holds every landing's fast-forward and the branch's tip then, also one without a status commit
  const tips = new Map([...run('git', ['log', '-g', '--format=%H %gs', 'HEAD'], main).out.matchAll(/^([0-9a-f]{40}) merge (\S+): Fast-forward$/gm)].map((m) => [m[1], m[2]]));
  let pending: Commit[] = [];
  for (const c of all) {
    const status = /^Status: live matrix and work log at landing of (\S+)/.exec(c.subject)?.[1];
    if (!status) pending.push(c);
    const landed = tips.get(c.hash) ?? status;
    if (!landed) continue;
    // where the landing has notes, a commit without one was made directly on main: it belongs to no landing
    if (!pending.some((p) => p.branch)) for (const p of pending) p.branch = landed;
    pending = [];
  }
  return all.filter((c) => !c.subject.startsWith('Status: '));
}

/** The matrix item of a branch: the same name, else the longest item id the branch extends with "-...". */
export function itemOf(branch: string | undefined, items: Item[]): Item | undefined {
  if (!branch) return undefined;
  return items.filter((i) => branch === i.id || branch.startsWith(i.id + '-')).sort((a, b) => b.id.length - a.id.length)[0];
}

const reverted = (c: Commit): string | undefined => /This reverts commit ([0-9a-f]{40})/.exec(c.body)?.[1];

/** Builds the candidate in the worktree at tree (made anew). Throws on a revert conflict or a failed check. */
export function buildCandidate(o: CandidateOpts): Candidate {
  const log = o.log ?? (() => {});
  const head = git(o.main, ['rev-parse', 'HEAD']);
  const running = git(o.main, ['rev-parse', '--verify', `${o.running}^{commit}`]);
  const base = git(o.main, ['merge-base', running, head]);
  const warnings: string[] = [];

  // What the running state left out: reverts it holds that main does not. Those come up for loading again.
  const gone = new Set<string>();
  for (const c of commits(o.main, [`${head}..${running}`])) {
    const x = reverted(c);
    if (x) gone.add(x);
    else warnings.push(`the running state has a commit that is not on main and will be dropped: ${c.hash.slice(0, 7)} ${c.subject}`);
  }
  const older = gone.size ? commits(o.main, [base]).filter((c) => gone.has(c.hash)) : [];
  let consider = [...older, ...commits(o.main, [`${base}..${head}`])];
  // A commit already reverted on main, together with its revert, changes nothing: neither is reverted here.
  for (const r of [...consider].reverse()) {
    const x = reverted(r);
    if (x && consider.includes(r) && consider.some((c) => c.hash === x)) consider = consider.filter((c) => c !== r && c.hash !== x);
  }

  const without = o.without ?? [];
  const left = new Map<string, Left>();
  const fresh = new Map<string, { title: string; n: number }>();
  const revert: { commit: Commit; item: string }[] = [];
  const direct: string[] = [];
  const unmatched = new Map<string, number>();
  for (const c of consider) {
    if (!c.branch) { direct.push(`${c.hash.slice(0, 7)} ${c.subject}`); continue; }
    const item = itemOf(c.branch, o.items);
    const why = !item ? undefined
      : without.includes(item.id) ? '--without'
      : item.loadable !== true ? 'not cleared (swarm work loadable)'
      : item.loadableAt && !run('git', ['merge-base', '--is-ancestor', c.hash, item.loadableAt], o.main).ok ? 'landed after it was cleared'
      : undefined;
    if (item && why) {
      const l = left.get(item.id) ?? { item: item.id, title: item.title, why, commits: [] };
      l.why = why; l.commits.push(c.hash); left.set(item.id, l);
      revert.push({ commit: c, item: item.id });
    } else {
      if (!item) { unmatched.set(c.branch, (unmatched.get(c.branch) ?? 0) + 1); continue; }
      const f = fresh.get(item.id) ?? { title: item.title, n: 0 };
      f.n++; fresh.set(item.id, f);
    }
  }
  for (const w of without) if (!left.has(w)) throw new Error(`--without ${w}: no commit of ${w} is new against the running state`);
  const allow = o.allow ?? [];
  for (const b of allow) if (!unmatched.has(b)) throw new Error(`--allow ${b}: no new landing of ${b} without a matrix item`);
  const uncleared = [...unmatched].filter(([b]) => !allow.includes(b));
  if (uncleared.length) {
    throw new Error(`landings of no matrix item, not cleared:\n${uncleared.map(([b, n]) => `  ${b} (${n} commit${n > 1 ? 's' : ''})`).join('\n')}\nload them with --allow ${uncleared.map(([b]) => b).join(' ')}, or add a matrix item of that name`);
  }

  if (fs.existsSync(o.tree)) git(o.main, ['worktree', 'remove', '--force', o.tree]);
  git(o.main, ['worktree', 'prune']);
  git(o.main, ['worktree', 'add', '--detach', o.tree, head]);
  for (const { commit, item } of revert.reverse()) {
    const r = run('git', ['revert', '--no-edit', commit.hash], o.tree);
    if (r.ok) continue;
    const files = run('git', ['diff', '--name-only', '--diff-filter=U'], o.tree).out.split('\n').filter(Boolean);
    run('git', ['revert', '--abort'], o.tree);
    if (!files.length) throw new Error(`revert of ${commit.hash.slice(0, 7)} (${item}) failed: ${r.out}`);
    throw new Error(`revert conflict: ${commit.hash.slice(0, 7)} of ${item} (${commit.subject}) in ${files.join(', ')}; clear ${item}, or leave out the items that build on it (--without)`);
  }
  const checks = o.checks ?? defaultChecks(o.main), landed = checkedBefore(o.tree, checks);
  if (landed) log(`the same files passed at the last landing (${landed.commit.slice(0, 7)}): checks not run again`);
  if (landed?.alone.length) warnings.push(aloneText(landed.alone));
  for (const c of landed ? [] : checks) {
    const label = `${path.basename(c.cmd)} ${c.args.join(' ')}`;
    log(`running ${label}`);
    const check = (k: Check): Out => run(k.cmd, k.args, o.tree, { timeoutMs: CHECK_MS, env: { ...o.env, PATH: `${path.join(o.main, 'node_modules/.bin')}:${process.env.PATH ?? ''}` } });
    let r = check(c);
    const files = r.ok || !c.again ? [] : filesAgain(r.out);
    if (files.length) {
      const first = failedTests(r.out);
      log(`${first.length} test(s) failed; running their files once more, alone: ${files.join(' ')}`);
      r = check(c.again!(files));
      if (r.ok) warnings.push(aloneText(first));
    }
    if (!r.ok) throw new Error(`${label} failed on the candidate:\n${failureText(r.out)}`);
  }
  return {
    hash: git(o.tree, ['rev-parse', 'HEAD']), running, main: head, warnings, left: [...left.values()], direct,
    allowed: [...unmatched].map(([b, n]) => `${b} (${n} commit${n > 1 ? 's' : ''})`),
    fresh: [...fresh].map(([id, f]) => `${id}: ${f.title} (${f.n} commit${f.n > 1 ? 's' : ''})`),
  };
}

export function candidateLines(c: Candidate, name: string): string[] {
  return [
    `new against the running state ${c.running.slice(0, 7)}:`, ...(c.fresh.length ? c.fresh.map((l) => '  ' + l) : ['  nothing']),
    'left out:', ...(c.left.length ? c.left.map((l) => `  ${l.item}: ${l.why} (${l.commits.length} commit${l.commits.length > 1 ? 's' : ''})`) : ['  nothing']),
    ...(c.allowed.length ? ['no matrix item, not cleared, loaded by --allow:', ...c.allowed.map((l) => '  ' + l)] : []),
    ...(c.direct.length ? ['direct commits on main (no landing record, loaded):', ...c.direct.map((l) => '  ' + l)] : []),
    ...c.warnings.map((w) => 'warning: ' + w),
    `candidate ${c.hash.slice(0, 12)} passed tsc and the unit tests. Load it: ./swarm play reload --name ${name} --to ${c.hash.slice(0, 12)}`,
  ];
}

/** Keeps the last tested candidate in file: removed when a build starts, written only when it passed. */
export function recordCandidate(file: string, build: () => Candidate): Candidate {
  fs.rmSync(file, { force: true });
  const c = build();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, { hash: c.hash, running: c.running, main: c.main, at: new Date().toISOString() });
  return c;
}

/** For a reload --to that fails: puts the session worktree back to where it was; says so, throws when it cannot. */
export function treeRestorer(r: { tree: string; commit: string } | undefined): (() => string) | undefined {
  return r && (() => {
    git(r.tree, ['checkout', '-q', '--detach', r.commit]);
    return `session worktree put back to ${r.commit.slice(0, 7)}`;
  });
}

/** One line on the loadable mark of an item that has a landing on main; nothing for an item without one. */
export function loadableLine(main: string, item: Item, items: Item[]): string | undefined {
  if (!commits(main, ['HEAD']).some((c) => itemOf(c.branch, items)?.id === item.id)) return undefined;
  return item.loadable === true
    ? `${item.id}: marked loadable${item.loadableAt ? ` at ${item.loadableAt.slice(0, 7)}; later landings are not covered` : ''}`
    : `${item.id}: landed but not marked loadable (swarm work loadable ${item.id} yes|no)`;
}

/** The worktree a session's supervisor runs from: its record, else the path on its command line. */
export function sessionTree(root: string | undefined, command: string | undefined): string {
  const found = root ?? /(\/[^ ]+)\/rig\/src\/cli\.ts/.exec(command ?? '')?.[1];
  if (!found) throw new Error('cannot tell which checkout the session runs from (no running supervisor with a full path)');
  return found;
}

/** Moves the session worktree to a tested candidate; returns the hash it was at. Never moves the main checkout. */
export function moveSession(tree: string, main: string, tested: string | undefined, to: string): string {
  if (!tested || to.length < 7 || !tested.startsWith(to)) throw new Error(`${to} was not tested by swarm play candidate (last tested: ${tested?.slice(0, 12) ?? 'none'}): nothing moved`);
  if (fs.realpathSync(tree) === fs.realpathSync(main)) throw new Error('the session runs from the main checkout, which is never moved: nothing moved');
  const dirty = git(tree, ['status', '--porcelain', '--untracked-files=no']);
  if (dirty) throw new Error(`the session worktree ${tree} has uncommitted changes: nothing moved\n${dirty}`);
  const before = git(tree, ['rev-parse', 'HEAD']);
  git(tree, ['checkout', '-q', '--detach', tested]);
  return before;
}
