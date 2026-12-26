// The brake of an ore line: drills that wait with a full output, furnaces without ore, and the slowest piece of belt between them. The belts are
// followed from the full drills down to the furnaces, at most BELTS pieces. Read-only, with the map open on the field. Only belts inside a shown box are
// read: where the line leaves them the map is panned on, at most LOOKS boxes in all. How a drill or furnace stands is read only where the player sees now. In trouble the map is not panned on. For the line about a fall (agent/src/fall-duty.ts).
import { openGate, type FieldHands, type Gate } from './ore-falls.ts';
import { CHARTED, query, type Pos } from './senses.ts';

/** So many pieces of belt and so many furnaces without ore are asked in one read: this bounds its time. */
export const BELTS = 3000, FURNACES = 200;
/** Drills this near to the place are of the field. It is also half the side of a box that the map shows. */
const FIELD = 60;
/** So many boxes of the map are shown along one line, the field's included. */
export const LOOKS = 6;

export const SLOW_BELT = `local P = game.get_player(A.player)
${CHARTED}local s, f, status = P.surface, P.force, defines.entity_status
local function sees(e) return f.is_chunk_visible(s, chunk(e.position.x, e.position.y)) end
local nodes, list, cut, beyond = {}, {}, false, nil
local function inshown(p)
  for _, b in ipairs(A.boxes) do if math.abs(p.x - b[1]) <= A.field and math.abs(p.y - b[2]) <= A.field then return true end end
  return false
end
-- a piece of belt with the slowest stretch on the way from the drills to it, the last of several: where that begins, and how long it is
local function add(e, from)
  if nodes[e.unit_number] or e.type == 'entity-ghost' or e.force ~= f or not charted(e.position.x, e.position.y) then return end
  if not inshown(e.position) then beyond = beyond or {e.position.x, e.position.y} return end
  if #list >= A.belts then cut = true return end
  local v = e.prototype.belt_speed
  local n = {piece = e, speed = v, min = v, count = 0, hungry = 0}
  n.slow = n
  if from and (from.min < v or from.min == v and from.speed == v) then n.min, n.slow = from.min, from.slow end
  if v == n.min and e.name == n.slow.piece.name then n.slow.count = n.slow.count + 1 end
  nodes[e.unit_number], list[#list + 1] = n, n
end
local drills, full = 0, 0
for _, e in ipairs(s.find_entities_filtered{type = 'mining-drill', force = f, area = {{A.x - A.field, A.y - A.field}, {A.x + A.field, A.y + A.field}}}) do
  if sees(e) and e.mining_target and e.mining_target.name == A.good then
    drills = drills + 1
    if e.status == status.waiting_for_space_in_destination then
      full = full + 1
      local b = s.find_entities_filtered{type = {'transport-belt', 'underground-belt', 'splitter'}, position = e.drop_position, limit = 1}[1]
      if b then add(b) end
    end
  end
end
if #list == 0 then return '{}' end
local k, x1, y1, x2, y2 = 1, math.huge, math.huge, -math.huge, -math.huge
while list[k] do
  local e = list[k].piece
  local p = e.position
  x1, y1, x2, y2 = math.min(x1, p.x), math.min(y1, p.y), math.max(x2, p.x), math.max(y2, p.y)
  for _, n in ipairs(e.belt_neighbours.outputs) do add(n, list[k]) end
  if e.type == 'underground-belt' and e.belt_to_ground_type == 'input' and e.underground_belt_neighbour then add(e.underground_belt_neighbour, list[k]) end
  k = k + 1
end
local asked, worst = 0, nil
for _, e in ipairs(s.find_entities_filtered{type = 'furnace', force = f, area = {{x1 - 4, y1 - 4}, {x2 + 4, y2 + 4}}}) do
  if e.status == status.no_ingredients and inshown(e.position) and sees(e) then
    asked = asked + 1
    if asked > A.furnaces then cut = true break end
    local b = e.bounding_box
    for _, i in ipairs(s.find_entities_filtered{type = 'inserter', force = f, area = {{b.left_top.x - 3, b.left_top.y - 3}, {b.right_bottom.x + 3, b.right_bottom.y + 3}}}) do
      local n = i.drop_target == e and i.pickup_target and nodes[i.pickup_target.unit_number]
      if n then
        n.slow.hungry = n.slow.hungry + 1
        if not worst or n.slow.hungry > worst.hungry then worst = n.slow end
        break
      end
    end
  end
end
if not worst then return helpers.table_to_json{cut = cut or nil, beyond = beyond} end
local e, better = worst.piece, {}
local q = e.prototype.next_upgrade
while q and f.recipes[q.name] and f.recipes[q.name].enabled do better[#better + 1] = q.name q = q.next_upgrade end
return helpers.table_to_json{drills = drills, full = full, furnaces = worst.hungry, name = e.name, x = e.position.x, y = e.position.y, count = worst.count, better = better, cut = cut or nil, beyond = beyond}`;

