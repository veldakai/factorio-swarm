// ship_wait: reads and changes the wait conditions of one stop of a space platform's flight plan (rig/src/routines/ship-wait.ts).
import { SHIP_WAIT, SHIP_WAIT_SECONDS, shipWait, type Sign, type WaitEdit, type WaitHands } from '../../rig/src/routines/ship-wait.ts';
import { loose, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';
import { ordered } from './go-tool.ts';
import { requestCount } from './pad-tool.ts';
import { nestTeam } from './losses-nests.ts';
import type { Board } from './board.ts';

const SIGNS: Record<string, Sign> = { '>=': '≥', '≥': '≥', '<=': '≤', '≤': '≤', '=': '=' };

/** The call's input as an edit; undefined: only look. */
export function waitEdit(i: Record<string, unknown>): { edit?: WaitEdit } | { fault: string } {
  const action = String(i.action ?? '').trim().toLowerCase();
  if (action === 'look' || action === '') return {};
  if (action !== 'set' && action !== 'add' && action !== 'remove') return { fault: '"action" is "look", "set", "add" or "remove"' };
  const stop = requestCount(i.stop), group = requestCount(i.group), item = String(i.item ?? '').trim().toLowerCase();
  if (!stop || !group || !item) return { fault: 'give "stop", "group" (both from 1, as action look numbers them) and "item"' };
  const text = String(i.comparator ?? '').trim(), sign = SIGNS[text];
  if (text && !sign) return { fault: '"comparator" is ">=", "=" or "<="' };
  if (action === 'remove') return { edit: { do: action, stop, group, item, ...(sign ? { sign } : {}) } };
  const value = requestCount(i.value);
  if (value === null) return { fault: '"value" must be a whole number: the count, or the seconds for item "time"' };
  return { edit: { do: action, stop, group, item, value, ...(sign ? { sign } : {}) } };
}

export const shipWaitTool = (run: typeof shipWait = shipWait): Tool => ({
  name: 'ship_wait',
  description:
    'Read and change the wait conditions of a space platform\'s flight plan, from the ground, in the hub window. action "look" returns every stop: it waits until one of its groups holds, a group being conditions joined by "and". ' +
    '"set" changes the number of one condition (count of an item or fluid; item "time": seconds), "add" puts an item-count condition at the end of the last group or, with group one higher, begins a new group, "remove" takes a condition away. ' +
    'Name stop and group as look numbers them; dry_run shows before and after without clicking. The ship may leave at once when what remains already holds. A change that lets it leave a stop with fewer magazines or less thruster fluid than platform_go waits for is refused. set, add and remove pause an automatic platform meanwhile and set it back when the plan reads as meant. After your change platform_go refuses stops that would replace what you set, unless it is told replace_schedule.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['platform', 'action', 'stop', 'group', 'item', 'comparator', 'value', 'dry_run'],
    properties: {
      platform: { type: 'string', description: 'Name of the platform; empty for the only one.' },
      action: { type: 'string', enum: ['look', 'set', 'add', 'remove'], description: '"look" changes nothing.' },
      stop: loose({ type: 'integer', description: 'Number of the stop; 0 for look.' }),
      group: loose({ type: 'integer', description: 'Number of the group in that stop; 0 for look.' }),
      item: { type: 'string', description: 'e.g. calcite; "time" for time passed; empty for look.' },
      comparator: { type: 'string', description: '">=", "=" or "<="; empty: >= for add, else the only condition on the item.' },
      value: loose({ type: 'integer', description: 'The count, or seconds for "time"; 0 for look and remove.' }),
      dry_run: { type: 'boolean', description: 'true: change nothing.' },
    },
  },
  routine: { name: SHIP_WAIT.name, version: SHIP_WAIT.version },
  effect: 'global',
  deadlineSeconds: () => SHIP_WAIT_SECONDS + 10,
  async run(h, i) {
    const r = waitEdit(i);
    if ('fault' in r) return { ok: false, reason: `${r.fault}; nothing was changed` };
    try {
      const dryRun = i.dry_run === true || i.dry_run === 'true';
      const res = await run(powerHands(h) as unknown as WaitHands, { platform: String(i.platform ?? '').trim() || undefined, ...r, dryRun, ...(r.edit ? { keepFloor: !(await ordered(h)) } : {}) });
      const team = h.looks.memory && nestTeam(h.looks.memory);
      const board = team?.board as Partial<Board> | undefined;
      if (board?.tuneShip && r.edit && !dryRun && (res.ok || res.changed) && res.platform) {
        try { await board.tuneShip(team!.agent, res.platform); }
        catch (e) { res.note = [res.note, `this change could not be noted for platform_go (${(e as Error).message}): platform_go may write over it`].filter(Boolean).join('. '); }
      }
      return res as unknown as ToolResult;
    } finally { for (const k of ['map', 'at', 'inventory']) h.looks.changed(k); }
  },
});
