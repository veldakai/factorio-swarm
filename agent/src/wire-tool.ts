// wire: a circuit wire between two own things and the enable/disable condition of one (the gesture is
// rig/src/routines/wire.ts; the guard checks it in hands-guard.ts).
import { actWith, wireHands } from './hands-guard.ts';
import { GROUND_DEADLINE_SECONDS } from '../../rig/src/routines/ground-view.ts';
import type { Comparator } from '../../rig/src/routines/wire.ts';
import type { Tool, ToolResult } from './tools.ts';

export const wireTool: Tool = {
  name: 'wire',
  description: 'Lay or remove a circuit wire between two things of ours, and set "works only while ITEM < N" on the first (an inserter; a chest sends its contents by itself). Never toggles.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['name', 'x', 'y', 'to', 'to_x', 'to_y', 'reason'],
    properties: {
      name: { type: 'string', description: 'From: takes the condition.' }, x: { type: 'number', description: 'From x.' }, y: { type: 'number', description: 'From y.' },
      to: { type: 'string', description: 'Other end.' }, to_x: { type: 'number', description: 'Other x.' }, to_y: { type: 'number', description: 'Other y.' },
      color: { type: 'string', description: 'Default red.', enum: ['red', 'green'] },
      remove: { type: 'boolean', description: 'Take this wire away.' },
      item: { type: 'string', description: 'Condition: item.' },
      comparator: { type: 'string', description: 'Default <.', enum: ['<', '>', '=', '>=', '<=', '!='] },
      count: { type: 'number', description: 'Condition: number.' },
      dry_run: { type: 'boolean', description: 'Only say what stands.' },
      reason: { type: 'string', description: 'Why, if not yours.' },
    },
  },
  effect: { at: 'xy' },
  deadlineSeconds: () => GROUND_DEADLINE_SECONDS,
  async run(h, i) {
    const item = i.item === undefined || i.item === '' ? undefined : String(i.item);
    if (item === undefined && i.count !== undefined && i.count !== 0) return { ok: false, reason: 'a condition needs item and count' };
    if (item !== undefined && !(Number.isInteger(i.count) && (i.count as number) >= 0)) return { ok: false, reason: 'count must be a whole number' };
    if (item !== undefined && i.remove === true) return { ok: false, reason: 'a condition needs a wire: give remove or a condition, not both' };
    const o = {
      from: { name: i.name as string, position: { x: i.x as number, y: i.y as number } },
      to: { name: i.to as string, position: { x: i.to_x as number, y: i.to_y as number } },
      color: i.color === 'green' ? 'green' as const : 'red' as const, remove: i.remove === true, dryRun: i.dry_run === true,
      ...(item !== undefined ? { condition: { item, comparator: ((i.comparator as string) || '<') as Comparator, count: i.count as number } } : {}),
    };
    try {
      return await actWith(h, String(i.reason ?? ''), () => wireHands(h, o)) as ToolResult;
    } finally {
      // Opening empties the hand into the bag; the hover panel and the window show wires and conditions.
      for (const k of ['inventory', 'at']) h.looks.changed(k);
    }
  },
};
