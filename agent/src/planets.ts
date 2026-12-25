// What the team remembers of making things, planet by planet, for goals about an item that may be made on any of them; and the goals
// that were found impossible at a place, which rest there. Kept on the board (Board.planets), alone in the process. Every agent writes
// down what its own looks showed (the production window, look_by_hand) of the items the charter's goals name; nothing is read from the game here.
import { Memory, type MemorySnapshot } from '../../rig/src/memory.ts';
import { HOME } from '../../rig/src/place.ts';
import type { Frame, ProductionView } from '../../rig/src/production.ts';
import type { Charter, Goal } from './goals.ts';

/** n: made a minute, as the window of that frame showed it. */
type Rate = { n: number; tick: number };
/** A machine as look_by_hand saw it (the 'byhand' fact), and who saw it. */
type Machine = { value: { name: string; makes?: string[] }; tick: number; by: string };
type Made = { rates: Record<string, Partial<Record<Frame, Rate>>>; machines: Record<string, Machine> };
type Rest = { reason: string; n: number; tick: number; until?: number; /** The technologies it names that were researched then. */ had: string[] };
export type Planets = { /** The surfaces somebody looked at production or machines on. */ places?: string[]; /** By surface. */ made?: Record<string, Made>; /** By restKey. */ rests?: Record<string, Rest> };

/** What was seen on another planet counts this long for a goal (2 game hours): nobody may be there to look again. */
export const KEPT_TICKS = 2 * 3600 * 60;
/** An item is made on a planet when a line there makes this many a minute; a mall machine makes fewer. */
export const LINE_PER_MINUTE = 10;
/** A goal blocked twice for the same reason is not offered again there for this long (3 game hours). */
export const BLOCKED_REST_TICKS = 3 * 3600 * 60;
/** Two blocks further apart than this are no pair. */
const PAIR_TICKS = BLOCKED_REST_TICKS;
const MAX_MACHINES = 200;

/** The item a goal is about making, wherever that is. A rate that must hold for a while is judged by looks on the spot, so it is not one. */
export function madeItem(g: Goal): string | undefined {
  const c = g.check;
  if (!c || g.sustainMinutes !== undefined) return undefined;
  return c.kind === 'rate' || (c.kind === 'state' && (c.is === 'runs_itself' || c.is === 'has_modules')) ? c.item : undefined;
}
/** The items the goals of a tree are about making. */
export const itemsOf = (gs: Goal[]): string[] => gs.flatMap((g) => [madeItem(g) ?? [], itemsOf(g.children ?? [])].flat());

/** Writes down what this agent's looks showed of the charter's items, on every surface it was on. The newest look at a thing stands. */
export function noteMade(p: Planets, memory: Memory, charter: Charter, by: string, tick: number): void {
  const items = [...new Set(itemsOf(charter.goals))];
  if (!items.length) return;
  const facts = memory.snapshot((kind, key) => !(kind === 'byhand' || (/^production_/.test(kind) && key === 'me')));
  const seen = new Map<string, Record<string, Machine>>();
  for (const [name, of] of Object.entries(facts)) {
    const [, on = HOME, kind = name] = /^@(.+) (\S+)$/.exec(name) ?? [];
    if (!p.places?.includes(on)) (p.places ??= []).push(on);
    const page = (): Made => ((p.made ??= {})[on] ??= { rates: {}, machines: {} });
    if (kind === 'byhand') {
      seen.set(on, Object.fromEntries(Object.entries(of).flatMap(([key, f]) => {
        const value = f.value as Machine['value'];
        return value.makes?.some((i) => items.includes(i)) ? [[key, { value, tick: f.tick, by }]] : [];
      })));
      continue;
    }
    const f = of.me!, frame = kind.slice('production_'.length) as Frame, rows = (f.value as ProductionView).rows;
    for (const item of items) {
      const n = rows.find((r) => r.item === item)?.produced ?? 0, old = p.made?.[on]?.rates[item];
      if (!n && !old) continue; // never made there: nothing to keep
      const had = old?.[frame];
      if (!had || had.tick < f.tick || had.tick > tick) (page().rates[item] ??= {})[frame] = { n, tick: f.tick };
    }
  }
  for (const on of new Set([...Object.keys(p.made ?? {}), ...seen.keys()])) {
    const mine = seen.get(on) ?? {}, old = p.made?.[on]?.machines ?? {}, all: Record<string, Machine> = {};
    // what this agent saw before and no longer knows is gone: its next look at the place did not show it. With no such fact at all it has only forgotten.
    for (const [key, m] of Object.entries(old)) if ((m.by !== by || !seen.has(on)) && m.tick <= tick) all[key] = m;
    for (const [key, m] of Object.entries(mine)) if (!all[key] || all[key].tick <= m.tick) all[key] = m;
    const kept = Object.entries(all).sort(([, a], [, b]) => b.tick - a.tick).slice(0, MAX_MACHINES);
    if (kept.length || p.made?.[on]) ((p.made ??= {})[on] ??= { rates: {}, machines: {} }).machines = Object.fromEntries(kept);
  }
}

