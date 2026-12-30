// ship_wait: reads and changes the wait conditions of one stop of a space platform's flight plan (rig/src/routines/ship-wait.ts).
import { conditionText, groupsOf, SHIP_WAIT, SHIP_WAIT_SECONDS, shipWait, type Sign, type WaitEdit, type WaitHands } from '../../rig/src/routines/ship-wait.ts';
import { readBelow, readStops, type Condition } from '../../rig/src/routines/platform-go.ts';
import { platformView, type ViewResult } from '../../rig/src/routines/platform-view.ts';
import { readShip, requestsOf, type Ship, type ShipHands } from '../../rig/src/routines/ship-request.ts';
import { readKind } from '../../rig/src/routines/launch-rocket.ts';
import { totals } from '../../rig/src/routines/orbital-drop.ts';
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

/** A stop this long (ticks, 10 game minutes) has its unmet conditions named. */
export const STANDS_TICKS = 10 * 3600;
export const LOOK_SECONDS = 20;
/** What the open hub window shows, and how long the ship has stood where it is. */
export type ShipSeen = { ship: Ship; current: number; stops: { planet: string; conditions: Condition[] }[]; waited: number };

/** One more look in the remote view: the hub window of the platform. Undefined: it could not be read. */
export async function shipLook(h: ShipHands, name: string): Promise<ShipSeen | undefined> {
  const res: ViewResult = { ok: false };
  let seen: ShipSeen | undefined;
  const remote = platformView(h, res);
  await remote.run(async () => {
    await remote.guard();
    const { hub } = await remote.enter(name);
    await h.click(await remote.pointOf(hub));
    const { value: ship } = await remote.until(() => readShip(h), (x) => x !== null, 2000);
    const plan = await readStops(h);
    if (ship?.platform === name && plan?.name === name) seen = { ship, current: plan.current, stops: plan.stops, waited: (await readBelow(h)).waited };
  }, LOOK_SECONDS);
  return seen;
}

/** The largest count of an item the hub can come to hold. */
export function hubRoom(ship: Ship, item: string, stack: number): number {
  const held = totals(ship.items)[item] ?? 0;
  return Math.ceil(held / stack) * stack + ship.free * stack;
}

/** Why a count of an item in the hub, filled from a planet, cannot be met; empty when it can or is met. stack undefined: no item (a fluid). */
export function cannotMeet(ship: Ship, planet: string, item: string, want: number, stack: number | undefined): string[] {
  const held = totals(ship.items)[item] ?? 0;
  if (!stack || held >= want) return [];
  const out: string[] = [], room = hubRoom(ship, item, stack);
  if (want > room) out.push(`cannot be met: the hub has room for ${room} ${item} (${ship.free} free slots, stack ${stack})`);
  const asked = requestsOf(ship).filter((r) => r.item === item && r.count && !r.off && (r.from === planet || r.from === 'any planet'));
  if (!asked.length) return [...out, `no request brings ${item} from ${planet}: nothing will bring it, unless the ship makes it or it is loaded by hand`];
  // What the chests at the silos there hold; silos of one network see the same chests, so the largest.
  const stocks = (ship.silos[planet] ?? []).flatMap((s) => (s.has[item] === undefined ? [] : [s.has[item]]));
  const stock = Math.max(...stocks), coming = held + (ship.way[item] ?? 0);
  if (stocks.length && want > coming + stock) out.push(`cannot be met now: ${planet} holds ${stock}`);
  return out;
}

/** After a long stand: the conditions of the stop not yet met, with have and want. '' when the ship moves, stood briefly or a group holds. */
export function standing({ ship, current, stops, waited }: ShipSeen): string {
  const stop = stops[current - 1];
  if (!stop || ship.over !== stop.planet || waited <= STANDS_TICKS) return '';
  const hub = totals(ship.items);
  /** have of want, '' when met; null when this look cannot tell. */
  const open = (c: Condition): string | null => {
    if (c.type === 'time') return waited >= (c.ticks ?? 0) ? '' : `time ${Math.floor(waited / 60)} of ${(c.ticks ?? 0) / 60} s`;
    if (c.type !== 'item_count' || !c.item) return null;
    const have = hub[c.item] ?? 0, want = c.count ?? 0;
    const met = c.sign === '≥' ? have >= want : c.sign === '≤' ? have <= want : c.sign === '=' ? have === want : null;
    return met === null ? null : met ? '' : `${c.item} have ${have}, want ${c.sign} ${want}`;
  };
  const groups = groupsOf(stop.conditions).map((g) => g.flatMap((c) => { const o = open(c); return o === '' ? [] : [o ?? `${conditionText(c)} (not read here)`]; }));
  if (!groups.length || groups.some((g) => !g.length)) return '';
  return `the ship has stood over ${stop.planet} for ${Math.floor(waited / 3600)} game minutes; not yet met: ${groups.map((g, i) => `${groups.length > 1 ? `group ${i + 1}: ` : ''}${g.join(', ')}`).join(' or ')}`;
}

export type Checks = { look: typeof shipLook; kind: typeof readKind };
export const CHECKS: Checks = { look: shipLook, kind: readKind };

/** Warnings for a count that was asked for (none for a look) and for a long stand; they never change ok. */
export async function addWarnings(h: ShipHands, res: ToolResult & { platform?: string }, checks: Checks, want?: { item: string; count: number; planet: (s: ShipSeen) => string | undefined }): Promise<void> {
  if (!res.ok || !res.platform) return;
  try {
    const seen = await checks.look(h, res.platform);
    if (!seen) throw new Error('the hub window was not read');
    const planet = want?.planet(seen), kind = want && await checks.kind(h, want.item);
    const warnings = [
      ...(want && planet ? cannotMeet(seen.ship, planet, want.item, want.count, kind!.unknown ? undefined : kind!.stack) : []),
      standing(seen),
    ].filter(Boolean);
    if (warnings.length) Object.assign(res, { warnings });
  } catch (e) { Object.assign(res, { unchecked: `whether the wait can be met was not checked: ${(e as Error).message}` }); }
}

export const shipWaitTool = (run: typeof shipWait = shipWait, checks: Checks = CHECKS): Tool => ({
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
  deadlineSeconds: () => SHIP_WAIT_SECONDS + LOOK_SECONDS + 10,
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
      const e = r.edit, wanted = e && e.do !== 'remove' && e.item !== 'time' && e.item !== 'unfinished' && e.sign !== '≤' && e.value !== undefined
        ? { item: e.item, count: e.value, planet: (s: ShipSeen) => s.stops[e.stop - 1]?.planet } : undefined;
      await addWarnings(powerHands(h) as unknown as ShipHands, res as unknown as ToolResult & { platform?: string }, checks, wanted);
      return res as unknown as ToolResult;
    } finally { for (const k of ['map', 'at', 'inventory']) h.looks.changed(k); }
  },
});
