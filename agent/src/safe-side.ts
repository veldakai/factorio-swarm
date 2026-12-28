// Work at a gun turret of a block is done from the side away from where attacks came, and the body keeps magazines for its own gun.
// Only what this agent saw is used: enemies and alarms of its own screen reads, nests it looked up on the map, what stands round it.
import type { Memory } from '../../rig/src/memory.ts';
import { standsOn } from './stand-on.ts';
import { MAGAZINES } from '../../rig/src/routines/arm.ts';
import type { Combat } from '../../rig/src/combat.ts';
import { query, type Pos } from '../../rig/src/senses.ts';
import { ENEMY_CLOSE } from '../../rig/src/player.ts';
import type { Looks } from '../../rig/src/looks.ts';
import type { Hands, Tool, ToolResult } from './tools.ts';

/** A turret belongs to a block with this many turrets (itself counted) within this many tiles. */
export const BLOCK_TURRETS = 3, BLOCK_TILES = 12;
/** Magazines the body keeps in gun and bag when it works at a block. */
export const OWN_MAGAZINES = 20;
/** A seen enemy or alarm is forgotten this long after it was last seen (wall time, so also after a restart). */
export const SIDE_MS = 40 * 60_000;
// A click from a stand place is safe within CLICK_X / CLICK_Y tiles (the screen) and REACH_STAND.
const CLICK_X = 11, CLICK_Y = 5;
/** This many enemies moving in one screen read are an attack; fewer are strays. */
export const GROUP = 3;
const LOT_TILES = 8;
// Attack readings within this of the newest one are weighed together: a fight on two sides.
const TOGETHER_MS = 60_000;
// Attacks from two opposite sides within this: the body stays on a side that is not the latest group's, and goes round.
export const BOTH_SIDES_MS = 5 * 60_000;
const VISITS = 'turret_visits';
// The distance within which insert_into walks to no further turret (TURRET_CLEAR_TILES in rig/src/player.ts).
const CLEAR_TILES = 40;
const SWEEPS = 4;
const KIND = 'attack_from', KEPT = 30, SIGHT_TILES = 100, NEAR = 4, REACH_STAND = 8.5, WALK_MAX = 250;
const BASE = ['assembling-machine', 'furnace', 'mining-drill', 'lab', 'boiler', 'generator'];

/** A place where enemies or an alarm were seen; n is how many. */
type Seen = Pos & { at: number; n: number };
/** attacks: groups and alarms. strays: fewer enemies than a group. */
type Side = { attacks: Seen[]; strays: Seen[] };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (from: Pos, to: Pos): Pos => { const d = dist(from, to) || 1; return { x: (to.x - from.x) / d, y: (to.y - from.y) / d }; };
const mean = (p: Pos[]): Pos => ({ x: p.reduce((n, q) => n + q.x, 0) / p.length, y: p.reduce((n, q) => n + q.y, 0) / p.length });

/** Keeps where this agent's own read showed enemies that move and damage alarms (to 4 tiles, the last KEPT of each kind, with when last seen). */
export function noteAttackSide(memory: Memory | undefined, c: Pick<Combat, 'tick' | 'enemies' | 'alerts'>): void {
  if (!memory) return;
  const now = { tick: c.tick, wall: Date.now() };
  const moving = (c.enemies ?? []).filter((e) => e.kind !== 'turret' && e.kind !== 'unit-spawner');
  const alarms = (c.alerts ?? []).filter((a) => a.type !== 'turret_fire');
  if (!moving.length && !alarms.length) return;
  let { attacks, strays } = memory.recall<Side>(KIND, 'me', now)?.value ?? { attacks: [], strays: [] };
  const add = (list: Seen[], p: Pos, n: number): Seen[] => {
    const at = { x: Math.round(p.x / 4) * 4, y: Math.round(p.y / 4) * 4 };
    const same = list.find((q) => q.x === at.x && q.y === at.y);
    return [...list.filter((q) => q !== same && now.wall - q.at <= SIDE_MS), { ...at, at: now.wall, n: n + (same?.at === now.wall ? same.n : 0) }].slice(-KEPT);
  };
  const group = moving.reduce((n, e) => n + e.count, 0) >= GROUP;
  // where the lots of them are, kinds together: two opposite ones stay two, and one stray beside a lot is a stray
  const lots: (Pos & { count: number })[] = [];
  for (const g of moving.flatMap((e) => e.groups ?? [{ ...(e.mean ?? e.nearest), count: e.count }])) {
    const lot = lots.find((l) => dist(l, g) <= LOT_TILES);
    if (!lot) { lots.push({ x: g.x, y: g.y, count: g.count }); continue; }
    lot.count += g.count;
    lot.x += (g.x - lot.x) * g.count / lot.count; lot.y += (g.y - lot.y) * g.count / lot.count;
  }
  const big = lots.some((l) => l.count >= GROUP);
  for (const l of lots) {
    if (group && (!big || l.count >= GROUP)) attacks = add(attacks, l, l.count);
    else strays = add(strays, l, l.count);
  }
  for (const a of alarms) attacks = add(attacks, a, 1);
  memory.remember(KIND, 'me', { attacks, strays }, now);
}

