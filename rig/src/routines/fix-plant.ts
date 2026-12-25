// The part of fix_power for the steam plant (plain code, no model): why a boiler, steam engine or offshore pump does not run, and the repair.
// The map is opened over the plant, the boilers, pipes and engines on it are read (plant.ts), a boiler that stands the wrong way round is
// turned with R, an empty one gets fuel from the bag unless an inserter with power feeds it from a belt. A gap in the pipe or a missing pump is named with its tile, not mended.
import type { Player } from '../player.ts';
import type { Box, Hovered, Pos } from '../senses.ts';
import { rest } from '../cancel.ts';
import { beltFeeds, boilersOf, enginesOf, facing, faultOf, noFuel, readPlant, turnedRound, wrongWay, type Boiler, type Plant } from '../plant.ts';

export type PlantHands = Pick<Player, 'self' | 'rotateEntity' | 'insertInto' | 'bridge' | 'name'>;
/** What the running fix_power call lends. left: the time left, throws when it is over or the call is stopped. */
export type PlantCall = {
  h: PlantHands; map: (area: Box) => Promise<{ rect: Box } | { why: string }>; left: () => number; because: (cause: string) => void; did: string[];
  look: (e: { name: string; position: Pos }) => Promise<{ v: Hovered } | { why: string }>; now: () => number; signal?: AbortSignal;
  /** Offshore pumps the agent remembers. */ pumps: Pos[];
  /** Default the read of the map; tests pass their own. */ read?: (rect: Box) => Promise<Plant>;
};
export type PlantResult = ({ ok: true } | { ok: false; reason: string; missing?: Record<string, number> }) & { /** Other boilers near that do not run, and why. */ also?: string[] };

/** Half sides of the map around the machine; the second when the water comes from farther off. */
const HALVES = [40, 110];
/** Boilers this near (tiles) belong to the plant looked after. */
export const PLANT_TILES = 32;
const MAX_TURNED = 12, MAX_ROUNDS = 6, MAX_ALSO = 6;
/** Water runs through a row, steam comes after the fuel. */
const WATER_MS = 10_000, STEAM_MS = 25_000, BELT_MS = 15_000, STEP_MS = 700, SETTLE_MS = 300;

