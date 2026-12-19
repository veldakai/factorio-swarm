// Operator setup steps over RCON: the only place fixture Lua lives. Each step is {fx, ...args} from a
// case file; the runner calls it with the case's Ctx. Player code never runs these.
import { resolveHandle, resolvePos, luaPos, type Ctx } from './ctx.ts';

type Step = { fx: string; [k: string]: unknown };
type Fixture = (ctx: Ctx, s: Step) => Promise<void>;

const ROLE_INV: Record<string, string> = { fuel: 'e.get_fuel_inventory()', output: 'e.get_output_inventory()', source: 'e.get_inventory(defines.inventory.furnace_source)' };
export const roleLua = (role: string): string => {
  const l = ROLE_INV[role];
  if (!l) throw new Error(`unknown inventory role "${role}" (known: ${Object.keys(ROLE_INV).join(', ')})`);
  return l;
};

const WATER = "'water','deepwater','water-shallow','water-mud','water-green','deepwater-green'";

export const fixtureImpls: Record<string, Fixture> = {
  /** Clears the player (hands, inventory, crafting queue, open GUI) and a 12 tile disc of everything but resources
   *  and characters, at the nearest spot without water; that spot becomes the anchor, and the player stands on it. */
  async arena(ctx, s) {
    const at = s.at === undefined ? ctx.anchor : resolvePos(s.at, ctx);
    const got = await ctx.lua(`
      local s = P.surface
      s.request_to_generate_chunks({${at.x}, ${at.y}}, 4)
      s.force_generate_chunk_requests()
      local cx, cy = math.floor(${at.x}), math.floor(${at.y})
      local function dry(x, y) return s.count_tiles_filtered{position = {x, y}, radius = 10, name = {${WATER}}} == 0 end
      local best
      for r = 0, 96, 8 do
        for _, d in ipairs{{0, 0}, {1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {-1, -1}, {1, -1}, {-1, 1}} do
          local x, y = cx + d[1] * r, cy + d[2] * r
          if not best and dry(x, y) then best = {x, y} end
        end
        if best then break end
      end
      if not best then return nil end
      P.opened = nil
      P.clear_cursor()
      P.get_main_inventory().clear()
      while P.crafting_queue_size > 0 do P.cancel_crafting{index = 1, count = P.crafting_queue[1].count} end
      for _, e in ipairs(s.find_entities_filtered{position = best, radius = 12}) do
        if e.valid and e.type ~= 'character' and e.type ~= 'resource' and e.type ~= 'character-corpse' then e.destroy() end
      end
      local spot = s.find_non_colliding_position('character', best, 10, 0.5) or best
      P.teleport(spot)
      return {x = best[1], y = best[2]}`);
    if (!got) throw new Error('arena: no spot without water within 96 tiles of the anchor');
    ctx.anchor = { x: got.x, y: got.y };
  },

  /** Slows (or speeds) the whole game, to stand in for a loaded machine; the runner puts it back to 1 before and after every attempt. */
  async game_speed(ctx, s) {
    const v = Number(s.speed);
    if (!(v >= 0.1 && v <= 10)) throw new Error('game_speed: speed must be between 0.1 and 10');
    await ctx.lua(`game.speed = ${v} return true`);
  },

  async teleport(ctx, s) {
    const at = resolvePos(s.at, ctx);
    await ctx.lua(`P.teleport(P.surface.find_non_colliding_position('character', ${luaPos(at)}, 6, 0.5) or ${luaPos(at)}) return true`);
  },

  /** Creates an entity of this force at a tile offset from the anchor; "as" names it for the call and the checks. */
  async place(ctx, s) {
    const at = resolvePos(s.at, ctx);
    const dir = s.direction ? `defines.direction.${String(s.direction)}` : 'defines.direction.north';
    const e = await ctx.lua(`
      local proto = prototypes.entity['${s.entity}']
      if not proto then error('no entity ${s.entity}') end
      local odd = proto.tile_width % 2 == 1
      local x, y = ${at.x} + (odd and 0.5 or 0), ${at.y} + (proto.tile_height % 2 == 1 and 0.5 or 0)
      local e = P.surface.create_entity{name = '${s.entity}', position = {x, y}, direction = ${dir}, force = P.force}
      if not e then error('cannot create ${s.entity} at ' .. x .. ',' .. y) end
      return {name = e.name, x = e.position.x, y = e.position.y}`);
    if (typeof s.as === 'string') ctx.handles.set('@' + s.as, { name: e.name, position: { x: e.x, y: e.y } });
  },

  async give(ctx, s) {
    const n = await ctx.lua(`return P.insert{name = '${s.item}', count = ${Number(s.count)}}`);
    if (n !== Number(s.count)) throw new Error(`give: only ${n} of ${s.count} ${s.item} fitted`);
  },

  /** Puts items into a machine's inventory by role (fuel, source, output). */
  async fill(ctx, s) {
    const h = resolveHandle(s.entity, ctx);
    const n = await ctx.lua(`
      local e = P.surface.find_entities_filtered{position = ${luaPos(h.position)}, radius = 0.3, name = '${h.name}'}[1]
      if not e then error('fill: entity not found') end
      return ${roleLua(String(s.role))}.insert{name = '${s.item}', count = ${Number(s.count)}}`);
    if (n !== Number(s.count)) throw new Error(`fill: only ${n} of ${s.count} fitted`);
  },

  /** The entity of this name nearest to a point (default the anchor), by ground truth; for resources and the like. */
  async find(ctx, s) {
    const near = s.near === undefined ? ctx.anchor : resolvePos(s.near, ctx);
    const radius = typeof s.radius === 'number' ? s.radius : 60;
    const e = await ctx.lua(`
      local best, bd
      for _, e in ipairs(P.surface.find_entities_filtered{position = ${luaPos(near)}, radius = ${radius}, name = '${s.entity}'}) do
        local d = (e.position.x - ${near.x}) ^ 2 + (e.position.y - ${near.y}) ^ 2
        if not bd or d < bd then best, bd = e, d end
      end
      return best and {name = best.name, x = best.position.x, y = best.position.y}`);
    if (!e) throw new Error(`find: no ${s.entity} within ${radius} tiles`);
    ctx.handles.set('@' + String(s.as), { name: e.name, position: { x: e.x, y: e.y } });
  },
};