/** Whether a reading at p says anything about this block. */
const tells = (block: Pos, p: Pos) => dist(p, block) > NEAR && dist(p, block) <= SIGHT_TILES;

/** The direction from the block to the points, each counting by its number; undefined when there are none or they surround it. */
function towards(block: Pos, points: Seen[]): Pos | undefined {
  let x = 0, y = 0, all = 0;
  for (const p of points) {
    const u = unit(block, p);
    x += p.n * u.x; y += p.n * u.y; all += p.n;
  }
  return !all || Math.hypot(x, y) < 0.3 * all ? undefined : unit({ x: 0, y: 0 }, { x, y });
}

/** The direction from the block to the side to stand on: away from the latest attack, else from the strays, the nest, else to the base. */
async function safeDirection(h: Hands, block: Pos): Promise<Pos | undefined> {
  const from = enemySide(h.looks.memory, block, h.looks.memory.recall<{ nests?: Pos[] }>('threats', 'me', { tick: 0, wall: Date.now() })?.value.nests ?? []);
  if (from === 'all round') return undefined; // no side is safer
  if (from) return { x: -from.x, y: -from.y };
  const base = await h.nearby(40, { center: block, types: BASE, resources: false, limit: 200 });
  return base.length && dist(mean(base.map((e) => e.position)), block) > 1 ? unit(block, mean(base.map((e) => e.position))) : undefined;
}

/** The direction (length 1) the enemy is in from a place: where attacks were seen, else strays, else the nearest of the nests. Attacked from opposite sides alike: all round. */
export function enemySide(memory: Memory, block: Pos, nests: Pos[], wall = Date.now()): Pos | 'all round' | undefined {
  const now = { tick: 0, wall };
  const side = memory.recall<Side>(KIND, 'me', now)?.value;
  const nest = [...nests].sort((a, b) => dist(a, block) - dist(b, block))[0];
  const known = (list: Seen[] = []) => list.filter((p) => now.wall - p.at <= SIDE_MS && tells(block, p));
  const attacks = known(side?.attacks);
  const newest = Math.max(...attacks.map((p) => p.at));
  const seen = attacks.length ? towards(block, attacks.filter((p) => newest - p.at <= TOGETHER_MS)) : towards(block, known(side?.strays));
  if (attacks.length && !seen) return 'all round';
  return seen ?? (nest && unit(block, nest));
}

/** Toward the latest group, while another attack from the opposite side is fresh too; else undefined. */
function betweenTwo(h: Hands, block: Pos): Pos | undefined {
  const now = Date.now();
  const known = (h.looks.memory.recall<Side>(KIND, 'me', { tick: 0, wall: now })?.value.attacks ?? []).filter((p) => now - p.at <= BOTH_SIDES_MS && tells(block, p));
  const newest = Math.max(...known.map((p) => p.at));
  const latest = towards(block, known.filter((p) => p.at === newest));
  const against = latest && known.some((p) => { const u = unit(block, p); return u.x * latest.x + u.y * latest.y < -0.5; });
  return against ? latest : undefined;
}

