// Routine power (plain code, no model): steam power from an offshore pump to a consumer, as a player builds it.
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
import { dirOf, boxAt, canPlace, connections, joinTo, overlaps, shoreSpots, protos, target, type Conn, type Dir, type Proto, type ShoreSpot } from '../build.ts';

export const POWER = { name: 'power', version: 3 } as const;

export type PowerHands = Pick<Player, 'self' | 'view' | 'toWorld' | 'nearby' | 'place' | 'insertInto' | 'select' | 'closeGui' | 'clearCursor' | 'releaseAll' | 'walkTo' | 'bridge' | 'name' | 'window'>;
export type PowerOptions = {
  /** The entity to power (a lab): its name and position as the look at the area shows them. */
  consumer: { name: string; position: Pos };
  engines?: number; // 1 or 2 steam engines
  fuel?: { item: string; count: number };
  maxSeconds: number;
  now?: () => number;
  /** The shore look (what a player sees of the water near a point); used when no shore is on screen, to walk to the nearest. */
  lookShore?: (near: Pos, maxMs: number) => Promise<Result<{ spots: { position: Pos; direction: Dir; stand: Pos }[]; advice?: string }>>;
  /** Tiles to walk from here to a tile, or null when there is no way on foot (the path planner). A shore with no way to its stand tile is never chosen. */
  reach?: (stand: Pos) => Promise<number | null>;
};
export type Piece = { name: string; position: Pos; direction: Dir };
/** What stands in the world: where and facing which way it really is, and `state` when it is not as planned. */
export type Placed = Piece & { state?: string };
type Summary = { routine: string; version: number; seconds: number; placed: Placed[]; statuses: Record<string, string | null> };
export type PowerResult = ({ ok: true } & Summary) | ({ ok: false; reason: string } & Summary);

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

/** What to craft, in one line, when the bag lacks parts: every missing item with how many more, and to call again afterwards. */
export function missingLine(need: Record<string, number>, have: (item: string) => number, poles: number): string | null {
  const missing = Object.entries(need).filter(([item, n]) => have(item) < n);
  const short: [string, number][] = missing.map(([item, n]) => [item, n - have(item)]);
  if (poles < POLES_ASKED && (short.length || poles < 1)) short.push(['small-electric-pole', POLES_ASKED - poles]); // one pole is enough to start: the exact count is checked once the path is known
  if (!short.length) return null;
  const head = missing.length ? `missing ${missing[0][0]}: have ${have(missing[0][0])}, need ${missing[0][1]}. ` : 'missing small-electric-pole: have 0, need at least 1. ';
  return `${head}Still to craft or collect: ${short.map(([item, n]) => `${item} x${n}`).join(', ')}. Then call setup_power again.`;
}

