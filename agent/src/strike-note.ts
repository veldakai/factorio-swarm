// A laser_strike that is stopped in the middle (an alarm, a changed order, a timeout, a process that ends) must not leave its ghosts: the robots
// would bring laser after laser into the fire. So the block is noted on the team board before its first ghost is drawn, and the note goes when
// the strike has come to its end. While a note stands that nobody works on, the next agent on that surface clears the ghosts from the map
// before anything else it does (run.ts; Upkeep.first in turn.ts for the waits), with no model call; only then the note goes. Lasers of it that
// still stand leave a new ghost each when they fall: then the note sleeps, and the first of them on the list of losses wakes it (Board.losses).
// The notes live in board.json, so they survive a restart of any agent. A run without a team board keeps none.
import type { StrikePlace, StrikeResult } from '../../rig/src/routines/laser-strike.ts';
import { ROBOT_BUILD_SECONDS } from '../../rig/src/routines/robot-build.ts';
import { removeText } from '../../rig/src/routines/remove-ghosts.ts';
import { LASER } from '../../rig/src/routines/strike-plan.ts';
import type { AssaultSpot, Board } from './board.ts';
import { alive } from './lock.ts';

/** The call that draws says this often that it lives; by its process id a killed one is known at once. */
export const BEAT_MS = 5000;
/** While the process lives, a beat may be as old as the longest single step of the strike, the drawing (a busy process beats late): only after that it hangs, or its process id is another's. */
export const SILENT_MS = ROBOT_BUILD_SECONDS * 1000 + BEAT_MS;
/** Game ticks (5 s) by which the client that asks may be behind the one that drew: a note from farther ahead is of a later save. */
export const BEHIND_TICKS = 300;
/** One agent clears; it has this long, then another may (a sweep takes at most 70 s and the closing of the map). */
export const TAKEN_MS = 100_000;
/** After a sweep that left ghosts the agent does something else first; after so many of the whole team the note is given up: it sleeps for good and holds no turn any more. */
export const AGAIN_MS = 10_000, TRIES = 3;
/** Lasers and poles of a strike are no losses for this long after it began and after it ended, as with the block of tank_nest. */
export const STRIKE_KEPT_MS = 60 * 60_000;

export type StrikeNote = StrikePlace & {
  id: string; by: string; pid: number; /** Game tick of the first ghost: on an older save there are none. */ tick: number; /** Last sign of life (ms, board clock). */ seen: number;
  /** The call has ended and its ghosts may wait. */ left?: boolean; taker?: { by: string; pid: number; at: number }; /** Sweeps that left ghosts. */ tries?: number;
  /** No ghost waits, but lasers of it stand: since when (ms, board clock). */ asleep?: number;
  /** So many sweeps left ghosts that nobody tries again: why the last one did. Such a note sleeps and no loss wakes it. */ given_up?: string;
};
export type StrikeBook = { list: StrikeNote[]; assault: AssaultSpot[]; now: number };
type Team = { board: Pick<Board, 'strikes'>; agent: string };

const same = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 0.5;
/** A laser in the box fell after the note went to sleep: its ghost has to go. */
export function wakeStrikes(list: StrikeNote[], losses: { name: string; x: number; y: number; at: number }[]): void {
  for (const n of list) {
    const b = n.box;
    if (n.asleep === undefined || n.given_up !== undefined || !losses.some((l) => l.name === LASER && l.at > n.asleep! && l.x > b.left_top.x && l.x < b.right_bottom.x && l.y > b.left_top.y && l.y < b.right_bottom.y)) continue;
    delete n.asleep;
    n.left = true;
  }
}
/** Nobody works on it any more. */
export const isLeft = (n: StrikeNote, now: number, lives: (pid: number) => boolean = alive): boolean => !!n.left || now - n.seen > SILENT_MS || !lives(n.pid);