/** Walks to the far side of a block round one end of it, never between its turrets. */
async function walkRound(h: Hands, turrets: Pos[], away: Pos, to: Pos): Promise<boolean> {
  const depth = (p: Pos) => p.x * away.x + p.y * away.y, across = (p: Pos) => p.y * away.x - p.x * away.y;
  const at = (a: number, d: number): Pos => ({ x: away.x * d - away.y * a, y: away.y * d + away.x * a });
  const me = (await h.self()).position;
  const lo = Math.min(...turrets.map(across)) - 4, hi = Math.max(...turrets.map(across)) + 4;
  if (depth(me) < Math.min(...turrets.map(depth)) && depth(to) > Math.max(...turrets.map(depth))) {
    const end = Math.abs(across(me) - lo) <= Math.abs(across(me) - hi) ? lo : hi;
    for (const d of [depth(me), depth(to)]) if (!(await h.walkTo(at(end, d), 1)).ok) return false;
  }
  return (await h.walkTo(to, 1)).ok;
}

export type Block = { anchor: Pos; turrets: Pos[] };
/** The block the work at p is in: the turret nearest p (or p itself, a turret being placed) with those around it. */
export async function blockAt(h: Hands, p: Pos, opts: { placing?: boolean; ghosts?: boolean } = {}): Promise<Block | undefined> {
  const read = async (o: { names?: string[]; types?: string[] }) => h.nearby(2 * BLOCK_TILES, { center: p, resources: false, limit: 100, ...o });
  const turrets: Pos[] = (await read({ names: ['gun-turret'] })).map((e) => e.position);
  if (opts.ghosts) turrets.push(...(await read({ types: ['entity-ghost'] })).filter((e) => e.ghost === 'gun-turret').map((e) => e.position));
  if (opts.placing && !turrets.some((t) => dist(t, p) < 1)) turrets.push(p);
  const anchor = [...turrets].sort((a, b) => dist(a, p) - dist(b, p))[0];
  if (!anchor || dist(anchor, p) > BLOCK_TILES) return undefined;
  const block = turrets.filter((t) => dist(t, anchor) <= BLOCK_TILES);
  return block.length >= BLOCK_TURRETS ? { anchor, turrets: block } : undefined;
}

/**
 * Walks behind the block when the body is not there already: a spot within reach of the turret, on the far side from the attacks.
 * True: it walked. Without a known side or a way there it stays, and the tool walks as it always did.
 */
export async function standBehind(h: Hands, block: Block): Promise<boolean> {
  const { anchor, turrets } = block;
  const away = await safeDirection(h, mean(turrets));
  if (!away) return false;
  const depth = (p: Pos) => (p.x - anchor.x) * away.x + (p.y - anchor.y) * away.y;
  const rear = Math.max(0, ...turrets.map(depth));
  const me = (await h.self()).position;
  const centre = mean(turrets), latest = betweenTwo(h, centre);
  if (latest && (me.x - centre.x) * latest.x + (me.y - centre.y) * latest.y <= 1) return false;
  if (dist(me, anchor) > WALK_MAX || (dist(me, anchor) <= REACH_STAND && depth(me) >= Math.max(2, Math.min(rear, 4)))) return false;
  const d = Math.min(7, Math.max(4, rear + 3));
  const to = { x: anchor.x + away.x * d, y: anchor.y + away.y * d };
  return latest ? walkRound(h, turrets, away, to) : (await h.walkTo(to, 1)).ok;
}

/**
 * The next place to load from: the one that serves the most of the first turrets (those waiting longest), then the most of all,
 * each in reach and none further from the enemy's side than the place. Where the body stands counts when it serves as many.
 * Of equals the one furthest back, then the nearest.
 */
