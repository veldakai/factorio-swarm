// Robots short: the logistic robots of a network, as looks that are made anyway read them, are kept on the board (Board.robotsRead). No free
// robot, or a queue at the roboports, that lasts is one job for the team when it knows of parts, given out like a carry job (carry.ts).
// Pure but for noteRobots, which hands readings to the board; no look, no gesture and no model call of its own.
import type { Memory } from '../../rig/src/memory.ts';
import type { RobotView } from '../../rig/src/robots.ts';
import { nestTeam } from './losses-nests.ts';

const TICKS_PER_MIN = 3600;
/** The readings of a shortage lie at least this far apart, first to last. */
export const SPAN_TICKS = 3 * TICKS_PER_MIN;
/** A network with fewer robots than SMALL_NET is dry only after this long. */
export const SMALL_SPAN_TICKS = 10 * TICKS_PER_MIN;
export const SMALL_NET = 20;
/** Fewer waiting at the roboports are no queue. */
export const MIN_QUEUE = 10;
export const MIN_READINGS = 3;
/** No new job for a network this long after one failed (ms, board clock). */
export const REST_MS = 2 * 3600_000;
/** One job for a network in this time. */
export const JOB_EVERY_TICKS = 20 * TICKS_PER_MIN;
/** More of the robots free than this share, and there is no shortage. */
export const FREE_SHARE = 0.05;
/** Readings nearer than this to the one before are one reading: otherwise many looks would push out the old ones. */
const MERGE_TICKS = TICKS_PER_MIN / 2;
/** A reading older than this says nothing any more. */
const OLD_TICKS = 30 * TICKS_PER_MIN;
/** Readings kept with the number waiting, and as many without: the one kind never pushes out the other. Enough to span SMALL_SPAN_TICKS. */
const KEEP = 24;
/** A look made on the side is noted at most this often (wall ms). */
const PASSIVE_MS = 30_000;
/** As many again, but no more than this in one job. */
export const MOST_ROBOTS = 250;
const PARTS = ['logistic-robot', 'flying-robot-frame', 'advanced-circuit'];
/** advanced-circuit in one roboport. */
const PORT_CIRCUITS = 45;

type Spot = { x: number; y: number };
export type Queued = Spot & { waiting: number };
/** One network at one look. charging and waiting: of the roboports in sight; undefined where none was. */
export type NetReading = { id: number; free: number; all: number; charging?: number; waiting?: number; queue?: Queued[]; at?: Spot; /** The parts in the network's own stock. */ stock?: Record<string, number> };
export type Sample = { tick: number; free: number; all: number; charging?: number; waiting?: number };
export type NetBook = { samples: Sample[]; queue?: Queued[]; at?: Spot; posted?: number; task?: string; /** What the job asks for, and whether no robot was free when it was posted. */ kind?: 'robots' | 'ports'; dry?: boolean; /** The network's stock as last read. */ stock?: { tick: number; items: Record<string, number> }; /** The last reading that had the number waiting. */ queueRead?: { tick: number; queued: boolean } };
export type RobotBook = Record<string, NetBook>;
export type PartChest = Spot & { name: string; items: Record<string, number> };

const plenty = (s: Sample): boolean => s.free > FREE_SHARE * s.all;
const queued = (s: Sample): boolean => s.waiting! >= MIN_QUEUE && s.waiting! > s.charging!;

/** The network's stock while it still counts. */
export const stockOf = (net: NetBook, tick: number): Record<string, number> =>
  net.stock && net.stock.tick <= tick && tick - net.stock.tick <= OLD_TICKS ? net.stock.items : {};

/** The network had a queue, and that was last read too long ago to say it is gone. */
export const queueUnread = (net: NetBook, tick: number): boolean => !!net.queueRead?.queued && tick - net.queueRead.tick > OLD_TICKS;

