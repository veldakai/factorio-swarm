// Where one more electric pole goes so that a machine gets power: inside the supply square of the new pole, within wire
// reach of a pole that stands, on a free tile that is not reserved, on screen. Pure geometry; "free" is asked of the caller (the placement
// probe a player gets from the ghost) and the standing poles are the ones the screen shows.
import type { Box, Pos } from './senses.ts';

/** What a pole kind is: half the side of the square it powers (small pole 2.5) and how far its wire reaches (small pole 7.5). */
export type PoleKind = { name: string; supply: number; wire: number };
export type StandingPole = PoleKind & { position: Pos };

/** Distance from a point to the nearest point of a box (0 inside). */
export function boxGap(p: Pos, box: Box): number {
  const dx = Math.max(box.left_top.x - p.x, 0, p.x - box.right_bottom.x);
  const dy = Math.max(box.left_top.y - p.y, 0, p.y - box.right_bottom.y);
  return Math.hypot(dx, dy);
}

/** The pole's supply square overlaps the box by more than an edge: a machine only touching the square is not powered. */
export function covers(pole: { position: Pos; supply: number }, box: Box): boolean {
  const { x, y } = pole.position, s = pole.supply;
  return box.left_top.x < x + s && box.right_bottom.x > x - s && box.left_top.y < y + s && box.right_bottom.y > y - s;
}

const key = (p: Pos) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
const FACING: Pos[] = [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }]; // direction 0, 4, 8, 12: north, east, south, west

/**
 * Tiles that will hold a belt or chest later, so a pole is not suggested there: the tiles directly in front of and behind every
 * inserter (its pickup and drop tiles; 2 away too for a long-handed one) and the tiles along the output side of every mining drill.
 * Tile centres. The side of an inserter's arrow does not matter: both are kept.
 */
export function reservedTiles(list: { name: string; type: string; position: Pos; box: Box; direction: number }[]): Pos[] {
  const out: Pos[] = [];
  for (const e of list) {
    const v = FACING[(Math.round(e.direction / 4) % 4 + 4) % 4];
    const at = (x: number, y: number) => out.push({ x: Math.floor(x) + 0.5, y: Math.floor(y) + 0.5 });
    if (e.type === 'inserter') {
      for (const k of e.name.includes('long') ? [-2, -1, 1, 2] : [-1, 1]) at(e.position.x + v.x * k, e.position.y + v.y * k);
    } else if (e.type === 'mining-drill') {
      const w = e.box.right_bottom.x - e.box.left_top.x, h = e.box.right_bottom.y - e.box.left_top.y;
      const reach = (v.x ? w : h) / 2 + 0.5, across = v.x ? h : w;
      for (let i = 0; i < Math.round(across); i++) { const o = i - (Math.round(across) - 1) / 2; at(e.position.x + v.x * reach + (v.x ? 0 : o), e.position.y + v.y * reach + (v.y ? 0 : o)); }
    }
  }
  return out;
}

export const nearestFirst = (poles: StandingPole[], box: Box): StandingPole[] =>
  [...poles].sort((a, b) => boxGap(a.position, box) - boxGap(b.position, box));

export type PoleSpot =
  | { ok: true; spot: Pos; from: StandingPole; gap: number }
  | { ok: false; reason: 'no pole' | 'no spot'; nearest?: StandingPole; gap?: number };

const inside = (p: Pos, b: Box) => p.x >= b.left_top.x && p.x <= b.right_bottom.x && p.y >= b.left_top.y && p.y <= b.right_bottom.y;
const BATCH = 12;

/**
 * The tile for a new pole of `kind` that powers `box`, joined to the nearest standing pole that has such a tile (wire reach is the
 * shorter of the two poles' reaches), closest to the machine first. Tiles inside `within` (the screen) only. `free` says for a list
 * of tile centres which ones the game would let a pole stand on.
 */
export async function suggestPole(o: { box: Box; poles: StandingPole[]; kind: PoleKind; free: (spots: Pos[]) => Promise<boolean[]>; within?: Box; avoid?: Pos[] }): Promise<PoleSpot> {
  const poles = nearestFirst(o.poles, o.box);
  if (!poles.length) return { ok: false, reason: 'no pole' };
  const s = o.kind.supply;
  const tiles: Pos[] = [];
  const avoid = new Set((o.avoid ?? []).map(key));
  for (let x = Math.floor(o.box.left_top.x - s); x < Math.ceil(o.box.right_bottom.x + s); x++) {
    for (let y = Math.floor(o.box.left_top.y - s); y < Math.ceil(o.box.right_bottom.y + s); y++) {
      const p = { x: x + 0.5, y: y + 0.5 };
      if (covers({ position: p, supply: s }, o.box) && (!o.within || inside(p, o.within)) && !avoid.has(key(p))) tiles.push(p);
    }
  }
  for (const pole of poles) {
    const reach = Math.min(pole.wire, o.kind.wire);
    const near = tiles.filter((t) => Math.hypot(t.x - pole.position.x, t.y - pole.position.y) <= reach)
      .sort((a, b) => boxGap(a, o.box) - boxGap(b, o.box) || Math.hypot(a.x - pole.position.x, a.y - pole.position.y) - Math.hypot(b.x - pole.position.x, b.y - pole.position.y));
    for (let i = 0; i < near.length; i += BATCH) {
      const part = near.slice(i, i + BATCH);
      const ok = await o.free(part);
      const k = ok.findIndex(Boolean);
      if (k >= 0) return { ok: true, spot: part[k], from: pole, gap: boxGap(pole.position, o.box) };
    }
  }
  return { ok: false, reason: 'no spot', nearest: poles[0], gap: boxGap(poles[0].position, o.box) };
}
