// Work at a gun turret of a block is done from the side away from where attacks came, and the body keeps magazines for its own gun.
// Only what this agent saw is used: enemies and alarms of its own screen reads, nests it looked up on the map, what stands round it.
import type { Memory } from '../../rig/src/memory.ts';
import { MAGAZINES } from '../../rig/src/routines/arm.ts';
import type { Combat } from '../../rig/src/combat.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Hands, Tool, ToolResult } from './tools.ts';

/** A turret belongs to a block with this many turrets (itself counted) within this many tiles. */
export const BLOCK_TURRETS = 3, BLOCK_TILES = 12;
/** Magazines the body keeps in gun and bag when it works at a block. */
export const OWN_MAGAZINES = 20;
const KIND = 'attack_side', KEPT = 30, SIGHT_TILES = 100, NEAR = 4, REACH_STAND = 8.5, WALK_MAX = 250;
const BASE = ['assembling-machine', 'furnace', 'mining-drill', 'lab', 'boiler', 'generator'];

type Side = { foes: Pos[]; alarms: Pos[] };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (from: Pos, to: Pos): Pos => { const d = dist(from, to) || 1; return { x: (to.x - from.x) / d, y: (to.y - from.y) / d }; };
const mean = (p: Pos[]): Pos => ({ x: p.reduce((n, q) => n + q.x, 0) / p.length, y: p.reduce((n, q) => n + q.y, 0) / p.length });

/** Keeps where this agent's own read showed enemies that move and damage alarms (to 4 tiles, the last KEPT of each). */
export function noteAttackSide(memory: Memory | undefined, c: Pick<Combat, 'tick' | 'enemies' | 'alerts'>): void {
  if (!memory) return;
  const now = { tick: c.tick, wall: Date.now() };
  const old = memory.recall<Side>(KIND, 'me', now)?.value ?? { foes: [], alarms: [] };
  let changed = false;
  const add = (list: Pos[], p: Pos): Pos[] => {
    const at = { x: Math.round(p.x / 4) * 4, y: Math.round(p.y / 4) * 4 };
    if (list.some((q) => q.x === at.x && q.y === at.y)) return list;
    changed = true;
    return [...list, at].slice(-KEPT);
  };
  let { foes, alarms } = old;
  for (const e of c.enemies ?? []) if (e.kind !== 'turret' && e.kind !== 'unit-spawner') foes = add(foes, e.nearest);
  for (const a of c.alerts ?? []) if (a.type !== 'turret_fire') alarms = add(alarms, a);
  if (changed) memory.remember(KIND, 'me', { foes, alarms }, now);
}

/** The summed direction from the block to the points; undefined when there are none or they surround it. */
function towards(block: Pos, points: Pos[]): Pos | undefined {
  const seen = points.filter((p) => dist(p, block) > NEAR && dist(p, block) <= SIGHT_TILES).map((p) => unit(block, p));
  if (!seen.length) return undefined;
  const sum = { x: seen.reduce((n, u) => n + u.x, 0), y: seen.reduce((n, u) => n + u.y, 0) };
  return Math.hypot(sum.x, sum.y) < 0.3 * seen.length ? undefined : unit({ x: 0, y: 0 }, sum);
}

/** The direction from the block to the side to stand on. */
async function safeDirection(h: Hands, block: Pos): Promise<Pos | undefined> {
  const now = { tick: 0, wall: Date.now() };
  const side = h.looks.memory.recall<Side>(KIND, 'me', now)?.value;
  const nests = h.looks.memory.recall<{ nests?: Pos[] }>('threats', 'me', now)?.value.nests ?? [];
  const nest = [...nests].sort((a, b) => dist(a, block) - dist(b, block))[0];
  const from = towards(block, side?.foes ?? []) ?? towards(block, side?.alarms ?? []) ?? (nest && unit(block, nest));
  if (from) return { x: -from.x, y: -from.y };
  const base = await h.nearby(40, { center: block, types: BASE, resources: false, limit: 200 });
  return base.length && dist(mean(base.map((e) => e.position)), block) > 1 ? unit(block, mean(base.map((e) => e.position))) : undefined;
}

