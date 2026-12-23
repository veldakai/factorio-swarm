// Work at a gun turret of a block is done from the side away from where attacks came, and the body keeps magazines for its own gun.
// Only what this agent saw is used: enemies and alarms of its own screen reads, nests it looked up on the map, what stands round it.
import type { Memory } from '../../rig/src/memory.ts';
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
// A reading counts half as much per SIDE_HALF_MS of age. A click from a stand place is safe within CLICK_X / CLICK_Y tiles (the screen) and REACH_STAND.
const SIDE_HALF_MS = 10 * 60_000, CLICK_X = 11, CLICK_Y = 5;
// Readings up to FRESH_MS old decide the side alone, so a change of side is followed at once.
const FRESH_MS = 60_000;
/** A turret filled by a call that left others unfilled is not filled again for this long, so the call repeated goes on with the rest. */
export const JUST_FILLED_MS = 3 * 60_000;
const FILLED = 'turrets_filled';
// Up to RECENT_MS old a reading never counts below RECENT_WEIGHT: over a third, so three of them outweigh any single one.
const RECENT_MS = 30 * 60_000, RECENT_WEIGHT = 0.34;
// The distance within which insert_into walks to no further turret (TURRET_CLEAR_TILES in rig/src/player.ts).
const CLEAR_TILES = 40;
const KIND = 'attack_side', KEPT = 30, SIGHT_TILES = 100, NEAR = 4, REACH_STAND = 8.5, WALK_MAX = 250;
const BASE = ['assembling-machine', 'furnace', 'mining-drill', 'lab', 'boiler', 'generator'];

type Seen = Pos & { at: number };
type Side = { foes: Seen[]; alarms: Seen[] };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (from: Pos, to: Pos): Pos => { const d = dist(from, to) || 1; return { x: (to.x - from.x) / d, y: (to.y - from.y) / d }; };
const mean = (p: Pos[]): Pos => ({ x: p.reduce((n, q) => n + q.x, 0) / p.length, y: p.reduce((n, q) => n + q.y, 0) / p.length });

/** Keeps where this agent's own read showed enemies that move and damage alarms (to 4 tiles, the last KEPT of each, each with when it was last seen). */
export function noteAttackSide(memory: Memory | undefined, c: Pick<Combat, 'tick' | 'enemies' | 'alerts'>): void {
  if (!memory) return;
  const now = { tick: c.tick, wall: Date.now() };
  const old = memory.recall<Side>(KIND, 'me', now)?.value ?? { foes: [], alarms: [] };
  let changed = false;
  const add = (list: Seen[], p: Pos): Seen[] => {
    const at = { x: Math.round(p.x / 4) * 4, y: Math.round(p.y / 4) * 4, at: now.wall };
    changed = true;
    return [...list.filter((q) => (q.x !== at.x || q.y !== at.y) && now.wall - q.at <= SIDE_MS), at].slice(-KEPT);
  };
  let { foes, alarms } = old;
  for (const e of c.enemies ?? []) if (e.kind !== 'turret' && e.kind !== 'unit-spawner') foes = add(foes, e.nearest);
  for (const a of c.alerts ?? []) if (a.type !== 'turret_fire') alarms = add(alarms, a);
  if (changed) memory.remember(KIND, 'me', { foes, alarms }, now);
}

/** Whether a reading at p says anything about this block. */
const tells = (block: Pos, p: Pos) => dist(p, block) > NEAR && dist(p, block) <= SIGHT_TILES;

/** The direction from the block to the points, newer ones counting more; undefined when there are none or they surround it. */
function towards(block: Pos, points: Seen[], wall: number): Pos | undefined {
  let x = 0, y = 0, all = 0;
  for (const p of points) {
    const age = wall - p.at;
    if (!(age <= SIDE_MS) || !tells(block, p)) continue;
    const w = Math.max(0.5 ** (age / SIDE_HALF_MS), age <= RECENT_MS ? RECENT_WEIGHT : 0), u = unit(block, p);
    x += w * u.x; y += w * u.y; all += w;
  }
  return !all || Math.hypot(x, y) < 0.3 * all ? undefined : unit({ x: 0, y: 0 }, { x, y });
}

