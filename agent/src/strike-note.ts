// A laser_strike that is stopped in the middle (an alarm, a changed order, a timeout, a process that ends) must not leave its ghosts: the robots
// would bring laser after laser into the fire. So the block is noted on the team board before its first ghost is drawn, and the note goes when
// the strike has come to its end. While a note stands that nobody works on, the next agent on that surface clears the ghosts from the map
// before anything else it does (run.ts; Upkeep.first in turn.ts for the waits), with no model call; only then the note goes. Lasers of it that
// still stand leave a new ghost each when they fall: then the note sleeps, and the first of them on the list of losses wakes it (Board.losses).
// A block of which enough lasers stand with power is not cleared, however its call ended: its note sleeps with holds, its ghosts are its mending, and
// the next laser_strike there goes on from it. Only what would go into the fire one by one is swept.
// The notes live in board.json, so they survive a restart of any agent. A run without a team board keeps none.
import type { StrikePlace, StrikeResult } from '../../rig/src/routines/laser-strike.ts';
import { ROBOT_BUILD_SECONDS } from '../../rig/src/routines/robot-build.ts';
import { removeText } from '../../rig/src/routines/remove-ghosts.ts';
import { ENOUGH, LASER } from '../../rig/src/routines/strike-plan.ts';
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
  /** As bait it was lost: when, at which game tick, and who was called to it, once (see bait-call.ts). */ lostAt?: number; lostTick?: number; lostBy?: string;
  /** Lasers of the bait that fell, by the tick of the fall; up: rebuilt since. */ fallen?: { x: number; y: number; tick: number; up?: boolean }[];
  /** No ghost waits, but lasers of it stand: since when (ms, board clock). */ asleep?: number;
  /** Enough of its lasers stood with power when somebody last looked: its ghosts are its mending and stay. It wakes only when more than a third fell. */ holds?: boolean;
  /** So many sweeps left ghosts that nobody tries again: why the last one did. Such a note sleeps and no loss wakes it. */ given_up?: string;
};
export type StrikeBook = { list: StrikeNote[]; assault: AssaultSpot[]; now: number };
type Team = { board: Pick<Board, 'strikes'>; agent: string };

const same = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 0.5;
/** A laser in the box fell after the note went to sleep: its ghost has to go. Of a block that holds robots put it up again: it is looked at once so many
 *  places were lost that too few may stand. */
export function wakeStrikes(list: StrikeNote[], losses: { name: string; x: number; y: number; at: number }[]): void {
  for (const n of list) {
    const b = n.box;
    if (n.asleep === undefined || n.given_up !== undefined) continue;
    const fell = losses.filter((l) => l.name === LASER && l.at > n.asleep! && l.x > b.left_top.x && l.x < b.right_bottom.x && l.y > b.left_top.y && l.y < b.right_bottom.y);
    if (!fell.length || (n.holds && n.lasers.length - n.lasers.filter((q) => fell.some((l) => same(l, q))).length >= n.lasers.length * ENOUGH)) continue;
    delete n.asleep;
    n.left = true;
  }
}
/** Nobody works on it any more. */
export const isLeft = (n: StrikeNote, now: number, lives: (pid: number) => boolean = alive): boolean => !!n.left || now - n.seen > SILENT_MS || !lives(n.pid);

type How = Pick<StrikeResult, 'clean' | 'remains' | 'holds'>;
/** Notes the strike and its parts as no losses. end() goes with every end of the call: clean and no lasers that remain removes the note, a block that
 *  holds keeps it asleep, else the next agent looks and clears. A sleeping note of the same block is replaced. */
export async function noteStrike(team: Team, place: StrikePlace, tick: number): Promise<{ end(how: How): Promise<void> }> {
  const id = `${team.agent} ${process.pid} ${tick} ${Math.round(place.box.left_top.x)},${Math.round(place.box.left_top.y)}`;
  const spots = [...place.lasers.map((l) => ({ name: LASER, ...l })), ...place.poles, ...place.ways];
  const keep = (book: StrikeBook) => {
    book.assault = [...book.assault.filter((t) => !spots.some((s) => same(s, t))), ...spots.map(({ name, x, y }) => ({ name, x, y, until: book.now + STRIKE_KEPT_MS }))];
  };
  await team.board.strikes(team.agent, (book, tell) => {
    book.list = book.list.filter((n) => !(n.asleep !== undefined && same(n.box.left_top, place.box.left_top) && same(n.box.right_bottom, place.box.right_bottom)));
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
      if (how.clean || how.holds) settle(book, n, how);
      else { n.left = true; tell('strike_left', { box: n.box }); }
    });
  } };
}

function settle(book: StrikeBook, n: StrikeNote, how: How): void {
  if (!how.remains && !how.holds) { book.list = book.list.filter((x) => x !== n); return; }
  n.asleep = book.now;
  delete n.tries;
  delete n.left;
  if (how.holds) n.holds = true; else delete n.holds;
}

/** The blocks on this surface that hold, their middle this near to the point: a call goes on from them. Not one that a running call of another works on. */
const HELD_TILES = 100;
export const heldNear = (board: Pick<Board, 'strikes'>, agent: string, at: { x: number; y: number }): Promise<StrikePlace[]> =>
  board.strikes(agent, (book) => book.list.filter((n) => n.holds && n.asleep !== undefined && Math.hypot((n.box.left_top.x + n.box.right_bottom.x) / 2 - at.x, (n.box.left_top.y + n.box.right_bottom.y) / 2 - at.y) <= HELD_TILES)
    .map(({ box, lasers, poles, ways, bait, robots }) => ({ box, lasers, poles, ways, ...(bait ? { bait } : {}), ...(robots === undefined ? {} : { robots }) })));

/** The nest at the point is dead: no block round it is bait any more, an attack on it calls as on any guard. */
export const nestDead = (board: Pick<Board, 'strikes'>, agent: string, at: { x: number; y: number }): Promise<void> =>
  board.strikes(agent, (book) => { for (const n of book.list) if (Math.hypot((n.box.left_top.x + n.box.right_bottom.x) / 2 - at.x, (n.box.left_top.y + n.box.right_bottom.y) / 2 - at.y) <= HELD_TILES) delete n.bait; });

/** The block round the point is taken back: nothing goes on from it any more. */
export const forgetHeld = (board: Pick<Board, 'strikes'>, agent: string, at: { x: number; y: number }): Promise<void> =>
  board.strikes(agent, (book) => { book.list = book.list.filter((n) => !(n.holds && n.asleep !== undefined && at.x >= n.box.left_top.x && at.x <= n.box.right_bottom.x && at.y >= n.box.left_top.y && at.y <= n.box.right_bottom.y)); });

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
        if (r.clean) { settle(book, n, r); tell(r.holds ? 'strike_holds' : 'strike_cleared', at); return r.line; }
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