function loadPlace(left: Pos[], first: Pos[], all: Pos[], away: Pos, me: Pos): { at: Pos; serves: Pos[] } {
  const side = { x: -away.y, y: away.x };
  const depth = (p: Pos) => p.x * away.x + p.y * away.y, across = (p: Pos) => p.x * side.x + p.y * side.y;
  // back: how far behind the turret the place must lie. A walk may end a tile short of the place aimed at.
  const serves = (s: Pos, back: number) => left.filter((t) => dist(s, t) <= REACH_STAND && Math.abs(s.x - t.x) <= CLICK_X && Math.abs(s.y - t.y) <= CLICK_Y && depth(s) >= depth(t) + back);
  let best = { at: me, serves: serves(me, 0) };
  const spots: Pos[] = [];
  for (const d of left.flatMap((t) => [depth(t) + 2, depth(t) + 4])) {
    for (const a of left.flatMap((t) => [-4, -2, 0, 2, 4].map((o) => across(t) + o))) {
      const s = { x: away.x * d + side.x * a, y: away.y * d + side.y * a };
      if (!all.some((t) => Math.abs(t.x - s.x) < 1.5 && Math.abs(t.y - s.y) < 1.5)) spots.push(s);
    }
  }
  spots.sort((a, b) => depth(b) - depth(a) || dist(a, me) - dist(b, me));
  const score = (c: Pos[]) => c.filter((t) => first.includes(t)).length * 1000 + c.length;
  for (const s of spots) {
    const c = serves(s, 1);
    if (score(c) > score(best.serves)) best = { at: s, serves: c };
  }
  return best;
}

/** Why no further walk is taken, or '': insert_into's own check, the enemies the minimap shows. */
async function enemyNear(h: Hands): Promise<string> {
  try {
    const { p } = h.looks as unknown as Looks; // the sense needs the bridge; it only reads
    const c: { close: number } = await query(p.bridge, ENEMY_CLOSE, { player: p.name, tiles: CLEAR_TILES });
    return c.close > 0 ? `an enemy is within ${CLEAR_TILES} tiles` : '';
  } catch (e) {
    return `could not look for enemies (${(e as Error).message.slice(0, 60)})`;
  }
}

type Load = Pos & { count: number };
/** The turrets of an insert_into call; undefined when "also" holds one that is badly written (the tool says so). */
function turretsOf(i: Record<string, unknown>): Pos[] | undefined {
  const also = (Array.isArray(i.also) ? i.also : []).map((s) => /^\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*(?:,\s*\d+\s*)?$/.exec(String(s)));
  if (also.some((m) => !m)) return undefined;
  return [{ x: Number(i.x), y: Number(i.y) }, ...also.map((m) => ({ x: Number(m![1]), y: Number(m![2]) }))];
}

/** Magazines in the bag and in the gun. */
async function magazines(h: Hands): Promise<{ bag: number; gun: number } | undefined> {
  const inv = await h.looks.inventory({ refresh: true });
  if (!inv.ok) return undefined;
  const count = (items: { name: string; count: number }[]) => items.filter((i) => MAGAZINES.includes(i.name)).reduce((n, i) => n + i.count, 0);
  return { bag: count(inv.value), gun: count((await h.looks.weapons())?.ammo ?? []) };
}

/** When the spare magazines do not fill all: the level wanted and what may be given. */
type Short = { level: number; spare: number };

/**
 * What each turret of the call gets; a refusal when nothing can be spared. Short of magazines, this is the even share for the first
 * visit: what turrets did not need of it then goes to the emptiest (topUp).
 */
function spareOnly(input: Record<string, unknown>, turrets: Pos[], have: { bag: number; gun: number }): { refused: ToolResult } | { loads?: Load[]; note?: string; short?: Short } {
  const total = have.bag + have.gun, spare = total - OWN_MAGAZINES, n = turrets.length;
  if (spare <= 0) return { refused: { ok: false, reason: `not given: you have ${total} magazines in gun and bag and keep ${OWN_MAGAZINES} for your own gun; craft or fetch more first` } };
  const count = typeof input.count === 'number' ? Math.min(input.count, 50) : undefined;
  if (spare >= (count === undefined ? 200 : count * n)) return count === undefined ? {} : { loads: turrets.map((t) => ({ ...t, count })) };
  const give = Math.min(spare, 50 * n), each = Math.floor(give / n), more = give % n;
  const loads = turrets.map((t, k) => ({ ...t, count: each + (k < more ? 1 : 0) })).filter((l) => l.count > 0);
  return { loads, short: { level: count ?? 50, spare: give }, note: `at most ${spare} given: you keep ${OWN_MAGAZINES} magazines for your own gun` };
}