/** full of drills wait with a full output, furnaces have no ore; name, x, y: the first of the count slowest pieces between them (of several stretches the
 *  last). better: the faster kinds the team can make, the next one first. cut: not every belt or furnace was asked. */
export type SlowBelt = Pos & { drills: number; full: number; furnaces: number; name: string; count: number; better: string[]; cut?: true };
/** beyond: a piece of the line outside every box, where the map has to be shown next. Without a name nothing was found, which says little when cut. */
export type BeltRead = (SlowBelt | { name?: undefined; cut?: true }) & { beyond?: Pos };
/** boxes: the middles of the boxes of the map that were shown, the field's first. */
export async function readSlowBelt(p: Pick<FieldHands, 'bridge' | 'name'>, good: string, at: Pos, boxes: Pos[] = [at]): Promise<BeltRead> {
  const { beyond, ...r } = await query(p.bridge, SLOW_BELT, { player: p.name, good, x: at.x, y: at.y, boxes: boxes.map((b) => [b.x, b.y]), field: FIELD, belts: BELTS, furnaces: FURNACES });
  return { ...r, ...(r.name ? { better: Array.isArray(r.better) ? r.better : [] } : {}), // an empty Lua table arrives as {}
    ...(beyond ? { beyond: { x: beyond[0], y: beyond[1] }, cut: true } : {}) };
}

/** The slow belt, and the fastest kind for it that lies in store. */
export type Brake = SlowBelt & { item: string; stored: number };
/** Opens the map at the field and says what brakes its line, when a faster belt lies in store. The map is closed again. trouble is asked before each
 *  further pan: with trouble the read ends there, as cut. */
export async function lookAtBrake(h: FieldHands, good: string, at: Pos, stored: (item: string, at: Pos) => Promise<number | undefined>, gate: Gate = openGate, trouble: () => boolean | Promise<boolean> = () => false): Promise<Brake | undefined> {
  return gate(`brake of ${good} ${at.x},${at.y}`, async () => {
    let got: BeltRead | undefined;
    const boxes = [at];
    try {
      for (;;) {
        const b = boxes.at(-1)!, m = await h.looks.map({ left_top: { x: b.x - FIELD, y: b.y - FIELD }, right_bottom: { x: b.x + FIELD, y: b.y + FIELD } }, { refresh: true, keepOpen: true });
        if (!m.ok) break; // what was read so far stands, as cut
        got = await readSlowBelt(h, good, at, boxes);
        if (!got.beyond || boxes.length >= LOOKS || await trouble()) break; // beyond has marked it as cut
        boxes.push(got.beyond);
      }
    } finally { await h.closeMap(); }
    const { beyond: _, ...rest } = got ?? {}, slow = got?.name ? rest as SlowBelt : undefined;
    for (const item of slow?.better.toReversed() ?? []) { const n = await stored(item, slow!) ?? 0; if (n > 0) return { ...slow!, item, stored: n }; }
    return undefined;
  });
}
