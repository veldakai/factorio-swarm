// The tools for rockets that load and start by themselves: ship_request, a standing request of a platform's hub
// (rig/src/routines/ship-request.ts), and silo_auto, the box of a rocket silo that takes such requests (rig/src/routines/silo-auto.ts).
import { SHIP_REQUEST, SHIP_REQUEST_SECONDS, shipRequest, type ShipHands } from '../../rig/src/routines/ship-request.ts';
import { SILO_AUTO, SILO_AUTO_SECONDS, siloAuto, type SiloHands } from '../../rig/src/routines/silo-auto.ts';
import { loose, zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';
import { requestCount } from './pad-tool.ts';
import { addWarnings, CHECKS, LOOK_SECONDS, type Checks, type ShipSeen } from './ship-wait-tool.ts';
import { MAGAZINES } from '../../rig/src/routines/platform-go.ts';
import { groupsOf, planEdit, SHIP_WAIT_SECONDS, shipWait, stopText, type WaitHands } from '../../rig/src/routines/ship-wait.ts';
import { requestsOf, type ShownRequest } from '../../rig/src/routines/ship-request.ts';
import { ordered } from './go-tool.ts';

const changed = (h: { looks: { changed(k: string): void } }): void => { for (const k of ['map', 'at', 'inventory']) h.looks.changed(k); };

/** So many waits of one item are removed in one call; a plan of the tool has at most one a stop. */
export const DROP_WAITS = 3;
/** Waits that keep the ship safe: never removed without being asked for by name. A time condition has no item and is never touched. */
const SAFETY = [...MAGAZINES, 'thruster-fuel', 'thruster-oxidizer'];
type Wait = { stop: number; group: number; count: number };
/** The "at least" item-count waits for item at the stops whose planet passes. */
function waitsFor(stops: ShipSeen['stops'], item: string, planet: (p: string) => boolean): Wait[] {
  return stops.flatMap((s, i) => (planet(s.planet) ? groupsOf(s.conditions).flatMap((g, k) =>
    g.filter((c) => c.type === 'item_count' && c.item === item && c.sign === '≥').map((c) => ({ stop: i + 1, group: k + 1, count: c.count ?? 0 }))) : []));
}
/** The waits for item at the stops of the planets the request came from before (old), where the hub no longer requests it from. */
export function staleWaits(stops: ShipSeen['stops'], requests: ShownRequest[], item: string, old: string[]): Wait[] {
  const from = (list: string[], planet: string): boolean => list.includes(planet) || list.includes('any planet');
  const wanted = requests.filter((r) => r.item === item && r.count > 0).map((r) => r.from);
  return waitsFor(stops, item, (p) => from(old, p) && !from(wanted, p));
}
type Answer = ToolResult & { platform?: string; requests?: ShownRequest[]; note?: string; next?: string; line?: string; interrupted?: string };
const say = (res: Answer, text: string): void => { res.note = [res.note, text].filter(Boolean).join('. '); };
const where = (waits: Wait[]): string => waits.map((x) => `stop ${x.stop} group ${x.group}`).join(', ');
/** The ship_wait call for one wait, when ship_wait can tell which condition it means; else ''. */
function waitCall(stops: ShipSeen['stops'], platform: string, action: 'set' | 'remove', w: Wait, item: string, value: number): string {
  const fits = !('fault' in planEdit(stops[w.stop - 1]!.conditions, { do: action, stop: w.stop, group: w.group, item, sign: '≥', value }));
  return fits ? `ship_wait ${JSON.stringify({ platform, action, stop: w.stop, group: w.group, item, comparator: '>=', value, dry_run: false })}` : '';
}
/** What ship_wait said of a removal that did not end ok goes into the answer; a ship left paused leads it and the call is not ok. */
function failed(res: Answer, r: { reason?: string; line?: string; interrupted?: string }): void {
  const why = r.reason ?? 'ship_wait did not say why', paused = why.startsWith('LEFT PAUSED');
  if (r.interrupted) res.interrupted = r.interrupted;
  res.reason = (paused ? [why, res.reason] : [res.reason, why]).filter(Boolean).join('. ');
  if (!paused) return;
  res.ok = false;
  res.line = [r.line ?? why, res.line].filter(Boolean).join(' ');
}
/** After a request was removed or moved: takes the waits for it out of the plan as ship_wait does, and says every stop as it reads then.
 *  What could not be removed is said as still waited for. Returns the stops as last read. */
async function dropWaits(h: ShipHands, res: Answer, item: string, old: string[], checks: Checks, wait: typeof shipWait, keepFloor: () => Promise<boolean>): Promise<ShipSeen['stops'] | undefined> {
  const platform = res.platform!;
  if (!old.length) { say(res, `there was no request for ${item} before, so no wait in the flight plan was touched`); return; }
  const look = async (): Promise<ShipSeen['stops']> => {
    const l = await checks.look(h, platform);
    if (l.interrupted) res.interrupted = l.interrupted;
    if (!l.seen) throw new Error(l.reason ?? 'the hub window was not read');
    return l.seen.stops;
  };
  try {
    let stops = await look(), removed = 0, why = '';
    const stale = (): Wait[] => staleWaits(stops, res.requests ?? [], item, old);
    while (!why && !SAFETY.includes(item) && removed < DROP_WAITS) {
      const w = stale()[0];
      if (!w) break;
      const r = await wait(h as unknown as WaitHands, { platform, edit: { do: 'remove', stop: w.stop, group: w.group, item, sign: '≥' }, keepFloor: await keepFloor() });
      if (r.note) say(res, r.note);
      if (r.ok && !r.interrupted) removed++; else { why = r.reason ?? r.interrupted ?? 'ship_wait did not say why'; failed(res, r); }
      stops = await look();
    }
    Object.assign(res, { waits: stops.map((s, i) => `${i + 1}. ${stopText(s.planet, s.conditions)}`) });
    const left = stale();
    if (!left.length) { say(res, removed ? `the plan no longer waits for ${item} there: waits shows the stops as they read now` : `no stop of the request's old planet waits for ${item} without a request for it: waits shows the stops`); return stops; }
    const safety = SAFETY.includes(item);
    say(res, `STILL WAITS for ${item} at ${where(left)}${safety ? ': a safety wait, never removed by this tool' : why ? `: ${why}` : ''}`);
    const call = safety || why ? '' : waitCall(stops, platform, 'remove', left[0]!, item, 0);
    if (call) res.next = [call, res.next].filter(Boolean).join('. ');
    return stops;
  } catch (err) { say(res, `whether a stop still waits for ${item} was not checked: ${(err as Error).message}. Look with ship_wait action look`); }
}
/** A lowered count does not lower the wait: names the stops of the planet that still wait for more, and the call that lowers the first. */
function higherWaits(res: Answer, stops: ShipSeen['stops'], item: string, count: number, from: string): void {
  const high = waitsFor(stops, item, (p) => p === from).filter((w) => w.count > count);
  if (!high.length) return;
  const call = waitCall(stops, res.platform!, 'set', high[0]!, item, count);
  say(res, `STILL WAITS for ${high.map((w) => `${w.count} ${item} at ${where([w])}`).join(', ')}, though the request is now ${count}: a lower count does not lower the wait. ${call ? 'next names the call that lowers it' : 'Look with ship_wait action look and lower it with action set'}`);
  if (call) res.next = [call, res.next].filter(Boolean).join('. ');
}

export const shipRequestTool = (run: typeof shipRequest = shipRequest, checks: Checks = CHECKS, wait: typeof shipWait = shipWait): Tool => ({
  name: 'ship_request',
  description:
    'Set a standing request of a space platform\'s hub, from the ground: whenever the platform stands over the planet "from" and its hub holds less than count, robots load a rocket in the silo there and it starts by itself. No cargo is carried by hand and no launch_rocket is needed. ' +
    'Set it once. Removing a request (count 0) or moving it also takes the waits for that item out of the stops of the planet it came from (the ship pauses for it): the answer\'s "waits" shows every stop as it reads then; report a removal only from that. Waits for magazines, thruster fluids and times are never taken out, and a lowered count does not lower a wait: the answer says STILL WAITS. It needs a silo with silo_auto on, a roboport with logistic robots beside it and the item in provider chests there; the answer names what is missing. ' +
    'A rocket takes a full ton (500 coal, 1000 iron-plate, or several requests from that planet together), also when less is missing, and the hub needs free slots for it; when the chests hold less it starts from smallest_load on. Empty item: only look at all requests.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['platform', 'item', 'count', 'from', 'smallest_load', 'move'],
    properties: {
      platform: { type: 'string', description: 'Name of the platform; empty for the only one.' },
      item: { type: 'string', description: 'e.g. coal; empty: only look.' },
      count: loose({ type: 'integer', description: 'How many the hub shall hold; 0 removes the request.' }),
      from: { type: 'string', description: 'The planet it comes from, e.g. vulcanus. Over any other planet the request rests.' },
      smallest_load: loose({ type: 'integer', description: 'A rocket starts with this many when the chests hold no full load. 0: the tool sets a third of a load, so that the last ones come too, and says so. A full load (500 coal): only full rockets, which saves rockets where the chests fill slowly.' }),
      move: zeroWhenMissing(loose({ type: 'boolean', description: 'true: move a request of this item that names another planet to "from". Without it such a call is refused, since the landing pad at the old planet may then take the item off the ship.' })),
    },
  },
  routine: { name: SHIP_REQUEST.name, version: SHIP_REQUEST.version },
  effect: 'global',
  deadlineSeconds: () => SHIP_REQUEST_SECONDS + 2 * LOOK_SECONDS + DROP_WAITS * (SHIP_WAIT_SECONDS + LOOK_SECONDS) + 10,
  async run(h, i) {
    const item = String(i.item ?? '').trim(), count = item ? requestCount(i.count) : 0, least = item ? requestCount(i.smallest_load ?? 0) : 0;
    if (count === null) return { ok: false, reason: '"count" must be a whole number, 0 to remove the request; nothing was changed' };
    if (least === null) return { ok: false, reason: '"smallest_load" must be a whole number, 0 lets the tool choose; nothing was changed' };
    try {
      const hands = powerHands(h) as unknown as ShipHands, from = String(i.from ?? '').trim().toLowerCase();
      const move = i.move === true || i.move === 'true', platform = String(i.platform ?? '').trim();
      // What was requested before the change decides which waits it may touch.
      let before: ShownRequest[] | undefined, stops: ShipSeen['stops'] | undefined, unread = '';
      if (item) {
        try {
          const l = await checks.look(hands, platform);
          if (l.interrupted) return { ok: false, interrupted: l.interrupted, reason: `${l.reason ?? l.interrupted}; nothing was changed` };
          if (!l.seen) throw new Error(l.reason ?? 'the hub window was not read');
          before = requestsOf(l.seen.ship).filter((r) => r.item === item.toLowerCase() && r.count > 0);
          stops = l.seen.stops;
        } catch (e) { unread = (e as Error).message; }
      }
      const res = await run(hands, { platform: platform || undefined, item, count, from, least, ...(move ? { move: true } : {}) }) as unknown as Answer;
      if (res.ok && res.platform && item) {
        const name = item.toLowerCase();
        if (!before) say(res, `the requests and waits before this change were not read (${unread}), so no wait was touched or checked. Look with ship_wait action look`);
        else {
          if (count === 0 || move) stops = await dropWaits(hands, res, name, before.map((r) => r.from), checks, wait, async () => !(await ordered(h)));
          if (count && stops && before.some((r) => r.count > count)) higherWaits(res, stops, name, count, from);
        }
      }
      await addWarnings(hands, res, checks, item && count ? { item: item.toLowerCase(), count, planet: () => from } : undefined);
      return res;
    } finally { changed(h); }
  },
});

