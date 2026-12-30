// Routine fix_power (plain code, no model): finds out why a machine has no power and mends it, as a player would. It hovers the
// machine, opens the map over the ground between machine and steam engine, follows the pole line there (senses.powerLines: poles,
// engines and boilers on the map just shown; where no engine is on the machine's line, the panels, accumulators, lightning rods and other
// sources on it, from readLand, are what the line is followed to), names the break and repairs it: poles across a gap or to an uncovered machine (small ones,
// made by hand when the bag holds wood and copper; else medium or big ones from the bag), coal into an empty boiler. Then it hovers the machine again; one more cause found then is
// mended in the same call. Not mended, only said: a boiler without water, a missing engine, more machines than the engines feed.
// Asked about a boiler, steam engine or offshore pump it looks at the plant itself (fix-plant.ts): fuel, water, which way the boilers stand.
// Expected situations come back as a result, never a throw; keys and the hand are released on every exit.
import type { Player } from '../player.ts';
import type { Box, Hovered, Pos, PowerLines } from '../senses.ts';
import * as senses from '../senses.ts';
import { Cancelled, rest, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import { canPlace, protos, snap } from '../build.ts';
import { boxGap, covers, reservedTiles } from '../pole-geometry.ts';
import { polePath } from './power.ts';
import { readLand } from './base-layout.ts';
import { feedKind, powerFeeds, type PowerFeed } from '../power-feed.ts';
import { Looks } from '../looks.ts';
import { fixPlant, fuelInBag, PLANT_TILES, readSteam, steamTrouble, turnWrong, type PlantCall, type SteamNet } from './fix-plant.ts';
import { beltFeeds, faultOf, noFuel, readPlant, type Lost, type Plant } from '../plant.ts';

export const FIX_POWER = { name: 'fix_power', version: 3 } as const;
export const FIX_POWER_SECONDS = 150;

export type Source = { name: string; position: Pos; network?: number };
/** What makes or keeps power besides a generator (steam engines and turbines come with the pole lines). */
const SOURCES = ['solar-panel', 'accumulator', 'lightning-rod', 'lightning-collector', 'fusion-generator', 'burner-generator'];
const STORE = 'accumulator';

export type FixHands = Pick<Player, 'self' | 'nearby' | 'place' | 'insertInto' | 'select' | 'closeGui' | 'clearCursor' | 'releaseAll' | 'walkTo' | 'bridge' | 'name' | 'craft' | 'rotateEntity' | 'click' | 'until'>;
export type FixOptions = {
  machine: { name: string; position: Pos };
  /** The map gesture (Looks.map): opens the map over the area and says which rectangle it showed. Only that rectangle is read. */
  map: (area: Box) => Promise<{ ok: true; value: { rect: Box } } | { ok: false; reason: string }>;
  /** Pumps, boilers and engines the agent remembers: the map is opened over the ground up to the nearest one. */
  remembered?: { name: string; position: Pos }[];
  /** Default: the boilers, engines and pipes on the map shown (plant.ts); tests pass their own. */
  plant?: (rect: Box) => Promise<Plant>;
  /** Default: the own sources of power but steam engines on the map shown (readLand), with their line; tests pass their own. */
  sources?: (rect: Box) => Promise<Source[]>;
  /** Default: clicks the pole and reads its electricity window (looks.power); undefined when none came up. Tests pass their own. */
  window?: (pole: { name: string; position: Pos }) => Promise<unknown>;
  /** Default: what feeds the machine's network (power-feed.ts, as that window lists it), read with the window just looked at. */
  feed?: (machine: { name: string; position: Pos }) => Promise<PowerFeed | null>;
  /** Parts of a plant the team noted as destroyed and not built again: no boiler near one is turned. A throw: none is turned at all. */
  lost?: () => Promise<Lost[]>;
  maxSeconds?: number;
  /** Between two looks at a starved steam pipe; tests pass 0. */
  gapMs?: number;
  signal?: AbortSignal;
  now?: () => number;
};
type Summary = { /** Why the machine had no power, in the order found. */ cause: string; /** What this call did about it. */ did: string[]; status: string | null; placed: { name: string; position: Pos }[]; missing?: Record<string, number>; /** Other boilers of the plant that do not run, and why. */ also?: string[]; seconds: number };
export type FixResult = ({ ok: true } & Summary) | ({ ok: false; reason: string; interrupted?: StopReason } & Summary);

const POLE = 'small-electric-pole', LARGER = ['medium-electric-pole', 'big-electric-pole', 'substation'];
/** The one planet with wood for small poles everywhere. */
const WOODED = 'nauvis';
/** Tiles kept below the wire's reach. */
const SLACK = 0.1;
/** Causes one call mends one after another (a gap, a second gap, an empty boiler). */
const MAX_ROUNDS = 6;
const MAX_NEW_POLES = 30;
/** Pole spots the game refused before the call gives up. */
const MAX_FAILED_PLACES = 2;
/** A remembered plant farther off than this is not looked for. */
const PLANT_FAR = 250;
/** Sources that run at night without an accumulator. */
const GENERATORS = ['fusion-generator', 'burner-generator'];
/** Half sides of the map squares around the machine, tried until one shows an engine. */
const MAP_HALVES = [64, 130];
/** Tiles between the character and the centre of a map area below which the map is not dragged. */
const SMALL_PAN = 10;
/** A boiler this near (tiles) to an engine is taken for its boiler. */
const BOILER_NEAR = 14;
const COAL = 20;
/** What the steam plant is made of: asked about, it is looked at itself. */
const PLANT_TYPES = new Set(['boiler', 'generator', 'offshore-pump']);
const CRAFT_MS = 30_000;
/** How long the list of destroyed parts is trusted within a call. */
const NOTED_MS = 5000;
/** Steam needs a moment after the coal, a machine after the pole. */
const WARM_MS = 20_000, SETTLE_MS = 5000;
/** Engine statuses that mean it makes no power for want of steam. */
const NO_STEAM = /no_input_fluid|no_fuel|low_temperature|fluid_ingredient_shortage/;

const r1 = (n: number) => Math.round(n * 10) / 10;
const at = (p: Pos) => `${r1(p.x)}, ${r1(p.y)}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const dot = (p: Pos): Box => ({ left_top: { x: p.x - 0.15, y: p.y - 0.15 }, right_bottom: { x: p.x + 0.15, y: p.y + 0.15 } });
const tile = (p: Pos) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? '' : 's'}`;

/**
 * The map opens centred on the character. An area whose centre is a few tiles off is widened to be centred there: a drag of less than
 * about 16 points does not move the map (measured 2.1.28: 3 tiles at zoom 0.125 and 6 at 0.0625 fail, 4 and 8 work).
 */
export function aroundMe(a: Box, me: Pos): Box {
  const c = { x: (a.left_top.x + a.right_bottom.x) / 2, y: (a.left_top.y + a.right_bottom.y) / 2 };
  if (dist(c, me) > SMALL_PAN) return a;
  const hx = Math.max(me.x - a.left_top.x, a.right_bottom.x - me.x), hy = Math.max(me.y - a.left_top.y, a.right_bottom.y - me.y);
  return { left_top: { x: me.x - hx, y: me.y - hy }, right_bottom: { x: me.x + hx, y: me.y + hy } };
}

/** Whether the hovered machine has power: on a line, not dark and not starved. */
export function hasPower(v: Hovered): boolean {
  if (/^(no_power|low_power)$/.test(v.status ?? '')) return false;
  const e = v.electric;
  return !!e && e.connected && !(e.charge === 0 && v.status !== 'working');
}

/** A kind of pole a call may set. slack: tiles kept below its reach; on: where it stands when it is put on a tile. */
type Pole = { name: string; have: number; supply: number; wire: number; slack: number; on: (p: Pos) => Pos };
type PolePos = { position: Pos };
/** The nearest pair, one pole of each list. */
export function nearestPair<T extends PolePos>(a: T[], b: T[]): { a: T; b: T; gap: number } | null {
  let best: { a: T; b: T; gap: number } | null = null;
  for (const p of a) for (const q of b) { const gap = dist(p.position, q.position); if (!best || gap < best.gap) best = { a: p, b: q, gap }; }
  return best;
}

/**
 * New poles that join two standing ones: as few as the wire allows, spread evenly over the gap, each on the free tile nearest its place.
 * When no even spread fits, the greedy path of setup_power (polePath). null: no way.
 */
export async function bridgeGap(a: Pos, b: Pos, wire: number, free: (tiles: Pos[]) => Promise<boolean[]>, /** How far a wire from a and from b reaches, when less than between two new ones. */ ends: [number, number] = [wire, wire]): Promise<Pos[] | null> {
  const need = Math.max(1, Math.ceil((dist(a, b) - ends[0] - ends[1]) / wire) + 1);
  for (let n = need; n <= Math.min(need + 1, MAX_NEW_POLES); n++) {
    const chain: Pos[] = [], all = ends[0] + ends[1] + (n - 1) * wire;
    for (let i = 1, prev = a; i <= n; i++) {
      const reach = i === 1 ? ends[0] : wire, rest = ends[1] + (n - i) * wire, part = (ends[0] + (i - 1) * wire) / all;
      const ideal = { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part };
      const cands: Pos[] = [];
      for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) {
        const p = { x: Math.floor(ideal.x) + dx + 0.5, y: Math.floor(ideal.y) + dy + 0.5 };
        if (dist(prev, p) <= reach && dist(p, b) <= rest) cands.push(p);
      }
      cands.sort((p, q) => dist(p, ideal) - dist(q, ideal));
      const ok = cands.length ? await free(cands) : [];
      const k = ok.findIndex(Boolean);
      if (k < 0) break;
      chain.push((prev = cands[k]));
    }
    if (chain.length === n) return chain;
  }
  // a last pole within 5 tiles on each axis is within 7.1 in a straight line: inside every pole's wire
  return polePath({ engines: [dot(a)], consumer: dot(b), keepOut: [], supply: 5, wire: Math.min(wire, ...ends), max: MAX_NEW_POLES, existing: [a] }, free);
}