export type Block = { anchor: Pos; turrets: Pos[] };
/** The block the work at p is in: the turret nearest p (or p itself, a turret being placed) with those around it. */
export async function blockAt(h: Hands, p: Pos, opts: { placing?: boolean; ghosts?: boolean } = {}): Promise<Block | undefined> {
  const read = async (o: { names?: string[]; types?: string[] }) => h.nearby(2 * BLOCK_TILES, { center: p, resources: false, limit: 100, ...o });
  const turrets: Pos[] = (await read({ names: ['gun-turret'] })).map((e) => e.position);
  if (opts.ghosts) turrets.push(...(await read({ types: ['entity-ghost'] })).filter((e) => e.ghost === 'gun-turret').map((e) => e.position));
  if (opts.placing && !turrets.some((t) => dist(t, p) < 1)) turrets.push(p);
  const anchor = [...turrets].sort((a, b) => dist(a, p) - dist(b, p))[0];
  if (!anchor || dist(anchor, p) > BLOCK_TILES) return undefined;
  const block = turrets.filter((t) => dist(t, anchor) <= BLOCK_TILES);
  return block.length >= BLOCK_TURRETS ? { anchor, turrets: block } : undefined;
}

/**
 * Walks behind the block when the body is not there already: a spot within reach of the turret, on the far side from the attacks.
 * True: it walked. Without a known side or a way there it stays, and the tool walks as it always did.
 */
export async function standBehind(h: Hands, block: Block): Promise<boolean> {
  const { anchor, turrets } = block;
  const away = await safeDirection(h, mean(turrets));
  if (!away) return false;
  const depth = (p: Pos) => (p.x - anchor.x) * away.x + (p.y - anchor.y) * away.y;
  const rear = Math.max(0, ...turrets.map(depth));
  const me = (await h.self()).position;
  if (dist(me, anchor) > WALK_MAX || (dist(me, anchor) <= REACH_STAND && depth(me) >= Math.max(2, Math.min(rear, 4)))) return false;
  for (const d of [Math.min(7, Math.max(4, rear + 3)), 3]) {
    const w = await h.walkTo({ x: anchor.x + away.x * d, y: anchor.y + away.y * d }, 1);
    if (w.ok) return true;
  }
  return false;
}

/** Magazines in the bag and in the gun. */
async function magazines(h: Hands): Promise<{ bag: number; gun: number } | undefined> {
  const inv = await h.looks.inventory({ refresh: true });
  if (!inv.ok) return undefined;
  const count = (items: { name: string; count: number }[]) => items.filter((i) => MAGAZINES.includes(i.name)).reduce((n, i) => n + i.count, 0);
  return { bag: count(inv.value), gun: count((await h.looks.weapons())?.ammo ?? []) };
}

/** insert_into cut to what the body can spare; a refusal when that is nothing. */
function spareOnly(input: Record<string, unknown>, have: { bag: number; gun: number }): { refused: ToolResult } | { input: Record<string, unknown>; note?: string } {
  const total = have.bag + have.gun, spare = total - OWN_MAGAZINES;
  if (spare <= 0) return { refused: { ok: false, reason: `not given: you have ${total} magazines in gun and bag and keep ${OWN_MAGAZINES} for your own gun; craft or fetch more first` } };
  const also = Array.isArray(input.also) ? input.also : [], n = 1 + also.length;
  const asked = typeof input.count === 'number' ? Math.min(input.count, 50) * n : 200;
  if (spare >= asked) return { input };
  const each = Math.min(50, Math.max(1, Math.floor(spare / n)));
  return { input: { ...input, count: each, also: also.slice(0, spare - 1) }, note: `at most ${spare} given: you keep ${OWN_MAGAZINES} magazines for your own gun` };
}

/** The tool with the two rules above; a read that fails leaves the tool as it was. */
export function fromSafeSide(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, input, ctx) {
      let i = input, note: string | undefined, walked = false;
      try {
        const name = tool.name;
        const skip = (name === 'insert_into' && i.name !== 'gun-turret') || (name === 'place' && i.item !== 'gun-turret') || (name === 'build_ghosts' && i.dry_run === true);
        const block = skip ? undefined : await blockAt(h, { x: Number(i.x), y: Number(i.y) }, { placing: name === 'place', ghosts: name === 'build_ghosts' });
        if (block) {
          if (name === 'insert_into' && MAGAZINES.includes(String(i.item))) {
            const have = await magazines(h);
            const cut = have && spareOnly(i, have);
            if (cut && 'refused' in cut) return cut.refused;
            if (cut) ({ input: i, note } = cut);
          }
          walked = await standBehind(h, block);
        }
      } catch (e) {
        if (ctx?.signal.aborted) throw e;
      }
      const r = await tool.run(h, i, ctx);
      if (!note && !walked) return r;
      return { ...r, ...(note ? { note: [r.note, note].filter(Boolean).join('; ') } : {}), ...(walked ? { stood: 'behind the turrets, away from where attacks come', now_at: (await h.self()).position } : {}) } as ToolResult;
    },
  };
}
