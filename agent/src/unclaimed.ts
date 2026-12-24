// The line about unclaimed items in glance, look_around and look_map: landed cargo pods that still hold something and items on the ground
// (rig/src/unclaimed.ts), so that nobody has to point at them. What a pod holds is read as a player does it, by pointing at it: once, when
// the hands and the screen are free and no enemy is in sight, a few pods per look; after that it is remembered like any look.
import { readCombat } from '../../rig/src/combat.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Player } from '../../rig/src/player.ts';
import { viewRect } from '../../rig/src/looks.ts';
import type { Box, Hovered, Item, Pos } from '../../rig/src/senses.ts';
import { readUnclaimed, type Ground, type Pod } from '../../rig/src/unclaimed.ts';
import type { Hands } from './tools.ts';

/** Pods or items this near to each other are one line. */
export const TOGETHER_TILES = 16;
/** Pods pointed at in one look, nearest first; the next look goes on. */
export const HOVERS = 4;
const LINES = 3, IN_LINE = 6, KINDS = 5;

/** holds: absent when nobody looked inside yet. */
export type SeenPod = Pod & { holds?: Item[] };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;

/** The items, the most first. */
export function itemsText(items: { name: string; count: number }[]): string {
  const by = new Map<string, number>();
  for (const i of items) by.set(i.name, (by.get(i.name) ?? 0) + i.count);
  const all = [...by].sort((a, b) => b[1] - a[1]);
  return all.slice(0, KINDS).map(([n, c]) => `${c} ${n}`).join(', ') + (all.length > KINDS ? ` and ${all.length - KINDS} more kinds` : '');
}

/** Groups what lies together, in the given order (nearest first). */
function groups<T extends Pos>(list: T[]): T[][] {
  const out: T[][] = [];
  for (const p of list) { const g = out.find((q) => q.some((x) => dist(x, p) <= TOGETHER_TILES)); if (g) g.push(p); else out.push([p]); }
  return out;
}

/** The lines for a list sorted by distance; none when nothing lies there. */
export function unclaimedLines(pods: SeenPod[], ground: Ground[]): string[] {
  const holds = (p: SeenPod) => (p.holds?.length ? itemsText(p.holds) : 'not looked inside yet');
  const podGroups = groups(pods), out = podGroups.slice(0, LINES).map((g) => (g.length === 1
    ? `unclaimed items at ${at(g[0]!)}: ${holds(g[0]!)}; take them (take_from ${g[0]!.name})`
    : `unclaimed items in ${g.length} landed pods: ${g.slice(0, IN_LINE).map((p) => `at ${at(p)} ${holds(p)}`).join('; ')}${g.length > IN_LINE ? `; and ${g.length - IN_LINE} more beside` : ''}; take them (take_from ${g[0]!.name} at each)`));
  if (podGroups.length > LINES) out.push(`and unclaimed items at ${podGroups.length - LINES} more places farther off`);
  for (const g of groups(ground).slice(0, LINES)) out.push(`items on the ground at ${at(g[0]!)}: ${itemsText(g.map((i) => ({ name: i.item, count: i.count })))}; take them (mine item-on-ground there)`);
  return out;
}

/** What this agent saw in the pod when it last pointed at it. */
function remembered(memory: Memory | undefined, pod: Pod): Item[] | undefined {
  for (const k of memory?.keys('at') ?? []) {
    const f = memory!.recall<Hovered>('at', k, { tick: 0, wall: 0 });
    if (f && !f.invalid && f.value?.name === pod.name && f.value.position && dist(f.value.position, pod) < 0.1) return f.value.contents;
  }
  return undefined;
}

/**
 * The field a look adds: {} when there is nothing. on: the part of the map a map look showed (there only the pods the game has an alert
 * for are drawn); without it the screen as it is now.
 */
export async function unclaimedShown(h: Hands, on?: Box): Promise<{ unclaimed?: string[] }> {
  const p = (h.looks as unknown as { p?: Player } | undefined)?.p;
  if (!p?.bridge || !p.name || typeof p.view !== 'function') return {}; // hands without a client (tests)
  try {
    const v = await p.view(), inBox = (b: Box, q: Pos) => q.x >= b.left_top.x && q.x <= b.right_bottom.x && q.y >= b.left_top.y && q.y <= b.right_bottom.y;
    const seen = await readUnclaimed(p.bridge, p.name, on || v.render_mode !== 'game' ? undefined : viewRect(p, v));
    const near = <T extends Pos>(l: T[]) => l.filter((q) => !on || inBox(on, q)).sort((a, b) => dist(a, v.position) - dist(b, v.position));
    const memory = h.looks.memory as unknown as Memory | undefined;
    const pods: SeenPod[] = near(seen.pods).map((q) => { const holds = remembered(memory, q); return holds ? { ...q, holds } : { ...q }; });
    const dark = pods.filter((q) => q.onScreen && !q.holds).slice(0, HOVERS);
    if (dark.length) {
      const s = await h.self();
      // pointing at a thing closes an open window: only when nothing is under way
      const calm = async () => { const c = await readCombat(p.bridge, p.name).catch(() => undefined); return !!c && !c.enemies.length && !underAttack(c); }; // the mouse is needed for the gun; not read: not calm
      if (s.render_mode === 'game' && s.opened === 'none' && !s.cursor && !s.walking.walking && !s.mining.mining && await calm()) {
        for (const q of dark) { const r = await h.looks.at({ name: q.name, position: { x: q.x, y: q.y } }); if (r.ok && r.value.contents) q.holds = r.value.contents; }
      }
    }
    const lines = unclaimedLines(pods, near(seen.ground));
    return lines.length ? { unclaimed: lines } : {};
  } catch (e) { return { unclaimed: [`not read: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`] }; }
}
