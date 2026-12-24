// What the ammunition duty of the turrets (agent/src/turret-ammo.ts) does with the body: look for enemies round a turret, see the
// gun turrets on the screen, and put magazines into one turret. The exchange of a worse kind is insertInto's (rig/src/player.ts):
// Ctrl+click takes the old ones into the bag, the drop-item key puts the new ones in on the same visit.
import { ENEMY_CLOSE, type Player } from '../player.ts';
import { readCombat, type Combat } from '../combat.ts';
import { viewRect } from '../looks.ts';
import { query, self, type Pos } from '../senses.ts';

export type Loaded = { ok: boolean; reason?: string; moved?: number; came_back?: Record<string, number>; turrets?: { x: number; y: number; moved: number; holds?: number }[] };
export type AmmoHands = Pick<Player, 'self' | 'walkTo'> & {
  combat(): Promise<Combat>;
  /** An enemy (biter, worm or nest) the minimap shows within tiles of the place; the body stands near it. */
  enemyAt(p: Pos, tiles: number): Promise<boolean>;
  /** The gun turrets on the screen. */
  turrets(): Promise<Pos[]>;
  /** Brings one gun turret in reach to count of exactly this kind. */
  load(p: Pos, item: string, count: number): Promise<Loaded>;
};

export async function enemyAt(p: Player, at: Pos, tiles: number): Promise<boolean> {
  const me = (await self(p.bridge, p.name)).position;
  const r: { close: number } = await query(p.bridge, ENEMY_CLOSE, { player: p.name, tiles: Math.ceil(tiles + Math.hypot(at.x - me.x, at.y - me.y)) });
  return r.close > 0;
}

export const ammoHandsOf = (p: Player): AmmoHands => ({
  self: () => p.self(), walkTo: (a, r, ms) => p.walkTo(a, r, ms), combat: () => readCombat(p.bridge, p.name),
  enemyAt: (at, tiles) => enemyAt(p, at, tiles),
  turrets: async () => {
    const { left_top: a, right_bottom: b } = viewRect(p, await p.view());
    return (await p.nearby(Math.hypot(b.x - a.x, b.y - a.y) / 2, { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, names: ['gun-turret'], resources: false, limit: 100 })).map((e) => e.position)
      .filter((t) => t.x >= a.x && t.x <= b.x && t.y >= a.y && t.y <= b.y);
  },
  load: (at, item, count) => p.insertInto({ name: 'gun-turret', position: at }, item, count, { level: true, exact: true, asked: true }) as Promise<Loaded>,
});
