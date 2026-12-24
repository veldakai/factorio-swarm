// What an agent itself saw lying in furnaces, chests and machines, offered to it before it asks its partner or digs by hand.
import type { Memory } from '../../rig/src/memory.ts';
import { namedItems, supplyChests } from './chests.ts';

export const ago = (ms: number) => (ms < 90_000 ? `${Math.max(0, Math.round(ms / 1000))} s ago` : `${Math.round(ms / 60_000)} min ago`);

/** An item an agent saw lying in a furnace, chest or machine is offered as its own errand before it asks for it: seen at most this long ago. */
export const SEEN_MS = 10 * 60_000;
/** A chest with many of a raw material is one that drills fill: it is worth a walk long after it was seen. */
const RAW = /^(stone|coal|iron-ore|copper-ore)$/, RAW_MANY = 100, RAW_SEEN_MS = 3 * 3600_000;
/**
 * Where this agent itself saw the item a request asks for (its own looks only, never the partner's or the game's knowledge): the places holding
 * at least that many, the most first, up to four. "" when it saw none.
 */
export function seenLying(memory: Memory | undefined, text: string, now = Date.now(), atLeast = 5): string {
  if (!memory) return '';
  const supply = supplyChests(memory), held: string[] = memory.keys('at').flatMap((k) => memory.recall<{ contents?: { name: string }[] }>('at', k, { tick: 0, wall: now })?.value.contents?.map((c) => c.name) ?? []);
  const named = namedItems(text, held);
  const found: { at: string; n: number }[] = [];
  for (const k of memory.keys('at')) {
    const f = memory.recall<{ name?: string; type?: string; position?: { x: number; y: number }; contents?: { name: string; count: number }[] }>('at', k, { tick: 0, wall: now });
    const v = f?.value;
    if (!f || f.invalid || now - f.wall > RAW_SEEN_MS || !v?.name || !v.position || !/^(furnace|container|logistic-container|temporary-container|assembling-machine)$/.test(v.type ?? '')) continue;
    if (supply(v.name, v.position, Object.fromEntries((v.contents ?? []).map((c) => [c.name, c.count])))) continue;
    for (const c of v.contents ?? []) {
      if (now - f.wall > SEEN_MS && !(v.type === 'container' && RAW.test(c.name) && c.count >= RAW_MANY)) continue;
      if (c.count < atLeast || !named.has(c.name)) continue;
      found.push({ n: c.count, at: `${c.count} ${c.name} in the ${v.name} at ${v.position.x}, ${v.position.y} (${ago(now - f.wall)})` });
    }
  }
  return found.sort((a, b) => b.n - a.n).slice(0, 4).map((x) => x.at).join('; ');
}
