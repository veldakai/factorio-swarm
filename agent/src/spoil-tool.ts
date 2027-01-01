// check_freshness and set_spoil_priority as tools (the gestures are rig/src/routines/spoil-priority.ts; the guard checks the setting).
import { buildHands, spoilPriority } from './hands-guard.ts';
import { checkFreshness, HOVERED, type SpoilHands } from '../../rig/src/routines/spoil-priority.ts';
import { fromHere, GROUND_DEADLINE_SECONDS, type GroundHands } from '../../rig/src/routines/ground-view.ts';
import type { Tool } from './tools.ts';

const thing = { name: { type: 'string' as const, description: 'The thing.' }, x: { type: 'number' as const, description: 'Its x.' }, y: { type: 'number' as const, description: 'Its y.' } };

export const checkFreshnessTool: Tool = {
  name: 'check_freshness',
  description: 'Freshness (percent) and seconds until spoiling of what a chest or machine (opens its window) or a belt piece (hovers it) holds. Items that do not spoil are left out.',
  input_schema: { type: 'object', additionalProperties: false, required: ['name', 'x', 'y'], properties: thing },
  deadlineSeconds: () => GROUND_DEADLINE_SECONDS,
  async run(h, i) {
    const e = { name: i.name as string, position: { x: i.x as number, y: i.y as number } };
    try {
      // A belt is only hovered, which the map does not serve: "off screen" has walkingFirst walk there.
      if (HOVERED.test(e.name)) {
        const map = await h.closeMap();
        return map.ok ? await checkFreshness(buildHands(h) as unknown as SpoilHands, e) : map;
      }
      return await fromHere(buildHands(h) as unknown as SpoilHands & GroundHands, h.looks, e, (x) => checkFreshness(x, e));
    } finally {
      h.looks.changed('inventory'); // opening empties the hand into the bag
    }
  },
};

export const setSpoilPriorityTool: Tool = {
  name: 'set_spoil_priority',
  description: 'Which spoiling items an inserter takes first, in its window: "fresh" (into science and other makers), "spoiled" (into a heating tower or recycler) or "none".',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['name', 'x', 'y', 'priority'],
    properties: { ...thing, priority: { type: 'string', description: 'fresh, spoiled or none.' } },
  },
  effect: { at: 'xy' },
  deadlineSeconds: () => GROUND_DEADLINE_SECONDS,
  async run(h, i) {
    const word = String(i.priority ?? '').trim().toLowerCase();
    const wish = word === 'fresh' || word === 'fresh-first' ? 'fresh-first' : word === 'spoiled' || word === 'spoiled-first' ? 'spoiled-first' : word === 'none' ? 'none' : undefined;
    if (!wish) return { ok: false, reason: 'priority must be "fresh", "spoiled" or "none"' };
    try {
      return await spoilPriority(h, { name: i.name as string, position: { x: i.x as number, y: i.y as number } }, wish);
    } finally {
      for (const k of ['inventory', 'at']) h.looks.changed(k);
    }
  },
};
