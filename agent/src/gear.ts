// The gear duty: between model steps, at the upkeep boundary, an agent that could wear the submachine gun or heavy armour and
// does not runs gear_up by itself (rig/src/routines/gear-up.ts), at most once per GEAR_GAP_TICKS and with no model call. It waits
// while a window is open or the hand holds something; the caller watches the step for an attack. Missing material is said once
// per run. State lives here: a new process starts fresh.
import { gearUp, shortOf, missingLine, wantsGun, wantsArmor, wantsSwap, wantsAmmo, GUN, ARMOR, type GearHands } from '../../rig/src/routines/gear-up.ts';
import { loadGameData, type Recipe } from '../../rig/src/gamedata.ts';
import type { Upkeep, UpkeepReport } from './upkeep.ts';

export const GEAR_GAP_TICKS = 3 * 3600;
/** Failed attempts per run, after which the duty stops (the gear_up tool stays). */
export const MAX_GEAR_FAILURES = 5;

export function gearDuty(o: { hands: GearHands; tick: () => Promise<number>; recipes?: Record<string, Recipe> }): (signal?: AbortSignal) => Promise<UpkeepReport | undefined> {
  let last = -Infinity, failures = 0;
  const said = new Set<string>();
  return async (signal) => {
    if (failures >= MAX_GEAR_FAILURES || signal?.aborted) return undefined;
    try {
      const tick = await o.tick();
      if (tick - last < GEAR_GAP_TICKS) return undefined;
      const g = await o.hands.gear(), me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor) return undefined; // the model is using a window or its hand
      const recipes = o.recipes ?? loadGameData().recipes;
      const short: string[] = [];
      let can = wantsSwap(g) || wantsAmmo(g, me.inventory);
      for (const [item, wanted] of [[GUN, wantsGun(g)], [ARMOR, wantsArmor(g)]] as const) {
        if (!wanted) continue;
        const m = me.inventory.some((s) => s.name === item) || g.queued.includes(item) ? {} : shortOf(item, me.inventory, recipes);
        if (!Object.keys(m).length) can = true;
        else if (!said.has(item)) { said.add(item); short.push(missingLine(item, m)); }
      }
      if (!can) return short.length ? { line: `Gear: ${short.join('; ')}; gear_up makes it when your bag holds that.`, ran: false, ok: false } : undefined;
      last = tick;
      const r = await gearUp(o.hands, { recipes, ...(signal ? { signal } : {}) });
      if (!r.ok) failures++;
      return { line: `Gear: ${r.line}`, ran: r.did.length > 0, ok: r.ok };
    } catch {
      failures++; // no character, or the screen cannot be read: the next boundary tries again
      return undefined;
    }
  };
}

/** Upkeep with the gear duty behind it: it runs when a boundary step had nothing else to do. */
export const withGear = (upkeep: Upkeep, gear: (signal?: AbortSignal) => Promise<UpkeepReport | undefined>): Upkeep => ({
  ...upkeep,
  step: async (s) => (await upkeep.step(s)) ?? (s?.boundary === false ? undefined : gear(s?.signal)),
});
