// Small gaps that stop a lot are closed first: a coded look at the map over the ghosts of poles, belts and pipes, at most every
// 5 minutes for the team (sooner once an attack is over), with no model call. The gaps are ranked by what hangs on them and one
// agent gets each as a job (ghost-sweep.json beside the board). An agent under an order gets one line for a small gap close by.
import fs from 'node:fs';
import path from 'node:path';
import { ghostGaps, type GapGhost } from '../../rig/src/ghost-gaps.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import { readCombat, type Combat } from '../../rig/src/combat.ts';
import { loadGameData, type Recipe } from '../../rig/src/gamedata.ts';
import { takeLock } from '../../rig/src/lock.ts';
import type { Box, Pos } from '../../rig/src/senses.ts';
import type { Player } from '../../rig/src/player.ts';
import type { Looks } from '../../rig/src/looks.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Board } from './board.ts';
import { seenAnchors } from './losses.ts';
import { FIGHT } from './belt-duty.ts';
import { recentTrouble } from './self-defence.ts';

/** The team looks at most this often; an agent that was in a fight since the last look looks again as soon as it is over. */
export const SWEEP_MS = 5 * 60_000;
/** A place given to an agent is nobody's again after this: at most one model turn for it in that time. */
export const TAKEN_MS = 30 * 60_000;
/** A gap is an agent's after this long for each tile it is away: the nearest one that asks comes first. */
export const MS_PER_TILE = 100;
/** A place with an enemy this near is left alone. */
export const ENEMY_TILES = 30;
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

/** rank 0: poles with dark machines beside them; 1: a short break in a fed belt; 2: the rest. */
export type Gap = { rank: 0 | 1 | 2; dark: number; x: number; y: number; need: Record<string, number>; area: Box };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const BELT = new Set(['transport-belt', 'underground-belt']);
const KINDS = new Set(['electric-pole', 'transport-belt', 'underground-belt', 'splitter', 'pipe', 'pipe-to-ground']);
const STEP: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };

/** Ghosts no further than `reach` apart, chained. */
function clusters(list: GapGhost[], reach: number): GapGhost[][] {
  const left = new Set(list), out: GapGhost[][] = [];
  for (const first of list) {
    if (!left.delete(first)) continue;
    const group = [first];
    for (let i = 0; i < group.length; i++) for (const g of left) if (dist(g, group[i]!) <= reach) { left.delete(g); group.push(g); }
    out.push(group);
  }
  return out;
}

function gapOf(group: GapGhost[], rank: Gap['rank'], dark = 0): Gap {
  const need: Record<string, number> = {};
  for (const g of group) need[g.name] = (need[g.name] ?? 0) + 1;
  const xs = group.map((g) => g.x), ys = group.map((g) => g.y);
  const area = { left_top: { x: Math.floor(Math.min(...xs) - 0.5), y: Math.floor(Math.min(...ys) - 0.5) }, right_bottom: { x: Math.ceil(Math.max(...xs) + 0.5), y: Math.ceil(Math.max(...ys) + 0.5) } };
  const mid = group[Math.floor(group.length / 2)]!;
  return { rank, dark, x: mid.x, y: mid.y, need, area };
}

/** The gaps among these ghosts, the one that stops most first. */
export function rankGaps(all: GapGhost[]): Gap[] {
  const ghosts = all.filter((g) => KINDS.has(g.type)); // turrets and machines of a drawing are no gap
  const out: Gap[] = [], rest: GapGhost[] = [];
  for (const group of clusters(ghosts.filter((g) => g.type === 'electric-pole'), POLE_GROUP)) {
    const dark = new Set(group.flatMap((g) => g.dark ?? [])).size;
    if (group.length <= (dark ? MAX_POLES : MAX_PARTS)) out.push(gapOf(group, dark ? 0 : 2, dark));
  }
  const key = (g: Pos, d: number) => `${g.x},${g.y},${d}`;
  const belts = new Map(ghosts.filter((g) => BELT.has(g.type)).map((g) => [key(g, g.direction), g]));
  const next = (g: GapGhost, way: 1 | -1) => { const [dx, dy] = STEP[g.direction] ?? [0, 0]; return belts.get(key({ x: g.x + way * dx, y: g.y + way * dy }, g.direction)); };
  for (const first of belts.values()) {
    if (next(first, -1)) continue;
    const run = [first];
    for (let g = next(first, 1); g && run.length <= belts.size; g = next(g, 1)) run.push(g);
    if (run.length <= BELT_GAP && (first.behind ?? -1) >= 0 && run.at(-1)!.ahead === 0) out.push(gapOf(run, 1));
    else rest.push(...run);
  }
  rest.push(...ghosts.filter((g) => g.type !== 'electric-pole' && !BELT.has(g.type)));
  for (const group of clusters(rest, OTHER_GROUP)) if (group.length <= MAX_PARTS) out.push(gapOf(group, 2));
  return out.sort((a, b) => a.rank - b.rank || b.dark - a.dark);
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
  look(box: Box): Promise<GapGhost[] | undefined>;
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
      return m.ok ? await ghostGaps(h.bridge, h.name, m.value.rect) : undefined;
    } finally {
      await h.closeMap();
    }
  },
});

