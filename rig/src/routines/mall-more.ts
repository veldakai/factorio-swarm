// The further cells of mall_cell: what the cells of an item make a minute and why one stands still, a free place beside them on the same
// grid, and the poles that lead the network's power there. Pure, but for one read of the ground the map shows.
import type { Box, Pos } from '../senses.ts';
import { CELL, GROUND, requestFor, requestsFor, tooLittle } from '../blueprint.ts';
import { covers, polePath } from './power.ts';
import { boxGap } from '../pole-geometry.ts';

/** From cell to cell: two tiles between the machines for a pole or a substation, the row to walk in below the chests. */
export const PITCH = { x: 5, y: 6 } as const;
/** A free place is looked for this far round the cells that stand. */
export const SEARCH = 22;
/** The kinds the tool sets, the first of equally few. Power for a new block comes from substations where they are at hand: they need the fewest. */
export const POLES = ['medium-electric-pole', 'substation', 'small-electric-pole'];
export const SPEEDS = ['speed-module-3', 'speed-module-2', 'speed-module'];

/** A machine with the item's recipe and both chests of a cell, as its hover panel and the chests show it. */
export type Standing = {
  name: string; x: number; y: number; net?: number;
  /** Not all of it is built. */ ghost?: boolean;
  status?: string; speed?: number; bonus?: number; slots?: number; empty?: number;
  /** In its buffer chest, and what its inserter's condition stops at. */ have?: number; target?: number;
  /** Ingredients of which chest and machine together hold less than one craft. */ lacks?: string[];
  /** What its requester chest asks for. */ asks?: { name: string; count: number }[];
  /** Whether that chest takes from buffer chests (the tick in its window). */ buffers?: boolean;
  /** Parts that stand without power, each with the nearest pole of a line. */ dark?: Dark[];
  /** The recipe's fluid, when the machine holds less than one craft of it. */ dry?: string;
  /** Of a dry cell: a pipe is on its pipe tile. */ piped?: boolean;
  /** Of a dry cell: what is on that tile instead, a pipe run of another fluid or a thing that brings none. */ wrong?: { fluid?: string; name?: string; ghost?: boolean };
};
export type Dark = { part: 'machine' | 'feeder' | 'taker'; x: number; y: number; /** A pole reaches it, but its line gives none. */ plugged?: boolean; pole?: { name: string; x: number; y: number } };
export type Rate = { energy: number; amount: number; bonus: number };
export type Stock = { supply: Record<string, number>; bag: Record<string, number> };
export type Kinds = Record<string, { speed: number; slots: number }>;

const r1 = (n: number) => Math.round(n * 10) / 10;
export const held = (s: Stock, n: string): number => (s.supply[n] ?? 0) + (s.bag[n] ?? 0);
export const spotOf = (p: Pos): string => `${p.x}, ${p.y}`;
export const perMinute = (speed: number, bonus: number, r: Rate): number => r1((60 * speed * r.amount * (1 + bonus)) / r.energy);
/** What a cell makes a minute while nothing is missing. */
export const makes = (c: Standing, r: Rate, k: Kinds): number => perMinute(c.speed ?? k[c.name]?.speed ?? 0, c.bonus ?? r.bonus, r);

const DARK = ['no_power', 'low_power', 'not_plugged_in_electric_network'];
/** The site of a cell, as far as its work goes. */
export type Work = Stock & { recipe?: { ingredients: { name: string; amount: number }[]; rate: Rate; built: boolean; /** It takes productivity modules. */ productive?: boolean; /** A fluid goes into it or comes out. */ fluid?: boolean; /** Of a fluid recipe: where the pipe joins, from the middle of the machine. */ port?: { x: number; y: number } }; /** What a robot carries. */ load: number };
export const wanted = (r: NonNullable<Work['recipe']>, speed: number, load: number) => requestsFor(r.ingredients, { seconds: r.rate.energy / speed, built: r.built, load });
/** The requests of a cell that are so small that its machine waits for robots. */
export const small = (c: Standing, s: Work) => (c.ghost || !c.speed || !c.asks || !s.recipe ? [] : tooLittle(c.asks, wanted(s.recipe, c.speed, s.load)));
/** Its requests are what mall_cell wrote until 2026-12-25, one craft and a tenth: nobody chose them. */
export const ofOneCraft = (c: Standing, s: Work): boolean =>
  !!s.recipe && c.asks?.length === s.recipe.ingredients.length && s.recipe.ingredients.every((i) => c.asks!.some((a) => a.name === i.name && a.count === requestFor(i.amount)));
