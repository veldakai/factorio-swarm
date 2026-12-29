// A gun turret put down by hand gets its magazines at once, before anything else is built: an empty turret does not shoot,
// and whoever stands beside it dies. Used by build_plan (and so build_ghosts) and the place tool. The gesture is insertInto's.
import type { Player } from '../player.ts';
import type { Pos } from '../senses.ts';

export const TURRET = 'gun-turret';
/** Magazines a turret gets, and the fewest it is put down for. */
export const PER_TURRET = 20, LEAST = 10;
/** Best first. A turret gets one kind. */
export const KINDS = ['uranium-rounds-magazine', 'piercing-rounds-magazine', 'firearm-magazine'];

type Bag = readonly { name: string; count: number }[];
export type LoadHands = Pick<Player, 'self' | 'insertInto' | 'clearCursor'>;
export type Loaded = { x: number; y: number; ammo: string; magazines: number };

const held = (bag: Bag, kind: string) => bag.reduce((n, s) => n + (s.name === kind ? s.count : 0), 0);
export const magazines = (bag: Bag) => KINDS.reduce((n, k) => n + held(bag, k), 0);
/** How many turrets the bag can load. */
export const loadable = (bag: Bag) => KINDS.reduce((n, k) => n + Math.floor(held(bag, k) / LEAST), 0);
export const needed = (mags: number) => `${mags} magazines in the bag, ${LEAST} a turret needed`;

export const mayStand = (at: Pos) => `a gun-turret may stand empty at ${at.x},${at.y}: look and load it`;

/** What the next turret gets, with `left` turrets still to load: the best kind that fills one, shared when it does not fill all. */
export function share(bag: Bag, left: number): { item: string; count: number } | undefined {
  for (const item of KINDS) {
    const have = held(bag, item), fit = Math.floor(have / LEAST);
    if (fit) return { item, count: Math.min(PER_TURRET, Math.floor(have / Math.min(left, fit))) };
  }
  return undefined;
}

/** Loads the turret just put down. Never throws: ok false with the reason, also when fewer than LEAST went in. */
export async function loadTurret(h: LoadHands, at: Pos, left: number): Promise<({ ok: true } & Loaded) | { ok: false; reason: string }> {
  try {
    const what = share((await h.self()).inventory, left);
    if (!what) return { ok: false, reason: needed(magazines((await h.self()).inventory)) };
    const c = await h.clearCursor(); // the turrets themselves may be in the hand
    if (!c.ok) return c;
    const r = await h.insertInto({ name: TURRET, position: at }, what.item, what.count, { exact: true, asked: true });
    const moved = Number((r as { moved?: number }).moved ?? 0);
    if (moved >= LEAST) return { ok: true, x: at.x, y: at.y, ammo: what.item, magazines: moved };
    return { ok: false, reason: `${moved} ${what.item} went in${r.ok ? '' : `: ${r.reason}`}` };
  } catch (e) { return { ok: false, reason: e instanceof Error ? e.message : String(e) }; }
}

/** One turret by hand (the place tool): not put down without magazines for it, loaded once it stands. */
export async function placeLoaded<R extends { ok: boolean }>(h: LoadHands, at: Pos, put: () => Promise<R>): Promise<R | { ok: false; reason: string }> {
  const bag = (await h.self()).inventory;
  if (!loadable(bag)) return { ok: false, reason: `not placed: ${needed(magazines(bag))}` };
  const r = await put();
  const entity = (r as { entity?: { name?: string; position?: Pos } }).entity;
  // A failed placing may have put it down all the same: loaded when the answer shows it, else said.
  if (!r.ok && entity?.name !== TURRET) return { ...r, not_loaded: mayStand(at) };
  const l = await loadTurret(h, entity?.position ?? at, 1);
  if (!l.ok) return { ...r, not_loaded: `the turret stands EMPTY, load it with insert_into or pick it up: ${l.reason}` };
  const { ok: _, ...loaded } = l;
  return { ...r, loaded };
}
