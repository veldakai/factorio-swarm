// Inserters at the model's surface: given by the way they carry (the game's own direction is the side they pick up from), and, after a
// plan is built, what each one moves from and to. Code that makes entries itself keeps the raw direction.
import { DIRS, opposite, type Dir } from '../../rig/src/build.ts';
import { loadGameData, type Recipe } from '../../rig/src/gamedata.ts';
import type { InserterEnd } from '../../rig/src/senses.ts';
import type { Hands } from './tools.ts';

export const isInserter = (name: unknown): boolean => /inserter$/.test(String(name));
const dirNamed = (v: unknown): v is Dir => (DIRS as readonly unknown[]).includes(v);

/** Why an inserter the model names is not taken as given, or null. */
function refusal(label: string, e: { direction?: unknown; carries?: unknown }): string | null {
  if (dirNamed(e.carries)) return null;
  if (e.carries !== undefined) return `${label}: "carries" is north, east, south or west`;
  const d = e.direction;
  if (!dirNamed(d)) return `${label}: give "carries" (north, east, south or west), the way the item travels`;
  return `${label}: give "carries", the way the item travels, not "direction", so write "carries": "${opposite(d)}" if it picks up from the ${d} and carries ${opposite(d)}, or "carries": "${d}" if the item travels ${d}`;
}

/** One inserter named to `place`: its raw direction, or why not. */
export function rawDirection(item: string, i: { direction?: unknown; carries?: unknown }): { direction: Dir | undefined } | { reason: string } {
  if (!isInserter(item)) return i.carries === undefined ? { direction: i.direction as Dir | undefined } : { reason: '"carries" is for inserters: give "direction"' };
  const why = refusal(item, i);
  return why ? { reason: why } : { direction: opposite(i.carries as Dir) };
}

/** The entries of a model's plan with inserters turned into the raw direction, or why the plan is refused. */
export function rawEntries<T extends { name: string; x: number; y: number; direction?: unknown; carries?: unknown }>(list: T[]): { entries: T[] } | { reason: string } {
  const bad: string[] = [];
  const entries = list.map((e, k) => {
    const label = `entry ${k + 1} (${e.name} at ${e.x}, ${e.y})`;
    if (!isInserter(e.name)) {
      if (e.carries !== undefined) bad.push(`${label}: "carries" is for inserters, give "direction"`);
      return e;
    }
    const why = refusal(label, e);
    if (why) { bad.push(why); return e; }
    const { carries, ...rest } = e;
    return { ...rest, direction: opposite(carries as Dir) } as T;
  });
  return bad.length ? { reason: `not built: ${bad[0]}${bad.length > 1 ? ` (and ${bad.length - 1} more entries like it)` : ''}` } : { entries };
}

/** An entry made by code, as the model writes it: an inserter by the way it carries. */
export function shownEntry<T extends { name: string; direction?: Dir }>(e: T): T | (Omit<T, 'direction'> & { carries: Dir }) {
  if (!isInserter(e.name) || !e.direction) return e;
  const { direction, ...rest } = e;
  return { ...rest, carries: opposite(direction) };
}

const HOVER_INSERTERS = 30; // of one plan, a second or so each at worst
const MAX_LINES = 12, MAX_SPOTS = 3;
type Point = { x: number; y: number };
const at = (p: Point) => `${p.x},${p.y}`;
const spots = (l: Point[]) => `at ${l.slice(0, MAX_SPOTS).map(at).join('; ')}${l.length > MAX_SPOTS ? ` and ${l.length - MAX_SPOTS} more` : ''}`;
const endName = (e: InserterEnd) => (e.name ? (e.ghost ? `ghost of ${e.name}` : e.name) : 'empty ground');
export type InserterReport = { inserters?: string[]; inserters_probably_wrong?: string[] };

