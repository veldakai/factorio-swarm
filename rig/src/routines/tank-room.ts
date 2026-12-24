// Room for a tank beside a nest (tank_nest): a straight lane from its block of turrets to the place it shoots from, so wide that the
// tank turns round in it without a stop, with no water, cliff, tree or building in it. In such a lane it was never held; between trees
// and at a shore it was, and in the acid of two kinds of spitters a tank that stands does not start again (docs/nests.md, acid).
import { smooth, speedFor, speeds, TANK, type Way } from '../drive-path.ts';
import type { Pos } from '../senses.ts';
import { BLOCK, type ReadBlock } from '../wayfind.ts';

/** Half the width of a lane: the two tracks of the loop lie TRACK tiles beside its middle, the rest is the tank and what it swings out. */
export const HALF = 9, TRACK = 6;
/** The middle of the turn lies so far from the target: the way there is rounded, so the tank comes to 28 tiles; the cannon reaches 35. */
export const TURN_AT = 32;
/** The lane may come from so many degrees to either side of the block. */
const SIDES = [0, 12, -12, 24, -24, 36, -36, 48, -48, 60, -60];
const FAR = 12; // tiles up to which free land is measured

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
export type Lane = { from: Pos; to: Pos };
/** Tiles from a place to the nearest thing that stops a tank or land not on the map, at most FAR. */
export type Clear = (p: Pos) => number;

/** Reads the land of a box once. */
export async function clearOf(read: ReadBlock, box: { x0: number; y0: number; x1: number; y1: number }): Promise<Clear> {
  const bx0 = Math.floor(box.x0 / BLOCK), by0 = Math.floor(box.y0 / BLOCK), nx = Math.floor(box.x1 / BLOCK) - bx0 + 1, ny = Math.floor(box.y1 / BLOCK) - by0 + 1;
  const w = nx * BLOCK, h = ny * BLOCK, x0 = bx0 * BLOCK, y0 = by0 * BLOCK, solid = new Uint8Array(w * h), room = new Float32Array(w * h).fill(FAR);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const s = await read(bx0 + i, by0 + j);
    for (let k = 0; k < s.length; k++) if (s[k] !== '0' && s[k] !== 'b') solid[(j * BLOCK + Math.floor(k / BLOCK)) * w + i * BLOCK + (k % BLOCK)] = 1;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = y * w + x;
    if (!solid[k]) continue;
    room[k] = 0;
    if (x && y && x < w - 1 && y < h - 1 && solid[k - 1] && solid[k + 1] && solid[k - w] && solid[k + w]) continue; // inside: its edge counts
    for (let j = Math.max(0, y - FAR); j <= Math.min(h - 1, y + FAR); j++) for (let i = Math.max(0, x - FAR); i <= Math.min(w - 1, x + FAR); i++) {
      const d = Math.hypot(i - x, j - y), n = j * w + i;
      if (d < room[n]!) room[n] = d;
    }
  }
  return (p) => { const x = Math.floor(p.x) - x0, y = Math.floor(p.y) - y0; return x < 0 || y < 0 || x >= w || y >= h ? 0 : room[y * w + x]!; };
}

/** Free tiles to either side along the whole lane and round its ends, and where it is narrowest. */
export function widthOf(clear: Clear, l: Lane): { half: number; at: Pos } {
  const n = Math.max(1, Math.ceil(dist(l.from, l.to)));
  let half = Infinity, at = l.from;
  for (let i = 0; i <= n; i++) {
    const p = { x: l.from.x + ((l.to.x - l.from.x) * i) / n, y: l.from.y + ((l.to.y - l.from.y) * i) / n }, c = clear(p);
    if (c < half) { half = c; at = p; }
  }
  return { half, at };
}

/** Tiles from a place to the middle line of the lane. */
export function aside(l: Lane, p: Pos): number {
  const x = l.to.x - l.from.x, y = l.to.y - l.from.y, t = Math.max(0, Math.min(1, ((p.x - l.from.x) * x + (p.y - l.from.y) * y) / (x * x + y * y || 1)));
  return dist(p, { x: l.from.x + x * t, y: l.from.y + y * t });
}

export type Found = Lane & { half: number; at: Pos };
/** The lanes from there to a place 32 tiles from the target, those wide enough first, the shortest first among them; else the widest. off: how near to other nests and worms a lane may come. */
export function lanesTo(clear: Clear, from: Pos, target: Pos, off: { at: Pos; tiles: number }[]): Found[] {
  const a0 = Math.atan2(from.y - target.y, from.x - target.x);
  return SIDES.map((d) => { const a = a0 + (d * Math.PI) / 180; return { from, to: { x: target.x + Math.cos(a) * TURN_AT, y: target.y + Math.sin(a) * TURN_AT } }; })
    .filter((l) => off.every((o) => aside(l, o.at) >= o.tiles)).map((l) => ({ ...l, ...widthOf(clear, l) }))
    .sort((a, b) => Math.min(HALF, b.half) - Math.min(HALF, a.half) || dist(a.from, a.to) - dist(b.from, b.to));
}

/** Where along the lane behind a block the tank has room to wait: want, or the nearest free place to it that is at least max behind (negative:
 *  away from the nest). Free: 7 tiles long, 6 wide, and the lane from there up to until. Undefined: nowhere within 10 tiles of want. */
export async function behindOf(cell: (x: number, y: number) => Promise<string>, at: (along: number, side: number) => Pos, want: number, max: number, until: number): Promise<number | undefined> {
  const free = async (from: number, to: number): Promise<boolean> => {
    for (let a = from; a <= to; a++) for (let s = -3; s < 3; s++) {
      const p = at(a, s + 0.5);
      if (!'0b'.includes(await cell(Math.floor(p.x), Math.floor(p.y)))) return false;
    }
    return true;
  };
  for (let d = 0; d <= 10; d++) for (const a of d ? [want + d, want - d] : [want]) if (a <= max && (await free(a - 3, Math.max(a + 3, until)))) return a;
  return undefined;
}

/** Out by the gate of the block, on one side of the lane, round at its end and home on the other side, without a stop. */
export function loopIn(l: Lane, here: Pos, gate: Pos, home: Pos, dir: 1 | -1, clear: Clear): Way[] {
  const a = Math.atan2(l.to.y - l.from.y, l.to.x - l.from.x), on = (c: Pos, d: number, r = TRACK): Pos => ({ x: c.x + Math.cos(a + d) * r, y: c.y + Math.sin(a + d) * r });
  const round = Array.from({ length: 9 }, (_, i) => on(l.to, dir * (Math.PI / 2 - (i * Math.PI) / 8)));
  return drivable([here, gate, on(l.from, (dir * Math.PI) / 2, TRACK / 2), ...round, on(l.from, (-dir * Math.PI) / 2, TRACK / 2), gate, home], clear);
}

/** A line of corners as a way with its speeds. */
export const drivable = (corners: Pos[], clear: Clear): Way[] => speeds(smooth(corners, clear), TANK, (p) => ({ v: speedFor(clear(p), TANK.top) }));

/** The ground with everything outside the lane closed, but for the tiles round the gate and home. */
export const inside = (read: ReadBlock, l: Lane, home: Pos, gate: Pos): ReadBlock => async (bx, by) => {
  const s = await read(bx, by), yard = { from: home, to: gate };
  let out = '';
  for (let k = 0; k < s.length; k++) {
    const p = { x: bx * BLOCK + (k % BLOCK) + 0.5, y: by * BLOCK + Math.floor(k / BLOCK) + 0.5 };
    out += aside(l, p) <= HALF || aside(yard, p) <= HALF ? s[k] : '1';
  }
  return out;
};
