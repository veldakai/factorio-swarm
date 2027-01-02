// Small gaps that stop a lot are closed first: a coded look at the map over the ghosts of poles, belts and pipes, at most every
// 5 minutes for the team (sooner once an attack is over), with no model call. The gaps are ranked by what hangs on them and one
// agent gets each as a job (ghost-sweep.json beside the board). An agent under an order gets one line for a small gap close by.
// A place two tries did not close is left out until it changes.
import fs from 'node:fs';
import path from 'node:path';
import { leftToRobots } from './robots-wait.ts';
import { spotKey } from '../../rig/src/robots.ts';
import { ghostGaps, type GapGhost } from '../../rig/src/ghost-gaps.ts';
import { powerIcon, powerLines } from '../../rig/src/senses.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import { readCombat, type Combat } from '../../rig/src/combat.ts';
import { loadGameData, type Recipe } from '../../rig/src/gamedata.ts';
import { takeLock } from '../../rig/src/lock.ts';
import type { Box, Pos } from '../../rig/src/senses.ts';
import type { Player } from '../../rig/src/player.ts';
import type { Looks } from '../../rig/src/looks.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { armedFor, armedMate, ArmsRest, leadsOutside, loadedTurrets, OWN_ROUNDS, type Arms } from './arms-first.ts';
import type { Board } from './board.ts';
import { seenAnchors } from './losses.ts';
import { nestInWay, sortGhosts, TeamNests } from './losses-nests.ts';
import { FIGHT } from './belt-duty.ts';
import { bookOf } from './unbuildable.ts';
import { recentTrouble } from './self-defence.ts';

/** The team looks at most this often; an agent that was in a fight since the last look looks again as soon as it is over. */
export const SWEEP_MS = 5 * 60_000;
/** A place given to an agent is nobody's again after this: at most one model turn for it in that time. */
export const TAKEN_MS = 30 * 60_000;
/** A gap is an agent's after this long for each tile it is away: the nearest one that asks comes first. */
export const MS_PER_TILE = 100;
/** A place given out as a job this often and still there is left out until it changes, or for this long. */
export const TRIES = 2;
export const GIVEN_UP_MS = 3 * 60 * 60_000;
/** The bag is opened for an offer only when the memory of it is older than this (game ticks). */
export const BAG_TICKS = 2 * 60 * 60;
/** Under an order: a gap this near with this few parts is closed on the way. */
export const WAY_TILES = 40;
export const WAY_PARTS = 5;
/** Belt gaps longer than this, and other groups of more ghosts, are a drawing or a big repair, not a small gap. */
export const BELT_GAP = 5;
export const MAX_PARTS = 12;
const MAX_POLES = 20;
const POLE_GROUP = 8, OTHER_GROUP = 3;
/** The longest side of the piece of the map looked at. */
const BASE_TILES = 384;
const CHECK_MS = 10_000;
const FILE = 'ghost-sweep.json';
/** How far a standing pole's wire reaches to a ghost pole. */
export const WIRE: Record<string, number> = { 'small-electric-pole': 7.5, 'medium-electric-pole': 9, 'big-electric-pole': 32, substation: 18 };
/** Poles of one network asked for a dark machine, the nearest to the gap first. */
const LINK_POLES = 20;

/** link: a pole ghost between two networks of which one has no power. */
export type SeenGhost = GapGhost & { link?: boolean };
/** rank 0: poles with a dark part behind them (link) or dark machines beside them; 1: a short break in a fed belt; 2: the rest. */
export type Gap = { rank: 0 | 1 | 2; dark: number; link?: boolean; x: number; y: number; need: Record<string, number>; area: Box;
  /** The ghosts of this place ("name@x,y"): two gaps that share one are the same. */ parts: string[];
  /** The ghosts and what stands beside them: unchanged means a try failed for the same place. */ sig: string };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const BELT = new Set(['transport-belt', 'underground-belt']);
const KINDS = new Set(['electric-pole', 'transport-belt', 'underground-belt', 'splitter', 'pipe', 'pipe-to-ground']);
const STEP: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };

