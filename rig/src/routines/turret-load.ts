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
/** What self() shows of the magazines: the bag, the HUD's ammunition slots and its guns. */
export type Carried = { inventory: Bag; ammo?: Bag; guns?: Bag };
/** Magazines of a kind that stay in the ammunition slots while a gun is carried (the hand-out of insertInto keeps as many). */
const OWN_GUN = 10;
export type LoadHands = Pick<Player, 'self' | 'insertInto' | 'clearCursor'>;
export type Loaded = { x: number; y: number; ammo: string; magazines: number };

const held = (bag: Bag, kind: string) => bag.reduce((n, s) => n + (s.name === kind ? s.count : 0), 0);
export const magazines = (bag: Bag) => KINDS.reduce((n, k) => n + held(bag, k), 0);
/** What can go into turrets: the bag and the ammunition slots (insertInto moves those to the bag), without the own gun's share. */
export function spare(me: Carried): Bag {
  return KINDS.map((name) => {
    const slot = held(me.ammo ?? [], name), all = held(me.inventory, name) + slot;
    return { name, count: slot && me.guns?.length ? Math.max(0, all - OWN_GUN) : all };
  });
}
export const inSlots = (me: Carried) => magazines(me.ammo ?? []);
const kindsSaid = (bag: Bag) => KINDS.filter((k) => held(bag, k)).map((k) => `${held(bag, k)} ${k}`).join(', ') || 'no magazines';
/** Why nothing can be loaded, and how many of which kind would do. */
export function noLoad(me: Carried): string {
  const gun = !!me.guns?.length, slot = inSlots(me), bag = magazines(me.inventory);
  const short = KINDS.map((kind) => {
    const own = held(me.ammo ?? [], kind);
    return { kind, n: LEAST - held(me.inventory, kind) - own + (gun && own ? OWN_GUN : 0) };
  }).reduce((a, b) => (b.n < a.n ? b : a));
  const gunSaid = !gun ? '' : slot ? `; you carry ${slot} in your gun's ammo slots and ${bag} in the bag, and your own gun keeps ${OWN_GUN} of a kind`
    : `; if more go into an empty ammo slot, your own gun keeps ${OWN_GUN} of them`;
  return `${kindsSaid(spare(me))} to load with (a turret takes ${LEAST} of one kind): ${short.n} more of one kind needed${slot + bag ? ` (${short.kind})` : ''}${gunSaid}`;
}
/** Why a turret of a plan beyond what the magazines load gets none, from what was to spare at the start and what went in since. */
export function ranOut(start: Bag, loaded: readonly Loaded[], guns: number): string {
  const left = KINDS.map((name) => ({ name, count: held(start, name) - loaded.reduce((n, l) => n + (l.ammo === name ? l.magazines : 0), 0) }));
  const best = left.reduce((a, b) => (b.count > a.count ? b : a));
  const said = `${loaded.length} of ${guns} turrets loaded, `;
  if (best.count >= LEAST) return `${said}and the magazines at the start were not enough for this one`;
  return `${said}${kindsSaid(left)} left to load with: ${LEAST - Math.max(0, best.count)} more of one kind needed${best.count > 0 ? ` (${best.name})` : ''} for the next turret, ${LEAST} for each after`;
}
/** How many turrets the bag can load. */
export const loadable = (bag: Bag) => KINDS.reduce((n, k) => n + Math.floor(held(bag, k) / LEAST), 0);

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
    const me = await h.self();
    const what = share(spare(me), left);
    if (!what) return { ok: false, reason: noLoad(me) };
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
  const me = await h.self();
  if (!loadable(spare(me))) return { ok: false, reason: `not placed: ${noLoad(me)}` };
  const r = await put();
  const entity = (r as { entity?: { name?: string; position?: Pos } }).entity;
  // A failed placing may have put it down all the same: loaded when the answer shows it, else said.
  if (!r.ok && entity?.name !== TURRET) return { ...r, not_loaded: mayStand(at) };
  const l = await loadTurret(h, entity?.position ?? at, 1);
  if (!l.ok) return { ...r, not_loaded: `the turret stands EMPTY, load it with insert_into or pick it up: ${l.reason}` };
  const { ok: _, ...loaded } = l;
  return { ...r, loaded };
}
