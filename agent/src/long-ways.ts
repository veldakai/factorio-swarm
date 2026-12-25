// What the team keeps of each long belt (tool long_belt), on the board beside the losses: which tiles were laid with these two ends, so that a
// belt of somebody else beside it is never taken for a piece of it; who is laying it now; where enemies stopped it; and that it is broken.
// Without a team (one agent, no board) it is kept in the agent's own memory. Both outlive a restart.
import type { Clock, Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { CROWD_MS, type Crowd } from '../../rig/src/routines/long-belt.ts';
import type { LossBook } from './board.ts';
import type { Loss } from './losses.ts';
import { nestTeam } from './losses-nests.ts';

export type LongWay = {
  from: Pos; to: Pos;
  /** Tiles laid, as straight stretches [x1, y1, x2, y2]. */ laid: number[][];
  /** Who lays it, and when that agent last gave a sign (ms, board clock). */ by?: string; beat?: number;
  crowds?: Crowd[];
  /** A lost tile of it far from the base, and when the team was last told. */ broken?: Pos; said?: number;
  /** When it was last worked on. */ used: number;
};
/** The one who lays gives a sign this often, also while it plans or walks. Silent for BUSY_MS it is gone (stopped, dead process): the way is free. */
export const BEAT_MS = 10_000, BUSY_MS = 60_000;
/** Losses of a long belt farther than this from the base are no job for whoever is free: the team is told, at most every TELL_MS. */
export const FAR_FROM_BASE = 200, TELL_MS = 10 * 60_000;
/** Magazines for one who goes out to mend it. */
export const MEND_MAGAZINES = 100;
/** Ways kept; the one unused for longest goes first. */
const MAX_WAYS = 20;

const at = (p: Pos) => `${p.x},${p.y}`;
export const nameOf = (w: Pick<LongWay, 'from' | 'to'>): string => `${at(w.from)} to ${at(w.to)}`;
const same = (a: Pos, b: Pos) => a.x === b.x && a.y === b.y;
const isOn = (w: LongWay, p: Pos): boolean => { const x = Math.floor(p.x), y = Math.floor(p.y); return w.laid.some(([a, b, c, d]) => x >= Math.min(a!, c!) && x <= Math.max(a!, c!) && y >= Math.min(b!, d!) && y <= Math.max(b!, d!)); };
/** The long belt a tile belongs to. */
export const wayAt = (ways: LongWay[] | undefined, p: Pos): LongWay | undefined => ways?.find((w) => isOn(w, p));

export function tilesOf(stretches: number[][]): Set<string> {
  const out = new Set<string>();
  for (const [a, b, c, d] of stretches) for (let i = 0, n = Math.max(Math.abs(c! - a!), Math.abs(d! - b!)); i <= n; i++) out.add(`${a! + Math.sign(c! - a!) * i},${b! + Math.sign(d! - b!) * i}`);
  return out;
}
/** Adds tiles, given in the order of the way, to the stretches; those already there are left out. */
export function addTiles(stretches: number[][], tiles: Pos[]): number[][] {
  const have = tilesOf(stretches), out = stretches.map((s) => [...s]);
  let open = false; // the last stretch may still grow
  for (const { x, y } of tiles) {
    if (have.has(`${x},${y}`)) { open = false; continue; }
    have.add(`${x},${y}`);
    const [a, b, c, d] = out.at(-1) ?? [], single = a === c && b === d, dx = x - c!, dy = y - d!;
    if (open && Math.abs(dx) + Math.abs(dy) === 1 && (single || (Math.sign(c! - a!) === dx && Math.sign(d! - b!) === dy))) { out.at(-1)![2] = x; out.at(-1)![3] = y; } else out.push([x, y, x, y]);
    open = true;
  }
  return out;
}

type Book = <T>(f: (ways: LongWay[], now: number, me: string, lost: Loss[]) => T) => Promise<T>;
const zero: Clock = { tick: 0, wall: 0 };
/** The list under the board's lock, or in the memory of an agent without a team. */
function bookOf(memory: Memory): Book {
  const team = nestTeam(memory);
  if (team) return (f) => team.board.losses(team.agent, (b) => f((b.ways ??= []), b.now, team.agent, b.list));
  return async (f) => {
    const ways = structuredClone(memory.recall<LongWay[]>('longways', 'all', zero)?.value ?? []), out = f(ways, Date.now(), 'you', []);
    memory.remember('longways', 'all', ways, { tick: 0, wall: Date.now() });
    return out;
  };
}
function find(ways: LongWay[], from: Pos, to: Pos, now: number): LongWay {
  let w = ways.find((x) => same(x.from, from) && same(x.to, to));
  if (!w) {
    ways.push((w = { from, to, laid: [], used: now }));
    if (ways.length > MAX_WAYS) ways.splice(ways.indexOf([...ways].filter((x) => x !== w).sort((a, b) => a.used - b.used)[0]!), 1);
  }
  return w;
}
/** Somebody else who gave a sign lately. */
const other = (w: LongWay, me: string, now: number): string | undefined => (w.by && w.by !== me && now - (w.beat ?? 0) < BUSY_MS ? w.by : undefined);

export type Taken = { laid: Set<string>; crowds: Crowd[]; broken?: Pos; /** Somebody else is laying it. */ by?: string;
  laying(tiles: Pos[]): Promise<void>; met(c: Crowd): Promise<void>; /** Gives it back; whole: it was followed to its end. */ end(whole: boolean): Promise<void> };

/** Takes a way for this agent. With by set nothing was taken: another agent is at it. look: only what is known of it (a dry run). */
export async function takeWay(memory: Memory, from: Pos, to: Pos, look = false, beatMs = BEAT_MS): Promise<Taken> {
  const book = bookOf(memory);
  const got = await book((ways, now, me) => {
    const known = ways.find((x) => same(x.from, from) && same(x.to, to)), by = known && other(known, me, now);
    if (!by && !look) Object.assign(find(ways, from, to, now), { by: me, beat: now, used: now });
    return { by, laid: tilesOf(known?.laid ?? []), broken: known?.broken, crowds: (known?.crowds ?? []).filter((c) => now - c.at < CROWD_MS) };
  });
  const mine = !got.by && !look, on = (f: (w: LongWay, now: number, lost: Loss[]) => void): Promise<void> => book((ways, now, me, lost) => { const w = find(ways, from, to, now); if (!other(w, me, now)) f(w, now, lost); });
  const timer = mine ? setInterval(() => void on((w, now) => { w.beat = now; }).catch(() => {}), beatMs) : undefined;
  timer?.unref();
  return {
    laid: got.laid, crowds: got.crowds, ...(got.by ? { by: got.by } : {}), ...(got.broken ? { broken: got.broken } : {}),
    laying: (tiles) => on((w) => { w.laid = addTiles(w.laid, tiles); }),
    met: (c) => on((w, now) => { w.crowds = [...(w.crowds ?? []).filter((o) => now - o.at < CROWD_MS && Math.hypot(o.x - c.x, o.y - c.y) > 20), { ...c, at: now }].slice(-5); }),
    end: async (whole) => {
      clearInterval(timer);
      if (mine) await on((w, _, lost) => {
        delete w.by; delete w.beat;
        if (!whole) return;
        delete w.broken; delete w.said;
        for (const l of lost) if (!l.done && isOn(w, l)) l.done = true; // every tile of it was seen to stand
      });
    },
  };
}

const median = (l: number[]): number => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)]!;
/** The middle of the base: of the fuelled machines and stock chests on the board, else of its turrets, else of what the agent knows itself. The median: a mine far out does not move it. */
export function baseMiddle(book: Pick<LossBook, 'anchors' | 'turrets'>, own: (Pos & { name?: string })[]): Pos | undefined {
  const l = [book.anchors, book.turrets, own.filter((p) => !/belt/.test(p.name ?? ''))].find((x) => x.length);
  return l && { x: median(l.map((p) => p.x)), y: median(l.map((p) => p.y)) };
}

