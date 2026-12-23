// What lets the loader do only the new work: append-only files are read from where the last pass
// stopped, other files only when their size or mtime changed, and only new or changed rows are written.
// All of it lives in memory: a restarted loader reads everything once and the upserts keep rows unique.
import fs from 'node:fs';
import type { Row, TableSpec } from './sqlgen.ts';

type Stamp = { ino: number; size: number; mtimeMs: number };
const same = (a: Stamp, b: Stamp): boolean => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;

/** A value made from a whole file, made again only when the file's size, mtime or inode changed. */
export function stamped<T>(load: (file: string) => T): (file: string) => T {
  const seen = new Map<string, { stamp: Stamp; value: T }>();
  return (file) => {
    const stamp = fs.statSync(file);
    const hit = seen.get(file);
    if (hit && same(hit.stamp, stamp)) return hit.value;
    const value = load(file);
    seen.set(file, { stamp, value });
    return value;
  };
}

const CHUNK = 4 << 20;
const CHECK = 64; // bytes before the offset that must still be there for a longer file to count as appended to
type Seen<S> = { stamp: Stamp; offset: number; check: Buffer; state: S; version: number };

/**
 * Folds the complete lines of an append-only file into a state, reading only what was appended since the last
 * call. A half-written last line waits for its newline. A file that shrank, was replaced or rewritten, or whose
 * state can no longer grow, is read from the start into a new state. version moves whenever the state does.
 */
export function tail<S>(make: () => S, feed: (state: S, lines: string) => void, canGrow: (state: S) => boolean = () => true): (file: string) => { state: S; version: number; mtimeMs: number } {
  const seen = new Map<string, Seen<S>>();
  let versions = 0;
  return (file) => {
    const stamp = fs.statSync(file);
    let s = seen.get(file);
    const out = (x: Seen<S>) => ({ state: x.state, version: x.version, mtimeMs: x.stamp.mtimeMs });
    if (s && same(s.stamp, stamp)) return out(s);
    const fd = fs.openSync(file, 'r');
    try {
      const appended = !!s && s.stamp.ino === stamp.ino && stamp.size > s.stamp.size && canGrow(s.state) && read(fd, s.offset - s.check.length, s.check.length).equals(s.check);
      if (!appended) s = { stamp, offset: 0, check: Buffer.alloc(0), state: make(), version: ++versions };
      const x = s!;
      let rest: Buffer = Buffer.alloc(0);
      for (let at = x.offset; at < stamp.size;) {
        const got = read(fd, at, Math.min(CHUNK, stamp.size - at));
        if (!got.length) break;
        at += got.length;
        const buf = rest.length ? Buffer.concat([rest, got]) : got;
        const end = buf.lastIndexOf(10) + 1;
        rest = buf.subarray(end);
        if (!end) continue;
        feed(x.state, buf.toString('utf8', 0, end));
        x.offset += end;
        x.check = Buffer.from(buf.subarray(Math.max(0, end - CHECK), end));
        x.version = ++versions;
      }
      x.stamp = stamp;
      seen.set(file, x);
      return out(x);
    } catch (e) {
      seen.delete(file); // a state fed only in part is not kept
      throw e;
    } finally { fs.closeSync(fd); }
  };
}

function read(fd: number, position: number, length: number): Buffer {
  const b = Buffer.alloc(length);
  return b.subarray(0, fs.readSync(fd, b, 0, length, position));
}

export type Delta = { rows: Row[]; scopes: (scopeCol: string) => Row[]; changed: boolean };
type Kept = { row: Row; json: string };

/**
 * Remembers what was written to each table. delta() picks the rows that are new or different; commit() is
 * called once they are stored, so a failed table is offered again on the next pass. A row object that was
 * written is passed over without a look, so an unchanged file costs next to nothing. With exact, rows that
 * left the source count as a change too (for the tables that are pruned).
 */
export function rowMemory() {
  const stored = new Map<string, Map<string, Kept>>();
  const written = new Map<string, WeakSet<Row>>();
  const pending = new Map<string, { kept: Map<string, Kept>; seen: Row[]; gone: string[] }>();
  const keyOf = (t: TableSpec, r: Row): string => JSON.stringify(t.key.map((c) => r[c] ?? null));
  return {
    delta(t: TableSpec, all: Row[], exact = false): Delta {
      const old = stored.get(t.table);
      const done = written.get(t.table);
      const seen: Row[] = [];
      const fresh = new Map<string, Row>(); // the last row of a key wins, as in upsertSql
      for (const r of all) if (!done?.has(r)) { seen.push(r); fresh.set(keyOf(t, r), r); }
      const kept = new Map<string, Kept>();
      const rows: Row[] = [];
      for (const [k, row] of fresh) {
        const json = JSON.stringify(row);
        kept.set(k, { row, json });
        if (old?.get(k)?.json !== json) rows.push(row);
      }
      const gone: string[] = [];
      const lost: Row[] = [];
      let now: Set<string> | undefined;
      if (exact && old) {
        now = new Set(all.map((r) => keyOf(t, r)));
        for (const [k, was] of old) if (!now.has(k)) { gone.push(k); lost.push(was.row); }
      }
      pending.set(t.table, { kept, seen, gone });
      return {
        rows,
        changed: rows.length > 0 || gone.length > 0,
        /** Every current row of the scopes that changed: what a scoped prune needs to know. */
        scopes: (col) => { const hit = new Set([...rows, ...lost].map((r) => r[col])); return all.filter((r) => hit.has(r[col])); },
      };
    },
    commit(table: string): void {
      const p = pending.get(table);
      if (!p) return;
      let s = stored.get(table);
      if (!s) stored.set(table, (s = new Map()));
      let w = written.get(table);
      if (!w) written.set(table, (w = new WeakSet()));
      for (const [k, v] of p.kept) s.set(k, v);
      for (const r of p.seen) w.add(r);
      for (const k of p.gone) s.delete(k);
      pending.delete(table);
    },
    size: (table: string): number => stored.get(table)?.size ?? 0,
    forget: (table: string): void => { stored.delete(table); written.delete(table); },
  };
}
