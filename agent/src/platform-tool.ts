// The platform_build tool: ghosts on a space platform from the ground, what is missing and the rockets it takes
// (rig/src/routines/platform-build.ts).
import { platformBuild, PLATFORM_BUILD, PLATFORM_SECONDS, type BuildHands, type Entry } from '../../rig/src/routines/platform-build.ts';
import { loose, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';

const FORM = '{"name": "crusher", "x": -6, "y": -2.5}';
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
    const e = unjson(v) as Entry;
    const ok = typeof e === 'object' && e !== null && typeof e.name === 'string' && Number.isFinite(e.x) && Number.isFinite(e.y)
      && [e.w, e.h].every((n) => n === undefined || Number.isFinite(n)) && (e.recipe === undefined || typeof e.recipe === 'string');
    if (!ok) return { error: `entities row ${k + 1} is wrong, nothing was placed: each row is an object like ${FORM} (x, y, w, h are numbers, name and recipe are text)` };
    rows.push(e);
  }
  return { rows };
}

export const platformTool = (watch: Tool['watch'], build: typeof platformBuild = platformBuild): Tool => ({
  name: 'platform_build',
  description:
    'Look at or build on your space platform from the ground (remote view): ghosts of foundation and machines, which the hub builds from what rockets brought; ' +
    'says what is placed and what is still to be launched. dry_run true only looks. Layout and steps: playbook rocket-and-platform.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['platform', 'entities', 'dry_run'],
    properties: {
      platform: { type: 'string', description: 'Empty when there is one.' },
      entities: loose({
        type: 'array', description: 'The plan; x, y in tiles from the hub middle (y south).',
        items: {
          type: 'object', additionalProperties: false, required: ['name', 'x', 'y'],
          properties: {
            name: { type: 'string', description: 'e.g. crusher' },
            x: { type: 'number', description: 'Middle of an entity; west tile of a foundation rectangle.' },
            y: { type: 'number', description: 'Middle; north tile for foundation.' },
            direction: { type: 'string', enum: ['north', 'east', 'south', 'west'], description: 'Game direction.' },
            recipe: { type: 'string', description: 'Crusher, assembler.' },
            w: { type: 'integer', description: 'Foundation only.' },
            h: { type: 'integer', description: 'Foundation only.' },
          },
        },
      }),
      dry_run: { type: 'boolean', description: 'true: only look.' },
    },
  },
  routine: { name: PLATFORM_BUILD.name, version: PLATFORM_BUILD.version },
  effect: 'global', // it changes no layout on the ground
  watch,
  deadlineSeconds: () => PLATFORM_SECONDS,
  async run(h, i) {
    const read = planRows(i.entities);
    if ('error' in read) return { ok: false, reason: read.error };
    try {
      return await build(powerHands(h) as unknown as BuildHands, {
        platform: String(i.platform ?? '').trim() || undefined, entities: read.rows, dryRun: i.dry_run === true,
      }) as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'map']) h.looks.changed(k);
    }
  },
});