/** Marks the lost pieces of long belts far from the base: nobody is sent for them. Returns the lines for the team that are due. */
export function judgeWays(book: LossBook, own: (Pos & { name?: string })[]): string[] {
  const base = book.ways?.length ? baseMiddle(book, own) : undefined, far = new Map<LongWay, Pos>();
  if (!base) return [];
  for (const l of book.list) {
    const w = l.done || !/transport-belt$|underground-belt$/.test(l.name) ? undefined : wayAt(book.ways, l);
    if (w && Math.hypot(l.x - base.x, l.y - base.y) > FAR_FROM_BASE) { l.way = nameOf(w); if (!far.has(w)) far.set(w, { x: Math.floor(l.x), y: Math.floor(l.y) }); } else delete l.way;
  }
  const out: string[] = [];
  for (const w of book.ways!) {
    const p = far.get(w);
    if (p) w.broken = p;
    // built again by whoever: closed on the list. One that only grew too old for the list is still broken.
    else if (w.broken && book.list.some((l) => l.done && Math.floor(l.x) === w.broken!.x && Math.floor(l.y) === w.broken!.y)) { delete w.broken; delete w.said; }
    if (!w.broken || (w.said !== undefined && book.now - w.said < TELL_MS) || (w.by && book.now - (w.beat ?? 0) < BUSY_MS)) continue;
    w.said = book.now;
    out.push(`the long belt ${nameOf(w)} is broken at ${at(w.broken)}: long_belt with the same ends mends it. Only for one with ${MEND_MAGAZINES} magazines in the bag`);
  }
  return out;
}