/** true, false, or undefined to look; null for anything else. */
export function onOff(v: unknown): boolean | undefined | null {
  const s = String(v ?? '').trim().toLowerCase();
  return s === 'true' || s === 'on' ? true : s === 'false' || s === 'off' ? false : s === '' || s === 'look' ? undefined : null;
}
export const siloAutoTool = (run: typeof siloAuto = siloAuto): Tool => ({
  name: 'silo_auto',
  description:
    'Tick or untick "Automatic requests from space platforms" of your rocket-silo. On: the silo has logistic robots bring what a platform overhead requests (ship_request) and starts the rocket by itself when the load is in; by hand (launch_rocket) no cargo goes in then. Done from where you stand, on the map. Says what the silo is filling and whether a roboport or robots are missing.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'on'],
    properties: {
      x: { type: 'number', description: 'x of the silo.' }, y: { type: 'number', description: 'y of the silo.' },
      on: { type: 'string', enum: ['true', 'false', 'look'], description: '"look" changes nothing.' },
    },
  },
  routine: { name: SILO_AUTO.name, version: SILO_AUTO.version },
  effect: { at: 'xy' },
  deadlineSeconds: () => SILO_AUTO_SECONDS,
  async run(h, i) {
    const on = onOff(i.on);
    if (on === null) return { ok: false, reason: '"on" is "true", "false" or "look"; nothing was changed' };
    try {
      return await run(Object.assign(powerHands(h), { looks: h.looks }) as unknown as SiloHands, { at: { x: Number(i.x), y: Number(i.y) }, on }) as unknown as ToolResult;
    } finally { changed(h); }
  },
});