/** What a turret was seen to hold (unknown when the hover failed) and got in this call. */
type Got = { holds?: number; moved: number };
const key = (p: Pos) => `${p.x},${p.y}`;

/** The spare magazines still carried, one by one to the emptiest turret below the level; one not opened yet counts as empty. */
function topUp(turrets: Pos[], got: Map<string, Got>, short: Short): Load[] {
  let left = short.spare - [...got.values()].reduce((n, g) => n + g.moved, 0);
  const low = turrets.flatMap((t) => { const g = got.get(key(t)); const holds = g ? g.holds : 0; return holds !== undefined && holds < short.level ? [{ ...t, holds, count: holds }] : []; });
  for (; left > 0; left--) {
    const next = low.filter((l) => l.count < short.level).sort((a, b) => a.count - b.count)[0];
    if (!next) break;
    next.count++;
  }
  return low.filter((l) => l.count > l.holds).map(({ x, y, count }) => ({ x, y, count }));
}

/** n counts the calls; a turret that got less than asked has half less, so it comes before those filled by the same call. */
type Visits = (Pos & { n: number; item: string })[];
const same = (a: Pos, b: Pos) => a.x === b.x && a.y === b.y;
const visits = (memory: Memory): Visits => memory.recall<Visits>(VISITS, 'me', { tick: 0, wall: Date.now() })?.value ?? [];
/** Lower waits longer: 0 for a turret never visited with this item. */
const rank = (seen: Visits, item: string, t: Pos) => seen.find((v) => v.item === item && same(v, t))?.n ?? 0;

const stoodBehind = async (h: Hands, r: ToolResult): Promise<ToolResult> => {
  const me = await h.self();
  return { ...r, stood: 'behind the turrets, away from where attacks come', now_at: me.position, ...standsOn(me.body_surface, me.body_platform) } as ToolResult;
};

/**
 * Loads the turrets from as few places as reach them all from their own depth or behind. The place behind is tried once: when
 * that walk fails, the rest is loaded as the tool always did it.
 */