/** The direction from the block to the side to stand on. */
async function safeDirection(h: Hands, block: Pos): Promise<Pos | undefined> {
  const now = { tick: 0, wall: Date.now() };
  const side = h.looks.memory.recall<Side>(KIND, 'me', now)?.value;
  const nests = h.looks.memory.recall<{ nests?: Pos[] }>('threats', 'me', now)?.value.nests ?? [];
  const nest = [...nests].sort((a, b) => dist(a, block) - dist(b, block))[0];
  const lists = [side?.foes ?? [], side?.alarms ?? []];
  const fresh = lists.map((l) => l.filter((p) => now.wall - p.at <= FRESH_MS && tells(block, p))).find((l) => l.length);
  const seen = fresh ? towards(block, fresh, now.wall) : towards(block, lists[0]!, now.wall) ?? towards(block, lists[1]!, now.wall);
  const from = seen ?? (nest && unit(block, nest));
  if (from) return { x: -from.x, y: -from.y };
  const base = await h.nearby(40, { center: block, types: BASE, resources: false, limit: 200 });
  return base.length && dist(mean(base.map((e) => e.position)), block) > 1 ? unit(block, mean(base.map((e) => e.position))) : undefined;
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
  if (dist(me, anchor) > WALK_MAX || (dist(me, anchor) <= REACH_STAND && depth(me) >= Math.max(2, Math.min(rear, 4)))) return false;
  const d = Math.min(7, Math.max(4, rear + 3));
  return (await h.walkTo({ x: anchor.x + away.x * d, y: anchor.y + away.y * d }, 1)).ok;
}

/**
 * The next place to load from: the one that serves the most of these turrets, each in reach and none further from the enemy's side
 * than the place. Where the body stands counts when it serves as many. Of equals the one furthest back, then the nearest.
 */
