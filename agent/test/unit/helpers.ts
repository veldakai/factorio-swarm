// Shared test doubles: a fake player with fake looks (over the real Memory), and a fake clock.
import { Memory } from '../../../rig/src/memory.ts';
import type { FullHands, Hands } from '../../src/tools.ts';

export type Calls = [string, ...unknown[]][];
type Fn = (...a: any[]) => any;
type MotorKey = Exclude<keyof FullHands, 'looks' | 'bridge' | 'name' | 'window'>; // the rest are functions; those three are data (set below)
type LookKey = keyof Hands['looks'];
const MOTOR_LOOKS = ['startResearch', 'setRecipe', 'feedLab', 'reach', 'availablePacks'] as const; // motor primitives reached through the looks: no memory

const SELF = {
  name: 'a1', tick: 1, surface: 'nauvis', body_surface: 'nauvis', position: { x: 1.04, y: 2 }, zoom: 1, render_mode: 'game', resolution: { width: 1, height: 1 }, scale: 1.25, density: 2,
  walking: { walking: false, direction: 0 }, mining: { mining: false, progress: 0 }, selected: { name: 'tree-01' }, cursor: null, cursor_ghost: null, opened: 'none', health: 250,
  reach: { build: 10, reach: 10, resource: 2.7 }, inventory: [{ name: 'wood', count: 4 }], crafting: [{ recipe: 'x', count: 1 }], research: { name: 'r', progress: 0.5 },
};
const OPENED = { name: 'wooden-chest', type: 'container', position: { x: 3, y: 3 }, status: 'normal', recipe: null, progress: null, inventories: { contents: { size: 16, items: [{ slot: 1, name: 'wood', count: 10 }] } } };

/**
 * A fake Player. Records every call (looks calls as "looks.NAME"). The looks remember with the real Memory: a second
 * call without refresh is remembered (age grows by 30 ticks per call), refresh or an invalidation makes it fresh.
 * Override any method; looksOver replaces a look's value.
 */
