// Only the living bait of a running strike is silent: its own lasers and poles, at their noted places (Board.attackLook). Everything else near it,
// a drill or a gun turret, calls as anywhere. The block calls once, when it is lost: a pole or substation of it (of its way back too) or a roboport at it destroyed, or
// more than half of its lasers fallen and not rebuilt, however long that took. Then the striker, else the nearest within BAIT_CALL_TILES.
import { LASER } from '../../rig/src/routines/strike-plan.ts';
import { STRIKE_KEPT_MS, type StrikeNote } from './strike-note.ts';

/** A roboport destroyed within so many tiles of the box is the block's loss. */
export const BAIT_TILES = 15;
/** Another than the striker is called to a lost block only from nearer than this. */
export const BAIT_CALL_TILES = 150;
/** Robots mend a pole within so many ticks. Until then a lost block calls nobody else; a laser of it hit later, with not more than half fallen, shows that it lives again. */
export const MEND_TICKS = 3600;
/** A lost block is told this long to the one called. */
export const LOST_TOLD_MS = 2 * 60_000;

type Pos = { x: number; y: number };
export type BaitAlert = Pos & { type: string; name?: string; tick?: number };
const same = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y) < 1;
const inBlock = (box: StrikeNote['box'], p: Pos): boolean =>
  p.x >= box.left_top.x - BAIT_TILES && p.x <= box.right_bottom.x + BAIT_TILES && p.y >= box.left_top.y - BAIT_TILES && p.y <= box.right_bottom.y + BAIT_TILES;

/** Bait of a strike that runs or holds, not lost. The note loses its bait mark when the nest is reported dead (nestDead). */
export const living = (n: StrikeNote, now: number): boolean =>
  !!n.bait && n.lostAt === undefined && n.given_up === undefined && (!!n.holds || (!n.left && n.asleep === undefined)) && now - (n.asleep ?? n.seen) <= STRIKE_KEPT_MS;

/** A pole of the block or of its way back: without either it may go dark. */
const isPole = (n: StrikeNote, a: BaitAlert): boolean => [...n.poles, ...n.ways].some((p) => p.name === a.name && same(p, a));
const isRoboportLost = (n: StrikeNote, a: BaitAlert): boolean => a.type === 'entity_destroyed' && a.name === 'roboport' && inBlock(n.box, a);
/** The alert is the block's: a part of it at its noted place, or the roboport at it destroyed. */
export const covers = (n: StrikeNote, a: BaitAlert): boolean =>
  (a.name === LASER && n.lasers.some((l) => same(l, a))) || isPole(n, a) || isRoboportLost(n, a);

/** Counts the block's fallen lasers on its note: one seen standing or hit after its fall is rebuilt and off the count. True: the block is lost. */
export function countBait(n: StrikeNote, alerts: BaitAlert[], seen: (Pos & { tick: number; dead?: boolean })[]): boolean {
  const fallen = (n.fallen ??= []);
  for (const f of fallen) {
    const back = [...seen.filter((l) => !l.dead), ...alerts.filter((a) => a.type !== 'entity_destroyed' && a.name === LASER)].find((l) => (l.tick ?? 0) > f.tick && same(l, f));
    if (back) Object.assign(f, { up: true, tick: back.tick });
  }
  for (const a of alerts) {
    if (a.type !== 'entity_destroyed' || a.name !== LASER || !n.lasers.some((l) => same(l, a))) continue;
    const tick = a.tick ?? 0, f = fallen.find((x) => same(x, a));
    if (!f) fallen.push({ x: a.x, y: a.y, tick });
    else if (tick > f.tick) { f.tick = tick; delete f.up; }
  }
  return alerts.some((a) => (a.type === 'entity_destroyed' && isPole(n, a)) || isRoboportLost(n, a)) || fallen.filter((f) => !f.up).length * 2 > n.lasers.length;
}

/** A lost block that stands again: its bait is silent once more, and its next loss calls again. */
export function revive(n: StrikeNote, alerts: BaitAlert[], seen: Parameters<typeof countBait>[2]): void {
  const lost = n.lostTick ?? 0, after = alerts.filter((a) => (a.tick ?? 0) > lost);
  if (countBait(n, after, seen)) return;
  if (!after.some((a) => a.type !== 'entity_destroyed' && a.name === LASER && (a.tick ?? 0) > lost + MEND_TICKS && covers(n, a))) return;
  delete n.lostAt; delete n.lostTick; delete n.lostBy;
}
