// The repair_area tool, and the repair duty: between model steps (idle or waiting) an agent that stands near a badly damaged
// turret repairs it by itself (rig/src/routines/repair-area.ts), with no model call. Not while an attack is fresh, at most once
// per REPAIR_GAP_TICKS (longer after failures), and only with packs or parts to spare, and one agent per turret (a short team claim). State lives here: a new process starts fresh.
import { repairArea, repairHandsOf, underAttack, packsNeeded, shortReserve, FULL_BAG, MAX_RADIUS, PACK, REPAIR, type Damaged, type RepairHands } from '../../rig/src/routines/repair-area.ts';
import type { Player } from '../../rig/src/player.ts';
import { powerHands } from './hands-guard.ts';
import { recentTrouble } from './self-defence.ts';
import type { Upkeep, UpkeepReport } from './upkeep.ts';
import type { Tool, ToolResult } from './tools.ts';

export const REPAIR_GAP_TICKS = 3 * 3600;
/** A turret the duty could not mend is left for this long, doubling with each failure. */
export const SKIP_TICKS = 10 * 3600;
/** The doublings of the gap and of the skip stop here (16 times). */
export const MAX_DOUBLINGS = 4;
export const DUTY_TILES = 30;
/** A turret under this share of its health is worth the walk. */
export const DUTY_HEALTH = 0.6;
/** The duty also mends what is damaged this close round that turret. */
const DUTY_RADIUS = 8;
const DUTY_SECONDS = 60;
export const CLAIM_MS = 60_000;
export const repairKey = (d: Damaged) => `repair@${d.position.x},${d.position.y}`;
const TOOL_SECONDS = 150;

export const repairTool: Tool = {
  name: 'repair_area',
  description:
    'Repair what is damaged within radius tiles of x, y with repair packs, by hand: turrets first (the worst first), then belts, inserters, drills, poles. It crafts repair packs when you carry none (2 iron-gear-wheel and 2 electronic-circuit each), walks there and holds the button on each until it is whole. ' +
    'Only damage with a health bar on your screen (or seen by an earlier call) is known. Stops at once on an attack. Returns what was repaired, what is still damaged, what is missing and the packs used.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'radius'],
    properties: {
      x: { type: 'number', description: 'World x of the middle of the area.' }, y: { type: 'number', description: 'World y of it.' },
      radius: { type: 'number', description: `Tiles around it, up to ${MAX_RADIUS}; 15 is usual.` },
    },
  },
  routine: { name: REPAIR.name, version: REPAIR.version },
  effect: 'global', // mending a teammate's thing changes no layout
  deadlineSeconds: () => TOOL_SECONDS,
  async run(h, i, ctx) {
    const hands = repairHandsOf(powerHands(h) as unknown as Player);
    try {
      return await repairArea(hands, { x: Number(i.x), y: Number(i.y), radius: Number(i.radius), memory: h.looks.memory, maxSeconds: TOOL_SECONDS - 30, ...(ctx ? { signal: ctx.signal } : {}) }) as unknown as ToolResult;
    } finally { for (const k of ['at', 'around', 'inventory']) h.looks.changed(k); }
  },
};

export type DutyOptions = {
  hands: RepairHands;
  tick: () => Promise<number>;
  /** Takes a turret for this agent (false: a teammate has it). Absent: this agent alone. */
  claim?: (d: Damaged) => Promise<boolean>;
  trouble?: () => boolean;
};

/** No pack in the bag and not the parts to spare for n. */
const lacks = (inventory: { name: string; count: number }[], n: number) => !inventory.some((i) => i.name === PACK && i.count > 0) && !!shortReserve(inventory, n);

