// Test helper: the board's files live in memory. Board steps lock, write and rename a file each, and thousands of them on
// a real disk were nearly all the time of the long upkeep and driver tests (board.test.ts covers the files themselves).
// Importing it replaces the fs calls of board.ts and lock.ts for paths under MEM; every other path goes to the disk.
import fs from 'node:fs';

export const MEM = '/fswarm-mem';
const files = new Map<string, string>(), dirs = new Set<string>([MEM]);
let made = 0, writes = 0;
const written = new Map<string, number>();

const fail = (code: string, p: string) => Object.assign(new Error(`${code}: ${p}`), { code });
function patch(name: string, mem: (p: string, ...rest: any[]) => unknown): void {
  const disk = (fs as any)[name].bind(fs);
  (fs as any)[name] = (p: unknown, ...rest: any[]) => (String(p).startsWith(MEM) ? mem(String(p), ...rest) : disk(p, ...rest));
}

patch('mkdirSync', (p, o?: { recursive?: boolean }) => {
  if (dirs.has(p) && !o?.recursive) throw fail('EEXIST', p);
  dirs.add(p);
});
const put = (p: string, data: string) => { files.set(p, data); written.set(p, ++writes); };
patch('writeFileSync', (p, data: string) => { put(p, String(data)); });
patch('appendFileSync', (p, data: string) => { put(p, (files.get(p) ?? '') + data); });
patch('readFileSync', (p) => { const d = files.get(p); if (d === undefined) throw fail('ENOENT', p); return d; });
patch('existsSync', (p) => files.has(p) || dirs.has(p));
patch('renameSync', (p, to: string) => { const d = files.get(p); if (d === undefined) throw fail('ENOENT', p); files.delete(p); put(to, d); });
// What Board.peek asks to see whether the file changed: a new number for every write.
patch('statSync', (p) => {
  const d = files.get(p);
  return d === undefined ? undefined : { ino: written.get(p)!, mtimeMs: written.get(p)!, size: d.length };
});
patch('rmSync', (p) => {
  for (const k of files.keys()) if (k === p || k.startsWith(p + '/')) files.delete(k);
  for (const k of dirs) if (k === p || k.startsWith(p + '/')) dirs.delete(k);
});

/** A new empty board directory, in memory. */
export const memDir = (prefix = 'board-'): string => { const d = `${MEM}/${prefix}${++made}`; dirs.add(d); return d; };
