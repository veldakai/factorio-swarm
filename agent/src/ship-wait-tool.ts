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

const SIGNS: Record<string, Sign> = { '>=': '≥', '=>': '≥', '≥': '≥', at_least: '≥', '<=': '≤', '=<': '≤', '≤': '≤', at_most: '≤', '=': '=', '==': '=', equal: '=' };

/** A comparator as a model writes it, also HTML-escaped once or twice. */
const plain = (s: string): string => s.replaceAll('&amp;', '&').replaceAll('&gt;', '>').replaceAll('&lt;', '<').toLowerCase();

/** The refusal of a group that cannot take a new condition, ending with the same call for the last group. */
function withCall(reason: string, i: Record<string, unknown>, edit: WaitEdit, platform: string | undefined): string {
  const last = /a new condition goes to the end of the list: group (\d+) \(the last\)/.exec(reason)?.[1];
  if (last === undefined) return reason;
  const call = { platform: platform ?? String(i.platform ?? ''), action: edit.do, stop: edit.stop, group: Math.max(1, Number(last)), item: edit.item, comparator: { '≥': '>=', '≤': '<=', '=': '=' }[edit.sign ?? '≥'], value: edit.value, dry_run: i.dry_run === true || i.dry_run === 'true' };
  return `${reason}. The same condition at the end of group ${call.group}: ship_wait ${JSON.stringify(call)}`;
}

