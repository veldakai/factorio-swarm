// What the team is told about its power plants (upkeep.ts looks, board.ts remembers what was told): that power is short or will run out before
// dawn, that reactors make heat nobody uses, and that parts of a plant stand. Pure: facts in, text out.
import type { PlantFacts, PlantPart } from '../../rig/src/senses.ts';

/** The watts of one machine of normal quality: heat for the reactor and the exchanger, electricity for the others. */
export const REACTOR = 40e6, EXCHANGER = 10e6, TURBINE = 5.82e6, ENGINE = 0.9e6, BOILER_WATTS = 1.8e6;
/** Batteries under this share are as good as empty. */
export const NEAR_EMPTY = 0.05;
/** Under this machines get less than they ask for (the same bound as the low-power alarm). */
export const SATISFIED = 0.98;
/** This many of a kind that stand are worth a word. */
export const STAND = 3;
/** Machines that stand within this many tiles of each other are named as one place, and so many places are named. */
const PLACE_TILES = 100, PLACES = 3;
/** A look that took longer than this is noted in the trace. */
export const SLOW_LOOK_MS = 20;
/** What marks a power line as of now and not a forecast: the two are told apart (board.ts). */
export const SHORT_NOW = ' is short now: ';

const NONE: PlantPart = { n: 0, ok: 0, units: 0, on: 0, mine: 0, off: [] };
const mw = (w: number): string => `${w >= 1e7 ? Math.round(w / 1e6) : Math.round(w / 1e5) / 10} MW`;
const span = (s: number): string => (Math.round(s / 60) === 1 ? '1 minute' : `${Math.round(s / 60)} minutes`);
/** Every line told is shorter than this. */
export const LINE = 300;
const up = (n: number): number => Math.max(0, Math.ceil(n - 1e-6));
type At = { x: number; y: number };

/** What this network can make with no sun: turbines as far as the exchangers that have water and heat feed them, engines as far as the boilers with
 * fuel and water do. Where there are none of these at all (steam out of the ground) nothing holds the turbines or engines back. */
export function atNight(f: PlantFacts): number {
  const { 'steam-turbine': t = NONE, 'steam-engine': e = NONE, 'heat-exchanger': x = NONE, boiler: b = NONE } = f.parts;
  return Math.min(t.mine * TURBINE, x.n ? x.on * EXCHANGER : Infinity) + Math.min(e.mine * ENGINE, b.n ? b.on * BOILER_WATTS : Infinity) + f.other;
}

/** The heat of the reactors at 990 degrees that its exchangers and turbines can not take, and what is to be built for it; undefined when all of it could be used. */
export function wastedHeat(f: PlantFacts): { given: number; taken: number; exchangers: number; turbines: number } | undefined {
  if (!f.hot) return undefined;
  const { 'steam-turbine': t = NONE, 'heat-exchanger': x = NONE } = f.parts;
  const given = f.hot.heat * REACTOR, taken = Math.min(x.on * EXCHANGER, t.on * TURBINE);
  if (taken >= given) return undefined;
  return { given, taken, exchangers: up(given / EXCHANGER - x.units), turbines: up(given / TURBINE - t.units) };
}
const more = (w: { exchangers: number; turbines: number }): string =>
  [w.exchangers && `${w.exchangers} more heat-exchanger`, w.turbines && `${w.turbines} more steam-turbine`].filter(Boolean).join(' and ');

export function wasteText(f: PlantFacts): string | undefined {
  const w = wastedHeat(f);
  if (!w) return undefined;
  const { 'steam-turbine': t = NONE, 'heat-exchanger': x = NONE } = f.parts, build = more(w);
  const idle = [x.n - x.ok && `${x.n - x.ok} heat-exchanger`, t.n - t.ok && `${t.n - t.ok} steam-turbine`].filter(Boolean).join(' and ');
  const cure = [idle && `get the ${idle} that stand to work`, build && `build ${build}`].filter(Boolean).join(', then ');
  const line = (c: string) => `Reactor heat is wasted around ${Math.round(f.hot!.x)}, ${Math.round(f.hot!.y)}: ${f.hot!.n} nuclear-reactor at 990 degrees or more give ${mw(w.given)}, the ${x.ok} heat-exchanger and ${t.ok} steam-turbine that work take ${mw(w.taken)} at most, ${mw(w.given - w.taken)} are lost. To use it: ${c}.`;
  const both = line(cure);
  return both.length < LINE ? both : line(cure.split(', then ')[0]!);
}

