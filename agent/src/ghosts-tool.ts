// build_ghosts: builds what a player has planned as ghosts (the see-through blue entities), exactly as drawn. Before construction robots
// exist this is how one player lays something out and another builds it.
import { MAX_ENTRIES, type PlanEntry } from '../../rig/src/routines/build-plan.ts';
import type { Clock, Memory } from '../../rig/src/memory.ts';
import type { Tool, ToolResult } from './tools.ts';

/** How far from the named place ghosts are looked for, in tiles. A long belt is followed over several calls. */
export const GHOST_RADIUS = 100;
const NAMES = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
export type Ghost = { name: string; x: number; y: number; direction: number; underground?: 'input' | 'output' };

/** Ghosts seen and not built yet stay on the agent's mind: a plan somebody drew is an open job until it stands. */
const KIND = 'ghosts';
export function rememberGhosts(memory: Memory, count: number, at: { x: number; y: number }, now: Clock): void {
  if (count) memory.remember(KIND, 'me', { count, at }, now); else memory.forget(KIND, 'me');
}
/** The line for the prompt while such a plan waits; undefined without one. */
export function ghostsLine(memory: Memory, tick: number): string | undefined {
  const g = memory.recall<{ count: number; at: { x: number; y: number } }>(KIND, 'me', { tick, wall: 0 })?.value;
  return g && `Open job, before your goal: a player drew a plan of ghosts near ${g.at.x}, ${g.at.y} (${g.count} seen) and waits for it. Make or fetch the parts, all at once, and call build_ghosts there until ghosts_left is 0; if your teammate is on it, bring parts or go on with your goal.`;
}

/** The ghosts in building order: from the one nearest to `from`, always on to the nearest one left, so a belt is walked along once. */
export function inOrder(ghosts: Ghost[], from: { x: number; y: number }): Ghost[] {
  const left = [...ghosts], out: Ghost[] = [];
  let at = from;
  while (left.length) {
    let k = 0;
    for (let i = 1; i < left.length; i++) if (Math.hypot(left[i]!.x - at.x, left[i]!.y - at.y) < Math.hypot(left[k]!.x - at.x, left[k]!.y - at.y)) k = i;
    at = left[k]!; out.push(left.splice(k, 1)[0]!);
  }
  return out;
}

export const planOf = (g: Ghost): PlanEntry => ({ name: g.name, x: g.x, y: g.y, direction: NAMES[Math.round(g.direction / 2) % 8], ...(g.underground ? { underground: g.underground } : {}) }) as PlanEntry;

/** The tool, on top of build_plan, which walks, clears, builds and checks each piece. */
export function buildGhostsTool(plan: Tool): Tool {
  return {
    ...plan,
    name: 'build_ghosts',
    description:
      'Build what a player planned as ghosts (see-through entities; look_around lists them under ghosts), exactly as drawn: belts, inserters, poles, machines. Use it when somebody asks to finish or build the ghosts at a place. ' +
      `Give a place on or near them: it takes the ghosts within ${GHOST_RADIUS} tiles, nearest to you first, up to ${MAX_ENTRIES} a call, walks along and builds as many as your bag holds. Call it again until ghosts_left is 0. ` +
      'dry_run true only counts: ghosts by name, needs and what your bag is short of, so craft or fetch that first (a transport belt: craft 2 from 1 gear and 1 plate). Returns placed, short_of, ghosts_left, failed.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['x', 'y', 'dry_run'],
      properties: { x: { type: 'number', description: 'World x of a place on or near the ghosts.' }, y: { type: 'number', description: 'World y of it.' }, dry_run: { type: 'boolean', description: 'true: only count and say what is missing.' } },
    } as Tool['input_schema'],
    effect: { cells: (i) => [{ x1: Number(i.x) - 1, y1: Number(i.y) - 1, x2: Number(i.x) + 1, y2: Number(i.y) + 1 }] }, // the guarded hands judge every piece again
    deadlineSeconds: () => 260,
    async run(h, i, ctx): Promise<ToolResult> {
      const read = async (): Promise<Ghost[]> => (await h.nearby(GHOST_RADIUS, { center: { x: i.x as number, y: i.y as number }, types: ['entity-ghost'], resources: false, limit: 500 }))
        .filter((e) => e.ghost).map((e) => ({ name: e.ghost!, x: e.position.x, y: e.position.y, direction: e.direction, ...(e.underground ? { underground: e.underground } : {}) }));
      const ghosts = await read();
      const note = async (list: Ghost[]) => rememberGhosts(h.looks.memory, list.length, list[0] ?? { x: 0, y: 0 }, { tick: (await h.self()).tick, wall: Date.now() });
      await note(ghosts);
      if (!ghosts.length) return { ok: false, reason: `no ghosts within ${GHOST_RADIUS} tiles of ${i.x}, ${i.y}: they are built already, or the place is another one` };
      const needs: Record<string, number> = {}, short: Record<string, number> = {};
      for (const g of ghosts) needs[g.name] = (needs[g.name] ?? 0) + 1;
      const bag: Record<string, number> = {};
      for (const it of (await h.looks.inventory({ refresh: true })).value as { name: string; count: number }[]) bag[it.name] = (bag[it.name] ?? 0) + it.count;
      for (const [n, c] of Object.entries(needs)) if ((bag[n] ?? 0) < c) short[n] = c - (bag[n] ?? 0);
      const shortOf = Object.keys(short).length ? { short_of: short } : {};
      if (i.dry_run === true) return { ok: true, dry_run: true, ghosts: ghosts.length, needs, ...shortOf } as ToolResult;
      const have = { ...bag };
      const now = inOrder(ghosts, (await h.self()).position).filter((g) => (have[g.name] ?? 0) > 0 && (have[g.name]!--, true)).slice(0, MAX_ENTRIES);
      if (!now.length) return { ok: false, reason: 'your bag holds none of what the ghosts need: craft or fetch it first', ghosts: ghosts.length, ...shortOf } as ToolResult;
      const r = await plan.run(h, { entities: now.map(planOf), anchor_x: 0, anchor_y: 0, dry_run: false, partial: true, ...(i.reason ? { reason: i.reason } : {}) }, ctx);
      const rest = await read().catch(() => ghosts), left = rest.length;
      await note(rest).catch(() => {});
      return { ...r, ...shortOf, ghosts_left: left, ...(left ? { next: Object.keys(short).length ? 'get what short_of names, then call build_ghosts again' : 'call build_ghosts again at once' } : {}) } as ToolResult;
    },
  };
}