/** The call's input as an edit; undefined: only look. */
export function waitEdit(i: Record<string, unknown>): { edit?: WaitEdit } | { fault: string } {
  const action = String(i.action ?? '').trim().toLowerCase();
  if (action === 'look' || action === '') return {};
  if (action !== 'set' && action !== 'add' && action !== 'remove') return { fault: '"action" is "look", "set", "add" or "remove"' };
  const stop = requestCount(i.stop), group = requestCount(i.group), item = String(i.item ?? '').trim().toLowerCase();
  if (!stop || !group || !item) return { fault: 'give "stop", "group" (both from 1, as action look numbers them) and "item"' };
  const text = plain(String(i.comparator ?? '').trim()), sign = SIGNS[text];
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

/** What a look came to: what it saw (absent when it could not be read), and what ended it or was left open. */
export type Looked = Pick<ViewResult, 'interrupted' | 'reason' | 'next'> & { seen?: ShipSeen };

/** One more look in the remote view: the hub window of the platform. */
export async function shipLook(h: ShipHands, name: string): Promise<Looked> {
  const res: ViewResult = { ok: false };
  let seen: ShipSeen | undefined;
  const remote = platformView(h, res);
  await remote.run(async () => {
    await remote.guard();
    const { hub } = await remote.enter(name || undefined);
    await h.click(await remote.pointOf(hub));
    const { value: ship } = await remote.until(() => readShip(h), (x) => x !== null, 2000);
    const plan = await readStops(h);
    if (ship && (!name || ship.platform === name) && plan?.name === ship.platform) seen = { ship, current: plan.current, stops: plan.stops, waited: (await readBelow(h)).waited };
  }, LOOK_SECONDS);
  const { interrupted, reason, next } = res;
  return { seen, interrupted, reason, next };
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
  if (stocks.length && want > coming + stock) out.push(`cannot be met now: provider and storage chests at the ${planet} silo hold ${stock}`);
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
  const groups = groupsOf(stop.conditions).map((g) => {
    const unmet: string[] = [], unknown: string[] = [];
    for (const c of g) { const o = open(c); if (o === null) unknown.push(conditionText(c)); else if (o) unmet.push(o); }
    return [unmet.length ? `not yet met: ${unmet.join(', ')}` : '', unknown.length ? `cannot tell: ${unknown.join(', ')}` : ''].filter(Boolean).join('; ');
  });
  if (!groups.length || groups.some((g) => !g)) return '';
  return `the ship has stood over ${stop.planet} for ${Math.floor(waited / 3600)} game minutes; ${groups.map((g, i) => `${groups.length > 1 ? `group ${i + 1}: ` : ''}${g}`).join(' or ')}`;
}

export type Checks = { look: typeof shipLook; kind: typeof readKind };
export const CHECKS: Checks = { look: shipLook, kind: readKind };

/** After a call that set or changed an item wait or request (want): warnings for the count and for a long stand. ok stays as it was; what ended the extra look or was left open is passed on. */
export async function addWarnings(h: ShipHands, res: ToolResult & { platform?: string; interrupted?: string; next?: string }, checks: Checks, want?: { item: string; count: number; planet: (s: ShipSeen) => string | undefined }): Promise<void> {
  if (!res.ok || !res.platform || !want) return;
  try {
    const kind = await checks.kind(h, want.item);
    if (kind.unknown) return; // a fluid
    const { seen, interrupted, reason, next } = await checks.look(h, res.platform);
    if (interrupted) res.interrupted = interrupted;
    if (reason) res.reason = [res.reason, reason].filter(Boolean).join('. ');
    if (next) res.next = [next, res.next].filter(Boolean).join('. ');
    if (!seen) throw new Error('the hub window was not read');
    const planet = want.planet(seen);
    const warnings = [
      ...(planet ? cannotMeet(seen.ship, planet, want.item, want.count, kind.stack) : []),
      standing(seen),
    ].filter(Boolean);
    if (warnings.length) Object.assign(res, { warnings });
  } catch (e) { Object.assign(res, { unchecked: `whether the wait can be met was not checked: ${(e as Error).message}` }); }
}

/** The planet of the stop whose item count the edit set; undefined for a '≤' condition, which room and stock cannot hinder. */
function editedPlanet(e: WaitEdit & { value?: number }, { stops }: ShipSeen): string | undefined {
  const stop = stops[e.stop - 1], sign = e.sign ?? (e.do === 'add' ? '≥' : undefined);
  const counted = stop && groupsOf(stop.conditions)[e.group - 1]?.some((c) =>
    c.type === 'item_count' && c.item === e.item && c.count === e.value && c.sign !== '≤' && (!sign || c.sign === sign));
  return counted ? stop.planet : undefined;
}

export const shipWaitTool = (run: typeof shipWait = shipWait, checks: Checks = CHECKS): Tool => ({
  name: 'ship_wait',
  description:
    'Read and change the wait conditions of a space platform\'s flight plan, from the ground, in the hub window. action "look" returns every stop: it waits until one of its groups holds, a group being conditions joined by "and". ' +
    'When a stop waits for an item the hub no longer requests from its planet, take that condition out with "remove". "set" changes the number of one condition (count of an item or fluid; item "time": seconds), "add" puts an item-count condition at the end of the last group or, with group one higher, begins a new group, "remove" takes a condition away. ' +
    'Name stop and group as look numbers them; dry_run shows before and after without clicking. The ship may leave at once when what remains already holds. A change that lets it leave a stop with fewer magazines or less thruster fluid than platform_go waits for is refused. set, add and remove pause an automatic platform meanwhile and set it back when the plan reads as meant, or when a failed call left it as it was. After your change platform_go refuses stops that would replace what you set, unless it is told replace_schedule.',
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
      if (!res.ok && res.reason && r.edit) res.reason = withCall(res.reason, i, r.edit, res.platform);
      const team = h.looks.memory && nestTeam(h.looks.memory);
      const board = team?.board as Partial<Board> | undefined;
      if (board?.tuneShip && r.edit && !dryRun && (res.ok || res.changed) && res.platform) {
        try { await board.tuneShip(team!.agent, res.platform); }
        catch (e) { res.note = [res.note, `this change could not be noted for platform_go (${(e as Error).message}): platform_go may write over it`].filter(Boolean).join('. '); }
      }
      const e = r.edit, wanted = e && !dryRun && e.do !== 'remove' && e.item !== 'time' && e.item !== 'unfinished' && e.value !== undefined
        ? { item: e.item, count: e.value, planet: (s: ShipSeen) => editedPlanet(e, s) } : undefined;
      await addWarnings(powerHands(h) as unknown as ShipHands, res as unknown as ToolResult & { platform?: string }, checks, wanted);
      return res as unknown as ToolResult;
    } finally { for (const k of ['map', 'at', 'inventory']) h.looks.changed(k); }
  },
});
