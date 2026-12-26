// The mall_cell tool: cells of the robot-fed mall for an item, after the owner's pattern (rig/src/routines/mall-cell.ts).
import { mallCell, MALL_CELL, MAX_CELLS, TARGET, type MallHands } from '../../rig/src/routines/mall-cell.ts';
import { GROUND } from '../../rig/src/blueprint.ts';
import { loose, zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';
import { powerHands, type GuardedHands } from './hands-guard.ts';
import { drawnForRobots } from './robots-wait.ts';

/** No place named: 0 and 0, or nothing. */
const noPlace = (i: Record<string, unknown>): boolean => !Number(i.x) && !Number(i.y) && !Number.isNaN(Number(i.x ?? 0)) && !Number.isNaN(Number(i.y ?? 0));

export const mallTool = (run: typeof mallCell = mallCell): Tool => ({
  name: 'mall_cell',
  description:
    'Build a cell of the robot-fed mall for an item: assembling machine, requester and buffer chest, two inserters, with recipe, requests, wire and condition set. ' +
    'It makes the item while fewer than its share of target are in its buffer chest, and that chest calls every loose piece back. Places ghosts; robots or build_ghosts finish them. ' +
    'A recipe with one fluid ingredient: the answer names the tile the pipe joins on; lay it with route_pipe. ' +
    'Finds a free place in the roboport\'s logistic square and draws the poles. One makes too few: cells 3 puts two more beside it, unless it starves. dry_run true checks place, power, ingredients and parts. The same call again places nothing twice.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['item', 'x', 'y', 'cells', 'target', 'dry_run'],
    properties: {
      item: { type: 'string', description: 'What it makes, e.g. laser-turret.' },
      x: zeroWhenMissing(loose({ type: 'number', description: 'Middle of the machine. x and y 0: the tool finds the place.' })),
      y: zeroWhenMissing(loose({ type: 'number', description: 'Middle of the machine; the chests stand 3 tiles south of it.' })),
      cells: zeroWhenMissing(loose({ type: 'integer', description: `Cells of the item that shall stand, up to ${MAX_CELLS}. 0: one.` })),
      target: loose({ type: 'integer', description: `Stock of all cells together, shared among them. 0: one stack, at most ${TARGET}, or what stands.` }),
      dry_run: { type: 'boolean', description: 'true: only look.' },
    },
  },
  routine: { name: MALL_CELL.name, version: MALL_CELL.version },
  // Of a place the tool finds itself the routine asks (claimed).
  findsPlace: noPlace,
  effect: { cells: (i) => { const x = Math.floor(Number(i.x)) + 0.5, y = Math.floor(Number(i.y)) + 0.5; return [{ x1: x + GROUND.x1, y1: y + GROUND.y1, x2: x + GROUND.x2, y2: y + GROUND.y2 }]; } },
  deadlineSeconds: (i) => 150 + 15 * Math.min(MAX_CELLS, Math.max(0, Number(i.cells) || 0)),
  async run(h, i): Promise<ToolResult> {
    const x = Number(i.x), y = Number(i.y), target = i.target === undefined || i.target === null || i.target === '' ? 0 : Number(i.target);
    const cells = Number(i.cells || 0), { claimOn } = h as Partial<GuardedHands>;
    if (!Number.isInteger(cells) || cells < 0 || cells > MAX_CELLS) return { ok: false, reason: `"cells" is a whole number, at most ${MAX_CELLS}: nothing was placed` };
    if (!noPlace(i) && (!Number.isFinite(x) || !Number.isFinite(y))) return { ok: false, reason: 'x and y are the middle of the machine: nothing was placed' };
    if (!Number.isInteger(target) || target < 0) return { ok: false, reason: '"target" is a whole number, 0 for the usual one: nothing was placed' };
    if (!String(i.item ?? '').trim()) return { ok: false, reason: 'name the item: nothing was placed' };
    try {
      return await run(Object.assign(powerHands(h), { looks: h.looks }) as unknown as MallHands, {
        item: String(i.item), ...(noPlace(i) ? {} : { at: { x, y } }), ...(cells ? { cells } : {}), target, dryRun: i.dry_run === true || String(i.dry_run) === 'true',
        ...(claimOn ? { claimed: async (b) => (await claimOn([{ x1: b.left_top.x, y1: b.left_top.y, x2: b.right_bottom.x, y2: b.right_bottom.y }]))?.reason } : {}),
        drawing: (ghosts) => drawnForRobots(h.looks, ghosts),
      }) as unknown as ToolResult;
    } finally {
      for (const k of ['inventory', 'at', 'around', 'map']) h.looks.changed(k); // the hand was emptied into the bag, and ghosts may stand there now
    }
  },
});
