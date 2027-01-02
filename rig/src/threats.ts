// Threats: the biter nests and the pollution cloud as the map shows them, read only. The sense reads one rectangle (what the
// map shows at that moment), charted chunks only; assess() groups the nests into bases and says whether pollution is on them.
// Nests are those in chunks visible now, and under fog those this process saw earlier.
import type { Bridge } from './bridge.ts';
import type { Combat } from './combat.ts';
import { placeKey } from './place.ts';
import { noteMobs, noteWorms } from './refuge.ts';
import type { Danger } from './safe-route.ts';
import { CHARTED, query, type Box, type Pos } from './senses.ts';

export const MAX_NESTS = 600;

export type ThreatRead = {
  /** fogged: under fog, so only remembered, not shown by this read. */
  nests: { x: number; y: number; worm: boolean; name?: string; fogged?: boolean }[];
  /** The player's own producing machines, one entry per chunk that has any: their mean position and count. */
  own: { x: number; y: number; n: number }[];
  /** Charted chunks with pollution on them. */
  polluted: { cx: number; cy: number; p: number }[];
  /** The player's own ammo turrets. */
  turrets: Pos[];
};

const THREATS = `local P = game.get_player(A.player)
` + CHARTED + `
local surf, box = P.surface, A.box
local area = {{box.left_top.x, box.left_top.y}, {box.right_bottom.x, box.right_bottom.y}}
local nests, own, polluted, turrets, by = {}, {}, {}, {}, {}
for _, e in ipairs(surf.find_entities_filtered{area = area, force = 'enemy', type = {'unit-spawner', 'turret'}}) do
  local p = e.position
  if #nests < A.max and P.force.is_chunk_visible(surf, chunk(p.x, p.y)) then nests[#nests+1] = {x = p.x, y = p.y, worm = e.type == 'turret'} end
end
for _, k in ipairs(A.known) do
  if #nests < A.max and not P.force.is_chunk_visible(surf, chunk(k.x, k.y)) then k.fogged = true; nests[#nests+1] = k end
end
for _, e in ipairs(surf.find_entities_filtered{area = area, force = P.force, type = 'ammo-turret'}) do
  local p = e.position
  if #turrets < A.max and charted(p.x, p.y) then turrets[#turrets+1] = {x = p.x, y = p.y} end
end
for _, e in ipairs(surf.find_entities_filtered{area = area, force = P.force,
    type = {'mining-drill', 'furnace', 'assembling-machine', 'boiler', 'generator', 'offshore-pump', 'lab'}}) do
  local p = e.position
  if charted(p.x, p.y) then
    local c = chunk(p.x, p.y)
    local k = c[1] .. ',' .. c[2]
    local a = by[k]
    if not a then a = {x = 0, y = 0, n = 0}; by[k] = a; own[#own+1] = a end
    a.x, a.y, a.n = a.x + p.x, a.y + p.y, a.n + 1
  end
end
for _, a in ipairs(own) do a.x, a.y = a.x / a.n, a.y / a.n end
for ch in surf.get_chunks() do
  local ca = ch.area
  if ca.right_bottom.x > box.left_top.x and ca.left_top.x < box.right_bottom.x and ca.right_bottom.y > box.left_top.y
      and ca.left_top.y < box.right_bottom.y and P.force.is_chunk_charted(surf, ch) then
    local v = surf.get_pollution({ch.x * 32 + 16, ch.y * 32 + 16})
    if v > 0 then polluted[#polluted+1] = {cx = ch.x, cy = ch.y, p = math.ceil(v)} end
  end
end
return helpers.table_to_json({tick = game.tick, nests = nests, own = own, polluted = polluted, turrets = turrets})`;

/** Nests seen, per client and surface: what the map still shows of them under fog. After a restart: what seedNests was given. */
const seenNests = new WeakMap<object, Map<string, ThreatRead['nests'][number]>>();

const seeded = new WeakSet<object>();

