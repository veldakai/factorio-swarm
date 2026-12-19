// Shared test doubles: a fake player and a fake clock.
import type { Hands } from '../../src/tools.ts';

export type Calls = [string, ...unknown[]][];

/** A fake Player. Records every call; each method can be overridden. */
export function fakeHands(over: Partial<Record<Exclude<keyof Hands, 'releaseAll'>, (...a: any[]) => any>> = {}): { hands: Hands; calls: Calls } {
  const calls: Calls = [];
  const base: Record<Exclude<keyof Hands, 'releaseAll'>, (...a: any[]) => any> = {
    self: async () => ({ name: 'a1', tick: 1, surface: 'nauvis', position: { x: 1, y: 2 }, zoom: 1, render_mode: 'game', resolution: { width: 1, height: 1 }, scale: 1.25, density: 2, walking: { walking: false, direction: 0 }, mining: { mining: false, progress: 0 }, selected: null, cursor: null, cursor_ghost: null, opened: 'none', health: 250, reach: { build: 10, reach: 10, resource: 2.7 }, inventory: [{ name: 'wood', count: 4 }], crafting: [], research: null }),
    nearby: async () => [{ name: 'iron-ore', type: 'resource', position: { x: 10.04, y: 5.06 }, box: {}, direction: 0, amount: 300, minable: true, dist: 3.14159 }],
    walkTo: async (p: any) => ({ ok: true, position: p }),
    mine: async () => ({ ok: true, gained: { 'iron-ore': 1 } }),
    pickItem: async () => ({ ok: true, count: 5 }),
    place: async () => ({ ok: true, entity: { name: 'stone-furnace' } }),
    craft: async () => ({ ok: true, queued: 1 }),
    chat: async () => ({ ok: true }),
    openMap: async () => ({ ok: true, render_mode: 'chart' }),
    closeMap: async () => ({ ok: true }),
    closeGui: async () => ({ ok: true }),
  };
  const hands: any = {};
  for (const k of Object.keys(base) as Exclude<keyof Hands, 'releaseAll'>[]) {
    hands[k] = (...a: unknown[]) => { calls.push([k, ...a]); return (over[k] ?? base[k])(...a); };
  }
  return { hands: hands as Hands, calls };
}

/** A clock that only moves when told. */
export function fakeClock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
