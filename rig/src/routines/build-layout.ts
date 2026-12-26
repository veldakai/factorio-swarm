// Routine build_layout (plain code, no model): builds a ready-made plan of docs/layouts group by group with build_plan. It first looks
// (a dry run of every group) at what stands, skips that, and stops at the first group that does not stand in full, so the same call
// goes on after a stop, a death or a restart. The plan comes from the repository, never from the game.
import { readdirSync, readFileSync } from 'node:fs';
import { buildPlan, planSeconds, MAX_ENTRIES, type PlanEntry, type PlanHands, type PlanResult, type Problem } from './build-plan.ts';
import { nearby, type Pos } from '../senses.ts';
import { dirOf, type Dir } from '../build.ts';

export const BUILD_LAYOUT = { name: 'build_layout', version: 1 } as const;
export const DEFAULT_GROUPS = 6;
/** One call starts no further group that would likely end after this. */
export const LAYOUT_SECONDS = 420;
const DIRS = ['north', 'east', 'south', 'west'];
const NAME = /^[a-z0-9-]+$/;
const DIR = new URL('../../../docs/layouts/', import.meta.url);

export type Group = { name: string; note?: string; entities: PlanEntry[] };
export type Layout = { name: string; surface: string; groups: Group[] };

/** Checks the form of a plan file and gives it as build_plan reads it (type: input/output becomes underground). Throws with the fault. */
export function parseLayout(data: unknown, name: string): Layout {
  const bad = (why: string): never => { throw new Error(`layout ${name}: ${why}`); };
  const d = data as { surface?: unknown; groups?: unknown };
  if (typeof d?.surface !== 'string' || !Array.isArray(d.groups) || !d.groups.length) bad('needs a surface and groups');
  const groups = (d.groups as Record<string, unknown>[]).map((g, k): Group => {
    const where = `group ${k + 1}`;
    if (typeof g?.name !== 'string' || !g.name || (g.note !== undefined && typeof g.note !== 'string')) bad(`${where} needs a name, and a note is text`);
    if (!Array.isArray(g.entities) || !g.entities.length || g.entities.length > MAX_ENTRIES) bad(`${where} needs 1 to ${MAX_ENTRIES} entities`);
    const entities = (g.entities as Record<string, unknown>[]).map((e, j): PlanEntry => {
      const at = `${where}, entry ${j + 1}`;
      const half = (v: unknown) => typeof v === 'number' && Number.isInteger(v * 2);
      if (typeof e?.name !== 'string' || !NAME.test(e.name)) bad(`${at}: not an entity name`);
      if (!half(e.x) || !half(e.y)) bad(`${at}: x and y must be whole or half tiles`);
      if (e.direction !== undefined && !DIRS.includes(e.direction as string)) bad(`${at}: unknown direction`);
      if (e.recipe !== undefined && (typeof e.recipe !== 'string' || !NAME.test(e.recipe))) bad(`${at}: not a recipe name`);
      const under = /underground-belt$/.test(e.name as string);
      if (under ? (e.type !== 'input' && e.type !== 'output') || !e.direction : e.type !== undefined) bad(`${at}: an underground belt, and only it, needs type input or output and a direction`);
      return { name: e.name as string, x: e.x as number, y: e.y as number, ...(e.direction ? { direction: e.direction as Dir } : {}),
        ...(e.recipe ? { recipe: e.recipe as string } : {}), ...(under ? { underground: e.type as 'input' | 'output' } : {}) };
    });
    return { name: g.name as string, ...(g.note ? { note: g.note as string } : {}), entities };
  });
  return { name, surface: d.surface as string, groups };
}

const loaded = new Map<string, Layout>();
export const layoutNames = (): string[] => readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
/** The plan of that name, read and checked once; null: there is none. */
export function loadLayout(name: string): Layout | null {
  if (!NAME.test(name) || !layoutNames().includes(name)) return null;
  let l = loaded.get(name);
  if (!l) loaded.set(name, l = parseLayout(JSON.parse(readFileSync(new URL(`${name}.json`, DIR), 'utf8')), name));
  return l;
}
/** What a plan makes, in one line. */
export function layoutLine(l: Layout): string {
  const all = l.groups.flatMap((g) => g.entities);
  const makes = [...new Set(all.flatMap((e) => e.recipe ?? []))];
  return `${l.name}: on ${l.surface}, ${makes.length ? `runs ${makes.join(', ')}` : 'no recipes'} (${all.length} entities in ${l.groups.length} groups)`;
}