function loadPlace(left: Pos[], all: Pos[], away: Pos, me: Pos): { at: Pos; serves: Pos[] } {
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
  for (const s of spots) {
    const c = serves(s, 1);
    if (c.length > best.serves.length) best = { at: s, serves: c };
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

/** What each turret of the call gets, cut to what the body can spare and shared evenly; a refusal when that is nothing. */
function spareOnly(input: Record<string, unknown>, turrets: Pos[], have: { bag: number; gun: number }): { refused: ToolResult } | { loads?: Load[]; note?: string } {
  const total = have.bag + have.gun, spare = total - OWN_MAGAZINES, n = turrets.length;
  if (spare <= 0) return { refused: { ok: false, reason: `not given: you have ${total} magazines in gun and bag and keep ${OWN_MAGAZINES} for your own gun; craft or fetch more first` } };
  const count = typeof input.count === 'number' ? Math.min(input.count, 50) : undefined;
  if (spare >= (count === undefined ? 200 : count * n)) return count === undefined ? {} : { loads: turrets.map((t) => ({ ...t, count })) };
  const give = Math.min(spare, 50 * n), each = Math.floor(give / n), more = give % n;
  const loads = turrets.map((t, k) => ({ ...t, count: each + (k < more ? 1 : 0) })).filter((l) => l.count > 0);
  return { loads, note: `at most ${spare} given: you keep ${OWN_MAGAZINES} magazines for your own gun` };
}

type Filled = (Pos & { at: number; item: string })[];
const same = (a: Pos, b: Pos) => a.x === b.x && a.y === b.y;
/** The turrets an unfinished call filled with this item a short while ago. */
const justFilled = (memory: Memory, item: string): Filled => {
  const wall = Date.now();
  return (memory.recall<Filled>(FILLED, 'me', { tick: 0, wall })?.value ?? []).filter((f) => f.item === item && wall - f.at <= JUST_FILLED_MS);
};

const stoodBehind = async (h: Hands, r: ToolResult): Promise<ToolResult> => ({ ...r, stood: 'behind the turrets, away from where attacks come', now_at: (await h.self()).position }) as ToolResult;

/**
 * Loads the turrets from as few places as reach them all from their own depth or behind. The place behind is tried once: when
 * that walk fails, the rest is loaded as the tool always did it.
 */
async function loadFromBehind(tool: Tool, h: Hands, input: Record<string, unknown>, loads: Load[], asked: Pos[], done: Filled, block: Block | undefined, ctx: Parameters<Tool['run']>[2]): Promise<ToolResult> {
  let away: Pos | undefined, walked = false, near = '';
  let left = loads;
  const results: ToolResult[] = [];
  const turrets: unknown[] = [];
  const filled: Pos[] = [];
  const call = async (part: Load[]) => {
    // one count for each call: turrets that get one more than others go in a call of their own
    for (const count of new Set(part.map((l) => l.count))) {
      const [first, ...rest] = part.filter((l) => l.count === count);
      const r = await tool.run(h, { ...input, x: first!.x, y: first!.y, count, also: rest.map((l) => `${l.x},${l.y}`) }, ctx);
      results.push(r);
      const each = (r as { turrets?: unknown[] }).turrets;
      turrets.push(...(each ?? (r.ok && !rest.length ? [{ x: first!.x, y: first!.y, moved: r.moved }] : [])));
      // the answer lists the turrets in the order asked, by their centres
      const moved = (k: number) => Number(each ? (each[k] as { moved?: number } | undefined)?.moved : rest.length ? 0 : r.moved);
      filled.push(...[first!, ...rest].filter((_, k) => moved(k) > 0));
      if ((r as { interrupted?: unknown }).interrupted || ctx?.signal.aborted) return false;
    }
    return true;
  };
  try {
    if (block) away = await safeDirection(h, mean(block.turrets));
  } catch (e) {
    if (ctx?.signal.aborted) throw e;
  }
  while (left.length) {
    let part = left;
    if (away) {
      try {
        const me = (await h.self()).position;
        const place = loadPlace(left, loads, away, me);
        if (place.serves.length) {
          const go = dist(place.at, me) > 0;
          if (go && results.length && (near = await enemyNear(h))) break;
          if (go && (dist(me, place.at) > WALK_MAX || !(await h.walkTo(place.at, 1)).ok)) away = undefined;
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
    if (!(await call(part))) break;
  }
  let r = results.length === 1 && !near ? results[0]! : together(results, turrets, loads);
  const not = asked.filter((t) => !filled.some((f) => same(f, t)));
  const item = String(input.item), at = Date.now();
  const keep = not.length ? [...done, ...filled.map((f) => ({ x: f.x, y: f.y, at, item }))] : [];
  h.looks.memory.remember(FILLED, 'me', keep, { tick: 0, wall: at });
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
  return { ...base, moved: sum('moved'), requested: loads.reduce((n, l) => n + l.count, 0), turrets, ...(notes ? { note: notes } : {}) } as ToolResult;
}

/** The tool with the two rules above; a read that fails leaves the tool as it was. */
export function fromSafeSide(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, input, ctx) {
      let i = input, note: string | undefined, walked = false, loads: Load[] | undefined, found: Block | undefined;
      let asked: Pos[] = [], done: Filled = [];
      try {
        const name = tool.name;
        const skip = (name === 'insert_into' && i.name !== 'gun-turret') || (name === 'place' && i.item !== 'gun-turret') || (name === 'build_ghosts' && i.dry_run === true);
        const block = skip ? undefined : await blockAt(h, { x: Number(i.x), y: Number(i.y) }, { placing: name === 'place', ghosts: name === 'build_ghosts' });
        if (block) {
          let turrets = name === 'insert_into' ? turretsOf(i) : undefined;
          let skipped = '';
          if (turrets) {
            done = justFilled(h.looks.memory, String(i.item));
            const rest = turrets.filter((t) => !done.some((f) => same(f, t)));
            // a call that names none but filled ones is meant for them
            if (rest.length && rest.length < turrets.length) {
              skipped = `${turrets.length - rest.length} turrets filled just now were left out`;
              turrets = rest;
              i = { ...i, x: rest[0]!.x, y: rest[0]!.y, also: rest.slice(1).map((t) => `${t.x},${t.y}`) };
            }
            asked = turrets;
          }
          if (turrets && MAGAZINES.includes(String(i.item))) {
            const have = await magazines(h);
            const cut = have && spareOnly(i, turrets, have);
            if (cut && 'refused' in cut) return cut.refused;
            ({ loads, note } = cut ?? {});
          }
          // several turrets (or a share cut to one) are served place by place below
          if (turrets && (turrets.length > 1 || skipped) && typeof i.count === 'number') loads ??= turrets.map((t) => ({ ...t, count: i.count as number }));
          note = [skipped, note].filter(Boolean).join('; ') || undefined;
          if (loads && asked.length === 1 && !skipped) {
            i = { ...i, count: loads[0]!.count, also: [] };
            loads = undefined;
          }
          if (loads) found = block;
          else walked = await standBehind(h, block);
        }
      } catch (e) {
        if (ctx?.signal.aborted) throw e;
      }
      let r = loads ? await loadFromBehind(tool, h, i, loads, asked, done, found, ctx) : await tool.run(h, i, ctx);
      if (walked) r = await stoodBehind(h, r);
      return note ? { ...r, note: [r.note, note].filter(Boolean).join('; ') } as ToolResult : r;
    },
  };
}
