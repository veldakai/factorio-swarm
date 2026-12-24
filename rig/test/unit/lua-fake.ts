// Runs a sense's Lua in a real interpreter against a made-up game, so that what a read filters is tested and not only its text.
// Needs `lua` on the PATH; without it the tests that use it are skipped.
import { execFileSync } from 'node:child_process';

export const hasLua = (() => { try { execFileSync('lua', ['-v'], { stdio: 'ignore', timeout: 5000 }); return true; } catch { return false; } })();

const lit = (v: unknown): string =>
  v === null || v === undefined ? 'nil'
    : Array.isArray(v) ? `{${v.map(lit).join(',')}}`
    : typeof v === 'object' ? `{${Object.entries(v).map(([k, x]) => `[${/^\d+$/.test(k) ? k : JSON.stringify(k)}]=${lit(x)}`).join(',')}}`
    : JSON.stringify(v);

export type Enemy = { name: string; type: string; x: number; y: number };
export type Alert = { kind: 'entity_under_attack' | 'entity_destroyed' | 'turret_fire'; x: number; y: number; tick: number };
export type World = {
  tick?: number; body?: { x: number; y: number }; view?: { x: number; y: number }; health?: number;
  /** The shield of the worn armour's grid; max 0 is armour without shield equipment. */
  shield?: { shield: number; max_shield: number };
  /** 1 the normal view, 2 the chart, 3 the zoomed-in map or remote view. */
  mode?: 1 | 2 | 3; viewSurface?: 'body' | 'other'; enemies?: Enemy[]; alerts?: Alert[];
};

const GAME = `
local function enc(v)
  if type(v) == 'table' then
    local o = {}
    if #v > 0 then for _, x in ipairs(v) do o[#o+1] = enc(x) end return '[' .. table.concat(o, ',') .. ']' end
    for k, x in pairs(v) do o[#o+1] = string.format('%q', k) .. ':' .. enc(x) end
    return '{' .. table.concat(o, ',') .. '}'
  elseif type(v) == 'string' then return string.format('%q', v) end
  return tostring(v)
end
helpers = {table_to_json = enc}
defines = {alert_type = {entity_under_attack = 1, entity_destroyed = 2, turret_fire = 3}, render_mode = {game = 1, chart = 2, chart_zoomed_in = 3}, inventory = {}}
local function surface(index, enemies)
  return {index = index, find_entities_filtered = function(q)
    local out = {}
    if q.force ~= 'enemy' then return out end
    for _, e in ipairs(enemies) do
      local p = {x = e.x, y = e.y}
      local inside = q.area and p.x >= q.area[1][1] and p.x <= q.area[2][1] and p.y >= q.area[1][2] and p.y <= q.area[2][2]
        or q.radius and (p.x - q.position.x) ^ 2 + (p.y - q.position.y) ^ 2 <= q.radius ^ 2
      if inside then out[#out+1] = {name = e.name, type = e.type, position = p, health = 15} end
    end
    return out
  end}
end
local body, other = surface(1, W.enemies), surface(2, {})
local mine = {}
for _, a in ipairs(W.alerts) do
  local t = defines.alert_type[a.kind]
  mine[t] = mine[t] or {}
  table.insert(mine[t], {tick = a.tick, position = {x = a.x, y = a.y}})
end
local P = {index = 1, physical_surface = body, physical_position = W.body, position = W.view, render_mode = W.mode,
  surface = W.viewSurface == 'other' and other or body, zoom = 1, display_density_scale = 1, display_resolution = {width = 1280, height = 720},
  force = {is_chunk_visible = function() return true end}, get_alerts = function() return {[1] = mine} end}
if W.health then P.character = {health = W.health, max_health = 250, get_inventory = function() return {{valid_for_read = false}} end,
  get_main_inventory = function() return {get_contents = function() return {} end} end, grid = W.shield} end
game = {tick = W.tick, connected_players = {}, get_player = function() return P end}
`;

export function runLua(chunk: string, args: Record<string, unknown>, world: World): any {
  const w = { tick: 10_000, body: { x: 0, y: 0 }, view: world.body ?? { x: 0, y: 0 }, mode: 1, viewSurface: 'body', enemies: [], alerts: [], ...world };
  const code = `local W = ${lit(w)}\nlocal A = ${lit(args)}\n${GAME}\nlocal function read()\n${chunk}\nend\nio.write(read())`;
  return JSON.parse(execFileSync('lua', ['-'], { input: code, encoding: 'utf8', timeout: 10_000 }));
}
