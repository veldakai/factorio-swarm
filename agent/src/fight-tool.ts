// The fight tool, and the notice of an attack: one line for the next prompt when an attack alert is new.
import type { Alert, Combat } from '../../rig/src/combat.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { fight, FIGHT, MAX_FIGHT_SECONDS, type FightHands } from '../../rig/src/routines/fight.ts';
import type { StopReason } from '../../rig/src/cancel.ts';
import { powerHands } from './hands-guard.ts';
import { hasDied, type Tool, type ToolResult } from './tools.ts';

/** An alert older than this is not news. */
export const NEW_ALERT_TICKS = 30 * 60;
/** One attack: alerts this near to one already told, this soon after. */
export const SAME_TILES = 40;
export const SAME_TICKS = 60 * 60;
const READ_EVERY_MS = 3000;
type Told = { x: number; y: number; tick: number };
const KIND = 'attack';
const told = (m: Memory, tick: number): Told[] => (m.recall<Told[]>(KIND, 'told', { tick, wall: 0 })?.value ?? []).filter((t) => tick - t.tick < SAME_TICKS && tick >= t.tick);
const tell = (m: Memory, x: number, y: number, tick: number): void => m.remember(KIND, 'told', [...told(m, tick), { x, y, tick }], { tick, wall: Date.now() });

/** The newest attack alert that is new and not told yet. */
export function freshAttack(alerts: Alert[], tick: number, before: Told[]): Alert | undefined {
  return alerts.find((a) => tick - a.tick <= NEW_ALERT_TICKS && !before.some((t) => Math.hypot(t.x - a.x, t.y - a.y) <= SAME_TILES));
}

export function attackText(a: Alert, c: Pick<Combat, 'tick' | 'enemies'>): string {
  const what = a.type === 'turret_fire' ? `${a.name} firing` : a.type === 'entity_destroyed' ? `${a.name} destroyed` : `${a.name} hit`;
  const seen = c.enemies.filter((e) => e.kind !== 'unit-spawner' && e.kind !== 'turret').map((e) => `${e.count} ${e.name}`).join(', ');
  return `ATTACK at ${Math.round(a.x)}, ${Math.round(a.y)}: ${what} ${Math.max(0, Math.round((c.tick - a.tick) / 60))} s ago${seen ? `, ${seen} seen` : ''}. Go and fight (fight tool), or say who does.`;
}

export type AttackWatch = {
  /** True while an attack waits to be told. */
  pending(): Promise<boolean>;
  /** True once per attack: ends a wait, not every wait after it. */
  wake(): Promise<boolean>;
  /** The line, once per attack. */
  line(): Promise<string | undefined>;
};

/** read is asked at most every 3 s, and only when somebody asks here. A failed read is no news. */
export function attackWatch(read: () => Promise<Combat>, memory: Memory, now: () => number = Date.now): AttackWatch {
  let at = -Infinity, c: Combat | undefined, woken = -1;
  const news = async (): Promise<Alert | undefined> => {
    if (now() - at >= READ_EVERY_MS) {
      at = now();
      c = await read().catch(() => undefined);
    }
    return c && freshAttack(c.alerts, c.tick, told(memory, c.tick));
  };
  return {
    pending: async () => !!await news(),
    async wake() {
      const a = await news();
      if (!a || a.type === 'turret_fire' || a.tick <= woken) return false; // turrets at work: told in the next step, nothing is broken off
      woken = c!.tick;
      return true;
    },
    async line() {
      const a = await news();
      if (!a) return undefined;
      tell(memory, a.x, a.y, c!.tick);
      return attackText(a, c!);
    },
  };
}

/** The tool; interrupted tells when a chat line is waiting. */
export const fightTool = (interrupted?: () => Promise<boolean>): Tool => ({
  name: 'fight',
  description:
    'Defend a place against biters: walks towards x, y and shoots the nearest enemy (holding the shoot key, as a player does) while enemies are on screen, ' +
    'closing in when they are out of range and stepping back when hurt (towards your turrets); gives up under a quarter of your health. Use it at once when an ATTACK line or a player reports one. ' +
    `Needs a gun with firearm-magazine in its ammunition slot (4 iron plates each, craft by hand; take 5 or more). Ends when no enemy is on screen for 3 s, after max_seconds (at most ${MAX_FIGHT_SECONDS}), or out of ammunition; a chat line stops it too. ` +
    'Returns ok, enemies_seen, enemies_left, health, magazines_left and what was destroyed.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'max_seconds'], // required: the registry has no optional parameters left
    properties: {
      x: { type: 'number', description: 'World x of the attacked place.' }, y: { type: 'number', description: 'World y of it.' },
      max_seconds: { type: 'integer', description: `Upper limit in seconds, 10 to ${MAX_FIGHT_SECONDS}; 60 is usual.` },
    },
  },
  routine: { name: FIGHT.name, version: FIGHT.version },
  effect: 'global', // walks and spends ammunition; nothing is built or taken
  deadlineSeconds: (i) => Math.min(Math.max(Number(i.max_seconds) || 60, 10), MAX_FIGHT_SECONDS) + 30,
  watch: (h) => {
    const died = hasDied(h);
    return async (): Promise<StopReason | undefined> => {
      if (interrupted && (await interrupted().catch(() => false))) return 'chat';
      return (await died?.()) ? 'died' : undefined;
    };
  },
  async run(h, i, ctx) {
    const target = { x: Number(i.x), y: Number(i.y) };
    // powerHands: the full set of hands (the guard has no narrower one for a routine that only walks and shoots).
    const r = await fight(powerHands(h) as unknown as FightHands, {
      target, maxSeconds: Math.max(Number(i.max_seconds) || 60, 10), ...(ctx ? { signal: ctx.signal } : {}),
    });
    try { // what was remembered around the fight may be untrue now; a fight that ended well is no news any more
      for (const k of ['around', 'at', 'inventory']) h.looks.changed(k);
      if (r.ok) tell(h.looks.memory, target.x, target.y, (await h.self()).tick);
    } catch { /* only notes */ }
    return r as unknown as ToolResult;
  },
});
