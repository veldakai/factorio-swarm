// A fake body for the gear tests: weapon and armour slots, a bag, a crafting queue that finishes at once and an armour window with a grid.
import type { Gear, GearHands, Slot, Stack } from '../../src/routines/gear-up.ts';
import type { Grid, Piece } from '../../src/routines/armour-grid.ts';

const GRIDS: Record<string, [number, number]> = { 'modular-armor': [5, 5], 'power-armor': [6, 8] };
export const stack = (name: string, count = 1): Stack => ({ name, count });

export function gearBody(bag: Stack[], over: Partial<Gear> = {}, o: { /** Takes the material of a craft from the bag. */ cost?: Record<string, Record<string, number>> } = {}) {
  const g: Gear = { guns: ['submachine-gun', null, null], ammo: [stack('firearm-magazine', 100), null, null], armor: null, selected: 1, known: { gun: true, armor: true }, queued: [],
    knows: { 'modular-armor': true, 'power-armor': true, 'energy-shield-equipment': true, 'solar-panel-equipment': true, 'battery-equipment': true, 'exoskeleton-equipment': true }, making: {}, ...over };
  const inv = bag.map((s) => ({ ...s })), calls: string[] = [];
  /** What lies in the grid, by armour: it goes and comes with the armour. */
  const grids: Record<string, Piece[]> = {};
  let hand: Stack | null = null, at: { slot: Slot | 'bag' | 'grid'; i: number; p?: Piece } | null = null, open = false;
  const add = (name: string, n: number) => { const s = inv.find((x) => x.name === name); if (s) s.count += n; else inv.push(stack(name, n)); };
  const take = (name: string, n: number) => { const s = inv.find((x) => x.name === name); if (s) s.count -= n; for (let i = inv.length - 1; i >= 0; i--) if (inv[i]!.count <= 0) inv.splice(i, 1); };
  const toBag = () => { if (hand) add(hand.name, hand.count); hand = null; };
  const read = async (): Promise<Grid | null> => {
    const size = GRIDS[g.armor ?? ''];
    if (!open || !size) return null;
    const has = (grids[g.armor!] ??= []);
    return { armour: g.armor!, width: size[0], height: size[1], shield: 50 * has.filter((p) => p.name === 'energy-shield-equipment').length, has: has.map((p) => ({ ...p })) };
  };
  const h = {
    gear: async () => structuredClone(g),
    self: async () => ({ inventory: inv.map((s) => ({ ...s })), cursor: hand, opened: open ? 'item' : 'none', position: { x: 0, y: 0 } }),
    craft: async (item: string, n = 1) => { calls.push(`craft ${n} ${item}`); for (const [k, m] of Object.entries(o.cost?.[item] ?? {})) take(k, m * n); add(item, n); return { ok: true, queued: n }; },
    pickItem: async (item: string) => { hand = inv.splice(inv.findIndex((s) => s.name === item), 1)[0]!; return { ok: true, count: hand.count }; },
    takeFromAmmoSlot: async () => ({ ok: false, reason: 'unused' }),
    clearCursor: async () => { toBag(); return { ok: true }; },
    closeGui: async () => { open = false; return { ok: true }; }, openInventory: async () => ({ ok: true }),
    freeBagSlot: async () => { at = { slot: 'bag', i: 0 }; return { x: 0, y: 0 }; },
    hudSlot: async (slot: Slot, i: number) => { at = { slot, i }; return { x: 1, y: 1 }; },
    grid: {
      open: async () => { open = true; calls.push('open grid'); return { ok: true }; },
      read,
      take: async (item: string) => { hand = inv.splice(inv.findIndex((s) => s.name === item), 1)[0] ?? null; return hand ? { ok: true } : { ok: false, reason: 'not there' }; },
      spot: async (_: Grid, p: Piece) => { at = { slot: 'grid', i: 0, p }; return { x: 2, y: 2 }; },
    },
    click: async () => {
      const { slot, i, p } = at!;
      if (slot === 'bag') return toBag();
      if (slot === 'ammo') { // the same kind is filled up to a stack, another one changes places with the hand
        const there = g.ammo[i], k = there && hand && there.name === hand.name ? Math.min(100 - there.count, hand.count) : 0;
        calls.push(`ammo ${i} ${hand?.name ?? null}`);
        if (k > 0) { there!.count += k; if ((hand!.count -= k) <= 0) hand = null; return; }
        [g.ammo[i], hand] = [hand, there ?? null];
        return;
      }
      if (slot === 'grid') { grids[g.armor!]!.push(p!); calls.push(`grid ${p!.x},${p!.y} ${p!.name}`); if (hand && --hand.count <= 0) hand = null; return; }
      const was = slot === 'gun' ? g.guns[i] : slot === 'armor' ? g.armor : null, put = hand?.name ?? null;
      hand = was ? stack(was) : null;
      if (slot === 'gun') g.guns[i] = put; else if (slot === 'armor') g.armor = put;
      calls.push(`${slot} ${i} ${put}`);
    },
  } as unknown as GearHands;
  return { h, g, inv, calls, grids, has: (n: string) => inv.find((s) => s.name === n)?.count ?? 0, hand: () => hand };
}