/** Generators and what heats them, with what to look at when only the generators stand. */
const CHAINS = [
  { gen: 'steam-turbine', heat: 'heat-exchanger', genWatts: TURBINE, heatWatts: EXCHANGER, look: 'the steam pipe and the heat of the reactors' },
  { gen: 'steam-engine', heat: 'boiler', genWatts: ENGINE, heatWatts: BOILER_WATTS, look: 'the steam pipe and the boilers' },
] as const;
const kindsOf = (f: PlantFacts) => CHAINS.flatMap((c) => [
  { chain: c, gen: true, kind: `${c.gen} without steam`, off: (f.parts[c.gen] ?? NONE).off, watts: c.genWatts as number, look: c.look as string },
  ...(['water', 'fuel'] as const).map((l) => ({ chain: c, gen: false, kind: `${c.heat} without ${l}`, off: (f.parts[c.heat] ?? NONE).off.filter((o) => o.lacks === l), watts: c.heatWatts as number, look: l === 'water' ? 'the water pipe' : 'the fuel belt' })),
]);
/** How many of each kind stand, as {'heat-exchanger without water': 8}. */
export const standing = (f: PlantFacts): Record<string, number> => Object.fromEntries(kindsOf(f).filter((k) => k.off.length).map((k) => [k.kind, k.off.length]));

/** Whether enough of a kind stand to be told: then the line on them is the only one. */
export const stuck = (f: PlantFacts): boolean => Object.values(standing(f)).some((n) => n >= STAND);
/** A network with none of the turbines or engines of a planet that has some. */
export const isOutpost = (f: PlantFacts): boolean => !f.here && !!((f.parts['steam-turbine'] ?? NONE).n || (f.parts['steam-engine'] ?? NONE).n);

/** The middles of the groups these stand in, the largest first. */
function places(all: At[], most: number): string {
  const groups: At[][] = [];
  for (const p of all) {
    const g = groups.find((g) => Math.hypot(g[0]!.x - p.x, g[0]!.y - p.y) <= PLACE_TILES);
    if (g) g.push(p); else groups.push([p]);
  }
  const mean = (g: At[], k: 'x' | 'y') => Math.round(g.reduce((n, p) => n + p[k], 0) / g.length);
  return groups.sort((a, b) => b.length - a.length).slice(0, most).map((g) => `${mean(g, 'x')}, ${mean(g, 'y')}`).join(' and ');
}

/** What is said of these kinds that stand, the cause first: what heats a chain is named before its generators, also when it was told before. The loss
 * of a chain counts once: at its generators, or, when those are not named, at what heats them. */
export function standText(f: PlantFacts, kinds: string[]): string {
  const all = kindsOf(f).filter((k) => k.off.length);
  const line = (most: number) => CHAINS.flatMap((c) => {
    const of = all.filter((k) => k.chain === c), gens = of.filter((k) => k.gen && kinds.includes(k.kind));
    const cause = of.filter((k) => !k.gen && (kinds.includes(k.kind) || (gens.length > 0 && k.off.length >= STAND)));
    if (!gens.length && !cause.length) return [];
    const count = (ks: typeof of) => ks.map((k) => `${k.off.length} ${k.kind}`).join(' and ');
    const lost = (gens.length ? gens : cause).reduce((n, k) => n + k.watts * k.off.reduce((m, o) => m + o.units, 0), 0);
    const where = places((cause.length ? cause : gens).flatMap((k) => k.off), most);
    const what = cause.length && gens.length ? `${count(cause)} around ${where}, so ${gens.map((k) => `${k.off.length} ${c.gen}`).join()} stand` : `${count(cause.length ? cause : gens)} around ${where}`;
    return [`${what}: ${mw(lost)} missing; look at ${(cause.length ? cause : gens).map((k) => k.look).join(' and ')}`];
  }).join('. ') + '.';
  const full = line(PLACES);
  return full.length < LINE ? full : line(1);
}
/** The end of that story. */
export function overText(f: PlantFacts, kinds: string[]): string {
  const left = standing(f);
  return `Over: ${kinds.map((k) => (left[k] ? `only ${left[k]} ${k} now` : `no more ${k}`)).join(', ')} on ${f.planet}.`;
}

