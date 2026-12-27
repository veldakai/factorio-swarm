// Routine gather (rung 2, plain code, no model): collect N of one resource by hand, or mine N rocks, ash trees or plants of Gleba. It finds the
// nearest tiles, trees or rocks on screen, walks into reach, holds the mouse on a tile until it is mined out or enough is gained, and moves on.
// When nothing is on screen it looks at the map for a charted patch (ores) or a group (trees, rocks), or walks on and looks again.
// Expected situations come back as {ok: false, reason, gathered}; keys and buttons are released on every exit, and an
// error from a sense or a primitive (a dead character, a lost bridge) also ends as a clean result, never a throw.
import { addLosses, type Losses, type Player } from '../player.ts';
import type { Looks } from '../looks.ts';
import { GROWN, type Box, type Entity, type Pos } from '../senses.ts';
import { loadGameData, type GameData } from '../gamedata.ts';
import { Cancelled, STOP_WORDS, runningSignal, stopReason, type StopReason } from '../cancel.ts';

export const GATHER = { name: 'gather', version: 9 } as const;
/** A source farther than this from where the call began is not walked to: its place and the time of the way are said instead. */
export const FAR_TILES = 100;
const WALK_SECONDS_PER_TILE = 0.13;
export const GATHER_RESOURCES = ['iron-ore', 'copper-ore', 'coal', 'stone', 'calcite', 'wood', 'rock', 'ash-tree', 'yumako-tree', 'jellystem'] as const;
export type GatherResource = (typeof GATHER_RESOURCES)[number];
/** What stands singly instead of lying in a patch. Which entities these are comes from the running game: by an item they give, or by a word of their name. */
type Loose = { type: 'tree' | 'simple-entity' | 'plant'; gives?: string; word?: string; /** How a text names several. */ many: string; /** `count` is the number of them, not of items. */ pieces: boolean };
const LOOSE: { [K in GatherResource]?: Loose } = {
  wood: { type: 'tree', gives: 'wood', many: 'trees', pieces: false },
  'ash-tree': { type: 'tree', gives: 'carbon', many: 'ash trees', pieces: true },
  rock: { type: 'simple-entity', word: 'rock', many: 'rocks', pieces: true },
  // By the fruit: pentapod egg rafts are spawners, never of type plant.
  'yumako-tree': { type: 'plant', gives: 'yumako', many: 'yumako trees', pieces: true },
  jellystem: { type: 'plant', gives: 'jellynut', many: 'jellystems', pieces: true },
};
/** One kind of tree or rock as the game's own prototypes have it. here: it grows on this planet. */
export type Kind = { name: string; time: number; gives: string[]; here: boolean };
/** The trees or rocks of the running game: name, mining time, items given, and whether this planet's map generation places them (what Factoriopedia shows). */
export const KINDS = `local P = game.get_player(A.player) local s = P.surface
local controls, placed = {}, {}
if s.planet then
  local g = s.map_gen_settings
  controls = g.autoplace_controls or {}
  placed = g.autoplace_settings and g.autoplace_settings.entity and g.autoplace_settings.entity.settings or {}
end
local o = {}
for name, proto in pairs(prototypes.get_entity_filtered{{filter = 'type', type = A.type}}) do
  local m = proto.mineable_properties
  local burns = false -- mined, it leaves a fire that spreads and kills whoever stands there (the flaming ash tree)
  for _, left in pairs(proto.remains_when_mined or {}) do burns = burns or left.type == 'fire' end
  if m.minable and m.products and not burns then
    local gives, fits = {}, A.word ~= nil and ('-' .. name .. '-'):find('-' .. A.word .. '-', 1, true) ~= nil
    for _, p in ipairs(m.products) do gives[#gives + 1] = p.name if p.name == A.gives then fits = true end end
    if fits then
      local a = proto.autoplace_specification
      o[#o + 1] = {name = name, time = m.mining_time, gives = gives, here = placed[name] ~= nil or (a ~= nil and a.control ~= nil and controls[a.control] ~= nil)}
    end
  end
end
return helpers.table_to_json{surface = s.planet and s.planet.name or s.name, kinds = o}`;

