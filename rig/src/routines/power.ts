// Routine power (plain code, no model): steam power from an offshore pump to a consumer, as a player builds it.
// It continues what stands: pump, boiler, engine, pipes and poles seen near the lab that fit a valid plant count as present,
// only the missing pieces are built (small parts the bag lacks are hand-crafted first), a piece that cannot join is named.
// Finds a shore in view (green pump ghosts), lays out pump, boiler and steam engine so their fluid connections line up
// (computed from the client's prototype data), chains small electric poles to the consumer, fuels the boiler, and checks
// by what the player sees: the hover panel of the engine, the boiler and the consumer. Pre: items in the bag and a
// character. Post (ok): the consumer's status is not "no power" on two looks 1.5 s apart (sustained for that long, not
// for ever: the fuel runs out). A consumer that is already powered is left alone (ok, nothing placed). Every failure
// comes back as {ok: false, reason, placed}, never a throw; entities already placed stay and the hand is empty.
import { facingAccepted, type Player, type Result } from '../player.ts';
import type { Box, Entity, Pos } from '../senses.ts';
import * as senses from '../senses.ts';
import { standCandidates } from '../shore.ts';
import type { Memory } from '../memory.ts';
import { Cancelled, rest, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import { dirOf, facingName, boxAt, canPlace, vec, connections, joinTo, overlaps, shoreSpots, protos, target, type Conn, type Dir, type Proto, type ShoreSpot } from '../build.ts';

export const POWER = { name: 'power', version: 6 } as const;

export type PowerHands = Pick<Player, 'self' | 'view' | 'toWorld' | 'nearby' | 'place' | 'insertInto' | 'select' | 'closeGui' | 'clearCursor' | 'releaseAll' | 'walkTo' | 'bridge' | 'name' | 'window'> & Partial<Pick<Player, 'craft'>>;
export type PowerOptions = {
  /** The entity to power (a lab): its name and position as the look at the area shows them. */
  consumer: { name: string; position: Pos };
  engines?: number; // 1 or 2 steam engines
  fuel?: { item: string; count: number };
  maxSeconds: number;
  /** Aborted (rig/src/cancel.ts): the call ends within a moment and says what stands, with interrupted: the reason. Default: the signal of the call it runs in. */
  signal?: AbortSignal;
  now?: () => number;
  /** The shore look (what a player sees of the water near a point); used when no shore is on screen, to walk to the nearest. */
  lookShore?: (near: Pos, maxMs: number) => Promise<Result<{ spots: { position: Pos; direction: Dir; stand: Pos }[]; advice?: string; /** Pumps, boilers or engines the map view showed in the area it displayed (the same gesture). */ pumps?: { name: string; position: Pos }[] }>>;
  /** Tiles to walk from here to a tile, or null when there is no way on foot (the path planner). A shore with no way to its stand tile is never chosen. */
  reach?: (stand: Pos) => Promise<number | null>;
  /** Pumps, boilers and engines the agent remembers (its own placements and looks): each is walked to and the plant read from the screen there. Nothing else is searched for. */
  remembered?: { name: string; position: Pos }[];
};
/** The pumps, boilers and engines Memory knows (own placements and hover looks), once each; network: what the hover saw (steam-line.ts). */
export function rememberedPlant(memory: Pick<Memory, 'keys' | 'recall'>): { name: string; position: Pos; network?: number }[] {
  const out: { name: string; position: Pos; network?: number }[] = [];
  const now = { tick: 0, wall: 0 };
  for (const kind of ['at', 'placed']) for (const key of memory.keys(kind)) {
    const v = memory.recall<{ name?: string; position?: Pos; network?: number }>(kind, key, now)?.value;
    if (v?.name && v.position && STEAM_PARTS.includes(v.name) && !out.some((m) => m.name === v.name && near(m.position, v.position!, 0.5))) out.push({ name: v.name, position: v.position, ...(v.network === undefined ? {} : { network: v.network }) });
  }
  return out;
}
export type Piece = { name: string; position: Pos; direction: Dir };
/** What stands in the world: where and facing which way it really is, and `state` when it is not as planned. */
export type Placed = Piece & { state?: string };
/** `placed` is what this call put down; `standing` what was already there and is part of the plant; `crafted` what it hand-crafted; `notes` anything else worth saying. */
type Summary = { routine: string; version: number; seconds: number; placed: Placed[]; statuses: Record<string, string | null>; standing?: Placed[]; crafted?: string[]; notes?: string[]; /** false with `next` when the plant is built but power is not running yet (no fuel): do `next`. */ powered?: false; next?: string };
export type PowerResult = ({ ok: true } & Summary) | ({ ok: false; reason: string; interrupted?: StopReason } & Summary);

/** Hover statuses that mean no usable power (a lab with power and no research reads no_research_in_progress). */
const UNPOWERED = /no_power|low_power|no_fuel/;
const POLE_WIRE = 7.4; // tiles between two poles (the pole reaches 7.5)
const SPOTS_TRIED = 6;
/** Poles asked for when the bag has fewer: the line to a lab usually needs about this many. */
const POLES_ASKED = 4;
/** Most walks to a shore seen with the look before giving up. */
const SHORE_WALKS = 2;
const SHORE_MAX_MS = 45000; // one shore search at most this long, and never longer than the time left
const SHORE_MIN_MS = 3000; // a search is not started with less time left
/** A plant counts as one when its pieces are within PLANT_NEAR of its pump; the screen read asks for at most this many of each kind. */
const MAIN_LIMIT = 50, SMALL_LIMIT = 300;
const PLANT_NEAR = 14;
/** Hand-crafting of missing parts: at most this long in all. */
const CRAFT_MS = 40000;
const STEAM_PARTS = ['offshore-pump', 'boiler', 'steam-engine'];
const CRAFTABLE = new Set(['pipe', 'small-electric-pole', 'boiler', 'steam-engine', 'offshore-pump']);
/** The character stands in the way of a build when within this many tiles of a spot; it steps this far inland first. */
const CLEAR_OF = 8;

/** What to craft, in one line, when the bag lacks parts: every missing item with how many more, and to call again afterwards. */
export function missingLine(need: Record<string, number>, have: (item: string) => number, poles: number, extra = ''): string | null {
  const missing = Object.entries(need).filter(([item, n]) => have(item) < n);
  const short: [string, number][] = missing.map(([item, n]) => [item, n - have(item)]);
  if (poles < POLES_ASKED && (short.length || poles < 1)) short.push(['small-electric-pole', POLES_ASKED - poles]); // one pole is enough to start: the exact count is checked once the path is known
  if (!short.length) return null;
  const head = missing.length ? `missing ${missing[0][0]}: have ${have(missing[0][0])}, need ${missing[0][1]}. ` : 'missing small-electric-pole: have 0, need at least 1. ';
  return `${head}Still to craft or collect: ${short.map(([item, n]) => `${item} x${n}`).join(', ')}. ${extra ? extra + ' ' : ''}Then call setup_power again.`;
}

/** A piece's built facing against the planned one: null when it is right (see facingAccepted), else what is wrong. Poles and pipes have none. */
export function facingProblem(name: string, want: Dir, built: number): string | null {
  if (name === 'small-electric-pole' || name === 'pipe') return null;
  const got = dirOf(built);
  if (!got) return `faces ${facingName(built) ?? built}, not ${want}`;
  if (name === 'offshore-pump') return got === want ? null : `the pump took the facing ${got} from the shore, not ${want}`;
  return facingAccepted(name, got, want) ? null : `faces ${got}, not ${want}`;
}
/** A steam engine has two ways only: south is north, west is east. */
const engineFacing = (d: Dir): Dir => (d === 'south' ? 'north' : d === 'west' ? 'east' : d);
const sq = (b: Box) => ({ x: (b.left_top.x + b.right_bottom.x) / 2, y: (b.left_top.y + b.right_bottom.y) / 2 });
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const near = (a: Pos, b: Pos, eps = 0.6) => dist(a, b) <= eps;
const sameTile = (a: Pos, b: Pos) => Math.floor(a.x) === Math.floor(b.x) && Math.floor(a.y) === Math.floor(b.y);

/**
 * All ways to join boiler and engines to a pump (and `pipes` straight pipes between): each a list of pieces whose
 * fluid connections meet, none overlapping another or the pump. Nearest the consumer first.
 */
export function layouts(p: { pump: Proto; boiler: Proto; engine: Proto }, pump: { position: Pos; direction: Dir }, consumer: Pos, engines: number, pipes: number): Piece[][] {
  const out: { pieces: Piece[]; score: number }[] = [];
  const pc = connections(p.pump, pump.position, pump.direction)[0];
  const lead: Piece[] = [];
  let from: Conn = pc;
  for (let i = 0; i < pipes; i++) {
    const t = target(from);
    lead.push({ name: 'pipe', position: t, direction: 'north' });
    from = { fluidbox: 0, tile: t, dir: pc.dir, flow: 'input-output' };
  }
  for (const bo of joinTo(from, p.boiler, { fluidbox: 0 })) {
    const steam = bo.conns.find((c) => c.fluidbox === 1);
    if (!steam) continue;
    const chain: Piece[] = [{ name: 'boiler', position: bo.position, direction: bo.direction }];
    let conn: Conn = steam;
    let ok = true;
    for (let e = 0; e < engines && ok; e++) {
      const opts = joinTo(conn, p.engine);
      if (!opts.length) { ok = false; break; }
      const o = opts[0];
      chain.push({ name: 'steam-engine', position: o.position, direction: o.direction });
      const far = o.conns.find((c) => c.dir === conn.dir && !near(target(c), conn.tile, 0.01));
      if (!far) { if (e < engines - 1) ok = false; break; }
      conn = far;
    }
    if (!ok) continue;
    const all = [...lead, ...chain];
    const boxes = all.map((x) => boxAt(x.name === 'pipe' ? pipeProto : x.name === 'boiler' ? p.boiler : p.engine, x.position, x.direction));
    const pumpBox = boxAt(p.pump, pump.position, pump.direction);
    let clash = boxes.some((b) => overlaps(b, pumpBox));
    for (let i = 0; i < boxes.length && !clash; i++) for (let j = i + 1; j < boxes.length; j++) if (overlaps(boxes[i], boxes[j])) clash = true;
    if (clash) continue;
    const last = chain[chain.length - 1];
    out.push({ pieces: all, score: dist(last.position, consumer) + 0.1 * pipes });
  }
  return out.sort((a, b) => a.score - b.score).map((o) => o.pieces);
}
const pipeProto: Proto = { name: 'pipe', item: 'pipe', supportsDirection: false, box: { left_top: { x: -0.29, y: -0.29 }, right_bottom: { x: 0.29, y: 0.29 } }, fluidboxes: [] };

/** A pole's powered square (half side `supply`) touches this box. */
export const covers = (pole: Pos, supply: number, b: Box): boolean =>
  overlaps({ left_top: { x: pole.x - supply, y: pole.y - supply }, right_bottom: { x: pole.x + supply, y: pole.y + supply } }, b, 0.1);

/**
 * Small poles from the engines to the consumer: the first covers an engine, each next one is within wire reach of the
 * one before, the last covers the consumer. `free` says (asynchronously, in batches) which tile centres can take a pole.
 * Greedy: always the free tile nearest the consumer within reach. Returns the new poles only (none when standing ones already reach the consumer), or null when it cannot get closer.
 */
export async function polePath(
  o: { engines: Box[]; consumer: Box; keepOut: Box[]; supply: number; wire?: number; max?: number; /** Poles that already stand: those joined to an engine are used, only the rest of the way is new. */ existing?: Pos[] },
  free: (tiles: Pos[]) => Promise<boolean[]>,
): Promise<Pos[] | null> {
  const wire = o.wire ?? POLE_WIRE, max = o.max ?? 14;
  const target = sq(o.consumer);
  const tilesAround = (c: Pos, r: number): Pos[] => {
    const out: Pos[] = [];
    for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) {
      const p = { x: Math.floor(c.x) + dx + 0.5, y: Math.floor(c.y) + dy + 0.5 };
      const pb: Box = { left_top: { x: p.x - 0.5, y: p.y - 0.5 }, right_bottom: { x: p.x + 0.5, y: p.y + 0.5 } };
      if (dist(p, c) <= r && !o.keepOut.some((k) => overlaps(k, pb)) && !overlaps(o.consumer, pb)) out.push(p);
    }
    return out;
  };
  const pickFree = async (cands: Pos[]): Promise<Pos | null> => {
    for (let i = 0; i < cands.length; i += 16) {
      const batch = cands.slice(i, i + 16);
      const ok = await free(batch);
      const k = ok.findIndex(Boolean);
      if (k >= 0) return batch[k];
    }
    return null;
  };
  // standing poles: those that cover an engine, and every standing pole within wire reach of one already in
  const joined: Pos[] = (o.existing ?? []).filter((p) => o.engines.some((e) => covers(p, o.supply, e)));
  for (let grew = joined.length > 0; grew;) {
    grew = false;
    for (const p of o.existing ?? []) if (!joined.includes(p) && joined.some((q) => dist(p, q) <= wire)) { joined.push(p); grew = true; }
  }
  if (joined.some((p) => covers(p, o.supply, o.consumer))) return [];
  let cur: Pos;
  const chain: Pos[] = [];
  if (joined.length) cur = [...joined].sort((a, b) => dist(a, target) - dist(b, target))[0];
  else {
    // first pole: covers an engine, nearest the consumer
    const first: Pos[] = [];
    for (const e of o.engines) first.push(...tilesAround(sq(e), 5).filter((p) => covers(p, o.supply, e)));
    first.sort((a, b) => dist(a, target) - dist(b, target));
    const f = await pickFree(first);
    if (!f) return null;
    cur = f;
    chain.push(f);
  }
  while (!covers(cur, o.supply, o.consumer)) {
    if (chain.length >= max) return null;
    const c0: Pos = cur;
    const cands = tilesAround(c0, wire).filter((p) => dist(p, target) < dist(c0, target) - 0.9).sort((a, b) => dist(a, target) - dist(b, target));
    // prefer a tile that already covers the consumer, else the nearest free one
    const next = await pickFree(cands);
    if (!next) return null;
    chain.push(next);
    cur = next;
  }
  return chain;
}

