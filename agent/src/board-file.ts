// The file of the board as the processes share it. It is one JSON object on one line with a tab before each field (no
// JSON text has a tab in it but as white space), so that an operation parses and writes only the fields it uses: the others go from the old
// text to the new one as they are. A file in any other form (one of an older
// version) is read too. The file is always replaced whole by a rename, so a read without the lock sees one state, never half of one.
import fs from 'node:fs';
import type { BoardEvent } from './board.ts';

/** The board could not be had in time, twice. The message is for the reader of a tool's answer as it stands, and speaks of the board only: the hands may have acted before. */
export class BoardBusy extends Error {}

type Page = Record<string, unknown>;
/** One field: its text in the file, and its value once somebody asked for it. */
class Field {
  readonly text: string;
  loaded = false;
  private held: unknown;
  constructor(text: string) { this.text = text; }
  get value(): unknown {
    if (!this.loaded) { this.held = JSON.parse(this.text); this.loaded = true; }
    return this.held;
  }
}
export type Fields = Map<string, Field>;

const HEAD = /^"([^"\\]+)":/;

/** The fields of a board file, none of them parsed when a tab stands before each. */
export function fieldsOf(text: string): Fields {
  const lines = text.split('\t'), out: Fields = new Map();
  if (lines.length > 2 && lines[0] === '{' && lines.at(-1) === '}') {
    for (let i = 1; i < lines.length - 1; i++) {
      const line = lines[i]!, key = HEAD.exec(line), last = i === lines.length - 2;
      if (!key || line.endsWith(',') === last) return whole(text);
      out.set(key[1]!, new Field(line.slice(key[0].length, last ? undefined : -1)));
    }
    return out;
  }
  return whole(text);
}
const whole = (text: string): Fields => new Map(Object.entries(JSON.parse(text) as Page).map(([k, v]) => [k, new Field(JSON.stringify(v))]));

const textOf = (texts: Map<string, string>): string => (texts.size ? '{\t' + [...texts].map(([k, t]) => JSON.stringify(k) + ':' + t).join(',\t') + '\t}' : '{}');

/** An object with these fields; each is parsed when it is first read. Setting a field changes this object only. */
export function stateOf(fields: Fields): Page {
  const s: Page = {};
  for (const [k, f] of fields) {
    Object.defineProperty(s, k, {
      enumerable: true, configurable: true,
      get: () => f.value,
      set(this: Page, value: unknown) { Object.defineProperty(this, k, { value, writable: true, enumerable: true, configurable: true }); },
    });
    lazy.set(Object.getOwnPropertyDescriptor(s, k)!.get!, f);
  }
  return s;
}
const lazy = new WeakMap<() => unknown, Field>();

/** The same fields with nothing parsed yet: what one operation under the lock reads and changes is its own. */
export const own = (fields: Fields): Fields => new Map([...fields].map(([k, f]) => [k, new Field(f.text)]));

/** The text of each field of the new file, or undefined when nothing in it changed. */
export function changedTexts(s: Page, before: Fields | undefined): Map<string, string> | undefined {
  const texts = new Map<string, string>();
  let same = true;
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(s))) {
    const f = d.get && lazy.get(d.get), text = f && !f.loaded ? f.text : JSON.stringify(f ? f.value : d.value);
    if (text === undefined) continue;
    texts.set(k, text);
    if (text !== before?.get(k)?.text) same = false;
  }
  return same && before && texts.size === before.size ? undefined : texts;
}

/** What one process last saw of the file. The parsed fields are for reading only: they are shared by all reads until their text changes. */
export class BoardFile {
  private readonly file: string;
  private seen?: { key: string; fields: Fields };
  constructor(file: string) { this.file = file; }

  /** The fields as last written, read again only when the file is another one; undefined: there is no file. */
  fields(): Fields | undefined {
    const key = this.key();
    if (key === undefined) return undefined;
    // one replaced since the look at its key is newer than the key: it is read once more next time
    return this.seen?.key === key ? this.seen.fields : this.keep(key, fieldsOf(fs.readFileSync(this.file, 'utf8')));
  }

  private key(): string | undefined {
    const st = fs.statSync(this.file, { throwIfNoEntry: false });
    return st && `${st.ino}:${st.mtimeMs}:${st.size}`;
  }

  private keep(key: string, fields: Fields): Fields {
    for (const [k, f] of this.seen?.fields ?? []) if (fields.get(k)?.text === f.text) fields.set(k, f); // what it parsed stays parsed
    this.seen = { key, fields };
    return fields;
  }

  /** Replaces the file. Only under the lock. */
  write(texts: Map<string, string>): void {
    const tmp = this.file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, textOf(texts));
    fs.renameSync(tmp, this.file);
    this.keep(this.key()!, new Map([...texts].map(([k, t]) => [k, new Field(t)])));
  }
}

/** The event log, which only grows: each call reads what was added since the last one. */
export class EventLog {
  private readonly file: string;
  private readonly kinds = new Map<string, { ino: number; to: number; list: BoardEvent[] }>();
  constructor(file: string) { this.file = file; }

  /** The events of a kind, or all of them ('' for all: read anew each time). The events are shared: read them only. */
  list(kind: string): BoardEvent[] {
    const st = fs.statSync(this.file, { throwIfNoEntry: false });
    if (!st) return [];
    if (!kind) return this.parse(fs.readFileSync(this.file, 'utf8'));
    let had = this.kinds.get(kind);
    if (!had || had.ino !== st.ino || st.size < had.to) this.kinds.set(kind, had = { ino: st.ino, to: 0, list: [] });
    if (st.size > had.to) {
      const buf = Buffer.alloc(st.size - had.to), fd = fs.openSync(this.file, 'r');
      let n = 0;
      try { n = fs.readSync(fd, buf, 0, buf.length, had.to); } finally { fs.closeSync(fd); }
      const end = buf.subarray(0, n).lastIndexOf(10) + 1; // a line that is being written is read next time
      had.to += end;
      had.list.push(...this.parse(buf.toString('utf8', 0, end), kind));
    }
    return [...had.list];
  }

  private parse(text: string, kind = ''): BoardEvent[] {
    const mark = `"kind":${JSON.stringify(kind)}`;
    return text.split('\n').filter((l) => l && (!kind || l.includes(mark))).map((l) => JSON.parse(l) as BoardEvent).filter((e) => !kind || e.kind === kind);
  }
}
