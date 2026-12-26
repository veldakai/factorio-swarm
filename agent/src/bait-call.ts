// A laser block of a strike is meant to be shot at: while it stands, its alerts call nobody (Board.attackLook). It calls once, when it is lost:
// its substation or a roboport destroyed, or more than half of its turrets gone within GUARD_FALL_MS. Then the striker, else the nearest within BAIT_CALL_TILES.
import { STRIKE_KEPT_MS, type StrikeNote } from './strike-note.ts';

/** The block and so many tiles round it. */
export const BAIT_TILES = 15;
/** Another than the striker is called to a lost block only from nearer than this. */
export const BAIT_CALL_TILES = 150;
/** A lost block is told this long to one who has not had its alert. */
export const LOST_TOLD_MS = 2 * 60_000;

type Pos = { x: number; y: number };
type Box = StrikeNote['box'];
export const inBlock = (box: Box, p: Pos): boolean =>
  p.x >= box.left_top.x - BAIT_TILES && p.x <= box.right_bottom.x + BAIT_TILES && p.y >= box.left_top.y - BAIT_TILES && p.y <= box.right_bottom.y + BAIT_TILES;
/** The block stands for a strike of the last hour: one that runs, or one that holds (also while its ghosts are being redrawn). */
export const standing = (n: StrikeNote, now: number): boolean =>
  n.given_up === undefined && (!!n.holds || (!n.left && n.asleep === undefined)) && now - (n.asleep ?? n.seen) <= STRIKE_KEPT_MS;

/** Is it lost now? felled: turrets destroyed lately; destroyed: the destroyed things among the alerts of this look. */
export function lost(n: StrikeNote, felled: (Pos & { at: number })[], destroyed: (Pos & { name?: string })[], now: number, fallMs: number): boolean {
  const same = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y) < 1;
  if (destroyed.some((d) => (d.name === 'roboport' && inBlock(n.box, d)) || (d.name === 'substation' && n.poles.some((p) => same(p, d))))) return true;
  return n.lasers.filter((l) => felled.some((f) => now - f.at <= fallMs && same(f, l))).length * 2 > n.lasers.length;
}
