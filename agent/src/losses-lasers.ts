// Once laser turrets are researched, a destroyed gun turret is not set up again by hand: where powered lasers cover its place
// it is written off and its ghost taken away, elsewhere a laser turret goes up in its place, but only when one is to be had and a pole
// reaches the place: else the gun turret comes back as ever (docs/team.md). A gun turret that an inserter feeds, or that an assault put
// down, stays a gun turret.
import type { Bridge } from '../../rig/src/bridge.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { readRobots, type RobotView } from '../../rig/src/robots.ts';
import { removeGhosts, type GhostHands } from '../../rig/src/routines/remove-ghosts.ts';
import { STANDS_MS, type Board, type LaserNote, type LossBook } from './board.ts';
import { LASER } from './carry.ts';
import { allTeamChests, CHEST_TICKS } from './chests.ts';
import { powerHands } from './hands-guard.ts';
import { knownStanding, type Entry, type Loss } from './losses.ts';
import type { Hands } from './tools.ts';

type Pos = { x: number; y: number };
type Pole = Pos & { name: string };
/** A gun turret's range (18): two powered lasers this near reach all the ground beside its place that it held, and one may fail. */
export const LASER_COVER_TILES = 18;
export const LASER_COVER = 2;
/** An inserter this near the turret's middle (either axis) is taken to feed it: beside it, or a long-handed one. */
const FEED_REACH = 2.6;
/** Unpowered lasers this near a place speak for its poles too. */
const DARK_TILES = 20;
/** Half the side of what each pole supplies and how far its wire goes (data/base). */
const POLES: Record<string, { supply: number; wire: number }> = {
  'small-electric-pole': { supply: 2.5, wire: 7.5 }, 'medium-electric-pole': { supply: 3.5, wire: 9 }, 'big-electric-pole': { supply: 2, wire: 30 }, substation: { supply: 9, wire: 18 },
};
const SMALL_POLE = 'small-electric-pole';
/** Lost turrets one plan looks at; more come back as gun turrets or with the next call. */
const MAX_PLANNED = 24;
/** Chests one trip goes to. */
const MAX_FROM = 3;

export const lasersKnown = (memory: Memory | undefined): boolean =>
  !!memory?.recall<{ researched?: string[] }>('technologies', 'me', { tick: 0, wall: 0 })?.value.researched?.includes(LASER);

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const same = (a: Pos, b: Pos) => dist(a, b) < 0.5;
const beside = (a: Pos, b: Pos) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= FEED_REACH;
export const placeKey = (p: Pos): string => `${p.x},${p.y}`;

/** A lost gun turret that stays one: an assault put it down, or an inserter feeds its place. */
export function keptGun(book: LossBook, l: Loss, memory: Memory, inserters: Pos[] = []): boolean {
  return book.assault.some((t) => !t.name && same(t, l)) || inserters.some((p) => beside(p, l))
    || book.list.some((o) => o.name.includes('inserter') && beside(o, l)) || knownStanding(memory).some((t) => t.name.includes('inserter') && beside(t, l));
}

/** A lost gun turret that is to be a laser turret or nothing. */
export const forLaser = (book: LossBook, l: Loss, memory: Memory, inserters: Pos[] = []): boolean =>
  l.name === 'gun-turret' && lasersKnown(memory) && !keptGun(book, l, memory, inserters);

// ----- written off -----

const WRITTEN = 'written off: powered laser turrets cover the place';
/** It fell and was not seen since, or a laser_strike takes it back. */
const passing = (book: LossBook, n: LaserNote): boolean =>
  book.list.some((o) => o.name === LASER && same(o, n) && (!o.done || o.tick >= n.tick)) || book.assault.some((t) => t.name === LASER && same(t, n));
const around = (book: LossBook, p: Pos): LaserNote[] => (book.lasers ?? []).filter((n) => !n.dead && dist(n, p) <= LASER_COVER_TILES);

