// The tools for rockets that load and start by themselves: ship_request, a standing request of a platform's hub
// (rig/src/routines/ship-request.ts), and silo_auto, the box of a rocket silo that takes such requests (rig/src/routines/silo-auto.ts).
import { SHIP_REQUEST, SHIP_REQUEST_SECONDS, shipRequest, type ShipHands } from '../../rig/src/routines/ship-request.ts';
import { SILO_AUTO, SILO_AUTO_SECONDS, siloAuto, type SiloHands } from '../../rig/src/routines/silo-auto.ts';
import { loose, zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';
import { requestCount } from './pad-tool.ts';
import { addWarnings, CHECKS, LOOK_SECONDS, type Checks } from './ship-wait-tool.ts';

const changed = (h: { looks: { changed(k: string): void } }): void => { for (const k of ['map', 'at', 'inventory']) h.looks.changed(k); };

export const shipRequestTool = (run: typeof shipRequest = shipRequest, checks: Checks = CHECKS): Tool => ({
  name: 'ship_request',
  description:
    'Set a standing request of a space platform\'s hub, from the ground: whenever the platform stands over the planet "from" and its hub holds less than count, robots load a rocket in the silo there and it starts by itself. No cargo is carried by hand and no launch_rocket is needed. ' +
    'Set it once. It needs a silo with silo_auto on, a roboport with logistic robots beside it and the item in provider chests there; the answer names what is missing. ' +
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
  deadlineSeconds: () => SHIP_REQUEST_SECONDS + LOOK_SECONDS + 10,
  async run(h, i) {
    const item = String(i.item ?? '').trim(), count = item ? requestCount(i.count) : 0, least = item ? requestCount(i.smallest_load ?? 0) : 0;
    if (count === null) return { ok: false, reason: '"count" must be a whole number, 0 to remove the request; nothing was changed' };
    if (least === null) return { ok: false, reason: '"smallest_load" must be a whole number, 0 lets the tool choose; nothing was changed' };
    try {
      const hands = powerHands(h) as unknown as ShipHands, from = String(i.from ?? '').trim().toLowerCase();
      const res = await run(hands, { platform: String(i.platform ?? '').trim() || undefined, item, count, from, least, ...(i.move === true || i.move === 'true' ? { move: true } : {}) }) as unknown as ToolResult & { platform?: string };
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
