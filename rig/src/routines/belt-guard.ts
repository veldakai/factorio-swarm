// The safety net of every tool that touches belts: the belts next to and under the work are read before and after a call, and a
// standing belt that was turned, removed or cut off without that being the purpose is turned back or laid again. Why: a belt clicked
// onto a standing one turns it and takes no item (a click that lands a tile off leaves no other trace). Only accidents are put
// right: a belt somebody may have changed on purpose is reported and not touched.
import type { Player } from '../player.ts';
import { CHARTED, query, type Pos } from '../senses.ts';
import { givenUp, runningSignal } from '../cancel.ts';
import { centre, dirOf, type Dir } from '../build.ts';

/** pair: the other end of an underground belt. */
export type Stood = { x: number; y: number; name: string; d: number; to: Pos[]; pair?: Pos };
/** One read: the belts, and where the other players' characters in view of the map stand, with how far they build. */
type Read = Stood[] & { others?: Pos[]; reach?: number };
/** left_alone: not mended on purpose, somebody may have meant it. */
export type BrokenBelt = { x: number; y: number; name: string; must_face: Dir; problem: string; left_alone?: true };
/** belts_unchecked: the belts could not be read, so nothing was checked; said once per connection. */
export type Mend = { belts_repaired?: BrokenBelt[]; belts_broken?: BrokenBelt[]; belts_unchecked?: string };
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
    local pair
    if e.type == 'underground-belt' and e.underground_belt_neighbour then
      pair = {x = e.underground_belt_neighbour.position.x, y = e.underground_belt_neighbour.position.y}
      if e.belt_to_ground_type == 'input' then to[#to + 1] = pair end
    end
    out[#out + 1] = {x = p.x, y = p.y, name = e.name, d = e.direction, to = to, pair = pair}
  end
end
local others = {}
for _, q in pairs(game.connected_players) do
  local c = q.index ~= P.index and q.character
  if c and c.surface == P.surface and shown(c) then others[#others + 1] = {x = c.position.x, y = c.position.y} end
end
return helpers.table_to_json{stood = true, belts = out, others = others, reach = P.character and P.character.build_distance}`;

/** Why the belts could not be read, kept per connection (one per agent run) until it has been said once. */
const unread = new WeakMap<object, { why: string; said?: true }>();
function failed(h: Pick<Player, 'bridge' | 'name'>, why: string): null {
  if (!unread.has(h.bridge)) {
    const end = why.replace(/\s+/g, ' ').slice(-200); // a Lua error names its cause last, after the chunk's own text
    unread.set(h.bridge, { why: end });
    console.warn(`${h.name}: standing belts could not be checked: ${end}`);
  }
  return null;
}
const unchecked = (h: MendHands): Mend => {
  const u = unread.get(h.bridge);
  if (!u || u.said) return {};
  u.said = true;
  return { belts_unchecked: `the standing belts around this work could not be checked (look at them yourself): ${u.why}` };
};

/** The belts standing around these tiles now; null when they cannot be read. */
export async function beltsStood(h: Pick<Player, 'bridge' | 'name'>, tiles: Pos[]): Promise<Read | null> {
  if (!tiles.length) return [];
  try {
    const r = await query(h.bridge, BELTS_STOOD, { player: h.name, tiles: tiles.map((t) => ({ x: t.x, y: t.y })), near: NEAR });
    if (r?.stood !== true) return failed(h, 'the read gave no belts');
    // an empty Lua table arrives as {}
    const belts = (Array.isArray(r.belts) ? r.belts as Stood[] : []).map((b) => ({ ...b, to: Array.isArray(b.to) ? b.to : [] }));
    return Object.assign(belts, { others: Array.isArray(r.others) ? r.others as Pos[] : [], reach: typeof r.reach === 'number' ? r.reach : 10 });
  } catch (e) { return failed(h, e instanceof Error ? e.message : String(e)); }
}

const key = (p: Pos) => `${p.x},${p.y}`;
const tile = (p: Pos) => `${Math.floor(p.x)},${Math.floor(p.y)}`;

/** The tiles something stands on: a splitter takes two, across the way it runs. */
const covers = (b: Stood): string[] => {
  if (!b.name.endsWith('splitter')) return [tile(b)];
  const [dx, dy] = b.d === 0 || b.d === 8 ? [0.5, 0] : [0, 0.5];
  return [tile({ x: b.x - dx, y: b.y - dy }), tile({ x: b.x + dx, y: b.y + dy })];
};

/**
 * What of `before` is no longer as it was. Tiles of `purpose` are the call's own and are not judged, nor is the other end of an
 * underground belt that stands on one (R turns both). A tile that holds another belt part now is left alone: placing would replace it.
 */
export function damage(before: Stood[], after: Stood[], purpose: Pos[]): BrokenBelt[] {
  const own = new Set(purpose.map(tile)), now = new Map(after.map((b) => [key(b), b]));
  const paired = before.filter((b) => b.pair && (own.has(tile(b)) || own.has(tile(b.pair))));
  for (const b of paired) own.add(tile(b)).add(tile(b.pair!));
  const held = new Map(after.flatMap((a) => covers(a).map((t) => [t, a] as const)));
  const out: BrokenBelt[] = [];
  for (const b of before) {
    const face = dirOf(b.d);
    if (own.has(tile(b)) || !face) continue;
    const a = now.get(key(b));
    const lost = a?.to && b.to.find((t) => !own.has(tile(t)) && !a.to.some((u) => key(u) === key(t)));
    const other = !a || a.name !== b.name ? covers(b).map((t) => held.get(t)).find(Boolean) : undefined;
    const problem = other ? `is gone, a ${other.name} stands there now` : !a || a.name !== b.name ? 'is gone' : a.d !== b.d ? `was turned to face ${dirOf(a.d)}` : lost ? `no longer leads into ${lost.x}, ${lost.y}` : null;
    if (problem) out.push({ x: b.x, y: b.y, name: b.name, must_face: face, problem, ...(other ? { left_alone: true as const } : {}) });
  }
  return out;
}

/**
 * Reads again after a call and puts right what it broke: a turned belt is turned back, a missing plain belt is laid again. Nothing
 * is clicked for a belt another player could build on, nor once the call was stopped or taken over (`stopped`, or its signal).
 */
export async function mendBelts(h: MendHands, before: Read | null, tiles: Pos[], purpose: Pos[], stopped = false): Promise<Mend> {
  if (!before) return unchecked(h);
  if (!before.length) return {};
  let after = await beltsStood(h, tiles);
  if (!after) return unchecked(h);
  const others = [...before.others ?? []], theirs = new Set<string>();
  const judge = (now: Read): BrokenBelt[] => {
    others.push(...now.others ?? []);
    return damage(before, now, purpose).map((b) => {
      if (!theirs.has(key(b)) && !others.some((o) => Math.hypot(o.x - b.x, o.y - b.y) <= (now.reach ?? 10))) return b;
      theirs.add(key(b));
      return { ...b, left_alone: true as const, problem: b.left_alone ? b.problem : `${b.problem}, with another player in reach` };
    });
  };
  const halted = () => stopped || givenUp() || runningSignal()?.aborted === true;
  const first = judge(after);
  let left = first;
  for (let round = 0; round < 2 && left.some((b) => !b.left_alone) && !halted(); round++) {
    for (const b of left) {
      if (halted()) break;
      if (b.left_alone) continue;
      try {
        if (b.problem.startsWith('was turned')) await h.rotateEntity({ name: b.name, position: { x: b.x, y: b.y } }, b.must_face);
        else if (b.problem === 'is gone' && /^([a-z]+-)?transport-belt$/.test(b.name)) await h.place(b.name, centre(b), { direction: b.must_face, keepCursor: false });
      } catch { /* a stop or a refusal: the read below says what is still wrong */ }
    }
    after = await beltsStood(h, tiles);
    if (!after) break; // cannot tell: everything found counts as still broken
    left = judge(after);
  }
  const still = new Set(left.map(key));
  const repaired = first.filter((b) => !still.has(key(b)));
  return { ...(repaired.length ? { belts_repaired: repaired } : {}), ...(left.length ? { belts_broken: left } : {}) };
}

const one = (b: BrokenBelt) => `the ${b.name} at ${b.x}, ${b.y} ${b.problem} and must face ${b.must_face}`;
const some = (list: BrokenBelt[], say: (b: BrokenBelt) => string) => `${list.slice(0, 4).map(say).join('; ')}${list.length > 4 ? `; and ${list.length - 4} more` : ''}`;
/** Its tile holds another belt part now: placing would replace it, so there is no repair call to name. */
const taken = (b: BrokenBelt) => b.problem.includes('stands there now');
/** The call that puts it right; none for a belt that stands and faces right but no longer leads on. */
const repair = (b: BrokenBelt): string | null => {
  const at = `x: ${b.x}, y: ${b.y}, direction: "${b.must_face}"`;
  if (b.problem.startsWith('was turned')) return `rotate {name: "${b.name}", ${at}}`;
  return b.problem.startsWith('is gone') ? `place {item: "${b.name}", ${at}}` : null;
};
const told = (b: BrokenBelt) => `${one(b)}: ${repair(b) ?? 'look at the tile it led into'}`;
const UNLESS = 'Repair it now with the call named, unless a teammate meant the change (the board and the chat tell)';
/** Why a call that left a standing belt broken is not ok. A tile that holds another belt part now is not to be undone blindly. */
export const brokenSaid = (list: BrokenBelt[]): string => {
  const ours = list.filter((b) => !b.left_alone), alone = list.filter((b) => b.left_alone && !taken(b)), held = list.filter(taken);
  return [
    ours.length ? `A STANDING BELT IS BROKEN by this call: ${some(ours, told)}. ${UNLESS}` : '',
    alone.length ? `Standing belts changed during this call and were not put back: ${some(alone, told)}. ${UNLESS}` : '',
    held.length ? `Standing belts were replaced during this call and were left as they are, somebody may have meant it: ${some(held, (b) => `the ${b.name} at ${b.x}, ${b.y} (faced ${b.must_face}) ${b.problem}`)}. Look and ask before you change them` : '',
  ].filter(Boolean).join('. ');
};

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
  return withMend(r, await mendBelts(h, before, purpose, purpose, Boolean((r as { interrupted?: unknown }).interrupted)));
}
