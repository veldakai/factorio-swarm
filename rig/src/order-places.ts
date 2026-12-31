// What is at the places an order names (swarm play order): parsed from the text, read once through a running client, one line each.
// For the lead engineer's eyes only: the read sees what the client holds, so nothing of it goes into an order text or to an agent.
import fs from 'node:fs';
import { FILTER_LUA, query, type Pos, type ShownFilter } from './senses.ts';
import { WHY_LUA, whyText, type Why } from './inserter-why.ts';
import { UNFILLED_LUA, unfilledText, type Unfilled } from './request-why.ts';
import { filterText } from './item-filter.ts';
import type { Bridge } from './bridge.ts';

export const MAX_PLACES = 12;
export const PLANETS = ['nauvis', 'vulcanus', 'gleba', 'fulgora', 'aquilo'];
const TOUCH_MS = 5 * 60_000, TOUCH_TILES = 3, NEAR_REACH = 10;

/** before: what the text says in front of the place (from the previous place or sentence on). planet: the one the text names for it. */
export type Place = Pos & { before: string; planet?: string };

const NUM = String.raw`-?\d+(?:\.\d+)?`;
// a chain of numbers joined by commas, then "x N ... y N" with no digit in between
const CHAIN = new RegExp(String.raw`(?<![\w.,-])${NUM}(?:, ?${NUM})+(?![\w]|\.\d|,\d)`, 'g');
const XY = new RegExp(String.raw`(?<![\w])x *=? *(${NUM})(?![\d]|\.[\d.])[^\d.;\n]{0,20}?(?<![\w])y *=? *(${NUM})(?![\d]|\.[\d.])`, 'gi');
const PLACE_WORD = /(?:\b(?:at|to|near|from|by|on|of|around|place|position|and|or)|[(@;:[])\s*$/i;

/** The places a text names, in its order, at most MAX_PLACES unless max says otherwise. on: the surface of the agent the text is for;
 *  a planet mentioned in another sentence does not move its places away from there. */
export function parsePlaces(text: string, max = MAX_PLACES, on?: string): Place[] {
  const found: { at: number; end: number; pos: Pos[] }[] = [];
  for (const m of text.matchAll(CHAIN)) {
    const parts = m[0].split(','), n = parts.map(Number), lead = PLACE_WORD.test(text.slice(0, m.index));
    if (n.length !== 2 && n.length !== 4) continue; // a list of counts
    if (n.length === 2) {
      const plain = !/[-.]/.test(m[0]);
      // 1,400 and 10,000 are thousands; "3, 4" alone is two counts
      if (plain && !lead && /^\d{1,3},\d{3}$/.test(m[0]) && (parts[0]!.length === 1 || parts[1]!.endsWith('00'))) continue;
      if (plain && !lead && m[0].includes(' ')) continue;
    }
    const pos: Pos[] = [];
    for (let i = 0; i < n.length; i += 2) pos.push({ x: n[i]!, y: n[i + 1]! });
    found.push({ at: m.index, end: m.index + m[0].length, pos });
  }
  for (const m of text.matchAll(XY)) found.push({ at: m.index, end: m.index + m[0].length, pos: [{ x: Number(m[1]), y: Number(m[2]) }] });
  found.sort((a, b) => a.at - b.at);
  const planets = [...text.matchAll(new RegExp(`\\b(${PLANETS.join('|')})\\b`, 'gi'))];
  const out: Place[] = [];
  let from = 0;
  for (const f of found) {
    const before = text.slice(from, f.at).split(/[.;!?]\s|\n/).at(-1)!;
    // a planet named in passing counts in its own sentence only; elsewhere the last heading ("Vulcanus: ...") does, else the first one named
    const own = planets.filter((p) => p.index < f.at && !/[.;!?]\s|\n/.test(text.slice(p.index, f.at)));
    const heading = planets.filter((p) => p.index < f.at && text[p.index + p[0].length] === ':').at(-1);
    const behind = text.slice(f.end).match(new RegExp(`^\\s*(?:on |\\()(${PLANETS.join('|')})\\b`, 'i'));
    const planet = (own.at(-1) ?? behind ?? heading)?.[1]?.toLowerCase() ?? on ?? planets[0]?.[1]?.toLowerCase();
    for (const p of f.pos) if (!out.some((o) => o.x === p.x && o.y === p.y && o.planet === planet)) out.push({ ...p, before, ...(planet ? { planet } : {}) });
    from = f.end;
  }
  return out.slice(0, max);
}

export type Seen = { n: string; ghost?: boolean; x: number; y: number; on: boolean; d?: string; recipe?: string; status?: string; lanes?: string[][]; fluid?: string[]; items?: { name: string; count: number }[]; /** The icons on an inserter or splitter. */ filter?: ShownFilter; /** Why an inserter stands. */ why?: Why; /** Requests of a logistic chest nothing comes for. */ unfilled?: Unfilled[] };
export type PlaceRead = { surface: string; seen: boolean; water?: boolean; things?: Seen[]; worm?: Pos & { n: string; reach: number; dist: number }; spawners?: number; nest?: Pos };

export const PLACES = `local P = game.get_player(A.player)
${FILTER_LUA}${WHY_LUA}${UNFILLED_LUA}local function rev(t, v) for k, x in pairs(t) do if x == v then return k end end return nil end
local function dist(p, q) return math.sqrt((p.x - q.x)^2 + (p.y - q.y)^2) end
local SKIP = {character = true, corpse = true, ['character-corpse'] = true, fish = true, ['item-entity'] = true, ['highlight-box'] = true,
  ['construction-robot'] = true, ['logistic-robot'] = true, ['smoke-with-trigger'] = true, projectile = true, explosion = true, beam = true, stream = true, fire = true, sticker = true, ['rocket-silo-rocket'] = true, ['rocket-silo-rocket-shadow'] = true}
local BELTS = {['transport-belt'] = true, ['underground-belt'] = true, splitter = true, loader = true, ['loader-1x1'] = true}
local out = {}
for _, q in ipairs(A.places) do
  local surf = P.surface
  if q.planet then surf = game.surfaces[q.planet] end
  local r = {surface = surf and surf.name or q.planet, seen = false}
  out[#out+1] = r
  if surf and P.force.is_chunk_charted(surf, {math.floor(q.x / 32), math.floor(q.y / 32)}) then
    r.seen = true
    local fx, fy = math.floor(q.x), math.floor(q.y)
    r.water = surf.get_tile(fx, fy).collides_with('water_tile')
    local things = {}
    r.things = things
    for _, e in ipairs(surf.find_entities_filtered{area = {{q.x - 1.2, q.y - 1.2}, {q.x + 1.2, q.y + 1.2}}}) do
      local ghost = e.type == 'entity-ghost' or e.type == 'tile-ghost'
      local kind = ghost and e.ghost_type or e.type
      if not SKIP[e.type] and e.force.name ~= 'enemy' and #things < 24 then
        local bb = e.bounding_box
        local t = {n = ghost and e.ghost_name or e.name, ghost = ghost or nil, x = e.position.x, y = e.position.y,
          on = bb.left_top.x < fx + 1 and bb.right_bottom.x > fx and bb.left_top.y < fy + 1 and bb.right_bottom.y > fy}
        things[#things+1] = t
        if e.type ~= 'resource' and e.type ~= 'tree' and e.type ~= 'simple-entity' then
          if e.supports_direction then t.d = rev(defines.direction, e.direction) end
          if kind == 'assembling-machine' or kind == 'furnace' then
            local rec = e.get_recipe()
            if rec then t.recipe = rec.name end
          end
          if not ghost then
            if e.status then t.status = rev(defines.entity_status, e.status) end
            t.filter = shownFilter(e)
            if e.type == 'inserter' then t.why = W.why(e) end
            t.unfilled = unfilled(e)
            if BELTS[e.type] then
              t.lanes = {}
              for l = 1, 2 do
                local names = {}
                for _, it in ipairs(e.get_transport_line(l).get_contents()) do names[#names+1] = it.name end
                t.lanes[l] = names
              end
            elseif e.type == 'container' or e.type == 'logistic-container' then
              t.items = {}
              for _, it in ipairs(e.get_inventory(defines.inventory.chest).get_contents()) do
                if #t.items < 3 then t.items[#t.items+1] = {name = it.name, count = it.count} end
              end
            elseif e.fluids_count > 0 then
              local names = {}
              for i = 1, e.fluids_count do
                local f = e.get_fluid(i)
                if f then names[#names+1] = f.name end
              end
              t.fluid = names
            end
          end
        end
      end
    end
    local best, spawners, near = nil, 0, nil
    for _, e in ipairs(surf.find_entities_filtered{position = {q.x, q.y}, radius = 60, force = 'enemy', type = {'turret', 'unit-spawner'}}) do
      local d = dist(e.position, q)
      if e.type == 'unit-spawner' then
        spawners = spawners + 1
        if not near or d < near.d then near = {x = e.position.x, y = e.position.y, d = d} end
      else
        local a = e.prototype.attack_parameters
        if a and d < a.range + A.near and (not best or d - a.range < best.dist - best.reach) then
          best = {n = e.name, x = e.position.x, y = e.position.y, reach = a.range, dist = d}
        end
      end
    end
    r.worm, r.spawners, r.nest = best, spawners, near
  end
end
return helpers.table_to_json({places = out})`;

/** One read for all places, through this client; player names whose surface counts when the text names no planet. */
export async function readPlaces(b: Bridge, player: string, places: Place[]): Promise<PlaceRead[]> {
  const r = await query(b, PLACES, { player, near: NEAR_REACH, places: places.map(({ x, y, planet }) => ({ x, y, planet })) });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table comes as {}
  return list<PlaceRead>(r.places).map((p) => ({ ...p, things: list<Seen>(p.things).map((t) => ({
    ...t, ...(t.lanes ? { lanes: [list<string>(t.lanes[0]), list<string>(t.lanes[1])] } : {}), ...(t.fluid ? { fluid: list<string>(t.fluid) } : {}), ...(t.items ? { items: list<NonNullable<Seen['items']>[number]>(t.items) } : {}) })) }));
}

export type Touch = Pos & { agent: string; act: string; entity: string; at: number; surface?: string };

/** The hands' touches of the last 5 minutes from the end of the board's events.jsonl. */
export function recentTouches(file: string, now = Date.now()): Touch[] {
  if (!fs.existsSync(file)) return [];
  const size = fs.statSync(file).size, buf = Buffer.alloc(Math.min(size, 1 << 20)), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, buf.length, size - buf.length); } finally { fs.closeSync(fd); }
  return buf.toString('utf8').split('\n').flatMap((l) => {
    if (!l.includes('"kind":"touch"')) return [];
    try { const t = JSON.parse(l) as Touch; return now - t.at <= TOUCH_MS ? [t] : []; } catch { return []; } // the first line may be cut
  });
}