type Taken = { x: number; y: number; by: string; at: number };
type State = { lookedAt: number; tick: number; gaps: (Gap & { found: number })[]; taken: Taken[] };
export type SweepOptions = {
  agent: string;
  hands: SweepHands;
  memory: Memory;
  board: Pick<Board, 'dir' | 'losses' | 'orders'>;
  recipes?: () => Record<string, Recipe>;
  trouble?: () => boolean;
  now?: () => number;
};

const SAME_TILES = 8;
const taken = (s: State, g: Pos, now: number) => s.taken.some((t) => now - t.at < TAKEN_MS && dist(t, g) <= SAME_TILES);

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

export function ghostSweep(o: SweepOptions) {
  const now = o.now ?? Date.now, trouble = o.trouble ?? recentTrouble;
  const recipes = o.recipes ?? (() => loadGameData().recipes);
  const file = path.join(o.board.dir, 'ghost-sweep.json');
  let checked = -Infinity, fought = -Infinity;
  const read = (): State => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as State; } catch { return { lookedAt: -Infinity, tick: 0, gaps: [], taken: [] }; } };
  const change = async <T>(f: (s: State) => T): Promise<T> => {
    fs.mkdirSync(o.board.dir, { recursive: true });
    const release = await takeLock(path.join(o.board.dir, 'ghost-sweep.lock'), { timeoutMs: 5000, what: `ghost sweep ${o.board.dir}` });
    try {
      const s = read(), out = f(s);
      fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(s));
      fs.renameSync(`${file}.${process.pid}.tmp`, file);
      return out;
    } finally { release(); }
  };

  /** The team's gaps, looked at anew when due. Only with free hands: the look opens the map. */
  const gaps = async (combat: Combat, me: { position: Pos; opened: string; cursor: unknown }): Promise<State> => {
    let s = read();
    if (s.tick > combat.tick) s = { lookedAt: -Infinity, tick: 0, gaps: [], taken: [] }; // another game's
    const due = (x: State) => x.tick > combat.tick || now() - x.lookedAt >= SWEEP_MS || x.lookedAt < fought;
    if (!due(s) || me.opened !== 'none' || me.cursor) return s;
    const mine = await change((x) => {
      if (!due(x)) return false;
      if (x.tick > combat.tick) { x.gaps = []; x.taken = []; }
      x.lookedAt = now(); x.tick = combat.tick;
      return true;
    });
    if (!mine) return read();
    const known: Pos[] = await o.board.losses(o.agent, (book) => [...book.anchors, ...book.list].map((p) => ({ x: p.x, y: p.y })));
    const ghosts = await o.hands.look(baseBox([...known, ...seenAnchors(o.memory)], me.position));
    if (!ghosts) return read();
    return change((x) => {
      const before = x.gaps;
      x.gaps = rankGaps(ghosts).map((g) => ({ ...g, found: before.find((b) => dist(b, g) <= SAME_TILES)?.found ?? now() }));
      x.taken = x.taken.filter((t) => now() - t.at < TAKEN_MS);
      return x;
    });
  };

  /** Takes for this agent the first gap that fits and that it has the parts for. */
  const take = async (fits: (g: Gap & { found: number }, away: number) => boolean): Promise<Gap | undefined> => {
    const combat = await o.hands.combat();
    if (underAttack(combat)) return undefined;
    const me = await o.hands.self();
    const s = await gaps(combat, me);
    const open = s.gaps.filter((g) => !taken(s, g, now()) && fits(g, dist(g, me.position))
      && !combat.enemies.some((e) => dist(e.nearest, g) <= ENEMY_TILES))
      .sort((a, b) => a.rank - b.rank || b.dark - a.dark || dist(a, me.position) - dist(b, me.position));
    if (!open.length) return undefined;
    const bag = await o.hands.bag(), all = recipes();
    const gap = open.find((g) => canMake(g.need, bag, all));
    if (!gap) return undefined;
    return change((x) => {
      if (taken(x, gap, now())) return undefined; // a teammate was quicker
      x.taken.push({ x: gap.x, y: gap.y, by: o.agent, at: now() });
      return gap;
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
      const gap = await take((g, away) => now() - g.found >= away * MS_PER_TILE);
      return gap && { text: `Close a gap before your goal. You alone have it: ${what(gap)}. ${call(gap)} Make what your bag lacks first. Then call finish_task with status done, or failed with the reason.`, done: async () => {} };
    },
    /** For an agent under an order: one line about a small gap close by. */
    async offer(): Promise<string | undefined> {
      if (!free()) return undefined;
      const orders = await o.board.orders(o.agent);
      if (!orders.length || orders.some((p) => FIGHT.test(p.text))) return undefined;
      const gap = await take((g, away) => away <= WAY_TILES && Object.values(g.need).reduce((n, v) => n + v, 0) <= WAY_PARTS);
      return gap && `Close on the way, ${what(gap)}. ${call(gap)} Then go on with your order.`;
    },
  };
}

const what = (g: Gap) => `${Object.entries(g.need).map(([n, c]) => `${c} ${n}`).join(', ')} destroyed at ${g.x}, ${g.y}${g.dark ? `, and ${g.dark} machines beside have no power` : g.rank === 1 ? ', and the belt after it is empty' : ''}`;
const call = (g: Gap) => `Call build_ghosts with x ${g.x}, y ${g.y}, dry_run false, area "${g.area.left_top.x}, ${g.area.left_top.y}, ${g.area.right_bottom.x}, ${g.area.right_bottom.y}".`;