/** Nests the agent remembers from before a restart, so that those under fog are still known. Once per client. */
export function seedNests(b: Bridge, nests: ThreatRead['nests']): void {
  const key = placeKey(b);
  if (seeded.has(key)) return;
  seeded.add(key);
  let memo = seenNests.get(key);
  if (!memo) seenNests.set(key, (memo = new Map()));
  for (const n of nests) memo.set(`${n.x},${n.y}`, n);
}

/** What the agent's side knows beyond this client's own looks, for the walks of this client (player.ts): the team's nests and the places
 *  where one of the team died, its loaded turrets, and why a walk past a nest is made all the same (an order, or asked for again). */
export type Known = { dangers(): Promise<Danger[]>; turrets(): Promise<Pos[]>; allows(to: Pos): Promise<string | undefined>;
  /** Set when this player cannot fight now: the enemies it saw lately and where it died, to keep clear of as well as the nests, with no
   *  way past any of them. undefined: it can fight. */
  wary?(player: string): Promise<Danger[] | undefined>;
  /** Why asking again does not pass for this place (the agent died there lately); undefined: it does. */
  barred?(to: Pos): Promise<string | undefined>;
  /** clear_nest refuses every nest now: it is not advised. */
  noClearing(): Promise<boolean>;
  /** Told of a look at the screen: a turret noted as loaded that shows empty there, or does not stand there any more, is not among turrets() until somebody loads it after that look. */
  turretsSeen?(c: Pick<Combat, 'tick' | 'position' | 'half' | 'turrets'>): Promise<void>;
  /** Told at once of nests and worms that are in sight, for the whole team. tick: of the look. */
  saw?(nests: Nested[], tick: number): Promise<void>;
  /** Told of remembered nests and worms that a map in sight no longer shows: they leave the memory and the team's list. */
  gone?(nests: Nested[]): Promise<void> };
const sources = new WeakMap<object, Known>();
export const useKnown = (b: object, k: Known): void => { sources.set(b, k); };
export const knownTo = (b: object): Known | undefined => sources.get(b);
/** The nests and worms this client has seen, without a look. */
export const seenSoFar = (b: object): Danger[] => [...(seenNests.get(placeKey(b))?.values() ?? []), ...noteWorms(b, []).map((w) => ({ ...w, worm: true }))];

/** Told by the team and seen by this client to be gone: not taken over again. */
const goneNests = new WeakMap<object, Set<string>>();

/** Those of these that this client has not seen to be gone. */
export const standing = <T extends Pos>(b: object, list: T[]): T[] => list.filter((n) => !goneNests.get(placeKey(b))?.has(`${n.x},${n.y}`));

/** Sighted again since (the team's list): these count as standing for this client too. */
export function restoreNests(b: object, nests: Pos[]): void {
  for (const n of nests) goneNests.get(placeKey(b))?.delete(`${n.x},${n.y}`);
}

/** Nests known to be destroyed: not told to the sense again, worms among them neither, nor taken from the team's list. */
export function forgetNests(b: Bridge, gone: (n: Pos) => boolean): void {
  const on = placeKey(b);
  let dead = goneNests.get(on);
  if (!dead) goneNests.set(on, (dead = new Set()));
  for (const [key, n] of seenNests.get(on) ?? []) if (gone(n)) dead.add(key);
  const memo = seenNests.get(placeKey(b));
  for (const [key, n] of memo ?? []) if (gone(n)) memo!.delete(key);
  for (const w of noteWorms(b, [])) if (gone(w)) noteWorms(b, [], { x1: w.x - 3, y1: w.y - 3, x2: w.x + 3, y2: w.y + 3 });
}