export const smallText = (c: Standing, s: Work): string => `its requester chest asks for only ${small(c, s).map((x) => `${x.count} ${x.name} (${x.want} keep it at work)`).join(', ')}`;
const PART_WORDS = { machine: 'machine', feeder: 'inserter to the machine', taker: 'inserter to the buffer chest' } as const;
/** Which parts have no power, and the pole it hangs on. */
export function darkText(l: Dark[]): string {
  const parts = l.map((d) => `${PART_WORDS[d.part]} at ${spotOf(d)}`).join(', '), at = l.find((d) => d.plugged) ?? l[0]!, p = at.pole;
  return `no power at the ${parts}: ${at.plugged ? `its line gives none${p ? ` (${p.name} at ${spotOf(p)})` : ''}` : p ? `no pole reaches ${l.length > 1 ? 'them' : 'it'}, the nearest is the ${p.name} at ${spotOf(p)}` : 'no pole stands within 24 tiles'}`;
}
/** Its requester chest asks for something and does not take from buffer chests, where the other cells keep what they make. */
export const noTick = (c: Standing, item: string): boolean => c.buffers === false && !!c.asks?.length && !c.asks.some((a) => a.name === item);
/** Why more cells would not help: this one stands still for want of power, material or buyers, and the next one would too. */
export function standsStill(c: Standing, s: Work): { why: string; next: string } | undefined {
  if (c.ghost) return undefined;
  if (c.dark?.length) { const d = c.dark[0]!; return { why: `is not finished: ${darkText(c.dark)}`, next: `fix_power with ${d.part === 'machine' ? c.name : 'inserter'} at ${spotOf(d)}` }; }
  if (DARK.includes(c.status ?? '')) return { why: c.status === 'low_power' ? 'has too little power' : 'has no power', next: `fix_power with ${c.name} at ${spotOf(c)}` };
  if (c.dry) {
    const p = s.recipe?.port, at = p ? spotOf({ x: c.x + p.x, y: c.y + p.y }) : undefined;
    const w = c.wrong;
    if (w && at) {
      const there = w.fluid ? `a pipe that belongs to ${w.fluid}` : `${w.ghost ? 'a ghost of ' : ''}${w.name === 'pipe-to-ground' ? 'a pipe-to-ground that does not open toward the machine' : w.name}`;
      return { why: `has no ${c.dry}: on its pipe tile ${at} is ${there}`, next: `take up what is at ${at}${w.fluid ? ` or part it from the ${w.fluid}` : ''}, then route_pipe ${c.dry} to the tile ${at}` };
    }
    if (c.piped && at) return { why: `has no ${c.dry}: the pipe at ${at} brings none`, next: `join the pipe at ${at} to a source of ${c.dry}` };
    return { why: `has no ${c.dry}: no pipe brings it${at ? ` to ${at}` : ''}`, next: at ? `route_pipe ${c.dry} to the tile ${at}` : `bring ${c.dry} to it by pipe` };
  }
  if (c.target !== undefined && (c.have ?? 0) >= c.target) return { why: `has reached its target (${c.have} in its chest, target ${c.target})`, next: 'take them from its buffer chest, or raise the condition of its inserter' };
  const none = (c.lacks ?? []).filter((n) => (s.supply[n] ?? 0) < (s.recipe?.ingredients.find((i) => i.name === n)?.amount ?? 1));
  return none.length ? { why: `has no material: the network holds no ${none.join(', ')}`, next: `bring or make more ${none.join(', ')}` } : undefined;
}
/** How a cell is, in words. With the material in the network it only waits for robots: a second chest and machine help there. */
export const stateOf = (c: Standing, s: Work, item = ''): string =>
  (c.ghost ? 'drawn and not built yet' : standsStill(c, s)?.why ?? (c.lacks?.length && c.status !== 'working' ? `waits for robots to bring ${c.lacks.join(', ')}` : 'at work')) + (small(c, s).length ? `; ${smallText(c, s)}` : '') + (noTick(c, item) ? '; its requester chest does not take from buffer chests' : '');

