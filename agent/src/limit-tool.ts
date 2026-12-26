// limit_chest: the red X of a chest window as a tool (the gesture is rig/src/chest-limit.ts; the guard checks it in hands-guard.ts).
import { actWith, limitSlots } from './hands-guard.ts';
import { GROUND_DEADLINE_SECONDS, GROUND_TOOL_SETTLE_MS } from '../../rig/src/routines/ground-view.ts';
import type { Tool } from './tools.ts';

export const limitChestTool: Tool = {
  name: 'limit_chest',
  description: 'Set how many slots of a chest take items, from where you stand. Useful when an inserter would else fill it without end.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['name', 'x', 'y', 'slots', 'reason'],
    properties: {
      name: { type: 'string', description: 'The chest.' }, x: { type: 'number', description: 'Chest x.' }, y: { type: 'number', description: 'Chest y.' },
      slots: { type: 'string', description: 'Open slots, or "none".' },
      reason: { type: 'string', description: "Why, if not yours." },
    },
  },
  effect: { at: 'xy' },
  deadlineSeconds: () => GROUND_DEADLINE_SECONDS,
  settleMs: GROUND_TOOL_SETTLE_MS,
  async run(h, i) {
    const text = String(i.slots).trim();
    if (text !== 'none' && !/^\d+$/.test(text)) return { ok: false, reason: 'slots must be a whole number or "none"' };
    try {
      return await actWith(h, String(i.reason ?? ''), () => limitSlots(h, { name: i.name as string, position: { x: i.x as number, y: i.y as number } }, text === 'none' ? 'none' : Number(text)));
    } finally {
      // Opening empties the hand into the bag; the chest's hover panel and window show another limit.
      for (const k of ['inventory', 'at']) h.looks.changed(k);
    }
  },
};
