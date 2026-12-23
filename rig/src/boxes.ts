// The shape of things that block the way. The game gives a slanted thing (most cliffs, a car or tank under way, a flamethrower
// or railgun turret set diagonally) its box as if it stood straight, plus the turn round the middle of that box. Pure geometry.
import type { Pos } from './senses.ts';

/** [x0, y0, x1, y1] and, for a slanted one, its turn round the middle in full circles (0.125 is 45 degrees clockwise). */
export type SolidBox = number[];

/** True when a square of half width `half` (upright, as a character's box always is), centred at p, overlaps the box. Measured against the game: the same answer. */
export function hits(b: SolidBox, p: Pos, half: number): boolean {
  const [x0, y0, x1, y1, turn] = b as [number, number, number, number, number?];
  if (!turn) return p.x > x0 - half && p.x < x1 + half && p.y > y0 - half && p.y < y1 + half;
  const c = Math.cos(turn * 2 * Math.PI), s = Math.sin(turn * 2 * Math.PI), ac = Math.abs(c), as = Math.abs(s);
  const w = (x1 - x0) / 2, h = (y1 - y0) / 2, dx = p.x - (x0 + x1) / 2, dy = p.y - (y0 + y1) / 2;
  if (Math.abs(dx) >= half + w * ac + h * as || Math.abs(dy) >= half + w * as + h * ac) return false;
  const e = half * (ac + as);
  return Math.abs(dx * c + dy * s) < w + e && Math.abs(dy * c - dx * s) < h + e;
}

/** The upright box round it: [x0, y0, x1, y1]. */
export function bounds(b: SolidBox): [number, number, number, number] {
  const [x0, y0, x1, y1, turn] = b as [number, number, number, number, number?];
  if (!turn) return [x0, y0, x1, y1];
  const c = Math.abs(Math.cos(turn * 2 * Math.PI)), s = Math.abs(Math.sin(turn * 2 * Math.PI));
  const w = (x1 - x0) / 2, h = (y1 - y0) / 2, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const rx = w * c + h * s, ry = w * s + h * c;
  return [cx - rx, cy - ry, cx + rx, cy + ry];
}

/** Tiles from p to the nearest point of the box, 0 inside it. */
export function gapTo(b: SolidBox, p: Pos): number {
  const [x0, y0, x1, y1, turn] = b as [number, number, number, number, number?];
  let dx = p.x - (x0 + x1) / 2, dy = p.y - (y0 + y1) / 2;
  if (turn) {
    const c = Math.cos(turn * 2 * Math.PI), s = Math.sin(turn * 2 * Math.PI);
    [dx, dy] = [dx * c + dy * s, dy * c - dx * s];
  }
  return Math.hypot(Math.max(Math.abs(dx) - (x1 - x0) / 2, 0), Math.max(Math.abs(dy) - (y1 - y0) / 2, 0));
}

/** The boxes a character within r tiles of p can touch. */
export const boxesNear = (boxes: SolidBox[], p: Pos, r: number): SolidBox[] => boxes.filter((b) => {
  const [x0, y0, x1, y1] = b[4] ? bounds(b) : b as [number, number, number, number];
  return x0 < p.x + r && x1 > p.x - r && y0 < p.y + r && y1 > p.y - r;
});