export function repairDuty(o: DutyOptions): (signal?: AbortSignal) => Promise<UpkeepReport | undefined> {
  // Both live in this process: a restart tries everything once again.
  let last = -Infinity, fails = 0; // runs in a row that mended nothing
  let starved: number | undefined; // the last failure was for want of parts for this many packs
  const lost = new Map<string, { n: number; until: number }>();
  const trouble = o.trouble ?? recentTrouble;
  const gap = () => REPAIR_GAP_TICKS * 2 ** Math.min(fails, MAX_DOUBLINGS);
  // reminder: it must not replace the low fuel notice or wake an agent that stands by
  const report = (line: string, ran: boolean, ok: boolean) => ({ line, ran, ok, reminder: true }) as UpkeepReport;
  return async (signal) => {
    if (signal?.aborted || trouble()) return undefined;
    try {
      const tick = await o.tick();
      if (tick - last < gap()) {
        // A backoff for want of material ends when the material is there; the shortest gap still holds.
        if (starved === undefined || tick - last < REPAIR_GAP_TICKS || lacks((await o.hands.self()).inventory, starved)) return undefined;
        fails = 0; starved = undefined;
      }
      const me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor) return undefined; // the model is using a window or its hand
      const seen = await o.hands.damaged();
      const skipped = (d: Damaged) => tick < (lost.get(repairKey(d))?.until ?? 0);
      const worst = seen
        .filter((d) => d.type.endsWith('turret') && d.health < d.max * DUTY_HEALTH && Math.hypot(d.position.x - me.position.x, d.position.y - me.position.y) <= DUTY_TILES && !skipped(d))
        .sort((a, b) => a.health / a.max - b.health / b.max);
      if (!worst.length || underAttack(await o.hands.combat())) return undefined;
      // Materials first: no walk for a turret there is nothing to mend with.
      if (!me.inventory.some((i) => i.name === PACK && i.count > 0)) {
        const at = worst[0]!, near = seen.filter((d) => Math.hypot(d.position.x - at.position.x, d.position.y - at.position.y) <= DUTY_RADIUS);
        const why = !(await o.hands.room()) ? FULL_BAG.replace(', then call again', '') : shortReserve(me.inventory, packsNeeded(near));
        if (why) {
          last = tick; fails++;
          starved = lacks(me.inventory, packsNeeded(near)) ? packsNeeded(near) : undefined;
          return report(`Repair: the ${at.name} at ${at.position.x}, ${at.position.y} is damaged and you carry no repair pack; ${why}.`, false, false);
        }
      }
      const claim = o.claim;
      let turret: Damaged | undefined;
      for (const d of worst) if (!claim || (await claim(d))) { turret = d; break; }
      if (!turret) return undefined;
      last = tick;
      const r = await repairArea(o.hands, {
        x: turret.position.x, y: turret.position.y, radius: DUTY_RADIUS, maxSeconds: DUTY_SECONDS, keepReserve: true,
        claim: async (d) => !skipped(d) && (!claim || claim(d)), ...(signal ? { signal } : {}),
      });
      if (!/^(attack|stopped)/.test(r.reason ?? '')) { // cut short is no failure
        const where = `${turret.name} at ${turret.position.x}, ${turret.position.y}:`;
        const itsFault = !!(r.skipped?.some((l) => l.startsWith(where) && !l.endsWith('a teammate is on it')) || (r.reason === 'time is over' && r.still_damaged.some((d) => d.x === turret.position.x && d.y === turret.position.y)));
        // A turret's own fault only skips that turret; a longer gap for it would keep the others waiting past its skip.
        fails = r.repaired.length || r.ok ? 0 : itsFault ? fails : fails + 1;
        if (itsFault) {
          const n = (lost.get(repairKey(turret))?.n ?? 0) + 1;
          lost.set(repairKey(turret), { n, until: tick + SKIP_TICKS * 2 ** Math.min(n - 1, MAX_DOUBLINGS) });
        } else lost.delete(repairKey(turret));
        const need = packsNeeded(r.still_damaged as unknown as Damaged[]);
        starved = r.missing && lacks((await o.hands.self()).inventory, need) ? need : undefined;
      }
      const line = `Repair (done for you): ${r.repaired.length} repaired${r.still_damaged.length ? `, ${r.still_damaged.length} still damaged` : ''}${r.reason ? ` (${r.reason}${r.missing ? `: ${r.missing}` : ''})` : ''}.`;
      return report(line, r.repaired.length > 0, r.ok);
    } catch {
      return undefined; // no character, or the screen cannot be read: a later boundary tries again
    }
  };
}

/** Upkeep with the repair duty behind it: it runs when a boundary step had nothing to do but perhaps a reminder, which is kept. */
export const withRepair = (upkeep: Upkeep, repair: (signal?: AbortSignal) => Promise<UpkeepReport | undefined>): Upkeep => ({
  ...upkeep,
  step: async (s) => {
    const first = await upkeep.step(s);
    if ((first && !('reminder' in first)) || s?.boundary === false || s?.watch) return first;
    const mended = await repair(s?.signal);
    return first && mended ? { ...mended, ran: first.ran || mended.ran, line: `${first.line} ${mended.line}` } : mended ?? first;
  },
});