/** What the routine uses: the motor primitives and senses of the Player, and the looks that answer and remember. */
export type GatherHands = Pick<Player, 'self' | 'walkTo' | 'mine' | 'nearby' | 'releaseAll' | 'call'> & {
  looks: Pick<Looks, 'around' | 'map' | 'inventory' | 'changed'>;
};
export type GatherOptions = {
  resource: GatherResource;
  count: number;
  maxSeconds: number;
  /** Clock in ms; tests pass their own. */
  now?: () => number;
  /** Resource mining times; the rig's data dump when not given. */
  data?: MiningData;
  /** Aborted (rig/src/cancel.ts): the call ends within a moment as ok with what was gathered so far and interrupted: the reason. Default: the signal of the call it runs in. */
  signal?: AbortSignal;
  /** Why a source at `to` is left out for a body at `from` (a known nest or worm, the area of a demolisher); undefined: it may be taken. */
  avoid?: (to: Pos, from: Pos) => string | undefined;
  /** What is kept off, in words. Default: the nests. */
  keepsOff?: string;
};
/** The nearest source was too far to walk to unasked. */
export type FarSource = { position: Pos; distance: number; seconds: number };
type Summary = { resource: string; gathered: number; /** Rocks, ash trees and plants: the items they gave, by name. */ gained?: Record<string, number>; /** Not all were gathered: plants on screen left standing because they are not fully grown (they give little or nothing), the most grown first, at most 5. */ not_grown?: { x: number; y: number; grown: number }[]; seconds: number; tiles: number; routine: string; version: number } & Losses;
/** A call that ran out of time with part of the amount: `missing` is what is still to gather, `next` says how to go on. */
type Partial = { missing: number; next: string; interrupted?: StopReason };
export type GatherResult = ({ ok: true } & Summary & Partial) | ({ ok: true } & Summary) | ({ ok: false; reason: string; far?: FarSource } & Summary);

const VERIFY_EVERY_MS = 20000; // inventory look at this interval, besides the start and the end
const MAP_SIDES = [400, 200, 100]; // map areas tried when nothing is on screen (tiles, the whole side)
const MAX_FAILS_IN_A_ROW = 12; // tiles skipped one after another without any gain
const MAX_RELOCATIONS = 150;
const MAX_TREE_GROUPS = 4; // groups of trees taken from the map in one call
const MAX_PIECE_GROUPS = 60; // the same where every rock or tree counts: they stand far apart, the time limit ends it
/** Walking to and hovering one rock or ash tree among others, on top of its mining time. */
const PIECE_SECONDS = 2;
/** The reason when wood was asked for and no tree was ever on screen. Trees are not on the map, so no direction is known. */
export const NO_TREES = 'no trees in view: none on screen or around where you stood. walk_to a place 100 tiles or more away and call gather again, or take_from a chest that holds wood or poles';
/** The same for rocks and ash trees. */
const noneInView = (l: Loose) => (l.pieces ? `no ${l.many} in view: none on screen, on the map or around where you stood. walk_to a place 100 tiles or more away and call gather again` : NO_TREES);
/** Slack on top of the mining time the amount needs (looking, stepping, a missed tile). Walking to the patch is added as it happens. */
export const MARGIN_SECONDS = 15;
/** The upper limit of one call, and the default when the caller gives none. */
export const MAX_CALL_SECONDS = 180;
const MINE_MS = 45000; // one hold on one tile
/** A character that cannot craft or has no body is a dead or absent player. */
const NO_BODY = /no manual crafter|no character|character is nil|nil value/i;
/** The character's hand mining speed in game 2.1.25 (data.raw.character.character.mining_speed). The reduced data dump in rig/src/gamedata.ts does not carry it, so it is a constant until the dump does. */
export const HAND_MINING_SPEED = 0.5;
/** Seconds per wood: a tree takes 0.5 s of mining time (2.1.25, data.raw.tree, not in the reduced dump) at the hand speed and gives 4 wood. */
export const SECONDS_PER_WOOD = 0.5 / HAND_MINING_SPEED / 4;
type MiningData = { resources: Record<string, Pick<GameData['resources'][string], 'time'>> };
let dumped: MiningData | undefined | null; // the rig's data dump, read once; null when it cannot be read
/** Game seconds one item takes by hand: the resource's mining time from the data dump over the hand speed (iron ore: 1 / 0.5 = 2 s); walking comes on top. */
export function secondsPerItem(resource: string, data?: MiningData): number {
  if (resource === 'wood') return SECONDS_PER_WOOD;
  if (!data && dumped === undefined) { try { dumped = loadGameData(); } catch { dumped = null; } }
  const time = (data ?? dumped)?.resources[resource]?.time ?? 1; // 1 s is the mining time of the basic ores
  return time / HAND_MINING_SPEED;
}
/** After "no trees in view", another call for wood within this many game ticks (120 s) and this many tiles fails at once. */
export const NO_TREES_TICKS = 7200;
export const NO_TREES_TILES = 30;
const lastNone = new Map<string, { tick: number; position: Pos }>(); // by resource; lives in the process: a restarted run searches again
/** Forgets the last "no trees" failure (tests). */
export function forgetNoTrees(): void { lastNone.clear(); }
/** Why there is nothing to gather on this planet, and what to do instead. */
const noneGrow = (resource: string, planet: string): string => (resource === 'wood'
  ? `no wood on ${planet}: no tree that gives wood grows here. ${planet === 'vulcanus' ? 'The trees here are ash trees: gather ash-tree gives carbon (2 each). ' : ''}Bring wood or poles from another planet`
  : `no ${LOOSE[resource as GatherResource]!.many} on ${planet}${resource === 'ash-tree' ? ': they grow on vulcanus' : LOOSE[resource as GatherResource]!.type === 'plant' ? ': they grow on gleba' : ''}`);
