// A report that gives up for want of an item (finish_task blocked, board_done failed on an order) is not taken the first time when the
// robots' store of this planet holds that item, or what it is crafted from by hand. Reads nothing new in the game: the last look at the
// store (store.ts), else the team's supply page (supply-duty.ts). The advice is calls that work as written: bag_request fills the bag
// up to its count, so what the bag holds is counted in. The same item named again within 10 minutes is taken, and after two refusals
// of one task or order in that time anything is: a wrong store number never traps an agent.
import fs from 'node:fs';
import path from 'node:path';
import type { Recipe } from '../../rig/src/gamedata.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { namedItems } from './chests.ts';
import { readWaitsFor } from './needs.ts';
import { inStore, lastStore, storeLine } from './store.ts';
import { OLD_MS } from './supply-duty.ts';
import { BY_HAND, FINISH_TOOL, ToolRegistry, type Hands, type ToolResult } from './tools.ts';

export const AGAIN_MS = 10 * 60_000;
/** Asked for when the report gives no number. */
const SOME = 50;
/** So many items at most are named from the store. */
const SHOWN = 3;
/** After so many refusals of one task or order within AGAIN_MS the next report is taken. */
const REFUSALS = 2;
/** The most the craft tool takes in one call. */
const CRAFTS = 100;
/** finish_task is not refused in so many of a task's last steps: it would end with no report. */
const LAST_STEPS = 2;

/** A wait for a rate, not for a stock: what lies in a store does not end it. */
const RATE = /\b(?:a|per) min(?:ute)?\b(?! +ago\b)|\/ ?min\b|\bproduction of\b|\bagainst \d/;
/** need is the text as wanted() reads it; "production" alone counts only right after the needed item's own name. */
export const isRate = (need: string, item: string): boolean => RATE.test(need) || new RegExp(`(?<![\\w-])${item.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}s? production(?![\\w-])`).test(need);
/** What a text says of a thing that stands in the world, not of one that is missing. */
const STANDING = /(?<![\w-])[\w-]+(?: at -?\d+(?:\.\d+)?, ?-?\d+(?:\.\d+)?)?(?: (?:is|are|was|were|still))*(?: (?:(?:not|isn't|aren't|wasn't|weren't)(?: yet| been)? (?:connected|placed|powered|working|fed|joined|linked|running|built|rotated|facing)|unconnected|disconnected|unpowered))(?![\w-])/g;
/**
 * The text as namedItems shall read it: an item name of several words is written whole, also in the plural of an inner word ("pipes to
 * ground" names no pipe), and a thing said to stand there unconnected or the like is dropped.
 */
export function wanted(text: string, names: Iterable<string>): string {
  let t = text.toLowerCase().replace(/’/g, "'");
  for (const name of [...names].filter((n) => n.includes('-')).sort((a, b) => b.length - a.length)) {
    t = t.replace(new RegExp(`(?<![\\w-])${name.split('-').join('s?[- ]+')}(?=s?(?![\\w-]))`, 'g'), name);
  }
  return t.replace(STANDING, ' | ');
}

export type StoreCheckOptions = {
  /** The team's directory, where the supply pages lie; absent: only the agent's own look counts. */
  dir?: string;
  /** Which game this is: a page of another says nothing. */
  game: () => string;
  recipes: () => Record<string, Recipe>;
  now?: () => number;
};
/** refuse: the report is not taken, and why. again: it was refused before and is taken now. {}: nothing to say. */
export type Verdict = { refuse?: string; again?: true };
export type Lacking = { what: string; count?: number };