export async function power(h: PowerHands, o: PowerOptions): Promise<PowerResult> {
  const now = o.now ?? Date.now;
  const t0 = now();
  const signal = o.signal ?? runningSignal();
  const placed: Placed[] = [];
  const stood: Placed[] = [];
  const crafted: string[] = [];
  const cannot: string[] = [];
  const notes: string[] = [];
  const statuses: Record<string, string | null> = {};
  const summary = (): Summary => ({ routine: POWER.name, version: POWER.version, seconds: Math.round((now() - t0) / 100) / 10, placed, statuses,
    ...(stood.length ? { standing: stood } : {}), ...(crafted.length ? { crafted } : {}), ...(notes.length ? { notes } : {}), ...(next ? { powered: false, next } : {}) });
  let plan: Piece[] = []; // what is to be built, once the layout is chosen
  let fuelled = false;
  let next: string | undefined; // the one thing left to do, when the build is done and power is not running
  const fail = async (reason: string): Promise<PowerResult> => {
    await h.releaseAll().catch(() => {});
    await h.clearCursor().catch(() => {});
    return { ok: false, reason: placed.length || stood.length ? reason + '. ' + whatStands() : reason, ...summary() };
  };
  /** What stands and what is still to do; the next call continues from there (what stands is recognised, only the rest is built). */
  const whatStands = (): string => {
    const standing = (b: Piece) => [...placed, ...stood].some((p) => p.name === b.name && near(p.position, b.position, 0.6));
    const missing = plan.filter((b) => !standing(b)).map((b) => b.name + ' at ' + b.position.x + ',' + b.position.y);
    if (!fuelled) missing.push('fuel in the boiler');
    const built = [...placed, ...stood].map((p) => p.name + ' at ' + p.position.x + ',' + p.position.y).join(', ');
    return 'Standing: ' + built + '. Remaining: ' + (missing.length ? missing.join(', ') : 'nothing') + '. Call setup_power again: it continues from what stands.';
  };
  try {
    const engines = o.engines ?? 1;
    const fuel = o.fuel ?? { item: 'coal', count: 10 };
    if (!(engines === 1 || engines === 2)) return fail('engines must be 1 or 2');
    if (!(o.maxSeconds > 0)) return fail('maxSeconds must be positive');
    /** The time left. Every step asks it, so this is also where a stopped call ends (between two units of work). */
    const left = () => { const why = stopReason(signal); if (why) throw new Cancelled(why); return o.maxSeconds * 1000 - (now() - t0); };
    const pause = (ms: number) => rest(Math.min(ms, left()), signal);
    /** The time is up: say what stands, what is missing and what to do. A walk or a wait never runs past the time left. */
    const outOfTime = (what: string): Promise<PowerResult> => {
      const head = 'out of time after ' + Math.round((now() - t0) / 100) / 10 + ' s while ' + what;
      return fail(placed.length || stood.length ? head : head + '. Built: nothing. Missing: offshore-pump, boiler, steam-engine, small-electric-pole. Call setup_power again.');
    };
    /** Walk with the time left as the limit (60 s at most). */
    const walk = async (pos: Pos, tol: number): Promise<Result<{ position: Pos }>> => {
      const ms = Math.min(60000, Math.floor(left()));
      return ms > 0 ? h.walkTo(pos, tol, ms) : { ok: false, reason: 'timeout' };
    };
    let bag = await h.self();
    if (!bag.reach) return fail('no character');
    const have = (item: string) => bag.inventory.filter((i) => i.name === item).reduce((a, i) => a + i.count, 0) + (bag.cursor?.name === item ? bag.cursor.count : 0);
    const poleFor = (await protos(h.bridge, ['small-electric-pole']))['small-electric-pole'];
    const [cons] = await h.nearby(0.6, { center: o.consumer.position, names: [o.consumer.name], limit: 1 });
    if (!cons) return fail('consumer ' + o.consumer.name + ' not found at that position');
    // Already powered (for example by an earlier run): nothing to build.
    const g0 = await h.closeGui();
    if (g0.ok && (await h.select(cons)).ok) {
      const st = (await senses.hovered(h.bridge, h.name))?.status ?? null;
      if (st && !UNPOWERED.test(st)) { statuses[o.consumer.name] = st; notes.push('the ' + o.consumer.name + ' already shows power (' + st + '): nothing built, nothing changed'); return { ok: true, ...summary() }; }
    }

    // 0. what stands. Only what this player knows or sees is looked at: (a) the pumps, boilers and engines it remembers (it
    // walks to each and reads the screen there), (b) what the screen shows where it stands, (c) pumps the shore search's map
    // look showed (lookShore may return them). Nothing else is read: a plant it has never seen or been told of is not found.
    const P = await protos(h.bridge, ['offshore-pump', 'boiler', 'steam-engine', 'small-electric-pole']);
    if (!P['offshore-pump'] || !P.boiler || !P['steam-engine'] || !poleFor) return fail('this game has no steam power prototypes');
    const proto = { pump: P['offshore-pump'], boiler: P.boiler, engine: P['steam-engine'] };
    const free = async (tiles: Pos[]) => (await canPlace(h.bridge, h.name, tiles.map((t) => ({ name: 'character', position: t, direction: 'north' as Dir })))).map((x) => x.ok);
    const inBox = (b: Box, p: Pos, margin = 0) => p.x >= b.left_top.x + margin && p.x <= b.right_bottom.x - margin && p.y >= b.left_top.y + margin && p.y <= b.right_bottom.y - margin;
    type Read = { box: Box; pumps: Entity[]; parts: Entity[]; poles: Pos[] };
    /**
     * What the screen shows now (the box from the view sense, about 80 x 45 tiles at zoom 1 on a 1280 x 720 window: the plant
     * round its pump, PLANT_NEAR = 14 tiles each way, fits when the character is within about 25 tiles of the pump). Pump, boiler
     * and engine are read apart from poles and pipes, so many poles cannot cut off a pump; a read that hit its limit says so.
     */
    const readScreen = async (): Promise<{ ok: true; read: Read } | { ok: false; reason: string }> => {
      const v = await h.view();
      const a = h.toWorld({ x: 0, y: 0 }, v), c = h.toWorld({ x: h.window.w, y: h.window.h }, v);
      const box: Box = { left_top: a, right_bottom: c };
      const radius = Math.hypot(c.x - a.x, c.y - a.y) / 2 + 1;
      const mid = sq(box);
      // The circle round the screen centre reaches past the screen corners. Ask for more than the circle can hold (one entity
      // per tile at most), so off-screen entities cannot crowd screen ones out of the nearest-first result; keep what is on
      // screen, and only then check the limit: a read is cut short only when the screen itself holds that many.
      const ask = Math.ceil(Math.PI * radius * radius);
      const on = (e: Entity) => inBox(box, e.position);
      const mains = (await h.nearby(radius, { center: mid, names: ['offshore-pump', 'boiler', 'steam-engine'], limit: ask, resources: false })).filter(on);
      if (mains.length >= MAIN_LIMIT) return { ok: false, reason: 'the look at the screen hit its limit of ' + MAIN_LIMIT + ' pumps, boilers and engines, so it may have missed some: move to a quieter place and call setup_power again' };
      const small = (await h.nearby(radius, { center: mid, names: ['small-electric-pole', 'pipe'], limit: ask, resources: false })).filter(on);
      if (small.length >= SMALL_LIMIT) return { ok: false, reason: 'the look at the screen hit its limit of ' + SMALL_LIMIT + ' poles and pipes, so it may have missed some: move to a quieter place and call setup_power again' };
      return { ok: true, read: { box, pumps: mains.filter((e) => e.name === 'offshore-pump'), parts: [...mains, ...small.filter((e) => e.name === 'pipe')].filter((e) => e.name !== 'offshore-pump'),
        poles: small.filter((e) => e.name === 'small-electric-pole').map((e) => e.position) } };
    };

    /** Hand-crafts what the bag lacks of these (the game queues the parts they need itself), waiting for the queue within CRAFT_MS and the time left. */
    const craftShort = async (want: Record<string, number>) => {
      if (!h.craft) return;
      let any = false;
      for (const [item, n] of Object.entries(want)) {
        const short = n - have(item);
        if (short <= 0 || !CRAFTABLE.has(item)) continue;
        const r = await h.craft(item, short);
        if (r.ok) { crafted.push(item + ' x' + short); any = true; } else cannot.push(item + ': ' + r.reason);
      }
      if (!any) return;
      const until = Math.min(now() + CRAFT_MS, t0 + o.maxSeconds * 1000 - 3000);
      for (;;) {
        bag = await h.self();
        if (!(bag.crafting ?? []).length || now() >= until) break;
        await pause(500);
      }
    };
    /** Crafts what the plant still needs of its parts and the poles; the one-line "missing ..." when the bag cannot cover it. */
    const stock = async (parts: Entity[], hasPump: boolean, poles: number): Promise<string | null> => {
      const need: Record<string, number> = { 'offshore-pump': hasPump ? 0 : 1, boiler: parts.some((e) => e.name === 'boiler') ? 0 : 1,
        'steam-engine': Math.max(0, engines - parts.filter((e) => e.name === 'steam-engine').length) };
      await craftShort({ ...need, 'small-electric-pole': have('small-electric-pole') + poles < 1 ? POLES_ASKED : 0 });
      return missingLine(need, have, have('small-electric-pole') + poles,
        ((crafted.length ? 'Crafted: ' + crafted.join(', ') + '. ' : '') + (cannot.length ? 'Could not craft: ' + cannot.join('; ') + '.' : '')).trim());
    };

    // The character's own body blocks a build (red under it, and a place fails): it never stands where the plant will be.
    const stepAway = async (spot: ShoreSpot): Promise<string | null> => {
      const m = await h.self();
      if (!m.position || dist(m.position, spot.position) >= CLEAR_OF) return null;
      const v = vec(spot.direction);
      const cands = [CLEAR_OF + 1, CLEAR_OF + 2, CLEAR_OF + 3, CLEAR_OF].map((k) => ({ x: Math.floor(spot.position.x - v.x * k) + 0.5, y: Math.floor(spot.position.y - v.y * k) + 0.5 }));
      const ok = await free(cands);
      const to = cands.find((_, i) => ok[i]);
      if (!to) return null;
      const w = await walk(to, 1);
      return w.ok ? null : 'walking away from the build site: ' + w.reason;
    };

    // A layout that fits at these shore spots: the one that keeps most of what stands (parts); else the first spot (nearest the consumer) whose missing pieces are all green.
    const stands = (pc: Piece, list: Entity[]) => list.find((e) => e.name === pc.name && near(e.position, pc.position, 0.35) && facingProblem(pc.name, pc.direction, e.direction) === null);
    type Chosen = { spot: ShoreSpot; pieces: Piece[]; matched: number };
    const planFor = async (spots: ShoreSpot[], parts: Entity[], pump?: Entity): Promise<{ chosen: Chosen } | { why: string } | { stop: PowerResult }> => {
      const standingParts = parts.filter((e) => e.name === 'boiler' || e.name === 'steam-engine' || e.name === 'pipe');
      let chosen: Chosen | null = null;
      for (const spot of spots) {
        for (const pipes of [0, 1, 2]) {
          for (const pieces of layouts(proto, spot, cons.position, engines, pipes).slice(0, 6)) {
            if (left() <= 0) return { stop: await outOfTime('looking for a layout') };
            const mine = pieces.map((x) => !!stands(x, standingParts));
            const g = await canPlace(h.bridge, h.name, pieces.filter((x, i) => x.name !== 'pipe' && !mine[i]));
            const pipesMissing = pieces.filter((x, i) => x.name === 'pipe' && !mine[i]).length;
            if (!g.every((x) => x.ok) || (pipesMissing > 0 && have('pipe') < pipesMissing && !h.craft)) continue;
            const matched = mine.filter(Boolean).length;
            if (!chosen || matched > chosen.matched) chosen = { spot, pieces, matched };
          }
          if (chosen && (!standingParts.length || chosen.matched >= standingParts.length)) break;
        }
        if (chosen) break;
      }
      // standing boilers and engines that do not join: named, with where the plant wants them
      const used = (e: Entity) => !!chosen && chosen.pieces.some((x) => x.name === e.name && near(e.position, x.position, 0.35) && facingProblem(x.name, x.direction, e.direction) === null);
      const strays = standingParts.filter((e) => (e.name === 'boiler' || e.name === 'steam-engine') && !used(e));
      if (pump && strays.length) {
        const at = (e: Entity) => e.position.x + ',' + e.position.y;
        if (!chosen) {
          // a stray that sits where a layout would go is what blocks it
          const wanted = spots.flatMap((spot) => [0, 1, 2].flatMap((pipes) => layouts(proto, spot, cons.position, engines, pipes).slice(0, 6).flat()));
          const blocking = strays.filter((e) => wanted.some((x) => overlaps(boxAt(x.name === 'pipe' ? pipeProto : x.name === 'boiler' ? proto.boiler : proto.engine, x.position, x.direction), e.box)));
          if (blocking.length) return { why: 'no layout fits: ' + blocking.map((e) => 'pick up the ' + e.name + ' at ' + at(e)).join('; ') + ' (it stands where the plant goes), then call setup_power again' };
        } else {
          const ideal = layouts(proto, spots[0], cons.position, engines, 0)[0] ?? [];
          const want = (name: string) => { const x = ideal.find((p) => p.name === name); return x ? ' (at ' + x.position.x + ',' + x.position.y + ' facing ' + x.direction + ' it would join)' : ''; };
          // a stray is a problem when no piece of its kind of the chosen layout stands: building another would leave two
          const fatal = strays.filter((e) => !chosen!.pieces.some((x) => x.name === e.name && stands(x, parts)));
          if (fatal.length) {
            const list = fatal.map((e) => 'the ' + e.name + ' at ' + at(e) + ' facing ' + (dirOf(e.direction) ?? e.direction) + ' does not join the pump at ' + pump.position.x + ',' + pump.position.y + want(e.name)).join('; ');
            return { why: list + '. Pick it up (pick_up_entity) and call setup_power again, or place it where it joins' };
          }
          notes.push(...strays.map((e) => 'unused: the ' + e.name + ' at ' + at(e) + ' is not part of the plant; pick it up if you do not need it'));
        }
      }
      return chosen ? { chosen } : { why: 'no layout fits: pump, boiler and engine are blocked at every shore spot tried' };
    };

    let chosen = null as Chosen | null;
    let standPump: Entity | undefined;
    let standingParts: Entity[] = [];
    let poleSpots: Pos[] = [];
    const tried: string[] = []; // each pump looked at, and why it was not used
    const pumpsDone: Pos[] = [];
    /** Every pump in this read, nearest the consumer first: the first with a layout that fits is the plant. Returns a result when the call must end. */
    const considerRead = async (first: Read): Promise<PowerResult | null> => {
      for (const pump of [...first.pumps].sort((a, b) => dist(a.position, cons.position) - dist(b.position, cons.position))) {
        if (chosen) return null;
        if (pumpsDone.some((q) => near(q, pump.position, 0.5))) continue;
        pumpsDone.push(pump.position);
        const where = 'the offshore-pump at ' + pump.position.x + ',' + pump.position.y;
        let rd = first;
        const reachBox: Box = { left_top: { x: pump.position.x - PLANT_NEAR, y: pump.position.y - PLANT_NEAR }, right_bottom: { x: pump.position.x + PLANT_NEAR, y: pump.position.y + PLANT_NEAR } };
        if (!inBox(rd.box, reachBox.left_top) || !inBox(rd.box, reachBox.right_bottom)) {
          // the plant may reach past the screen's edge: stand at the pump and look again
          const w = await walk(pump.position, 4);
          if (!w.ok) { if (left() <= 0) return outOfTime('walking to the pump'); tried.push(where + ': walking there failed: ' + w.reason); continue; }
          const again = await readScreen();
          if (!again.ok) return fail(again.reason);
          rd = again.read;
          if (!inBox(rd.box, reachBox.left_top) || !inBox(rd.box, reachBox.right_bottom)) notes.push('the screen is smaller than 14 tiles round the pump at ' + pump.position.x + ',' + pump.position.y + ': only what is on screen was looked at');
        }
        const dir = dirOf(pump.direction);
        if (!dir) { tried.push(where + ' faces ' + pump.direction + ', not a straight way: pick it up (pick_up_entity) and call setup_power again'); continue; }
        const parts = rd.parts.filter((e) => dist(e.position, pump.position) <= PLANT_NEAR);
        const lack = await stock(parts, true, rd.poles.length);
        if (lack) return fail(lack);
        const plan = await planFor([{ position: pump.position, direction: dir }], parts, pump);
        if ('stop' in plan) return plan.stop;
        if ('why' in plan) { tried.push(where + ': ' + plan.why); continue; }
        chosen = plan.chosen; standPump = pump; standingParts = parts.filter((e) => e.name === 'boiler' || e.name === 'steam-engine' || e.name === 'pipe'); poleSpots = rd.poles;
      }
      return null;
    };
    /** Walks to a known place of a pump, boiler or engine (unless the screen shows it already) and looks at the plant there. */
    const visit = async (site: { name: string; position: Pos }, here: Read): Promise<PowerResult | null> => {
      let rd = here;
      if (!inBox(here.box, site.position, 2)) {
        const w = await walk(site.position, 4);
        if (!w.ok) { if (left() <= 0) return outOfTime('walking to the ' + site.name + ' at ' + site.position.x + ',' + site.position.y); tried.push('the ' + site.name + ' at ' + site.position.x + ',' + site.position.y + ': walking there failed: ' + w.reason); return null; }
        const r = await readScreen();
        if (!r.ok) return fail(r.reason);
        rd = r.read;
      }
      if (!rd.pumps.length && !rd.parts.some((e) => e.name === site.name && near(e.position, site.position, 1))) notes.push('the ' + site.name + ' at ' + site.position.x + ',' + site.position.y + ' is no longer there');
      return considerRead(rd);
    };
    const here = await readScreen();
    if (!here.ok) return fail(here.reason);
    const sites: { name: string; position: Pos }[] = [];
    for (const s of [...(o.remembered ?? [])].sort((a, b) => dist(a.position, cons.position) - dist(b.position, cons.position))) if (!sites.some((q) => dist(q.position, s.position) <= PLANT_NEAR)) sites.push(s);
    for (const s of sites) { const r = await visit(s, here.read); if (r) return r; if (chosen) break; }
    if (!chosen) { const r = await considerRead(here.read); if (r) return r; }

    // 1. no plant that fits: a shore, one in view; when there is none, look for one near here (the shore look) and walk to it
    let spots: ShoreSpot[] = [];
    if (!chosen) {
      const lack = await stock([], false, 0);
      if (lack) return fail(lack);
      const inView = async () => {
        const v = await h.view();
        const a = h.toWorld({ x: 0, y: 0 }, v), c = h.toWorld({ x: h.window.w, y: h.window.h }, v);
        return shoreSpots(h.bridge, h.name, { left_top: a, right_bottom: c }, cons.position, 24);
      };
      /** Of the spots in view, the nearest few that have a standing tile the character can path to (all of them when no planner is given); not where a pump already was tried. */
      const reachable = async (list: ShoreSpot[]): Promise<ShoreSpot[]> => {
        const fresh = list.filter((s) => !pumpsDone.some((q) => dist(q, s.position) < 3));
        if (!o.reach) return fresh;
        const out: ShoreSpot[] = [];
        for (const s of fresh.slice(0, SPOTS_TRIED)) {
          if (left() <= 0) break;
          for (const stand of standCandidates(s)) if ((await o.reach(stand)) !== null) { out.push(s); break; }
        }
        return out;
      };
      const seen = async () => {
        const f = await inView();
        return { ...f, spots: await reachable(f.spots) };
      };
      let found = await seen();
      let noWay = '';
      for (let walks = 0; !found.spots.length && !chosen && o.lookShore && walks < SHORE_WALKS && left() >= SHORE_MIN_MS; walks++) {
        const look = await o.lookShore(cons.position, Math.min(SHORE_MAX_MS, left()));
        if (!look.ok) { noWay = look.reason; break; }
        // (c) pumps the map look showed: walk to each and read the screen there
        for (const s of look.pumps ?? []) { const r = await visit(s, here.read); if (r) return r; if (chosen) break; }
        if (chosen) break;
        const open = look.spots.filter((s) => !pumpsDone.some((q) => dist(q, s.position) < 3));
        if (!open.length) { noWay = look.advice ?? ''; break; }
        const w = await walk(open[0].stand, 1.5);
        if (!w.ok && left() <= 0) return outOfTime('walking to the shore');
        if (!w.ok) return fail('walking to the shore at ' + open[0].stand.x + ',' + open[0].stand.y + ': ' + w.reason);
        found = await seen();
      }
      if (!chosen) {
        const no = (why: string) => fail(tried.length ? tried.join('; ') + '. No other shore: ' + why : why);
        if (left() <= 0) return outOfTime('looking for a shore');
        if (!found.spots.length && !noWay && o.lookShore && left() < SHORE_MIN_MS) return outOfTime('looking for a shore');
        if (!found.spots.length) return no(noWay ? 'no water in view or charted near: ' + noWay : found.water === 0 ? 'no water in view or charted near: walk toward water (look_map) and call setup_power again' : 'water in view but no free shore for a pump you can walk to');
        spots = found.spots.slice(0, SPOTS_TRIED);
        const aside = await stepAway(spots[0]);
        if (aside) return left() <= 0 ? outOfTime('stepping away from the build site') : fail(aside);
        const plan = await planFor(spots, [], undefined);
        if ('stop' in plan) return plan.stop;
        if ('why' in plan) return no(plan.why);
        chosen = plan.chosen;
      }
    }
    if (!chosen) return fail('no layout fits'); // not reached: every way out above returns
    const pumpBox = boxAt(proto.pump, chosen.spot.position, chosen.spot.direction);
    const boxes = chosen.pieces.map((x) => boxAt(x.name === 'pipe' ? pipeProto : x.name === 'boiler' ? proto.boiler : proto.engine, x.position, x.direction));
    const engineBoxes = chosen.pieces.map((x, i) => (x.name === 'steam-engine' ? boxes[i] : null)).filter((b): b is Box => !!b);

    // 3. poles: the standing ones joined to an engine are used
    const supply = poleFor.supplyArea ?? 2.5;
    const poles = await polePath({ engines: engineBoxes, consumer: cons.box, keepOut: [pumpBox, ...boxes], supply, existing: poleSpots },
      async (tiles) => (await canPlace(h.bridge, h.name, tiles.map((t) => ({ name: 'small-electric-pole', position: t, direction: 'north' as Dir })))).map((x) => x.ok));
    if (left() <= 0) return outOfTime('planning the poles');
    if (!poles) return fail('no pole path from the engine to the consumer: blocked or too far');
    // what the bag must hold for the rest: pipes and poles are crafted when short
    const piecesToPlace = chosen.pieces.filter((x) => !stands(x, standingParts));
    const bagNeed: Record<string, number> = { pipe: piecesToPlace.filter((x) => x.name === 'pipe').length, 'small-electric-pole': poles.length };
    await craftShort(bagNeed);
    for (const [item, n] of Object.entries(bagNeed)) if (have(item) < n) return fail('missing ' + item + ': have ' + have(item) + ', need ' + n + '. Still to craft or collect: ' + item + ' x' + (n - have(item)) + '. ' + (crafted.length ? 'Crafted: ' + crafted.join(', ') + '. ' : '') + (cannot.length ? 'Could not craft: ' + cannot.join('; ') + '. ' : '') + 'Then call setup_power again.');

    // 4. build, in the order the water flows; each piece that already stands there is kept
    const build: Piece[] = [{ name: 'offshore-pump', position: chosen.spot.position, direction: chosen.spot.direction }, ...chosen.pieces,
      ...poles.map((p) => ({ name: 'small-electric-pole', position: p, direction: 'north' as Dir }))];
    plan = build;
    // The character's own body blocks a build: it steps off the plant's tiles before a piece goes down. Where it stands otherwise
    // (reach, on screen, clear of the panels) is Player.place's own standing (standForClick).
    const all = [pumpBox, ...boxes, ...poles.map((q) => ({ left_top: { x: q.x - 0.5, y: q.y - 0.5 }, right_bottom: { x: q.x + 0.5, y: q.y + 0.5 } }))]; // poles too: standing on a pole's tile fails its placement (seen live: pole at -71.5,18.5 with the character at -71.76,18.29)
    const onPlant = (p: Pos) => all.some((b) => p.x > b.left_top.x - 0.9 && p.x < b.right_bottom.x + 0.9 && p.y > b.left_top.y - 0.9 && p.y < b.right_bottom.y + 0.9);
    const stepOff = async (): Promise<string | null> => {
      const m = await h.self();
      if (!m.position || !onPlant(m.position)) return null;
      const grid: Pos[] = [];
      for (let dx = -5; dx <= 5; dx++) for (let dy = -5; dy <= 5; dy++) {
        const p = { x: Math.floor(m.position.x) + dx + 0.5, y: Math.floor(m.position.y) + dy + 0.5 };
        if (!onPlant(p)) grid.push(p);
      }
      grid.sort((a, b) => dist(a, m.position!) - dist(b, m.position!));
      const okTiles = await free(grid.slice(0, 40));
      const to = grid.slice(0, 40).find((_, i) => okTiles[i]);
      if (!to) return 'no free tile to step to off the plant at ' + chosen!.spot.position.x + ',' + chosen!.spot.position.y;
      const w = await walk(to, 0.8);
      return w.ok ? null : 'stepping off the plant: ' + w.reason;
    };
    const entities: Record<string, Entity> = {};
    const count: Record<string, number> = {};
    for (const piece of build) {
      if (left() <= 0) return outOfTime('building');
      const there = (await h.nearby(0.6, { center: piece.position, names: [piece.name], limit: 1 }))[0];
      let e = there;
      // Record first, verify second: whatever stands in the world is reported, also when it is not as planned.
      const record = (en: Entity, state?: string) => {
        (there ? stood : placed).push({ name: piece.name, position: en.position, direction: dirOf(en.direction) ?? piece.direction, ...(state ? { state } : {}) });
        count[piece.name] = (count[piece.name] ?? 0) + 1;
        entities[piece.name + (piece.name === 'steam-engine' ? count[piece.name] : '')] = en;
      };
      if (!e) {
        const off = await stepOff();
        if (off) return left() <= 0 ? outOfTime('stepping off the plant') : fail(off);
        let r: Awaited<ReturnType<PowerHands['place']>>;
        try { r = await h.place(piece.name, piece.position, { direction: piece.name === 'steam-engine' ? engineFacing(piece.direction) : piece.direction }); } catch (err) {
          // stopped while placing: the click may have been sent already, so what stands there now is reported
          const up = err instanceof Cancelled ? (await h.nearby(0.6, { center: piece.position, names: [piece.name], limit: 1 }).catch(() => []))[0] : undefined;
          if (up) record(up);
          throw err;
        }
        if (!r.ok) {
          const left = (r as { entity?: Entity }).entity; // placed, but the turn failed
          if (left) record(left, r.reason);
          return fail(piece.name + ' at ' + piece.position.x + ',' + piece.position.y + ': ' + r.reason);
        }
        e = r.entity;
      }
      if (piece.name !== 'small-electric-pole' && piece.name !== 'pipe' && !near(e.position, piece.position, 0.3)) {
        record(e, 'not where planned');
        return fail(piece.name + ' stands at ' + e.position.x + ',' + e.position.y + ', not ' + piece.position.x + ',' + piece.position.y + ': its connections do not line up');
      }
      const bad = facingProblem(piece.name, piece.direction, e.direction);
      record(e, bad ?? undefined);
      if (bad) return fail(piece.name + ' at ' + e.position.x + ',' + e.position.y + ' ' + bad + ': its connections do not line up');
    }

    // 5. fuel: back to the boiler when the poles led away from it
    const boiler = entities.boiler;
    const walkNear = async (pos: Pos): Promise<string | null> => {
      const m = await h.self();
      if (!m.position || dist(m.position, pos) <= 8) return null;
      const w = await walk(pos, 3);
      return w.ok ? null : `walking to ${pos.x},${pos.y}: ${w.reason}`;
    };
    const away = await walkNear(boiler.position);
    if (away) return left() <= 0 ? outOfTime('walking back to the boiler') : fail(away);
    if (left() <= 0) return outOfTime('fuelling the boiler');
    // The coal in the bag is put in, however little (even none): missing coal never stops the build, it is the one next step.
    bag = await h.self();
    const coal = Math.min(fuel.count, have(fuel.item));
    let fed = 0;
    if (coal > 0) {
      const ins = await h.insertInto(boiler, fuel.item, coal);
      if (!ins.ok) return fail(`fuel: ${ins.reason}`);
      fed = ins.moved;
    }
    fuelled = true;
    const dry = (what: string | null) => !what || /no_fuel/.test(what);
    if (fed < fuel.count) notes.push('the boiler got ' + fed + ' ' + fuel.item + ' (asked ' + fuel.count + ')');

    // 6. look: boiler and engine where they stand, then the consumer twice (walking to it when it is away)
    const status = async (e: { name: string; position: Pos }): Promise<string | null> => {
      const g = await h.closeGui();
      if (!g.ok) return null;
      if (await walkNear(e.position)) return null;
      const s = await h.select(e);
      if (!s.ok) return null;
      return (await senses.hovered(h.bridge, h.name))?.status ?? null;
    };
    await pause(1000);
    statuses.boiler = await status(boiler);
    if (coal === 0 && dry(statuses.boiler)) {
      // nothing to burn: say the one next step instead of waiting for power that cannot come
      next = 'plant built and connected; the boiler has 0 ' + fuel.item + ': put ' + fuel.item + ' in the boiler at ' + boiler.position.x + ', ' + boiler.position.y + ' (insert_into), then look at the ' + o.consumer.name + ' for power';
      notes.push(next);
      return { ok: true, ...summary() };
    }
    statuses.engine = await status(entities['steam-engine1']);
    let lastOk = false;
    while (left() > 0) {
      statuses[o.consumer.name] = await status(cons);
      const powered = !!statuses[o.consumer.name] && !UNPOWERED.test(statuses[o.consumer.name]!);
      if (powered && lastOk) return { ok: true, ...summary() };
      lastOk = powered;
      await pause(powered ? 1500 : 1000);
    }
    if (left() <= 0) return outOfTime(`checking power (engine ${statuses.engine}, boiler ${statuses.boiler}, ${o.consumer.name} ${statuses[o.consumer.name]}); everything is built and fuelled`);
    return fail(`the ${o.consumer.name} is not powered (engine ${statuses.engine}, boiler ${statuses.boiler}, ${o.consumer.name} ${statuses[o.consumer.name]})`);
  } catch (err) {
    if (err instanceof Cancelled) {
      const r = await fail(err.message + (placed.length || stood.length ? '' : '. Nothing was built yet: call setup_power again'));
      return r.ok ? r : { ...r, interrupted: err.why };
    }
    return fail(`error: ${(err as Error).message}`);
  }
}
