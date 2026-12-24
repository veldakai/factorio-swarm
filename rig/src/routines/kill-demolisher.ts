// Routine kill_demolisher (plain code, no model): frees a piece of demolisher land. It looks for the demolisher until its size is seen, puts a
// block of gun turrets beside the border of its area, each loaded as soon as it stands, then baits inside: a building in its area is what
// draws a demolisher. The body waits 50 tiles behind the block, watches, and takes everything up again; it runs when the fight is lost.
// However the call ends, the body first walks back to where it waits (a stop that cuts the input is the one exception).
// Pre: a character on the demolisher's planet, turrets and piercing rounds in the bag. Expected situations come back as a result, never a
// throw; keys, buttons and the hand are released on every exit. What stands is counted, so the same call again goes on after a stop.
import { areaWords, demolisherAreas, inAreas, type Areas } from '../demolishers.ts';
import { Cancelled, cleanup, endWanted, rest, runningSignal, stopReason, STOP_WORDS, type StopReason } from '../cancel.ts';
import { KEYS, MOUSE } from '../keys.ts';
import { inGuiBand, type Player } from '../player.ts';
import type { Memory } from '../memory.ts';
import { hovered, query, type Box, type Pos } from '../senses.ts';
import { placeNow } from '../place.ts';
import type { Step } from '../bridge.ts';
import { readLand } from './base-layout.ts';
import { L_BLOCKED, L_GUARDED, L_LAVA, L_NATURE, L_OUTSIDE, L_THING, L_UNKNOWN, landAt, type Land } from './base-plan.ts';
import { showBox, type RouteHands } from './belt-route.ts';
import { areaAt, baitTiles, borderNear, endOf, findBlock, nextStand, reckon, refusal, ROUNDS, SMALL, STAY_FROM, STAY_TO, TURRET, type Block, type End, type Need, type Power } from './demolisher-plan.ts';

export const KILL_DEMOLISHER = { name: 'kill_demolisher', version: 1 } as const;
/** One call at most; the walk away and the picking up are in it. */
export const KILL_SECONDS = 900;
/** Kept back for picking up a block, and for a fight that has begun. */
const PACK_MS = 170_000;
/** Of that, kept for the walk back. */
const BACK_MS = 20_000;
/** The search for a demolisher that was not seen yet, and one way of it. */
const SCOUT_MS = 150_000, WAY_MS = 20_000;
/** Into the area and to the turrets the body walks no farther than this without a look at its health; and the time for so short a leg. */
const LEG = 10, LEG_MS = 5000;
/** So near to a stand is there: the hands reach 2 tiles farther than the plan asks. At 0.4 a body on a loaded machine (load 25 to 45) ran to and fro
 *  past the stand for 15 to 20 s, until the time was over. */
const STAND_OFF = 1;
/** Half side of the land looked at round the place asked for. */
const LOOK = 150;
/** A part of it this near to a block that is not ready, or to the body: the body goes back until it is gone. Looked for before every LOOK_EVERY turrets that go down and each that is loaded. */
const NEAR = 45, LOOK_EVERY = 5;
/** And so near no further bait is put down. */
const COMING = 70;
const POLL_MS = 250, CHAT_EVERY_MS = 1000;
/** Whether its area still lives is asked so often before a fight was seen, and in the fight: somebody else may have killed it, or the block unseen. */
const LIVES_MS = 5000, LIVES_FIGHT_MS = 700;
/** The game picks what is under the cursor 4 to 5 ticks after the mouse moved. */
const HOVER_MS = 100, CLICK_MS = 30, PRESS_MS = 25, GAP_MS = 20;
/** After the kill its cracks still open and its ash still burns: turrets went for some seconds more, and a body that came at once fell to 35 %. */
const ASH_MS = 15_000;
/** Below the first the body leaves the building, the baiting and the picking up and rests where it waits, until it is above the second. */
const HURT = 0.7, WELL = 0.9;
/** Kept for the wait and the fight when a bait goes in. */
const FIGHT_MS = 60_000;
/** So long nothing went down and nothing was loaded: the building ends and says what was in the way. */
const STUCK_MS = 30_000;
/** Turrets left by a fight whose area is gone: this far from every living one, all this near to the first of them (a block is 50 wide). */
const LEFT_OFF = 30, WIDE = 50;
/** A demolisher that was shot at, is whole again and off the block for so long has given up. */
const QUIET_MS = 10_000;
/** Zoomed out so far the whole block is on the screen, and a turret still 40 pixels wide. */
const FAR_ZOOM = 0.65, NOTCH = 0.099; // a notch of the wheel: the logarithm of its factor
/** So long in all it waits for a demolisher near the block to go before it goes on with the least number of loaded turrets. */
const WAIT_MS = 60_000;
const TRIES = 3; // at one spot
/** After so many turrets in a row that do not come up the picking up ends. With fewer free slots than this one may not fit: a turret and its magazines take one each. */
const STAY_PUT = 3, ROOM = 2;
/** While it waits it notes why, so often. A break shorter than the second (a walk back to the waiting place) goes on with the same wait. */
const TELL_MS = 60_000, BREAK_MS = 15_000;
/** The kind of fact in the agent's memory that holds the baits. */
const KEPT = 'demolisher_baits';
/** A bait of an earlier call this near to the block's own draws the demolisher to the block. */
const BAIT_NEAR = 40;
/** The land read again before the baiting, half its side: the chunks round the block's bait and the way there. */
const BAIT_LOOK = 70;
/** Another tile for the block's bait, when something stands on it by now, is at most this far off. */
const BAIT_MOVE = 8;
/** What serves as bait, the first that is in the bag; else one turret, kept back for it. */
const BAITS = ['wooden-chest', 'iron-chest', 'pipe', 'stone-furnace', 'steel-chest', 'transport-belt', 'small-electric-pole', 'medium-electric-pole'];

const POWER = `local f = game.get_player(A.player).force
local t, m = prototypes.entity['gun-turret'], prototypes.item['piercing-rounds-magazine']
local damage = 0
for _, a in ipairs(m.get_ammo_type('turret').action or {}) do for _, d in ipairs(a.action_delivery or {}) do for _, x in ipairs(d.target_effects or {}) do
  if x.type == 'damage' then damage = damage + x.damage.amount end
end end end
local foes = {}
for _, n in ipairs{'small-demolisher', 'medium-demolisher', 'big-demolisher'} do local p = prototypes.entity[n]
  if p then local r = p.resistances and p.resistances.physical foes[n] = {health = p.get_max_health(), heals = (p.healing_per_tick or 0) * 60, resists = r and r.percent or 0} end
end
return helpers.table_to_json{damage = damage, magazine = m.magazine_size, cooldown = t.attack_parameters.cooldown, bullets = f.get_ammo_damage_modifier('bullet'),
  turret = f.get_turret_attack_modifier('gun-turret'), speed = f.get_gun_speed_modifier('bullet'), foes = foes}`;
/** What the hover texts and the technology screen say of turret, rounds and demolishers. */
export const readPower = (h: Pick<Player, 'bridge' | 'name'>): Promise<Power> => query(h.bridge, POWER, { player: h.name });

// The demolishers of which a part stands on ground the force sees now: the name, the head and the bar over it when the head is in sight, and the parts.
// And the own turrets in a box, with the icon of an empty one.
const FIELD = `local P = game.get_player(A.player)
local s, f = P.physical_surface, P.force
local function seen(p) return f.is_chunk_visible(s, {math.floor(p.x / 32), math.floor(p.y / 32)}) end
local units, turrets = {}, {}
for _, u in ipairs(s.get_segmented_units()) do
  local parts, head = {}, nil
  for i, g in ipairs(u.segments) do local p = g.position
    if p and seen(p) then
      if i == 1 then head = {x = p.x, y = p.y} end
      if i % 4 == 1 or #parts == 0 then parts[#parts + 1] = {p.x, p.y} end
    end
  end
  if #parts > 0 then units[#units + 1] = {name = u.prototype.name, health = head and u.health_ratio or nil, head = head, parts = parts} end
end
if A.box then
  for _, e in ipairs(s.find_entities_filtered{area = A.box, name = 'gun-turret', force = f}) do
    turrets[#turrets + 1] = {x = e.position.x, y = e.position.y, empty = e.get_inventory(defines.inventory.turret_ammo).is_empty()}
  end
end
local c = P.character
return helpers.table_to_json{units = units, turrets = turrets, at = P.physical_position, health = c and c.health / c.max_health or nil}`;
/** health: left out while the head is not in sight, so not known. */
export type Unit = { name: string; health?: number; head?: Pos; parts: [number, number][] };
export type Field = { units: Unit[]; turrets: (Pos & { empty: boolean })[]; at: Pos; health: number | null };
const listOf = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table arrives as {}
export async function readField(h: Pick<Player, 'bridge' | 'name'>, box?: Box): Promise<Field> {
  const r = await query(h.bridge, FIELD, { player: h.name, ...(box ? { box } : {}) });
  return { units: listOf<Unit>(r.units).map((u) => ({ ...u, parts: listOf(u.parts) })), turrets: listOf(r.turrets), at: r.at, health: r.health ?? null };
}