/** Enough lasers there were seen with power lately and since the turret fell, and none without: at night the base may go dark. */
export function covered(book: LossBook, l: Pos & { tick: number }): boolean {
  const near = around(book, l);
  return near.every((n) => n.power) && near.filter((n) => book.now - n.at <= STANDS_MS && n.tick >= l.tick && !passing(book, n)).length >= LASER_COVER;
}

/**
 * Closes the covered ones and marks their ghosts to be taken away; those a teammate has reserved are left to it. One written off earlier is a
 * loss again as soon as its lasers are known to be dark or gone; notes that only grow old change nothing.
 */
export function writeOffCovered(book: LossBook, agent: string, memory: Memory, inserters: Pos[] = []): Loss[] {
  for (const l of book.list) {
    if (l.closed !== WRITTEN) continue;
    const near = around(book, l);
    if (near.every((n) => n.power) && near.filter((n) => !passing(book, n)).length >= LASER_COVER) continue;
    l.done = false; l.at = book.now;
    delete l.closed; delete l.ghostOff; delete l.ghostRest;
  }
  const out = book.list.filter((l) => !l.done && !l.running && (!l.by || l.by === agent || book.absent(l.by)) && forLaser(book, l, memory, inserters) && covered(book, l));
  for (const l of out) {
    l.done = true; l.closed = WRITTEN; l.ghostOff = 1;
    delete l.by;
  }
  return out;
}

/** A laser that was put in place of this gun turret and has no power: the loss stays open whatever stands there. Closes it once the laser has power. */
export function stillDark(book: LossBook, l: Loss): boolean {
  if (l.dark === undefined || l.done) return false;
  const n = (book.lasers ?? []).find((o) => same(o, l));
  // the laser fell too: its own loss stands for the place, or with none noted the gun turret is an ordinary loss again
  if (book.list.some((o) => o.name === LASER && !o.done && same(o, l))) { l.done = true; l.closed = 'a laser turret stood there since, and is a loss of its own'; }
  else if (n && n.tick > l.dark && n.power && !n.dead) { l.done = true; l.closed = `replaced by ${LASER} at ${l.x},${l.y}`; }
  else if (!n?.dead) return true;
  delete l.dark;
  if (l.done) delete l.by;
  return false;
}

// ----- the ghosts -----

/** The longest side of one group of ghosts, in tiles: remove_ghosts takes 200, and a margin. */
const GROUP_SIDE = 150;
/** So often a ghost is tried, resting longer each time (PAUSES_MS in losses.ts). */
export const GHOST_TRIES = 12;
/** Spots that one call of remove_ghosts can take together. */
export function ghostGroups<P extends Pos>(spots: P[]): P[][] {
  const out: P[][] = [];
  for (const s of spots) {
    const g = out.find((o) => (['x', 'y'] as const).every((k) => { const v = [...o, s].map((p) => p[k]); return Math.max(...v) - Math.min(...v) <= GROUP_SIDE; }));
    if (g) g.push(s); else out.push([s]);
  }
  return out;
}

/** Takes the gun-turret ghosts of these places off the map, from afar; only those, whatever else lies between them. true: none of them is left. */
export async function dropGunGhosts(h: Hands, spots: Pos[], remove: typeof removeGhosts = removeGhosts): Promise<boolean> {
  let all = true;
  try {
    for (const g of ghostGroups(spots)) {
      const xs = g.map((s) => s.x), ys = g.map((s) => s.y);
      const r = await remove(Object.assign(powerHands(h), { looks: h.looks }) as unknown as GhostHands, {
        x1: Math.min(...xs) - 1, y1: Math.min(...ys) - 1, x2: Math.max(...xs) + 1, y2: Math.max(...ys) + 1, names: ['gun-turret'],
        spare: async (ghosts) => new Map(ghosts.filter((q) => !g.some((s) => same(s, q))).map((q) => [q, 'not a written-off turret'])),
      });
      // that nothing of ours lies there any more is what was wanted
      const none = /no ghosts in that area|none of the ghosts there may go/.test(r.reason ?? '');
      if (!(r.ok || none) || r.left?.some((l) => /not taken|no time was left/.test(l))) all = false;
    }
    return all;
  } catch { return false; } finally { if (spots.length) for (const k of ['at', 'around', 'map']) h.looks.changed(k); }
}

