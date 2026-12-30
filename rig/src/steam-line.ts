// Is a steam engine on a machine's line? The one test behind fix_power, the upkeep duty and the power advice. It reads only what
// a hover or a look showed: the electric network id of the machine and of the engines remembered. No distances.
import type { Pos } from './senses.ts';

/** network: the line it hung on when last looked at; 0 when no pole reached it; absent when never seen (a placement alone). */
export type LinePart = { name: string; position: Pos; network?: number };
export const ENGINES = ['steam-engine', 'steam-turbine'];

/**
 * 'on': an engine seen on one of these lines (engines). 'unknown': none, but the machine's line or an engine's is not known
 * (unlearned: those engines; one look at each tells). 'off': no engine known is on these lines. Boilers carry no network and
 * do not count. Ids change when lines are joined or cut, so an engine's id is as old as the look at it.
 */
export function steamOnLine<T extends LinePart>(lines: Iterable<number>, parts: T[]): { state: 'on' | 'off' | 'unknown'; engines: T[]; unlearned: T[] } {
  const known: T[] = []; // each engine once; a look that saw its line wins over an entry without
  for (const p of parts) {
    if (!ENGINES.includes(p.name)) continue;
    const i = known.findIndex((k) => Math.hypot(k.position.x - p.position.x, k.position.y - p.position.y) < 0.5);
    if (i < 0) known.push(p); else if (known[i]!.network === undefined) known[i] = p;
  }
  const mine = new Set([...lines].filter((n) => n > 0));
  const engines = known.filter((k) => k.network !== undefined && mine.has(k.network));
  const unlearned = known.filter((k) => k.network === undefined);
  return { state: engines.length ? 'on' : !mine.size || unlearned.length ? 'unknown' : 'off', engines, unlearned };
}