/** From so many machines of one recipe on, single cells are the wrong form; */
export const MANY_CELLS = 5;
/** and, unless the product is a built good that mostly stands full, when robots would carry more than so many items a minute for it, ingredients and product. */
export const MANY_CARRIED = 450;
/** build_assemblers takes a recipe of 1 to 3 solid ingredients and no fluid. */
const rowsTool = (r: NonNullable<Work['recipe']>): boolean => !r.fluid && r.ingredients.length >= 1 && r.ingredients.length <= 3;
/** Advice, never a refusal: these cells and so many new ones are too many, or their robots carry too much, for single cells. */
export function formNote(cells: Standing[], fresh: number, machine: string, s: Work, k: Kinds): string | undefined {
  const r = s.recipe;
  if (!r) return undefined;
  const { energy, amount, bonus } = r.rate, eaten = r.ingredients.reduce((n, i) => n + i.amount, 0), all = [...cells.map((c) => ({ speed: c.speed ?? k[c.name]?.speed ?? 0, bonus: c.bonus ?? bonus })), ...Array.from({ length: fresh }, () => ({ speed: k[machine]?.speed ?? 0, bonus }))];
  const crafts = (x: { speed: number }) => (60 * x.speed) / energy, made = all.reduce((n, x) => n + crafts(x) * amount * (1 + x.bonus), 0), carried = made + all.reduce((n, x) => n + crafts(x) * eaten, 0);
  if (all.length < MANY_CELLS && (r.built || carried <= MANY_CARRIED)) return undefined;
  return `${all.length} cell${all.length > 1 ? 's' : ''} make${all.length > 1 ? '' : 's'} up to ${r1(made)} a minute, for which robots carry about ${Math.round(carried)} items a minute: the right form for that is belt-fed rows${rowsTool(r) ? ' (build_assemblers, or build_layout when docs/layouts has one for the item)' : ''}${r.productive ? ' with productivity modules' : ''}. A cell is fine as a bridge or for small numbers.`;
}

/** More of the item from the cells that stand, where the material is there, and by one more cell; each with the rate afterwards. A recipe that takes productivity is not offered speed modules in the machine. */
export function waysToMore(cells: Standing[], r: Rate, k: Kinds, speeds: Record<string, number>, s: Work): string {
  const c = cells[0]!, now = cells.reduce((n, x) => n + makes(x, r, k), 0), out: string[] = [], own = k[c.name]?.speed ?? 0, speed = c.speed ?? own;
  const mend = cells.find((x) => small(x, s).length);
  if (mend) out.push(`first call again with x ${mend.x}, y ${mend.y}, dry_run false: ${smallText(mend, s)}, that call raises it`);
  const productive = s.recipe?.productive, more = `call again with cells ${cells.length + 1}: ${r1(now + perMinute(own, r.bonus, r))}`;
  if (productive) out.push(more, `belt-fed rows${rowsTool(s.recipe!) ? ' (build_assemblers)' : ''} for large numbers`);
  const better = Object.keys(k).filter((m) => k[m]!.speed > own && held(s, m) > 0).sort((a, b) => k[b]!.speed - k[a]!.speed)[0];
  if (better && own) out.push(`upgrade it to ${better}: ${r1(now + makes({ ...c, speed: (speed * k[better]!.speed) / own }, r, k) - makes(c, r, k))}`);
  const module = SPEEDS.find((m) => speeds[m] && held(s, m) > 0), n = module ? Math.min(c.empty ?? 0, held(s, module)) : 0;
  if (productive) out.push('this recipe takes productivity: productivity-module inside, speed-module only in a beacon');
  else if (n) out.push(`insert_into ${n} ${module}: ${r1(now + makes({ ...c, speed: speed + own * n * speeds[module!]! }, r, k) - makes(c, r, k))}`);
  if (!productive) out.push(more);
  return `${r1(now)} a minute now. For more, a minute then: ${out.join('; ')}`;
}

// ---------- the place ----------

/** Turrets with power or magazines, and machines, on the ground the map shows. */
export type Ring = { turrets: Pos[]; machines: Pos[] };
const RING_TILES = 25, NEST_TILES = 150, OUTER_TILES = 8;
/** The nest on whose side the place lies open: no turret that shoots within RING_TILES on that side, and no machine of ours farther out. */
export function openTo(p: Pos, nests: Pos[], r: Ring): Pos | undefined {
  /** q lies on the side of the nest n: within 45 degrees of the way there. */
  const toward = (q: Pos, n: Pos) => (q.x - p.x) * (n.x - p.x) + (q.y - p.y) * (n.y - p.y) >= 0.7 * far(p, q) * far(p, n);
  return nests.filter((n) => far(p, n) <= NEST_TILES).sort((a, b) => far(p, a) - far(p, b))
    .find((n) => !r.turrets.some((t) => far(p, t) <= RING_TILES && toward(t, n)) && !r.machines.some((m) => far(p, m) >= OUTER_TILES && toward(m, n)));
}
/** Where a row of lasers would stand before it: 10 tiles toward the nest. */
export const openText = (p: Pos, n: Pos): string => `${spotOf(p)} is open ground toward the nest at ${Math.round(n.x)}, ${Math.round(n.y)}, with no turret between: first robot_build a row of laser-turret at about ${Math.round(p.x + (10 * (n.x - p.x)) / far(p, n))}, ${Math.round(p.y + (10 * (n.y - p.y)) / far(p, n))}`;

