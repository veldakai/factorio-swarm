// The mall_cell tool: one cell of the robot-fed mall for an item, after the owner's pattern (rig/src/routines/mall-cell.ts).
import { mallCell, MALL_CELL, TARGET, type MallHands } from '../../rig/src/routines/mall-cell.ts';
import { GROUND } from '../../rig/src/blueprint.ts';
import { loose, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';

export const mallTool = (run: typeof mallCell = mallCell): Tool => ({
  name: 'mall_cell',
  description:
    'Build one cell of the robot-fed mall for an item: assembling machine, requester chest, buffer chest and two inserters, with recipe, requests, wire and condition all set. ' +
    'It makes the item while fewer than target are in its buffer chest, and that chest calls every loose piece back. Places ghosts; robots or build_ghosts finish them. ' +
    'Needs 3 x 6 free tiles inside one roboport\'s logistic square, with power. dry_run true checks the place, recipe, ingredients and parts. The same call again says how the cell is and places nothing twice.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['item', 'x', 'y', 'target', 'dry_run'],
    properties: {
      item: { type: 'string', description: 'What it makes, e.g. laser-turret.' },
      x: { type: 'number', description: 'Middle of the machine.' },
      y: { type: 'number', description: 'Middle of the machine; the chests stand 3 tiles south of it.' },
      target: loose({ type: 'integer', description: `Make it while there are fewer than this. 0: one stack, at most ${TARGET}.` }),
      dry_run: { type: 'boolean', description: 'true: only look.' },
    },
  },
  routine: { name: MALL_CELL.name, version: MALL_CELL.version },
  effect: { cells: (i) => { const x = Math.floor(Number(i.x)) + 0.5, y = Math.floor(Number(i.y)) + 0.5; return [{ x1: x + GROUND.x1, y1: y + GROUND.y1, x2: x + GROUND.x2, y2: y + GROUND.y2 }]; } },
  deadlineSeconds: () => 90,
  async run(h, i): Promise<ToolResult> {
    const x = Number(i.x), y = Number(i.y), target = i.target === undefined || i.target === null || i.target === '' ? 0 : Number(i.target);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'x and y are the middle of the machine: nothing was placed' };
    if (!Number.isInteger(target) || target < 0) return { ok: false, reason: '"target" is a whole number, 0 for the usual one: nothing was placed' };
    if (!String(i.item ?? '').trim()) return { ok: false, reason: 'name the item: nothing was placed' };
    try {
      return await run(Object.assign(powerHands(h), { looks: h.looks }) as unknown as MallHands, { item: String(i.item), at: { x, y }, target, dryRun: i.dry_run === true || String(i.dry_run) === 'true' }) as unknown as ToolResult;
    } finally {
      for (const k of ['inventory', 'at', 'around', 'map']) h.looks.changed(k); // the hand was emptied into the bag, and ghosts may stand there now
    }
  },
});