async function loadFromBehind(tool: Tool, h: Hands, input: Record<string, unknown>, loads: Load[], asked: Pos[], block: Block | undefined, ctx: Parameters<Tool['run']>[2], short?: Short): Promise<ToolResult> {
  let away: Pos | undefined, walked = false, near = '';
  let left = loads;
  const results: ToolResult[] = [];
  const answers = new Map<string, object>(), got = new Map<string, Got>();
  let stopped = false, sweeps = 1;
  const filled: Pos[] = [];
  const tried: (Pos & { moved: number; want: number })[] = [];
  const item = String(input.item), seen = visits(h.looks.memory);
  const call = async (part: Load[]) => {
    // one count for each call: turrets that get one more than others go in a call of their own
    for (const count of new Set(part.map((l) => l.count))) {
      const [first, ...rest] = part.filter((l) => l.count === count);
      const r = await tool.run(h, { ...input, x: first!.x, y: first!.y, count, also: rest.map((l) => `${l.x},${l.y}`) }, ctx);
      results.push(r);
      const each = (r as { turrets?: unknown[] }).turrets;
      const holds = (k: number) => (each?.[k] as { holds?: number } | undefined)?.holds;
      const listed = each ?? (r.ok && !rest.length ? [{ x: first!.x, y: first!.y, moved: r.moved }] : []);
      // the answer lists the turrets in the order asked, by their centres
      const moved = (k: number) => Number(each ? (each[k] as { moved?: number } | undefined)?.moved : rest.length ? 0 : r.moved);
      filled.push(...[first!, ...rest].filter((l, k) => moved(k) > 0 || (holds(k) ?? 0) >= l.count));
      [first!, ...rest].forEach((l, k) => {
        const before = got.get(key(l))?.moved ?? 0, sum = before + (moved(k) || 0);
        got.set(key(l), { holds: holds(k), moved: sum });
        if (listed[k]) answers.set(key(l), { ...(listed[k] as object), moved: sum });
      });
      tried.push(...[first!, ...rest].map((l, k) => ({ x: l.x, y: l.y, moved: holds(k) ?? (moved(k) || 0), want: Math.min(Number(input.count) || l.count, 50) })));
      if ((r as { interrupted?: unknown }).interrupted || ctx?.signal.aborted) return false;
    }
    return true;
  };
  try {
    if (block) away = await safeDirection(h, mean(block.turrets));
  } catch (e) {
    if (ctx?.signal.aborted) throw e;
  }
  for (;;) {
  while (left.length) {
    let part = left;
    if (away) {
      try {
        const me = (await h.self()).position;
        const longest = Math.min(...left.map((l) => rank(seen, item, l)));
        const place = loadPlace(left, left.filter((l) => rank(seen, item, l) === longest), asked.length ? asked : loads, away, me);
        if (place.serves.length) {
          const go = dist(place.at, me) > 0;
          if (go && results.length && (near = await enemyNear(h))) break;
          const round = !!block && !!betweenTwo(h, mean(block.turrets));
          if (go && (dist(me, place.at) > WALK_MAX || !(round ? await walkRound(h, block!.turrets, away, place.at) : (await h.walkTo(place.at, 1)).ok))) away = undefined;
          else {
            walked ||= go;
            part = left.filter((l) => place.serves.includes(l));
          }
        }
      } catch (e) {
        if (ctx?.signal.aborted) throw e;
        away = undefined;
      }
    }
    left = left.filter((l) => !part.includes(l));
    if (!(await call(part))) { stopped = true; break; }
  }
    // short of magazines: what some turrets did not need goes to the emptiest, seen on the visit before
    if (!short || stopped || near || sweeps >= SWEEPS || (results.length && results.every((r) => !r.ok))) break;
    left = topUp(asked, got, short);
    if (!left.length) break;
    if ((near = results.length ? await enemyNear(h) : '')) break;
    sweeps++;
  }
  const turrets = [...answers.values()];
  let r = results.length === 1 && !near ? results[0]! : together(results, turrets, loads);
  if (short && sweeps > 1) {
    const missing = [...got.values()].reduce((n, g) => n + Math.max(0, short.level - (g.holds ?? g.moved)), 0);
    const note = String(r.note ?? '').split('; ').filter((s) => s && !/^nothing given|got all \d+$/.test(s)).join('; ');
    r = { ...r, requested: Number((r as { moved?: number }).moved) + missing, note: note || undefined } as ToolResult;
  }
  const not = asked.filter((t) => !filled.some((f) => same(f, t)));
  const n = Math.ceil(Math.max(0, ...seen.map((v) => v.n))) + 1;
  const last = [...new Map(tried.map((t) => [key(t), t])).values()];
  const kept = seen.filter((v) => v.item !== item || !last.some((t) => same(t, v)));
  h.looks.memory.remember(VISITS, 'me', [...kept, ...last.map((t) => ({ x: t.x, y: t.y, item, n: t.moved < t.want ? n - 0.5 : n }))].slice(-200), { tick: 0, wall: Date.now() });
  if (not.length) {
    const list = `not filled: ${not.map((t) => `${t.x},${t.y}`).join('; ')}`;
    const line = near ? `stopped, ${near}: ${asked.length - not.length} of ${asked.length} turrets filled, ${list}; call again when it is clear` : list;
    r = { ...r, note: [r.note, line].filter(Boolean).join('; ') } as ToolResult;
  }
  if (walked) r = await stoodBehind(h, r);
  return r;
}

