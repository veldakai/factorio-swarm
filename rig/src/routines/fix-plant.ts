// The part of fix_power for the steam plant (plain code, no model): why a boiler, steam engine or offshore pump does not run, and the repair.
// The map is opened over the plant, the boilers, pipes and engines on it are read (plant.ts), a boiler that stands the wrong way round is
// turned with R, an empty one gets coal from the bag. A gap in the pipe or a missing pump is named with its tile, not mended.
import type { Player } from '../player.ts';
import type { Box, Hovered, Pos } from '../senses.ts';
import { rest } from '../cancel.ts';
import { boilersOf, enginesOf, facing, faultOf, readPlant, turnedRound, wrongWay, type Boiler, type Plant } from '../plant.ts';

export type PlantHands = Pick<Player, 'self' | 'rotateEntity' | 'insertInto' | 'bridge' | 'name'>;
/** What the running fix_power call lends. left: the time left, throws when it is over or the call is stopped. */
export type PlantCall = {
  h: PlantHands; map: (area: Box) => Promise<{ rect: Box } | { why: string }>; left: () => number; because: (cause: string) => void; did: string[];
  look: (e: { name: string; position: Pos }) => Promise<{ v: Hovered } | { why: string }>; now: () => number; signal?: AbortSignal;
  /** Offshore pumps the agent remembers. */ pumps: Pos[]; coal: number;
  /** Default the read of the map; tests pass their own. */ read?: (rect: Box) => Promise<Plant>;
};
export type PlantResult = ({ ok: true } | { ok: false; reason: string; missing?: Record<string, number> }) & { /** Other boilers near that do not run, and why. */ also?: string[] };

/** Half sides of the map around the machine; the second when the water comes from farther off. */
const HALVES = [40, 110];
/** Boilers this near (tiles) belong to the plant looked after. */
export const PLANT_TILES = 32;
const MAX_TURNED = 12, MAX_ROUNDS = 6, MAX_ALSO = 6;
/** Water runs through a row, steam comes after the fuel. */
const WATER_MS = 10_000, STEAM_MS = 25_000, STEP_MS = 700;

const r1 = (n: number) => Math.round(n * 10) / 10;
const at = (p: Pos) => `${r1(p.x)}, ${r1(p.y)}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const spot = (b: Boiler) => ({ name: b.name, position: { x: b.x, y: b.y } });

/** Turns the boilers near that stand the wrong way round. The reason when one cannot be turned. */
export async function turnWrong(c: Pick<PlantCall, 'h' | 'left' | 'because' | 'did' | 'look'>, p: Plant, near: Pos): Promise<{ turned: number } | { why: string }> {
  const wrong = p.boilers.map((b) => ({ b, why: wrongWay(b, p) })).filter((x) => x.why && dist(x.b, near) <= PLANT_TILES).sort((x, y) => dist(x.b, near) - dist(y.b, near)).slice(0, MAX_TURNED);
  for (const { b, why } of wrong) {
    c.because(`${why}: no water and no steam passes`);
    c.left();
    const s = await c.look(spot(b));
    if ('why' in s) return s;
    const to = turnedRound(b.direction), r = await c.h.rotateEntity(spot(b), to);
    if (!r.ok) return { why: `could not turn the ${b.name} at ${at(b)} to ${to}: ${r.reason}` };
    c.did.push(`turned the ${b.name} at ${at(b)} from ${facing(b.direction)} to ${to}`);
  }
  return { turned: wrong.length };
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
  const also = (p: Plant): { also?: string[] } => {
    const own = mine(p), list = p.boilers.filter((b) => !own.includes(b) && dist(b, m.position) <= PLANT_TILES).flatMap((b) => faultOf(b, p)?.why ?? []);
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
  for (let round = 0; round < MAX_ROUNDS; round++) {
    c.left();
    const t = await turnWrong(c, p!, m.position);
    if ('why' in t) return { ok: false, reason: t.why, ...also(p!) };
    if (t.turned) { changed = true; await rest(300, c.signal); await again(); continue; }
    const own = mine(p!);
    if (!own.length) {
      c.because(m.type === 'generator' ? `${who} gets no steam: no boiler has its steam side at it` : m.type === 'boiler' ? `${who} is not on the map shown` : `no boiler is on the map round ${who}`);
      return { ok: false, reason: m.type === 'generator' ? 'place a boiler with its steam side at an end of the engine, or call setup_power' : 'look at the place with look_map', ...also(p!) };
    }
    if (changed) await until(WATER_MS, (q) => mine(q).every((b) => b.water > 0));
    const faults = mine(p!).flatMap((b) => faultOf(b, p!) ?? []);
    const hard = faults.find((f) => f.kind === 'water' || f.kind === 'engine');
    if (hard) { c.because(hard.why); return { ok: false, reason: hard.next, ...also(p!) }; }
    const empty = faults.filter((f) => f.kind === 'fuel');
    if (empty.length) {
      for (const f of empty) {
        const b = f.boiler;
        c.because(f.why);
        const bag = (await c.h.self()).inventory.filter((i) => i.name === 'coal').reduce((a, i) => a + i.count, 0);
        if (!bag) return { ok: false, reason: `you carry no coal: get some, then call fix_power again; if a belt feeds the boiler, look at why no coal comes`, missing: { coal: c.coal }, ...also(p!) };
        const s = await c.look(spot(b));
        if ('why' in s) return { ok: false, reason: s.why, ...also(p!) };
        const r = await c.h.insertInto(spot(b), 'coal', Math.min(c.coal, bag));
        if (!r.ok) return { ok: false, reason: `could not put coal in the boiler at ${at(b)}: ${r.reason}`, ...also(p!) };
        c.did.push(`put ${r.moved} coal in the boiler at ${at(b)}`);
      }
      changed = true;
      await again();
      continue;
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
