// The armour duty: an agent never goes about without armour while the team has the material. With no model call it puts on the best
// armour in the bag, puts equipment from the bag into the grid of the worn armour, and, wearing less than heavy armour, fetches the
// copper and steel from the team's chests and makes heavy armour. It runs first at every upkeep boundary (so right after a respawn),
// before a tool that goes further than TRIP_TILES, and after the own corpse was emptied. Dearer armour is made only by gear_up on the
// model's word. State lives here: a new process starts fresh.
import { ARMOR, betterArmour, forGrid, gearUp, missingLine, shortOf, wantsArmor, type GearHands, type Stack } from '../../rig/src/routines/gear-up.ts';
import { takeStock, type ArmHands } from '../../rig/src/routines/arm.ts';
import { loadGameData, type Recipe } from '../../rig/src/gamedata.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { CHEST_TICKS, chestsWith, type Chest } from './chests.ts';
import { ToolRegistry, type Tool, type ToolResult } from './tools.ts';
import type { Upkeep, UpkeepReport } from './upkeep.ts';

/** A tool aimed further away than this is a trip. */
export const TRIP_TILES = 100;
/** The duty walks no further than this to a chest. */
export const FETCH_TILES = 150;
/** For both chests together, and for the craft (8 s and what is queued before it): within the 90 s a step's hooks have. */
export const FETCH_MS = 45_000;
const CRAFT_MS = 20_000;
/** After a try that brought nothing: 3, 6, 12, then 24 game minutes. */
export const RETRY_TICKS = 3 * 3600;
const MAX_DOUBLINGS = 3;
/** What the duty may add to a tool's time. */
export const ARMOUR_SECONDS = 80;
/** The loop's own limit for a tool that names none (loop.ts). */
const TOOL_SECONDS = 120;
/** Calls that must not wait: a fight arms by itself (stocks.ts). */
const AT_ONCE = /^(look_|open_|close_|board_|glance$|chat$|fight$|clear_nest$)/;

export type ArmourOptions = {
  hands: GearHands; /** For taking from chests. */ take: ArmHands; tick: () => Promise<number>;
  /** What the team's chests hold (chests.ts teamChests). */
  chests: () => Promise<Chest[]>;
  /** An enemy that moves is on the screen: not now. */
  enemies?: () => Promise<boolean>;
  /** Whether the straight way to a chest is clear of biters seen lately. */
  safe?: (from: Pos, to: Pos) => boolean;
  /** Looks at a chest again after a take, for what the team knows of it. */
  look?: (chest: { name: string; position: Pos }) => Promise<unknown>;
  recipes?: Record<string, Recipe>; now?: () => number;
  /** Wraps the work outside upkeep, for the trace. */
  trip?: (what: string, work: () => Promise<string | undefined>) => Promise<string | undefined>;
};

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

