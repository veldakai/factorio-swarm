// The chest_request tool: requests of requester and buffer chests and the filter of storage chests (rig/src/routines/chest-request.ts).
import { chestRequest, CHEST_REQUEST, REQUEST_CHESTS } from '../../rig/src/routines/chest-request.ts';
import type { RequestHands } from '../../rig/src/routines/request-window.ts';
import { loose, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';
import { requestCount } from './pad-tool.ts';

export const chestTool = (run: typeof chestRequest = chestRequest): Tool => ({
  name: 'chest_request',
  description:
    'Set a standing request on a requester or buffer chest (logistic robots then fill it up to count), or the filter of a storage chest (count above 0 sets it to item). count 0 takes the request or filter away. ' +
    'Walks to the chest. Says what it requests or filters and what it holds. Empty item: only look.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['name', 'x', 'y', 'item', 'count'],
    properties: {
      name: { type: 'string', description: `${REQUEST_CHESTS.join(', ')}.` },
      x: { type: 'number', description: 'x of the chest.' }, y: { type: 'number', description: 'y of the chest.' },
      item: { type: 'string', description: 'e.g. iron-gear-wheel; empty: only look.' },
      count: loose({ type: 'integer', description: 'How many the chest shall hold; 0 removes the request or filter.' }),
    },
  },
  routine: { name: CHEST_REQUEST.name, version: CHEST_REQUEST.version },
  effect: { at: 'xy' },
  async run(h, i) {
    const item = String(i.item ?? '').trim(), count = item ? requestCount(i.count) : 0;
    if (count === null) return { ok: false, reason: '"count" must be a whole number, 0 to remove; nothing was changed' };
    try {
      return await run(powerHands(h) as unknown as RequestHands, { name: String(i.name), at: { x: Number(i.x), y: Number(i.y) }, item, count }) as unknown as ToolResult;
    } finally {
      for (const k of ['inventory', 'at']) h.looks.changed(k); // opening empties the hand into the bag
    }
  },
});
