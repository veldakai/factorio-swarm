// What lies in the bodies of dead players, as far as this agent can know it: its own (it was there when it died, and remembers the bag it
// carried) and any body it pointed at. A body does not expire in this game, so it counts as stock like a chest. Shared on the board the way
// chests are (chests.ts); one that was emptied or is no longer there stays marked, so that an older look does not bring it back.
import { BODY } from '../../rig/src/machines.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Hovered, Pos, SelfState } from '../../rig/src/senses.ts';
import type { Board } from './board.ts';
import { ago } from './seen-lying.ts';

export type DeadBody = Pos & { surface: string; items: Record<string, number>; /** When this was known (game tick). */ tick: number; /** Whose, when it is one of the team. */ by?: string; died?: number; /** Emptied, or no longer there. */ gone?: true };
/** Memory kind: this agent's own bodies and what it took from any. They name their surface themselves. */
export const BODIES_KIND = 'bodies';
const MAX_BODIES = 200;
/** A place told to a tool is rounded: the body meant lies this near. */
const SAME_TILES = 0.6;

const keyOf = (b: Pos & { surface: string }) => `${b.surface} ${b.x.toFixed(2)},${b.y.toFixed(2)}`;
const off = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const summed = (list: { name: string; count: number }[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const i of list) out[i.name] = (out[i.name] ?? 0) + i.count;
  return out;
};

// ----- the bag, for the moment of a death -----

type Carrying = Pick<SelfState, 'tick' | 'health' | 'inventory' | 'guns' | 'ammo' | 'cursor'>;
/** Two reads nearer than this are one entry (game ticks); a respawn takes longer. */
const APART_TICKS = 60, MAX_BAGS = 200;
/** What the player's own bag, weapon slots and hand held at each read of them, so that after a death the last read before it is known. In this process only. */
export class BagLog {
  private list: { tick: number; items: Record<string, number> }[] = [];
  note(s: Partial<Carrying>): void {
    if (s.health === null || s.health === undefined || !Array.isArray(s.inventory) || typeof s.tick !== 'number') return; // dead, or the map of another place is open
    const items = summed([...s.inventory, ...(s.guns ?? []), ...(s.ammo ?? []), ...(s.cursor ? [s.cursor] : [])]);
    const last = this.list.at(-1), entry = { tick: s.tick, items };
    if (last && last.tick <= s.tick && JSON.stringify(last.items) === JSON.stringify(items)) return;
    if (last && last.tick > s.tick) this.list = []; // another game
    else if (last && s.tick - last.tick < APART_TICKS) this.list.pop();
    this.list.push(entry);
    if (this.list.length > MAX_BAGS) this.list.shift();
  }
  /** The last read in the life that began after one tick and ended at the other. */
  held(after: number, until: number): Record<string, number> | undefined { return this.list.findLast((b) => b.tick > after && b.tick <= until)?.items; }
}

// ----- the records -----

/** The clocks of two agents differ a little: only a record further ahead than this (game ticks) is another game's. */
export const AHEAD_TICKS = 3600;
/** The newest knowledge of each body wins, also that it is gone; whose it is and when it died stay. */
export function mergeBodies(list: DeadBody[], seen: DeadBody[], tick: number): DeadBody[] {
  const by = new Map<string, DeadBody>();
  for (const b of [...list, ...seen]) {
    if (b.tick - tick > AHEAD_TICKS) continue;
    const old = by.get(keyOf(b)), newest = !old || b.tick >= old.tick ? b : old;
    const whose = old?.by ?? b.by, died = old?.died ?? b.died;
    by.set(keyOf(b), { ...newest, ...(whose ? { by: whose } : {}), ...(died === undefined ? {} : { died }) });
  }
  return [...by.values()].sort((a, b) => a.tick - b.tick).slice(-MAX_BODIES);
}

