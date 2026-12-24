// The gather routine as every caller runs it (the gather tool, the filler's gather job, refuel_round): nothing near a known
// nest or worm is taken, nothing in the area of a living demolisher, and every walk is led round both, a short one too.
import { gather, GATHER, type GatherHands, type GatherOptions, type GatherResult } from '../../rig/src/routines/gather.ts';
import { areaDangers, demolisherAreas, inAreas, type Areas } from '../../rig/src/demolishers.ts';
import type { Bridge } from '../../rig/src/bridge.ts';
import { noteWorms } from '../../rig/src/refuge.ts';
import { planRoute, type Danger } from '../../rig/src/safe-route.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { runningSignal } from '../../rig/src/cancel.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { gatherHands } from './hands-guard.ts';
import { goClear, knownNests, whyOff } from './losses-nests.ts';
import { recallNests } from './threats-tool.ts';
import type { Hands } from './tools.ts';

/** Kept from the edge of a demolisher's area. */
export const AREA_MARGIN = 10;
const LEG_MS = 15_000;

/** Why a source is left out because of the demolisher areas, from where the body stands. Asked for every rock on the screen: the ways are remembered by 8 tiles. */
export function offAreas(areas: Areas): (to: Pos, from: Pos) => string | undefined {
  const circles = areaDangers(areas, AREA_MARGIN), ways = new Map<string, boolean>(), cell = (p: Pos) => `${Math.floor(p.x / 8)},${Math.floor(p.y / 8)}`;
  return (to, from) => {
    if (inAreas(areas, to, AREA_MARGIN)) return `it lies ${inAreas(areas, to) ? 'in' : `within ${AREA_MARGIN} tiles of`} the area of a living demolisher (red on the map)`;
    if (inAreas(areas, from)) return undefined; // it stands in one: any way out is good
    const key = `${cell(from)}>${cell(to)}`;
    if (!ways.has(key)) ways.set(key, planRoute(from, to, circles, 0).kind === 'blocked');
    return ways.get(key) ? 'every way there leads through the area of a living demolisher (red on the map)' : undefined;
  };
}

/** Walks to a place round the areas, way point by way point. */
export const roundAreas = (walkTo: GatherHands['walkTo'], where: () => Promise<Pos>, circles: Danger[]): GatherHands['walkTo'] => async (to, tolerance, ms) => {
  const end = Date.now() + (ms ?? 60_000), r = planRoute(await where(), to, circles, 0);
  for (const q of r.kind === 'round' ? r.points.slice(0, -1) : []) {
    const w = await walkTo(q, 3, Math.max(1000, Math.min(LEG_MS, end - Date.now())));
    // a way point in lava is skipped, but not when the way from here leads through an area
    if (!w.ok && (w.interrupted || Date.now() >= end || planRoute(await where(), to, circles, 0).kind === 'blocked')) return w;
  }
  return walkTo(to, tolerance, Math.max(1000, end - Date.now()));
};

export async function gatherClear(h: Hands, o: Omit<GatherOptions, 'avoid' | 'keepsOff'>): Promise<GatherResult> {
  const looks = (h as Partial<Hands>).looks as { p?: { bridge?: Bridge; name?: string }; memory?: Memory } | undefined;
  recallNests(looks);
  const bridge = looks?.p?.bridge;
  const nests = knownNests(looks?.memory, bridge ? noteWorms(bridge, []) : []);
  const hands = gatherHands(h);
  let areas: Areas | undefined;
  try { areas = bridge && looks?.p?.name ? await demolisherAreas(bridge, looks.p.name) : undefined; } catch (e) {
    return { ok: false, reason: `not started: the areas of demolishers could not be read (${(e as Error).message.slice(0, 120)})`, resource: o.resource, gathered: 0, seconds: 0, tiles: 0, routine: GATHER.name, version: GATHER.version };
  }
  const off = areas?.chunks.size ? offAreas(areas) : undefined;
  if (!nests.length && !off) return gather(hands, o);
  const where = async () => (await hands.self()).position;
  const plain: GatherHands['walkTo'] = (...a) => hands.walkTo(...a), walk = off ? roundAreas(plain, where, areaDangers(areas!, AREA_MARGIN)) : plain;
  const walkTo: typeof hands.walkTo = async (to, tolerance, ms) => {
    const why = nests.length ? await goClear(h, await where(), to, nests, o.signal ?? runningSignal()) : undefined;
    return why ? { ok: false, reason: why } as Awaited<ReturnType<typeof hands.walkTo>> : walk(to, tolerance, ms);
  };
  // named one by one: the hands are a class instance behind a proxy, and { ...hands } would lose every method
  const led: GatherHands = {
    self: (...a) => hands.self(...a), mine: (...a) => hands.mine(...a), nearby: (...a) => hands.nearby(...a), call: (...a) => hands.call(...a),
    releaseAll: () => hands.releaseAll(), looks: hands.looks, walkTo,
  };
  const keepsOff = off ? (nests.length ? 'the nests and the demolisher areas' : 'the demolisher areas') : undefined;
  return gather(led, { ...o, avoid: (to, from) => (nests.length ? whyOff(to, from, nests) : undefined) ?? off?.(to, from), ...(keepsOff ? { keepsOff } : {}) });
}