/** Ghosts no further than `reach` apart, chained. */
function clusters<G extends GapGhost>(list: G[], reach: number): G[][] {
  const left = new Set(list), out: G[][] = [];
  for (const first of list) {
    if (!left.delete(first)) continue;
    const group = [first];
    for (let i = 0; i < group.length; i++) for (const g of left) if (dist(g, group[i]!) <= reach) { left.delete(g); group.push(g); }
    out.push(group);
  }
  return out;
}

function gapOf(group: SeenGhost[], rank: Gap['rank'], dark = 0): Gap {
  const need: Record<string, number> = {};
  for (const g of group) need[g.name] = (need[g.name] ?? 0) + 1;
  const xs = group.map((g) => g.x), ys = group.map((g) => g.y);
  const area = { left_top: { x: Math.floor(Math.min(...xs) - 0.5), y: Math.floor(Math.min(...ys) - 0.5) }, right_bottom: { x: Math.ceil(Math.max(...xs) + 0.5), y: Math.ceil(Math.max(...ys) + 0.5) } };
  const mid = group[Math.floor(group.length / 2)]!;
  const parts = group.map((g) => `${g.name}@${g.x},${g.y}`);
  const stands = (n?: number) => (n === undefined ? '' : n < 0 ? '-' : '+');
  const sig = group.map((g, i) => `${parts[i]}:${g.direction}:${[...(g.dark ?? [])].sort().join(';')}:${stands(g.behind)}${stands(g.ahead)}`).sort().join('|');
  return { rank, dark, ...(group.some((g) => g.link) ? { link: true } : {}), x: mid.x, y: mid.y, need, area, parts, sig };
}

/** Marks the pole ghosts that join two networks of which one is dark: the machines there may be far from the gap itself. */
export async function markLinks(ghosts: GapGhost[], poles: { position: Pos; network: number }[], dead: (pole: { position: Pos; network: number }) => Promise<boolean>): Promise<SeenGhost[]> {
  const linked = new Set<GapGhost>(), known = new Map<number, boolean>();
  for (const group of clusters(ghosts.filter((g) => g.type === 'electric-pole'), POLE_GROUP)) {
    const away = (p: Pos) => Math.min(...group.map((g) => dist(g, p)));
    const nets = new Set(poles.filter((p) => group.some((g) => dist(g, p.position) <= (WIRE[g.name] ?? 9))).map((p) => p.network));
    if (nets.size < 2) continue;
    for (const net of nets) {
      if (!known.has(net)) {
        let dark = false;
        const its = poles.filter((p) => p.network === net).sort((a, b) => away(a.position) - away(b.position)).slice(0, LINK_POLES);
        for (let i = 0; !dark && i < its.length; i++) dark = await dead(its[i]!);
        known.set(net, dark);
      }
      if (known.get(net)) { for (const g of group) linked.add(g); break; }
    }
  }
  return ghosts.map((g) => (linked.has(g) ? { ...g, link: true } : g));
}

const byStop = (a: Gap, b: Gap) => a.rank - b.rank || Number(b.link ?? false) - Number(a.link ?? false) || b.dark - a.dark;

/** The gaps among these ghosts, the one that stops most first. */
export function rankGaps(all: SeenGhost[]): Gap[] {
  const ghosts = all.filter((g) => KINDS.has(g.type)); // turrets and machines of a drawing are no gap
  const out: Gap[] = [], rest: GapGhost[] = [];
  for (const group of clusters(ghosts.filter((g) => g.type === 'electric-pole'), POLE_GROUP)) {
    const dark = new Set(group.flatMap((g) => g.dark ?? [])).size;
    const stops = dark > 0 || group.some((g) => (g as SeenGhost).link);
    if (group.length <= (stops ? MAX_POLES : MAX_PARTS)) out.push(gapOf(group, stops ? 0 : 2, dark));
  }
  const key = (g: Pos, d: number) => `${g.x},${g.y},${d}`;
  const belts = new Map(ghosts.filter((g) => BELT.has(g.type)).map((g) => [key(g, g.direction), g]));
  const next = (g: GapGhost, way: 1 | -1) => { const [dx, dy] = STEP[g.direction] ?? [0, 0]; return belts.get(key({ x: g.x + way * dx, y: g.y + way * dy }, g.direction)); };
  for (const first of belts.values()) {
    if (next(first, -1)) continue;
    const run = [first];
    for (let g = next(first, 1); g && run.length <= belts.size; g = next(g, 1)) run.push(g);
    if (run.length <= BELT_GAP && (first.behind ?? -1) > 0 && run.at(-1)!.ahead === 0) out.push(gapOf(run, 1));
    else rest.push(...run);
  }
  rest.push(...ghosts.filter((g) => g.type !== 'electric-pole' && !BELT.has(g.type)));
  for (const group of clusters(rest, OTHER_GROUP)) if (group.length <= MAX_PARTS) out.push(gapOf(group, 2));
  return out.sort(byStop);
}