const far = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const nearest = (p: Pos, l: Pos[]) => Math.min(...l.map((q) => far(p, q)));
/** The two would touch or leave no tile for a pole between them. */
const tooNear = (a: Pos, b: Pos) => Math.abs(a.x - b.x) < PITCH.x && Math.abs(a.y - b.y) < PITCH.y;
/** Places on the grid of the cells round them, nearest first. */
export function gridSpots(round: Pos[], within: { at: Pos; tiles: number }): Pos[] {
  const out = new Map<string, Pos>();
  for (const c of round) for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
    const p = { x: c.x + i * PITCH.x, y: c.y + j * PITCH.y };
    if (far(p, within.at) <= within.tiles && !round.some((q) => tooNear(p, q))) out.set(spotOf(p), p);
  }
  return [...out.values()].sort((a, b) => nearest(a, round) - nearest(b, round) || a.y - b.y || a.x - b.x);
}
/** Every tile round a point, nearest first. */
export function allSpots(at: Pos, tiles: number, round: Pos[]): Pos[] {
  const out: Pos[] = [];
  for (let i = -tiles; i <= tiles; i++) for (let j = -tiles; j <= tiles; j++) {
    const p = { x: at.x + i, y: at.y + j };
    if (far(p, at) <= tiles && !round.some((q) => tooNear(p, q))) out.push(p);
  }
  return out.sort((a, b) => far(a, at) - far(b, at));
}
/** A place without power counts as this many tiles farther. */
const DARK_TILES = 6;
/** And one that lies open to a nest as so many. */
const OPEN_TILES = 25;
/** The nearest of the free places that go beside each other; bad says why one is not to be used (a claim). */
export async function choose(free: Pos[], n: number, round: Pos[], at: Pos, lit: (p: Pos) => boolean, bad: (p: Pos) => Promise<string | undefined>, open: (p: Pos) => boolean = () => false): Promise<{ places: Pos[]; kept?: string }> {
  const places: Pos[] = [], out = new Set<Pos>(), bare = new Set(free.filter(open));
  let kept: string | undefined;
  for (let tries = 0; places.length < n && tries < n + 20; tries++) {
    const near = [...round, ...places], cost = (p: Pos) => (near.length ? nearest(p, near) : far(p, at)) + (lit(p) ? 0 : DARK_TILES) + (bare.has(p) ? OPEN_TILES : 0);
    const p = free.filter((q) => !out.has(q) && !near.some((c) => tooNear(q, c))).sort((a, b) => cost(a) - cost(b))[0];
    if (!p) break;
    out.add(p);
    const why = await bad(p);
    if (why) kept = why; else places.push(p);
  }
  return { places, ...(kept ? { kept } : {}) };
}

// ---------- power ----------

export type Pole = { name: string; x: number; y: number; half: number; wire: number };
export type PoleKind = { half: number; wire: number; width: number; /** Its recipe is unlocked. */ known: boolean };
const HALF = { machine: 1.5, feeder: 0.4, taker: 0.4 } as const;
const partBoxes = (at: Pos): Box[] => (['feeder', 'taker', 'machine'] as const).map((k) => {
  const x = at.x + CELL[k].x, y = at.y + CELL[k].y, h = HALF[k];
  return { left_top: { x: x - h, y: y - h }, right_bottom: { x: x + h, y: y + h } };
});
const lights = (p: Pole, b: Box) => covers(p, p.half, b);
/** Machine and both inserters lie in the square of a pole. */
export const isLit = (at: Pos, poles: Pole[]): boolean => partBoxes(at).every((b) => poles.some((p) => lights(p, b)));
export const groundOf = (p: Pos): Box => ({ left_top: { x: p.x + GROUND.x1, y: p.y + GROUND.y1 }, right_bottom: { x: p.x + GROUND.x2, y: p.y + GROUND.y2 } });
export const poleBox = (p: Pos, width: number): Box => ({ left_top: { x: p.x - width / 2, y: p.y - width / 2 }, right_bottom: { x: p.x + width / 2, y: p.y + width / 2 } });
const apart = (a: Box, b: Box) => a.left_top.x >= b.right_bottom.x || b.left_top.x >= a.right_bottom.x || a.left_top.y >= b.right_bottom.y || b.left_top.y >= a.right_bottom.y;
/** Taken off the wire's reach: the ways are counted between tile middles (as in fix-power.ts). */
const SLACK = 0.1;
/** Places for a pole looked at in one read. */
const BATCH = 40;

