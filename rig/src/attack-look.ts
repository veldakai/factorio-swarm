// One look at an attacked place on the map: opened, panned there and zoomed in as a person does, then what the map shows of enemies and own
// turrets (the read of combat.ts, bounded to that screen). Nothing is said of ground out of sight. The map is closed again.
import type { Combat } from './combat.ts';
import type { Looks } from './looks.ts';
import { moves, weigh } from './refuge.ts';
import type { Pos } from './senses.ts';

/** The square shown, from its middle; enemies within NEAR_TILES of the place count as at it. */
const HALF = 28;
export const NEAR_TILES = 40;
/** A turret under this share of its health may fall next. */
export const WEAK_BELOW = 0.5;

export type AttackLook = { enemies: number; /** in small biters */ worth: number; /** own turrets with ammunition, at WEAK_BELOW or more */ loaded: Pos[]; /** own turrets below it, or with the icon of an empty one */ weak: Pos[]; /** every own turret the map listed, also farther from the place */ listed?: Pos[]; /** the list was full: one that is not in it may stand all the same */ full?: boolean; /** all ground within SIGHT_TILES of the place is in sight, no fog: a turret there that is not listed stands no more, unless full */ sight?: boolean; /** those of them that need power, and whether they have it */ lasers?: (Pos & { power: boolean })[]; /** the game tick of the look */ tick?: number };
/** So many turrets a look lists at the most (combat.ts). */
export const LISTED_TURRETS = 24;
export type AttackLookHands = { looks: Pick<Looks, 'map' | 'combat'>; closeMap(): Promise<unknown> };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
export const weakTurrets = (c: Pick<Combat, 'turrets'>): Pos[] => c.turrets.filter((t) => t.empty || (t.health !== undefined && t.health < WEAK_BELOW)).map((t) => ({ x: t.x, y: t.y }));

/** undefined: the map did not show the place, or not all of it is in sight. listed, full, sight and tick are always given. */
export async function lookAtAttack(h: AttackLookHands, place: Pos): Promise<AttackLook | undefined> {
  try {
    const m = await h.looks.map({ left_top: { x: place.x - HALF, y: place.y - HALF }, right_bottom: { x: place.x + HALF, y: place.y + HALF } }, { refresh: true, keepOpen: true });
    if (!m.ok) return undefined;
    const c = await h.looks.combat();
    const here = c.enemies.filter(moves).map((e) => {
      const lots = e.groups?.length ? e.groups : [{ ...e.nearest, count: e.count }];
      return { ...e, nearest: place, count: lots.filter((l) => dist(l, place) <= NEAR_TILES).reduce((n, l) => n + l.count, 0) };
    });
    const { worth, count } = weigh({ position: place, enemies: here }, place);
    if (!c.sight && !count) return undefined; // fog: nothing is known
    const weak = weakTurrets(c), at = c.turrets.filter((t) => dist(t, place) <= NEAR_TILES);
    return { enemies: count, worth, loaded: at.filter((t) => t.loaded && !weak.some((w) => dist(w, t) < 1)).map((t) => ({ x: t.x, y: t.y })), weak: weak.filter((t) => dist(t, place) <= NEAR_TILES), listed: c.turrets.map(({ x, y }) => ({ x, y })), full: c.turrets.length >= LISTED_TURRETS, sight: c.sight === true, tick: c.tick,
      ...(c.turrets.some((t) => t.laser) ? { lasers: c.turrets.filter((t) => t.laser).map((t) => ({ x: t.x, y: t.y, power: !!t.loaded })) } : {}) };
  } finally {
    await h.closeMap();
  }
}
