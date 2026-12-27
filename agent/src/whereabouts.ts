// On which surface this agent is, and what follows from it: its memory, its page of the board and its records are those of that surface,
// the duties of the base at home stop when it is not there, and the model is told once and in each task. On Nauvis nothing is said.
import type { Memory } from '../../rig/src/memory.ts';
import { HOME, type Place } from '../../rig/src/place.ts';
import { namesSurface } from './board-surface.ts';
import type { Board } from './board.ts';
import type { Ownership } from './ownership.ts';
import { tellsToTravel } from './passenger-tool.ts';

/** Not on Nauvis: where, and what the model is told of it. over: the planet the platform it is aboard of stands over, none on the way. */
export type Away = { surface: string; aboard: boolean; over?: string; text: string };

const title = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
/** The place in a few words. */
export const placeName = (p: Place): string =>
  (p.platform === undefined ? title(p.surface) : `the space platform ${JSON.stringify(p.platform)}, ${p.over ? `which stands over ${title(p.over)}` : 'which is on its way'}`);

/** Which planet coordinates belong to. here: the planet stood on; none aboard a platform. */
const places = (here?: string): string =>
  `${here ? `You stand on ${here}.` : 'You stand on no planet.'} Coordinates in an order, a plan or a message are on the planet it names for them${here ? `, or on ${here} when it names none for them` : ''}, unless the line beside an order says otherwise. ` +
  'A planet named in one sentence holds for the places it is said of, not for every step. Places meant for another planet: never walk to them from here.';

/** What the model reads in each task while it is not on Nauvis. has: whether it has this tool. */
export function awayText(p: Place, has: (tool: string) => boolean = () => false): string {
  if (p.platform === undefined) return `You are on ${placeName(p)}, not on Nauvis. What you know, claim and ask for on the board is of ${title(p.surface)} only; board_message reaches the others. ${places(title(p.surface))}`;
  const can = [has('platform_look') ? 'look at it (platform_look)' : '', has('platform_build') ? 'order things built (platform_build: the hub builds them)' : '', 'answer in chat and on the board',
    p.over ? `drop to ${title(p.over)}${has('drop_to_planet') ? ' (drop_to_planet)' : ''}` : '', has('wait_until') ? 'wait until it stands over the planet you want (wait_until platform)' : 'wait'].filter(Boolean);
  return `You are aboard ${placeName(p)}. There is no walking, mining, crafting for the base or building by hand here. You can ${can.join(', ')}. An order to travel to a planet is done when you stand on it, not when you are aboard. board_message reaches the others, board_request only who is aboard with you. With nothing to do, call finish_task: you wait without being asked, and an order still open goes on when the platform arrives over a planet. ${places()}`;
}

const PLANETS = ['nauvis', 'vulcanus', 'gleba', 'fulgora', 'aquilo'];

/**
 * Stands behind an order filed under another surface than the agent's: it was given before the trip, and is the agent's all the same.
 * Where it was filed does not say where its places are ("fly with the ship, build there"): only a planet the order names does.
 */
export const orderFrom = (from: string, here: Place, text = ''): string => {
  const named = PLANETS.filter((p) => namesSurface(text, p)).map(title);
  const now = `You are ${here.platform === undefined ? `on ${title(here.surface)}` : `aboard ${placeName(here)}`} now. This order is still yours`;
  if (named.length) return `${now}. It names ${named.join(' and ')}: take its places to be on the planet it names for them; if that is not clear, ask or look before you act on one.`;
  const filed = /^platform-/.test(from) ? 'aboard a space platform' : title(from);
  const ship = /\b(ship|platform)\b/i.test(text) ? ' It speaks of the ship: the planet the ship is bound for may be taken, if you can see that in your own client.' : '';
  return `${now}, but the planet of its places is not named (the board files it under ${filed}, which does not settle that): ask or look before you act on a place in it.${ship}`;
};

/** What is said, once, to an agent that reports an order to travel to a planet as done while it is still aboard. */
export const stillAboard = (text: string, here: Away): string | undefined =>
  (here.aboard && tellsToTravel(text) && PLANETS.some((p) => namesSurface(text, p))
    ? ' You reported this order done, but you are still aboard: an order to travel to a planet is done when you stand on it (wait_until platform, then drop_to_planet). Go on with it; only if it wanted you to stay aboard, call finish_task with status done again.' : undefined);

export type WhereaboutsOptions = {
  agent: string; memory?: Memory; board?: Board; own?: Ownership;
  has?: (tool: string) => boolean;
  /** Called after everything was switched to the new surface. */
  onMove?: (from: Place, to: Place) => void;
};

export class Whereabouts {
  place: Place = { surface: HOME };
  private readonly o: WhereaboutsOptions;
  private unsaid?: string;
  /** The board's part of the last move (it waits for a lock); settled when nothing is under way. */
  settled: Promise<void> = Promise.resolve();
  constructor(o: WhereaboutsOptions) { this.o = o; }

  /** What a read showed. The switch itself is done at once, so nothing read next is written down for the old surface. */
  now(p: Place): void {
    const { o } = this, from = this.place, moved = p.surface !== from.surface;
    this.place = p;
    if (!moved && p.over === from.over && p.platform === from.platform) return;
    this.unsaid = p.surface === HOME ? 'You are back on Nauvis.' : awayText(p, o.has);
    if (!moved) return;
    o.memory?.moveTo(p.surface);
    o.own?.moveTo(p.surface);
    if (o.board) this.arrived(o.board, p.surface);
    o.onMove?.(from, p);
  }

  /** The first read of a run: a run that starts away tells the board so; at home it takes back what a run that ended away left there. */
  async start(p: Place): Promise<void> {
    this.now(p);
    if (this.o.board && p.surface === HOME) this.arrived(this.o.board, HOME);
    await this.settled;
    this.unsaid = undefined; // the first task says it
  }

  private arrived(board: Board, surface: string): void {
    board.surface = surface;
    this.settled = board.moved(this.o.agent).catch(() => {}); // a busy board: its records of this agent lapse by themselves
  }

  get home(): boolean { return this.place.surface === HOME; }
  get aboard(): boolean { return this.place.platform !== undefined; }
  away(): Away | undefined { return this.home ? undefined : { surface: this.place.surface, aboard: this.aboard, ...(this.place.over === undefined ? {} : { over: this.place.over }), text: awayText(this.place, this.o.has) }; }
  /** The line on a change of place, once. */
  news(): string | undefined { const line = this.unsaid; this.unsaid = undefined; return line; }
}