const NOUNS: [RegExp, RegExp][] = ([
  ['underground(?: belt)?', 'underground'], ['splitter', 'splitter'], ['belt', 'transport-belt|underground-belt|splitter'], ['inserter', 'inserter'], ['chest', 'chest'],
  ['furnace', 'furnace'], ['assembler|assembling machine', 'assembling-machine'], ['drill', 'mining-drill'], ['pole', 'pole|substation'], ['substation', 'substation'],
  ['pipe|water line', 'pipe'], ['offshore pump', 'offshore-pump'], ['pump', 'pump'], ['turret', 'turret'], ['lab', '^lab$'], ['boiler', 'boiler'], ['engine', 'steam-engine'],
  ['roboport', 'roboport'], ['tank', 'tank'], ['silo', 'silo'], ['solar panel', 'solar-panel'], ['accumulator', 'accumulator'], ['chemical plant', 'chemical-plant'], ['refinery', 'refinery'],
] as const).map(([word, name]) => [new RegExp(`(?:^|[\\s-])(?:${word})s?$`, 'i'), new RegExp(name)]);
const MATERIALS = ['iron', 'copper', 'coal', 'stone', 'steel', 'plastic', 'water'];
const TAKING = /\b(pick(?:ing)? up|take|taking|remove|mine|dismantle|tear|rotate)\b/i;