/** Whether the bag holds these parts or what hand crafting makes them from. */
export function canMake(need: Record<string, number>, bag: Record<string, number>, recipes: Record<string, Recipe>): boolean {
  const left = { ...bag };
  const get = (item: string, n: number, depth: number): boolean => {
    const have = Math.min(left[item] ?? 0, n);
    left[item] = (left[item] ?? 0) - have;
    if (have >= n) return true;
    const r = recipes[item];
    if (!r || depth > 4 || !r.categories.includes('crafting') || r.ingredients.some((i) => i.fluid)) return false;
    const gives = r.results.find((x) => x.name === item)?.amount ?? 1;
    const times = Math.ceil((n - have) / gives);
    if (!r.ingredients.every((i) => get(i.name, (i.amount ?? 1) * times, depth + 1))) return false;
    left[item] = (left[item] ?? 0) + times * gives - (n - have);
    return true;
  };
  return Object.entries(need).every(([item, n]) => get(item, n, 0));
}

export type SweepHands = {
  self(): Promise<{ position: Pos; opened: string; cursor: unknown }>;
  combat(): Promise<Combat>;
  bag(): Promise<Record<string, number>>;
  /** Opens the map, pans to the box, reads the ghosts in what it shows, and closes it. */
  look(box: Box): Promise<SeenGhost[] | undefined>;
};
export type SweepPlayer = Pick<Player, 'self' | 'bridge' | 'name' | 'closeMap'> & { looks: Pick<Looks, 'map' | 'inventory'> };
export const sweepHandsOf = (h: SweepPlayer): SweepHands => ({
  self: () => h.self(),
  combat: () => readCombat(h.bridge, h.name),
  bag: async () => {
    const out: Record<string, number> = {};
    const seen = await h.looks.inventory({ refresh: true });
    if (seen.ok) for (const i of seen.value) out[i.name] = (out[i.name] ?? 0) + i.count;
    return out;
  },
  look: async (box) => {
    try {
      const m = await h.looks.map(box, { refresh: true, keepOpen: true });
      if (!m.ok) return undefined;
      const seen = await ghostGaps(h.bridge, h.name, m.value.rect);
      // what the construction robots build is no gap of ours for now; the map is open, which is the look that goes with it
      const robots = await leftToRobots({ looks: h.looks }, seen);
      const ghosts = seen.filter((g) => !robots.left.has(spotKey(g)));
      if (!ghosts.some((g) => g.type === 'electric-pole')) return ghosts;
      const { poles } = await powerLines(h.bridge, h.name, m.value.rect);
      return await markLinks(ghosts, poles, async ({ position: p, network }) => {
        const icon = await powerIcon(h.bridge, h.name, { left_top: { x: p.x - 2.5, y: p.y - 2.5 }, right_bottom: { x: p.x + 2.5, y: p.y + 2.5 } });
        return !!icon?.dead && icon.network === network;
      });
    } finally {
      await h.closeMap();
    }
  },
});

