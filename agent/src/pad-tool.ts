// The pad_request tool: a standing request on a cargo landing pad, delivered by the platforms in orbit (rig/src/routines/pad-request.ts).
import { padRequest, PAD_REQUEST, type PadHands } from '../../rig/src/routines/pad-request.ts';
import { loose, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';

/** The whole number a model sends (number or text), or null. Never taken as 0 when missing: 0 takes the request away. */
export function requestCount(v: unknown): number | null {
  const n = v === undefined || v === null || String(v).trim() === '' ? NaN : Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export const padTool = (run: typeof padRequest = padRequest): Tool => ({
  name: 'pad_request',
  description:
    'Set a standing request on your cargo-landing-pad: space platforms over this planet then send the item down by themselves whenever the pad holds less than count (first pod lands in about 20 s). ' +
    'Set it once, instead of calling orbital_drop again and again. Walks to the pad. Says all requests, what the pad holds and what is still needed. Empty item: only look.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'item', 'count'],
    properties: {
      x: { type: 'number', description: 'x of the pad.' }, y: { type: 'number', description: 'y of the pad.' },
      item: { type: 'string', description: 'e.g. space-science-pack; empty: only look.' },
      count: loose({ type: 'integer', description: 'How many the pad shall hold, e.g. 200 science packs; 0 removes the request.' }),
    },
  },
  routine: { name: PAD_REQUEST.name, version: PAD_REQUEST.version },
  effect: { at: 'xy' },
  async run(h, i) {
    const item = String(i.item ?? '').trim(), count = item ? requestCount(i.count) : 0;
    if (count === null) return { ok: false, reason: '"count" must be a whole number, 0 to remove the request; nothing was changed' };
    try {
      return await run(powerHands(h) as unknown as PadHands, { at: { x: Number(i.x), y: Number(i.y) }, item, count }) as unknown as ToolResult;
    } finally {
      for (const k of ['inventory', 'at']) h.looks.changed(k); // opening empties the hand into the bag
    }
  },
});