const key = (p: Pos) => `${Math.round(p.x * 100)},${Math.round(p.y * 100)}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const clampTo = (p: Pos, b: Box): Pos => ({ x: Math.max(b.left_top.x, Math.min(b.right_bottom.x, p.x)), y: Math.max(b.left_top.y, Math.min(b.right_bottom.y, p.y)) });

export async function gather(h: GatherHands, o: GatherOptions): Promise<GatherResult> {
  const now = o.now ?? Date.now;
  const t0 = now();
  // The time cap follows the amount: mining time at hand speed plus a margin, plus the time spent walking so far; never past maxSeconds.
  const hardEnd = t0 + Math.min(o.maxSeconds, MAX_CALL_SECONDS) * 1000;
  let walkedMs = 0;
  const loose = LOOSE[o.resource];
  const pieces = loose?.pieces ?? false;
  let kinds: Kind[] = []; // the trees or rocks of the game that count
  let items: string[] = [o.resource]; // what lands in the inventory
  /** Seconds one takes by hand: the fastest kind, or the slowest. */
  const each = (pick: (...n: number[]) => number) => (pieces ? pick(...kinds.map((k) => k.time)) / HAND_MINING_SPEED : secondsPerItem(o.resource, o.data));
  const left = () => Math.min(hardEnd, t0 + (o.count * (each(Math.max) + (pieces ? PIECE_SECONDS : 0)) + MARGIN_SECONDS) * 1000 + walkedMs) - now();
  const gained: Record<string, number> = {}; // rocks and ash trees: the items so far
  let known = 0; // gained so far, from what each mine call reported
  let base: Record<string, number> = {}; // what the inventory held of the items at the start
  const used = new Set<string>();
  const skip = new Set<string>(); // tiles that could not be selected, reached or mined
  const losses: Losses = {}; // what hand mining took beside its target, or may have
  const young = new Map<string, { x: number; y: number; grown: number }>(); // plants on screen that are not fully grown: never mined
  let youngOnMap = 0; // the same on the charted land the map showed, on screen or not
  const ripest = () => [...young.values()].sort((a, b) => b.grown - a.grown).slice(0, 5);
  const onlyYoung = (): string => {
    const [y] = ripest();
    return `no ${known ? 'more ' : ''}grown ${o.resource} near here: ${Math.max(young.size, youngOnMap)} seen, none fully grown${y ? ` (the most grown ${y.grown} percent, at ${Math.round(y.x)}, ${Math.round(y.y)})` : ''}. They are left to grow: gather again later, or walk_to other ones`;
  };
  const summary = () => ({ ...losses, ...(young.size && known < o.count ? { not_grown: ripest() } : {}), resource: o.resource, gathered: known, ...(pieces ? { gained } : {}), seconds: Math.round((now() - t0) / 100) / 10, tiles: used.size, routine: GATHER.name, version: GATHER.version });
  const fail = (reason: string): GatherResult => ({ ok: false, reason, ...summary(), ...(far ? { far } : {}) });
  let far: FarSource | undefined;
  let missed: string | undefined; // the last source that was tried and could not be mined
  let left_out: string | undefined; // why the last source near a nest was left out
  const safe = (p: Pos, from: Pos) => {
    const why = o.avoid?.(p, from);
    if (why) left_out = `${o.resource} at ${Math.round(p.x)}, ${Math.round(p.y)} is left out: ${why}`;
    return !why;
  };
  if (!(GATHER_RESOURCES as readonly string[]).includes(o.resource)) return fail(`unknown resource "${o.resource}"`);
  if (!Number.isInteger(o.count) || o.count < 1) return fail('count must be a whole number of at least 1');
  if (!(o.maxSeconds > 0)) return fail('maxSeconds must be positive');
  if (loose) {
    try {
      const A = JSON.stringify({ player: (await h.self()).name, type: loose.type, gives: loose.gives, word: loose.word });
      const r = await h.call({ op: 'lua', code: `local A = helpers.json_to_table([==[${A}]==])\n${KINDS}` });
      const seen = JSON.parse(r.result) as { surface: string; kinds: Kind[] };
      kinds = Array.isArray(seen.kinds) ? seen.kinds : []; // an empty Lua table arrives as {}
      if (!kinds.some((k) => k.here)) return fail(noneGrow(o.resource, seen.surface));
      // Of rocks and ash trees only what grows here: else a bag without room for the coal of another planet's rocks counts as full.
      if (pieces) { kinds = kinds.filter((k) => k.here); items = [...new Set(kinds.flatMap((k) => k.gives))]; }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return NO_BODY.test(msg) ? fail('no character') : fail(`could not read which ${loose.many} there are: ${msg}`);
    }
  }
  // A count that cannot be mined by hand in the time asked is refused before anything is done.
  const least = each(Math.min);
  const fits = Math.floor(o.maxSeconds / least);
  if (o.count > fits) return fail(`${o.count} ${o.resource} cannot be gathered in ${o.maxSeconds} s by hand (about ${least} s each before walking): at most ${fits} fit; ask for ${fits} or less, or give more max_seconds`);
  const none = lastNone.get(o.resource);
  if (loose && none) {
    try {
      const me = await h.self();
      if (typeof me.tick === 'number' && me.tick - none.tick >= 0 && me.tick - none.tick < NO_TREES_TICKS && dist(me.position, none.position) < NO_TREES_TILES) return fail(noneInView(loose));
    } catch { /* the run below reads the body again and fails cleanly */ }
  }

  const signal = o.signal ?? runningSignal();
  /** How many of each of the items the inventory holds more than at the start. */
  let unread = ''; // why the last look at the inventory failed
  const count = async (): Promise<Record<string, number> | null> => {
    const inv = await h.looks.inventory({ refresh: true });
    if (!inv.ok) unread = inv.reason;
    return inv.ok ? Object.fromEntries(items.map((n) => [n, inv.value.filter((i) => i.name === n).reduce((a, i) => a + i.count, 0) - (base[n] ?? 0)])) : null;
  };
  // The screen as the last look saw it: half extents of the viewport, used to keep to what is visible.
  let half = { w: 10, h: 6 };
  const look = async () => {
    const a = await h.looks.around({ refresh: true });
    if (!a.ok) return a;
    half = { w: (a.value.rect.right_bottom.x - a.value.rect.left_top.x) / 2, h: (a.value.rect.right_bottom.y - a.value.rect.left_top.y) / 2 };
    return a;
  };
  /** The tiles or trees on screen, nearest first, without those already given up on. */
  const onScreen = async (): Promise<Entity[]> => {
    const me = (await h.self()).position;
    const list = await h.nearby(Math.max(half.w, half.h), loose ? { names: kinds.map((k) => k.name), limit: loose.type === 'plant' ? 300 : 80 } : { names: [o.resource], resources: true, limit: 80 });
    const isYoung = (e: Entity) => e.grown !== undefined && e.grown < 100;
    for (const e of list) if (!isYoung(e)) young.delete(key(e.position)); else if (Math.abs(e.position.x - me.x) <= half.w && Math.abs(e.position.y - me.y) <= half.h) young.set(key(e.position), { x: e.position.x, y: e.position.y, grown: e.grown! });
    return list.filter((e) => e.minable && !isYoung(e) && !skip.has(key(e.position)) && Math.abs(e.position.x - me.x) <= half.w - 0.5 && Math.abs(e.position.y - me.y) <= half.h - 0.5 && safe(e.position, me));
  };
  /** A source too far from where the call began: nothing is walked, the reason says where it is. */
  const tooFar = async (p: Pos): Promise<string | null> => {
    if (dist(start, p) <= FAR_TILES) return null;
    const me = (await h.self()).position, d = Math.round(dist(me, p));
    far = { position: { x: Math.round(p.x), y: Math.round(p.y) }, distance: d, seconds: Math.round(d * WALK_SECONDS_PER_TILE) };
    return `${known ? 'stopped' : 'not started'}: the nearest ${o.resource}${left_out ? ` clear of ${o.keepsOff ?? 'the nests'}` : ''} is ${d} tiles away at ${far.position.x}, ${far.position.y}, about ${far.seconds} s of walking. If it is worth that, walk_to there, then call gather again`;
  };

  /** Whether the main inventory could take one more of each item, slot by slot as the inventory screen shows it: asking the game (can_insert) about a fruit throws the client out (docs/bridge.md). The slot of the stack in the hand looks empty and is not free. */
  const canTake = async (): Promise<boolean> => {
    const me = await h.self();
    const A = JSON.stringify({ player: me.name, items });
    const r = await h.call({ op: 'lua', code: `local A = helpers.json_to_table([==[${A}]==])
      local P = game.get_player(A.player) local inv = P.get_main_inventory()
      local hand, ok = P.hand_location, inv ~= nil
      for _, n in ipairs(A.items) do
        local room, stack = false, prototypes.item[n].stack_size
        for i = 1, inv and #inv or 0 do
          local st, f = inv[i], inv.get_filter(i)
          if st.valid_for_read then room = st.name == n and st.quality.name == 'normal' and st.count < stack
          else room = not (hand and hand.inventory == inv.index and hand.slot == i) and (not f or (f.name or f) == n) end
          if room then break end
        end
        ok = ok and room
      end
      return helpers.table_to_json{ok = ok}` });
    return JSON.parse(r.result).ok === true;
  };
  const blockers = new Set<string>();
  const blockedReason = (): string => {
    const names = [...blockers];
    if (names.includes('character')) return 'another player is standing on the tile';
    return names.length ? `tile blocked by ${names.join(', ')}` : 'nothing left to mine in view';
  }; // what stood on tiles the cursor could not reach: a building, another player

  let leg = 0;
  let blocked = 0; // walks in a row that found no way
  let searched = 0; // corners of the tree search visited
  let start: Pos = { x: 0, y: 0 };
  let goal: Pos | null = null; // where the last look at the map sent us; kept until reached or the way is blocked
  const mapped: Pos[] = []; // groups of trees or rocks the map sent us to
  let mapDone = false; // the map shows no further group
  /** Opens the map, where trees show as green dots and rocks as brown ones, and picks a near group on the charted land that was not visited yet. */
  const looseOnMap = async (): Promise<Pos | null> => {
    if (mapDone || mapped.length >= (pieces ? MAX_PIECE_GROUPS : MAX_TREE_GROUPS)) return null;
    try {
      const me = (await h.self()).position;
      const side = MAP_SIDES[0] / 2;
      await h.looks.map({ left_top: { x: me.x - side, y: me.y - side }, right_bottom: { x: me.x + side, y: me.y + side } }, { refresh: true }); // the visible gesture
      const A = JSON.stringify({ player: (await h.self()).name, x: me.x, y: me.y, r: side, names: kinds.map((k) => k.name) });
      const r = await h.call({ op: 'lua', code: `local A = helpers.json_to_table([==[${A}]==])${GROWN}
        local P = game.get_player(A.player) local s, f, o = P.surface, P.force, {}
        for cx = math.floor((A.x - A.r) / 32), math.floor((A.x + A.r) / 32) do for cy = math.floor((A.y - A.r) / 32), math.floor((A.y + A.r) / 32) do
          if f.is_chunk_charted(s, {cx, cy}) then
            local n, best, bd, young = 0, nil, nil, 0
            for _, e in ipairs(s.find_entities_filtered{area = {{cx * 32, cy * 32}, {cx * 32 + 32, cy * 32 + 32}}, name = A.names}) do
              if (grown(e) or 100) < 100 then young = young + 1 else
                local d = (e.position.x - A.x) ^ 2 + (e.position.y - A.y) ^ 2
                n = n + 1 if not bd or d < bd then best, bd = e.position, d end
              end
            end
            if best or young > 0 then o[#o + 1] = {n = n, x = best and best.x, y = best and best.y, young = young} end
          end
        end end
        return #o > 0 and helpers.table_to_json(o) or '[]'` });
      const chunks = JSON.parse(r.result) as { n: number; x: number; y: number; young?: number }[];
      youngOnMap = chunks.reduce((a, c) => a + (c.young ?? 0), 0);
      const groups = chunks.filter((g) => g.n > 0 && !mapped.some((p) => dist(p, g) < (pieces ? 6 : 24)) && dist(me, g) > 3 && safe(g, me));
      // A group too small for the count costs a detour; one too far comes after all that are not.
      const best = groups.map((g) => ({ g, cost: dist(me, g) + (g.n * (pieces ? 1 : 4) < o.count - known ? 40 : 0) + (dist(start, g) > FAR_TILES ? 1e6 : 0) })).sort((a, b) => a.cost - b.cost)[0]?.g;
      if (!best) { mapDone = true; return null; }
      const p = { x: best.x, y: best.y };
      mapped.push(p);
      return p;
    } catch { mapDone = true; return null; } // the sweep on foot is still there
  };
  const near = pieces ? 4 : 3; // a tree or rock this near counts as reached; a huge rock is 3 tiles wide
  /** Nothing on screen: walk to where more is. Returns a reason when there is nowhere to go. */
  const relocate = async (): Promise<string | null> => {
    const here = (await h.self()).position;
    if (loose && goal && (dist(here, goal) <= near || blocked >= 3)) goal = null;
    if (loose && !goal) goal = await looseOnMap();
    if (loose && !goal && mapDone && left_out && used.size === 0) return noneInView(loose); // all the map shows are left out: no search on foot
    if (loose && !goal && mapDone && (young.size || youngOnMap)) return onlyYoung(); // no search on foot either: they stand here, and ripen
    if (loose && used.size === 0 && searched >= 4 && !mapped.some((p) => p === goal)) return noneInView(loose); // a whole ring of corners seen, not one
    if (loose && pieces && !goal && mapDone && used.size > 0) return `no more ${loose.many} on the map near here`;
    if (++leg > MAX_RELOCATIONS) return used.size > 0 && loose ? `no more ${loose.many} found` : 'gave up looking for more';
    const me = (await h.self()).position;
    const a = await look();
    if (!a.ok) return a.reason;
    const open = <T extends { resource: string; box: Box }>(list: T[]) => list.filter((p) => p.resource === o.resource && safe(clampTo(me, p.box), me));
    let patches = loose ? [] : open(a.value.resources);
    // Ore in view but every tile of it already given up on: nothing here can be mined.
    if (patches.some((p) => p.box.left_top.x >= a.value.rect.left_top.x && p.box.right_bottom.x <= a.value.rect.right_bottom.x
      && p.box.left_top.y >= a.value.rect.left_top.y && p.box.right_bottom.y <= a.value.rect.right_bottom.y)) return blockedReason();
    if (goal && ((!loose && patches.length) || dist(me, goal) <= (loose ? near : 8) || blocked >= 3)) goal = null;
    if (!loose && !patches.length && !goal) {
      for (const side of MAP_SIDES) {
        const area = { left_top: { x: me.x - side / 2, y: me.y - side / 2 }, right_bottom: { x: me.x + side / 2, y: me.y + side / 2 } };
        const m = await h.looks.map(area, { refresh: true });
        if (!m.ok) continue; // too big for the map window: try a smaller area
        patches = open(m.value.patches);
        break;
      }
      if (!patches.length) return used.size > 0 ? 'patch exhausted' : `no ${o.resource} charted near here`;
    }
    let target: Pos = me;
    if (loose) {
      // None on the charted map (or the map did not help): sweep square rings around where the routine started, about one screen height apart, so
      // that the strips seen along the way nearly touch. Each ring is four corners.
      if (!goal) {
        const ring = Math.floor(searched / 4) + 1, s = ring * Math.max(10, half.h * 2 + 4);
        const [cx, cy] = [[1, -1], [1, 1], [-1, 1], [-1, -1]][searched++ % 4];
        goal = { x: start.x + cx * s, y: start.y + cy * s };
        if (dist(start, goal) > FAR_TILES) return used.size > 0 ? `no more ${loose.many} within ${FAR_TILES} tiles` : noneInView(loose);
        if (!safe(goal, me)) { goal = null; return null; }
      }
      const why = mapped.some((p) => p === goal) ? await tooFar(goal) : null;
      if (why) return why;
      target = goal;
    } else {
      // Where a patch is walked to: its near edge, or its middle once there (a corner of its box often has no ore; the walk ends up to 2 tiles short). The middle may lie beside a nest though the edge does not.
      const edge = goal ? null : patches.map((p) => { const c = clampTo(me, p.box), d = dist(me, c); return { d, to: d > 3 ? c : p.centroid }; })
        .filter((p) => safe(p.to, me)).sort((x, y) => x.d - y.d)[0];
      if (!goal && !edge) return used.size > 0 ? 'patch exhausted' : `no ${o.resource} charted near here`;
      target = goal = edge ? edge.to : goal!;
      const why = await tooFar(target);
      if (why) return why;
    }
    // Walk in legs of at most 60 tiles so the clock and the surroundings are re-read on the way; with nests to keep off, the
    // whole way at once, so that the walk plans round them. After a walk that found no way (water, cliffs), the next leg turns away from the straight line,
    // alternating sides, a little more each time.
    const d = dist(me, target);
    const turn = blocked === 0 ? 0 : (blocked % 2 ? 1 : -1) * Math.ceil(blocked / 2) * 0.7;
    const heading = Math.atan2(target.y - me.y, target.x - me.x) + turn;
    const len = Math.min(d, loose && !mapped.some((p) => p === goal) ? Math.max(8, half.w * 0.8) : o.avoid && !blocked ? d : 60); // a blind search looks again after about one screen
    target = { x: me.x + len * Math.cos(heading), y: me.y + len * Math.sin(heading) };
    // A turned or shortened leg ends elsewhere than the source: that place is checked as well, and the next leg turns another way.
    if (!safe(target, me)) {
      if (++blocked < 6) return null;
      return used.size > 0 ? 'patch exhausted' : `no ${o.resource} charted near here`;
    }
    const walkStart = now();
    const w = await h.walkTo(target, pieces ? 3 : 2, Math.max(1000, Math.min(left(), 40000)));
    walkedMs += now() - walkStart;
    if (!w.ok && w.reason === 'not in game view') return w.reason;
    blocked = w.ok ? 0 : blocked + 1;
    return null; // a failed walk is not fatal: the next look decides
  };

  /** The loop. Returns null when the count is reached, else the reason it stopped. */
  const run = async (): Promise<string | null> => {
    // A window or the map in the way: the look at the screen closes it (what a person does first).
    const first = await look();
    if (!first.ok) return first.reason;
    if ((await h.self()).opened !== 'none') return 'a window is open and would not close';
    const b = await count();
    if (b === null) return `could not read the inventory: ${unread}`;
    base = b;
    if (!(await canTake())) return 'inventory full';
    start = (await h.self()).position;
    let lastCheck = now();
    let fails = 0;
    while (known < o.count) {
      if (left() <= 0) return 'timeout';
      if (signal?.aborted) return 'interrupted';
      let tiles = await onScreen();
      if (!tiles.length) {
        await look(); // the visible gesture: look at the screen (refreshes the viewport extent)
        tiles = await onScreen();
      }
      if (!tiles.length) {
        const why = await relocate();
        if (why) return why;
        continue;
      }
      const t = tiles[0];
      const hold = Math.max(1000, Math.min(left(), pieces ? (each(Math.max) + 8) * 1000 : MINE_MS));
      // A rock or ash tree is held until it is gone: crafted items that come in meanwhile do not end the hold.
      // Plants stand close and cover one another: a grown one of the same name under the cursor is as good.
      const r = loose?.type === 'plant' ? await h.mine({ name: t.name, position: t.position }, hold, Infinity, { alike: true }) : await h.mine({ name: t.name, position: t.position }, hold, pieces ? Infinity : o.count - known);
      addLosses(losses, r);
      const came = Object.entries((r as { gained?: Record<string, number> }).gained ?? {}).filter(([n]) => !pieces || items.includes(n));
      const got = pieces ? (r.ok && came.length ? 1 : 0) : came.reduce((a, [, n]) => a + n, 0);
      if (pieces) for (const [n, c] of got ? came : []) gained[n] = (gained[n] ?? 0) + c;
      if (pieces && r.ok && !got) skip.add(key(t.position)); // gone, but not into this inventory
      if (got > 0) { known += got; used.add(key((r as { instead?: Pos }).instead ?? t.position)); fails = 0; }
      if (signal?.aborted) return known >= o.count ? null : 'interrupted';
      if (!r.ok && got === 0) {
        if (r.reason === 'no character') return r.reason;
        const sel = (r as { selected?: { name: string; type: string } | null }).selected;
        if (r.reason === 'not selectable' && sel && !['resource', 'tree', 'plant', 'simple-entity'].includes(sel.type)) blockers.add(sel.type === 'character' ? 'character' : sel.name);
        else if (!(await canTake())) return 'inventory full';
        skip.add(key(t.position));
        missed = `${o.resource} at ${Math.round(t.position.x)}, ${Math.round(t.position.y)} could not be mined: ${r.reason}`;
        if (++fails >= MAX_FAILS_IN_A_ROW) return blockers.size ? blockedReason() : `mining keeps failing: ${r.reason}`;
      }
      if (now() - lastCheck >= VERIFY_EVERY_MS) {
        lastCheck = now();
        const c = pieces ? null : await count();
        if (c !== null) known = c[o.resource]!;
      }
    }
    return null;
  };

  let reason: string | null;
  try {
    reason = await run();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    reason = e instanceof Cancelled ? 'interrupted' : NO_BODY.test(msg) ? 'no character' : `error: ${msg}`;
  }
  try {
    await h.releaseAll();
  } catch (e) {
    reason = `could not release the keys: ${e instanceof Error ? e.message : String(e)}`;
  }
  // Something was seen and tried in vain: that is the reason, never "none in view", which would send the agent away and refuse a repeat.
  if (loose && missed && reason !== null && used.size === 0 && (reason === noneInView(loose) || reason === onlyYoung() || /^(timeout|gave up looking for more|nothing left to mine in view)$/.test(reason))) reason = `no ${o.resource} mined: ${missed}. Call gather again`;
  else if (loose && reason !== null && used.size === 0 && /^(timeout|gave up looking for more|nothing left to mine in view)$/.test(reason)) reason = noneInView(loose);
  // A source that was tried is named: then neither an empty screen nor what was left out is the reason.
  const nothing = used.size === 0 && reason !== null && /^(no (?!character)|patch exhausted|gave up|nothing left|timeout)/.test(reason);
  if (missed && left_out && nothing) reason = `no ${o.resource} mined: ${missed}. walk_to it and call gather again`;
  // Sources near nests or demolishers were all there was: that is the reason, not an empty screen or map.
  else if (left_out && !far && used.size === 0 && reason !== null && /^(no |patch exhausted|gave up|nothing left|timeout)/.test(reason) && reason !== 'no character') reason = `no ${o.resource} to gather safely near here: ${left_out}. walk_to ${o.resource} farther from ${o.keepsOff ?? 'the nests'} and call gather again${pieces ? '' : ', or take_from a chest that holds it'}`;
  if (loose && reason === noneInView(loose)) {
    try { const me = await h.self(); if (typeof me.tick === 'number') lastNone.set(o.resource, { tick: me.tick, position: me.position }); } catch { /* no memory of it */ }
  }
  // What counts is what the inventory shows now. A stopped call opens no window any more: it reports what each hold gained.
  const c = signal?.aborted ? null : await count().catch(() => null);
  if (c !== null && !reason?.startsWith('could not read the inventory')) {
    if (!pieces) known = Math.max(0, c[o.resource]!);
    else for (const n of items) { if (c[n]! > 0) gained[n] = c[n]!; else delete gained[n]; }
  }
  for (const k of ['inventory', 'around', 'richness', 'map']) h.looks.changed(k); // not "at": mining ore, wood or stone changes no machine
  if (reason === null && known < o.count) reason = 'inventory shows less than was mined';
  // Stopped: not a failure. Say what is done and what is missing; the next step of the model sees both.
  if (reason === 'interrupted') {
    const missing = Math.max(0, o.count - known), why = stopReason(signal) ?? 'takeover';
    const next = why === 'chat' ? `stopped for a chat line after ${known} of ${o.count} ${o.resource}: answer it, then call gather again for the missing ${missing}`
      : `stopped after ${known} of ${o.count} ${o.resource} (${STOP_WORDS[why]}): call gather again for the missing ${missing}`;
    return { ok: true, ...summary(), missing, interrupted: why, next };
  }
  // Out of time with part of the amount in the inventory is progress, not a failure: say what is missing and how to go on.
  if (reason === 'timeout' && known > 0 && known < o.count) {
    const missing = o.count - known;
    return { ok: true, ...summary(), missing, next: `time ran out with ${known} of ${o.count} ${o.resource}: call gather again for the missing ${missing}` };
  }
  if (reason === 'timeout' && known === 0) reason = 'timeout: nothing was mined (no path to ore, or none reachable in time)';
  return reason === null ? { ok: true, ...summary() } : fail(reason);
}
