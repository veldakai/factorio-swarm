// How full the belt a player looks at is. The hover read gives one sum over the belt and the pieces just before and after it
// (senses.ts, both lanes of all of them together), so the answer says that, never a bare number that reads as one tile's.

/** Pieces the read covers on a straight run; fewer at an end of the belt. */
export const LINE_TILES = 5;
/** Items one tile holds: 4 on each lane. */
export const PER_TILE = 8;

export function beltFill(type: string, contents: readonly { name: string; count: number }[]): string {
  const total = contents.reduce((n, c) => n + c.count, 0);
  const what = contents.map((c) => `${c.count} ${c.name}`).join(' and ');
  // An underground holds what is in its hidden tiles and a splitter is two tiles wide: no length to divide by.
  if (type !== 'transport-belt') {
    return total ? `${what} on this ${type} and the belts joined to it: how full a tile is cannot be told here; look at a plain belt tile`
      : `empty: nothing on this ${type} and the belts joined to it`;
  }
  const line = `this belt line of ${LINE_TILES} tiles mid-run (4 at an end, 1 if alone)`;
  if (!total) return `empty: nothing on ${line}`;
  // The length is not known from the read, so no per-tile figure: two belts compare by the count and this line.
  const full = LINE_TILES * PER_TILE;
  const said = `${what} on ${line}, both lanes together: `;
  if (total < full) return `${said}part full if this is the middle of a run, but may be packed if the belt is short or ends here (a packed end reads about 32, a packed lone tile 8)`;
  if (total === full) return `${said}packed if this is a plain run, but an underground belt or splitter beside it, or stacked items, can raise the sum`;
  return `${said}more than a plain run of unstacked items holds (${full}), so how full it is cannot be told (an underground belt or splitter beside it, or stacked items, can raise the sum)`;
}
