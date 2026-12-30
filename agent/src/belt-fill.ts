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
  const line = `this belt line of about ${LINE_TILES} tiles (fewer at an end)`;
  if (!total) return `empty: nothing on ${line}`;
  // More than the line holds: more pieces were counted than a straight run has, so the length is not known.
  if (total > LINE_TILES * PER_TILE) return `${what} on this belt and the pieces joined to it, more than ${LINE_TILES} tiles: how full a tile is cannot be told here`;
  const each = Math.round((total / LINE_TILES) * 10) / 10;
  const word = total === LINE_TILES * PER_TILE ? 'packed' : 'part full';
  return `${what} on ${line}, both lanes together: about ${each} a tile of at most ${PER_TILE}, ${word}`;
}