/** Notes the strike and its parts as no losses. end() goes with every end of the call: clean and no lasers that remain removes the note, else the next agent clears. */
export async function noteStrike(team: Team, place: StrikePlace, tick: number): Promise<{ end(how: Pick<StrikeResult, 'clean' | 'remains'>): Promise<void> }> {
  const id = `${team.agent} ${process.pid} ${tick}`;
  const spots = [...place.lasers.map((l) => ({ name: LASER, ...l })), ...place.poles, ...place.ways];
  const keep = (book: StrikeBook) => {
    book.assault = [...book.assault.filter((t) => !spots.some((s) => same(s, t))), ...spots.map(({ name, x, y }) => ({ name, x, y, until: book.now + STRIKE_KEPT_MS }))];
  };
  await team.board.strikes(team.agent, (book, tell) => {
    book.list.push({ id, by: team.agent, pid: process.pid, tick, seen: book.now, ...place });
    keep(book);
    tell('strike_noted', { box: place.box, lasers: place.lasers.length });
  });
  const beat = setInterval(() => {
    void team.board.strikes(team.agent, (book) => { const n = book.list.find((x) => x.id === id); if (n && !n.left) n.seen = book.now; }).catch(() => { /* the next beat tries again */ });
  }, BEAT_MS);
  beat.unref();
  return { end: async (how) => {
    clearInterval(beat);
    await team.board.strikes(team.agent, (book, tell) => {
      const n = book.list.find((x) => x.id === id);
      if (!n) return;
      keep(book);
      if (how.clean) settle(book, n, how);
      else { n.left = true; tell('strike_left', { box: n.box }); }
    });
  } };
}

function settle(book: StrikeBook, n: StrikeNote, how: Pick<StrikeResult, 'remains'>): void {
  if (how.remains) { n.asleep = book.now; delete n.tries; } else book.list = book.list.filter((x) => x !== n);
}

export type SweepOptions = {
  agent: string; board: Pick<Board, 'strikes' | 'strikesNoted'>; tick: () => Promise<number>;
  /** Clears the ghosts of the place (laserStrike with action sweep). */ sweep: (place: StrikePlace) => Promise<StrikeResult>;
  /** An error that is not passed on. */ failed?: (e: unknown) => void; lives?: (pid: number) => boolean; now?: () => number;
};

/** Clears after one strike that nobody works on, and removes its note once no ghost is left. The line is for the model. Never throws. */
export function strikeSweep(o: SweepOptions): () => Promise<string | undefined> {
  const now = o.now ?? Date.now, lives = o.lives ?? alive;
  let rest = -Infinity;
  return async () => {
    try {
      if (!o.board.strikesNoted() || now() < rest) return undefined;
      const tick = await o.tick();
      const note = await o.board.strikes(o.agent, (book) => {
        book.list = book.list.filter((n) => n.tick <= tick + BEHIND_TICKS && !(n.asleep !== undefined && book.now - n.asleep > STRIKE_KEPT_MS));
        const n = book.list.find((x) => x.asleep === undefined && isLeft(x, book.now, lives) && !(x.taker && x.taker.by !== o.agent && book.now - x.taker.at <= TAKEN_MS && lives(x.taker.pid)));
        if (n) n.taker = { by: o.agent, pid: process.pid, at: book.now };
        return n && { ...n };
      });
      if (!note) return undefined;
      let r: StrikeResult = { ok: false };
      try { r = await o.sweep(note); } catch (e) { r = { ok: false, reason: (e as Error).message }; o.failed?.(e); }
      if (!r.clean) rest = now() + AGAIN_MS;
      return await o.board.strikes(o.agent, (book, tell) => {
        const n = book.list.find((x) => x.id === note.id), at = { x: Math.round((note.box.left_top.x + note.box.right_bottom.x) / 2), y: Math.round((note.box.left_top.y + note.box.right_bottom.y) / 2) };
        if (!n) return undefined;
        delete n.taker;
        if (r.clean) { settle(book, n, r); tell('strike_cleared', at); return r.line; }
        if (r.interrupted !== 'alarm') n.tries = (n.tries ?? 0) + 1; // danger says nothing about the ghosts; a sweep that ran out of time does
        const over = (n.tries ?? 0) >= TRIES, reason = (r.reason ?? r.interrupted ?? 'no answer').slice(0, 200);
        tell('strike_not_cleared', { ...at, reason, ...(over ? { given_up: true } : {}) });
        if (!over) return undefined;
        n.asleep = book.now;
        n.given_up = reason;
        return `Ghosts of a laser_strike that was stopped may still wait at ${at.x}, ${at.y} (${reason}): ${removeText([...note.lasers.map((l) => ({ name: LASER, ...l })), ...note.poles, ...note.ways])}, or the robots bring lasers into the fire one by one.`;
      });
    } catch (e) { rest = now() + AGAIN_MS; o.failed?.(e); return undefined; }
  };
}