const IN_SIGHT = `local P = game.get_player(A.player)
local surf, o, nests, units = P.surface, P.position, {}, {}
for _, e in ipairs(surf.find_entities_filtered{position = o, radius = A.radius, force = 'enemy', type = {'unit-spawner', 'turret', 'unit'}}) do
  local p = e.position
  if P.force.is_chunk_visible(surf, {math.floor(p.x / 32), math.floor(p.y / 32)}) then
    if e.type == 'unit' then if #units < A.max then units[#units+1] = {x = p.x, y = p.y} end
    elseif #nests < A.max then nests[#nests+1] = {x = p.x, y = p.y, worm = e.type == 'turret'} end
  end
end
return helpers.table_to_json{tick = game.tick, at = {x = o.x, y = o.y}, nests = nests, units = units}`;
export type Nested = Pos & { worm: boolean };
/** Enemies on the map round the player in the land it sees at this moment: nests and worms, and the red dots that move. */
export type InSight = { tick: number; nests: Nested[]; units: Pos[] };
/** Tiles round a player in which land is in sight: 2 chunks beyond its own (measured on 2.1.28), over the corner. */
export const SIGHT_TILES = 136;
const SIGHT_CHUNKS = 2;
/** What the map shows of enemies round the player now, never what lies under fog. The nests are remembered by this client. */
export async function enemiesInSight(b: Bridge, player: string, radius = SIGHT_TILES): Promise<InSight> {
  const r = await query(b, IN_SIGHT, { player, radius, max: MAX_NESTS });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  const nests = list<Nested>(r.nests), on = placeKey(b);
  let memo = seenNests.get(on);
  if (!memo) seenNests.set(on, (memo = new Map()));
  for (const n of nests) { const k = `${n.x},${n.y}`; if (!memo.has(k)) memo.set(k, n); goneNests.get(on)?.delete(k); }
  const units = list<Pos>(r.units), chunk = (n: number) => Math.floor(n / 32), at = r.at as Pos | undefined;
  noteMobs(b, r.tick, units, (p) => !at || (Math.abs(chunk(p.x) - chunk(at.x)) <= SIGHT_CHUNKS && Math.abs(chunk(p.y) - chunk(at.y)) <= SIGHT_CHUNKS));
  return { tick: r.tick, nests, units };
}

/** What the map shows of nests and pollution inside `box`. Call it with the map open on that box. told: nests a teammate saw, for the ground under fog. */
export async function readThreats(b: Bridge, player: string, box: Box, told: Danger[] = []): Promise<ThreatRead> {
  const inBox = (p: Pos) => p.x >= box.left_top.x && p.x < box.right_bottom.x && p.y >= box.left_top.y && p.y < box.right_bottom.y;
  const spot = (p: Pos) => `${p.x},${p.y}`;
  const on = placeKey(b);
  let memo = seenNests.get(on);
  if (!memo) seenNests.set(on, (memo = new Map()));
  // Worms seen on screen are remembered too (refuge.ts).
  const worms = noteWorms(b, []).map((w) => ({ x: w.x, y: w.y, worm: true }));
  let gone = goneNests.get(on);
  if (!gone) goneNests.set(on, (gone = new Set()));
  const team = told.filter((n) => !gone.has(spot(n))).map((n) => ({ x: n.x, y: n.y, worm: !!n.worm, ...(n.name ? { name: n.name } : {}) }));
  const known = [...new Map([...worms, ...team, ...memo.values()].filter(inBox).map((n) => [spot(n), n])).values()];
  const r = await query(b, THREATS, { player, box, max: MAX_NESTS, known });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}
  const nests = list(r.nests) as ThreatRead['nests'];
  // What the map showed is known: the fight keeps out of their reach. A full list says nothing about what it left out.
  const shown = nests.length < MAX_NESTS ? { x1: box.left_top.x, y1: box.left_top.y, x2: box.right_bottom.x, y2: box.right_bottom.y } : undefined;
  noteWorms(b, nests.filter((n) => n.worm), shown);
  if (shown) for (const [key, n] of memo) if (inBox(n)) memo.delete(key); // what is not listed is gone
  if (shown) for (const n of team) if (inBox(n)) gone.add(spot(n));
  for (const n of nests) { const { fogged: _, ...kept } = n; memo.set(spot(n), kept); gone.delete(spot(n)); }
  // Only what the map shows now is a sighting: the team is told of it, also where a nest was seen to be gone.
  const visible = nests.filter((n) => !n.fogged);
  if (visible.length) await knownTo(b)?.saw?.(visible, r.tick as number).catch(() => {}); // a busy board: the next read tells it
  // Remembered, in sight (a fogged one is listed all the same) and not on the map: gone, for whoever keeps a note of it too.
  const lost = shown ? known.filter((n) => !nests.some((m) => dist(m, n) < 1.5)) : [];
  for (const n of lost) gone.add(spot(n));
  if (lost.length) await knownTo(b)?.gone?.(lost).catch(() => {}); // a busy board: this client has forgotten them all the same
  return { nests, own: list(r.own), polluted: list(r.polluted), turrets: list(r.turrets) };
}

