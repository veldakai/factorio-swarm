// The look_robots tool: the robot networks, read with the map open (rig/src/robots.ts).
import { MAX_CHESTS, MAX_PORTS, fewRobotsText, readMakers, readRobots, shortOfRobots, type Chest, type RobotView } from '../../rig/src/robots.ts';
import type { Bridge } from '../../rig/src/bridge.ts';
import { zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { chestsOf, noteRobots, readingsOf } from './robot-duty.ts';
import { noteStore } from './store.ts';

const at = (p: { x: number; y: number }) => `${p.x}, ${p.y}`;
const counts = (l: { name: string; count: number }[], max = 15) => {
  const all = [...l].sort((a, b) => b.count - a.count);
  return { ...Object.fromEntries(all.slice(0, max).map((i) => [i.name, i.count])), ...(all.length > max ? { more_kinds: all.length - max } : {}) };
};

/** Requester chests that do not take from buffer chests; those where the tick would send an item round are to stay so. */
function noTick(l: Chest[]): { no_tick?: string } {
  const off = l.filter((c) => !c.circle), round = l.filter((c) => c.circle);
  const say = [
    off.length ? `${off.length} requester chests do not take from buffer chests, where the mall cells keep what they make (first at ${at(off[0]!.position)}): chest_request with radius sets the tick on all of them round a place` : '',
    round.length ? `${round.length} stay without that tick on purpose, robots would carry an item round (first at ${at(round[0]!.position)}: ${round[0]!.circle})` : '',
  ].filter(Boolean);
  return say.length ? { no_tick: say.join('; ') } : {};
}

export function robotsOut(v: RobotView): ToolResult {
  const more = v.ports.length - MAX_PORTS; // the model reads so many; the store is noted with all
  if (more > 0) v = { ...v, ports: v.ports.slice(0, MAX_PORTS), omitted: { ...v.omitted, ports: v.omitted.ports + more } };
  if (!v.ports.length && !v.chests.length) return { ok: true, note: 'no roboport and no logistic chest of yours on the map' };
  return {
    ok: true,
    networks: v.networks.map((n) => ({ id: n.id, construction_free_of: `${n.construction.free} of ${n.construction.all}`, logistic_free_of: `${n.logistic.free} of ${n.logistic.all}`, items: counts(n.items) })),
    roboports: v.ports.map((p) => ({
      at: at(p.position), ...(p.name === 'roboport' ? {} : { name: p.name }), construction_square: p.construction * 2, logistic_square: p.logistic * 2,
      ...(p.network === undefined ? {} : { network: p.network }), ...(p.on === false ? { off: 'no power or not working' } : {}),
      ...(p.robots ? { inside: p.robots, charging: p.charging, waiting_to_charge: p.waiting, repair_packs: p.repair_packs } : { not_in_sight: true }),
    })),
    chests: v.chests.map((c) => ({
      name: c.name, at: at(c.position), ...(c.network === undefined ? { network: 'none' } : { network: c.network }),
      ...(c.items ? { holds: counts(c.items, 8) } : { not_in_sight: true }),
      ...(c.requests ? { requests: Object.fromEntries(c.requests.map((r) => [r.name, r.count])) } : {}),
      ...(c.filter ? { filter: c.filter } : {}), ...(c.from_buffers === undefined ? {} : { from_buffers: c.from_buffers }),
    })),
    ...noTick(v.chests.filter((c) => c.from_buffers === false && c.requests?.length)),
    ...(v.omitted.ports || v.omitted.chests ? { omitted: v.omitted } : {}),
  };
}

/** What look_robots answers without full: the totals of each network, where its roboports stand with their construction squares, which ail or are out of sight, and the chests counted by name. */
export function robotsSummary(v: RobotView): ToolResult {
  if (!v.ports.length && !v.chests.length) return robotsOut(v);
  const full = robotsOut(v) as unknown as { networks?: unknown; no_tick?: string };
  const net = (n: number | undefined) => (n === undefined ? 'none' : String(n));
  const ports: Record<string, string[]> = {}, chests: Record<string, Record<string, number>> = {};
  for (const p of v.ports) {
    const ails = [p.robots ? '' : 'not in sight', p.on === false ? 'off' : '', p.waiting ? `${p.waiting} wait to charge` : ''].filter(Boolean);
    (ports[net(p.network)] ??= []).push(`${at(p.position)}${p.name === 'roboport' ? '' : ` ${p.name}`} square ${p.construction * 2}${ails.length ? ` (${ails.join(', ')})` : ''}`);
  }
  for (const c of v.chests) { const n = (chests[net(c.network)] ??= {}); n[c.name] = (n[c.name] ?? 0) + 1; }
  const omitted = v.omitted.ports || v.omitted.chests || v.ports.length > MAX_PORTS;
  return {
    ok: true,
    networks: full.networks,
    roboports_by_network: Object.fromEntries(Object.entries(ports).map(([k, l]) => [k, `${l.length}: ${l.slice(0, MAX_PORTS).join('; ')}`])),
    chests_by_network: chests,
    ...(v.omitted.chests ? { chests_partial: `chests_by_network counts only the ${v.chests.length} chests read; ${v.omitted.chests} more are not counted` } : {}),
    ...(full.no_tick ? { no_tick: full.no_tick } : {}),
    ...(omitted ? { omitted: v.omitted } : {}),
    more: 'look_robots with full true lists each roboport (logistic square, robots inside, repair packs) and each chest (contents, requests, filter)',
  } as ToolResult;
}

export const robotsTool = (read: typeof readRobots = (b, name) => readRobots(b, name, MAX_CHESTS), makers: typeof readMakers = readMakers): Tool => ({
  name: 'look_robots',
  description:
    'Open the map and read your robot networks: each roboport with its construction and logistic square, the robots free in each network and what its chests hold, and every logistic chest with its requests or filter. ' +
    'Robots inside, charging and repair packs show only where the place is in sight. Use it before building roboports or waiting for robots. ' +
    'It answers a summary: each network\'s free robots and items, where its roboports stand with their construction squares (not in sight: off and charging unknown) and how many chests of each kind; full true lists every roboport and chest.',
  input_schema: { type: 'object', additionalProperties: false, required: ['full'], properties: { full: zeroWhenMissing({ type: 'boolean', description: 'true: every roboport and chest.' }) } },
  async run(h, i): Promise<ToolResult> {
    const eyes = (h.looks as unknown as { p: { bridge: Bridge; name: string } }).p;
    const o = await h.openMap();
    if (!o.ok) return o;
    try {
      const v = await read(eyes.bridge, eyes.name), seen = (i.full === true || String(i.full) === 'true' ? robotsOut : robotsSummary)(v), memory = (h.looks as { memory?: Memory }).memory;
      if (memory) await h.self().then((s) => noteStore(memory, v, s.tick), () => {}); // what waits for an item reads it from here
      const short = await noteRobots(memory, readingsOf(v), async () => (await h.self()).tick, { chests: chestsOf(v) });
      const out = short.length ? { robot_shortage: short.join('. '), ...seen } as ToolResult : seen;
      if (!shortOfRobots(v)) return out;
      const few = await makers(eyes.bridge, eyes.name).then((r) => fewRobotsText(v, r), (e: Error) => `construction robots are few; what makes them could not be read: ${e.message.slice(0, 100)}`);
      return few ? { few_robots: few, ...out } as ToolResult : out;
    } finally {
      await h.closeMap();
    }
  },
});
