// The safety net of every tool that touches belts: the belts next to and under the work are read before and after a call, and a
// standing belt that was turned, removed or cut off without that being the purpose is turned back or laid again. Why: a belt clicked
// onto a standing one turns it and takes no item (a click that lands a tile off leaves no other trace).
import type { Player } from '../player.ts';
import { CHARTED, query, type Pos } from '../senses.ts';
import { centre, dirOf, type Dir } from '../build.ts';

export type Stood = { x: number; y: number; name: string; d: number; to: Pos[] };
export type BrokenBelt = { x: number; y: number; name: string; must_face: Dir; problem: string };
export type Mend = { belts_repaired?: BrokenBelt[]; belts_broken?: BrokenBelt[] };
export type MendHands = Pick<Player, 'bridge' | 'name' | 'rotateEntity' | 'place'>;
/** How far (tiles, diagonals too) from a tile of the work a belt is still watched. */
export const NEAR = 2;

const BELTS_STOOD = `local P = game.get_player(A.player)
${CHARTED}local near, out = {}, {}
local x1, y1, x2, y2 = math.huge, math.huge, -math.huge, -math.huge
for _, t in ipairs(A.tiles) do
  local x, y = math.floor(t.x), math.floor(t.y)
  for dx = -A.near, A.near do for dy = -A.near, A.near do near[(x + dx) .. ',' .. (y + dy)] = true end end
  x1, y1, x2, y2 = math.min(x1, x - A.near), math.min(y1, y - A.near), math.max(x2, x + A.near + 1), math.max(y2, y + A.near + 1)
end
for _, e in ipairs(P.surface.find_entities_filtered{area = {{x1, y1}, {x2, y2}}, type = {'transport-belt', 'underground-belt', 'splitter'}, force = P.force}) do
  local p = e.position
  if shown(e) and (near[math.floor(p.x) .. ',' .. math.floor(p.y)] or near[math.floor(p.x - 0.5) .. ',' .. math.floor(p.y - 0.5)]) then
    local to = {}
    for _, n in ipairs(e.belt_neighbours.outputs) do if n.type ~= 'entity-ghost' then to[#to + 1] = {x = n.position.x, y = n.position.y} end end
    if e.type == 'underground-belt' and e.belt_to_ground_type == 'input' and e.neighbours then to[#to + 1] = {x = e.neighbours.position.x, y = e.neighbours.position.y} end
    out[#out + 1] = {x = p.x, y = p.y, name = e.name, d = e.direction, to = to}
  end
end
return helpers.table_to_json{stood = true, belts = out}`;

/** The belts standing around these tiles now; null when they cannot be read. */
export async function beltsStood(h: Pick<Player, 'bridge' | 'name'>, tiles: Pos[]): Promise<Stood[] | null> {
  if (!tiles.length) return [];
  try {
    const r = await query(h.bridge, BELTS_STOOD, { player: h.name, tiles: tiles.map((t) => ({ x: t.x, y: t.y })), near: NEAR });
    if (r?.stood !== true) return null;
    // an empty Lua table arrives as {}
    return (Array.isArray(r.belts) ? r.belts as Stood[] : []).map((b) => ({ ...b, to: Array.isArray(b.to) ? b.to : [] }));
  } catch { return null; }
}

const key = (p: Pos) => `${p.x},${p.y}`;
const tile = (p: Pos) => `${Math.floor(p.x)},${Math.floor(p.y)}`;

/** What of `before` is no longer as it was. Tiles of `purpose` are the call's own and are not judged. */
export function damage(before: Stood[], after: Stood[], purpose: Pos[]): BrokenBelt[] {
  const own = new Set(purpose.map(tile)), now = new Map(after.map((b) => [key(b), b]));
  const out: BrokenBelt[] = [];
  for (const b of before) {
    const face = dirOf(b.d);
    if (own.has(tile(b)) || !face) continue;
    const a = now.get(key(b));
    const lost = a?.to && b.to.find((t) => !own.has(tile(t)) && !a.to.some((u) => key(u) === key(t)));
    const problem = !a || a.name !== b.name ? 'is gone' : a.d !== b.d ? `was turned to face ${dirOf(a.d)}` : lost ? `no longer leads into ${lost.x}, ${lost.y}` : null;
    if (problem) out.push({ x: b.x, y: b.y, name: b.name, must_face: face, problem });
  }
  return out;
}

/** Reads again after a call and puts right what it broke: a turned belt is turned back, a missing plain belt is laid again. */
export async function mendBelts(h: MendHands, before: Stood[] | null, tiles: Pos[], purpose: Pos[]): Promise<Mend> {
  if (!before?.length) return {};
  let after = await beltsStood(h, tiles);
  if (!after) return {};
  const first = damage(before, after, purpose);
  let left = first;
  for (let round = 0; round < 2 && left.length; round++) {
    for (const b of left) {
      try {
        if (b.problem.startsWith('was turned')) await h.rotateEntity({ name: b.name, position: { x: b.x, y: b.y } }, b.must_face);
        else if (b.problem === 'is gone' && /^([a-z]+-)?transport-belt$/.test(b.name)) await h.place(b.name, centre(b), { direction: b.must_face, keepCursor: false });
      } catch { /* a stop or a refusal: the read below says what is still wrong */ }
    }
    after = await beltsStood(h, tiles);
    if (!after) break; // cannot tell: everything found counts as still broken
    left = damage(before, after, purpose);
  }
  const still = new Set(left.map(key));
  const repaired = first.filter((b) => !still.has(key(b)));
  return { ...(repaired.length ? { belts_repaired: repaired } : {}), ...(left.length ? { belts_broken: left } : {}) };
}

const one = (b: BrokenBelt) => `the ${b.name} at ${b.x}, ${b.y} ${b.problem} and must face ${b.must_face}`;
/** Why a call that left a standing belt broken is not ok. */
export const brokenSaid = (list: BrokenBelt[]): string => `A STANDING BELT IS BROKEN by this call: ${list.slice(0, 4).map(one).join('; ')}${list.length > 4 ? `; and ${list.length - 4} more` : ''}. Put it right before anything else`;

/** A call's result with what the check found: ok false while something is still broken. */
export function withMend<R extends { ok: boolean }>(r: R, m: Mend): R & Mend {
  if (!m.belts_broken) return { ...r, ...m };
  const own = (r as { reason?: string }).reason;
  return { ...r, ...m, ok: false, reason: [brokenSaid(m.belts_broken), own].filter(Boolean).join('. ') };
}

/** Runs one call that works on `purpose` and checks the standing belts around it. */
export async function guardBelts<R extends { ok: boolean }>(h: MendHands, purpose: Pos[], fn: () => Promise<R>): Promise<R & Mend> {
  const before = await beltsStood(h, purpose);
  const r = await fn();
  return withMend(r, await mendBelts(h, before, purpose, purpose));
}