export type LayoutOptions = {
  name: string; from?: string; groups?: number; dryRun?: boolean; signal?: AbortSignal;
  now?: () => number; build?: typeof buildPlan;
  /** The belts standing around a place (a read of what is on screen). */
  beltsAt?: (at: Pos) => Promise<{ name: string; position: Pos; direction: number }[]>;
};
export type GroupAt = { group: number; name: string; note?: string };
export type LayoutResult = {
  ok: boolean; reason?: string; layouts?: string[];
  /** Group numbers, as "1-4, 7". */ standing?: string; open?: string;
  /** Entities placed by this call, by name. */ placed?: Record<string, number>;
  at_group?: GroupAt; failed?: Problem[]; missing?: Record<string, number>;
  /** dry_run: what the bag must hold for all open groups, for each item it is short of (bag_request item and count). */
  parts?: { item: string; count: number; have: number }[];
  next?: GroupAt; interrupted?: string;
};

export function ranges(n: number[]): string {
  const out: string[] = [];
  for (let i = 0, j = 0; i < n.length; i = j + 1) {
    for (j = i; n[j + 1] === n[j]! + 1; j++);
    out.push(i === j ? `${n[i]}` : `${n[i]}-${n[j]}`);
  }
  return out.join(', ') || 'none';
}
const tally = (names: string[], into: Record<string, number> = {}) => { for (const n of names) into[n] = (into[n] ?? 0) + 1; return into; };
/** The two tiles a splitter covers. */
const tilesOf = (e: PlanEntry): Pos[] => (e.direction === 'east' || e.direction === 'west'
  ? [{ x: e.x, y: e.y - 0.5 }, { x: e.x, y: e.y + 0.5 }] : [{ x: e.x - 0.5, y: e.y }, { x: e.x + 0.5, y: e.y }]);