/**
 * Hovers the plan's inserters (those on screen) and says, grouped, from what to what each moves. Named as probably wrong: an assembler
 * whose ingredient lies where one of its inserters puts into; and, when the plan is complete, an empty end, or an assembler that two
 * or more of the plan's inserters empty and none fills.
 */
export async function inserterReport(h: Hands, inserters: ({ name: string } & Point)[], complete: boolean, signal?: AbortSignal, recipes?: Record<string, Recipe>): Promise<InserterReport> {
  const groups = new Map<string, Point[]>(), empty: string[] = [], back = new Map<string, Point[]>();
  const machines = new Map<string, { name: string; takers: number; fillers: number }>();
  const machine = (e: InserterEnd) => {
    const k = at(e.position);
    if (!machines.has(k)) machines.set(k, { name: e.name!, takers: 0, fillers: 0 });
    return machines.get(k)!;
  };
  const seen = new Map<string, Promise<{ recipe?: string; contents?: { name: string }[] } | undefined>>();
  const hover = (e: InserterEnd) => {
    const k = at(e.position);
    if (!seen.has(k)) seen.set(k, h.looks.at({ name: e.name!, position: e.position }, { refresh: true }).then((l) => (l.ok ? l.value : undefined), () => undefined));
    return seen.get(k)!;
  };
  let checked = 0;
  for (const e of inserters.slice(0, HOVER_INSERTERS)) {
    if (signal?.aborted) break;
    try {
      const l = await h.looks.at({ name: e.name, position: { x: e.x, y: e.y } }, { refresh: true });
      const ends = l.ok ? l.value.ends : undefined;
      if (!ends) continue;
      checked++;
      const { pickup, drop } = ends;
      const key = `${e.name}: ${endName(pickup)} -> ${endName(drop)}`;
      groups.set(key, [...(groups.get(key) ?? []), e]);
      if (!pickup.name || !drop.name) { empty.push(`${e.name} at ${at(e)} has empty ground where it ${pickup.name ? 'puts into' : 'takes from'}`); continue; }
      if (drop.type === 'assembling-machine') machine(drop).fillers++;
      if (pickup.type !== 'assembling-machine') continue;
      machine(pickup).takers++;
      const recipe = (await hover(pickup))?.recipe;
      const needs = recipe ? (recipes ??= loadGameData().recipes)[recipe]?.ingredients.map((i) => i.name) ?? [] : [];
      const lies = needs.length ? (await hover(drop))?.contents?.find((c) => needs.includes(c.name))?.name : undefined;
      if (lies) {
        const why = `takes from the ${pickup.name} into the ${drop.name} that holds ${lies}, which that machine needs for ${recipe}`;
        back.set(why, [...(back.get(why) ?? []), e]);
      }
    } catch { break; }
  }
  const lines = [...groups].map(([k, l]) => `${l.length} x ${k} (${spots(l)})`).slice(0, MAX_LINES);
  const unchecked = inserters.length - checked;
  if (unchecked) lines.push(`${unchecked} inserter${unchecked === 1 ? ' was' : 's were'} not checked (off screen or could not be hovered)`);
  const unfilled = new Map<string, Point[]>();
  for (const [k, m] of machines) if (m.takers >= 2 && !m.fillers) {
    const [x, y] = k.split(',').map(Number) as [number, number];
    unfilled.set(m.name, [...(unfilled.get(m.name) ?? []), { x, y }]);
  }
  const wrong = [
    ...[...back].map(([why, l]) => `${l.length} inserter${l.length === 1 ? '' : 's'} (${spots(l)}) ${why}`),
    ...(complete ? [...unfilled].map(([name, l]) => `${l.length} ${name} (${spots(l)}): the inserters of this plan only take out of it, none puts into it`) : []),
    ...(complete ? empty : []),
  ].slice(0, MAX_LINES);
  if (!complete) lines.push(...empty.slice(0, MAX_SPOTS));
  return { ...(lines.length ? { inserters: lines } : {}), ...(wrong.length ? { inserters_probably_wrong: wrong } : {}) };
}