const r1 = (n: number) => Math.round(n * 10) / 10;
const at = (p: Pos) => `${r1(p.x)}, ${r1(p.y)}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const spot = (b: Boiler) => ({ name: b.name, position: { x: b.x, y: b.y } });

/** Fuel a boiler takes, what the bag gives first, and how much of it at most. */
const FUEL: [item: string, most: number][] = [['coal', 20], ['solid-fuel', 20], ['wood', 40], ['rocket-fuel', 5]];
/** What the bag holds of the first fuel in it. */
export async function fuelInBag(h: Pick<Player, 'self'>): Promise<{ item: string; count: number } | undefined> {
  const bag = (await h.self()).inventory;
  for (const [item, most] of FUEL) { const n = bag.reduce((a, i) => a + (i.name === item ? i.count : 0), 0); if (n) return { item, count: Math.min(n, most) }; }
  return undefined;
}

/**
 * Turns the boilers near that surely stand the wrong way round, one after the other: water has to reach one before the next is sure, so the
 * plant is read again after each. One that cannot be turned (a teammate's claim, no way there) is passed over and
 * named in left; passed keeps them, so that they are not tried again in this call.
 */
export async function turnWrong(c: Pick<PlantCall, 'h' | 'left' | 'because' | 'did' | 'look' | 'signal'>, p: Plant, near: Pos, passed: Map<string, string>, again: () => Promise<Plant>): Promise<{ turned: Boiler[]; plant: Plant }> {
  const turned: Boiler[] = [];
  for (let n = 0; n < MAX_TURNED; n++) {
    const [b] = p.boilers.filter((x) => dist(x, near) <= PLANT_TILES && !passed.has(at(x)) && !turned.some((o) => at(o) === at(x)) && wrongWay(x, p)).sort((x, y) => dist(x, near) - dist(y, near));
    if (!b) break;
    const why = wrongWay(b, p);
    c.because(`${why}: no water and no steam passes`);
    c.left();
    const to = turnedRound(b.direction), s = await c.look(spot(b)), r = 'why' in s ? { ok: false as const, reason: s.why } : await c.h.rotateEntity(spot(b), to);
    if (!r.ok) { c.left(); passed.set(at(b), `could not turn the ${b.name} at ${at(b)} to ${to}: ${r.reason}`); continue; }
    c.did.push(`turned the ${b.name} at ${at(b)} from ${facing(b.direction)} to ${to}`);
    turned.push(b);
    await rest(SETTLE_MS, c.signal);
    p = await again();
  }
  return { turned, plant: p };
}

export async function fixPlant(c: PlantCall, m: { name: string; type: string; position: Pos }): Promise<PlantResult> {
  const who = `the ${m.name} at ${at(m.position)}`;
  const read = c.read ?? ((rect: Box) => readPlant(c.h.bridge, c.h.name, rect));
  const is = (o: Pos & { name: string }) => o.name === m.name && dist(o, m.position) < 0.5;
  /** The boilers this call is about: the one asked for, those of the engine, those on the line of the pump (else the nearest). */
  const mine = (p: Plant): Boiler[] => {
    if (m.type === 'boiler') return p.boilers.filter(is);
    if (m.type === 'generator') { const e = p.engines.find(is); return e ? boilersOf(e, p) : []; }
    const pump = p.pumps.find(is), on = p.boilers.filter((b) => b.run === pump?.run);
    return on.length ? on : [...p.boilers].sort((a, b) => dist(a, m.position) - dist(b, m.position)).slice(0, 1);
  };
  /** The wrong ones that could not be turned, and why. */
  const passed = new Map<string, string>(), turnedHere: Boiler[] = [];
  const also = (p: Plant): { also?: string[] } => {
    const own = mine(p), list = p.boilers.filter((b) => !own.includes(b) && dist(b, m.position) <= PLANT_TILES).flatMap((b) => passed.get(at(b)) ?? faultOf(b, p)?.why ?? []);
    return list.length ? { also: [...list.slice(0, MAX_ALSO), ...(list.length > MAX_ALSO ? [`and ${list.length - MAX_ALSO} more`] : [])] } : {};
  };

  let rect: Box | undefined, p: Plant | undefined;
  for (const half of HALVES) {
    c.left();
    const far = half === HALVES[0] ? [] : c.pumps, xs = [m.position.x - half, m.position.x + half, ...far.map((q) => q.x)], ys = [m.position.y - half, m.position.y + half, ...far.map((q) => q.y)];
    const g = await c.map({ left_top: { x: Math.min(...xs), y: Math.min(...ys) }, right_bottom: { x: Math.max(...xs), y: Math.max(...ys) } });
    if ('why' in g) { if (rect) break; return { ok: false, reason: `could not look at the map: ${g.why}` }; }
    rect = g.rect;
    p = await read(rect);
    const now = p, dry = mine(now).filter((b) => faultOf(b, now)?.kind === 'water');
    if (!dry.length || dry.every((b) => { const run = now.runs.find((r) => r.id === b.run); return run?.pumps && !run.leaves; })) break;
    if (now.pumps.length && !dry.some((b) => now.runs.find((r) => r.id === b.run)?.leaves)) break; // the break is in sight
  }
  const again = async () => (p = await read(rect!));
  /** Reads until this holds or the time is over. */
  const until = async (ms: number, held: (p: Plant) => boolean) => {
    for (const end = c.now() + ms; !held(p!) && c.now() < end; await again()) await rest(Math.min(STEP_MS, c.left()), c.signal);
    return held(p!);
  };

  let changed = false;
  const tried = new Set<string>(); // boilers fuelled by this call, once each
  for (let round = 0; round < MAX_ROUNDS; round++) {
    c.left();
    const t = await turnWrong(c, p!, m.position, passed, again);
    turnedHere.push(...t.turned);
    if (t.turned.length) { changed = true; continue; }
    const own = mine(p!);
    if (!own.length) {
      c.because(m.type === 'generator' ? `${who} gets no steam: no boiler has its steam side at it` : m.type === 'boiler' ? `${who} is not on the map shown` : `no boiler is on the map round ${who}`);
      return { ok: false, reason: m.type === 'generator' ? 'place a boiler with its steam side at an end of the engine, or call setup_power' : 'look at the place with look_map', ...also(p!) };
    }
    if (changed) await until(WATER_MS, (q) => mine(q).every((b) => b.water > 0));
    const stuck = mine(p!).find((b) => passed.has(at(b)));
    if (stuck) return { ok: false, reason: passed.get(at(stuck))!, ...also(p!) };
    // fuel first, whatever else is wrong: those asked about and those just turned, not what an inserter with power feeds from a belt
    const cares = (q: Plant) => { const own = mine(q); return [...own, ...q.boilers.filter((b) => !own.includes(b) && turnedHere.some((o) => dist(o, b) < 0.5))]; };
    let fed = false, lack: { reason: string; missing?: Record<string, number> } | undefined;
    for (const b of cares(p!).filter((b) => b.fuel === 0 && !beltFeeds(b) && !tried.has(at(b)))) {
      tried.add(at(b));
      const asked = mine(p!).includes(b);
      if (asked) c.because(noFuel(b).why);
      const fuel = await fuelInBag(c.h);
      if (!fuel) { if (asked) lack = { reason: 'you carry no coal or other fuel (solid-fuel, wood): get some, then call fix_power again', missing: { coal: 20 } }; continue; }
      const s = await c.look(spot(b));
      c.left();
      const r = 'why' in s ? { ok: false as const, reason: s.why } : await c.h.insertInto(spot(b), fuel.item, fuel.count);
      if (!r.ok) { if (asked) lack = { reason: `could not put ${fuel.item} in the boiler at ${at(b)}: ${r.reason}` }; continue; }
      c.did.push(`put ${r.moved} ${fuel.item} in the boiler at ${at(b)}`);
      fed = changed = true;
    }
    if (fed) await again();
    const faults = mine(p!).flatMap((b) => faultOf(b, p!) ?? []);
    const hard = faults.find((f) => f.kind === 'water' || f.kind === 'engine');
    if (hard) { c.because(hard.why); return { ok: false, reason: hard.next, ...also(p!) }; }
    if (lack) return { ok: false, ...lack, ...also(p!) };
    if (faults.some((f) => f.kind === 'fuel')) { // a belt brings it, perhaps in a moment
      if (!await until(BELT_MS, (q) => mine(q).every((b) => b.fuel !== 0))) {
        const f = noFuel(mine(p!).find((b) => b.fuel === 0)!);
        c.because(f.why);
        return { ok: false, reason: f.next, ...also(p!) };
      }
      changed = true;
    }
    const engines = (q: Plant) => (m.type === 'generator' ? q.engines.filter(is) : mine(q).flatMap((b) => enginesOf(b, q)));
    const steam = await until(changed ? STEAM_MS : STEP_MS, (q) => engines(q).every((e) => e.steam > 0));
    if (!steam) {
      const e = engines(p!).find((x) => !(x.steam > 0))!;
      c.because(`the ${e.name} at ${at(e)} has no steam although its boiler has water and fuel`);
      return { ok: false, reason: 'the boiler still heats up: look again in half a minute', ...also(p!) };
    }
    if (!changed) c.because(`nothing is wrong: ${m.type === 'boiler' ? `${who} has` : 'the boilers have'} water and fuel, and the steam engine has steam`);
    return { ok: true, ...also(p!) };
  }
  return { ok: false, reason: `${who} still does not run after ${MAX_ROUNDS} repairs`, ...also(p!) };
}
