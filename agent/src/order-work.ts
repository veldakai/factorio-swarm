// What an agent has already done on an order of the lead, kept on the board (Plan.worked), so that an order offered to it again says so.
// A call often lands while the task is another order's: it is then matched to this one by the places or the tool the order names. This only
// words a hint: nothing here closes or hides an order.
// No imports: board.ts imports this file, and order-pace.ts (ofShip) would close a cycle.

export type Worked = { at: number; tool: string; args: string; /** platform_go: the platform it planned. */ platform?: string };
export type ShipPlan = { at: number; plan: string };
type Input = Record<string, unknown>;
type Order = { id: string; by: string; text: string; at: number; worked?: Record<string, Worked[]> };

export const MAX_WORKED = 3;
/** An order about a ship: a rough word test, which only words a hint. */
const OF_SHIP = /\b(?:ship|platform|platform_go|fly)\b/i;
/** A call this near a place the order names belongs to it. */
const NEAR_TILES = 3;
const NO_ACT = /^(board_|look_|area_status$|walk_|(drive_to|open_map|close_map|open_entity|read_opened|close_gui|glance|gap_report|finish_task|wait_until|chat)$)/;
/** What argsOf ends on for a platform_go that sent nothing off. */
const STAYED = /(hold: not sent off|not started)$/;

const stopsOf = (i: Input): { planet: string; wait_seconds?: number }[] => {
  let v: unknown = i.stops;
  try { if (typeof v === 'string') v = JSON.parse(v); } catch { return []; }
  return (Array.isArray(v) ? v : []).filter((s): s is { planet: string; wait_seconds?: number } => typeof s?.planet === 'string');
};
const spotsOf = (i: Input): { x: number; y: number }[] => [i, i.position, i.from, i.to, ...(Array.isArray(i.entities) ? i.entities : [])]
  .flatMap((v) => { const p = v as { x?: unknown; y?: unknown } | null | undefined; return typeof p?.x === 'number' && typeof p.y === 'number' ? [{ x: p.x, y: p.y }] : []; });

/** Whether this call, answered ok, acted at all: no look, no dry run, nothing left to do, not a build of nothing. */
export function acted(tool: string, i: Input, r: { next?: unknown; placed?: unknown; already_there?: unknown }): boolean {
  if (NO_ACT.test(tool) || String(i.dry_run) === 'true' || r.next) return false;
  if (tool === 'platform_go' && !stopsOf(i).length && String(i.start) !== 'true') return false; // no stops with start true unpauses
  return !(typeof r.placed === 'object' && r.placed !== null && !Object.keys(r.placed).length && !r.already_there);
}

/** Whether the order's text speaks of this call. */
export function speaksOf(text: string, tool: string, i: Input): boolean {
  const named = new RegExp(`\\b${tool}\\b`).test(text);
  if (tool === 'platform_go') {
    const planets = (names: string[]): string => [...new Set(names.filter((n) => n !== 'nauvis'))].sort().join();
    const inText = text.toLowerCase().match(/\b(vulcanus|fulgora|gleba|aquilo)\b/g) ?? [];
    return (named || OF_SHIP.test(text)) && planets(inText) === planets(stopsOf(i).map((s) => s.planet));
  }
  const places = [...text.matchAll(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) })), spots = spotsOf(i);
  if (places.length && spots.length) return spots.some((s) => places.some((p) => Math.hypot(s.x - p.x, s.y - p.y) <= NEAR_TILES));
  return named;
}

/** The main arguments of a call, short. */
export function argsOf(tool: string, i: Input): string {
  const stops = stopsOf(i).map((s) => (s.wait_seconds ? `${s.planet} ${s.wait_seconds} s` : s.planet));
  const spot = spotsOf(i)[0], first = Array.isArray(i.entities) ? (i.entities[0] as { name?: unknown } | undefined)?.name : undefined;
  const words = tool === 'platform_go' ? [i.platform, ...stops]
    : [first, ...['name', 'item', 'recipe', 'target', 'platform'].map((k) => i[k]), spot && `${spot.x},${spot.y}`];
  const said = words.filter((w) => typeof w === 'string' && w).join(', ').slice(0, 50);
  if (tool !== 'platform_go' || !stops.length) return said;
  const stayed = String(i.hold) === 'true' ? 'hold: not sent off' : String(i.start) === 'false' ? 'not started' : '';
  return stayed ? `${said}, ${stayed}` : said;
}

/**
 * The calls of an agent on an order with this one added: a repeat takes the place of the one before, the last MAX_WORKED stay. The
 * latest platform_go, and the latest that sent the ship off, stay before any other call.
 */
export function withCall(list: Worked[], w: Worked): Worked[] {
  const all = [...list.filter((x) => x.tool !== w.tool || x.args !== w.args), w];
  const flights = all.filter((x) => x.tool === 'platform_go');
  const kept = new Set([flights.at(-1), flights.findLast((x) => !STAYED.test(x.args))].filter((x) => x !== undefined));
  const rest = new Set(all.filter((x) => !kept.has(x)).slice(kept.size - MAX_WORKED));
  return all.filter((x) => kept.has(x) || rest.has(x));
}

const clock = (ms: number): string => new Date(ms).toISOString().slice(11, 16);

/** The line for a task text; undefined when the agent never worked on the order. open: the open orders, this one among them or not. */
export function workedLine(order: Order, agent: string, open: Order[], ships: Record<string, ShipPlan>): string | undefined {
  const calls = order.worked?.[agent];
  if (!calls?.length) return undefined;
  let ship = '';
  const platforms = [...new Set([...Object.keys(ships), ...calls.flatMap((c) => c.platform ?? [])])];
  const platform = calls.findLast((c) => c.platform)?.platform ?? platforms.find((n) => order.text.includes(n));
  if (platform) {
    const plan = ships[platform], flight = calls.findLast((c) => c.tool === 'platform_go') ?? calls.at(-1)!;
    const newer = open.filter((o) => o.at >= order.at && Number(o.id.slice(1)) > Number(order.id.slice(1))
      && (o.text.includes(platform) || (/\bplatform_go\b/.test(o.text) && !platforms.some((n) => o.text.includes(n))))).at(-1);
    if (plan && plan.at > flight.at) ship += ` Newer ${platform} plan ${clock(plan.at)}: ${plan.plan}.`;
    if (newer) ship += ` Newer open order for that ship: ${newer.id}.`;
  }
  // A player's order is never advised closed.
  const advice = order.by === 'human:lead' ? 'First check: close it only if every part is done; a standing order stays open.' : 'First check what is done and do only what is missing.';
  return `Done on this order before (UTC, ok): ${calls.map((c) => `${c.tool} (${c.args}) ${clock(c.at)}`).join('; ')}.${ship} ${advice}`;
}