// ----- lasers to be had -----

export type LaserChest = Pos & { name: string; n: number };
/** unseen: how many the robot networks hold in chests whose place is not known. */
export type LaserStock = { bag: number; poles: number; chests: LaserChest[]; unseen: number };

/** How many lasers and small poles the bag holds; none when it cannot be looked at. */
export async function inBag(h: Hands): Promise<{ lasers: number; smallPoles: number }> {
  const b = await h.looks.inventory({ refresh: true }).catch(() => undefined);
  const n = (item: string) => (b?.ok ? b.value.filter((x) => x.name === item).reduce((s, x) => s + x.count, 0) : 0);
  return { lasers: n(LASER), smallPoles: n(SMALL_POLE) };
}

const countOf = (l: { name: string; count: number }[] | undefined): number => (l ?? []).filter((i) => i.name === LASER).reduce((s, i) => s + i.count, 0);

/** The lasers in the bag, in chests the team looked into lately and in the chests of the robot networks, each chest once: the network's list goes before a note. */
export async function laserStock(board: Board, agent: string, h: Hands, read: typeof readRobots = readRobots): Promise<LaserStock> {
  const { lasers: bag, smallPoles: poles } = await inBag(h);
  const noted = await (async () => { const { tick } = await h.self(); return (await allTeamChests(board, agent, h.looks.memory, tick)).filter((c) => c.feeds || tick - c.tick <= CHEST_TICKS); })().catch(() => []);
  const eyes = (h.looks as unknown as { p?: { bridge?: Bridge; name?: string } }).p;
  let view: RobotView | undefined;
  if (eyes?.bridge && eyes.name) {
    try {
      view = await read(eyes.bridge, eyes.name);
      // the gesture that goes with it, as in robots-wait.ts: the network window of the map
      if (view.ports.length && (await h.openMap?.())?.ok) try { view = await read(eyes.bridge, eyes.name); } finally { await h.closeMap?.(); }
    } catch { /* only the bag and the notes count then */ }
  }
  const feeds = noted.filter((c) => c.feeds), live = (view?.chests ?? []).filter((c) => c.items && c.mode !== 'requester');
  const chests: LaserChest[] = live.map((c) => ({ name: c.name, x: c.position.x, y: c.position.y, n: countOf(c.items) }));
  const old = noted.filter((c) => !chests.some((o) => same(o, c)) && !(view?.chests ?? []).some((o) => o.items && same(o.position, c))).map((c) => ({ name: c.name, x: c.x, y: c.y, n: c.items[LASER] ?? 0 }));
  const inNet = [...live.filter((c) => c.network !== undefined).map((c) => countOf(c.items)), ...old.filter((c) => /^(active-provider|passive-provider|storage|buffer)-chest$/.test(c.name)).map((c) => c.n)].reduce((s, n) => s + n, 0);
  const total = (view?.networks ?? []).reduce((s, n) => s + countOf(n.items), 0);
  return { bag, poles, chests: [...chests, ...old].filter((c) => c.n > 0 && !feeds.some((f) => same(f, c))), unseen: Math.max(0, total - inNet) };
}

/** The chests to fetch n lasers from: one that has them all, the nearest on the way, else the nearest few. */
export function chestsFor(chests: LaserChest[], n: number, me: Pos, to: Pos): LaserChest[] {
  if (n <= 0) return [];
  const way = [...chests].sort((a, b) => dist(me, a) + dist(a, to) - dist(me, b) - dist(b, to)), one = way.find((c) => c.n >= n);
  if (one) return [one];
  const out: LaserChest[] = [];
  for (const c of way) { if (n <= 0 || out.length >= MAX_FROM) break; out.push(c); n -= c.n; }
  return out;
}

// ----- the plan -----