/** A piece's built facing against the planned one: null when it is right (see facingAccepted), else what is wrong. Poles and pipes have none. */
export function facingProblem(name: string, want: Dir, built: number): string | null {
  if (name === 'small-electric-pole' || name === 'pipe') return null;
  const got = dirOf(built);
  if (!got) return `faces ${built}, not ${want}`;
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
 * Greedy: always the free tile nearest the consumer within reach. Returns null when it cannot get closer.
 */
export async function polePath(
  o: { engines: Box[]; consumer: Box; keepOut: Box[]; supply: number; wire?: number; max?: number },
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
  // first pole: covers an engine, nearest the consumer
  const first: Pos[] = [];
  for (const e of o.engines) first.push(...tilesAround(sq(e), 5).filter((p) => covers(p, o.supply, e)));
  first.sort((a, b) => dist(a, target) - dist(b, target));
  let cur = await pickFree(first);
  if (!cur) return null;
  const chain = [cur];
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
  const placed: Placed[] = [];
  const statuses: Record<string, string | null> = {};
  const summary = (): Summary => ({ routine: POWER.name, version: POWER.version, seconds: Math.round((now() - t0) / 100) / 10, placed, statuses });
  let plan: Piece[] = []; // what is to be built, once the layout is chosen
  let fuelled = false;
  const fail = async (reason: string): Promise<PowerResult> => {
    await h.releaseAll().catch(() => {});
    await h.clearCursor().catch(() => {});
    return { ok: false, reason: placed.length ? `${reason}. ${handFinish()}` : reason, ...summary() };
  };
  /** After a piece is placed a retry cannot work (the bag no longer holds it, the spot is taken): list it and send the player to finish by hand. */
  const handFinish = (): string => {
    const standing = (b: Piece) => placed.some((p) => p.name === b.name && near(p.position, b.position, 0.6));
    const missing = plan.filter((b) => !standing(b)).map((b) => `${b.name} at ${b.position.x},${b.position.y}`);
    if (!fuelled) missing.push('fuel in the boiler');
    const built = placed.map((p) => `${p.name} at ${p.position.x},${p.position.y}`).join(', ');
    return `Built: ${built}. Remaining: ${missing.length ? missing.join(', ') : 'nothing'}. Finish by hand: place the missing pieces next to the built ones, insert coal into the boiler, look at the lab. Do not call setup_power again.`;
  };
  try {
    const engines = o.engines ?? 1;
    const fuel = o.fuel ?? { item: 'coal', count: 10 };
    if (!(engines === 1 || engines === 2)) return fail('engines must be 1 or 2');
    if (!(o.maxSeconds > 0)) return fail('maxSeconds must be positive');
    const left = () => o.maxSeconds * 1000 - (now() - t0);
    const pause = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, Math.min(ms, left()))));
    /** The time is up: say what stands, what is missing and what to do. A walk or a wait never runs past the time left. */
    const outOfTime = (what: string): Promise<PowerResult> => {
      const head = `out of time after ${Math.round((now() - t0) / 100) / 10} s while ${what}`;
      // nothing placed: a retry starts clean; otherwise fail() adds what stands and the by-hand finish
      return fail(placed.length ? head : `${head}. Built: nothing. Missing: offshore-pump, boiler, steam-engine, small-electric-pole. Call setup_power again.`);
    };
    /** Walk with the time left as the limit (60 s at most). */
    const walk = async (pos: Pos, tol: number): Promise<Result<{ position: Pos }>> => {
      const ms = Math.min(60000, Math.floor(left()));
      return ms > 0 ? h.walkTo(pos, tol, ms) : { ok: false, reason: 'timeout' };
    };
    const me = await h.self();
    if (!me.reach) return fail('no character');
    const have = (item: string) => me.inventory.filter((i) => i.name === item).reduce((a, i) => a + i.count, 0) + (me.cursor?.name === item ? me.cursor.count : 0);
    const need: Record<string, number> = { 'offshore-pump': 1, boiler: 1, 'steam-engine': engines, [fuel.item]: fuel.count };
    const poleFor = (await protos(h.bridge, ['small-electric-pole']))['small-electric-pole'];
    const [cons] = await h.nearby(0.6, { center: o.consumer.position, names: [o.consumer.name], limit: 1 });
    if (!cons) return fail(`consumer ${o.consumer.name} not found at that position`);
    // Already powered (for example by an earlier run): nothing to build.
    const g0 = await h.closeGui();
    if (g0.ok && (await h.select(cons)).ok) {
      const st = (await senses.hovered(h.bridge, h.name))?.status ?? null;
      if (st && !UNPOWERED.test(st)) { statuses[o.consumer.name] = st; return { ok: true, ...summary() }; }
    }
    const lack = missingLine(need, have, have('small-electric-pole'));
    if (lack) return fail(lack);
    const P = await protos(h.bridge, ['offshore-pump', 'boiler', 'steam-engine', 'small-electric-pole']);
    if (!P['offshore-pump'] || !P.boiler || !P['steam-engine'] || !poleFor) return fail('this game has no steam power prototypes');
    const proto = { pump: P['offshore-pump'], boiler: P.boiler, engine: P['steam-engine'] };

    // 1. a shore in view; when there is none, look for one near here (the shore look) and walk to it
    const inView = async () => {
      const v = await h.view();
      const a = h.toWorld({ x: 0, y: 0 }, v), c = h.toWorld({ x: h.window.w, y: h.window.h }, v);
      return shoreSpots(h.bridge, h.name, { left_top: a, right_bottom: c }, cons.position, 24);
    };
    /** Of the spots in view, the nearest few that have a standing tile the character can path to (all of them when no planner is given). */
    const reachable = async (spots: ShoreSpot[]): Promise<ShoreSpot[]> => {
      if (!o.reach) return spots;
      const out: ShoreSpot[] = [];
      for (const s of spots.slice(0, SPOTS_TRIED)) {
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
    for (let walks = 0; !found.spots.length && o.lookShore && walks < SHORE_WALKS && left() >= SHORE_MIN_MS; walks++) {
      const look = await o.lookShore(cons.position, Math.min(SHORE_MAX_MS, left()));
      if (!look.ok) { noWay = look.reason; break; }
      if (!look.spots.length) { noWay = look.advice ?? ''; break; }
      const w = await walk(look.spots[0].stand, 1.5);
      if (!w.ok && left() <= 0) return outOfTime('walking to the shore');
      if (!w.ok) return fail(`walking to the shore at ${look.spots[0].stand.x},${look.spots[0].stand.y}: ${w.reason}`);
      found = await seen();
    }
    if (left() <= 0 || (!found.spots.length && !noWay && o.lookShore && left() < SHORE_MIN_MS)) return outOfTime('looking for a shore');
    if (!found.spots.length) return fail(noWay ? `no water in view or charted near: ${noWay}` : found.water === 0 ? 'no water in view or charted near: walk toward water (look_map) and call setup_power again' : 'water in view but no free shore for a pump you can walk to');

    // 2. a layout that fits: pick the first spot (nearest the consumer) whose pump, boiler, engines are all green
    let chosen: { spot: ShoreSpot; pieces: Piece[] } | null = null;
    for (const spot of found.spots.slice(0, SPOTS_TRIED)) {
      for (const pipes of [0, 1, 2]) {
        for (const pieces of layouts(proto, spot, cons.position, engines, pipes).slice(0, 6)) {
          if (left() <= 0) return outOfTime('looking for a layout');
          const g = await canPlace(h.bridge, h.name, pieces.filter((x) => x.name !== 'pipe').map((x) => x));
          if (g.every((x) => x.ok) && (pipes === 0 || have('pipe') >= pipes)) { chosen = { spot, pieces }; break; }
        }
        if (chosen) break;
      }
      if (chosen) break;
    }
    if (!chosen) return fail('no layout fits: pump, boiler and engine are blocked at every shore spot tried');
    const pumpBox = boxAt(proto.pump, chosen.spot.position, chosen.spot.direction);
    const boxes = chosen.pieces.map((x) => boxAt(x.name === 'pipe' ? pipeProto : x.name === 'boiler' ? proto.boiler : proto.engine, x.position, x.direction));
    const engineBoxes = chosen.pieces.map((x, i) => (x.name === 'steam-engine' ? boxes[i] : null)).filter((b): b is Box => !!b);

    // 3. poles
    const supply = poleFor.supplyArea ?? 2.5;
    const poles = await polePath({ engines: engineBoxes, consumer: cons.box, keepOut: [pumpBox, ...boxes], supply },
      async (tiles) => (await canPlace(h.bridge, h.name, tiles.map((t) => ({ name: 'small-electric-pole', position: t, direction: 'north' as Dir })))).map((x) => x.ok));
    if (left() <= 0) return outOfTime('planning the poles');
    if (!poles) return fail('no pole path from the engine to the consumer: blocked or too far');
    if (have('small-electric-pole') < poles.length) return fail(`missing small-electric-pole: have ${have('small-electric-pole')}, need ${poles.length}`);

    // 4. build, in the order the water flows; each piece is skipped when it already stands there
    const build: Piece[] = [{ name: 'offshore-pump', position: chosen.spot.position, direction: chosen.spot.direction }, ...chosen.pieces,
      ...poles.map((p) => ({ name: 'small-electric-pole', position: p, direction: 'north' as Dir }))];
    plan = build;
    const entities: Record<string, Entity> = {};
    for (const piece of build) {
      if (left() <= 0) return outOfTime('building');
      const there = (await h.nearby(0.6, { center: piece.position, names: [piece.name], limit: 1 }))[0];
      let e = there;
      // Record first, verify second: whatever stands in the world is reported, also when it is not as planned.
      const record = (en: Entity, state?: string) => {
        placed.push({ name: piece.name, position: en.position, direction: dirOf(en.direction) ?? piece.direction, ...(state ? { state } : {}) });
        entities[piece.name + (piece.name === 'steam-engine' ? placed.filter((q) => q.name === piece.name).length : '')] = en;
      };
      if (!e) {
        const r = await h.place(piece.name, piece.position, { direction: piece.name === 'steam-engine' ? engineFacing(piece.direction) : piece.direction });
        if (!r.ok) {
          const left = (r as { entity?: Entity }).entity; // placed, but the turn failed
          if (left) record(left, r.reason);
          return fail(`${piece.name} at ${piece.position.x},${piece.position.y}: ${r.reason}`);
        }
        e = r.entity;
      }
      if (piece.name !== 'small-electric-pole' && piece.name !== 'pipe' && !near(e.position, piece.position, 0.3)) {
        record(e, 'not where planned');
        return fail(`${piece.name} stands at ${e.position.x},${e.position.y}, not ${piece.position.x},${piece.position.y}: its connections do not line up`);
      }
      const bad = facingProblem(piece.name, piece.direction, e.direction);
      record(e, bad ?? undefined);
      if (bad) return fail(`${piece.name} at ${e.position.x},${e.position.y} ${bad}: its connections do not line up`);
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
    const ins = await h.insertInto(boiler, fuel.item, fuel.count);
    if (!ins.ok) return fail(`fuel: ${ins.reason}`);
    fuelled = true;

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
    return fail(`error: ${(err as Error).message}`);
  }
}
