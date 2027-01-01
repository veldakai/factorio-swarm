// wire: a circuit wire between two own things and the enable/disable condition of one (the gesture is
// rig/src/routines/wire.ts; the guard checks it in hands-guard.ts).
import { actWith, wireHands } from './hands-guard.ts';
import { GROUND_DEADLINE_SECONDS, GROUND_TOOL_SETTLE_MS } from '../../rig/src/routines/ground-view.ts';
import type { Comparator } from '../../rig/src/routines/wire.ts';
import type { Tool, ToolResult } from './tools.ts';

export const wireTool: Tool = {
  name: 'wire',
  description: 'Lay or remove a circuit wire between two things of ours, and set "works only while SIGNAL < N" on the first (an inserter, machine or pump; SIGNAL is an item, a fluid such as light-oil, or a virtual signal such as signal-A or signal-T; a chest has no condition and sends its contents by itself, as do a tank and a platform hub). logistic true: the condition counts the logistic network instead, no wire (give the same thing as both ends). platform: wires on that space platform of ours from the ground; "" = the ground. item "" with count 0: leaves the condition as it is. Never toggles; says what condition stood before.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['name', 'x', 'y', 'to', 'to_x', 'to_y', 'color', 'remove', 'item', 'comparator', 'count', 'dry_run', 'platform', 'logistic', 'reason'],
    properties: {
      name: { type: 'string', description: 'From: takes the condition.' }, x: { type: 'number', description: 'From x.' }, y: { type: 'number', description: 'From y.' },
      to: { type: 'string', description: 'Other end.' }, to_x: { type: 'number', description: 'Other x.' }, to_y: { type: 'number', description: 'Other y.' },
      color: { type: 'string', description: 'Wire colour.', enum: ['red', 'green'] },
      remove: { type: 'boolean', description: 'true: take this wire away.' },
      item: { type: 'string', description: 'Condition: item, fluid or signal name; "" leaves it as it is.' },
      comparator: { type: 'string', description: 'Condition: comparison.', enum: ['<', '>', '=', '>=', '<=', '!='] },
      count: { type: 'number', description: 'Condition: number; 0 with item "".' },
      dry_run: { type: 'boolean', description: 'true: only say what stands.' },
      platform: { type: 'string', description: 'Space platform name; "" = the ground.' },
      logistic: { type: 'boolean', description: 'true: the logistic-network condition of the first thing; remove true takes it off.' },
      reason: { type: 'string', description: 'Why, if not yours; else "".' },
    },
  },
  effect: { at: 'xy' },
  findsPlace: (i) => !!i.platform, // claims are places on the ground: a platform's x, y are not judged by them
  deadlineSeconds: () => GROUND_DEADLINE_SECONDS,
  settleMs: GROUND_TOOL_SETTLE_MS,
  async run(h, i) {
    const item = i.item === undefined || i.item === '' ? undefined : String(i.item);
    if (item === undefined && i.count !== undefined && i.count !== 0) return { ok: false, reason: 'a condition needs item and count' };
    if (item !== undefined && !(Number.isInteger(i.count) && (i.count as number) >= 0)) return { ok: false, reason: 'count must be a whole number' };
    if (item !== undefined && i.remove === true) return { ok: false, reason: 'give remove or a condition, not both' };
    const logistic = i.logistic === true;
    const from = { name: i.name as string, position: { x: i.x as number, y: i.y as number } };
    const o = {
      from,
      // The logistic condition has one end: the guard judges that thing only.
      to: logistic ? from : { name: i.to as string, position: { x: i.to_x as number, y: i.to_y as number } },
      ...(logistic ? { logistic } : {}),
      color: i.color === 'green' ? 'green' as const : 'red' as const, remove: i.remove === true, dryRun: i.dry_run === true,
      ...(i.platform ? { platform: String(i.platform) } : {}),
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
