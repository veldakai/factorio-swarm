// set_filter: the item filter of an inserter or splitter as a tool (the gesture is rig/src/item-filter.ts; the guard checks it in hands-guard.ts).
import type { FilterWish } from '../../rig/src/item-filter.ts';
import { actWith, filterItems } from './hands-guard.ts';
import { GROUND_DEADLINE_SECONDS } from '../../rig/src/routines/ground-view.ts';
import type { Tool } from './tools.ts';

export const setFilterTool: Tool = {
  name: 'set_filter',
  description: 'Item filter of an inserter or splitter, for a mixed belt or chest, set from where you stand. Does not clear a belt.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['name', 'x', 'y', 'items', 'mode', 'side', 'reason'],
    properties: {
      name: { type: 'string', description: 'The machine.' }, x: { type: 'number', description: 'Its x.' }, y: { type: 'number', description: 'Its y.' },
      items: { type: 'array', items: { type: 'string' }, description: 'Up to 5, splitter 1; [] clears.' },
      mode: { type: 'string', description: 'whitelist or blacklist.' },
      side: { type: 'string', description: 'Splitter output: left or right.' },
      reason: { type: 'string', description: 'Why, if not yours.' },
    },
  },
  effect: { at: 'xy' },
  deadlineSeconds: () => GROUND_DEADLINE_SECONDS,
  async run(h, i) {
    // No enum in the schema: it is sent with every request. An empty string, or none, is not given.
    const word = (v: unknown) => { const s = String(v ?? '').trim().toLowerCase(); return s === 'none' ? '' : s; };
    const mode = word(i.mode), side = word(i.side);
    if (!['whitelist', 'blacklist', ''].includes(mode)) return { ok: false, reason: 'mode must be "whitelist" or "blacklist"' };
    if (!['left', 'right', ''].includes(side)) return { ok: false, reason: 'side must be "left" or "right"' };
    const wish: FilterWish = { items: i.items as string[], ...(mode ? { mode: mode as FilterWish['mode'] } : {}), ...(side ? { side: side as FilterWish['side'] } : {}) };
    try {
      return await actWith(h, String(i.reason ?? ''), () => filterItems(h, { name: i.name as string, position: { x: i.x as number, y: i.y as number } }, wish));
    } finally {
      // Opening empties the hand into the bag; the icons on the entity show another filter.
      for (const k of ['inventory', 'at']) h.looks.changed(k);
    }
  },
};
