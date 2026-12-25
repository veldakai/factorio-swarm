// The words for a cut line (line-cuts.ts finds it): what is cut and where, what stands still for it, since when. Apart from the look, because
// the list of losses, the job and the call for broken lines say it too.
import type { Pos } from '../../rig/src/senses.ts';
import type { Cut, Loss } from './losses.ts';
import type { Marked } from './losses-nests.ts';

/** The longest line on a cut. */
export const LINE_CHARS = 200;
const LINE = { pipe: 'Pipe line', belt: 'Belt', pole: 'Power line' };
const LEFT: Record<string, string> = { nest: 'a nest is near', way: 'a nest is on the way', again: 'it fell twice', far: 'it lies far out' };
const some = (n: Record<string, number>): string => { const l = Object.entries(n).sort((a, b) => b[1] - a[1]), rest = l.slice(2).reduce((s, [, c]) => s + c, 0); return l.slice(0, 2).map(([name, c]) => `${c} ${name}`).join(' and ') + (rest ? ` and ${rest} more` : ''); };
/** The place in "name@x,y". */
export const spotOf = (s: string): Pos => { const [x, y] = s.slice(s.indexOf('@') + 1).split(',').map(Number); return { x: x!, y: y! }; };
const at = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;

/** What is cut and where, what stands still for it, since when; leave: why nobody goes there now. */
export function cutLine(c: Cut, now: number, leave?: string): string {
  const min = Math.floor((now - c.since) / 60_000), since = min < 1 ? 'since just now' : `for ${min} min`;
  const where = c.spots[0] ? ` at ${at(spotOf(c.spots[0]))}` : '';
  const one = Object.values(c.behind).reduce((s, n) => s + n, 0) === 1;
  const still = !c.spots.length ? `no machine behind it is seen standing still yet, ${since}`
    : c.full ? `${some(c.behind)}${where} cannot get rid of ${c.what ?? 'what they make'}, ${since}`
    : c.line === 'pole' ? `${some(c.behind)}${where} without power ${since}` : `${some(c.behind)}${where} ${one ? 'stands' : 'stand'} still without ${c.what ?? 'what it brings'} ${since}`;
  const tail = leave ? ` Not mended now: ${LEFT[leave] ?? leave}.` : '';
  return `${LINE[c.line]} cut at ${at(c)} (${some(c.gone)} gone): ${still}.`.slice(0, LINE_CHARS - tail.length) + tail;
}

/** The known cuts, one line each, the one that stops most first. Those left alone are named too. */
export function cutLines(list: Loss[], now: number): string[] {
  const by = new Map<string, { cut: Cut; leave?: string }>();
  for (const l of list as Marked[]) if (l.cut && !l.done && !l.lone) by.set(l.cut.id, { cut: l.cut, ...(l.leave ? { leave: l.leave.why } : {}) });
  return [...by.values()].sort((a, b) => Number(!!b.cut.first) - Number(!!a.cut.first) || a.cut.since - b.cut.since).map((c) => cutLine(c.cut, now, c.leave));
}
