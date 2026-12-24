// The rest of coded looks that find nothing: the same look by the same agent is made again after two minutes at the earliest, and from the
// third one in a row that found nothing on after twice as long each time, up to four times as long. The caller keeps the notes: a restart forgets them.
export const REST_MS = 2 * 60_000;
export const REST_TICKS = 2 * 3600;
const EMPTY = 3, MAX_DOUBLINGS = 2;

export type Rest = { at: number; empty: number };
/** Whether the look may be made again. rest: REST_MS or REST_TICKS, by the clock of now. plain: a reason of its own to look, so without the doubling. */
export const rested = (r: Rest | undefined, now: number, rest: number, plain = false): boolean =>
  !r || now < r.at || now - r.at >= rest * (plain || r.empty < EMPTY ? 1 : 2 ** Math.min(r.empty - EMPTY + 1, MAX_DOUBLINGS));
export const lookedAt = (r: Rest | undefined, now: number, found: boolean): Rest => ({ at: now, empty: found ? 0 : (r?.empty ?? 0) + 1 });