/** How many robots, or roboports, the parts give: of each, what these chests hold or the network's stock shows, whichever is more. */
export function partsGive(kind: Shortage['kind'], chests: PartChest[], stock: Record<string, number> = {}): number {
  const n = (item: string) => Math.max(stock[item] ?? 0, chests.reduce((a, c) => a + (c.items[item] ?? 0), 0));
  return kind === 'ports' ? n('roboport') + Math.floor(n('advanced-circuit') / PORT_CIRCUITS)
    : n('logistic-robot') + Math.min(n('flying-robot-frame'), Math.floor(n('advanced-circuit') / 2));
}

/**
 * Adds a reading; those of a later tick than this one (a game loaded again) and old ones are dropped. One that says what the last one said,
 * within MERGE_TICKS of it, changes nothing, so the board is not written.
 */
export function addReading(book: RobotBook, r: NetReading, tick: number): NetBook {
  const net = book[r.id] ??= { samples: [] };
  const before = net.samples.at(-1);
  if (before && tick >= before.tick && tick - before.tick < MERGE_TICKS && r.free === before.free && r.all === before.all
    && (r.waiting === undefined || (r.waiting === before.waiting && (r.charging ?? 0) === before.charging))
    && (!r.stock || (net.stock && tick >= net.stock.tick && tick - net.stock.tick < MERGE_TICKS) || JSON.stringify(r.stock) === JSON.stringify(net.stock?.items))) return net;
  if (r.stock) net.stock = { tick, items: r.stock };
  if (net.posted !== undefined && net.posted > tick) delete net.posted;
  net.samples = net.samples.filter((s) => s.tick <= tick && tick - s.tick <= OLD_TICKS);
  const s: Sample = { tick, free: r.free, all: r.all, ...(r.waiting === undefined ? {} : { waiting: r.waiting, charging: r.charging ?? 0 }) };
  const last = net.samples.at(-1);
  if (last && tick - last.tick < MERGE_TICKS && !plenty(last) && !plenty(s)) net.samples[net.samples.length - 1] = { ...last, ...s, tick: last.tick, free: Math.min(last.free, s.free) };
  else net.samples.push(s);
  if (r.waiting !== undefined) net.queueRead = { tick, queued: queued(s) };
  const kept = new Set([true, false].flatMap((q) => net.samples.filter((x) => (x.waiting !== undefined) === q).slice(-KEEP)));
  net.samples = net.samples.filter((x) => kept.has(x));
  if (r.queue) net.queue = r.queue;
  if (r.at) net.at = r.at;
  return net;
}

/** The run of readings at the end that show it, when it is long enough: minutes it lasted. */
function lasting(samples: Sample[], shows: (s: Sample) => boolean, ends: (s: Sample) => boolean, least = SPAN_TICKS): number | undefined {
  const run = samples.slice(samples.findLastIndex(ends) + 1).filter(shows), span = run.length ? run.at(-1)!.tick - run[0]!.tick : 0;
  return run.length >= MIN_READINGS && span >= least ? Math.floor(span / TICKS_PER_MIN) : undefined;
}

export type Shortage = { kind: 'robots' | 'ports'; minutes: number; /** No robot free all that time. */ dry: boolean };
export function shortage(net: NetBook): Shortage | undefined {
  const small = (net.samples.at(-1)?.all ?? 0) < SMALL_NET;
  const dry = lasting(net.samples, (s) => s.all > 0 && s.free === 0, plenty, small ? SMALL_SPAN_TICKS : SPAN_TICKS);
  const seen = net.samples.filter((s) => s.waiting !== undefined), queue = lasting(seen, queued, (s) => !queued(s));
  if (dry === undefined && queue === undefined) return undefined;
  const ports = !!seen.length && queued(seen.at(-1)!);
  return { kind: ports ? 'ports' : 'robots', minutes: Math.max(dry ?? 0, queue ?? 0), dry: dry !== undefined };
}

/** Why the job on the board is over, by the latest reading; undefined while it is not. */
export function cured(net: NetBook): string | undefined {
  const last = net.samples.at(-1);
  if (!last) return undefined;
  if (net.kind === 'ports' && last.waiting !== undefined && !queued(last)) return `the queue at the roboports is gone (${last.waiting} wait, ${last.charging} charge)`;
  return plenty(last) && (net.kind === 'robots' || net.dry) ? `${last.free} of ${last.all} logistic robots are free` : undefined;
}