export type KillHands = RouteHands & Player;
export type KillOptions = {
  /** A place in the striped land that has to become free. */ at: Pos; dryRun?: boolean; maxSeconds?: number; signal?: AbortSignal; now?: () => number;
  /** Whether a chat line waits: heeded while it builds and waits, not in the fight. */ chat?: () => Promise<boolean>;
  /** Whose claim keeps the block out of a box. */ claimed?: (box: Box) => Promise<{ reason: string } | undefined>;
  /** Told of every turret that went down, and of each taken up. */ put?: (at: Pos) => Promise<void>; took?: (at: Pos) => Promise<void>;
  /** For tests: begins with fewer turrets than are sure. */ few?: boolean; note?: (line: string) => void;
};
export type KillResult = {
  ok: boolean; reason?: string; next?: string; killed?: boolean; dry_run?: true;
  /** The size as seen; "not seen yet" before that. */ demolisher?: string; area?: string;
  needs?: { turrets: number; at_least: number; magazines_each: number; magazines: number; damage_per_second_each: number }; bag?: { turrets: number; magazines: number }; missing?: string[];
  block?: { x: number; y: number; bait: Pos; turrets: number; standing: number; wait_at: Pos };
  turrets_placed?: number; turrets_lost?: number; turrets_back?: number; magazines_used?: number; left_standing?: Pos[]; /** Where the body is when the call returns. */ you_stand_at?: Pos;
  /** The demolisher's health at the lowest that was seen, in percent; it heals within seconds. */ its_lowest_health?: number;
  build_seconds?: number; came_after_seconds?: number; fight_seconds?: number; seconds: number; /** Of the body at its lowest, in percent. */ lowest_health?: number;
  interrupted?: StopReason;
};

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const same = (a: Pos, b: Pos) => dist(a, b) < 0.6;
const round = (p: Pos): Pos => ({ x: Math.round(p.x), y: Math.round(p.y) });
const words = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
/** The kind that was seen in an area, by a chunk of it. Lost with the process: then it is looked for again. */
const kinds = new WeakMap<object, { chunk: string; name: string }[]>();
const kindIn = (b: object, list: [number, number][]): string | undefined => kinds.get(b)?.find((k) => list.some(([x, y]) => `${x},${y}` === k.chunk))?.name;

/** The block of the last fight, by the chunks of its area: what of it still stands is picked up by the next call. Lost with the process: then the
 *  turrets are looked for on the map. */
type Stood = { surface: string; chunks: Set<string>; block: Block; placed: Pos[]; loaded: Pos[]; baits: Bait[] };
/** A thing this routine put down as bait. */
type Bait = Pos & { name: string };
const stood = new WeakMap<object, Stood>();
/** The same baits in the agent's memory, by the place of the block: they are known to the next process too. */
type Kept = { surface: string; chunks: string[]; at: Pos; baits: Bait[] };
const shotAt = (u: Unit) => u.health !== undefined && u.health < 0.999;

class Over extends Error {}

const LURED = 'A bait of yours still lies in its area, so the demolisher comes to the block again';
/** What to do about a block that is too weak: n turrets still stand at p. */
const keepOff = (p: Pos, n: number, lying: boolean, then: string) => (lying
  ? `stay 100 tiles off ${words(p)}: the bait draws the demolisher there. Do not pick up ${n ? `the ${n} turrets that stand there` : 'turrets there'}. ${then}`
  : `${n ? `pick up the ${n} turrets that stand at ${words(p)} only while the demolisher is not within ${NEAR} tiles of them, else stay 100 tiles off` : `stay 100 tiles off ${words(p)} for a minute`}. ${then}`);

const SHUT = L_LAVA | L_BLOCKED | L_THING | L_NATURE | L_UNKNOWN | L_OUTSIDE;
type Open = (x: number, y: number) => boolean;
/** The land with the turrets that stand on it: round is open ground, between leads through the turrets too. */
function grid(l: Land, solid: Pos[]) {
  const under = (list: Pos[]) => new Set(list.flatMap((t) => [-1, 0].flatMap((i) => [-1, 0].map((j) => `${Math.round(t.x) + i},${Math.round(t.y) + j}`))));
  const stands = under(solid), was = under((l.own ?? []).filter((t) => t.name === TURRET)); // was: gone by now unless it is in solid
  const at = (x: number, y: number) => (x < l.x || y < l.y || x >= l.x + l.w || y >= l.y + l.h ? -1 : (y - l.y) * l.w + x - l.x), tile = (p: Pos) => at(Math.floor(p.x), Math.floor(p.y));
  const free: Open = (x, y) => { const bits = landAt(l, x, y) & SHUT; return !bits || (bits === L_THING && was.has(`${x},${y}`)); };
  const round: Open = (x, y) => free(x, y) && !stands.has(`${x},${y}`), between: Open = (x, y) => free(x, y) || stands.has(`${x},${y}`);
  /** Steps from every tile to p; -1 where no way leads. */
  const steps = (p: Pos, open: Open): Int32Array => {
    const way = new Int32Array(l.w * l.h).fill(-1), queue = [{ x: Math.floor(p.x), y: Math.floor(p.y) }];
    way[tile(p)] = 0;
    for (let i = 0; i < queue.length; i++) {
      const { x, y } = queue[i]!, n = way[at(x, y)]! + 1;
      for (const [p, q] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) if (at(p, q) >= 0 && way[at(p, q)] === -1 && open(p, q)) { way[at(p, q)] = n; queue.push({ x: p, y: q }); }
    }
    return way;
  };
  return { at, tile, round, between, steps };
}
/** Whether open ground leads from the body to a place, round the turrets that stand. Everywhere when the body is off the land that was read. */
export function wayFrom(l: Land, solid: Pos[], me: Pos): (p: Pos) => boolean {
  const g = grid(l, solid);
  if (g.tile(me) < 0) return () => true;
  const way = g.steps(me, g.round);
  return (p) => g.tile(p) >= 0 && way[g.tile(p)] !== -1;
}

/** The next point of a walk to `to`, at most LEG tiles off: over open land in sight of the body, round lava, cliffs and the turrets that stand;
 *  between the turrets only when no way leads round them. `to` itself when that is in sight and near, or when the land that was read shows no way. */
export function legsTo(l: Land, solid: Pos[], to: Pos): (me: Pos) => Pos {
  const { at, tile, round, between, steps } = grid(l, solid);
  /** Whether a body gets from a to b in a straight line; what it touches where it stands is no matter. */
  const sees = (a: Pos, b: Pos, open: Open) => {
    const n = Math.ceil(dist(a, b) * 2);
    for (let i = 2; i < n; i++) for (const [p, q] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]] as const) if (!open(Math.floor(a.x + (b.x - a.x) * i / n + p), Math.floor(a.y + (b.y - a.y) * i / n + q))) return false;
    return true;
  };
  const ways: { open: Open; way?: Int32Array }[] = [{ open: round }, { open: between }];
  return (me) => {
    const far = dist(me, to);
    if (tile(to) < 0 || tile(me) < 0) return far <= LEG ? to : { x: me.x + (to.x - me.x) * LEG / far, y: me.y + (to.y - me.y) * LEG / far };
    if (far <= LEG && sees(me, to, round)) return to;
    for (const w of ways) {
      const way = w.way ??= steps(to, w.open), here = way[tile(me)]!;
      let best: { p: Pos; n: number } | undefined;
      for (let x = Math.floor(me.x - LEG); x <= me.x + LEG; x++) for (let y = Math.floor(me.y - LEG); y <= me.y + LEG; y++) {
        const n = at(x, y) < 0 ? -1 : way[at(x, y)]!, p = { x: x + 0.5, y: y + 0.5 };
        if (n < 0 || (here >= 0 && n >= here) || dist(p, me) > LEG || (best && (n > best.n || (n === best.n && dist(p, to) >= dist(best.p, to)))) || !sees(me, p, w.open)) continue;
        best = { p, n };
      }
      if (best && dist(best.p, me) > 1.5) return best.p;
    }
    return to;
  };
}

