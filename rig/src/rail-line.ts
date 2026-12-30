// Pure geometry of one straight east-west elevated rail line between two rail ramps (measured on 2.1.28): a ramp is 16 long and 4 wide
// with its centre at x even, y odd; its high end is 8 tiles toward the other ramp; an elevated straight rail is 2 tiles long and is
// drawn 3 tiles above its ground position; rail supports are placed by the game about every 20 tiles.
import type { Pos } from './senses.ts';

export const RAMP_HALF = 8;
/** Elevated rail is clicked where it is drawn, this far above its ground y. */
export const DRAWN_UP = 3;
/** Tiles one pair of clicks builds, and the most the two clicks may be apart (farther clicks can silently do nothing). */
export const CLICK_STEP = 20, CLICK_MAX = 28;
/** The outer tiles of a ramp that the refusal sentence looks at. The game asks for more (3 land tiles were refused, 5 taken): can_place decides. */
export const GROUND_END = 4;
/** The step from the west ramp: measured on 2.1.28 with cliffs under that end, 10 tiles built and 18 did not. */
export const WEST_STEP = 10;

export type Side = 'west' | 'east';
/** y: the ground row; west and east: the x of the two ramp centres. */
export type Line = { y: number; west: number; east: number };
export type RailPiece = { name: string; x: number; y: number; direction: number; layer: 'ground' | 'ramp' | 'elevated' | 'support' };
export type Box = { x1: number; y1: number; x2: number; y2: number };

const even = (n: number) => Number.isInteger(n) && n % 2 === 0;
const odd = (n: number) => Number.isInteger(n) && Math.abs(n % 2) === 1;

/** The line between two ramp centres, or why none is built there. The two may be given either way round. */
export function lineOf(a: Pos, b: Pos): { ok: true; line: Line } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) return no('give both ramp centres as numbers');
  if (Math.abs(b.y - a.y) > Math.abs(b.x - a.x)) return no('north-south lines are not built: only a straight line from west to east');
  if (a.y !== b.y) return no('curves are not built: both ramps need the same y');
  if (!odd(a.y)) return no(`y ${a.y} is off the rail grid: a ramp centre has an odd y`);
  if (!even(a.x) || !even(b.x)) return no('x is off the rail grid: a ramp centre of an east-west line has an even x');
  const west = Math.min(a.x, b.x), east = Math.max(a.x, b.x);
  if (east - west < 2 * RAMP_HALF) return no(`the ramps would overlap: their centres must be at least ${2 * RAMP_HALF} tiles apart`);
  return { ok: true, line: { y: a.y, west, east } };
}

export const rampCentre = (l: Line, side: Side): Pos => ({ x: side === 'west' ? l.west : l.east, y: l.y });
/** The way the ramp faces: its high end looks at the other ramp. */
export const rampFacing = (side: Side): 'east' | 'west' => (side === 'west' ? 'east' : 'west');
export const highEnd = (l: Line, side: Side): number => (side === 'west' ? l.west + RAMP_HALF : l.east - RAMP_HALF);

/** The tiles under the outer end of a ramp, which must be land (tile x, y is its north-west corner). */
export function groundTiles(l: Line, side: Side): Pos[] {
  const from = side === 'west' ? l.west - RAMP_HALF : l.east + RAMP_HALF - GROUND_END, out: Pos[] = [];
  for (let x = from; x < from + GROUND_END; x++) for (let y = l.y - 2; y < l.y + 2; y++) out.push({ x, y });
  return out;
}

/** Why a ground end cannot stand, from the oil tiles the player sees; undefined when none of them lies under it. */
export function groundRefusal(l: Line, side: Side, oil: Pos[]): string | undefined {
  const wet = new Set(oil.map((t) => `${t.x},${t.y}`));
  if (!groundTiles(l, side).some((t) => wet.has(`${t.x},${t.y}`))) return undefined;
  return `the ${side} ramp's ground end at x ${side === 'west' ? l.west - RAMP_HALF : l.east + RAMP_HALF} is on oil: move that ramp further ${side} onto land`;
}

/** The box the sense reads for a line: the ramps and what stands on the row. */
export const lineBox = (l: Line): Box => ({ x1: l.west - RAMP_HALF, y1: l.y - 2, x2: l.east + RAMP_HALF, y2: l.y + 2 });

export type LineState = { eastRamp: boolean; westRamp: boolean; /** The west end of the unbroken line from the east ramp. */ tip: number; connected: boolean };

/** How far the line stands, unbroken from the east ramp's high end westward. */
export function lineState(l: Line, rails: RailPiece[]): LineState {
  const ramp = (side: Side) => rails.some((r) => r.name === 'rail-ramp' && r.x === rampCentre(l, side).x && r.y === l.y && r.direction === (side === 'west' ? 4 : 12));
  const centres = new Set(rails.filter((r) => r.name === 'elevated-straight-rail' && r.y === l.y && r.direction % 8 === 4).map((r) => r.x));
  let tip = highEnd(l, 'east');
  while (centres.has(tip - 1) && tip > highEnd(l, 'west')) tip -= 2;
  const eastRamp = ramp('east'), westRamp = ramp('west');
  return { eastRamp, westRamp, tip, connected: eastRamp && westRamp && tip === highEnd(l, 'west') };
}

/** The two clicks that lengthen the line from its tip: on the end where it is drawn, then ahead. Call only while tip is east of the west ramp. */
export function clickPair(l: Line, tip: number): { from: Pos; to: Pos } {
  const y = l.y - DRAWN_UP;
  return { from: { x: tip + 0.5, y }, to: { x: Math.max(tip - CLICK_STEP, highEnd(l, 'west')) - 0.5, y } };
}

/** The other way round, for the last stretch: on the west ramp's high end, then ahead eastward, WEST_STEP tiles at most and not past the tip. */
export function westPair(l: Line, tip: number): [Pos, Pos] {
  const y = l.y - DRAWN_UP, end = highEnd(l, 'west');
  return [{ x: end - 0.5, y }, { x: Math.min(end + WEST_STEP, tip) + 0.5, y }];
}

export type Need = { rail: number; 'rail-ramp': number; 'rail-support': number };
/** What the bag must still hold. Supports: one for every CLICK_STEP tiles left (the lab run used 2 for 50 tiles). */
export function needed(l: Line, s: LineState): Need {
  const left = Math.max(0, (s.eastRamp ? s.tip : highEnd(l, 'east')) - highEnd(l, 'west'));
  return { rail: left / 2, 'rail-ramp': Number(!s.eastRamp) + Number(!s.westRamp), 'rail-support': Math.ceil(left / CLICK_STEP) };
}
