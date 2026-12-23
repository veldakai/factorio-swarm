// limit_chest: the red X of a chest window as a tool (the gesture is rig/src/chest-limit.ts).
import { limitChest, type LimitHands } from '../../rig/src/chest-limit.ts';
import { buildHands } from './hands-guard.ts';
import type { Tool } from './tools.ts';

export const limitChestTool: Tool = {
  name: 'limit_chest',
  description:
    'Limit how many slots of a chest take items, with the red X in its window: slots is the number that stay open (0 to the size of the chest), or "none" to take the limit away. ' +
    'Useful when an inserter would else fill a chest without end. Returns the open slots and what lies in the chest; what already lies beyond the limit stays there. Walks within reach first.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['name', 'x', 'y', 'slots'],
    properties: {
      name: { type: 'string', description: 'The chest, for example "wooden-chest".' }, x: { type: 'number', description: 'The chest position x.' }, y: { type: 'number', description: 'The chest position y.' },
      slots: { type: 'string', description: 'A whole number of open slots, for example "4", or "none" for no limit.' },
    },
  },
  effect: { at: 'xy' },
  async run(h, i) {
    const text = String(i.slots).trim();
    if (text !== 'none' && !/^\d+$/.test(text)) return { ok: false, reason: 'slots must be a whole number or "none"' };
    try {
      return await limitChest(buildHands(h) as unknown as LimitHands, { name: i.name as string, position: { x: i.x as number, y: i.y as number } }, text === 'none' ? 'none' : Number(text));
    } finally {
      // Opening empties the hand into the bag; the chest's hover panel and window show another limit.
      for (const k of ['inventory', 'at']) h.looks.changed(k);
    }
  },
};