const where = (p: Spot) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
/** "51 logistic-robot at 3, 4" for the two fullest chests of each part. */
function parts(chests: PartChest[]): string {
  return PARTS.flatMap((item) => chests.filter((c) => (c.items[item] ?? 0) > 0).sort((a, b) => b.items[item]! - a.items[item]!).slice(0, 2)
    .map((c) => `${c.items[item]} ${item} in the ${c.name} at ${where(c)}`)).join(', ');
}

/** The words of the job on the board. give: partsGive, at least 1. */
export function jobGoal(id: string, net: NetBook, s: Shortage, chests: PartChest[], give: number): string {
  const last = net.samples.at(-1)!, head = `Robots short in network ${id}${net.at ? ` at [gps=${where(net.at).replace(' ', '')}]` : ''}`;
  if (s.kind === 'ports') {
    const seen = net.samples.findLast((x) => x.waiting !== undefined)!;
    const ports = (net.queue ?? []).map((q) => `${where(q)} (${q.waiting} wait)`).join('; ');
    return `${head}: robots queue for charging for ${s.minutes} min, ${seen.waiting} wait and ${seen.charging} charge. Add at most ${Math.min(give, Math.max(1, net.queue?.length ?? 0))} roboport(s) beside those with the longest queue${ports ? `: ${ports}` : ' (look_robots names them)'}, inside the network and with power.`;
  }
  const held = parts(chests);
  return `${head}: no free logistic robot for ${s.minutes} min (${last.free} of ${last.all}). Add ${Math.min(last.all, MOST_ROBOTS, give)} logistic robots: take or craft logistic-robot (1 flying-robot-frame and 2 advanced-circuit each), then insert_into a roboport of this network.${held ? ` Known to lie in chests: ${held}.` : ''}`;
}

/** What one read of the networks (rig/src/robots.ts) says of each with logistic robots. */
export function readingsOf(v: RobotView): NetReading[] {
  return v.networks.filter((n) => n.logistic.all > 0).map((n) => {
    const ports = v.ports.filter((p) => p.network === n.id), seen = ports.filter((p) => p.waiting !== undefined);
    const sum = (k: 'waiting' | 'charging') => seen.reduce((a, p) => a + (p[k] ?? 0), 0);
    return {
      id: n.id, free: n.logistic.free, all: n.logistic.all, ...(ports[0] ? { at: ports[0].position } : {}),
      stock: Object.fromEntries(n.items.filter((i) => PARTS.includes(i.name) || i.name === 'roboport').map((i) => [i.name, i.count])),
      ...(seen.length ? { waiting: sum('waiting'), charging: sum('charging'), queue: seen.filter((p) => p.waiting! > 0).sort((a, b) => b.waiting! - a.waiting!).slice(0, 3).map((p) => ({ ...p.position, waiting: p.waiting! })) } : {}),
    };
  });
}
export const chestsOf = (v: RobotView): PartChest[] => v.chests.flatMap((c) => (c.items?.some((i) => PARTS.includes(i.name) || i.name === 'roboport')
  ? [{ name: c.name, x: c.position.x, y: c.position.y, items: Object.fromEntries(c.items.map((i) => [i.name, i.count])) }] : []));

const noted = new WeakMap<Memory, number>();
/**
 * Keeps readings on the team's board and returns a line for each network that is short now. passive: a look made for something else, noted at
 * most every PASSIVE_MS. It never fails the look it rides on.
 */
export async function noteRobots(memory: Memory | undefined, readings: NetReading[], tick: () => Promise<number>, o: { chests?: PartChest[]; passive?: boolean; now?: number } = {}): Promise<string[]> {
  const team = memory && nestTeam(memory), now = o.now ?? Date.now();
  if (!team?.board.robotsRead || !readings.length || (o.passive && now - (noted.get(memory!) ?? -Infinity) < PASSIVE_MS)) return [];
  noted.set(memory!, now);
  try {
    return await team.board.robotsRead(team.agent, readings, await tick(), o.chests);
  } catch { return []; } // the board or the tick could not be had: a later look notes it
}