export const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const direction = (from: Pos, to: Pos): string =>
  COMPASS[(Math.round(Math.atan2(to.x - from.x, from.y - to.y) / (Math.PI / 4)) + 8) % 8];
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

export type NestBase = {
  center: Pos; spawners: number; worms: number;
  /** Tiles from the nearest of its nests to the nearest own machine (to where the agent stands when there is none). */
  distance: number; direction: string; nearestMachine: Pos; nearestNest: Pos;
  /** on: pollution is on a nest (attacks come). near: within 2 chunks of one. */
  pollution: 'on' | 'near' | 'no';
};
export type Threats = { base: Pos; machines: number; turrets: Pos[]; bases: NestBase[]; /** Tiles the cloud reaches from the base, per direction that has any. */ reach: Record<string, number> };

/** Nests closer than this to one another are one base. */
export const LINK_TILES = 40;

export function assess(r: ThreatRead, from: Pos): Threats {
  const machines = r.own.reduce((s, o) => s + o.n, 0);
  const base = machines ? { x: r.own.reduce((s, o) => s + o.x * o.n, 0) / machines, y: r.own.reduce((s, o) => s + o.y * o.n, 0) / machines } : from;
  const polluted = new Set(r.polluted.map((c) => `${c.cx},${c.cy}`));
  const stateOf = (p: Pos): 0 | 1 | 2 => {
    const cx = Math.floor(p.x / 32), cy = Math.floor(p.y / 32);
    if (polluted.has(`${cx},${cy}`)) return 2;
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) if (polluted.has(`${cx + dx},${cy + dy}`)) return 1;
    return 0;
  };
  const left = [...r.nests];
  const bases: NestBase[] = [];
  while (left.length) {
    const group = [left.pop()!];
    for (let i = 0; i < group.length; i++)
      for (let j = left.length - 1; j >= 0; j--) if (dist(group[i], left[j]) <= LINK_TILES) group.push(...left.splice(j, 1));
    const center = { x: group.reduce((s, n) => s + n.x, 0) / group.length, y: group.reduce((s, n) => s + n.y, 0) / group.length };
    let best = { distance: Infinity, nearestMachine: from as Pos, nearestNest: center };
    for (const n of group) for (const m of machines ? r.own : [from]) {
      const d = dist(n, m);
      if (d < best.distance) best = { distance: d, nearestMachine: { x: m.x, y: m.y }, nearestNest: { x: n.x, y: n.y } };
    }
    const worst = Math.max(...group.map(stateOf));
    bases.push({
      center, spawners: group.filter((n) => !n.worm).length, worms: group.filter((n) => n.worm).length,
      ...best, direction: direction(base, center), pollution: worst === 2 ? 'on' : worst === 1 ? 'near' : 'no',
    });
  }
  const rank = { on: 0, near: 1, no: 2 };
  bases.sort((a, b) => rank[a.pollution] - rank[b.pollution] || a.distance - b.distance);
  const reach: Record<string, number> = {};
  for (const c of r.polluted) {
    const p = { x: c.cx * 32 + 16, y: c.cy * 32 + 16 };
    const d = direction(base, p);
    reach[d] = Math.max(reach[d] ?? 0, Math.round(dist(base, p)));
  }
  return { base, machines, turrets: r.turrets, bases, reach };
}
