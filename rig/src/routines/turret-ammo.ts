// What the ammunition duty of the turrets (agent/src/turret-ammo.ts) does with the body: look for enemies round a turret, see the
// gun turrets on the screen, and put magazines into one turret. The exchange of a worse kind is insertInto's (rig/src/player.ts):
// Ctrl+click takes the old ones into the bag, the drop-item key puts the new ones in on the same visit.
import { ENEMY_CLOSE, type Player } from '../player.ts';
import { readCombat, type Combat } from '../combat.ts';
import { viewRect } from '../looks.ts';
import { query, self, type Pos } from '../senses.ts';

export type Loaded = { ok: boolean; reason?: string; moved?: number; came_back?: Record<string, number>; turrets?: { x: number; y: number; moved: number; holds?: number }[] };
export type Crowd = { count: number; nearest?: Pos };
export type AmmoHands = Pick<Player, 'self' | 'walkTo'> & {
  combat(): Promise<Combat>;
  /** An enemy (biter, worm or nest) the minimap shows within tiles of the place; the body stands near it. */
  enemyAt(p: Pos, tiles: number): Promise<boolean>;
  /** How many enemies, nests and worms among them, the minimap shows within tiles of the body (the screen may end after 13), and where the nearest is that moves, else the nearest. */
  crowd(tiles: number): Promise<Crowd>;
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

/** The dots of the minimap round the body: what stands in a chunk the team does not see now is not on it. */
export const CROWD = `local P = game.get_player(A.player)
local surf, o = P.physical_surface, P.physical_position
local out, best, moving = {count = 0}, 0, false
for _, e in ipairs(surf.find_entities_filtered{position = o, radius = A.tiles, force = 'enemy', type = {'unit', 'turret', 'unit-spawner', 'spider-unit', 'segmented-unit'}}) do
  local p = e.position
  if P.force.is_chunk_visible(surf, {math.floor(p.x / 32), math.floor(p.y / 32)}) then
    out.count = out.count + 1
    local m, far = e.type ~= 'turret' and e.type ~= 'unit-spawner', (p.x - o.x) ^ 2 + (p.y - o.y) ^ 2
    if not out.nearest or (m and not moving) or (m == moving and far < best) then out.nearest, best, moving = {x = p.x, y = p.y}, far, m end
  end
end
return helpers.table_to_json(out)`;
export const crowd = async (p: Pick<Player, 'bridge' | 'name'>, tiles: number): Promise<Crowd> => query(p.bridge, CROWD, { player: p.name, tiles });

export const ammoHandsOf = (p: Player): AmmoHands => ({
  self: () => p.self(), walkTo: (...a) => p.walkTo(...a), combat: () => readCombat(p.bridge, p.name),
  enemyAt: (at, tiles) => enemyAt(p, at, tiles),
  crowd: (tiles) => crowd(p, tiles),
  turrets: async () => {
    const { left_top: a, right_bottom: b } = viewRect(p, await p.view());
    return (await p.nearby(Math.hypot(b.x - a.x, b.y - a.y) / 2, { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, names: ['gun-turret'], resources: false, limit: 100 })).map((e) => e.position)
      .filter((t) => t.x >= a.x && t.x <= b.x && t.y >= a.y && t.y <= b.y);
  },
  load: (at, item, count) => p.insertInto({ name: 'gun-turret', position: at }, item, count, { level: true, exact: true, asked: true }) as Promise<Loaded>,
});
