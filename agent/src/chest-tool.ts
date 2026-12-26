// The chest_request tool: requests of requester and buffer chests and the filter of storage chests (rig/src/routines/chest-request.ts).
import { chestRequest, CHEST_REQUEST, MAX_RADIUS, REQUEST_CHESTS, tickChests, TICKING_MS, type TickHands } from '../../rig/src/routines/chest-request.ts';
import type { RequestHands } from '../../rig/src/routines/request-window.ts';
import { fromHere, GROUND_DEADLINE_SECONDS, type GroundHands } from '../../rig/src/routines/ground-view.ts';
import { loose, zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';
import { powerHands, type GuardedHands } from './hands-guard.ts';
import { requestCount } from './pad-tool.ts';

export const chestTool = (run: typeof chestRequest = chestRequest, tick: typeof tickChests = tickChests): Tool => ({
  name: 'chest_request',
  description:
    'Set a standing request on a requester or buffer chest (logistic robots then fill it up to count), or the filter of a storage chest (count above 0 sets it to item). count 0 takes the request or filter away. ' +
    'Done from where you stand, on the map. Says what it requests or filters and what it holds. Empty item: only look. ' +
    'A requester chest also gets the tick to take from buffer chests, where the mall cells keep what they make; radius above 0 sets only that tick, on every requester chest round x, y that lacks it.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['name', 'x', 'y', 'item', 'count', 'radius'],
    properties: {
      name: { type: 'string', description: `${REQUEST_CHESTS.join(', ')}.` },
      x: { type: 'number', description: 'x of the chest.' }, y: { type: 'number', description: 'y of the chest.' },
      item: { type: 'string', description: 'e.g. iron-gear-wheel; empty: only look.' },
      count: loose({ type: 'integer', description: 'How many the chest shall hold; 0 removes the request or filter.' }),
      radius: zeroWhenMissing(loose({ type: 'integer', description: `0: this one chest. 1 to ${MAX_RADIUS}: only the tick, on all requester chests within so many tiles; name, item and count do not matter then.` })),
    },
  },
  routine: { name: CHEST_REQUEST.name, version: CHEST_REQUEST.version },
  effect: { at: 'xy' },
  deadlineSeconds: (i) => (Number(i.radius) > 0 ? TICKING_MS / 1000 + 60 : GROUND_DEADLINE_SECONDS),
  async run(h, i) {
    const radius = Number(i.radius || 0), { claimOn } = h as Partial<GuardedHands>;
    if (!Number.isInteger(radius) || radius < 0 || radius > MAX_RADIUS) return { ok: false, reason: `"radius" is a whole number, at most ${MAX_RADIUS}; nothing was changed` };
    if (radius) {
      try {
        return await tick(Object.assign(powerHands(h), { looks: h.looks }) as unknown as TickHands, { at: { x: Number(i.x), y: Number(i.y) }, radius,
          ...(claimOn ? { claimed: async (b) => (await claimOn([{ x1: b.left_top.x, y1: b.left_top.y, x2: b.right_bottom.x, y2: b.right_bottom.y }]))?.reason } : {}) }) as unknown as ToolResult;
      } finally { for (const k of ['inventory', 'at', 'map']) h.looks.changed(k); }
    }
    const item = String(i.item ?? '').trim(), count = item ? requestCount(i.count) : 0;
    if (count === null) return { ok: false, reason: '"count" must be a whole number, 0 to remove; nothing was changed' };
    try {
      const name = String(i.name), at = { x: Number(i.x), y: Number(i.y) };
      return await fromHere(powerHands(h) as unknown as RequestHands & GroundHands, h.looks, { name, position: at }, (hands) => run(hands, { name, at, item, count })) as unknown as ToolResult;
    } finally {
      for (const k of ['inventory', 'at']) h.looks.changed(k); // opening empties the hand into the bag
    }
  },
});
