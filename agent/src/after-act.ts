// Board writes that follow an act of the hands. What the hands did stands whatever the board does: when it is busy, the write is kept
// here and tried again as soon as this process gets the lock for something else, or with the next such write, in the order of the acts, and
// once more when the run ends. A kept write runs later than its act: it carries the time of the act and leaves what is newer on the board alone.
import { BoardBusy } from './board-file.ts';

/** Kept writes of one board. */
export const MAX_LATE = 50;
/** An older one is not written any more: by then the place may look different. */
export const LATE_MS = 2 * 60_000;
/** So long the end of a run waits for the last try. */
export const LAST_MS = 3000;

type Late = { what: string; at: number; /** Of the board when the hands acted: a note is written on that page only. */ surface: unknown; write: () => Promise<unknown>;
  /** The run ended before it was written, and the trace says so. */ told?: true };
type Trace = { onEvent?: ((e: { kind: string; at: number; what: string; why: string }) => void) | undefined };
type Kept = { list: Late[]; /** Being written now, or in its first turn. */ trying: Set<Late>; /** The writing of the list. */ going?: Promise<void> | undefined;
  /** Until the last note that came in was written or put on the list. */ turn?: Promise<void> | undefined };
const kept = new WeakMap<object, Kept>();

/** Told in the run's trace only (Board.onEvent): the board itself is what fails. */
function trace(board: Trace, kind: 'note_late' | 'note_dropped', what: string, why: unknown): void {
  try { board.onEvent?.({ kind, at: Date.now(), what, why: String((why as Error | undefined)?.message ?? why).slice(0, 200) }); } catch { /* telemetry never breaks an act */ }
}

/** Writes on the board what was just done, and never throws. undefined: not written (yet). what names the write in the trace. Two at once take turns: the second never passes the first. */
export async function afterAct<T>(board: object, what: string, write: () => Promise<T>): Promise<T | undefined> {
  const q: Kept = kept.get(board) ?? { list: [], trying: new Set() }, before = q.turn;
  const n: Late = { what, at: Date.now(), surface: (board as { surface?: unknown }).surface, write };
  kept.set(board, q);
  q.trying.add(n);
  let over = () => {};
  const turn = q.turn = new Promise<void>((r) => { over = r; });
  try {
    if (before) await before;
    if (n.told) return undefined;
    const waits = !!q.going || q.list.length > 0;
    if (!waits) try { return await write(); } catch (e) {
      if (n.told) return undefined;
      if (!(e instanceof BoardBusy)) { trace(board as Trace, 'note_dropped', what, e); return undefined; }
      trace(board as Trace, 'note_late', what, e);
    }
    q.list.push(n);
    if (q.list.length > MAX_LATE) trace(board as Trace, 'note_dropped', q.list.shift()!.what, 'too many wait');
    if (waits) writeLate(board); // others wait already: nobody waits for the lock a second time
    return undefined;
  } finally {
    q.trying.delete(n);
    if (q.turn === turn) q.turn = undefined;
    over();
  }
}

/** The lock could be had a moment ago: what waits is written now, without anybody waiting for it. */
export function writeLate(board: object): void {
  const q = kept.get(board);
  if (!q?.list.length || q.going) return;
  q.going = (async () => {
    for (let n = q.list.shift(); n; n = q.list.shift()) {
      const over = Date.now() - n.at > LATE_MS ? 'too old' : n.surface !== (board as { surface?: unknown }).surface ? 'the agent left that surface' : undefined;
      if (over) { trace(board as Trace, 'note_dropped', n.what, over); continue; }
      q.trying.add(n);
      try { await n.write(); } catch (e) {
        if (n.told) return;
        if (!(e instanceof BoardBusy)) { trace(board as Trace, 'note_dropped', n.what, e); continue; }
        if (q.list.length < MAX_LATE) q.list.unshift(n); else trace(board as Trace, 'note_dropped', n.what, 'too many wait');
        return;
      } finally { q.trying.delete(n); }
    }
  })().finally(() => { q.going = undefined; });
}

/** The end of the run: what still waits is tried once more, for LAST_MS at the most, and what is not written then is told in the trace. */
export async function lastNotes(board: object, ms = LAST_MS): Promise<void> {
  const q = kept.get(board);
  if (!q || (!q.list.length && !q.trying.size)) return;
  let bound: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((r) => { bound = setTimeout(r, ms); });
  const last = async () => { await q.turn; await q.going; writeLate(board); await q.going; };
  await Promise.race([last(), late]);
  clearTimeout(bound);
  for (const n of [...q.trying, ...q.list.splice(0)]) { n.told = true; trace(board as Trace, 'note_dropped', n.what, 'the run ended'); }
}
