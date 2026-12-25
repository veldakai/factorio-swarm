// The bag_request tool: the personal logistic requests of the agent's own character (rig/src/routines/bag-request.ts).
import { bagRequest, BAG_REQUEST, type BagHands } from '../../rig/src/routines/bag-request.ts';
import { loose, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';
import { requestCount } from './pad-tool.ts';
import { noteAsked } from './bag-duty.ts';

export const bagTool = (run: typeof bagRequest = bagRequest): Tool => ({
  name: 'bag_request',
  description:
    'Personal logistics: robots keep count of an item in your own bag wherever you stand in a robot network, and take away what is over most. A small set of building parts is kept by itself; ask here for more or other things instead of walking to chests. ' +
    'Says for each request what the bag and the network hold. count 0 and most 0 end it. Empty item: only look.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['item', 'count', 'most'],
    properties: {
      item: { type: 'string', description: 'e.g. medium-electric-pole; empty: only look.' },
      count: loose({ type: 'integer', description: 'The least the bag shall hold: no more than the work at hand needs.' }),
      most: loose({ type: 'integer', description: 'What is over this goes away at once, everywhere; 0: no limit.' }),
    },
  },
  routine: { name: BAG_REQUEST.name, version: BAG_REQUEST.version },
  effect: 'global',
  async run(h, i) {
    const item = String(i.item ?? '').trim(), count = item ? requestCount(i.count) : 0, most = item && i.most !== undefined ? requestCount(i.most) : 0;
    if (count === null || most === null) return { ok: false, reason: '"count" and "most" must be whole numbers, both 0 to end a request; nothing was changed' };
    if (most && most < count) return { ok: false, reason: `most ${most} is less than count ${count}: robots would bring and take away; nothing was changed` };
    const hands = powerHands(h) as unknown as BagHands;
    try {
      const r = await run(hands, item ? [{ item, min: count, max: most || null }] : []);
      if (r.ok && item) noteAsked(h.looks.memory, item, !!(count || most));
      return r as unknown as ToolResult;
    } finally { h.looks.changed('inventory'); }
  },
});