const carried = (t: Seen): string[] => [...(t.lanes?.flat() ?? []), ...(t.fluid ?? [])];

/** What the text says of this place that the read does not show, or undefined. */
export function mismatch(before: string, things: Seen[]): string | undefined {
  const head = before.replace(/(?:[\s([@:,]|\b(?:at|on|near|from|of|the|a|an|position|place)\b)+$/i, '');
  const noun = NOUNS.find(([word]) => word.test(head));
  const real = things.filter((t) => t.n && !/-ore$|^coal$|^stone$|^crude-oil$/.test(t.n)), here = real.filter((t) => t.on);
  if (!noun) return !real.length && TAKING.test(before) ? 'nothing there to take or change' : undefined;
  const said = head.match(noun[0])![0].replace(/^[\s-]/, '');
  const match = real.filter((t) => noun[1].test(t.n));
  if (!match.length) {
    if (here.length) return `"${said}" named, but ${[...new Set(here.map((t) => t.n))].join(', ')} there`;
    return TAKING.test(before) ? `"${said}" named, but none there` : undefined;
  }
  const material = head.slice(0, head.search(noun[0])).trim().split(/[\s-]+/).at(-1)?.toLowerCase();
  if (!material || !MATERIALS.includes(material)) return undefined;
  const has = match.flatMap(carried);
  return has.length && !has.some((c) => c.includes(material)) ? `"${material} ${said}" named, but it carries ${[...new Set(has)].join(', ')}` : undefined;
}

const at = (p: Pos) => `${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`;

function thing(t: Seen, place: Pos): string {
  const lanes = t.lanes ? `[L ${t.lanes[0]?.join('+') || '-'} | R ${t.lanes[1]?.join('+') || '-'}]` : '';
  return [t.ghost ? `ghost ${t.n}` : t.n, t.x === place.x && t.y === place.y ? '' : `at ${at(t)}`, t.d ?? '', t.recipe ? `makes ${t.recipe}` : '', lanes,
    t.fluid?.length ? `has ${t.fluid.join('+')}` : '', t.items ? (t.items.length ? `holds ${t.items.map((i) => `${i.count} ${i.name}`).join(', ')}` : 'empty') : '', t.filter && t.why?.k !== 'filter' ? filterText(/splitter$/.test(t.n) ? 'splitter' : 'inserter', t.filter, true) : '',
    t.unfilled?.length ? unfilledText(t.unfilled) : '', t.why ? `${t.why.k === 'sink' ? '' : 'stands: '}${whyText(t.why)}` : t.status === 'normal' ? '' : t.status ?? ''].filter(Boolean).join(' ');
}

/** True when a worm's reach covers the place. */
export const covered = (r: PlaceRead): boolean => !!r.worm && r.worm.dist <= r.worm.reach;

/** One line for one place. */
export function placeLine(place: Place, r: PlaceRead | undefined, touches: Touch[], now = Date.now()): string {
  const name = `${at(place)}${r && r.surface !== 'nauvis' ? ` (${r.surface})` : ''}`;
  const mine = touches.filter((t) => (t.surface ?? 'nauvis') === (r?.surface ?? 'nauvis') && Math.hypot(t.x - place.x, t.y - place.y) <= TOUCH_TILES).slice(-2).reverse()
    .map((t) => `${t.agent} ${t.act} ${t.entity} at ${at(t)} ${Math.round((now - t.at) / 1000)}s ago`);
  if (!r?.seen) return [`${name}: not seen`, ...mine].join(' | ');
  const sorted = [...r.things ?? []].sort((a, b) => Number(b.on) - Number(a.on) || Math.hypot(a.x - place.x, a.y - place.y) - Math.hypot(b.x - place.x, b.y - place.y));
  const real = sorted.filter((t) => !/-ore$|^coal$|^stone$|^crude-oil$/.test(t.n)), ore = sorted.find((t) => !real.includes(t));
  const there = real.length ? real.slice(0, 4).map((t) => thing(t, place)).join('; ') + (real.length > 4 ? `; +${real.length - 4} more` : '')
    : `free${r.water ? ' (water)' : ore ? ` (on ${ore.n})` : ''}`;
  const warn = mismatch(place.before, sorted), w = r.worm;
  const danger = [w ? `${covered(r) ? 'DANGER' : 'near'}: ${w.n} at ${at(w)} reach ${w.reach}${covered(r) ? ' covers it' : `, ${Math.ceil(w.dist - w.reach)} short`}` : '',
    r.spawners ? `${r.spawners} spawner${r.spawners > 1 ? 's' : ''} within 60${r.nest ? `, nearest ${at(r.nest)}` : ''}` : ''].filter(Boolean);
  return [`${name}: ${warn ? `WARNING ${warn} | ` : ''}${there}`, ...danger, ...mine].join(' | ');
}
