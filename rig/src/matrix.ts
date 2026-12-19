// The build matrix (status/build-matrix.json): read, validate, change one item, summarise.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.ts';

export const STATES = ['todo', 'doing', 'done', 'blocked'] as const;
export type State = (typeof STATES)[number];
export type Item = { id: string; title: string; state: State; note?: string; changed?: string };
export type Matrix = {
  project: string;
  updated: string;
  states: string[];
  stages: { id: string; title: string; goal: string }[];
  tracks: { id: string; title: string }[];
  cells: { track: string; stage: string; items: Item[] }[];
};

/** The matrix file; FSWARM_MATRIX overrides it (used by tests and demos). */
export const matrixPath = () => process.env.FSWARM_MATRIX ?? path.join(ROOT, 'status/build-matrix.json');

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

export const readMatrix = (file = matrixPath()): Matrix => parseMatrix(fs.readFileSync(file, 'utf8'));

/** Writes through a temp file and a rename, so a failed write cannot leave a truncated matrix. */
export function writeMatrix(m: Matrix, file = matrixPath()): void {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2) + '\n');
  fs.renameSync(tmp, file);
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

export function progress(m: Matrix): { done: number; total: number } {
  const all = allItems(m);
  return { done: all.filter((l) => l.item.state === 'done').length, total: all.length };
}
