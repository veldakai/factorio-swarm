// The captain's look while her ship is away: the list of platforms beside the map, read now and then by code, no model call. What changed
// since her last look becomes a board message from 'ship-watch' (ship-stall.ts), which wakes her order.
import { readPlatforms } from '../../rig/src/routines/launch-rocket.ts';
import type { Board } from './board.ts';
import type { Seen } from './ship-stall.ts';

export const SHIP_CHECK_MS = 30_000;
type Hands = Parameters<typeof readPlatforms>[0] & { openMap(): Promise<{ ok: boolean }>; closeMap(): Promise<unknown> };
export type WatchBoard = Pick<Board, 'shipWaits' | 'shipsMoved' | 'raiseStalls'>;

/** Every platform of the own side, as the list beside the map shows it; undefined when the map did not open. */
export async function lookAtShips(h: Hands, platforms: typeof readPlatforms = readPlatforms): Promise<Seen[] | undefined> {
  if (!(await h.openMap()).ok) return undefined;
  try { return (await platforms(h)).list.filter((p) => p.hub).map((p) => ({ platform: p.name, state: p.state, at: p.location })); }
  finally { await h.closeMap(); }
}

/** Answers whether a message was posted. Looks only while this agent waits for a ship, at most every SHIP_CHECK_MS, sooner when one is due. */
export function shipChecker(o: { board: WatchBoard; agent: string; hands: () => Hands; platforms?: typeof readPlatforms; now?: () => number }): () => Promise<boolean> {
  const now = o.now ?? Date.now;
  let last = -Infinity;
  return async () => {
    const waits = Object.values(o.board.shipWaits(o.agent));
    if (!waits.length) return false;
    await o.board.raiseStalls();
    const since = now() - last;
    if (since < SHIP_CHECK_MS && !(since >= 5000 && waits.some((w) => w.due !== undefined && now() >= w.due))) return false;
    last = now();
    const ships = await lookAtShips(o.hands(), o.platforms);
    return ships ? o.board.shipsMoved(ships) : false;
  };
}