export async function killDemolisher(h: KillHands, o: KillOptions): Promise<KillResult> {
  const now = o.now ?? Date.now, t0 = now(), signal = o.signal ?? runningSignal();
  const end = t0 + Math.min(o.maxSeconds ?? KILL_SECONDS, KILL_SECONDS) * 1000;
  const res: KillResult = { ok: false, seconds: 0 };
  const note = (line: string) => o.note?.(`${((now() - t0) / 1000).toFixed(1)} ${line}`);
  let areas!: Areas, mine = -1, land!: Land, block: Block | undefined, chunk = '';
  let lowest = 1, leastHealth = 1, asked = 0, drawn = false; // leastHealth: of the demolisher
  const placed: Pos[] = []; // turrets of this block that went down or stood
  const loaded: Pos[] = []; // of them, seen by this call or the one before to hold the rounds they need, and not shot since
  let fallen = 0; // of the placed ones, gone before the building went on
  const baits: Bait[] = []; // those this routine put down, in this call or in the one before; nothing else that lies there
  let magazinesAll = 0, home: Block | undefined;
  let back = false; // it is near or the body is hurt: first off the block
  let keep = 0, baitsBack = 0; // turrets kept in the bag as bait, and turrets that were bait and are back
  let waitFrom = 0, waitSeen = 0, waitTold = 0; // the wait that goes on: its start, when it was last seen, when it was last noted
  let moved = 0, obstacle = ''; // when the building last got on, and what was in its way since

  const halted = () => { const why = stopReason(signal); if (why) throw new Cancelled(why); };
  const nap = async (ms: number) => { await rest(ms, signal); halted(); };
  /** An order or a chat line ends the call here. Not asked while it baits, fights and picks up. */
  const heed = async () => {
    halted();
    if (endWanted()) throw new Cancelled('takeover');
    if (o.chat && now() - asked >= CHAT_EVERY_MS) { asked = now(); if (await o.chat().catch(() => false)) throw new Cancelled('chat'); }
  };
  const bag = async (item: string) => { const s = await h.self(); return s.inventory.reduce((n, i) => n + (i.name === item ? i.count : 0), 0) + (s.cursor?.name === item ? s.cursor.count : 0); };
  const boxOf = (b: Block): Box => ({ left_top: { x: b.bait.x - 30, y: b.bait.y - 30 }, right_bottom: { x: b.bait.x + 30, y: b.bait.y + 30 } });
  const field = async () => {
    const f = await readField(h, block && boxOf(block));
    if (f.health !== null && f.health < lowest) { lowest = f.health; note(`health ${Math.round(lowest * 100)} % at ${words(f.at)}`); }
    const list = areas?.list[mine] ?? [];
    for (const u of f.units) if (u.parts.some(([x, y]) => list.some(([i, j]) => i === Math.floor(x / 32) && j === Math.floor(y / 32)))) {
      const l = kinds.get(h.bridge) ?? [];
      kinds.set(h.bridge, [...l.filter((k) => k.chunk !== chunk), { chunk, name: u.name }]);
    }
    return f;
  };
  const kind = () => kindIn(h.bridge, areas.list[mine] ?? []);
  const units = (f: Field) => f.units.filter((u) => !kind() || u.name === kind());
  const nearest = (f: Field, p: Pos) => Math.min(Infinity, ...f.units.flatMap((u) => u.parts.map(([x, y]) => dist({ x, y }, p))));
  const gap = (f: Field) => Math.min(nearest(f, block!.at), nearest(f, f.at));
  const isNear = (f: Field) => gap(f) < NEAR;
  const isHurt = (f: Field) => (f.health ?? 0) < HURT;
  /** Asked between two gestures of the building: whether it may go on. */
  const goesOn = (f: Field) => { back ||= isNear(f) || isHurt(f); return !back; };
  const clear = async () => goesOn(await field());
  const known = (list: Pos[], p: Pos) => list.some((q) => same(p, q));
  /** Asked at every turn of a wait: once a minute a line says that it waits and why. */
  const waits = (why: () => string) => {
    const t = now();
    if (t - waitSeen > BREAK_MS) waitFrom = waitTold = t;
    waitSeen = t;
    if (t - waitTold >= TELL_MS) { waitTold = t; note(`waits for ${Math.round((t - waitFrom) / 60_000)} min: ${why()}`); }
  };
  const memory = () => (h.looks as { memory?: Memory }).memory;
  /** What the memory holds of baits in this area. */
  const kept = (surface: string): (Kept & { key: string })[] => (memory()?.keys(KEPT) ?? []).flatMap((key) => {
    const v = memory()!.recall<Kept>(KEPT, key, { tick: 0, wall: 0 })?.value;
    return v?.surface === surface && Array.isArray(v.chunks) && v.chunks.includes(chunk) && Array.isArray(v.baits) ? [{ ...v, key }] : [];
  });
  /** Writes the baits as they are now into the memory; with none nothing is kept of this area. */
  const keepBaits = async (list = baits) => {
    const m = memory(), s = stood.get(h.bridge), tick = (await h.self().catch(() => undefined))?.tick ?? 0;
    if (!m) return;
    for (const k of kept(placeNow(h.bridge).surface)) m.forget(KEPT, k.key);
    if (s && list.length) m.remember(KEPT, words(s.block.at), { surface: s.surface, chunks: [...s.chunks], at: s.block.at, baits: list.map((b) => ({ ...b })) } satisfies Kept, { tick, wall: now() });
  };
  const gotOn = () => { moved = now(); obstacle = ''; };
  /** Whether a bait still lies where this routine put it, as the land that was read last shows it. */
  const lies = (t: Bait) => (land.own ?? []).some((o) => o.name === t.name && same(o, t));
  /** A walk in legs of at most LEG tiles. Before each go says whether the body walks on; when not, it stands there and turned is true. */
  const legs = async (to: Pos, tolerance: number, ms: number, go: (f: Field) => boolean): Promise<{ ok: boolean; reason?: string; turned?: true }> => {
    const until = now() + ms;
    let next: ((me: Pos) => Pos) | undefined, reason = 'timeout';
    for (let failed = 0; ;) {
      halted();
      const f = await field(), left = until - now();
      if (!go(f)) return { ok: false, turned: true, reason: 'turned back' };
      if (left <= 0) return { ok: false, reason };
      const p = failed > 1 ? to : (next ??= legsTo(land, f.turrets, to))(f.at); // two legs led nowhere: the walk finds its own way
      if (p === to) return h.walkTo(to, tolerance, left);
      const w = await h.walkTo(p, 1, Math.min(LEG_MS, left));
      if (!w.ok) { failed++; reason = w.reason; }
    }
  };

  /** Walks through its land until some of it is in sight: it takes no notice of a player. */
  const scout = async () => {
    const list = areas.list[mine]!, seen = new Set<string>();
    let blocked = 0, until = Math.min(end, now() + SCOUT_MS);
    for (;;) {
      const f = await field();
      if (kind()) return;
      await heed();
      if (isHurt(f)) { until = Math.min(end, until + await restFirst()); continue; }
      for (const [x, y] of list) if (Math.abs(x - Math.floor(f.at.x / 32)) <= 2 && Math.abs(y - Math.floor(f.at.y / 32)) <= 2) seen.add(`${x},${y}`);
      if (list.every(([x, y]) => seen.has(`${x},${y}`))) { seen.clear(); note('all of it seen once, but it moves: once more'); await nap(POLL_MS); }
      const open = list.filter(([x, y]) => !seen.has(`${x},${y}`)).map(([x, y]) => ({ x: x * 32 + 16, y: y * 32 + 16, k: `${x},${y}` })).sort((a, b) => dist(a, f.at) - dist(b, f.at));
      if (now() >= until) throw new Over(`its demolisher was not seen in ${Math.round((now() - t0) / 1000)} s of searching, so its size is not known. Call again to search on`);
      const to = open.find((c) => dist(c, f.at) > 40) ?? open[0]!;
      note(`scout to ${words(to)}`);
      const leg = dist(to, f.at) > 70 ? { x: f.at.x + (to.x - f.at.x) * 60 / dist(to, f.at), y: f.at.y + (to.y - f.at.y) * 60 / dist(to, f.at) } : to;
      const r = await legs(leg, 8, WAY_MS, (g) => !isHurt(g) && !kind());
      if (r.ok || r.turned) blocked = 0;
      else if (++blocked >= 6) throw new Over(`its demolisher was not seen yet, and no way leads from ${words(f.at)} to it: ${r.reason}`);
      else seen.add(to.k);
    }
  };

  const showLand = async (at: Pos, half: number, own: string[] | 'all' = [TURRET, ...BAITS]) => {
    const s = await showBox(h, { left_top: { x: Math.floor(at.x - half), y: Math.floor(at.y - half) }, right_bottom: { x: Math.ceil(at.x + half), y: Math.ceil(at.y + half) } });
    if (!s.ok) throw new Over(s.reason);
    const l = await readLand(h, s.box, own);
    await h.closeMap();
    return l;
  };

  const inHand = async (item: string): Promise<number> => {
    const s = await h.self();
    if (s.cursor?.name === item) return s.cursor.count;
    const r = await h.pickItem(item);
    if (!r.ok) { obstacle = `hand: ${item}: ${r.reason}`; return 0; }
    await h.closeGui();
    return r.count;
  };
  /** The points of the screen for these places, those off it or under a panel left out. */
  const points = async (list: Pos[]): Promise<{ p: Pos; at: Pos }[]> => {
    const v = await h.view(), rects = await h.guiRects((await h.self()).scale);
    return list.map((p) => ({ p, at: h.toScreen(p, v) })).filter(({ at }) => h.onScreen(at) && !inGuiBand(at, rects));
  };
  const button = (which: number, down: boolean): Step => ({ op: 'mouse_button', button: which, down });
  const wait = (ms: number): Step => ({ op: 'wait', ms });
  const move = (at: Pos): Step => ({ op: 'mouse_move', x: at.x, y: at.y });

  /** Puts turrets down on these spots from where the body stands, but for those kept as bait; the ones that stand after. */
  const putDown = async (spots: Pos[]): Promise<Pos[]> => {
    const done: Pos[] = [];
    let left = (await points(spots)).map((s) => s.p);
    if (spots.length && !left.length) obstacle = `click: the places near ${words(spots[0]!)} are off the screen or under a window`;
    for (let i = 0; left.length && i < 24; i++) {
      if (!(await clear())) break;
      const n = Math.min(LOOK_EVERY, (await bag(TURRET)) - keep);
      if (n <= 0) break;
      const hand = await inHand(TURRET);
      if (!hand) break;
      const list = await points(left.slice(0, Math.min(n, hand)));
      if (!list.length) break;
      await h.seq(list.flatMap(({ at }) => [move(at), wait(CLICK_MS), button(MOUSE.left, true), wait(CLICK_MS), button(MOUSE.left, false), wait(GAP_MS)]));
      const there = (await h.until(() => readField(h, boxOf(block!)), (f) => list.every(({ p }) => f.turrets.some((t) => same(t, p))), 700)).value.turrets;
      const got = list.filter(({ p }) => there.some((t) => same(t, p))).map((x) => x.p);
      for (const p of got) { done.push(p); placed.push(p); await o.put?.(p); }
      left = left.filter((p) => !got.includes(p));
      if (got.length) gotOn(); else obstacle = `click: ${list.length} clicks near ${words(list[0]!.p)} put no turret down`;
      if (!got.length && i > 1) break;
    }
    return done;
  };

  /** The cursor on the turret at p: the magazines the hover shows in it; undefined when it did not get there. */
  const look = async (p: Pos, i: number): Promise<number | undefined> => {
    const [s] = await points([p]);
    if (s) {
      await h.seq([move(i % 2 ? { x: s.at.x + 3, y: s.at.y + 2 } : s.at), wait(HOVER_MS)]);
      const see = await h.until(() => hovered(h.bridge, h.name), (e) => e?.name === TURRET && same(e.position, p), 500, 20);
      if (see.held) return see.value?.ammo?.[0]?.count ?? 0;
    }
    obstacle = `click: the cursor did not get onto the turret at ${words(p)}`;
    return undefined;
  };
  /** Fills each of these turrets up to n magazines: the cursor on the turret, and when it holds fewer the stack in the hand and a press of the drop key
   *  for each. Those that hold n are noted in loaded, also with no magazine in the bag. */
  const load = async (spots: Pos[], n: number) => {
    const ready = async () => (await h.self()).cursor?.name === ROUNDS;
    let out = false;
    if (!(await ready())) await h.clearCursor(); // no turret in the hand over the block
    for (const { p } of await points(spots)) {
      if (!(await clear())) return;
      let full = false;
      for (let i = 0; i < TRIES && !full; i++) {
        let held = await look(p, i);
        if (held === undefined) continue;
        if (held < n) {
          if (!(await ready())) {
            if (out || !(await inHand(ROUNDS))) { out = true; break; }
            if ((held = await look(p, i)) === undefined) continue; // the cursor was in the inventory
          }
          const had: number = held;
          await h.seq(Array.from({ length: n - held }, (): Step[] => [{ op: 'key', key: KEYS['drop-cursor'], down: true }, wait(PRESS_MS), { op: 'key', key: KEYS['drop-cursor'], down: false }, wait(GAP_MS)]).flat());
          held = (await h.until(() => hovered(h.bridge, h.name), (e) => (e?.ammo?.[0]?.count ?? 0) >= n, 400, 20)).value?.ammo?.[0]?.count ?? 0;
          if (held > had) moved = now();
        }
        full = held >= n;
        if (!full) obstacle = `click: the turret at ${words(p)} took ${held} of ${n} magazines`;
      }
      if (full) { loaded.push(p); gotOn(); }
    }
  };

  const away = async (to: Pos) => {
    await h.releaseAll();
    await h.clearCursor();
    let why = '';
    // The body may have come in through a gap that the long walk does not know. Then it goes out as it came, in short legs over the land that was read.
    for (const how of land ? ['walk', 'legs', 'walk'] : ['walk', 'walk']) {
      const w = await (how === 'legs' ? legs(to, 3, 25_000, () => true) : h.walkTo(to, 3, 25_000));
      if (w.ok) return;
      why = w.reason ?? '';
    }
    note(`did not get to ${words(to)}: ${why}`);
  };
  /** Whether the fight reaches a body here: in an area or too near to the bait. */
  const tooNear = (p: Pos) => inAreas(areas, p) || dist(p, (block ?? home!).bait) < STAY_FROM - 4;
  /** Before the call returns: out of the area and off the block, to where it waits, or farther when the demolisher is there. */
  const backHome = async () => {
    const b = home!;
    let f = await field();
    if (f.health === null) return;
    if (tooNear(f.at)) { await away(nearest(f, b.stay) < NEAR ? b.away : b.stay); f = await field(); }
    res.you_stand_at = round(f.at);
    if (tooNear(f.at)) res.reason = `${res.reason ? `${res.reason}; ` : ''}you still stand at ${words(f.at)}, too near: walk to ${words(b.stay)} at once`;
  };
  /** It is near before all is ready: back, until it has gone again or the fight has begun and is over. */
  const stepBack = async (): Promise<End | 'again'> => { back = false; note('it is near before all is ready'); await away(block!.stay); return watch(20_000, true); };

  /** Hurt while it builds or baits: back and rest. When the time runs out over it, the call ends here. */
  const mend = async (spare = 0): Promise<End | 'again'> => {
    const until = end - PACK_MS - spare, r = await recover(until, true);
    if (!r && now() >= until) throw new Over(`you were hurt and rested, and the time of this call is over: ${placed.length} turrets stand at ${words(block!.at)}. Call again to go on`);
    return r;
  };

  /** Hurt before a block stands: rests first, for the time it says. */
  const restFirst = async (): Promise<number> => {
    const from = now();
    /** What stands of an earlier call: the block of this one is not chosen for good yet. */
    const stands = async () => { const list = (await readField(h, boxOf(home!))).turrets.filter((t) => known(home!.standing, t)); return list.length ? `${list.length} turrets of an earlier call stand at ${words(home!.at)}` : ''; };
    if (await recover(end - PACK_MS, true)) { const s = await stands(); throw new Over(`you died before ${s ? `the block was ready: ${s}` : 'anything was built'}`); }
    if (isHurt(await field())) throw new Over(`you are hurt and rested, and the time of this call is over: ${(await stands()) || 'nothing was built'}. Call again`);
    return now() - from;
  };

  /** The turrets of the block that stand already, seen from one place behind it: the view is zoomed out, the cursor goes over each, and the panel
   *  shows what is in it, also out of reach of the hands. Those that hold n are noted in loaded. */
  const review = async (list: Pos[], n: number) => {
    const b = block!, f = await field(), way = wayFrom(land, f.turrets, f.at);
    const mid = { x: list.reduce((k, p) => k + p.x, 0) / list.length, y: list.reduce((k, p) => k + p.y, 0) / list.length };
    let at: Pos | undefined, least = Infinity;
    for (let x = Math.floor(mid.x) - 20; x <= mid.x + 20; x++) for (let y = Math.floor(mid.y) - 20; y <= mid.y + 20; y++) {
      const p = { x: x + 0.5, y: y + 0.5 }, far = dist(p, mid);
      if (far < least && dist(p, b.bait) > 12 && !inAreas(areas, p) && landAt(land, x, y) === 0 && !f.turrets.some((t) => dist(t, p) < 2) && way(p)) { at = p; least = far; }
    }
    if (at && dist(at, f.at) > 3) { const w = await legs(at, 2, 20_000, goesOn); if (w.turned) return; } // from where the walk ended some are in sight all the same
    if (!(await clear())) return;
    if ((await h.self()).cursor) await h.clearCursor();
    const notches = Math.ceil(Math.log((await h.view()).zoom / FAR_ZOOM) / NOTCH), z = notches > 0 ? await h.zoom(-notches) : undefined;
    let seen = 0;
    try {
      if (z?.ok && z.render_mode !== 'game') return;
      for (const [k, { p }] of (await points(list)).entries()) {
        if (k % LOOK_EVERY === 0) { await heed(); if (!(await clear())) break; }
        const held = await look(p, 0) ?? await look(p, 1);
        if (held === undefined) continue;
        seen++;
        if (held >= n && !known(loaded, p)) loaded.push(p);
      }
    } finally { if (z?.ok) await cleanup(async () => { await h.zoom(notches).catch(() => {}); }, 3000); }
    note(`looked at ${seen} of ${list.length} turrets that stand, ${loaded.length} are full`);
    if (seen) gotOn();
  };

  const build = async (need: Need): Promise<End> => {
    const b = block!, begun = now();
    let todo: Pos[] = [], empty: Pos[] = [], dark: Pos[] = []; // dark: they stand and it is not known what is in them
    /** What stands, and what of it is full as far as this process saw it. */
    const count = async () => {
      const f = await field(), up = (p: Pos) => f.turrets.some((t) => same(t, p)), gone = placed.filter((p) => !up(p)).length;
      fallen += gone;
      if (gone) placed.splice(0, placed.length, ...placed.filter(up));
      for (const t of f.turrets) if (b.spots.some((s) => same(s, t)) && !known(placed, t)) { const p = { x: t.x, y: t.y }; placed.push(p); await o.put?.(p); }
      loaded.splice(0, loaded.length, ...placed.filter((p) => known(loaded, p) && !f.turrets.some((t) => t.empty && same(t, p))));
      todo = b.spots.filter((s) => !known(placed, s));
      empty = placed.filter((p) => !known(loaded, p));
      dark = empty.filter((p) => !f.turrets.some((t) => t.empty && same(t, p)));
      note(`${placed.length} turrets stand, ${loaded.length} known to be full, ${dark.length} to look at`);
    };
    await count();
    if (drawn && loaded.length >= need.least) return undefined; // the bait lies: nobody goes to the block for the last few
    gotOn();
    const bad: Pos[] = [], misses = new Map<string, number>(), tried = new Set<Pos>(); // tried: would not fill, so they come after all the rest
    let waited = 0, shot = false;
    for (let i = 0; (todo.length || empty.length) && i < 100 && now() < end - PACK_MS; i++) {
      await heed();
      back = false;
      const f = await field();
      const near = isNear(f);
      if (near && waited >= WAIT_MS && loaded.length >= need.least) break; // enough stand loaded for it
      if (near) obstacle = `demolisher: ${Math.floor(gap(f))} tiles from the block or from you`;
      if (near || isHurt(f)) { // neither is a standstill
        const from = now(), r = await (isHurt(f) ? mend() : stepBack());
        if (r === 'again') shot = true; else if (r) return r;
        moved += now() - from;
        if (near) waited += now() - from;
        continue;
      }
      if (shot || fightAt) { shot = false; fightAt = 0; await count(); tried.clear(); continue; } // rounds are gone, turrets too perhaps
      if (now() - moved >= STUCK_MS) {
        if (!todo.length || loaded.length >= need.least) break; // what is loaded decides
        res.next = 'call again with the same x, y: what stands is counted. When the same is in the way again, look at the place first';
        throw new Over(`nothing went down or was loaded for ${Math.round((now() - moved) / 1000)} s, ${placed.length} turrets stand at ${words(b.at)}. The last obstacle: ${obstacle || 'walk: the ways took all the time'}`);
      }
      if (dark.length) {
        const list = dark;
        dark = [];
        await review(list, need.rounds);
        empty = empty.filter((p) => !known(loaded, p));
        if (back) dark = list.filter((p) => !known(loaded, p)); // the rest when it has gone
        if (drawn && loaded.length >= need.least) break;
        continue;
      }
      const open = empty.filter((p) => !todo.length || !tried.has(p));
      const front = [...open, ...todo].sort((p, q) => dist(p, b.bait) - dist(q, b.bait)).slice(0, 45); // from the border outwards
      const s = nextStand(land, front, placed, f.at, bad, wayFrom(land, placed, f.at)) ?? nextStand(land, front, placed, f.at, bad); // in between the turrets only when no way leads round them
      if (!s) break;
      const w = await legs(s.stand, STAND_OFF, 20_000, goesOn);
      if (w.turned) continue;
      if (!w.ok) { bad.push(s.stand); obstacle = `walk: no way to ${words(s.stand)}: ${w.reason}`; note(`stand ${words(s.stand)}: ${w.reason}`); if (bad.length > 8) break; continue; }
      const got = todo.length && (await bag(TURRET)) > keep ? await putDown(s.spots.filter((p) => todo.some((q) => same(p, q)))) : [];
      const fill = [...got, ...open.filter((p) => s.spots.some((q) => same(p, q)))];
      if (fill.length && !back) await load(fill, need.rounds);
      const dry = fill.filter((p) => !loaded.some((q) => same(p, q)));
      if (!back) for (const p of dry) tried.add(p);
      note(`stand ${words(s.stand)}: ${got.length} put down, ${fill.length - dry.length} loaded`);
      empty = [...empty.filter((p) => !fill.some((q) => same(p, q))), ...dry];
      if (back) { todo = todo.filter((p) => !got.includes(p)); continue; }
      if (!fill.length || dry.length === fill.length) bad.push(s.stand);
      for (const p of s.spots) if (!got.includes(p) && !empty.some((q) => same(p, q))) misses.set(words(p), (misses.get(words(p)) ?? 0) + 1);
      todo = todo.filter((p) => !got.includes(p) && (misses.get(words(p)) ?? 0) < TRIES);
      if ((await bag(TURRET)) <= keep) todo = [];
      if (!(await bag(ROUNDS))) { todo = []; empty = empty.filter((p) => !dry.includes(p)); } // the others that stand may be full: they are looked at
    }
    await h.clearCursor();
    res.build_seconds = (res.build_seconds ?? 0) + Math.round((now() - begun) / 1000);
    return undefined;
  };

  /** The tile for the block's own bait: the one planned, or the nearest with room when something stands there or beside it by now. */
  const baitSpot = (p: Pos): Pos => {
    let best = p, least = Infinity;
    for (let dx = -BAIT_MOVE; dx <= BAIT_MOVE; dx++) for (let dy = -BAIT_MOVE; dy <= BAIT_MOVE; dy++) {
      const q = { x: p.x + dx, y: p.y + dy }, free = (i: number, j: number) => landAt(land, Math.floor(q.x) + i, Math.floor(q.y) + j) === L_GUARDED;
      if (!free(0, 0) || areaAt(areas, q) !== mine) continue;
      const score = dist(p, q) + ([-1, 0, 1].every((i) => [-1, 0, 1].every((j) => free(i, j))) ? 0 : 3); // a turret or a furnace takes four tiles
      if (score < least) { best = q; least = score; }
    }
    return best;
  };
  /** One bait onto tile t from beside it, inside the area; where it lies then. Undefined when it did not go down; back is set when the body has to turn.
   *  there: what of that name lay at t before the first click, so that a late click is not made twice and a stranger's thing is not taken for the bait. */
  const lay = async (t: Pos, item: string, there: { was?: Pos[] }): Promise<Bait | undefined> => {
    const b = block!, side = { x: -b.out.y, y: b.out.x };
    const read = () => h.nearby(1.2, { center: t, names: [item], limit: 6 });
    const own = (l: { position: Pos }[]) => l.find((e) => !there.was?.some((w) => same(w, e.position)));
    for (const [deep, along] of [[3, 0], [4, 4], [4, -4], [1, 6], [1, -6]] as const) {
      const to = { x: t.x - b.out.x * deep + side.x * along, y: t.y - b.out.y * deep + side.y * along };
      const w = await legs(to, 1, 25_000, goesOn);
      if (w.turned) return undefined;
      if (!w.ok) { obstacle = `walk: no way to ${words(to)}: ${w.reason}`; note(`beside the bait: ${obstacle}`); continue; }
      if (!(await inHand(item))) { note(`beside the bait: ${obstacle}`); continue; }
      const [at] = await points([t]);
      if (!at) { obstacle = `click: ${words(t)} is off the screen or under a window`; note(`beside the bait: ${obstacle}`); continue; }
      if (!(await clear())) return undefined;
      const lain = await read();
      there.was ??= lain.map((e) => e.position);
      let hit = own(lain);
      if (!hit) {
        await h.seq([move(at.at), wait(HOVER_MS), button(MOUSE.left, true), wait(CLICK_MS), button(MOUSE.left, false)]);
        hit = own((await h.until(read, (l) => !!own(l), 1500)).value);
      }
      if (hit) { // noted before the next input: a cut there must not lose it
        const put = { name: item, x: hit.position.x, y: hit.position.y };
        baits.push(put);
        drawn = true;
        await keepBaits();
        await h.clearCursor();
        return put;
      }
      await h.clearCursor();
      obstacle = `click: no ${item} went down at ${words(t)}`;
      note(`beside the bait: ${obstacle}`);
    }
    return undefined;
  };
  /** The baits go in from beside them, inside the area. The guard of place() keeps every other building out of there.
   *  What lies there is read again first: an earlier bait may be eaten by now, and only those this routine put down count. */
  const bait = async (): Promise<End | 'again'> => {
    const b = block!, bagged = (await h.self()).inventory;
    const items = BAITS.flatMap((n) => Array.from({ length: bagged.reduce((k, i) => k + (i.name === n ? i.count : 0), 0) }, () => n));
    land = await showLand(b.at, BAIT_LOOK);
    baits.splice(0, baits.length, ...baits.filter(lies));
    await keepBaits();
    drawn = baits.some((t) => dist(t, b.bait) <= BAIT_NEAR);
    if (drawn && !items.length) return undefined; // what an earlier call put there does
    if (!items.length && !(await bag(TURRET))) throw new Over(`no bait lies in its area and none is left in the bag: the block stands loaded at ${words(b.at)}. Get some ${BAITS[0]} or ${BAITS[2]} and call again`);
    const chunkOf = (p: Pos) => `${Math.floor(p.x / 32)},${Math.floor(p.y / 32)}`;
    const all = baitTiles(land, areas, mine, baitSpot(b.bait)).filter((t) => !baits.some((o) => chunkOf(o) === chunkOf(t))), tiles = all.slice(-Math.max(1, items.length));
    back = false;
    for (const [k, t] of tiles.entries()) {
      const last = k === tiles.length - 1, item = items.pop() ?? TURRET, there = {};
      let missed = 0;
      for (;;) {
        const f = await field(), near = isNear(f) || back;
        back = false;
        if (isNear(f) && drawn) return undefined; // it is there and finds the baits that lie
        if (fightAt) { fightAt = 0; return 'again'; } // it was shot at and went off: the block needs a look
        if (isHurt(f)) { const r = await mend(FIGHT_MS); if (r) return r; continue; }
        if (near) {
          if (end - now() < PACK_MS + FIGHT_MS) throw new Over(`the demolisher stays near ${words(b.at)}, so no ${drawn ? 'further ' : ''}bait was put down: the block stands loaded. Call again`);
          const r = await stepBack();
          if (r) return r;
          continue;
        }
        if (!last && nearest(f, b.bait) < COMING) break; // it is on its way already
        const put = await lay(t, item, there);
        if (put) { note(`bait ${item} at ${words(put)}`); if (item === TURRET) await o.put?.(put); break; }
        if (back) continue;
        if (!last) break;
        if (++missed >= TRIES || end - now() < PACK_MS + FIGHT_MS) throw new Over(`the bait could not be put down at ${words(t)}: the block stands loaded. The last obstacle: ${obstacle}. Call again`);
      }
    }
    return undefined;
  };

  /** Whether a bait is left, asked from afar: own things show on the map wherever the body is. */
  const oneLies = async (list = baits): Promise<boolean> => {
    for (const t of list) if ((await h.nearby(0.6, { center: t, names: [t.name], limit: 1 })).length) return true;
    return drawn = false;
  };
  let fightAt = 0, blowAt = 0; // blowAt: when it was last seen hurt, or a turret fell
  /** Watches from afar until the fight is over; undefined when the time runs out before it came. early: only until it has gone again.
   *  'again': the block needs a look or a bait. Every bait is eaten and it is not near, or it was shot at, went off and is whole again. */
  const watch = async (ms: number, early = false): Promise<End | 'again'> => {
    const until = now() + ms;
    let areaAsked = 0, living = true, baitsAsked = now(), were = placed.length, goneAt = 0;
    for (;;) {
      const f = await field(), u = units(f), stand = f.turrets.filter((t) => placed.some((p) => same(p, t))).length;
      const bars = u.flatMap((x) => x.health ?? []), health = bars.length ? Math.min(...bars) : undefined; // undefined: its head is not in sight
      if ((health ?? 1) < 0.999 || stand < were) {
        blowAt = now(); were = stand; leastHealth = Math.min(leastHealth, health ?? 1);
        if (!fightAt) { fightAt = blowAt; loaded.length = 0; note(`the fight begins, ${stand} turrets stand`); }
      }
      if (now() - areaAsked > (fightAt ? LIVES_FIGHT_MS : LIVES_MS)) { areaAsked = now(); living = areaAt(await demolisherAreas(h.bridge, h.name, { maxAgeMs: 0 }), o.at) >= 0; }
      const e = endOf({ stand, of: placed.length, health, living, body: f.health });
      if (e) { if (fightAt) res.fight_seconds = Math.round((now() - fightAt) / 100) / 10; note(`${e}: ${stand} of ${placed.length} stand, health ${health ?? 'not in sight'}`); return e; }
      if ((f.health ?? 1) < 0.9 || nearest(f, f.at) < 35) await away(block!.away);
      else if (tooNear(f.at) && now() - goneAt > LIVES_MS) { await away(block!.stay); goneAt = now(); } // it did not get off the block before
      if (fightAt && now() - blowAt > QUIET_MS && !isNear(f)) { note(`it went off again, ${stand} turrets stand`); fightAt = 0; await oneLies(); return 'again'; }
      if (early && nearest(f, block!.at) > NEAR + 15 && nearest(f, f.at) > NEAR && !fightAt) return undefined;
      if (!early && !fightAt && now() - baitsAsked > LIVES_MS) {
        baitsAsked = now();
        if (!isNear(f) && !(await oneLies())) { note('every bait is eaten'); return 'again'; }
      }
      if (now() >= until && !(fightAt && now() - fightAt < 60_000)) return undefined;
      if (!fightAt) await heed(); else halted();
      waits(() => `${fightAt ? 'the fight goes on' : early ? 'the demolisher has to go before the block is ready' : 'the demolisher has to come to the bait'}, ${u.length ? `it is ${Math.floor(nearest(f, block!.at))} tiles from the block` : 'it is not in sight'}, ${stand} turrets stand`);
      await nap(POLL_MS);
    }
  };

  /** A body that is hurt goes back to where it waits until it is well. building: a chat line, an order and the demolisher are heeded there.
   *  With no block yet it rests where it is, when that is outside every area and the demolisher is not near. */
  const recover = async (until: number, building = false): Promise<End | 'again'> => {
    let f = await field(), last = f.health ?? 0;
    if (f.health === null) return 'dead';
    if (!isHurt(f)) return undefined;
    note('hurt: back until it is well');
    const b = block ?? home!, near = (g: Field) => nearest(g, g.at) < NEAR;
    if (block) await away(b.stay);
    else if (inAreas(areas, f.at) || near(f)) await away(nearest(f, b.stay) < NEAR ? b.away : b.stay);
    for (; (f = await field()).health !== null && f.health < WELL && now() < until; last = f.health) {
      if (building) await heed();
      if (building && block && (isNear(f) || units(f).some(shotAt))) { const r = await stepBack(); if (r) return r; }
      if (f.health < last - 0.02 || (!block && near(f))) await away(b.away); // it burns there too
      waits(() => `you are hurt and rest, health ${Math.round(f.health! * 100)} %`);
      await nap(500);
    }
    return f.health === null ? 'dead' : undefined;
  };
  const mendPicking = async (until: number) => { if (await recover(until)) throw new Over('you died while picking up'); };

  /** Everything of the block back into the bag, the button held from turret to turret. A cut of the input ends it early, or STAY_PUT turrets in a
   *  row that do not come up: then it gives back the last of them. */
  const takeUp = async (): Promise<Pos | undefined> => {
    let stay = 0;
    const b = block!, bad: Pos[] = [], until = end - BACK_MS;
    await h.clearCursor();
    await h.closeGui();
    land = await showLand(b.at, 60);
    const standing = async () => { const f = await field(); return f.turrets.filter((t) => placed.some((p) => same(p, t))).map((t) => ({ x: t.x, y: t.y })); };
    for (let i = 0, left = await standing(); left.length && i < 40 && now() < until; i++, left = await standing()) {
      halted();
      await mendPicking(until);
      const me = (await h.self()).position, s = nextStand(land, left, left, me, bad, wayFrom(land, left, me)) ?? nextStand(land, left, left, me, bad);
      if (!s) break;
      const w = await legs(s.stand, STAND_OFF, 20_000, (f) => !isHurt(f));
      if (w.turned) continue;
      if (!w.ok) { bad.push(s.stand); if (bad.length > 8) break; continue; }
      let got = 0, hurt = false;
      try {
        for (const p of s.spots) {
          hurt = ((await field()).health ?? 0) < HURT;
          if (hurt || now() >= until) break;
          // The body still runs on for a tile after a walk: the place on the screen is read for each, and nothing is pressed over a neighbour.
          if (await look(p, 0) === undefined && await look(p, 1) === undefined) continue; // not reached: that is no turret that stays
          await h.seq([button(MOUSE.right, true)]);
          const gone = await h.until(() => h.nearby(0.3, { center: p, names: [TURRET], limit: 1 }), (l) => !l.length, 2500, 40);
          if (gone.held) { got++; stay = 0; await o.took?.(p); }
          await h.seq([button(MOUSE.right, false)]);
          if (!gone.held && ++stay >= STAY_PUT) return p;
        }
      } finally { await h.releaseAll(); }
      note(`picked ${got} up from ${words(s.stand)}`);
      if (!got && !hurt) bad.push(s.stand);
    }
    for (const t of baits) {
      const left = (await h.nearby(0.6, { center: t, names: [t.name], limit: 3, resources: false })).find((e) => e.minable && same(e.position, t));
      if (!left) continue; // eaten
      for (let i = 0; i < TRIES && now() < until; i++) { await mendPicking(until); if (!(await legs(t, 6, 20_000, (f) => !isHurt(f))).turned) break; }
      if (now() >= until) break;
      if (left && (await h.pickUpEntity(left).catch(() => undefined))?.ok && t.name === TURRET) { baitsBack++; await o.took?.(t); }
    }
    return undefined;
  };

  /** Picks the block up and says what came back and what still stands. */
  const pack = async () => {
    const had = await bag(TURRET);
    const stays = await takeUp(), full = stays && ((await h.freeSlots().catch(() => undefined)) ?? ROOM) < ROOM;
    if (stays) note(`${STAY_PUT} turrets in a row did not come up${full ? ', the bag is full' : ''}`);
    res.turrets_back = (await bag(TURRET)) - had;
    const rest = (await field()).turrets.filter((t) => placed.some((p) => same(p, t))).map((t) => ({ x: t.x, y: t.y }));
    res.ok = true;
    if (rest.length) { res.left_standing = rest.slice(0, 10); 
      const still = `${rest.length} turrets still stand at ${words(block!.at)}`;
      res.next = full ? `the bag is full: empty some slots, then call again with the same x, y, dry_run false. ${still}`
        : stays ? `${still}: the one at ${words(stays)} did not come up, nor the two before it. Look at it, then call again with the same x, y, dry_run false`
          : `${still}: call again with the same x, y, dry_run false, and they are picked up`;
    } else { await keepBaits([]); stood.delete(h.bridge); }
    return rest.length;
  };

  /** The place lies in no living area: the turrets that a fight there left standing. The block of the last fight, else the group on the map nearest to the place. */
  const leftBehind = async (me: Pos): Promise<boolean> => {
    const old = stood.get(h.bridge);
    let list: Pos[] = [];
    if (old && old.surface === placeNow(h.bridge).surface && old.chunks.has(chunk)) {
      block = old.block;
      list = (await field()).turrets.filter((t) => old.placed.some((p) => same(p, t))).map((t) => ({ x: t.x, y: t.y }));
      if (list.length) baits.push(...old.baits);
    }
    if (!list.length) {
      if (placeNow(h.bridge).surface !== 'vulcanus') return false; // elsewhere gun turrets are a defence
      land = await showLand(o.at, LOOK);
      const open = (land.own ?? []).filter((t) => t.name === TURRET && !inAreas(areas, t, LEFT_OFF)).map((t) => ({ x: t.x, y: t.y })).sort((p, q) => dist(p, o.at) - dist(q, o.at));
      list = open.filter((t) => dist(t, open[0]!) <= WIDE);
      if (!list.length) { block = undefined; return false; }
      const mid = (of: number[]) => (Math.min(...of) + Math.max(...of)) / 2, at = { x: mid(list.map((t) => t.x)), y: mid(list.map((t) => t.y)) };
      let stay = me;
      for (let x = land.x; x < land.x + land.w; x++) for (let y = land.y; y < land.y + land.h; y++) {
        const p = { x: x + 0.5, y: y + 0.5 }, far = dist(p, at);
        if (far >= STAY_FROM && far <= STAY_TO && landAt(land, x, y) === 0 && (stay === me || dist(p, me) < dist(stay, me))) stay = p;
      }
      block = { at, out: { x: 0, y: 0 }, bait: at, spots: list, standing: list, stay, away: stay, far: 0 };
      const { left_top: a, right_bottom: z } = boxOf(block);
      list = list.filter((t) => t.x >= a.x && t.x <= z.x && t.y >= a.y && t.y <= z.y); // what field() sees
      baits.push(...kept(placeNow(h.bridge).surface).flatMap((k) => k.baits).filter((t) => !known(list, t)));
    }
    res.block = { ...round(block!.at), bait: round(block!.bait), turrets: list.length, standing: list.length, wait_at: round(block!.stay) };
    if (o.dryRun) { res.ok = true; res.dry_run = true; res.next = `no demolisher is left there, but ${list.length} gun turrets of a fight stand at ${words(block!.at)}: call with dry_run false and they are picked up`; return true; }
    const claim = await o.claimed?.(boxOf(block!));
    if (claim) throw new Over(`not picked up: ${claim.reason}`);
    home = block;
    for (const p of list) { placed.push(p); await o.put?.(p); }
    if (dist(me, block!.at) > 60) { const w = await h.walkTo(block!.stay, 4, 90_000); if (!w.ok) throw new Over(`could not get to the turrets left at ${words(block!.at)}: ${w.reason}`); }
    if (!(await pack())) res.next = 'no demolisher is left there and the turrets of the fight are picked up: the area is free';
    return true;
  };

  try {
    await h.closeMap();
    await h.closeGui();
    const me = await h.self();
    areas = await demolisherAreas(h.bridge, h.name, { surface: me.surface, maxAgeMs: 0 });
    mine = areaAt(areas, o.at);
    chunk = `${Math.floor(o.at.x / 32)},${Math.floor(o.at.y / 32)}`;
    if (mine < 0 && await leftBehind(me.position)) return res;
    if (!areas.list.length) throw new Over(`no living demolisher's area is charted on ${placeNow(h.bridge).surface}`);
    if (mine < 0) throw new Over(`${words(o.at)} lies in no striped area on the map: nothing has to be killed there`);
    res.area = areaWords(areas, o.at).replace(/^.*?, nearest/, `${areas.list[mine]!.length} chunks charted, nearest`);
    const power = await readPower(h);
    await field();
    const need = reckon(power, SMALL);
    const have = { turrets: me.inventory.reduce((n, i) => n + (i.name === TURRET ? i.count : 0), 0), magazines: me.inventory.reduce((n, i) => n + (i.name === ROUNDS ? i.count : 0), 0) };
    res.demolisher = kind() ?? 'not seen yet';
    res.needs = { turrets: need.turrets, at_least: need.least, magazines_each: need.rounds, magazines: need.magazines, damage_per_second_each: need.each };
    res.bag = have;
    const no = refusal(kind(), need);
    if (no) throw new Over(`not started: ${no}`);
    const pick = (from: Pos) => findBlock(land, areas, mine, need.turrets, need.least, o.at, from);
    // the free side nearest to the place asked for, then the one nearest to the body
    let found: ReturnType<typeof findBlock> = { reason: 'no charted free ground lies beside its area: chart its border first', most: 0 };
    for (const from of [o.at, me.position]) {
      const side = borderNear(areas, mine, from);
      if (!side || 'at' in found) continue;
      land = await showLand(side, LOOK);
      found = pick(me.position);
    }
    if (!('at' in found)) throw new Over(`not started: ${found.reason}`);
    // what stands empty shows from afar; how much is in the others only under the cursor
    const standing = found.standing.length, all = have.turrets + standing, stands = found.standing;
    const filled = standing - (await readField(h, boxOf(found))).turrets.filter((t) => t.empty && stands.some((p) => same(p, t))).length;
    const last = stood.get(h.bridge), notes = kept(me.surface);
    const old = last?.surface === me.surface && last.chunks.has(chunk) ? last.baits : notes.flatMap((k) => k.baits), by = found.bait;
    drawn = old.some((t) => lies(t) && dist(t, by) <= BAIT_NEAR);
    keep = me.inventory.some((i) => BAITS.includes(i.name)) ? 0 : 1; // also when a bait lies there: it may be eaten before the block is ready
    const can = standing + Math.max(0, have.turrets - keep), noBait = keep > 0 && !drawn && (!have.turrets || can < need.least);
    const most = noBait ? all : can, ready = filled + Math.min(most - filled, Math.floor(have.magazines / need.rounds)); // turrets that stand full, or can
    /** What is lacking for so many turrets, each with its rounds, of which got are there. */
    const lack = (turrets: number, got: number): string[] => [
      ...(got < turrets ? [`${turrets - got} ${TURRET}`] : []),
      ...(have.magazines < (turrets - filled) * need.rounds ? [`${(turrets - filled) * need.rounds - have.magazines} ${ROUNDS}`] : []),
      ...(noBait ? [`1 ${BAITS[0]} as bait (or ${BAITS.slice(1).join(', ')})`] : [])];
    const must = noBait || ready < need.least ? lack(need.least, most) : [], short = lack(need.turrets, all);
    if (short.length) res.missing = short;
    const said = `Needed at least: ${need.least} turrets that stand and a bait, with ${need.rounds} magazines in each of them. Wished for: ${need.turrets} turrets and ${need.magazines} magazines${short.length ? `, for that you lack ${short.join(' and ')}` : ''}${keep && !noBait && have.turrets ? '. With no bait in the bag one turret is kept back for it' : ''}`;
    const describe = (b: Block) => { res.block = { ...round(b.at), bait: b.bait, turrets: b.spots.length, standing: b.standing.length, wait_at: round(b.stay) }; };
    describe(found);
    const lying = old.length > 0 && (old.some(lies) || await oneLies(old).catch(() => true)); // not known: as if one lies
    if (o.dryRun) {
      res.ok = true; res.dry_run = true;
      res.next = must.length ? `get what is missing first: at least ${must.join(' and ')}. ${said}${lying ? `. ${LURED}: stay 100 tiles off and do not pick up turrets there` : ''}`
        : `${short.length ? 'enough to start, fewer than wished for: ' : ''}call with dry_run false${kind() ? '' : ': it first walks through the area until the demolisher is seen, and fights only a small one'}. ${said}`;
      return res;
    }
    if (must.length && !o.few) {
      const where = standing ? found.at : last?.chunks.has(chunk) ? last.block.at : notes[0]?.at ?? found.at;
      if (lying || standing) res.next = keepOff(where, standing, lying, `Get what is missing first: at least ${must.join(' and ')}`);
      throw new Over(`not started, you lack at least ${must.join(' and ')}. ${said}. With fewer than ${need.least} loaded turrets it heals faster than they shoot, and takes them all${lying ? `. ${LURED}` : ''}`);
    }
    home = found;
    baits.push(...old);
    if (isHurt(await field())) await restFirst();
    if (!kind()) await scout();
    res.demolisher = kind()!;
    const big = refusal(kind(), need);
    if (big) throw new Over(`not started: ${big}`);
    if (dist((await h.self()).position, me.position) > 60) { found = pick((await h.self()).position); if (!('at' in found)) throw new Over(`not started: ${found.reason}`); describe(found); }
    block = home = found;
    const claim = await o.claimed?.({ left_top: { x: block.at.x - 25, y: block.at.y - 25 }, right_bottom: { x: block.at.x + 25, y: block.at.y + 25 } });
    if (claim) throw new Over(`not started: ${claim.reason}`);
    note(`block at ${words(block.at)}, ${block.spots.length} spots, farthest ${block.far}`);
    // in one piece, also when hurt: this is the way out of the area
    if (dist((await h.self()).position, block.stay) > 60) { const w = await h.walkTo(block.stay, 4, 90_000); if (!w.ok) throw new Over(`could not get to the block's place at ${words(block.stay)}: ${w.reason}`); }
    if (last && old === last.baits && last.placed.length) { // unseen since: when a turret of it fell, others have shot
      const f = await field();
      if (last.placed.every((p) => f.turrets.some((t) => same(t, p))) && !units(f).some(shotAt)) loaded.push(...last.loaded);
    }
    stood.set(h.bridge, { surface: me.surface, chunks: new Set(areas.list[mine]!.map(([x, y]) => `${x},${y}`)), block, placed, loaded, baits });
    let over: End;
    for (;;) { // again after a fight that ended nothing, or when every bait is eaten
      over = await build(need);
      if (over !== 'dead') magazinesAll = Math.max(magazinesAll, (await bag(ROUNDS)) + loaded.length * need.rounds); // also what an earlier call put in
      if (over) break;
      const f = await field(), ready = f.turrets.filter((t) => !t.empty && loaded.some((p) => same(p, t))).length;
      res.turrets_placed = placed.length;
      if (ready < need.least && !o.few) throw new Over(`only ${ready} turrets with ${need.rounds} magazines stand at ${words(block.at)}, ${need.least} are needed${(await bag(ROUNDS)) ? '' : `, and no ${ROUNDS} is left in the bag`}: it was not drawn${obstacle ? `. The last obstacle: ${obstacle}` : ''}. Call again to go on building`);
      const left = end - now() - PACK_MS;
      if (left < FIGHT_MS) throw new Over(`${ready} loaded turrets stand at ${words(block.at)}, the time of this call is over: it was not drawn. Call again to go on`);
      let went = await bait();
      const from = now();
      if (!went) {
        await away(block.stay);
        went = await watch(end - PACK_MS - now());
      }
      if (went === 'again') continue;
      over = went;
      if (fightAt) res.came_after_seconds = Math.round((fightAt - from) / 1000);
      break;
    }
    res.turrets_placed = placed.length + fallen;
    if (over === 'lost') await away(block.away);
    const f = await field(), left = f.turrets.filter((t) => placed.some((p) => same(p, t)));
    res.turrets_lost = placed.length + fallen - left.length;
    if (over === 'killed') {
      res.killed = true;
      drawn = false;
      await nap(ASH_MS);
      const stands = await pack();
      if (!stands) res.magazines_used = Math.max(0, magazinesAll - (await bag(ROUNDS))); // else some are still in turrets
      res.turrets_lost = placed.length + fallen + baitsBack - res.turrets_back! - stands; // acid goes on for some seconds
      if (!stands) res.next = 'its remains hold tungsten ore: mine them; the area is free to build on once the stripes are gone from the map';
      return res;
    }
    if (over === 'dead') { res.reason = `you died; ${left.length} of ${placed.length} turrets stand at ${words(block.at)}`; return res; }
    if (over === 'lost') {
      const lying = baits.length > 0 && await oneLies().catch(() => true); // not known: as if one lies
      res.reason = `the fight is lost: ${res.turrets_lost} of ${placed.length} turrets are gone and it heals within seconds. You walked away to ${words(f.at)}${lying ? `. ${LURED}` : ''}`;
      res.next = keepOff(block.at, left.length, lying, `Come back with ${need.turrets} turrets or more`);
      return res;
    }
    const off = nearest(f, f.at);
    res.reason = `it has not come yet: ${left.length} loaded turrets stand at ${words(block.at)} with the bait at ${words(block.bait)}, and ${off >= NEAR ? 'you stand at a safe distance' : `the nearest part of it is only ${Math.floor(off)} tiles from you`}. It takes up to 8 minutes`;
    res.next = 'call again with the same x, y to go on waiting; build nothing and stay out of the area until then';
    return res;
  } catch (e) {
    if (e instanceof Cancelled) { res.interrupted = e.why; res.reason = `stopped: ${STOP_WORDS[e.why]}`; } else res.reason = (e as Error).message;
    if (block && placed.length) {
      const f = await field().catch(() => undefined), left = f?.turrets.filter((t) => placed.some((p) => same(p, t))).length;
      res.turrets_placed = placed.length;
      if (!(e instanceof Over)) res.reason += `; ${left ?? 'some'} of your turrets stand at ${words(block.at)}`;
      if (drawn) res.reason += '; a bait lies in its area, so the demolisher comes to the block: go no nearer than you stand now';
      res.next ??= 'call again with the same x, y to go on: what stands is counted';
    } else if (home && drawn) res.reason += '; a bait lies in its area, so the demolisher comes to the block: go no nearer than you stand now';
    return res;
  } finally {
    if (home && !stopReason(signal)) await backHome().catch(() => {});
    await cleanup(async () => {
      await h.releaseAll().catch(() => {});
      await h.closeMap().catch(() => {});
      await h.closeGui().catch(() => {});
      await h.clearCursor().catch(() => {});
    }, 5000);
    res.lowest_health = Math.round(lowest * 100);
    if (leastHealth < 1 && !res.killed) res.its_lowest_health = Math.round(leastHealth * 100);
    res.seconds = Math.round((now() - t0) / 1000);
  }
}