type Taken = { parts: string[]; by: string; at: number };
type Known = Gap & { found: number; tries?: number; said?: boolean; /** when the last try was given out */ tried?: number };
type State = { /** The look at cut lines: when, and which piece of the base. */ linesAt?: number; piece?: number; lookedAt: number; tick: number; gaps: Known[]; taken: Taken[] };
export type SweepOptions = {
  agent: string;
  hands: SweepHands;
  memory: Memory;
  board: Pick<Board, 'dir' | 'losses' | 'orders' | 'message'> & { surface?: string };
  recipes?: () => Record<string, Recipe>;
  trouble?: () => boolean;
  now?: () => number;
  /** This agent's gun and magazines: a job outside the loaded turrets needs them (arms-first.ts). */
  arms?: () => Promise<Arms | undefined>;
  /** Told when a gap outside the loaded turrets is left to an armed teammate. */
  waits?: (why: string) => void;
};

const same = (a: string[], b: string[]) => a.some((p) => b.includes(p));
const taken = (s: State, g: Gap, now: number) => s.taken.some((t) => now - t.at < TAKEN_MS && same(t.parts ?? [], g.parts));

/** The piece of the map that holds what the team knows of the base. */
export function baseBox(places: Pos[], me: Pos): Box {
  if (!places.length) places = [{ x: me.x - 64, y: me.y - 64 }, { x: me.x + 64, y: me.y + 64 }];
  const side = (all: number[]): [number, number] => {
    const s = [...all].sort((a, b) => a - b), mid = s[Math.floor(s.length / 2)]!;
    return [Math.max(s[0]! - 16, mid - BASE_TILES / 2), Math.min(s.at(-1)! + 16, mid + BASE_TILES / 2)];
  };
  const x = side(places.map((p) => p.x)), y = side(places.map((p) => p.y));
  return { left_top: { x: x[0], y: y[0] }, right_bottom: { x: x[1], y: y[1] } };
}

const read = (dir: string): State => { try { return JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')) as State; } catch { return { lookedAt: -Infinity, tick: 0, gaps: [], taken: [] }; } };
const change = async <T>(dir: string, f: (s: State) => T): Promise<T> => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, FILE), release = await takeLock(path.join(dir, 'ghost-sweep.lock'), { timeoutMs: 5000, what: `ghost sweep ${dir}` });
  try {
    const s = read(dir), out = f(s);
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(s));
    fs.renameSync(`${file}.${process.pid}.tmp`, file);
    return out;
  } finally { release(); }
};
/** These ghosts ("name@x,y") were taken away on purpose: no gap with one of them is offered from the last look. */
export const dropGaps = async (dir: string, keys: Set<string>): Promise<void> => { if (read(dir).gaps.some((g) => g.parts?.some((p) => keys.has(p)))) await change(dir, (s) => { s.gaps = s.gaps.filter((g) => !g.parts?.some((p) => keys.has(p))); }); };
/** For the look at cut lines (line-cuts.ts): which of so many pieces of the base this agent looks at now, one a minute for the whole team; who has which gap; and places this job leaves to others. */
export const nextPiece = (dir: string, of: number, now: number, everyMs: number): Promise<number | undefined> => (!of || now - (read(dir).linesAt ?? -Infinity) < everyMs ? Promise.resolve(undefined) : change(dir, (s) => {
  if (now - (s.linesAt ?? -Infinity) < everyMs) return undefined;
  s.linesAt = now;
  return (s.piece = ((s.piece ?? -1) + 1) % of);
}));
export const gapsTaken = (dir: string): Taken[] => read(dir).taken;
export const takeGap = (dir: string, parts: string[], by: string, now: number): Promise<void> => change(dir, (s) => { s.taken = [...s.taken.filter((t) => t.by !== by || !same(t.parts, parts)), { parts, by, at: now }]; });