/** The answers of the calls for the parts as one. */
function together(results: ToolResult[], turrets: unknown[], loads: Load[]): ToolResult {
  const sum = (key: string) => results.reduce((n, r) => n + (Number((r as Record<string, unknown>)[key]) || 0), 0);
  const stopped = results.find((r) => (r as { interrupted?: unknown }).interrupted);
  const done = results.filter((r) => r.ok);
  const notes = [...new Set(results.flatMap((r) => [r.note, r.ok ? undefined : r.reason]).filter(Boolean))].join('; ');
  const base = stopped ?? (done.length ? Object.assign({}, ...done) : results[0]!);
  // a turret answer asks for what was missing; else what each part was given to do
  const requested = results.every((r) => typeof (r as { requested?: unknown }).requested === 'number') ? sum('requested') : loads.reduce((n, l) => n + l.count, 0);
  return { ...base, moved: sum('moved'), requested, turrets, ...(notes ? { note: notes } : {}) } as ToolResult;
}

/** The tool with the two rules above; a read that fails leaves the tool as it was. */
export function fromSafeSide(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, input, ctx) {
      let i = input, note: string | undefined, walked = false, loads: Load[] | undefined, found: Block | undefined;
      let asked: Pos[] = [], short: Short | undefined;
      const full: (Pos & { moved: number; holds: number })[] = [];
      try {
        const name = tool.name;
        const skip = (name === 'insert_into' && i.name !== 'gun-turret') || (name === 'place' && i.item !== 'gun-turret') || (name === 'build_ghosts' && i.dry_run === true);
        // a turret seen a moment ago to hold the count already costs no walk and no share of the magazines
        const spots = name === 'insert_into' && !skip && typeof i.count === 'number' && MAGAZINES.includes(String(i.item)) ? turretsOf(i) : undefined;
        // with enemies near a turret may have been lost and rebuilt since: it is opened
        if (spots && !(await enemyNear(h))) {
          const want = Math.min(Number(i.count), 50);
          const p = (h.looks as unknown as Partial<Looks>).p;
          for (const t of spots) {
            const holds = p?.turretHeld?.(t, String(i.item));
            if (holds !== undefined && holds >= want) full.push({ x: t.x, y: t.y, moved: 0, holds });
          }
          const open = spots.filter((t) => !full.some((f) => same(f, t)));
          if (!open.length) return await tool.run(h, i, ctx);
          if (full.length) i = { ...i, x: open[0]!.x, y: open[0]!.y, also: open.slice(1).map((t) => `${t.x},${t.y}`) };
        }
        const block = skip ? undefined : await blockAt(h, { x: Number(i.x), y: Number(i.y) }, { placing: name === 'place', ghosts: name === 'build_ghosts' });
        if (block) {
          const turrets = name === 'insert_into' ? turretsOf(i) : undefined;
          if (turrets) {
            // none is left out: those waiting longest come first, so a call stopped short goes on there when repeated
            const seen = visits(h.looks.memory), item = String(i.item);
            turrets.sort((a, b) => rank(seen, item, a) - rank(seen, item, b));
            i = { ...i, x: turrets[0]!.x, y: turrets[0]!.y, also: turrets.slice(1).map((t) => `${t.x},${t.y}`) };
            asked = turrets;
          }
          if (turrets && MAGAZINES.includes(String(i.item))) {
            const have = await magazines(h);
            const cut = have && spareOnly(i, turrets, have);
            if (cut && 'refused' in cut) return cut.refused;
            ({ loads, note, short } = cut ?? {});
          }
          // several turrets are served place by place below
          if (turrets && turrets.length > 1 && typeof i.count === 'number') loads ??= turrets.map((t) => ({ ...t, count: i.count as number }));
          if (loads && asked.length === 1 && !short) {
            i = { ...i, count: loads[0]!.count, also: [] };
            loads = undefined;
          }
          if (loads) found = block;
          else walked = await standBehind(h, block);
        }
      } catch (e) {
        if (ctx?.signal.aborted) throw e;
      }
      let r = loads ? await loadFromBehind(tool, h, i, loads, asked, found, ctx, short) : await tool.run(h, i, ctx);
      if (walked) r = await stoodBehind(h, r);
      const answered = (r as { turrets?: unknown[] }).turrets;
      if (full.length && answered) r = { ...r, turrets: [...answered, ...full] } as ToolResult;
      return note ? { ...r, note: [r.note, note].filter(Boolean).join('; ') } as ToolResult : r;
    },
  };
}