/** From 0 (full sun) to 1 (none) at this part of the day. */
function dark(d: NonNullable<PlantFacts['day']>, t: number): number {
  if (t <= d.dusk || t >= d.dawn) return 0;
  if (t < d.evening) return (t - d.dusk) / (d.evening - d.dusk);
  return t <= d.morning ? 1 : (d.dawn - t) / (d.dawn - d.morning);
}
const STEPS = 200;

/**
 * That power is short, or that it will run out before the sun is back; undefined when it lasts.
 * Short now: machines get less than they ask for, or the batteries are near empty and nothing is left over to charge them. No forecast then.
 * Else the night ahead (only for a network that has turbines or engines of the planet, when there are any), with what the batteries hold now; by day with what will be left over until dusk added, so a morning after a good night says nothing.
 */
export function powerText(f: PlantFacts): string | undefined {
  const night = atNight(f), now = night + f.solar, low = f.satisfaction < SATISFIED, empty = f.capacity > 0 && f.charge < NEAR_EMPTY * f.capacity;
  const held = f.capacity > 0 ? `batteries at ${Math.round((f.charge / f.capacity) * 100)} %` : 'no batteries';
  if (low || (empty && now < f.wish)) {
    const made = low ? f.made : now, missing = f.wish - made;
    return missing > 0 ? helped(`Power on ${f.planet}${SHORT_NOW}${mw(f.wish)} wanted, ${mw(made)} made, ${mw(missing)} missing, ${held}.`, f, Math.max(missing, f.wish - night)) : undefined;
  }
  // A forecast is of the planet's plant: a network with none of its turbines or engines (an outpost) gives none while the planet has some.
  if (isOutpost(f)) return undefined;
  const d = f.day, missing = f.wish - night;
  if (!d || !(missing > 0)) return undefined;
  const day = d.ticks_per_day / 60, inDark = d.now > d.dusk && d.now < d.dawn, from = inDark ? d.now : d.dusk;
  let left = inDark ? f.charge : Math.max(0, Math.min(f.capacity, f.charge + (now - f.wish) * ((d.dusk - d.now + 1) % 1) * day));
  const back = (d.morning + d.dawn) / 2, step = (d.dawn - from) / STEPS; // the sun is back in the middle of the sunrise
  for (let i = 0; i < STEPS; i++) {
    const t = from + (i + 0.5) * step;
    if (t >= back) break;
    left -= missing * dark(d, t) * step * day;
    // under a minute before dawn there is nothing to do about it
    if (left < 0) return (back - t) * day < 60 ? undefined : helped(`Power on ${f.planet} will run out about ${span((back - t) * day)} before dawn: ${mw(f.wish)} wanted, ${mw(night)} made without sun, ${mw(missing)} missing, ${held} now.`, f, missing);
  }
  return undefined;
}

/** The line with what helps: the two cheapest remedies, or the cheapest alone where two make it too long. */
function helped(head: string, f: PlantFacts, missing: number): string {
  const w = wastedHeat(f), build = w && more(w), stand = Object.entries(standing(f)).slice(0, 2).map(([k, n]) => `${n} ${k}`), d = f.day;
  const night = d ? ((d.dawn - d.morning + d.evening - d.dusk) / 2 + d.morning - d.evening) * (d.ticks_per_day / 60) : 0;
  const all = [
    ...(stand.length ? [`mend what stands (${stand.join(', ')})`] : []),
    ...(build ? [`${build} on the wasted reactor heat`] : []),
    // on Nauvis 24 panels and 20 accumulators of 5 MJ carry 1 MW through day and night
    ...(d ? [`about ${up(((missing / 1e6) * 24) / d.sun)} more solar-panel and ${up((missing * night * 0.8) / 5e6)} more accumulator`] : []),
    'another reactor',
  ];
  const line = (n: number) => `${head} Help, cheapest first: ${all.slice(0, n).join('; ')}.`;
  const two = line(2);
  return two.length < LINE ? two : line(1);
}