export function storeCheck(o: StoreCheckOptions) {
  const now = o.now ?? Date.now;
  const said = new Map<string, number>(); // item -> when a report that named it was refused
  const refused = new Map<string, number[]>(); // task or order -> when it was refused

  const page = (surface: string): Record<string, number> => {
    if (!o.dir) return {};
    try {
      const p = JSON.parse(fs.readFileSync(path.join(o.dir, `supply-${surface}.json`), 'utf8')) as { game: string; at: number; rows: { item: string; store?: number }[] };
      if (p.game !== o.game() || now() - p.at > OLD_MS) return {};
      return Object.fromEntries(p.rows.flatMap((r) => (r.store ? [[r.item, r.store]] : [])));
    } catch { return {}; } // none yet
  };

  async function check(h: Hands, text: string, need?: Lacking, of?: string): Promise<Verdict> {
    const before = of === undefined ? [] : (refused.get(of) ?? []).filter((at) => now() - at < AGAIN_MS);
    if (before.length >= REFUSALS) return { again: true };
    const memory = h.looks.memory as Memory, { position, tick, inventory } = await h.self(), recipes = o.recipes();
    const bag = (item: string): number => (inventory ?? []).reduce((n, s) => n + (s.name === item ? s.count : 0), 0);
    const last = lastStore(memory, tick), view = last && (tick - last.tick) * 1000 / 60 <= OLD_MS ? last.v : undefined;
    const rows = view ? {} : page(memory.surface);
    const have = (item: string): number => (view ? inStore(view, item) : rows[item] ?? 0);
    const names = new Set([...Object.keys(recipes), ...Object.keys(rows), ...(view?.networks.flatMap((n) => n.items.map((i) => i.name)) ?? [])]);
    const named = namedItems(wanted(text, names), names);
    if (need) named.set(need.what, named.get(need.what) ?? need.count);
    const items = [...named.keys()];
    if (items.some((i) => now() - (said.get(i) ?? -Infinity) < AGAIN_MS)) return { again: true };

    const held = items.filter((i) => have(i) > 0).slice(0, SHOWN).map((i) => {
      const count = named.get(i) ?? SOME;
      return (view && storeLine(view, i, count, position, view.networks, bag(i)))
        || `the robots' store on this planet holds ${have(i).toLocaleString('en-US')} ${i}: bag_request ${i} ${bag(i) + Math.min(have(i), count)}, robots bring it while you stand in that network`;
    });
    const crafted = items.flatMap((i) => {
      const r = recipes[i];
      if (have(i) > 0 || !r?.categories.some((c) => BY_HAND.has(c)) || !r.ingredients.length || r.ingredients.some((g) => g.fluid || have(g.name) < g.amount)) return [];
      const each = r.results.find((p) => p.name === i)?.amount || 1;
      const times = Math.min(CRAFTS, Math.ceil((named.get(i) ?? SOME) / each), ...r.ingredients.map((g) => Math.floor((have(g.name) + bag(g.name)) / g.amount)));
      const fetch = r.ingredients.filter((g) => bag(g.name) < g.amount * times).map((g) => `bag_request ${g.name} ${g.amount * times}`);
      return [`${i} is crafted from ${r.ingredients.map((g) => `${g.name} (${have(g.name).toLocaleString('en-US')} in the robots' store)`).join(' and ')}: ${fetch.length ? `${fetch.join(', ')}, then ` : ''}craft ${i} ${times}`];
    }).slice(0, 1);
    if (!held.length && !crafted.length) return {};
    for (const i of items) said.set(i, now());
    if (of !== undefined) refused.set(of, [...before, now()]);
    return { refuse: `not taken yet: ${[held.join('; '), ...crafted].filter(Boolean).join('.\n')}. Get it and go on; if that does not work, report again.` };
  }

  /** A check that fails says nothing: it must never stand in the way of a report. */
  const safe = (h: Hands, text: string, need?: Lacking, of?: string): Promise<Verdict> => check(h, text, need, of).catch(() => ({}));

  /**
   * What finish_task blocked is checked by: the one item waits_for names, the reason's items when waits_for names nothing at all, and
   * no item when it names something else or a rate (the cap of refusals still counts then).
   */
  async function blocked(h: Hands, reason: string, waitsFor: string, of: string): Promise<Verdict> {
    try {
      const read = wanted(waitsFor, Object.keys(o.recipes())), need = readWaitsFor(read);
      if (!need) return await safe(h, `${reason}. ${waitsFor}`, undefined, of);
      return await safe(h, '', need.kind === 'item' && !isRate(read, need.what) ? need : undefined, of);
    } catch { return {}; }
  }

  /**
   * finish_task of named (the tools with their own answers to a block, store.ts namesStore), with status blocked: refused when the store
   * has it; a report refused before goes to finish_task of plain, so no other answer turns it down a second time. Made anew for each
   * task: its tool calls count as the steps, and in the last LAST_STEPS of maxSteps nothing is refused. of names the task or order.
   */
  function finish(named: ToolRegistry, plain: ToolRegistry, maxSteps: number, of: string): ToolRegistry {
    const out = new ToolRegistry();
    let used = 0;
    for (const { name } of named.specs()) {
      const tool = named.get(name)!;
      out.add({ ...tool, async run(h, i, ctx): Promise<ToolResult> {
        used++;
        if (name !== FINISH_TOOL) return tool.run(h, i, ctx);
        const v = i.status === 'blocked' && used <= maxSteps - LAST_STEPS ? await blocked(h, String(i.reason ?? ''), String(i.waits_for ?? ''), of) : {};
        if (v.refuse) return { ok: false, reason: v.refuse };
        return (v.again ? plain.get(name)! : tool).run(h, i, ctx);
      } });
    }
    return out;
  }

  return { check: safe, finish };
}
export type StoreCheck = ReturnType<typeof storeCheck>['check'];