/**
 * How a laser at p gets power from the poles that stand: {} a pole supplies it, {pole} one small pole set beside it does,
 * undefined no way. Whether the network has power is not read here.
 */
export function powerFor(p: Pos, poles: Pole[]): { pole?: Entry } | undefined {
  const known = poles.filter((q) => POLES[q.name]);
  if (known.some((q) => Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y)) < POLES[q.name]!.supply + 1)) return {};
  // tile middles just off the laser's two by two
  const sides = [[1.5, 0.5], [-1.5, -0.5], [0.5, -1.5], [-0.5, 1.5]].map(([dx, dy]) => ({ x: p.x + dx!, y: p.y + dy! }));
  const best = sides.flatMap((s) => known.map((q) => ({ s, d: dist(s, q), q }))).filter((c) => c.d <= Math.min(7.5, POLES[c.q.name]!.wire)).sort((a, b) => a.d - b.d)[0];
  return best ? { pole: { name: SMALL_POLE, ...best.s } } : undefined;
}

/** guns: the places (placeKey) that are to have a laser. stands: those of them where one stands without power. lasers, poles: how many are to be had. */
export type SwapNeeds = { guns: Set<string>; stands?: Set<string>; lasers: number; smallPoles: number; poles: Pole[]; dark?: (p: Pos) => boolean };
/** entries: the plan with lasers in place of the guns, poles added at the end. swapped: the places of new lasers. extra: how many poles. lacks: what the others are short of, for the reader. */
export type Swap = { entries: Entry[]; swapped: Entry[]; extra: number; lacks?: string };

/** Puts a laser turret into the plan for each of these guns, as far as the lasers go and power reaches; the rest stay gun turrets. */
export function swapEntries(entries: Entry[], o: SwapNeeds): Swap {
  const out: Entry[] = [], extra: Entry[] = [], swapped: Entry[] = [];
  let noLaser = 0, noPower = 0, noPole = 0, left = o.lasers;
  for (const e of entries) {
    const key = placeKey(e);
    if (e.name !== 'gun-turret' || !o.guns.has(key)) { out.push(e); continue; }
    const power = o.dark?.(e) ? undefined : powerFor(e, [...o.poles, ...extra]), stands = !!o.stands?.has(key);
    const bare = !!power?.pole && extra.length >= o.smallPoles;
    if (!stands) { if (!left) noLaser++; else if (!power) noPower++; else if (bare) noPole++; }
    if (!stands && (!left || !power || bare)) { out.push(e); continue; }
    if (power?.pole && !bare) extra.push(power.pole);
    if (!stands) { left--; swapped.push(e); }
    out.push({ name: LASER, x: e.x, y: e.y });
  }
  const lacks = [noLaser ? `lasers for ${noLaser} (none left in the bag, a team chest or a robot network chest in sight): make laser turrets` : '',
    noPower ? `power for ${noPower} (no pole with power reaches): run a pole line there` : '', noPole ? `a small-electric-pole each for ${noPole}` : ''].filter(Boolean).join('; ');
  return { entries: [...out, ...extra], swapped, extra: extra.length, ...(lacks ? { lacks } : {}) };
}

/** What is known of lost gun turrets before anybody walks. take: the places (placeKey) that get a laser; from: where to fetch those the bag lacks. */
export type LaserPlan = { take: Set<string>; needs: SwapNeeds; bag: number; from: LaserChest[]; smallPoles: number; fed: Pos[]; lacks?: string; /** For the trace. */ line: string };

