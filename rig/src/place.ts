// Where a player's body is: which surface (a planet or a space platform), and for the caches that remember positions, whose
// positions they are. A position without its surface means nothing: 10, 20 on Nauvis is another place than 10, 20 on Vulcanus.
// Reads only. Every combat read (combat.ts) carries the place too, so a change is noticed within seconds.
import type { Bridge } from './bridge.ts';
import { query } from './senses.ts';

/** Records from before surfaces were kept belong here, and it is named to nobody. */
export const HOME = 'nauvis';

/** surface: its name in the game. platform: the name of the platform the player is aboard; over: the planet it stands at (none on the way). */
export type Place = { surface: string; platform?: string; over?: string };

/** The name of a file of positions for this surface: the old name at home, so running sessions keep theirs, else "NAME@SURFACE.json". */
export const surfaceFile = (name: string, surface = HOME): string =>
  (surface === HOME ? name : name.replace(/(?=\.[a-z]+$)/, `@${encodeURIComponent(surface)}`));

/** Lua: `place` from the player P. The body counts, not a remote view: aboard, the view may show a planet. */
export const PLACE = `local place = {surface = P.physical_surface.name}
do
  local ship = P.physical_surface.platform
  if ship then
    place.platform = ship.name
    local at = ship.space_location
    if at then place.over = at.name end
  end
end`;

const placeOf = (v: unknown): Place | undefined => {
  const p = v as Partial<Place> | undefined;
  return p && typeof p.surface === 'string' ? { surface: p.surface, ...(p.platform === undefined ? {} : { platform: p.platform }), ...(p.over === undefined ? {} : { over: p.over }) } : undefined;
};

/** Where the body of this player is. */
export async function readPlace(b: Bridge, player: string): Promise<Place> {
  const p = placeOf(await query(b, `local P = game.get_player(A.player)\n${PLACE}\nreturn helpers.table_to_json(place)`, { player }));
  if (!p) throw new Error('the client did not say on which surface the player is');
  notePlace(b, p);
  return p;
}

type Kept = { place: Place; keys: Map<string, object>; told: ((now: Place) => void)[] };
const kept = new WeakMap<object, Kept>();
const of = (owner: object): Kept => { let k = kept.get(owner); if (!k) kept.set(owner, (k = { place: { surface: HOME }, keys: new Map(), told: [] })); return k; };

/** What a read showed of the place of this owner (a bridge). A change is told to those who asked for it, before anything else uses the read. */
export function notePlace(owner: object, now: unknown): void {
  const next = placeOf(now), k = of(owner);
  if (!next || (next.surface === k.place.surface && next.platform === k.place.platform && next.over === k.place.over)) return;
  k.place = next;
  for (const f of k.told) f(next);
}
/** Calls f at each change of place (also when a platform leaves or reaches a planet). */
export const onPlace = (owner: object, f: (now: Place) => void): void => { of(owner).told.push(f); };
/** The place last read; at home until one was. */
export const placeNow = (owner: object): Place => kept.get(owner)?.place ?? { surface: HOME };

/** The key for a cache of positions: the owner itself at home, another object per other surface. What was seen on one is not known on the other. */
export function placeKey(owner: object): object {
  const k = kept.get(owner), on = k?.place.surface ?? HOME;
  if (!k || on === HOME) return owner;
  let key = k.keys.get(on);
  if (!key) k.keys.set(on, (key = {}));
  return key;
}
