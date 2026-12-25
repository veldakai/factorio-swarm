// swarm work branch clean: delete stale git branches after a verified bundle backup.
// The companion of swarm work tree clean: a failed or unclear git answer keeps the branch or stops the run.
// Few git processes, one after the other: one list of refs, one commit graph, one log each for the patch ids of
// the branches and of main, one read of main's lines, and at most one diff for each branch still undecided.
import fs from 'node:fs';
import path from 'node:path';
import { LAND_NOTES, call, lines, onDisk, patchIds, read } from './land.ts';

export type BranchCleanOpts = { cwd: string; yes?: boolean; idleHours?: number; now?: number };
/** unlanded: work that is nowhere else, to be finished or dropped. */
export type BranchRow = { branch: string; hash: string; action: 'keep' | 'remove' | 'removed'; kind: 'stale' | 'young' | 'checked-out' | 'unlanded' | 'unknown'; reason: string };
export type BranchCleanResult = { rows: BranchRow[]; bundle?: string };
export const BRANCH_IDLE_HOURS = 24;
const SHARE = 0.8, MIN_LINES = 20, LONGER_THAN = 12;

type Branch = { name: string; ref: string; hash: string; at: number };

/** item and round of a name: item, item-2, item-3. Undefined for item-2a, which is no round. */
function round(name: string): { item: string; n: number } | undefined {
  if (/-\d+[a-z]+$/i.test(name)) return undefined;
  // at most three digits: a longer number is a date or a hash, not a round
  const m = /^(.+)-(\d{1,3})$/.exec(name);
  return m ? { item: m[1], n: Number(m[2]) } : { item: name, n: 1 };
}

/** The lines a diff adds, trimmed, that are long enough to tell something. */
function addedLines(diff: string): string[] {
  const out: string[] = [];
  let hunk = false;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) hunk = false;
    else if (l.startsWith('@@')) hunk = true;
    else if (hunk && l.startsWith('+')) { const t = l.slice(1).trim(); if (t.length > LONGER_THAN) out.push(t); }
  }
  return out;
}

/**
 * Branches in use: checked out in a worktree, or being rebased or bisected there (the head is then detached).
 * Keyed in lower case: on a file system that ignores letter case, checkout LOW puts a tree on the branch low.
 */
