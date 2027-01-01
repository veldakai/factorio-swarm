// The robot_build tool: a list of things drawn as ghosts on the map in the square of an own roboport, which the construction robots
// build (rig/src/routines/robot-build.ts). The team leaves those ghosts to the robots (robots-wait.ts).
import { robotBuild, ROBOT_BUILD, ROBOT_BUILD_SECONDS, SPAN, type RobotBuildHands, type RobotEntry } from '../../rig/src/routines/robot-build.ts';
import { MAX_ENTRIES } from '../../rig/src/routines/build-plan.ts';
import { powerHands, sizeOf, type GuardedHands } from './hands-guard.ts';
import { rawEntries } from './inserter-plan.ts';
import { drawnForRobots } from './robots-wait.ts';
import { blindChestLine } from './blind-chest.ts';
import { loose, rememberPlaced, type Tool, type ToolResult } from './tools.ts';

const unjson = (v: unknown): unknown => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
};
const FORM = '{"name": "laser-turret", "x": 120, "y": -44}';
/** The rows as objects (a small model may send them as JSON text), or what is wrong with them. */
export function robotRows(given: unknown): { rows: RobotEntry[] } | { reason: string } {
  const list = unjson(given);
  if (!Array.isArray(list) || !list.length) return { reason: `nothing was drawn: "entities" is a list of rows like ${FORM}` };
  const rows = list.map(unjson).map((r) => (r && typeof r === 'object' ? Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null)) : r)) as RobotEntry[];
  const bad = rows.findIndex((e) => !e || typeof e !== 'object' || typeof e.name !== 'string' || !Number.isFinite(e.x) || !Number.isFinite(e.y) || (e.recipe !== undefined && typeof e.recipe !== 'string'));
  if (bad >= 0) return { reason: `nothing was drawn: row ${bad + 1} is not like ${FORM}` };
  const raw = rawEntries(rows);
  return 'reason' in raw ? { reason: raw.reason.replace(/^not built/, 'nothing was drawn') } : { rows: raw.entries };
}

/** The ground of a thing, for the team's claims. */
const ground = (e: { name: string; x: number; y: number }) => { const half = sizeOf(e.name) / 2 + 0.5; return { x1: e.x - half, y1: e.y - half, x2: e.x + half, y2: e.y + half }; };

export const robotBuildTool = (watch: Tool['watch'], build: typeof robotBuild = robotBuild): Tool => ({
  name: 'robot_build',
  description:
    'Let construction robots build a list of things: you draw them as ghosts on the map, from wherever you stand, and never walk there. ' +
    'Use it for places in danger (turrets and poles near a nest, under fire) or far away, inside the construction square of a working roboport (55 tiles to each side). ' +
    `One call takes at most ${MAX_ENTRIES} entries, spanning ${SPAN.x} tiles east to west and ${SPAN.y} north to south, every one inside such a square of a powered roboport that has construction robots. ` +
    'Near your feet and safe, or with no roboport there: build_plan, by hand from your bag. ' +
    'The parts come from the chests of the roboport\'s network, not from your bag: bring says what is missing and which chest to put it into. ' +
    'Robots do not load gun turrets; laser-turret needs only power, so put poles into the list too. ' +
    'It looks on for up to a minute, then says what stands, what waits and why. The same call again draws nothing twice.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['entities', 'dry_run'],
    properties: {
      entities: loose({
        type: 'array', description: `Up to ${MAX_ENTRIES}, x and y are world coordinates of the middle, for example ${FORM}.`,
        items: {
          type: 'object', additionalProperties: false, required: ['name', 'x', 'y'],
          properties: {
            name: { type: 'string', description: 'Entity name.' }, x: { type: 'number', description: 'World x of its middle.' }, y: { type: 'number', description: 'World y of it.' },
            direction: { type: 'string', enum: ['north', 'east', 'south', 'west'], description: 'As in build_plan. Not for inserters.' },
            carries: { type: 'string', enum: ['north', 'east', 'south', 'west'], description: 'Inserters, required: the way the item travels.' },
            recipe: { type: 'string', description: 'Assembling machines: the recipe.' },
          },
        },
      }),
      dry_run: { type: 'boolean', description: 'true: only look what fits, what reaches it and what the network lacks.' },
    },
  },
  routine: { name: ROBOT_BUILD.name, version: ROBOT_BUILD.version },
  effect: { cells: (i) => { const r = robotRows(i.entities); return 'reason' in r ? [] : r.rows.map(ground); } },
  watch,
  deadlineSeconds: () => ROBOT_BUILD_SECONDS + 10,
  async run(h, i): Promise<ToolResult> {
    const read = robotRows(i.entities);
    if ('reason' in read) return { ok: false, reason: read.reason };
    const dry = i.dry_run === true || String(i.dry_run) === 'true';
    const { claimOn } = h as Partial<GuardedHands>; // a run without a board has none
    try {
      const { built, ...r } = await build(Object.assign(powerHands(h), { looks: h.looks }) as unknown as RobotBuildHands, {
        entities: read.rows, dryRun: dry, drawing: (ghosts) => drawnForRobots(h.looks, ghosts),
        ...(claimOn ? { claimed: async (l) => !!(await claimOn(l.map(ground))) } : {}),
      });
      if (built?.length) try { // like build_plan: the agent knows what was built for it
        const clock = { tick: (await h.self()).tick, wall: Date.now() };
        for (const e of built) rememberPlaced(h.looks.memory, e.name, { x: e.x, y: e.y }, clock);
      } catch { /* they stand; the note is only a memory */ }
      // drawn ghosts count: the robots will put the chest up
      const blind = !dry && (r.ok || r.placed) ? await blindChestLine(h, read.rows, read.rows) : undefined;
      return { ...r, ...(blind ? { blind_chest: blind } : {}) } as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'around', 'map']) h.looks.changed(k);
    }
  },
});
