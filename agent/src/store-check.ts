// A report that gives up for want of an item (finish_task blocked, board_done failed on an order) is not taken the first time when the
// robots' store of this planet holds that item, or what it is crafted from by hand. Reads nothing new in the game: the last look at the
// store (store.ts), else the team's supply page (supply-duty.ts). The same item named again within 10 minutes is taken, so a wrong
// store number never traps an agent.
import fs from 'node:fs';
import path from 'node:path';
import { HAND } from '../../rig/src/craft-why.ts';
import type { Recipe } from '../../rig/src/gamedata.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { namedItems } from './chests.ts';
import { inStore, lastStore, storeLine } from './store.ts';
import { OLD_MS } from './supply-duty.ts';
import { FINISH_TOOL, ToolRegistry, type Hands, type ToolResult } from './tools.ts';

export const AGAIN_MS = 10 * 60_000;
/** Asked for when the report gives no number. */
const SOME = 50;
/** So many items at most are named from the store. */
const SHOWN = 3;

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

  const page = (surface: string): Record<string, number> => {
    if (!o.dir) return {};
    try {
      const p = JSON.parse(fs.readFileSync(path.join(o.dir, `supply-${surface}.json`), 'utf8')) as { game: string; at: number; rows: { item: string; store?: number }[] };
      if (p.game !== o.game() || now() - p.at > OLD_MS) return {};
      return Object.fromEntries(p.rows.flatMap((r) => (r.store ? [[r.item, r.store]] : [])));
    } catch { return {}; } // none yet
  };

  async function check(h: Hands, text: string, need?: Lacking): Promise<Verdict> {
    const memory = h.looks.memory as Memory, { position, tick } = await h.self(), recipes = o.recipes();
    const last = lastStore(memory, tick), view = last && (tick - last.tick) * 1000 / 60 <= OLD_MS ? last.v : undefined;
    const rows = view ? {} : page(memory.surface);
    const have = (item: string): number => (view ? inStore(view, item) : rows[item] ?? 0);
    const named = namedItems(text, [...Object.keys(recipes), ...Object.keys(rows), ...(view?.networks.flatMap((n) => n.items.map((i) => i.name)) ?? [])]);
    if (need) named.set(need.what, named.get(need.what) ?? need.count);
    const items = [...named.keys()];
    if (items.some((i) => now() - (said.get(i) ?? -Infinity) < AGAIN_MS)) return { again: true };

    const held = items.filter((i) => have(i) > 0).slice(0, SHOWN).map((i) => {
      const count = named.get(i) ?? SOME;
      return (view && storeLine(view, i, count, position, view.networks))
        || `the robots' store on this planet holds ${have(i).toLocaleString('en-US')} ${i}: bag_request ${i} ${Math.min(have(i), count)}, robots bring it while you stand in that network`;
    });
    const crafted = items.flatMap((i) => {
      const r = recipes[i];
      if (have(i) > 0 || !r?.categories.some((c) => HAND.has(c)) || !r.ingredients.length || r.ingredients.some((g) => g.fluid || have(g.name) < g.amount)) return [];
      return [`${i} is crafted from ${r.ingredients.map((g) => `${g.name} (${have(g.name).toLocaleString('en-US')} in the robots' store)`).join(' and ')}: bag_request them, then craft ${i}`];
    }).slice(0, 1);
    if (!held.length && !crafted.length) return {};
    for (const i of items) said.set(i, now());
    return { refuse: `not taken yet: ${[held.join('; '), ...crafted].filter(Boolean).join('.\n')}. Get it and go on; if that does not work, report again.` };
  }

  /** A check that fails says nothing: it must never stand in the way of a report. */
  const safe = (h: Hands, text: string, need?: Lacking): Promise<Verdict> => check(h, text, need).catch(() => ({}));

  /**
   * finish_task of named (the tools with their own answers to a block, store.ts namesStore), with status blocked: refused when the store
   * has it; a report refused before goes to finish_task of plain, so no other answer turns it down a second time.
   */
  function finish(named: ToolRegistry, plain: ToolRegistry): ToolRegistry {
    const out = new ToolRegistry();
    for (const { name } of named.specs()) {
      const tool = named.get(name)!;
      out.add(name !== FINISH_TOOL ? tool : { ...tool, async run(h, i, ctx): Promise<ToolResult> {
        const v = i.status === 'blocked' ? await safe(h, `${i.reason ?? ''} ${i.waits_for ?? ''}`) : {};
        if (v.refuse) return { ok: false, reason: v.refuse };
        return (v.again ? plain.get(name)! : tool).run(h, i, ctx);
      } });
    }
    return out;
  }

  return { check: safe, finish };
}
export type StoreCheck = ReturnType<typeof storeCheck>['check'];