export const rememberBody = (memory: Memory, b: DeadBody): void => memory.remember(BODIES_KIND, keyOf(b), b, { tick: b.tick, wall: Date.now() });

/** What this agent knows itself: its own bodies, and those it pointed at on the surface it is on. */
export function ownBodies(memory: Memory): DeadBody[] {
  const now = { tick: 0, wall: 0 };
  const kept = memory.keys(BODIES_KIND).flatMap((k) => memory.recall<DeadBody>(BODIES_KIND, k, now)?.value ?? []);
  const seen = memory.keys('at').flatMap((k) => {
    const f = memory.recall<Hovered>('at', k, now), h = f?.value;
    return f && h?.name === BODY && h.position ? [{ x: h.position.x, y: h.position.y, surface: memory.surface, items: summed(h.contents ?? []), tick: f.tick }] : [];
  });
  return mergeBodies(kept, seen, Infinity);
}

/** Puts what this agent knows on the board and returns the team's; what the team knows better of its own bodies it knows too, then. */
export async function teamBodies(board: Pick<Board, 'bodies'>, agent: string, memory: Memory, tick: number): Promise<DeadBody[]> {
  const all = await board.bodies(agent, (list) => mergeBodies(list, ownBodies(memory), tick));
  for (const b of all) {
    const mine = memory.recall<DeadBody>(BODIES_KIND, keyOf(b), { tick: 0, wall: 0 })?.value;
    if (mine && mine.tick < b.tick) rememberBody(memory, b);
  }
  return all;
}

/** The answer of take_from or mine on a body: what it still holds, or that it is gone. known: the bodies the team knows. */
export function noteTaken(memory: Memory, known: DeadBody[], at: Pos, item: string | undefined, r: { ok: boolean; reason?: unknown; [k: string]: unknown }, tick: number): void {
  const b = known.filter((k) => k.surface === memory.surface && off(k, at) <= SAME_TILES).sort((a, c) => off(a, at) - off(c, at))[0];
  if (!b || r.now_in_it) return; // looked at again after the take: the look counts
  const left = r.left as { holds?: Record<string, number>; more_kinds?: number } | undefined, taken = (r.taken ?? r.gained) as Record<string, number> | undefined;
  if (r.ok ? item === undefined && !left : /^(not found|the body is empty)$/.test(String(r.reason))) return rememberBody(memory, { ...b, items: {}, tick, gone: true });
  if (!taken && !left) return;
  const items = Object.fromEntries(Object.entries(b.items).map(([n, c]) => [n, c - (taken?.[n] ?? 0)] as const).filter(([, c]) => c > 0));
  const { gone: _, ...rest } = b;
  rememberBody(memory, { ...rest, items: left?.holds && !left.more_kinds ? left.holds : { ...items, ...left?.holds }, tick });
}

/** The agent's own bodies on this surface that its map marks no longer are gone. corpses: what the map marks now. */
export function dropGone(memory: Memory, list: DeadBody[], agent: string, corpses: { position: Pos }[], tick: number): DeadBody[] {
  return list.map((b) => {
    if (b.gone || b.by !== agent || b.surface !== memory.surface || corpses.some((c) => off(c.position, b) < 0.1)) return b;
    const gone = { ...b, items: {}, tick, gone: true as const };
    rememberBody(memory, gone);
    return gone;
  });
}

// ----- in words -----

const MOST = 5, WEAPONS = /turret$|shell$|magazine$|-module(-\d)?$/;
/** The five largest amounts, and every kind of turret, shell, magazine and module. */
export function contentsText(items: Record<string, number>): string {
  const all = Object.entries(items).sort((a, b) => b[1] - a[1]), told = all.filter(([n], i) => i < MOST || WEAPONS.test(n));
  return told.map(([n, c]) => `${c} ${n}`).join(', ') + (all.length > told.length ? ` and ${all.length - told.length} more kinds` : '');
}