export function fakeHands(over: Partial<Record<MotorKey, Fn>> = {}, looksOver: Partial<Record<LookKey, Fn>> = {}): { hands: FullHands; calls: Calls; memory: Memory } {
  const calls: Calls = [];
  const memory = new Memory();
  let tick = 1000;
  const base: Record<MotorKey, Fn> = {
    self: async () => SELF,
    walkTo: async (p: any) => ({ ok: true, position: p }),
    mine: async () => ({ ok: true, gained: { 'iron-ore': 1 } }),
    nearby: async () => [],
    call: async () => ({ ok: true, result: '{"ok":true}' }),
    pickItem: async () => ({ ok: true, count: 5 }),
    place: async () => ({ ok: true, entity: { name: 'stone-furnace' } }),
    craft: async () => ({ ok: true, queued: 1 }),
    cancelCraft: async () => ({ ok: true, cancelled: 1, left: 0, back: { 'iron-plate': 2 } }),
    chat: async () => ({ ok: true }),
    openMap: async () => ({ ok: true, render_mode: 'chart' }),
    closeMap: async () => ({ ok: true }),
    closeGui: async () => ({ ok: true }),
    openEntity: async () => ({ ok: true, opened: OPENED }),
    opened: async () => OPENED,
    insertInto: async () => ({ ok: true, moved: 5, requested: null }),
    takeFrom: async () => ({ ok: true, taken: { 'iron-plate': 3 } }),
    pickFromSlot: async () => ({ ok: true, item: 'wood', count: 10 }),
    putInSlot: async () => ({ ok: true, item: 'wood', count: 10 }),
    stashInto: async () => ({ ok: true, moved: 0 }),
    releaseAll: async () => {},
    rotateEntity: async (e: any, d: any) => ({ ok: true, entity: { ...e, direction: d } }),
    replaceEntity: async (e: any) => ({ ok: true, entity: e }),
    pickUpEntity: async () => ({ ok: true, gained: { 'transport-belt': 1 } }),
    view: async () => ({ position: { x: 1, y: 2 }, zoom: 1, render_mode: 'game', density: 2 }),
    toScreen: (p: any) => ({ x: 640 + p.x * 16, y: 360 + p.y * 16 }),
    toWorld: (s: any) => ({ x: (s.x - 640) / 16, y: (s.y - 360) / 16 }),
    hover: async () => ({ ok: true, screen: { x: 640, y: 360 }, selected: null }),
    select: async () => ({ ok: true, screen: { x: 640, y: 360 } }),
    tap: async () => {},
    clearCursor: async () => ({ ok: true }),
    seq: async () => ({}),
    until: async (read: Fn, pred: Fn) => { const v = await read(); return { held: pred(v), value: v }; },
  };
  const values: Record<Exclude<LookKey, 'changed' | 'memory' | 'weapons' | 'atOnMap' | typeof MOTOR_LOOKS[number]>, [string, () => unknown]> = {
    inventory: ['inventory', () => [{ name: 'wood', count: 4 }, { name: 'stone', count: 9 }, { name: 'wood', count: 1 }]],
    around: ['around', () => ({ rect: { left_top: { x: -10, y: -6 }, right_bottom: { x: 10, y: 6 } }, entities: [
      { name: 'iron-ore', type: 'resource', position: { x: 10.04, y: 5.06 }, box: {}, direction: 0, amount: 300, minable: true, dist: 9.9 },
      { name: 'tree-01', type: 'tree', position: { x: 2, y: 1 }, box: {}, direction: 0, minable: true, dist: 2.2 }], resources: [{ resource: 'iron-ore', tiles: 40, centroid: { x: 10, y: 5 }, box: {} }] })],
    at: ['at', () => ({ name: 'wooden-chest', type: 'container', position: { x: 3, y: 3 }, contents: [{ name: 'wood', count: 10 }] })],
    find: ['find', () => ({ total: 1, things: [{ position: { x: 4, y: 5 } }] })],
    map: ['map', () => ({ rect: { left_top: { x: 0, y: 0 }, right_bottom: { x: 100, y: 60 } }, position: { x: 50, y: 30 }, zoom: 0.3, render_mode: 'chart', patches: [{ resource: 'coal', tiles: 20, centroid: { x: 40.25, y: 20 }, box: {} }] })],
    combat: ['combat', () => ({ tick: 0 })],
    power: ['power', () => undefined],
    powerPole: ['powerPole', () => undefined],
    powerIcon: ['powerIcon', () => undefined],
    richness: ['richness', () => ({ resource: 'iron-ore', position: { x: 10, y: 5 }, amount: 1234 })],
    shore: ['shore', () => ({ area: { left_top: { x: 0, y: 0 }, right_bottom: { x: 40, y: 40 } }, water: 30, spots: [{ position: { x: 12.5, y: 20.5 }, direction: 'south', stand: { x: 12.5, y: 18.5 }, distance: 3.2 }] })],
    shoreNearest: ['shore', () => ({ from: { x: 1, y: 2 }, centre: { x: 1, y: 2 }, steps: 1, radius: 48, seconds: 3.2, water: 30, spots: [
      { position: { x: 12.5, y: 20.5 }, direction: 'south', stand: { x: 12.5, y: 18.5 }, distance: 3.2, walk: 21 },
      { position: { x: 30.5, y: 20.5 }, direction: 'north', stand: { x: 30.5, y: 22.5 }, distance: 25, walk: null }] })],
    soil: ['soil', () => ({ area: { left_top: { x: 0, y: 0 }, right_bottom: { x: 80, y: 80 } }, total: { yumako: { soil_tiles: 90, covered_tiles: 9 }, jellynut: { soil_tiles: 0, covered_tiles: 0 } }, yumako: [{ x: 40.5, y: 40.5, soil_tiles: 90, free_cells: 8, own_buildings: 1, covered_tiles: 9, wetland_tiles: 3 }], jellynut: [], towers: [] })],
    crafting: ['crafting', () => [{ recipe: 'iron-gear-wheel', count: 2 }]],
    research: ['research', () => ({ name: 'automation', progress: 0.25 })],
    production: ['production_10m', () => ({ frame: '10m', rows: [{ item: 'iron-plate', produced: 30, consumed: 12 }, { item: 'iron-ore', produced: 32, consumed: 30 }] })],
    technologies: ['technologies', () => ({ current: { name: 'automation', progress: 0.25 }, queue: ['automation'], available: [{ name: 'lamp', units: 10, seconds: 15, packs: { 'automation-science-pack': 1 }, progress: 0 }], by_action: [] })],
  };
  const looks: any = {
    memory,
    weapons: async () => looksOver.weapons ? looksOver.weapons() : { guns: [{ name: 'pistol', count: 1 }], ammo: [{ name: 'firearm-magazine', count: 12 }] },
    changed: (kind: string) => { calls.push(['looks.changed', kind]); memory.invalidate(kind); },
  };
  const motorOut: Record<typeof MOTOR_LOOKS[number], unknown> = {
    startResearch: { ok: true, current: { name: 'automation', progress: 0 }, queue: ['automation'] },
    availablePacks: { ok: true, packs: new Set(['automation-science-pack']) },
    setRecipe: { ok: true, recipe: 'iron-gear-wheel', changed: true },
    feedLab: { ok: true, moved: 10, lab: { status: 'working', packs: { 'automation-science-pack': 10 } } },
    reach: 12,
  };
  for (const m of MOTOR_LOOKS) {
    looks[m] = async (...a: any[]) => { calls.push(['looks.' + m, ...a]); return looksOver[m] ? looksOver[m]!(...a) : motorOut[m]; };
  }
  // By default the map shows nothing in sight, so a look at something off screen walks.
  looks.atOnMap = async (...a: any[]) => { calls.push(['looks.atOnMap', ...a]); return looksOver.atOnMap ? looksOver.atOnMap(...a) : { ok: false, reason: 'not in sight on the map' }; };
  for (const [name, [kind, make]] of Object.entries(values)) {
    looks[name] = async (...a: any[]) => {
      calls.push(['looks.' + name, ...a]);
      if (looksOver[name as LookKey]) return looksOver[name as LookKey]!(...a);
      const opts = a[a.length - 1] ?? {};
      const key = JSON.stringify(a.slice(0, -1));
      tick += 30;
      const f = memory.recall<unknown>(kind, key, { tick, wall: 0 });
      if (f && !f.stale && !opts.refresh) return { ok: true, value: f.value, tick: f.tick, ageTicks: f.ageTicks, remembered: true };
      memory.remember(kind, key, make(), { tick, wall: 0 });
      return { ok: true, value: make(), tick, ageTicks: 0, remembered: false };
    };
  }
  const hands: any = { looks, name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 }, bridge: { raw: async () => { throw new Error('the fake bridge answers nothing'); } } };
  for (const k of Object.keys(base) as MotorKey[]) {
    hands[k] = (...a: unknown[]) => { calls.push([k, ...a]); return (over[k] ?? base[k])(...a); };
  }
  return { hands: hands as FullHands, calls, memory };
}

/** A clock that only moves when told. */
export function fakeClock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));