/** Which of these lost gun turrets go up as lasers: those no inserter feeds, that a pole reaches, as many as there are lasers. */
export async function planLasers(board: Board, agent: string, h: Hands, lost: Loss[], read: typeof readRobots = readRobots): Promise<LaserPlan> {
  const guns = lost.slice(0, MAX_PLANNED), there = async (p: Pos, radius: number, type: string) =>
    (await h.nearby(radius, { center: { x: p.x, y: p.y }, types: [type], resources: false, limit: 20 }).catch(() => [])).map((e) => ({ name: e.name, x: e.position.x, y: e.position.y }));
  // the inserter may be standing, not only remembered
  const fed: Pos[] = [], poles: Pole[] = [];
  for (const l of guns) { if ((await there(l, FEED_REACH, 'inserter')).length) fed.push({ x: l.x, y: l.y }); poles.push(...await there(l, 12, 'electric-pole')); }
  const lasers = await board.losses(agent, (b) => [...(b.lasers ?? [])]);
  // lasers are noted near and none of them has power
  const dark = (p: Pos) => { const near = lasers.filter((n) => !n.dead && dist(n, p) <= DARK_TILES); return !!near.length && near.every((n) => !n.power); };
  const mine = guns.filter((l) => l.dark === undefined && !fed.some((f) => same(f, l)));
  const stock = await laserStock(board, agent, h, read), me = (await h.self().catch(() => undefined))?.position ?? mine[0] ?? { x: 0, y: 0 };
  const from = mine.length ? chestsFor(stock.chests, mine.length - stock.bag, me, mine[0]!) : [];
  const needs: SwapNeeds = { guns: new Set(guns.filter((l) => !fed.some((f) => same(f, l))).map(placeKey)), stands: new Set(guns.filter((l) => l.dark !== undefined).map(placeKey)),
    lasers: stock.bag + from.reduce((s, c) => s + c.n, 0), smallPoles: Infinity, poles, dark };
  const s = swapEntries(mine.map((l) => ({ name: 'gun-turret', x: l.x, y: l.y })), needs), short = s.swapped.length - stock.bag;
  const unseen = s.lacks?.includes('lasers for') && stock.unseen ? `; the robot networks hold ${stock.unseen}, but no chest in sight shows them: look into the buffer and storage chests` : '';
  return { take: new Set(s.swapped.map(placeKey)), needs, bag: stock.bag, from: chestsFor(from, short, me, mine[0] ?? me), smallPoles: Math.max(0, s.extra - stock.poles), fed, ...(s.lacks ? { lacks: s.lacks + unseen } : {}),
    line: `${s.swapped.length} of ${lost.length} lost gun turrets go up as lasers; bag ${stock.bag}, chests ${stock.chests.reduce((n, c) => n + c.n, 0)}, in networks but not in sight ${stock.unseen}` };
}

const many = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
/** What the job says of the gun turrets lost: n of them go up as lasers, guns stay gun turrets, dark: a laser stands there without power. */
export type LaserJob = { n: number; guns: number; bag: number; from: LaserChest[]; smallPoles: number; lacks?: string; dark: Pos[] };
/** What to bring, as the job's text says it. */
export function bringText(j: LaserJob): string {
  const short = Math.max(0, j.n - j.bag), poles = j.smallPoles ? `; bring ${many(j.smallPoles, 'small electric pole')} too` : '';
  const lasers = (short ? `Take ${many(short, 'laser turret')} first, in one trip, from the ${j.from.map((c) => `${c.name} at ${c.x}, ${c.y} (${c.n} there)`).join(' and the ')}`
    : `You carry the ${many(j.n, 'laser turret')} for it`) + poles;
  return j.guns ? `${lasers}. Take gun turrets and magazines from a team stock too` : lasers;
}
/** What becomes of the turrets, as the job's text says it. */
export function turretText(j: LaserJob): string {
  return [
    j.n ? `rebuild_losses puts laser turrets in place of ${many(j.n, 'gun turret')}; they need no magazines.` : '',
    j.guns ? `Load 10 magazines into each ${j.n ? 'gun ' : ''}turret you build.` : '',
    j.lacks ? `They would be laser turrets, but there is missing: ${j.lacks}.` : '',
    j.dark.length ? `A laser turret stands without power at ${j.dark.slice(0, 4).map((p) => `${p.x}, ${p.y}`).join(' and ')}: bring power there (a pole line from one that has it), and until then set a gun turret with 10 magazines beside it.` : '',
  ].filter(Boolean).join(' ');
}