export function armourDuty(o: ArmourOptions) {
  const now = o.now ?? Date.now;
  const recipes = () => o.recipes ?? loadGameData().recipes;
  let busy = false, after = -Infinity, fails = 0, said = '', filled = '';
  /** The last try failed with all plates in the bag: having them is then no reason to try before its time. */
  let hadPlates = false;
  /** What the grid was last filled from: the same pieces left in the bag did not fit or are not wanted. */
  const pieces = (armour: string | null, bag: Stack[]) => `${armour}: ${bag.filter((s) => s.name.endsWith('-equipment')).map((s) => `${s.name} ${s.count}`).sort().join(', ')}`;

  /** Takes what is short from chests that hold all of it; nothing is taken while one item has no chest. */
  const fetch = async (short: Record<string, number>, from: Pos, tick: number, signal?: AbortSignal): Promise<string | undefined> => {
    const list = await o.chests(), end = now() + FETCH_MS;
    const found = Object.entries(short).map(([item, n]) => ({ item, n, chest: list
      .filter((c) => !c.feeds && tick - c.tick <= CHEST_TICKS && (c.items[item] ?? 0) >= n && dist(from, c) <= FETCH_TILES && (o.safe?.(from, c) ?? true))
      .sort((a, b) => dist(from, a) - dist(from, b))[0] }));
    const none = found.filter((f) => !f.chest).map((f) => f.item);
    if (none.length) return `no chest within ${FETCH_TILES} tiles is known to hold enough ${none.join(' and ')}`;
    for (const { item, n, chest } of found.sort((a, b) => dist(from, a.chest!) - dist(from, b.chest!))) {
      const at = { name: chest!.name, position: { x: chest!.x, y: chest!.y } };
      const r = await takeStock(o.take, at, item, () => n, { ...(signal ? { signal } : {}), deadline: end, now });
      await o.look?.(at).catch(() => {});
      if (r.taken < n) return `could not take ${n} ${item} from the ${at.name} at ${at.position.x}, ${at.position.y}: ${r.reason ?? `only ${r.taken}`}`;
    }
    return undefined;
  };

  /** told: a line that stands since the last time is said again (a trip starts without armour). */
  const step = async (signal?: AbortSignal, told = false): Promise<UpkeepReport | undefined> => {
    if (busy || signal?.aborted) return undefined;
    busy = true;
    const report = (text: string, ran: boolean, ok: boolean) => ({ line: `Armour: ${text}.`, ran, ok, reminder: true }) as UpkeepReport;
    const bare = (why: string): UpkeepReport | undefined => {
      if (why === said && !told) return undefined;
      said = why;
      return report(`you wear no good armour; ${why}`, false, false);
    };
    try {
      const g = await o.hands.gear(), me = await o.hands.self(), bag = me.inventory;
      if (me.opened !== 'none' || me.cursor || !me.position) return undefined; // the model is using a window or its hand
      const better = betterArmour(g, bag), wants = wantsArmor(g) && !better, grid = forGrid(g, bag).length > 0 && pieces(g.armor, bag) !== filled;
      if (!better && !wants && !grid) { if (!wantsArmor(g)) { fails = 0; after = -Infinity; said = ''; } return undefined; }
      if (await o.enemies?.()) return undefined;
      const tick = await o.tick();
      const short = wants && !g.queued.includes(ARMOR) ? shortOf(ARMOR, bag, recipes()) : {};
      const lacks = Object.keys(short).length > 0;
      if (lacks) hadPlates = false;
      if (tick < after && (lacks || !wants || hadPlates)) {
        return told && wants ? bare(lacks ? missingLine(ARMOR, short) : `${ARMOR} could not be made or put on a moment ago: gear_up says why`) : undefined;
      }
      const failed = () => { after = tick + RETRY_TICKS * 2 ** Math.min(fails, MAX_DOUBLINGS); fails++; };
      if (lacks) {
        const why = await fetch(short, me.position, tick, signal);
        if (why) {
          if (signal?.aborted) return undefined; // something came first
          failed();
          // one of the two may have been taken
          const now = shortOf(ARMOR, (await o.hands.self()).inventory, recipes());
          if (!grid) return bare(`${missingLine(ARMOR, Object.keys(now).length ? now : short)}; ${why}`);
        }
      }
      const r = await gearUp(o.hands, { armourOnly: true, craftWaitMs: CRAFT_MS, recipes: recipes(), ...(signal ? { signal } : {}) });
      const then = await o.hands.gear();
      if (r.ok) { filled = pieces(then.armor, (await o.hands.self()).inventory); if (!wantsArmor(then)) { fails = 0; after = -Infinity; said = ''; } }
      else if (!signal?.aborted && !/still crafting|no character/.test(r.reason ?? '')) {
        failed();
        hadPlates = Object.keys(shortOf(ARMOR, (await o.hands.self()).inventory, recipes())).length === 0;
      }
      return r.did.length || !r.ok ? report(`${r.did.join(', ') || 'nothing done'}: ${r.line}`, r.did.length > 0, r.ok) : undefined;
    } catch {
      return undefined; // no character, or the screen cannot be read: the next boundary tries again
    } finally { busy = false; }
  };

  const outside = (what: string, signal?: AbortSignal, told = false): Promise<string | undefined> => {
    const work = async () => (await step(signal, told))?.line;
    return o.trip ? o.trip(what, work) : work();
  };

  /** Where the team saw what gear_up is short of. */
  const lies = async (missing: Record<string, Record<string, number>>): Promise<string[]> => {
    const all: Record<string, number> = {};
    for (const m of Object.values(missing)) for (const [k, n] of Object.entries(m)) all[k] = (all[k] ?? 0) + n;
    const [list, me, tick] = [await o.chests(), await o.hands.self(), await o.tick()];
    return Object.entries(all).map(([item, n]) => {
      const at = me.position && (chestsWith(list, item, me.position, tick, n) || chestsWith(list, item, me.position, tick, 1)).split('; ')[0];
      return `${n} ${item}: ${at || 'no chest seen with it'}`;
    });
  };

  const wrap = (tool: Tool): Tool => {
    // what gear_up is short of, and the magazines a nearly empty turret needs (turret-topup.ts)
    const saying = (r: ToolResult) => {
      const missing = (r as { missing?: Record<string, Record<string, number>> }).missing;
      return missing && Object.keys(missing).length ? lies(missing).catch(() => []).then((lies_at) => ({ ...r, lies_at }) as ToolResult) : r;
    };
    if (tool.name === 'gear_up') return { ...tool, run: async (h, i, ctx) => saying(await tool.run(h, i, ctx)) };
    const { x, y } = tool.input_schema.properties;
    if (AT_ONCE.test(tool.name) || !x || !y) return tool;
    return { ...tool,
      deadlineSeconds: (i) => Math.max(tool.deadlineSeconds?.(i) ?? 0, TOOL_SECONDS) + ARMOUR_SECONDS,
      run: async (h, i, ctx) => {
        const me = await o.hands.self().then((s) => s.position, () => null);
        const far = me && Number.isFinite(i.x) && Number.isFinite(i.y) && dist(me, { x: i.x as number, y: i.y as number }) > TRIP_TILES;
        const first = far ? await outside('armour before a trip', ctx?.signal, true) : undefined;
        const done = await tool.run(h, i, ctx), r = tool.name === 'insert_into' ? await saying(done) : done;
        // the corpse gives the armour back with what is in its grid
        const again = r.ok && tool.name === 'mine' && i.name === 'character-corpse' ? await outside('armour from the corpse', ctx?.signal) : undefined;
        if (first || again) h.looks?.changed?.('inventory');
        return first || again ? { ...r, armour: [first, again].filter(Boolean).join(' ') } as ToolResult : r;
      } };
  };

  return { step, /** The tools as the model gets them. */ tools: (reg: ToolRegistry): ToolRegistry => new ToolRegistry().add(...reg.specs().map((s) => wrap(reg.get(s.name)!))) };
}
export type ArmourDuty = ReturnType<typeof armourDuty>;

/** Upkeep with the armour duty before it: a standing notice (no coal for a furnace) must not keep an agent bare. */
export const withArmour = (upkeep: Upkeep, armour: Pick<ArmourDuty, 'step'>): Upkeep => ({
  ...upkeep,
  step: async (s) => {
    const first = s?.boundary === false ? undefined : await armour.step(s?.signal);
    const then = s?.signal?.aborted ? undefined : await upkeep.step(s);
    return first && then ? { ...then, ran: first.ran || then.ran, line: `${first.line} ${then.line}` } : then ?? first;
  },
});
