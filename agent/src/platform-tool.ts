// The platform_build tool: ghosts on a space platform from the ground, what is missing and the rockets it takes
// (rig/src/routines/platform-build.ts), from rows of its own or from a ready layout by name (rig/data/platforms).
import { platformBuild, MAX_FILTERS, PLATFORM_BUILD, PLATFORM_SECONDS, type BuildHands, type Entry } from '../../rig/src/routines/platform-build.ts';
import { layoutNames, readLayout } from '../../rig/src/routines/platform-layout.ts';
import { loose, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';
import { isInserter } from './inserter-plan.ts';
import { DIRS, opposite, type Dir } from '../../rig/src/build.ts';

const FORM = '{"name": "crusher", "x": -6, "y": -2.5}';
const OPTIONAL = ['direction', 'carries', 'recipe', 'w', 'h', 'filters', 'modules', 'remove'];
const names = (v: unknown): boolean => Array.isArray(v) && v.every((n) => typeof n === 'string' && n);
const unjson = (v: unknown): unknown => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
};
/** The plan's rows as objects (a small model may send each, or the list, as JSON text), or the one line that says what is wrong. */
export function planRows(given: unknown): { rows: Entry[] } | { error: string } {
  const list = unjson(given);
  if (!Array.isArray(list)) return { error: `"entities" must be a list of rows like ${FORM}; nothing was placed` };
  const rows: Entry[] = [];
  for (const [k, v] of list.entries()) {
    const given = unjson(v);
    // An optional field sent as null is not given.
    const e = (typeof given === 'object' && given !== null && !Array.isArray(given) ? Object.fromEntries(Object.entries(given).filter(([n, x]) => x !== null || !OPTIONAL.includes(n))) : given) as Entry;
    if (typeof e?.filters === 'string') e.filters = unjson(e.filters) as string[];
    if (typeof e?.modules === 'string') e.modules = unjson(e.modules) as string[];
    const ok = typeof e === 'object' && e !== null && typeof e.name === 'string' && Number.isFinite(e.x) && Number.isFinite(e.y)
      && [e.w, e.h].every((n) => n === undefined || Number.isFinite(n)) && (e.recipe === undefined || typeof e.recipe === 'string')
      && (e.filters === undefined || (names(e.filters) && e.filters.length >= 1 && e.filters.length <= MAX_FILTERS))
      && (e.modules === undefined || names(e.modules)) && (e.remove === undefined || typeof e.remove === 'boolean');
    if (!ok) return { error: `entities row ${k + 1} is wrong, nothing was placed: each row is an object like ${FORM} (x, y, w, h are numbers, name and recipe are text, filters is a list of 1 to ${MAX_FILTERS} item names, modules a list of module names, remove true or false)` };
    const { carries, ...row } = e as Entry & { carries?: unknown };
    if (carries === undefined) { rows.push(row); continue; }
    // As in build_plan: the way the item travels. The game's direction is the side an inserter takes from.
    const from = (DIRS as readonly unknown[]).includes(carries) ? opposite(carries as Dir) : undefined;
    const why = !isInserter(row.name) ? '"carries" is for inserters: give "direction"' : !from ? '"carries" is north, east, south or west, the way the item travels'
      : row.direction !== undefined && row.direction !== from ? `"carries" ${carries} and "direction" ${row.direction} contradict each other: direction is the side an inserter takes from. Give only "carries"` : '';
    if (why) return { error: `entities row ${k + 1} (${row.name} at ${row.x}, ${row.y}) is wrong, nothing was placed: ${why}` };
    rows.push({ ...row, direction: from });
  }
  return { rows };
}

export const platformTool = (watch: Tool['watch'], build: typeof platformBuild = platformBuild): Tool => ({
  name: 'platform_build',
  description:
    'Look at or build on your space platform from the ground (remote view): ghosts of foundation and machines, which the hub builds from what rockets brought; also upgrades, modules, removal; ' +
    'says what is placed and what is still to be launched. dry_run true only looks. Layout and steps: playbook rocket-and-platform. ' +
    'With layout it builds a whole ready ship: each call does the next part (up to a minute), says how far it is and what to send up next; repeat until finished.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['platform', 'layout', 'entities', 'dry_run'],
    properties: {
      platform: { type: 'string', description: 'Empty when there is one.' },
      layout: { type: 'string', description: `A ready plan by name, then entities is []: ${layoutNames().join(', ')}. Empty: entities is the plan.` },
      entities: loose({
        type: 'array', description: 'The plan; x, y in tiles from the hub middle (y south).',
        items: {
          type: 'object', additionalProperties: false, required: ['name', 'x', 'y'],
          properties: {
            name: { type: 'string', description: 'e.g. crusher. A better machine over the one that stands is an upgrade.' },
            x: { type: 'number', description: 'Middle of an entity; west tile of a foundation rectangle.' },
            y: { type: 'number', description: 'Middle; north tile for foundation.' },
            direction: { type: 'string', enum: ['north', 'east', 'south', 'west'], description: 'Game direction. For an inserter it is the side it takes FROM: give carries instead.' },
            carries: { type: 'string', enum: ['north', 'east', 'south', 'west'], description: 'Inserters: the way the item travels.' },
            recipe: { type: 'string', description: 'Crusher, assembler.' },
            filters: { type: 'array', items: { type: 'string' }, description: 'Inserter: takes only these 1 to 5 items. Needed when it throws from the hub into space.' },
            modules: { type: 'array', items: { type: 'string' }, description: 'One name per module slot, e.g. speed-module.' },
            remove: { type: 'boolean', description: 'true: take the thing of this name here away.' },
            w: { type: 'integer', description: 'Foundation only.' },
            h: { type: 'integer', description: 'Foundation only.' },
          },
        },
      }),
      dry_run: { type: 'boolean', description: 'true: only look; with layout also all loads still to send, as cargo for launch_rocket, and the parts to make.' },
    },
  },
  routine: { name: PLATFORM_BUILD.name, version: PLATFORM_BUILD.version },
  effect: 'global', // it changes no layout on the ground
  watch,
  deadlineSeconds: () => PLATFORM_SECONDS,
  async run(h, i) {
    const read = planRows(i.entities);
    if ('error' in read) return { ok: false, reason: read.error };
    const name = String(i.layout ?? '').trim(), layout = name ? readLayout(name) : undefined;
    if (layout && 'error' in layout) return { ok: false, reason: layout.error };
    if (layout && read.rows.length) return { ok: false, reason: 'give layout or entities, not both: nothing was placed. Next: entities [] with the layout, or layout "" with your rows' };
    try {
      return await build(powerHands(h) as unknown as BuildHands, {
        platform: String(i.platform ?? '').trim() || undefined, entities: read.rows, ...(layout ? { layout } : {}), dryRun: i.dry_run === true,
      }) as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'map']) h.looks.changed(k);
    }
  },
});
