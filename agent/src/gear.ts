// The gear duty: between model steps, at the upkeep boundary, an agent that could wear the submachine gun or heavy armour and
// does not runs gear_up by itself (rig/src/routines/gear-up.ts), at most once per GEAR_GAP_TICKS and with no model call. It is
// kept harmless: it waits while a window is open, the hand holds something or a fight is near or just over, it crafts only with
// twice the raw material in the bag (the rest is for building), and after failures it waits longer each time. The caller watches
// the step for an attack. State lives here: a new process starts fresh.
import { gearUp, shortOf, missingLine, wantsGun, wantsArmor, wantsSwap, wantsAmmo, GUN, ARMOR, type GearHands, type Stack } from '../../rig/src/routines/gear-up.ts';
import { loadGameData, type Recipe } from '../../rig/src/gamedata.ts';
import { recentTrouble } from './self-defence.ts';
import type { Upkeep, UpkeepReport } from './upkeep.ts';

export const GEAR_GAP_TICKS = 3 * 3600;
/** The longest wait after repeated failures. */
export const MAX_GEAR_GAP_TICKS = 30 * 3600;

const half = (bag: Stack[]): Stack[] => bag.map((s) => ({ ...s, count: Math.floor(s.count / 2) }));

export function gearDuty(o: { hands: GearHands; tick: () => Promise<number>; recipes?: Record<string, Recipe> }): (signal?: AbortSignal) => Promise<UpkeepReport | undefined> {
  let last = -Infinity, failures = 0;
  const said = new Set<string>();
  return async (signal) => {
    if (signal?.aborted || recentTrouble()) return undefined;
    try {
      const tick = await o.tick();
      if (tick - last < Math.min(GEAR_GAP_TICKS * 2 ** Math.max(0, failures - 1), MAX_GEAR_GAP_TICKS)) return undefined;
      last = tick; // before the reads: without a character they fail, and that is not asked again at once
      const g = await o.hands.gear(), me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor) return undefined; // the model is using a window or its hand
      const recipes = o.recipes ?? loadGameData().recipes;
      const has = (item: string, bag: Stack[], queued: string[]) => bag.some((s) => s.name === item) || queued.includes(item);
      const spare = (item: string, bag: Stack[]) => !Object.keys(shortOf(item, half(bag), recipes)).length;
      const short: string[] = [], kept: string[] = [];
      let can = wantsSwap(g) || wantsAmmo(g, me.inventory);
      for (const [item, wanted] of [[GUN, wantsGun(g)], [ARMOR, wantsArmor(g)]] as const) {
        if (!wanted) continue;
        const m = has(item, me.inventory, g.queued) ? undefined : shortOf(item, me.inventory, recipes);
        if (!m || (!Object.keys(m).length && spare(item, me.inventory))) { can = true; continue; }
        const lacks = Object.keys(m).length > 0, key = lacks ? item : `${item} kept`;
        if (said.has(key)) continue;
        said.add(key);
        if (lacks) short.push(missingLine(item, m));
        else kept.push(`${item} is not crafted by itself with under twice its material in the bag (the rest is for building); gear_up makes it now`);
      }
      const notes = [...(short.length ? [`${short.join('; ')}; gear_up makes it when your bag holds that`] : []), ...kept];
      // reminder: advice, it must not replace the low fuel notice or wake an agent that stands by
      const report = (line: string, ran: boolean, ok: boolean) => ({ line: `Gear: ${line}`, ran, ok, reminder: true });
      if (!can) return notes.length ? report(`${notes.join('; ')}.`, false, false) : undefined;
      // gearUp crafts what it reads as researched: an item without material to spare reads as not researched
      const careful: GearHands = {
        ...o.hands,
        gear: async () => {
          const x = await o.hands.gear(), bag = (await o.hands.self()).inventory;
          const may = (item: string) => has(item, bag, x.queued) || spare(item, bag);
          return { ...x, known: { gun: x.known.gun && may(GUN), armor: x.known.armor && may(ARMOR) } };
        },
      };
      const r = await gearUp(careful, { recipes, ...(signal ? { signal } : {}) });
      // Ended by an attack or a chat message, still crafting, or no character: none of these says the duty does not work.
      if (r.ok) failures = 0;
      else if (!signal?.aborted && !/still crafting|no character/.test(r.reason ?? '')) failures++;
      return report([r.line, ...notes].join('; '), r.did.length > 0, r.ok);
    } catch {
      return undefined; // no character, or the screen cannot be read: a later boundary tries again
    }
  };
}

/** Upkeep with the gear duty behind it: it runs when a boundary step had nothing else to do. */
export const withGear = (upkeep: Upkeep, gear: (signal?: AbortSignal) => Promise<UpkeepReport | undefined>): Upkeep => ({
  ...upkeep,
  step: async (s) => (await upkeep.step(s)) ?? (s?.boundary === false ? undefined : gear(s?.signal)),
});
