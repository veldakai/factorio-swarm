// The robot_remove tool: construction robots take down or turn standing things of the team, ordered from the map
// (rig/src/routines/robot-remove.ts). The team's protections are those of pick_up_entity.
import { robotRemove, ROBOT_REMOVE, ROBOT_REMOVE_SECONDS, MOST_ENTRIES, type May, type RemoveEntry } from '../../rig/src/routines/robot-remove.ts';
import type { GhostHands } from '../../rig/src/routines/remove-ghosts.ts';
import { powerHands, type Removal } from './hands-guard.ts';
import { rawEntries } from './inserter-plan.ts';
import { drawnForRobots } from './robots-wait.ts';
import { loose, removalAsk, withReason, type Tool, type ToolResult } from './tools.ts';

const unjson = (v: unknown): unknown => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
};
const FORM = '{"name": "assembling-machine-2", "x": 120.5, "y": -44.5}';
/** The rows as robot_remove takes them (an inserter's carries is turned into the game's direction), or what is wrong with them. */
export function removeRows(given: unknown): { rows: RemoveEntry[] } | { reason: string } {
  const list = unjson(given);
  if (!Array.isArray(list) || !list.length || list.length > MOST_ENTRIES) return { reason: `nothing was marked: "entities" is a list of 1 to ${MOST_ENTRIES} rows like ${FORM}` };
  const rows = list.map(unjson).map((r) => (r && typeof r === 'object' ? Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== '')) : r)) as (RemoveEntry & { carries?: string })[];
  const bad = rows.findIndex((e) => !e || typeof e !== 'object' || typeof e.name !== 'string' || !Number.isFinite(e.x) || !Number.isFinite(e.y));
  if (bad >= 0) return { reason: `nothing was marked: row ${bad + 1} is not like ${FORM}` };
  const out: RemoveEntry[] = [];
  for (const e of rows) {
    // an inserter named without a direction stays a removal: only a turn needs carries
    if (!e.carries && !e.direction) { out.push(e); continue; }
    const raw = rawEntries([e]);
    if ('reason' in raw) return { reason: raw.reason.replace(/^not built/, 'nothing was marked') };
    const [r] = raw.entries as RemoveEntry[];
    if (r!.direction && !['north', 'east', 'south', 'west'].includes(r!.direction)) return { reason: 'nothing was marked: direction is north, east, south or west' };
    out.push(r!);
  }
  return { rows: out };
}

export const robotRemoveTool = (watch: Tool['watch'], remove: typeof robotRemove = robotRemove): Tool => withReason({
  name: 'robot_remove',
  description:
    'Let construction robots take down standing buildings of your team, ordered from the map: nobody walks there. Also turns them: give direction (inserters: carries) or recipe, ' +
    'and it is turned on the map, or taken down and built again on the same spot. Use it for a wrong build in a robot network that you cannot reach or that is far. ' +
    'The things go into the network\'s store, with what lies in them. Turrets, walls, roboports, silos, landing pads, reactors and poles only with a reason that names them. ' +
    'It looks on for up to a minute, then says what is gone, still marked or refused; the same call again goes on.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['entities', 'dry_run'],
    properties: {
      entities: loose({
        type: 'array', description: `1 to ${MOST_ENTRIES}, x and y are world coordinates on the thing, for example ${FORM}.`,
        items: {
          type: 'object', additionalProperties: false, required: ['name', 'x', 'y'],
          properties: {
            name: { type: 'string', description: 'Entity name.' }, x: { type: 'number', description: 'World x on it.' }, y: { type: 'number', description: 'World y on it.' },
            direction: { type: 'string', enum: ['north', 'east', 'south', 'west'], description: 'Only to turn it: the way it shall face. Not for inserters.' },
            carries: { type: 'string', enum: ['north', 'east', 'south', 'west'], description: 'Only to turn an inserter: the way the item travels.' },
            recipe: { type: 'string', description: 'Only to change an assembling machine: the recipe.' },
          },
        },
      }),
      dry_run: { type: 'boolean', description: 'true: only look what would happen.' },
    },
  },
  routine: { name: ROBOT_REMOVE.name, version: ROBOT_REMOVE.version },
  effect: 'global', // it asks the hands for each thing, as pick_up_entity does
  watch,
  deadlineSeconds: () => ROBOT_REMOVE_SECONDS + 10,
  async run(h, i): Promise<ToolResult> {
    const read = removeRows(i.entities);
    if ('reason' in read) return { ok: false, reason: read.reason };
    const dry = i.dry_run === true || String(i.dry_run) === 'true';
    const guard = (h as { removal?: Removal }).removal;
    const may = async (e: { name: string; position: { x: number; y: number } }): Promise<May> => {
      const ask = await removalAsk(h, e.name, e.position);
      if (ask) return { reason: ask };
      return guard ? guard(e) : {};
    };
    try {
      const { removed, ...r } = await remove(Object.assign(powerHands(h), { looks: h.looks }) as unknown as GhostHands, {
        entities: read.rows, reason: String(i.reason ?? ''), dryRun: dry, may, drawing: (ghosts) => drawnForRobots(h.looks, ghosts),
      });
      return r as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'around', 'map', 'inventory']) h.looks.changed(k);
      h.looks.memory?.invalidate('byhand');
    }
  },
});