/** What the team knows of the item on the surfaces but this one: made a minute by a look of that frame, and its age in ticks. None once a newer look of any frame showed none: the line stands still. */
export function ratesElsewhere(p: Planets | undefined, here: string, item: string, frame: Frame, tick: number): { surface: string; n: number; age: number }[] {
  return Object.entries(p?.made ?? {}).flatMap(([surface, m]) => {
    const of = m.rates[item], r = of?.[frame];
    if (surface === here || !r || r.tick > tick) return [];
    const none = Object.values(of!).some((x) => !x.n && x.tick > r.tick && x.tick <= tick);
    return [{ surface, n: none ? 0 : r.n, age: tick - r.tick }];
  });
}

/** The machines that make the item on the other surfaces, each surface as a Memory of look_by_hand facts, so the goal checks read them as their own. */
export function machinesElsewhere(p: Planets | undefined, here: string, item: string, tick: number): { surface: string; memory: Memory }[] {
  return Object.entries(p?.made ?? {}).flatMap(([surface, m]) => {
    const of = Object.entries(m.machines).filter(([, x]) => x.tick <= tick && x.value.makes?.includes(item));
    if (surface === here || !of.length) return [];
    const memory = new Memory(), byhand: MemorySnapshot[string] = {};
    for (const [key, x] of of) byhand[key] = { value: x.value, tick: x.tick, wall: 0, invalid: false };
    memory.restore({ byhand });
    return [{ surface, memory }];
  });
}

/** A space platform's surface: it passes, so nothing is made there for good. */
const onPlatform = (surface: string): boolean => surface.startsWith('platform-');
/** The newest look at the item on a surface, whatever its frame; of two at one tick the 10 minute one. */
function newest(p: Planets | undefined, on: string, item: string): Rate | undefined {
  const r = p?.made?.[on]?.rates[item];
  return [r?.['10m'], r?.['1h'], r?.['1m']].reduce((best, x) => (x && (!best || x.tick > best.tick) ? x : best), undefined);
}
/** How old the newest look at the item on this surface is, in ticks, once it no longer counts (KEPT_TICKS): somebody there looks again. */
export function lookedLongAgo(p: Planets | undefined, on: string, item: string | undefined, tick: number): number | undefined {
  const r = item ? newest(p, on, item) : undefined;
  return r && tick - r.tick > KEPT_TICKS ? tick - r.tick : undefined;
}

/** The other planet whose line makes the item, more of it than is made here: more of it is made there. However old the look is, for a line does not move; a newer look that shows none ends it. */
export function madeOn(p: Planets | undefined, here: string, item: string | undefined): { surface: string; n: number } | undefined {
  if (!item) return undefined;
  const line = (on: string): number => newest(p, on, item)?.n ?? 0;
  const best = Object.keys(p?.made ?? {}).filter((s) => s !== here && !onPlatform(s)).map((surface) => ({ surface, n: line(surface) })).sort((a, b) => b.n - a.n)[0];
  return best && best.n >= LINE_PER_MINUTE && best.n > line(here) ? best : undefined;
}

/** A goal at a place; an edited check is another goal. */
const restKey = (g: Goal, here: string): string => `${here} ${g.id} ${JSON.stringify(g.check)}`;

/** The technologies among these a text names. */
const namedIn = (text: string, techs: string[]): string[] => { const t = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `; return techs.filter((x) => t.includes(` ${x.replace(/-/g, ' ')} `)); };

/**
 * An agent ended its task on this goal as blocked. The second time in a row for the same reason the goal rests here, for every agent. Only a
 * goal about making an item, and only once the team knows another planet: any other can be met here alone, and what blocks it may pass in minutes.
 */
export function noteBlocked(p: Planets, g: Goal, here: string, reason: string, tick: number, researched: string[], same: (a: string, b: string) => boolean): void {
  if (!madeItem(g) || !p.places?.some((x) => x !== here && !onPlatform(x))) return;
  const all = (p.rests ??= {});
  for (const [k, r] of Object.entries(all)) if (r.tick > tick || tick - r.tick > PAIR_TICKS + BLOCKED_REST_TICKS) delete all[k];
  const key = restKey(g, here), old = all[key], again = old && tick - (old.until ?? old.tick) <= PAIR_TICKS && same(old.reason, reason);
  const n = again ? old.n + 1 : 1;
  all[key] = { reason: reason.replace(/\s+/g, ' ').slice(0, 300), n, tick, had: namedIn(reason, researched), ...(n >= 2 ? { until: tick + BLOCKED_REST_TICKS } : {}) };
}
/** The reason a goal rests for here, while it does. A technology the reason names that was researched since ends it. */
export function restsFor(p: Planets | undefined, g: Goal, here: string, tick: number, researched: string[]): string | undefined {
  const r = p?.rests?.[restKey(g, here)];
  return r?.until !== undefined && r.tick <= tick && tick < r.until && namedIn(r.reason, researched).every((x) => r.had.includes(x)) ? r.reason : undefined;
}