export type PolePlan = { poles: { name: string; x: number; y: number }[]; /** Why the cells would stand without power. */ why?: string };
/** The poles that join these cells to the poles of the network: one kind, of which there are enough, the one that needs fewest. */
export async function planPoles(places: Pos[], poles: Pole[], kinds: Record<string, PoleKind>, stock: Stock, free: (b: Box[]) => Promise<boolean[]>, /** Ground no pole takes besides the cells: their pipe tiles. */ keep: Box[] = []): Promise<PolePlan> {
  if (places.every((p) => isLit(p, poles))) return { poles: [] };
  if (!poles.length) return { poles: [], why: 'no pole of the network is within sight of the place: lead the power line there first' };
  const cells = [...places.map(groundOf), ...keep], plans: { name: string; spots: Pos[]; lack: number }[] = [];
  for (const name of POLES) {
    const k = kinds[name];
    if (!k?.known) continue; // robotBuild draws no other
    const even = k.width % 2 === 0, on = (p: Pos) => (even ? { x: p.x - 0.5, y: p.y - 0.5 } : p), all = [...poles], spots: Pos[] = [];
    let whole = true;
    const clear = async (at: Pos[]) => {
      const boxes = at.map((p) => poleBox(p, k.width)), bare = await free(boxes);
      return boxes.map((x, i) => bare[i]! && cells.every((c) => apart(x, c)) && spots.every((q) => apart(x, poleBox(q, k.width))));
    };
    /** One pole on the wire of a standing one that lights the whole cell, and the most of the others: a wide one need not go nearer, as polePath does. */
    const oneFor = async (at: Pos): Promise<Pos | undefined> => {
      const r = Math.ceil(k.half) + 4, c = { x: Math.floor(at.x), y: Math.floor(at.y) }, list: { p: Pos; n: number }[] = [], need = dark(at), others = places.filter((q) => q !== at).flatMap(dark);
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
        const p = on({ x: c.x + i + 0.5, y: c.y + j + 0.5 }), pole = { name, ...p, half: k.half, wire: k.wire };
        if (all.some((q) => far(p, q) <= Math.min(k.wire, q.wire) - SLACK) && need.every((b) => lights(pole, b)) && cells.every((q) => apart(poleBox(p, k.width), q))) list.push({ p, n: others.filter((b) => lights(pole, b)).length });
      }
      list.sort((a, b) => b.n - a.n || far(a.p, at) - far(b.p, at));
      for (let i = 0; i < list.length; i += BATCH) {
        const part = list.slice(i, i + BATCH), ok = (await clear(part.map((x) => x.p))).findIndex(Boolean);
        if (ok >= 0) return part[ok]!.p;
      }
      return undefined;
    };
    const add = (p: Pos) => { spots.push(p); all.push({ name, ...p, half: k.half, wire: k.wire }); };
    const dark = (at: Pos) => partBoxes(at).filter((b) => !all.some((p) => lights(p, b)));
    for (const at of places) {
      const one = dark(at).length ? await oneFor(at) : undefined;
      if (one) { add(one); continue; }
      const from = (b: Box) => [...all].sort((a, c) => boxGap(a, b) - boxGap(c, b))[0]!;
      const parts = partBoxes(at);
      // The farther inserter first: a pole that reaches it mostly has the rest too.
      for (const b of [...parts.slice(0, 2).sort((a, c) => boxGap(from(c), c) - boxGap(from(a), a)), parts[2]!]) {
        if (all.some((p) => lights(p, b))) continue;
        const f = from(b), dot = poleBox(f, 0.2);
        const way = await polePath({ engines: [dot], consumer: b, keepOut: cells, supply: k.half - (even ? 0.5 : 0), wire: Math.min(k.wire, f.wire) - SLACK - (even ? 0.75 : 0), max: 14, existing: [{ x: f.x, y: f.y }] }, (tiles) => clear(tiles.map(on)));
        if (!way) { whole = false; break; }
        way.map(on).forEach(add);
      }
      if (!whole) break;
    }
    if (whole && places.every((p) => isLit(p, all))) plans.push({ name, spots, lack: Math.max(0, spots.length - held(stock, name)) });
  }
  const best = plans.sort((a, b) => a.lack - b.lack || a.spots.length - b.spots.length)[0];
  if (!best) return { poles: [], why: 'no way for poles from the nearest one of the network to the place' };
  const list = best.spots.map((p) => ({ name: best.name, ...p }));
  return best.lack ? { poles: list, why: `no pole reaches the place, and ${best.lack} of ${list.length} ${best.name} are neither in the network nor in your bag (they go to ${best.spots.map(spotOf).join('; ')})` } : { poles: list };
}