export function ghostSweep(o: SweepOptions) {
  const armless = new ArmsRest(); // the gaps outside the turrets that this agent leaves to an armed teammate
  const now = o.now ?? Date.now, trouble = o.trouble ?? recentTrouble;
  const recipes = o.recipes ?? (() => loadGameData().recipes);
  let checked = -Infinity, fought = -Infinity;

  /** The team's gaps, looked at anew when due. Only with free hands: the look opens the map. */
  const gaps = async (combat: Combat, me: { position: Pos; opened: string; cursor: unknown }): Promise<State> => {
    let s = read(o.board.dir);
    if (s.tick > combat.tick) s = { lookedAt: -Infinity, tick: 0, gaps: [], taken: [] }; // another game's
    const due = (x: State) => x.tick > combat.tick || now() - x.lookedAt >= SWEEP_MS || x.lookedAt < fought;
    if (!due(s) || me.opened !== 'none' || me.cursor) return s;
    const mine = await change(o.board.dir, (x) => {
      if (!due(x)) return false;
      if (x.tick > combat.tick) { x.gaps = []; x.taken = []; }
      x.lookedAt = now(); x.tick = combat.tick;
      return true;
    });
    if (!mine) return read(o.board.dir);
    const known: Pos[] = await o.board.losses(o.agent, (book) => [...book.anchors, ...book.list].map((p) => ({ x: p.x, y: p.y })), { read: true });
    const ghosts = await o.hands.look(baseBox([...known, ...seenAnchors(o.memory)], me.position));
    if (!ghosts) return read(o.board.dir);
    let given: Known[] = [];
    const next = await change(o.board.dir, (x) => {
      const before = x.gaps;
      x.taken = x.taken.filter((t) => now() - t.at < TAKEN_MS);
      x.gaps = rankGaps(ghosts).map((g): Known => {
        const old = before.find((b) => b.sig === g.sig);
        return { ...g, found: before.find((b) => same(b.parts ?? [], g.parts))?.found ?? now(), 
          // given up long enough ago: tried again, without a second line about it
          ...(old?.tries && !(old.tries >= TRIES && now() - (old.tried ?? 0) >= GIVEN_UP_MS) ? { tries: old.tries, tried: old.tried } : {}), ...(old?.said ? { said: true } : {}) };
      });
      given = x.gaps.filter((g) => (g.tries ?? 0) >= TRIES && !g.said && !taken(x, g, now()));
      for (const g of given) g.said = true;
      return x;
    });
    if (given.length) {
      const where = given.map((g) => `${parts(g)} at ${g.x}, ${g.y}`).join('; ');
      await o.board.message(o.agent, 'all', `Left unbuilt after two tries, for three hours or until something there changes: ${where}.`, combat.tick, true);
    }
    return next;
  };

  /** Takes for this agent the first gap that fits and that it has the parts for. */
  const take = async (fits: (g: Known, away: number) => boolean, asJob: boolean): Promise<Gap | undefined> => {
    const combat = await o.hands.combat();
    if (underAttack(combat)) return undefined;
    const me = await o.hands.self();
    const s = await gaps(combat, me);
    if (combat.enemies.length) return undefined; // on the screen: here, on the way, or at the place
    const left = (g: Gap) => g.parts.every((p) => bookOf(o.memory)?.left(p, combat.tick));
    let open = s.gaps.filter((g) => (g.tries ?? 0) < TRIES && !left(g) && !taken(s, g, now()) && fits(g, dist(g, me.position)) && !underAttack(combat, [g]))
      .sort((a, b) => byStop(a, b) || dist(a, me.position) - dist(b, me.position));
    // a gap at a nest or reached only past one is no job (losses-nests.ts); an order that names it reaches the agent as an order
    const nests = open.length ? new TeamNests(o.board.dir, o.board.surface).list() : [];
    if (nests.length) {
      const ghosts = open.flatMap((g) => g.parts.map((p) => { const [name, x, y] = p.split(/[@,]/); return { gap: g, name: name!, x: Number(x), y: Number(y) }; }));
      // only the list is read under the board's lock: the check goes through all this agent remembers
      const book = await o.board.losses(o.agent, (b) => ({ ...b, ordered: () => false }), { read: true });
      const off = new Set(sortGhosts(book, o.agent, ghosts, nests, o.memory).off.map((x) => x.g.gap));
      open = open.filter((g) => !off.has(g) && !nestInWay(me.position, g, nests));
    }
    // a job outside the loaded turrets is an armed teammate's when this agent is not armed (its arming duty fetches rounds at the next quiet boundary)
    const arms = asJob && open.length ? await o.arms?.().catch(() => undefined) : undefined;
    if (arms && !armedFor(arms)) {
      const { turrets, mate } = await o.board.losses(o.agent, (b) => ({ turrets: loadedTurrets(b).map(({ x, y }) => ({ x, y })), mate: armedMate(b, o.agent) }), { read: true });
      open = open.filter((g) => {
        const key = `${g.x},${g.y}`;
        if (!mate || !leadsOutside(me.position, g, turrets)) return true;
        if (armless.on(key, now())) return false;
        if (!armless.add(key, now())) return true;
        o.waits?.(`${parts(g)} at ${key} lies outside the loaded turrets: ${arms.gun ?? 'no gun'}, ${arms.magazines} magazines of ${OWN_ROUNDS}; left to an armed teammate`);
        return false;
      });
    }
    if (!open.length) return undefined;
    const all = recipes(), pick = (bag: Record<string, number>) => open.find((g) => canMake(g.need, bag, all));
    const seen = o.memory.recall<{ name: string; count: number }[]>('inventory', 'me', { tick: combat.tick, wall: now() });
    const known: Record<string, number> = {};
    for (const i of seen?.value ?? []) known[i.name] = (known[i.name] ?? 0) + i.count;
    let gap = seen && pick(known);
    if (seen && !gap) return undefined;
    // the inventory key closes whatever window is open: only with free hands, and only for a place about to be offered
    if (!seen || seen.ageTicks > BAG_TICKS) {
      if (me.opened !== 'none' || me.cursor) return undefined;
      gap = pick(await o.hands.bag());
    }
    if (!gap) return undefined;
    const chosen = gap;
    return change(o.board.dir, (x) => {
      if (taken(x, chosen, now())) return undefined; // a teammate was quicker
      x.taken.push({ parts: chosen.parts, by: o.agent, at: now() });
      // a line on the way may be passed by: only a job counts as a try
      for (const g of x.gaps) if (asJob && g.sig === chosen.sig) { g.tries = (g.tries ?? 0) + 1; g.tried = now(); }
      return chosen;
    });
  };
  const free = () => {
    if (trouble()) { fought = now(); return false; }
    return now() - checked >= CHECK_MS && (checked = now(), true);
  };

  return {
    /** For a free agent: the next gap as its job. */
    async job(): Promise<{ text: string; done(): Promise<void> } | undefined> {
      if (!free() || (await o.board.orders(o.agent)).length) return undefined;
      const gap = await take((g, away) => now() - g.found >= away * MS_PER_TILE, true);
      return gap && { text: `Close a gap before your goal. You alone have it: ${what(gap)}. ${call(gap)} Make what your bag lacks first. Then call finish_task with status done, or failed with the reason.`, done: async () => {} };
    },
    /** For an agent under an order: one line about a small gap close by. */
    async offer(): Promise<string | undefined> {
      if (!free()) return undefined;
      const orders = await o.board.orders(o.agent);
      if (!orders.length || orders.some((p) => FIGHT.test(p.text))) return undefined;
      const gap = await take((g, away) => away <= WAY_TILES && Object.values(g.need).reduce((n, v) => n + v, 0) <= WAY_PARTS, false);
      return gap && `Close on the way, ${what(gap)}. ${call(gap)} Then go on with your order.`;
    },
  };
}

const parts = (g: Gap) => Object.entries(g.need).map(([n, c]) => `${c} ${n}`).join(', ');
const what = (g: Gap) => `${parts(g)} destroyed at ${g.x}, ${g.y}${g.link ? ', and the part of the network behind has no power' : g.dark ? `, and ${g.dark} machines beside have no power` : g.rank === 1 ? ', and the belt after it is empty' : ''}`;
const call = (g: Gap) => `Call build_ghosts with x ${g.x}, y ${g.y}, dry_run false, area "${g.area.left_top.x}, ${g.area.left_top.y}, ${g.area.right_bottom.x}, ${g.area.right_bottom.y}".`;