export async function fixPower(h: FixHands, o: FixOptions): Promise<FixResult> {
  const now = o.now ?? Date.now, t0 = now();
  const maxMs = (o.maxSeconds ?? FIX_POWER_SECONDS) * 1000;
  const signal = o.signal ?? runningSignal();
  const causes: string[] = [], did: string[] = [];
  const placed: { name: string; position: Pos }[] = [];
  let status: string | null = null, missing: Record<string, number> | undefined, also: string[] | undefined;
  const summary = (): Summary => ({ cause: (causes.join('; then ') || 'not found'), did, status, placed, ...(missing ? { missing } : {}), ...(also?.length ? { also } : {}), seconds: Math.round((now() - t0) / 100) / 10 });
  const tidy = async () => { await h.releaseAll().catch(() => {}); await h.clearCursor().catch(() => {}); };
  const fail = async (reason: string): Promise<FixResult> => { await tidy(); return { ok: false, reason, ...summary() }; };
  const because = (c: string) => { if (!causes.includes(c)) causes.push(c); };
  class OutOfTime extends Error {}
  /** The time left. Every step asks it, so a stopped call ends here, between two units of work. */
  const left = () => {
    const why = stopReason(signal);
    if (why) throw new Cancelled(why);
    const ms = maxMs - (now() - t0);
    if (ms <= 0) throw new OutOfTime();
    return ms;
  };
  const who = `the ${o.machine.name} at ${at(o.machine.position)}`;

  const walkNear = async (p: Pos, within: number): Promise<string | null> => {
    const me = await h.self();
    if (!me.reach) return 'no character';
    if (dist(me.position, p) <= within) return null;
    const w = await h.walkTo(p, Math.max(2, within - 3), Math.min(60_000, left()));
    return w.ok ? null : `could not walk to ${at(p)}: ${w.reason}`;
  };
  /** Walks into sight, hovers, reads the panel. */
  const look = async (e: { name: string; position: Pos }): Promise<{ v: Hovered } | { why: string }> => {
    left();
    const g = await h.closeGui();
    if (!g.ok) return { why: g.reason };
    const w = await walkNear(e.position, 8);
    if (w) return { why: w };
    const s = await h.select(e);
    if (!s.ok) return { why: `could not look at the ${e.name} at ${at(e.position)}: ${s.reason}` };
    const v = await senses.hovered(h.bridge, h.name);
    return v && v.name === e.name && dist(v.position, e.position) < 0.5 ? { v } : { why: `could not read the ${e.name} at ${at(e.position)}` };
  };
  /** Hovers the machine until it shows power or the time given is over. */
  const lookUntil = async (e: { name: string; position: Pos }, ms: number) => {
    const end = now() + ms;
    for (;;) {
      const r = await look(e);
      if ('why' in r || hasPower(r.v) || now() >= end) return r;
      await rest(Math.min(700, left()), signal);
    }
  };

  const inBag = async (name: string): Promise<number> => { const s = await h.self(); return s.inventory.concat(s.cursor ?? []).filter((i) => i.name === name).reduce((a, i) => a + i.count, 0); };
  /** Poles in the bag for this many spots, small ones made by hand when short; the sentence about what lacks otherwise. */
  const stock = async (pole: string, n: number): Promise<string | null> => {
    const have = () => inBag(pole);
    let got = await have(), why = '';
    if (pole !== POLE) {
      if (got >= n) return null;
      missing = { [pole]: n - got };
      const none = !(await Promise.all([POLE, ...LARGER].map(inBag))).some((c) => c > 0);
      return `missing ${plural(n - got, pole)} (${none ? `you carry no pole: medium-electric-pole, big-electric-pole or substation would do; small-electric-pole needs wood` : 'small poles would need wood'})`;
    }
    for (let k = 0; k < 2 && got < n; k++) { // one craft gives two poles; the second try covers a recipe that gives one
      left();
      const c = await h.craft(POLE, Math.ceil((n - got) / 2));
      if (!c.ok) { why = String((c as { why?: string }).why ?? c.reason); break; }
      const end = now() + CRAFT_MS;
      while (now() < end && (await h.self()).crafting.length) await rest(Math.min(300, left()), signal);
      const after = await have();
      if (after > got) did.push(`made ${plural(after - got, POLE)} by hand`);
      got = after;
    }
    if (got >= n) return null;
    missing = { [POLE]: n - got };
    return `missing ${plural(n - got, POLE)} (one craft of 1 wood and copper cable makes 2)${why ? `: ${why}` : ''}`;
  };

  const refused = new Set<string>(); // tiles where the game did not let a pole stand
  /** Puts the poles down in order. undefined: all stand, or one spot was refused and another way is to be planned. */
  const placeAll = async (pole: string, spots: Pos[]): Promise<string | undefined> => {
    const lack = await stock(pole, spots.length);
    if (lack) return lack;
    for (const p of spots) {
      const w = await walkNear(p, 7);
      if (w) return w;
      left();
      const r = await h.place(pole, p);
      if (r.ok) { placed.push({ name: pole, position: r.entity.position }); did.push(`placed a ${pole} at ${at(r.entity.position)}`); continue; }
      refused.add(tile(p));
      if ((r as { refused?: boolean }).refused || refused.size >= MAX_FAILED_PLACES) return `could not place a ${pole} at ${at(p)}: ${r.reason}`;
      return undefined;
    }
    return undefined;
  };

  const run = async (): Promise<FixResult> => {
    if (!(await h.self()).reach) return fail('no character');
    const [m] = await h.nearby(1, { center: o.machine.position, names: [o.machine.name], limit: 1 });
    if (!m) return fail(`there is no ${o.machine.name} at ${at(o.machine.position)}`);
    const machine = { name: m.name, position: m.position };
    let seen = await look(machine);
    if ('why' in seen) return fail(seen.why);
    status = seen.v.status ?? null;
    let noted: { at: number; list: Lost[] | 'unknown' } | undefined;
    const plantOf = async (rect: Box): Promise<Plant> => {
      const p = await (o.plant ?? ((r: Box) => readPlant(h.bridge, h.name, r)))(rect);
      if (!o.lost) return p;
      if (!noted || now() - noted.at > NOTED_MS) noted = { at: now(), list: await o.lost().catch(() => 'unknown' as const) };
      return { ...p, lost: noted.list };
    };
    const plantCall = (): PlantCall => ({
      h, left, because, did, look, now, ...(signal ? { signal } : {}), read: plantOf, ...(o.gapMs === undefined ? {} : { gapMs: o.gapMs }),
      pumps: (o.remembered ?? []).filter((p) => p.name === 'offshore-pump' && dist(p.position, m.position) <= PLANT_FAR).map((p) => p.position),
      map: async (area) => { const g = await o.map(aroundMe(area, (await h.self()).position)); return g.ok ? g.value : { why: g.reason }; },
    });
    if (PLANT_TYPES.has(m.type)) {
      const r = await fixPlant(plantCall(), { name: m.name, type: m.type, position: m.position });
      also = r.also;
      if (!r.ok) { missing = r.missing; return fail(r.reason); }
      const last = did.length ? await look(machine) : seen;
      if ('v' in last) status = last.v.status ?? null;
      await tidy();
      return { ok: true, ...summary() };
    }
    if (!seen.v.electric) return fail(`${who} does not run on electricity`);
    if (hasPower(seen.v)) { causes.push(`nothing is wrong: ${who} has power`); await tidy(); return { ok: true, ...summary() }; }

    // ----- the map over machine and plant: every later read stays inside the rectangle it showed -----
    const me = (await h.self()).position;
    const plant = (o.remembered ?? []).filter((p) => dist(p.position, m.position) <= PLANT_FAR).sort((a, b) => dist(a.position, m.position) - dist(b.position, m.position))[0];
    const M = 12;
    const areas: Box[] = plant ? [{ left_top: { x: Math.min(plant.position.x, m.position.x) - M, y: Math.min(plant.position.y, m.position.y) - M }, right_bottom: { x: Math.max(plant.position.x, m.position.x) + M, y: Math.max(plant.position.y, m.position.y) + M } }] : [];
    for (const half of MAP_HALVES) areas.push({ left_top: { x: me.x - half, y: me.y - half }, right_bottom: { x: me.x + half, y: me.y + half } });
    let rect: Box | undefined, net: PowerLines | undefined, noMap = '';
    for (const area of areas) {
      left();
      const g = await o.map(aroundMe(area, me));
      if (!g.ok) { noMap = g.reason; continue; }
      rect = g.value.rect;
      net = await senses.powerLines(h.bridge, h.name, rect, machine);
      if (net.engines.length) break;
    }
    if (!rect || !net) return fail(`could not look at the map: ${noMap}`);
    const kinds = await protos(h.bridge, [...new Set([POLE, ...LARGER, ...net.poles.map((p) => p.name)])]);
    const supply = kinds[POLE]?.supplyArea ?? 2.5, wire = kinds[POLE]?.wireReach ?? 7.5;
    /** The kinds this call may set, the one to take first: small ones where wood is or the bag has some, else what the bag has. */
    const wooded = ((await h.self()).surface ?? WOODED) === WOODED, choices: Pole[] = [];
    for (const name of [POLE, ...LARGER]) {
      const have = await inBag(name) + (name === POLE ? 2 * await inBag('wood') : 0), k = kinds[name];
      if (name !== POLE && !k) continue;
      // An even one stands on a corner, half a tile off the tile it is asked on.
      const even = (k?.tileWidth ?? 1) % 2 === 0;
      if (have || (name === POLE) === wooded) choices.push({ name, have, supply: (k?.supplyArea ?? supply) - (even ? 0.5 : 0), wire: k?.wireReach ?? wire, slack: SLACK + (even ? 0.75 : 0), on: (p) => (k && even ? snap(k, 'north', p) : p) });
    }
    if (!choices.length) choices.push({ name: POLE, have: 0, supply, wire, slack: SLACK, on: (p) => p });
    /** The first kind of which the bag has enough for its way; else the one that lacks least, small ones first where wood is. */
    const choose = async (plan: (p: Pole) => Promise<Pos[] | null>): Promise<{ pole: Pole; spots: Pos[] } | null> => {
      let short: { pole: Pole; spots: Pos[]; lacks: number } | undefined;
      for (const pole of choices) {
        const way = await plan(pole);
        if (!way) continue;
        const spots = way.map(pole.on), lacks = spots.length - pole.have;
        if (lacks <= 0) return { pole, spots };
        if (pole.name === POLE && !wooded && choices.length > 1) continue; // nobody can make the rest
        if (!short || (!wooded && lacks < short.lacks)) short = { pole, spots, lacks };
      }
      return short ?? null;
    };
    /** Which of these tiles take a pole: green for the game, not in front of a drill or inserter, not refused before. */
    const freeNear = async (pole: Pole, c: Pos, r: number) => {
      const kept = new Set(reservedTiles(await h.nearby(r, { center: c, types: ['inserter', 'mining-drill'], limit: 300, resources: false })).map(tile));
      return async (tiles: Pos[]) => {
        left();
        const spots = tiles.map(pole.on), ok = await canPlace(h.bridge, h.name, spots.map((position) => ({ name: pole.name, position, direction: 'north' as const })));
        const under = (p: Pos) => (Number.isInteger(p.x) ? [-1, 0].flatMap((dx) => [-1, 0].map((dy) => ({ x: p.x + dx, y: p.y + dy }))) : [p]); // the tiles it takes
        return spots.map((p, i) => ok[i].ok && !under(p).some((t) => kept.has(tile(t))) && !refused.has(tile(p)));
      };
    };

    /** The boilers of the plant on the map shown: those the wrong way round are turned, what keeps the others from steaming is told. */
    const passed = new Map<string, string>();
    const boilersNear = async (e: Pos): Promise<{ turned: number; boilers: Plant['boilers']; /** Why the boilers could not be read. */ unread?: string; faults: NonNullable<ReturnType<typeof faultOf>>[] }> => {
      let p: Plant;
      try { p = await plantOf(rect!); }
      catch (err) { if (err instanceof Cancelled) throw err; const unread = `the boilers and pipes could not be read: ${(err as Error).message.slice(0, 120)}`; also = [unread]; return { turned: 0, boilers: [], unread, faults: [] }; }
      const t = await turnWrong(plantCall(), p, e, passed, () => plantOf(rect!));
      p = t.plant;
      if (passed.size) also = [...passed.values()].slice(0, 6);
      return { turned: t.turned.length, boilers: p.boilers, faults: p.boilers.filter((b) => dist(b, e) <= PLANT_TILES).flatMap((b) => faultOf(b, p) ?? []) };
    };

    /** "a small pole's wire reaches 7.5" for the kind a call would take first. */
    const reachOf = () => `${choices[0]!.name === 'substation' ? "a substation's" : `a ${choices[0]!.name.split('-')[0]} pole's`} wire reaches ${choices[0]!.wire}`;
    /** Poles between two standing ones of two lines. */
    const across = (pair: NonNullable<ReturnType<typeof nearestPair<PowerLines['poles'][number]>>>) => {
      const mid = { x: (pair.a.position.x + pair.b.position.x) / 2, y: (pair.a.position.y + pair.b.position.y) / 2 };
      return choose(async (p) => {
        const reach = (q: { name: string }) => Math.min(p.wire, kinds[q.name]?.wireReach ?? p.wire) - p.slack;
        return bridgeGap(pair.a.position, pair.b.position, p.wire - p.slack, await freeNear(p, mid, pair.gap / 2 + 8), [reach(pair.a), reach(pair.b)]);
      });
    };
    const gapSaid = (pair: { a: PolePos; b: PolePos; gap: number }) => `the pole line is broken: the poles at ${at(pair.a.position)} and ${at(pair.b.position)} are ${Math.round(pair.gap * 100) / 100} tiles apart and ${reachOf()}`;

    // ----- steam or not: decided by the machine's own electric network, never by the planet -----
    const linesOf = (n: PowerLines) => {
      const box = n.machine?.box ?? m.box;
      const lines = new Set(n.poles.filter((p) => covers({ position: p.position, supply: kinds[p.name]?.supplyArea ?? supply }, box)).map((p) => p.network));
      if (n.machine?.network !== undefined) lines.add(n.machine.network);
      return lines;
    };
    const onLine = (n: PowerLines) => { const lines = linesOf(n); return n.engines.some((e) => e.network !== undefined && lines.has(e.network)); };
    // What the electricity window of a pole on the machine's network lists: opened first, then read now and not kept. No window: unknown.
    const producersAt = async (n: PowerLines): Promise<PowerFeed | null> => {
      const lines = linesOf(n), own = n.machine?.network;
      const pole = n.poles.filter((p) => (own === undefined ? lines.has(p.network) : p.network === own)).sort((p, q) => dist(p.position, m.position) - dist(q.position, m.position))[0];
      if (!pole) return null; // on no network shown: nothing to click
      const why = await walkNear(pole.position, 8) ?? await (async () => {
        left();
        await h.clearCursor(); // a click with something in the hand would not open the window
        return (await (o.window ?? ((p) => new Looks(h as unknown as Player).power(p)))(pole)) ? null : 'no window came up';
      })();
      if (why) { also = [`the electricity window of the pole at ${at(pole.position)} could not be opened: ${why}`]; return null; }
      return (o.feed ?? (async (e) => (await powerFeeds(h.bridge, h.name, [e]))[0] ?? null))(machine);
    };
    let feed: PowerFeed | null = null;
    if (!onLine(net)) {
      try { feed = await producersAt(net); }
      catch (err) { if (err instanceof Cancelled) throw err; also = [`what feeds the network could not be read: ${(err as Error).message.slice(0, 120)}`]; }
    }
    const fed = feedKind(feed);
    const sourcesIn = o.sources ?? (async (r: Box): Promise<Source[]> => ((await readLand(h, r, SOURCES)).own as { name: string; x: number; y: number; network?: number }[])
      .map((t) => ({ name: t.name, position: { x: t.x, y: t.y }, ...(t.network === undefined ? {} : { network: t.network }) })));
    let others: Source[] = [];
    let steam = onLine(net);
    if (fed === 'steam' && !steam && !net.engines.length) {
      // Its plant is off the map shown: the plant is what to look at first.
      const away = (p: { position: Pos }) => dist(p.position, m.position);
      const boiler = (o.remembered ?? []).filter((p) => p.name === 'boiler' || p.name === 'heat-exchanger').sort((x, y) => away(x) - away(y))[0];
      because(`${who} is on a network fed by steam (${Object.keys(feed!.producers).join(', ')}), and no engine is on the map shown`);
      /** What the call fails with when no other source is shown either. */
      let why = 'the steam plant is what to look at and you remember no boiler: follow this pole line on the map to it';
      if (boiler) {
        because(`the plant is looked at, from the boiler remembered at ${at(boiler.position)}, ${Math.round(away(boiler))} tiles off`);
        const r = await fixPlant(plantCall(), { name: boiler.name, type: 'boiler', position: boiler.position });
        also = r.also;
        if (!r.ok) {
          if (r.missing) { missing = r.missing; return fail(r.reason); }
          why = r.reason;
        } else {
          const last = await lookUntil(machine, WARM_MS);
          if ('why' in last) return fail(last.why);
          status = last.v.status ?? null;
          if (hasPower(last.v)) { await tidy(); return { ok: true, ...summary() }; }
          why = `${who} still has no power (${status}) after the look at the plant: look at its pole line with look_map`;
        }
      }
      // The window's totals are history: the steam line listed may be cut off since. Other sources shown around the machine answer then.
      const half = MAP_HALVES[MAP_HALVES.length - 1]!, c = m.position;
      left();
      const g = await o.map(aroundMe({ left_top: { x: c.x - half, y: c.y - half }, right_bottom: { x: c.x + half, y: c.y + half } }, (await h.self()).position));
      if (!g.ok) return fail(why);
      rect = g.value.rect;
      net = await senses.powerLines(h.bridge, h.name, rect, machine);
      steam = onLine(net);
      if (!steam) {
        try { others = await sourcesIn(rect); }
        catch (err) { if (err instanceof Cancelled) throw err; return fail(`${why}; what else feeds the lines there could not be read: ${(err as Error).message.slice(0, 120)}`); }
        if (!others.length) return fail(why);
      }
    } else if (!steam) {
      try { others = await sourcesIn(rect); }
      catch (err) {
        if (err instanceof Cancelled) throw err;
        const why = `what else feeds the lines there could not be read: ${(err as Error).message.slice(0, 120)}`;
        if (!net.engines.length) return fail(`no steam engine is on the map around ${who}, and ${why}`);
        also = [why];
      }
      if (!net.engines.length && !others.length) {
        const within = MAP_HALVES[MAP_HALVES.length - 1];
        if (((await h.self()).surface ?? WOODED) === WOODED) {
          because('no steam engine is on the map around it');
          return fail(`no steam engine on the map within ${within} tiles of ${who}: call setup_power for this machine`);
        }
        because('no source of power is on the map around it');
        return fail(`no engine, solar-panel, accumulator or lightning rod is on the map within ${within} tiles of ${who}: no source of power is known here. Run poles from a powered base to it, or place a source with accumulators beside it`);
      }
      // Neither kind on the machine's line: the nearer powered line of the two is the one it belongs to.
      const lines = linesOf(net), box = net.machine?.box ?? m.box;
      const mineSource = others.some((s) => s.network !== undefined && lines.has(s.network));
      const island = net.poles.filter((p) => lines.has(p.network));
      const gapTo = (of: { network?: number }[]) => {
        const nets = new Set(of.map((x) => x.network));
        const poles = net!.poles.filter((p) => nets.has(p.network));
        return Math.min(Infinity, ...(island.length ? [nearestPair(island, poles)?.gap ?? Infinity] : poles.map((p) => boxGap(p.position, box))));
      };
      if (fed === 'steam') steam = true;
      else if (fed === 'other') steam = !others.length;
      else steam = !!net.engines.length && !mineSource && (!others.length || gapTo(net.engines) <= gapTo(others));
    }

    /** No steam engine on the machine's line: the sources shown (panels, accumulators, rods, other generators) are what the lines are followed to. */
    const withoutSteam = async (): Promise<FixResult | null> => {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        if (round) {
          net = await senses.powerLines(h.bridge, h.name, rect!, machine);
          if (onLine(net)) return null; // joined to a line with an engine: steam answers from here on
          others = await sourcesIn(rect!);
        }
        const poles = net!.poles, box = net!.machine?.box ?? m.box;
        const lines = new Set(poles.filter((p) => covers({ position: p.position, supply: kinds[p.name]?.supplyArea ?? supply }, box)).map((p) => p.network));
        if (net!.machine?.network !== undefined) lines.add(net!.machine.network);
        const count = (on: (n: number | undefined) => boolean) => {
          const c = new Map<string, number>();
          for (const s of others) if (on(s.network)) c.set(s.name, (c.get(s.name) ?? 0) + 1);
          return c;
        };
        const told = (c: Map<string, number>) => [...c].filter(([n]) => n !== STORE).map(([n, k]) => `${k} ${n}`).concat(c.get(STORE) ? [`${c.get(STORE)} ${STORE}`] : [`no ${STORE}`]).join(' and ');
        const poled = others.filter((s) => s.network !== undefined && poles.some((p) => p.network === s.network));
        const stored = poled.filter((s) => s.name === STORE);
        const live = new Set((stored.length ? stored : poled).map((s) => s.network));
        const livePoles = poles.filter((p) => live.has(p.network));
        if (!livePoles.length) {
          because(`${told(count(() => true))} are on the map and none hangs on a pole line shown`);
          return fail(`no pole line with a source of power is on the map around ${who}: set a pole beside the sources (${at(others[0]!.position)}) and call fix_power again`);
        }
        const mine = count((n) => n !== undefined && lines.has(n));
        let plan: Awaited<ReturnType<typeof choose>> | undefined;
        if (!lines.size) {
          const from = [...livePoles].sort((p, q) => boxGap(p.position, box) - boxGap(q.position, box))[0]!;
          because(`no pole reaches ${who}: the nearest of a line with power is at ${at(from.position)}, ${r1(boxGap(from.position, box))} tiles from it, and powers only ${kinds[from.name]?.supplyArea ?? supply} tiles around itself (that line: ${told(count((n) => n === from.network))})`);
          plan = await choose(async (p) => polePath({ engines: [dot(from.position)], consumer: box, keepOut: [], supply: p.supply, wire: Math.min(p.wire, kinds[from.name]?.wireReach ?? p.wire) - p.slack, max: MAX_NEW_POLES, existing: [from.position] }, await freeNear(p, m.position, 16)));
        } else if (![...lines].some((n) => live.has(n)) && (stored.length || !mine.size)) {
          // the machine's line has no source, or panels alone beside a line that stores power
          const island = poles.filter((p) => lines.has(p.network));
          const pair = nearestPair(livePoles, island);
          if (!pair) return fail(`${who} is on a line whose poles are not on the map shown`);
          because(`${gapSaid(pair)}; the machine's network has ${mine.size ? told(mine) : 'no source of power'}, the network across has ${told(count((n) => n === pair.a.network))}`);
          plan = await across(pair);
        } else {
          const has = told(mine), dark = /^no_power$/.test(status ?? '');
          const generates = GENERATORS.some((n) => mine.get(n));
          if (!mine.get(STORE) && !generates) {
            because(`the line is whole and its network has ${has}: nothing feeds it at night`);
            return fail('the network has no charged accumulator: add accumulators on this line (and the panels to fill them)');
          }
          if (dark && mine.get(STORE)) {
            because(`the line is whole and its network has ${has}: no charged accumulator feeds it now`);
            return fail(`the network has no charged accumulator (${has}): add accumulators and what charges them, or take machines off the line`);
          }
          because(`the line is whole and its network has ${has}: too little power for what hangs on it`);
          return fail('too little power for the machines on this line: add sources and accumulators on it, or take machines off it');
        }
        if (plan === null) return fail(`${causes[causes.length - 1]}: no free way for poles across it (trees, water or buildings): clear the way or place poles by hand, at most ${choices[0]!.wire} tiles apart`);
        if (plan?.spots.length) { const why = await placeAll(plan.pole.name, plan.spots); if (why) return fail(why); }
        const seen = await lookUntil(machine, SETTLE_MS);
        if ('why' in seen) return fail(seen.why);
        status = seen.v.status ?? null;
        if (hasPower(seen.v)) { await tidy(); return { ok: true, ...summary() }; }
      }
      return fail(`${who} still has no power (${status}) after ${MAX_ROUNDS} repairs: look at the line with look_map`);
    };
    if (!steam) { const done = await withoutSteam(); if (done) return done; }

    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (round) net = await senses.powerLines(h.bridge, h.name, rect, machine); // the same ground, after this call's own work on it
      const engines = net.engines, poles = net.poles;
      const box = net.machine?.box ?? m.box;
      const lines = new Set(poles.filter((p) => covers({ position: p.position, supply: kinds[p.name]?.supplyArea ?? supply }, box)).map((p) => p.network));
      if (net.machine?.network !== undefined) lines.add(net.machine.network);
      const steaming = engines.filter((e) => !NO_STEAM.test(e.status ?? ''));
      const liveOf = (list: typeof engines) => new Set(list.map((e) => e.network).filter((n) => n !== undefined));
      const live = liveOf(steaming).size ? liveOf(steaming) : liveOf(engines);
      const mine = engines.filter((e) => e.network !== undefined && lines.has(e.network));
      const livePoles = poles.filter((p) => live.has(p.network));
      let plan: Awaited<ReturnType<typeof choose>> | undefined, wait = SETTLE_MS;

      if (!lines.size) {
        // (a) no pole covers it: from the nearest pole that has power, or from a nearer one whose own gap is then mended in the next round
        const near = (list: typeof poles) => [...list].sort((p, q) => boxGap(p.position, box) - boxGap(q.position, box))[0];
        const any = near(poles), hot = near(livePoles);
        let from = hot ?? any;
        if (hot && any && !live.has(any.network)) {
          const detour = nearestPair(poles.filter((p) => p.network === any.network), livePoles)!.gap;
          if (boxGap(any.position, box) + detour < boxGap(hot.position, box)) from = any;
        }
        because(`no pole reaches ${who}${from ? `: the nearest is at ${at(from.position)}, ${r1(boxGap(from.position, box))} tiles from it, and powers only ${kinds[from.name]?.supplyArea ?? supply} tiles around itself` : ''}`);
        plan = await choose(async (p) => {
          const free = await freeNear(p, m.position, 16);
          return from
            ? polePath({ engines: [dot(from.position)], consumer: box, keepOut: [], supply: p.supply, wire: Math.min(p.wire, kinds[from.name]?.wireReach ?? p.wire) - p.slack, max: MAX_NEW_POLES, existing: [from.position] }, free)
            : polePath({ engines: engines.map((e) => e.box), consumer: box, keepOut: engines.map((e) => e.box), supply: p.supply, wire: p.wire - p.slack, max: MAX_NEW_POLES }, free);
        });
      } else if (!mine.length) {
        // (b) its line holds no engine: an island
        const island = poles.filter((p) => lines.has(p.network));
        if (!island.length) return fail(`${who} is on a line whose poles are not on the map shown`);
        const pair = nearestPair(livePoles, island);
        if (pair) {
          because(gapSaid(pair));
          plan = await across(pair);
        } else {
          const e = engines[0];
          const to = [...island].sort((p, q) => dist(p.position, e.position) - dist(q.position, e.position))[0];
          because(`the ${e.name} at ${at(e.position)} is not joined to any pole; the line's nearest pole is at ${at(to.position)}`);
          plan = await choose(async (p) => polePath({ engines: [e.box], consumer: dot(to.position), keepOut: engines.map((x) => x.box), supply: p.supply, wire: Math.min(p.wire, kinds[to.name]?.wireReach ?? p.wire) - p.slack, max: MAX_NEW_POLES }, await freeNear(p, e.position, dist(e.position, to.position) + 8)));
        }
      } else if (mine.every((e) => NO_STEAM.test(e.status ?? ''))) {
        // (c) an engine without steam: its boiler
        const boilers = net.boilers.map((b) => ({ ...b, gap: Math.min(...mine.map((e) => dist(e.position, b.position))) })).filter((b) => b.gap <= BOILER_NEAR).sort((a, b) => a.gap - b.gap).slice(0, 3);
        const e = mine[0];
        // what is on its pipe: steam from elsewhere (a chemical plant, a boiler farther off) is named, never answered with a new boiler
        let pipe: SteamNet | undefined;
        try { pipe = await readSteam(h, rect, e.position); }
        catch (err) { if (err instanceof Cancelled) throw err; }
        if (!boilers.length || pipe?.sources.some((s) => s.type !== 'boiler')) {
          const t = await steamTrouble(plantCall(), rect, { ...e.position, name: e.name }, true, pipe);
          return fail(t?.reason ?? 'the steam engine has steam again: call fix_power again');
        }
        const plant = await boilersNear(e.position);
        let fed = false, dry: string | undefined, no = '';
        for (const b of plant.turned ? [] : boilers) { // after a turn it is looked at again once the water runs
          const s = await look(b);
          if ('why' in s) return fail(s.why);
          const coal = (s.v.fuel ?? []).reduce((a, i) => a + i.count, 0);
          if (s.v.status === 'no_input_fluid') dry ??= `the boiler at ${at(b.position)} has no water`;
          if (coal > 0 || (s.v.status === 'no_input_fluid')) continue;
          const seen = plant.boilers.find((x) => dist(x, b.position) < 0.5);
          if (!seen) { // perhaps an inserter feeds it from a belt
            because(`the boiler at ${at(b.position)} has no fuel`);
            no ||= `nothing was put in the boiler at ${at(b.position)}: ${plant.unread ?? 'it was not seen on the map'}, so whether a belt feeds it is not known. Call fix_power again`;
            continue;
          }
          because(noFuel(seen).why);
          if (beltFeeds(seen)) { no ||= noFuel(seen).next; continue; } // an inserter brings it
          const fuel = await fuelInBag(h);
          if (!fuel) { missing = { coal: COAL }; no = `you carry no coal or other fuel (solid-fuel, wood): get some, then call fix_power again or put it in the boiler at ${at(b.position)}`; continue; }
          left();
          const r = await h.insertInto(b, fuel.item, fuel.count);
          if (!r.ok) return fail(`could not put ${fuel.item} in the boiler at ${at(b.position)}: ${r.reason}`);
          did.push(`put ${r.moved} ${fuel.item} in the boiler at ${at(b.position)}`);
          fed = true;
        }
        if (!fed && !plant.turned) {
          const thirst = plant.faults.find((f) => f.kind === 'water');
          if (dry && thirst) { because(thirst.why); return fail(thirst.next); }
          if (no) return fail(no);
          if (!dry && did.some((d) => d.startsWith('put '))) return fail(`the boiler has fuel now, but the ${e.name} at ${at(e.position)} still gets no steam: call setup_power for this machine`);
          because(dry ?? `the ${e.name} at ${at(e.position)} gets no steam although the boiler beside it has fuel: it is not joined to it`);
          return fail(dry ? 'the boiler needs water from an offshore pump: call setup_power for this machine' : 'the steam engine is not joined to the boiler: call setup_power for this machine');
        }
        wait = WARM_MS;
      } else {
        // (d) the line is whole and an engine has steam: boilers that do not steam are mended before more are asked for
        const plant = await boilersNear(mine[0]!.position);
        if (!plant.turned && plant.faults.length) {
          const f = plant.faults[0]!;
          because(`too little power: ${plural(plant.faults.length, 'boiler')} of the plant ${plant.faults.length === 1 ? 'does' : 'do'} not run: ${plant.faults.slice(0, 4).map((x) => x.why).join('; ')}`);
          return fail(`${f.next}, or call fix_power with name ${f.boiler.name}, x ${r1(f.boiler.x)}, y ${r1(f.boiler.y)}`);
        }
        if (!plant.turned) {
          const empty = mine.find((e) => NO_STEAM.test(e.status ?? ''));
          let pipe: SteamNet | undefined;
          try { pipe = await readSteam(h, rect, (empty ?? mine[0]!).position); }
          catch (err) { if (err instanceof Cancelled) throw err; }
          const piped = pipe?.sources.find((s) => s.type !== 'boiler');
          if (empty && piped) { // one dry engine among working ones, fed from elsewhere: why that gives none
            const t = await steamTrouble(plantCall(), rect, { ...empty.position, name: empty.name }, true, pipe);
            if (t) return fail(t.reason);
          }
          because(`the line is whole and ${plural(mine.length, 'steam engine')} on it runs (${mine.map((e) => e.status ?? 'status unknown').join(', ')}): more machines hang on it than it can feed (one engine feeds about 10 electric mining drills)`);
          return fail(piped || !plant.boilers.length
            ? `too little power: ${piped ? `add steam like the ${piped.name} at ${at(piped)} makes it` : 'add to what makes the steam'} and one more steam engine, or take machines off the line`
            : 'too little power: build one more boiler and steam engine, or take machines off the line');
        }
        wait = WARM_MS;
      }

      if (plan === null) return fail(`${causes[causes.length - 1]}: no free way for poles across it (trees, water or buildings): clear the way or place poles by hand, at most ${choices[0]!.wire} tiles apart`);
      if (plan?.spots.length) { const why = await placeAll(plan.pole.name, plan.spots); if (why) return fail(why); }
      if (plan?.spots.length && !steaming.length) continue; // the line is mended but its engine has no steam: that next, before the walk back
      seen = await lookUntil(machine, wait);
      if ('why' in seen) return fail(seen.why);
      status = seen.v.status ?? null;
      if (hasPower(seen.v)) { await tidy(); return { ok: true, ...summary() }; }
    }
    return fail(`${who} still has no power (${status}) after ${MAX_ROUNDS} repairs: look at the line with look_map`);
  };

  try { return await run(); } catch (e) {
    const sofar = did.length ? `Done so far: ${did.join(', ')}. ` : '';
    if (e instanceof Cancelled) { const r = await fail(`${e.message}. ${sofar}Call fix_power again: it goes on from what stands`); return { ...r, interrupted: e.why } as FixResult; }
    if (e instanceof OutOfTime) return fail(`out of time after ${Math.round(maxMs / 1000)} s. ${sofar}Call fix_power again: it goes on from what stands`);
    return fail(`error: ${(e as Error).message}`);
  }
}