function inUse(main: string, common: string): { mainBranch?: string; used: Map<string, string> } {
  const used = new Map<string, string>();
  let mainBranch: string | undefined;
  for (const block of read(main, ['worktree', 'list', '--porcelain']).split(/\n\n+/)) {
    const wt = /^worktree (.+)$/m.exec(block)?.[1];
    const br = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    if (wt && br) used.set(br.toLowerCase(), `checked out in ${wt}`);
    if (wt && onDisk(wt) === main) mainBranch = br;
  }
  const admin = path.join(common, 'worktrees');
  const dirs = [common, ...(fs.existsSync(admin) ? fs.readdirSync(admin).map((d) => path.join(admin, d)) : [])];
  for (const dir of dirs) {
    for (const file of ['rebase-merge/head-name', 'rebase-apply/head-name', 'BISECT_START']) {
      const p = path.join(dir, file);
      if (fs.existsSync(p)) used.set(fs.readFileSync(p, 'utf8').trim().replace(/^refs\/heads\//, '').toLowerCase(), 'being rebased or bisected');
    }
  }
  return { mainBranch, used };
}

/** Writes the branches beyond main into one new bundle and proves that it holds each of them. Throws otherwise. */
function backup(main: string, branches: Branch[], now: number): string {
  const d = new Date(now), two = (x: number): string => String(x).padStart(2, '0');
  const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
  const file = path.join(main, 'runtime/keep', `branches-removed-${stamp}.bundle`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) throw new Error(`${file} exists and is never overwritten: nothing deleted`);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    call(main, ['bundle', 'create', tmp, '--stdin'], Buffer.from(['^refs/heads/main', ...branches.map((b) => b.ref)].join('\n') + '\n'));
    read(main, ['bundle', 'verify', tmp]);
    const held = new Set(lines(read(main, ['bundle', 'list-heads', tmp])));
    const missing = branches.filter((b) => !held.has(`${b.hash} ${b.ref}`));
    if (missing.length) throw new Error(`the bundle does not hold ${missing.map((b) => b.name).join(', ')} at the listed commit: nothing deleted`);
    fs.linkSync(tmp, file); // fails rather than replaces
  } finally { fs.rmSync(tmp, { force: true }); }
  return file;
}

/** Every branch but main, with what happens to it. Without yes nothing changes. */
export function cleanBranches(o: BranchCleanOpts): BranchCleanResult {
  const now = o.now ?? Date.now();
  const idleHours = o.idleHours ?? BRANCH_IDLE_HOURS;
  if (!(idleHours >= 0)) throw new Error('--idle-hours needs a number of hours, 0 or more');
  const common = onDisk(read(o.cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());
  const main = path.dirname(common);
  const { mainBranch, used } = inUse(main, common);
  // "stale" means measured against main: with another branch checked out here, main may not be what is current
  if (mainBranch !== 'main') throw new Error(`the main checkout is not on the branch main (${mainBranch ?? 'no branch checked out'}): nothing is cleaned`);

  const branches: Branch[] = lines(read(main, ['for-each-ref', '--format=%(refname) %(objectname) %(committerdate:unix) %(symref)', 'refs/heads']))
    .map((l) => l.split(' '))
    .filter(([ref, , , symref]) => ref !== 'refs/heads/main' && !symref)
    .map(([ref, hash, at]) => ({ name: ref.slice('refs/heads/'.length), ref, hash, at: Number(at) * 1000 }));
  if (!branches.length) return { rows: [] };

  // the commits beyond main, children before parents; a tip that is not among them is in main
  const tips = [...new Set(branches.map((b) => b.hash))];
  const graph = new Map(lines(read(main, ['log', '--topo-order', '--format=%H %at %P', ...tips, '^refs/heads/main']))
    .map((l, order) => { const [h, at, ...parents] = l.split(' '); return [h, { at: Number(at) * 1000, parents, order }]; }));
  const ahead = (tip: string): Set<string> => {
    const seen = new Set<string>(), todo = [tip];
    for (let h = todo.pop(); h; h = todo.pop()) {
      const c = graph.get(h);
      if (c && !seen.has(h)) { seen.add(h); todo.push(...c.parents); }
    }
    return seen;
  };
  let mine = new Map<string, string>(), onMain = new Set<string>();
  if (graph.size) {
    mine = patchIds(main, [...tips, '^refs/heads/main']);
    // a commit reaches main as the same patch only after it was written
    const since = new Date(Math.min(...[...graph.values()].map((c) => c.at)) - 24 * 3600_000);
    onMain = new Set(patchIds(main, [`--since=${since.toISOString()}`, 'refs/heads/main']).values());
  }

  const done = new Map<Branch, BranchRow>();
  const keptTips: { name: string; commits: Set<string> }[] = [];
  const hours = (b: Branch): number => Math.max(0, Math.floor((now - b.at) / 3600_000));
  const keep = (b: Branch, kind: BranchRow['kind'], reason: string): void => {
    done.set(b, { branch: b.name, hash: b.hash, action: 'keep', kind, reason });
    keptTips.push({ name: b.name, commits: ahead(b.hash) });
  };
  const stale = (b: Branch, why: string): void => {
    if (graph.has(b.hash) && now - b.at < idleHours * 3600_000) keep(b, 'young', `${why}, but the last commit is ${hours(b)} h old, under ${idleHours} h`);
    else done.set(b, { branch: b.name, hash: b.hash, action: 'remove', kind: 'stale', reason: why });
  };

  // a later round that is in main counts only when the landing record names it: a branch just cut from main is in main too
  let landed: Set<string> | undefined;
  const hasLanded = (name: string): boolean => (landed ??= new Set(lines(read(main, ['log', `--notes=${LAND_NOTES}`, '--format=%N', 'refs/heads/main'])))).has(name);

  for (const b of branches) {
    const where = used.get(b.name.toLowerCase());
    if (where) { keep(b, 'checked-out', where); continue; }
    if (!graph.has(b.hash)) { stale(b, 'fully in main'); continue; }
    if ([...ahead(b.hash)].every((h) => onMain.has(mine.get(h) ?? ''))) { stale(b, 'every commit is in main as the same patch'); continue; }
    const mineRound = round(b.name);
    const later = mineRound && branches.find((x) => { const r = round(x.name); return r && r.item === mineRound.item && r.n > mineRound.n && x.at >= b.at && (graph.has(x.hash) || hasLanded(x.name)); });
    if (later) stale(b, `older round, ${later.name} is later`);
  }

  // Descendants first, so that what contains a branch is decided before it and needs no diff of its own.
  const open = branches.filter((b) => !done.has(b)).sort((a, b) => graph.get(a.hash)!.order - graph.get(b.hash)!.order);
  let inMain: Set<string> | undefined;
  for (const b of open) {
    const container = keptTips.find((k) => k.commits.has(b.hash));
    if (container) { stale(b, `contained in ${container.name}, which is kept`); continue; }
    let added: string[];
    try {
      added = addedLines(read(main, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '-U0', `refs/heads/main...${b.hash}`]));
    } catch (e) { keep(b, 'unknown', `cannot be compared with main: ${(e as Error).message.trim()}`); continue; }
    inMain ??= new Set(read(main, ['grep', '-h', '-I', '--no-color', '--no-line-number', '--no-column', '-e', '', 'refs/heads/main']).split('\n').map((l) => l.trim()));
    // U+FFFD stands for any byte that is not UTF-8, so such a line cannot be told from another: never found
    const found = added.filter((l) => !l.includes('\u{FFFD}') && inMain!.has(l)).length;
    const share = added.length ? Math.floor(100 * found / added.length) : 0;
    const measured = `${share}% of ${added.length} added line(s) in main`;
    if (found >= MIN_LINES && found >= SHARE * added.length) stale(b, `landed in another form: ${measured}`);
    else keep(b, 'unlanded', `${hours(b)} h old, ${ahead(b.hash).size} commit(s) beyond main, ${measured}`);
  }

  const rows = branches.map((b) => done.get(b)!);
  const gone = branches.filter((b) => done.get(b)!.action === 'remove');
  if (!o.yes || !gone.length) return { rows };

  const beyond = gone.filter((b) => graph.has(b.hash));
  const bundle = beyond.length ? backup(main, beyond, now) : undefined;
  const taken = inUse(main, common).used;
  const busy = gone.filter((b) => taken.has(b.name.toLowerCase()));
  if (busy.length) throw new Error(`${busy.map((b) => b.name).join(', ')} came into use while this ran: nothing deleted`);
  // one transaction: a branch that moved meanwhile fails all of it
  call(main, ['update-ref', '--stdin'], Buffer.from(gone.map((b) => `delete ${b.ref} ${b.hash}\n`).join('')));
  for (const b of gone) done.get(b)!.action = 'removed';
  return { rows, bundle };
}
