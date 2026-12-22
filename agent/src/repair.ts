// The repair_area tool, and the repair duty: between model steps (idle or waiting) an agent that stands near a badly damaged
// turret repairs it by itself (rig/src/routines/repair-area.ts), with no model call. Not while an attack is fresh, at most once
// per REPAIR_GAP_TICKS, and one agent per turret (a short team claim). State lives here: a new process starts fresh.
import { repairArea, repairHandsOf, underAttack, MAX_RADIUS, REPAIR, type Damaged, type RepairHands } from '../../rig/src/routines/repair-area.ts';
import type { Player } from '../../rig/src/player.ts';
import { powerHands } from './hands-guard.ts';
import { recentTrouble } from './self-defence.ts';
import type { Upkeep, UpkeepReport } from './upkeep.ts';
import type { Tool, ToolResult } from './tools.ts';

export const REPAIR_GAP_TICKS = 3 * 3600;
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

export function repairDuty(o: DutyOptions): (signal?: AbortSignal) => Promise<UpkeepReport | undefined> {
  let last = -Infinity;
  const trouble = o.trouble ?? recentTrouble;
  return async (signal) => {
    if (signal?.aborted || trouble()) return undefined;
    try {
      const tick = await o.tick();
      if (tick - last < REPAIR_GAP_TICKS) return undefined;
      const me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor) return undefined; // the model is using a window or its hand
      const worst = (await o.hands.damaged())
        .filter((d) => d.type.endsWith('turret') && d.health < d.max * DUTY_HEALTH && Math.hypot(d.position.x - me.position.x, d.position.y - me.position.y) <= DUTY_TILES)
        .sort((a, b) => a.health / a.max - b.health / b.max);
      if (!worst.length || underAttack(await o.hands.combat())) return undefined;
      let turret: Damaged | undefined;
      for (const d of worst) if (!o.claim || (await o.claim(d))) { turret = d; break; }
      if (!turret) return undefined;
      last = tick;
      const r = await repairArea(o.hands, { x: turret.position.x, y: turret.position.y, radius: DUTY_RADIUS, maxSeconds: DUTY_SECONDS, ...(o.claim ? { claim: o.claim } : {}), ...(signal ? { signal } : {}) });
      const line = `Repair (done for you): ${r.repaired.length} repaired${r.still_damaged.length ? `, ${r.still_damaged.length} still damaged` : ''}${r.reason ? ` (${r.reason}${r.missing ? `: ${r.missing}` : ''})` : ''}.`;
      // reminder: it must not replace the low fuel notice or wake an agent that stands by
      return { line, ran: r.repaired.length > 0, ok: r.ok, reminder: true } as UpkeepReport;
    } catch {
      return undefined; // no character, or the screen cannot be read: a later boundary tries again
    }
  };
}

/** Upkeep with the repair duty behind it: it runs when a boundary step had nothing else to do. */
export const withRepair = (upkeep: Upkeep, repair: (signal?: AbortSignal) => Promise<UpkeepReport | undefined>): Upkeep => ({
  ...upkeep,
  step: async (s) => (await upkeep.step(s)) ?? (s?.boundary === false || s?.watch ? undefined : repair(s?.signal)),
});