const SHOWN = 3;
/** A nest this near to a body is told: biters notice a player from 30 tiles, and worms reach farther. */
export const NEST_TILES = 50;
/** So many deaths within so many tiles make a place that kills. */
export const DEATHS_TILES = 30;
const DEATHS = 2;
/** How many of these deaths lie near a place; an emptied body was a death too. */
export const deathsNear = (list: DeadBody[], at: Pos & { surface: string }): number => list.filter((b) => b.surface === at.surface && off(b, at) <= DEATHS_TILES).length;
const round = (n: number) => Math.round(n * 10) / 10;
export type BodyQuestion = { lacking: Record<string, number>; from: Pos; /** The surface the agent is on. */ here: string; tick: number; agent?: string; /** What the team knows of nests on a surface. */ nests?: (surface: string) => (Pos & { worm: boolean })[]; /** Only bodies on this surface without a warning. */ safe?: boolean };

/** What speaks against going to a body: a nest known near it, and more deaths there. "" when nothing does. */
function warningOf(b: DeadBody, list: DeadBody[], nests: BodyQuestion['nests']): string {
  const nest = (nests?.(b.surface) ?? []).map((n) => ({ worm: n.worm, far: off(n, b) })).filter((n) => n.far <= NEST_TILES).sort((a, c) => a.far - c.far)[0], deaths = deathsNear(list, b);
  return [nest && `a ${nest.worm ? 'worm' : 'biter nest'} ${Math.round(nest.far)} tiles from it`, deaths >= DEATHS && `${deaths} deaths near it`].filter(Boolean).join(', ');
}

/** Up to three bodies that hold what is lacking: those on this surface first, then those without a warning, then the ones with the most of it, each with its place, distance and warning; "" when none is known. enough: together they hold all of it. */
export function bodiesHolding(list: DeadBody[], o: BodyQuestion): { text: string; enough: boolean } {
  const open = { ...o.lacking }, holding = list.filter((b) => !b.gone && Object.keys(open).some((i) => b.items[i])), out: DeadBody[] = [];
  const careful = new Map(holding.map((b) => [b, warningOf(b, list, o.nests)])), left = o.safe ? holding.filter((b) => b.surface === o.here && !careful.get(b)) : holding;
  const covers = (b: DeadBody) => Object.entries(open).reduce((n, [i, k]) => n + Math.min(b.items[i] ?? 0, k) / o.lacking[i]!, 0);
  const best = (a: DeadBody, b: DeadBody) => Number(b.surface === o.here) - Number(a.surface === o.here) || Number(!!careful.get(a)) - Number(!!careful.get(b)) || covers(b) - covers(a) || off(a, o.from) - off(b, o.from);
  while (out.length < SHOWN) {
    const next = left.filter((b) => !out.includes(b) && covers(b) > 0).sort(best)[0];
    if (!next) break; // the ones named hold enough
    out.push(next);
    for (const i of Object.keys(open)) open[i] = Math.max(0, open[i]! - (next.items[i] ?? 0));
  }
  const text = out.map((b) => {
    const here = b.surface === o.here, whose = b.by === undefined ? 'a body' : b.by === o.agent ? 'your body' : `${b.by}'s body`;
    return `${whose} at ${round(b.x)}, ${round(b.y)} on ${b.surface}: ${Object.keys(o.lacking).filter((i) => b.items[i]).map((i) => `${b.items[i]} ${i}`).join(' and ')} `
      + `(${here ? `${Math.round(off(b, o.from))} tiles from you` : `you are on ${o.here}`}, ${b.died === undefined ? `seen ${ago((o.tick - b.tick) * 1000 / 60)}` : `died ${ago((o.tick - b.died) * 1000 / 60)}`}${careful.get(b) ? `; careful: ${careful.get(b)}, fetch it only when the way and the place are open, else leave it` : ''})`;
  }).join('; ');
  return { text, enough: out.length > 0 && Object.values(open).every((n) => n === 0) };
}
