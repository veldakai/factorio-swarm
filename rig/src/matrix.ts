// The build matrix (status/build-matrix.json): read, validate, change one item, summarise.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { STATUS_DIR } from './paths.ts';
import { lockDir, takeLock } from './lock.ts';

export const STATES = ['todo', 'doing', 'done', 'blocked'] as const;
export type State = (typeof STATES)[number];
export type Item = { id: string; title: string; state: State; note?: string; changed?: string; /** Cleared for loading into a running session (swarm work loadable), and the main commit at that time. */ loadable?: boolean; loadableAt?: string };
export type Matrix = {
  project: string;
  updated: string;
  states: string[];
  stages: { id: string; title: string; goal: string }[];
  tracks: { id: string; title: string }[];
  cells: { track: string; stage: string; items: Item[] }[];
};

/** The matrix file; FSWARM_MATRIX overrides it (used by tests and demos). */
export const matrixPath = () => process.env.FSWARM_MATRIX ?? path.join(STATUS_DIR, 'build-matrix.json');

export const isState = (s: string): s is State => (STATES as readonly string[]).includes(s);

/** Parses and checks the matrix; throws a one-line error naming the first problem. */
export function parseMatrix(text: string): Matrix {
  let m: Matrix;
  try {
    m = JSON.parse(text) as Matrix;
  } catch (e) {
    throw new Error(`build matrix is not valid JSON: ${(e as Error).message}`);
  }
  if (!m || !Array.isArray(m.stages) || !Array.isArray(m.tracks) || !Array.isArray(m.cells)) throw new Error('build matrix needs stages, tracks and cells');
  const stages = new Set(m.stages.map((s) => s.id));
  const tracks = new Set(m.tracks.map((t) => t.id));
  const ids = new Set<string>();
  for (const c of m.cells) {
    if (!tracks.has(c.track)) throw new Error(`build matrix: cell has unknown track ${c.track}`);
    if (!stages.has(c.stage)) throw new Error(`build matrix: cell has unknown stage ${c.stage}`);
    for (const i of c.items) {
      if (!i.id || !i.title) throw new Error(`build matrix: item in ${c.track}/${c.stage} needs id and title`);
      if (!isState(i.state)) throw new Error(`build matrix: item ${i.id} has unknown state ${i.state}`);
      if (ids.has(i.id)) throw new Error(`build matrix: duplicate item id ${i.id}`);
      ids.add(i.id);
    }
  }
  return m;
}

/** Runs fn holding the lock on the two live status files (matrix and work log), so two commands never interleave a read and a write. */
export async function withStatusLock<T>(fn: () => T): Promise<T> {
  const release = await takeLock(lockDir('status', 'live'), { what: 'status files', timeoutMs: 30_000 });
  try { return fn(); } finally { release(); }
}

export const readMatrix = (file = matrixPath()): Matrix => parseMatrix(fs.readFileSync(file, 'utf8'));

/** Writes through a temp file and a rename, so a failed write cannot leave a truncated matrix. The temp name is unique per call, so two processes writing at once do not share it; a failed attempt is retried once. */
export function writeMatrix(m: Matrix, file = matrixPath()): void {
  const text = JSON.stringify(m, null, 2) + '\n';
  for (let attempt = 0; ; attempt++) {
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      if (attempt >= 1) throw e;
    }
  }
}

/** Local date as YYYY-MM-DD. */
export function today(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export type Located = { item: Item; track: string; stage: string };

export function allItems(m: Matrix): Located[] {
  return m.cells.flatMap((c) => c.items.map((item) => ({ item, track: c.track, stage: c.stage })));
}

export function listItems(m: Matrix, state?: State): Located[] {
  return allItems(m).filter((l) => !state || l.item.state === state);
}

/** Sets an item's state (and its note when given; an empty note removes it) and the change dates. Mutates `m`. */
export function setItemState(m: Matrix, id: string, state: string, opts: { note?: string; today?: string } = {}): Item {
  if (!isState(state)) throw new Error(`unknown state ${state} (use ${STATES.join(', ')})`);
  const found = allItems(m).find((l) => l.item.id === id);
  if (!found) throw new Error(`unknown item ${id} (see: swarm matrix list)`);
  const date = opts.today ?? today();
  found.item.state = state;
  found.item.changed = date;
  if (opts.note !== undefined) {
    if (opts.note === '') delete found.item.note;
    else found.item.note = opts.note;
  }
  m.updated = date;
  return found.item;
}

/** Adds a new item to the cell of its track and stage (made when missing). One-line errors; mutates `m`. */
export function addItem(m: Matrix, id: string, opts: { track: string; stage: string; title: string; state?: string; today?: string }): Item {
  const state = opts.state ?? 'todo';
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`item id ${id} must be lower case letters, digits and dashes`);
  if (!opts.title.trim()) throw new Error('--title must not be empty');
  if (!m.tracks.some((t) => t.id === opts.track)) throw new Error(`unknown track ${opts.track} (use ${m.tracks.map((t) => t.id).join(', ')})`);
  if (!m.stages.some((s) => s.id === opts.stage)) throw new Error(`unknown stage ${opts.stage} (use ${m.stages.map((s) => s.id).join(', ')})`);
  if (!isState(state)) throw new Error(`unknown state ${state} (use ${STATES.join(', ')})`);
  if (allItems(m).some((l) => l.item.id === id)) throw new Error(`item ${id} already exists`);
  const date = opts.today ?? today();
  const item: Item = { id, title: opts.title.trim(), state, changed: date };
  let cell = m.cells.find((c) => c.track === opts.track && c.stage === opts.stage);
  if (!cell) m.cells.push((cell = { track: opts.track, stage: opts.stage, items: [] }));
  cell.items.push(item);
  m.updated = date;
  return item;
}

/** The reviewer's mark: cleared covers what main holds at that time (at), not what lands later. Mutates `m`. */
export function setLoadable(m: Matrix, id: string, yes: boolean, at: string): Item {
  const found = allItems(m).find((l) => l.item.id === id);
  if (!found) throw new Error(`unknown item ${id} (see: swarm matrix list)`);
  found.item.loadable = yes;
  if (yes) found.item.loadableAt = at; else delete found.item.loadableAt;
  m.updated = today();
  return found.item;
}

export function progress(m: Matrix): { done: number; total: number } {
  const all = allItems(m);
  return { done: all.filter((l) => l.item.state === 'done').length, total: all.length };
}