export async function buildLayout(h: PlanHands, o: LayoutOptions): Promise<LayoutResult> {
  const layout = loadLayout(o.name);
  if (!layout) return { ok: false, reason: `there is no layout "${o.name}"`, layouts: layoutNames().map((n) => layoutLine(loadLayout(n)!)) };
  const { groups } = layout;
  const wanted = (o.from ?? '').trim().toLowerCase();
  let start = 0;
  if (wanted) {
    start = /^\d+$/.test(wanted) ? Number(wanted) - 1 : groups.findIndex((g) => g.name.toLowerCase() === wanted);
    if (!groups[start]) return { ok: false, reason: `no group "${o.from}": give 1 to ${groups.length} or a name (${groups.map((g) => g.name).join('; ')})` };
  }
  const build = o.build ?? buildPlan, now = o.now ?? Date.now, t0 = now();
  const beltsAt = o.beltsAt ?? ((at: Pos) => nearby(h.bridge, h.name, 1.2, { center: at, types: ['transport-belt'], limit: 10, resources: false }));
  const signal = o.signal ? { signal: o.signal } : {};
  const info = (k: number): GroupAt => ({ group: k + 1, name: groups[k]!.name, ...(groups[k]!.note ? { note: groups[k]!.note } : {}) });
  const standing = new Set<number>(), stands: Set<number>[] = [], placed: string[] = [];
  const result = (more: Partial<LayoutResult>): LayoutResult => {
    const all = groups.map((_, k) => k), open = all.filter((k) => !standing.has(k));
    return { ok: true, standing: ranges(all.filter((k) => standing.has(k)).map((k) => k + 1)), open: ranges(open.map((k) => k + 1)),
      ...(placed.length ? { placed: tally(placed) } : {}), ...(open.length ? { next: info(open.find((k) => k >= start) ?? open[0]!) } : {}), ...more };
  };

  try {
    const here = (await h.self() as { surface?: string }).surface;
    if (here && here !== layout.surface) return { ok: false, reason: `this layout is for ${layout.surface}, you are on ${here}` };
    // ----- what stands already: build_plan's own look, nothing touched -----
    for (const [k, g] of groups.entries()) {
      const r = await build(h, { entities: g.entities, dryRun: true, ...signal });
      if (r.ok && r.interrupted) return { ok: false, reason: 'stopped while looking: call again', interrupted: r.interrupted };
      if (!r.ok && !r.reason.startsWith('not started')) return { ok: false, reason: `could not look at group ${k + 1} (${g.name}): ${r.reason}` };
      stands[k] = new Set(r.already.map((a) => a.index));
      if (stands[k]!.size === g.entities.length) standing.add(k);
    }

    if (o.dryRun) {
      const need = tally(groups.flatMap((g, k) => g.entities.filter((_, i) => !stands[k]!.has(i)).map((e) => e.name)));
      const bag = new Map<string, number>();
      for (const s of (await h.self()).inventory) bag.set(s.name, (bag.get(s.name) ?? 0) + s.count);
      await h.closeMap();
      return result({ parts: Object.entries(need).map(([item, count]) => ({ item, count, have: bag.get(item) ?? 0 })).filter((p) => p.have < p.count) });
    }

    const todo = groups.map((_, k) => k).filter((k) => k >= start && !standing.has(k)).slice(0, o.groups && o.groups > 0 ? o.groups : DEFAULT_GROUPS);
    for (const [done, k] of todo.entries()) {
      const g = groups[k]!;
      if (done && (now() - t0) / 1000 + planSeconds(g.entities) > LAYOUT_SECONDS) return result({ reason: 'time for one call is used up: call again' });
      const stop = (r: PlanResult): LayoutResult => result({
        ok: r.ok, reason: r.ok ? r.next?.replace(/call build_plan again with the same list.*$/, 'call build_layout again') : r.reason, at_group: info(k),
        ...(r.failed.length ? { failed: r.failed } : {}), ...(Object.keys(r.missing).length ? { missing: r.missing } : {}), ...(r.ok && r.interrupted ? { interrupted: r.interrupted } : {}),
      });
      let entries = g.entities;
      // A splitter that goes into a standing belt: the belt under it is taken up first and the splitter set at once.
      for (const [i, e] of g.entities.entries()) {
        if (!/splitter$/.test(e.name) || stands[k]!.has(i)) continue;
        const tiles = tilesOf(e);
        const under = (await beltsAt(e)).filter((b) => tiles.some((t) => Math.abs(t.x - b.position.x) < 0.1 && Math.abs(t.y - b.position.y) < 0.1));
        if (!under.length) continue;
        const refuse = (reason: string) => result({ ok: false, reason, at_group: info(k), failed: [{ index: i, name: e.name, position: { x: e.x, y: e.y }, reason }] });
        if (!(await h.self()).inventory.some((s) => s.name === e.name && s.count > 0)) return refuse(`no ${e.name} in the bag: the belt under it was not touched`);
        const back: PlanEntry[] = [];
        let why = '';
        for (const b of under) {
          const m = await h.mine({ name: b.name, position: b.position });
          if (!m.ok) { why = `could not take up the belt under it: ${m.reason}`; break; }
          back.push({ name: b.name, x: b.position.x, y: b.position.y, direction: dirOf(b.direction)! });
        }
        if (!why) {
          const r = await build(h, { entities: [e], ...signal });
          placed.push(...r.placed.map((p) => p.name));
          if (r.placed.length || r.already.length) { entries = entries.filter((x) => x !== e); continue; }
          why = r.ok ? 'it was not placed (stopped)' : r.failed[0]?.reason ?? r.reason;
        }
        // Never leave the line cut: the belt goes back.
        const laid = back.length ? await build(h, { entities: back, signal: new AbortController().signal }) : null;
        return refuse(`${why}${!laid ? '' : laid.placed.length === back.length ? '; the belt was laid again' : `; THE BELT IS CUT: lay ${back.map((b) => `${b.name} ${b.direction} at ${b.x}, ${b.y}`).join('; ')}`}`);
      }
      if (entries.length) {
        const r = await build(h, { entities: entries, ...signal });
        placed.push(...r.placed.map((p) => p.name));
        if (!r.ok || r.failed.length || r.left || r.interrupted) {
          // indexes as in the whole group
          return stop({ ...r, failed: r.failed.map((f) => ({ ...f, index: g.entities.indexOf(entries[f.index]!) })) });
        }
      }
      standing.add(k);
    }
    return result({});
  } catch (e) {
    return result({ ok: false, reason: `error: ${e instanceof Error ? e.message : String(e)}` });
  }
}
