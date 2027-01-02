// Player: motor primitives for one agent's own game client. Acts only through real input
// (keys, text, mouse via the bridge) and verifies every effect through senses. Expected game
// situations (stuck, out of reach, nothing there) come back as {ok: false, reason}; only broken
// plumbing (bridge gone, Lua error) throws.
import { Bridge, READ_ONLY, type Step } from './bridge.ts';
import { Cancelled, CLEANUP_MS, cleanup, givenUp, inCleanup, inputStop, type StopReason } from './cancel.ts';
import { MAGAZINES, betterAmmo } from './routines/arm.ts';
import * as senses from './senses.ts';
import { describeRing, findSafeWay, KEEP, openings, readBlock, readRing, searchArea, type Way } from './wayfind.ts';
import { knownTo, readThreats, seenSoFar } from './threats.ts';
import { BODY_PLAN_TILES, BODY_TILES, demolisherAreas, inAreas, readDemolishers, type Areas } from './demolishers.ts';
import { leave, readVehicle, restingPlace, type Vehicle } from './drive.ts';
import { noteWorms, offWay } from './refuge.ts';
import { AXIS_SHARE, covered, followed, keptLegs, planRoute, routeArea, SHORT_TILES, SPAWNER_TILES, strays, withKeep, type Danger, type Route, SEEN_TILES, WARY_TILES } from './safe-route.ts';
import type { Pos, SelfState, Entity } from './senses.ts';
import { bounds, boxesNear, gapTo, hits, type SolidBox } from './boxes.ts';
import { KEYS, MOUSE, type Control } from './keys.ts';
import { SHOWN_NAMES, WORDS_LUA } from './shown-names.ts';
import * as machines from './machines.ts';
import { chestFeeds, chestNote, chestRefusal, mayGoIn } from './feed-chest.ts';
import { blueprintBin, bodySlots, readTree, coveringWindows, entitySlot, newPlatformButton, characterSlot, noteDrift, lastTreeError, windows, centre, onGui, DISAGREE, type Rect, isMenu } from './layout.ts';
import { loadGameData } from './gamedata.ts';
import { shortfall, missingText, missingFix, partialText, scrapOn, gridIndexes, queueNames, wrongGain, fiveGain, madeOf, queuedOf } from './craft-why.ts';
import { queuedNote, queuedReport, wanted } from './craft-queue.ts';
import { aboutRange, FEW_SINGLES, clickPlan, firstBatch, planGive, planTransfer, waitsForAll, type ClickPlan, type Give, type Slot, type Way as TransferWay } from './transfer-plan.ts';
import { fullText, isModule, moduleRefusal, moduleRoom, readModuleFit, type ModuleFit } from './module-slots.ts';
import { DIR_NUM, DIRS, dirOf, facingName, pressesFor, turnTo, turnsFor, type Facing, canPlace, guardedPlaces, NOT_CHARTED, notPlaced, REPLACEABLE, upgradeHint, type Dir } from './build.ts';

/** How often an input call may read whether the player is alive (ms). */
const LIFE_EVERY_MS = 1000;
/** How long a target the map showed no way to is not searched for again. */
const UNREACHABLE_MS = 60_000;
type Unreachable = { at: number; from: Pos; gap: number; points: Pos[]; why: string };
const ATTACK_TILES = 45; // a walk that ends this near a nest or worm goes to attack it
const FOES_MS = 10_000; // one read of the nests serves the retries of a walk_to
const DETOUR_MARGIN_MS = 2000; // left over in the caller's time when a walk goes round a nest
const CLOSE_TILES = 0.5; // how near a way point of a walk along its line is arrived at
const MAX_SKIPPED = 2; // leg points in a row that a walk may leave out when it cannot reach them
/** The longest an input call waits for the life read; a hung read lets the input through and the next call asks again. */
const LIFE_READ_MS = 2000;
/** The one sentence every primitive fails with while the player is dead. Its first words are what callers and tools test for. */
export const DEAD_PREFIX = 'you are dead';
export function deadReason(l: Pick<senses.Life, 'respawnTicks'>): string {
  return l.respawnTicks === null ? `${DEAD_PREFIX}: waiting to respawn` : `${DEAD_PREFIX}: respawning in ${Math.ceil(l.respawnTicks / 60)} s`;
}

export { clickPlan, type ClickPlan };
export type Result<T = {}> = ({ ok: true } & T) | { ok: false; reason: string; [k: string]: unknown };
export type View = { position: Pos; /** Where the body is. */ surface?: string; zoom: number; render_mode: string; density: number; /** As in SelfState. */ aboard?: boolean; /** Sits in a vehicle. */ driving?: true };

const DEMOLISHER = 'demolisher';
/** Bodies are looked for this often on a walk, and it is planned anew at most this many times. */
const SHY_MS = 1000, MAX_SHY = 6;
const TILE_PX = 32; // pixels per tile at zoom 1 and density 1
/** How far (tiles) the world point under the mouse may be from the one meant for the game's selection to speak for it. */
const AIM_OFF = 0.35;
/** Entity types a belt item turns or replaces when clicked on them. */
const BELT_TYPES = ['transport-belt', 'underground-belt', 'splitter'];

/** A thing that went by hand-mining although another was asked for. */
export type Mined = { name: string; x: number; y: number };
/** also_mined: our own mining took it. maybe_mined: gone while we mined, with no sign that it was us. */
export type Losses = { also_mined?: Mined[]; maybe_mined?: Mined[] };
/** Adds what one mining call lost to a routine's result. */
export function addLosses(into: Losses, r: object): void {
  for (const k of ['also_mined', 'maybe_mined'] as const) {
    const list = (r as Losses)[k];
    if (list?.length) into[k] = [...(into[k] ?? []), ...list];
  }
}
/** The plants of Gleba that are picked by hand, and the item each gives (2.1.28, space-age plants.lua). */
export const PLANT_FRUIT: Record<string, string> = { 'yumako-tree': 'yumako', jellystem: 'jellynut' };
/** put_in_slot on a locomotive: its window opens in the map view, with no bag beside it. */
const LOCO_NO_SLOT = "a locomotive's window has no bag beside it to put from: use insert_into with its x, y and the fuel item";
/** take_from and pick_from_slot on a locomotive. No tool takes fuel out, so none is named for it. */
const LOCO_KEEPS = 'nothing is taken out of a locomotive: what is in it stays there. To add fuel while it stands: insert_into with its x, y and the fuel item';
// What a player sees of a locomotive before fuelling it: whether it moves, and whether the item in question is a fuel it burns.
const LOCO = `local P = game.get_player(A.player)
local e = P.surface.find_entities_filtered{position = A.position, radius = 1, name = 'locomotive'}[1]
if not e then return 'null' end
local it = prototypes.item[A.item]
local b = e.prototype.burner_prototype
local burns = false
if it and b and it.fuel_value > 0 then for _, c in pairs(it.fuel_categories) do burns = burns or b.fuel_categories[c] == true end end
return helpers.table_to_json{speed = e.train.speed, fuel = burns}`;
export const readFuelling = (b: Bridge, player: string, position: Pos, item: string): Promise<{ speed: number; fuel: boolean } | null> =>
  senses.query(b, LOCO, { player, position, item });
/** How far round the target mine() looks for things that went with it, in tiles. */
const AROUND = 6;
/** How often mine() puts the pointer back on the target before it gives up. */
const PRESSES = 4;
export const TILE_HERE = `local t = game.get_player(A.player).surface.get_tile(A.x, A.y)
return helpers.table_to_json{tile_here = t.name}`;

/** What a tile item left behind: the tile there now and before, and how many items it took. */
export type LaidTile = { name: string; was: string; laid: number; x: number; y: number };

/** Entity types that move on their own: one under the cursor passes by, and one gone from its place is no sign of mining. */
const MOVING = ['character', 'unit', 'spider-unit', 'construction-robot', 'logistic-robot', 'combat-robot', 'car', 'spider-vehicle', 'locomotive', 'cargo-wagon', 'fluid-wagon', 'fish'];
const passes = (s: { type?: string } | null | undefined) => MOVING.includes(s?.type ?? '');
/** What the click is meant for: an entity (the game must have selected it) or a tile to build on. */
type Meant = { entity: { name: string; position: Pos } } | { tile: Pos; belt: boolean };

/** The first mouse step whose x or y is not a finite number (JSON makes null of NaN), in words; undefined when all are fine. */
export function badMouse(req: Step): string | undefined {
  if (req.op === 'seq') {
    const steps = req.steps as Step[];
    for (const [i, s] of steps.entries()) { const bad = badMouse(s); if (bad) return `step ${i} of ${steps.length}: ${bad}`; }
    return undefined;
  }
  if (req.op !== 'mouse_move' && req.op !== 'mouse_wheel') return undefined;
  const k = (['x', 'y'] as const).find((c) => !Number.isFinite(req[c]));
  return k && `${req.op} with ${k} = ${req[k]}`;
}

// What has to be read right before a click: where the screen is centred now and what the game has under the cursor.
export const AIM = `local P = game.get_player(A.player)
local s = P.selected
return helpers.table_to_json{position = P.position, zoom = P.zoom, density = P.display_density_scale, tick = game.tick, scale = P.display_scale,
  moving = P.walking_state.walking, selected = s and {name = s.name, type = s.type, position = s.position} or nil}`;

const VIEW = `local P = game.get_player(A.player)
return helpers.table_to_json{position = P.position, surface = P.physical_surface.name, zoom = P.zoom, driving = P.driving or nil,
  render_mode = P.render_mode == 1 and 'game' or P.render_mode == 2 and 'chart' or 'chart_zoomed_in',
  aboard = (P.physical_surface.platform and P.surface == P.physical_surface) or nil,
  density = P.display_density_scale}`;

// Main inventory by slot: [[index, name, count], ...] (what the character screen shows).
export const MAIN_SIZE = `return tostring(#game.get_player(A.player).get_main_inventory())`;
// Enemies within A.tiles of the player on ground the force sees right now: the red dots on the minimap, which is always on screen.
export const ENEMY_CLOSE = `local P = game.get_player(A.player)
local n, o = 0, P.position
for _, e in ipairs(P.surface.find_entities_filtered{position = o, radius = A.tiles, force = 'enemy', type = {'unit', 'turret', 'unit-spawner', 'spider-unit', 'segmented-unit'}}) do
  if P.force.is_chunk_visible(P.surface, {math.floor(e.position.x / 32), math.floor(e.position.y / 32)}) then n = n + 1 end
end
return helpers.table_to_json{close = n}`;
/** With an enemy this near nobody gets out of a car: neither a walk nor the end of a drive_to. */
export const OUT_TILES = 25;
/** Under this part of its health a car is no shelter any more: a walk gets out of it among enemies too. */
const WRECK_HEALTH = 0.25;
/** So long after a drive_to that failed, and so near to where it did, a walk gets out among enemies: the car cannot drive. This process only: after a restart drive_to fails again first. */
export const FAILED_DRIVE_MS = 120_000;
const FAILED_DRIVE_TILES = 5;
const failedDrives = new WeakMap<object, { at: Pos; when: number }>();
/** drive_to could not drive the car the player sits in, here. */
export const noteFailedDrive = (b: object, at: Pos): void => { failedDrives.set(b, { at, when: Date.now() }); };

export const AMMO_SLOTS = `local c = game.get_player(A.player).character
local inv = c and c.get_inventory(defines.inventory.character_ammo)
local o = {}
if inv then for i = 1, #inv do local s = inv[i] if s.valid_for_read then o[#o+1] = {i, s.name, s.count} end end end
return #o > 0 and helpers.table_to_json(o) or '[]'`;

export const SLOTS = `local inv = game.get_player(A.player).get_main_inventory()
local o = {}
for i = 1, #inv do local s = inv[i] if s.valid_for_read then o[#o+1] = {i, s.name, s.count} end end
return #o > 0 and helpers.table_to_json(o) or '[]'`;

/** The blueprints of the bag with this name (how many, the slot of the first), and whether the window of one with this name is open. */
export const BLUEPRINT_NAMED = `local P = game.get_player(A.player)
local inv, o, out = P.get_main_inventory(), P.opened, {n = 0}
for i = 1, inv and #inv or 0 do local s = inv[i] if s.valid_for_read and s.is_blueprint and s.label == A.label then out.n = out.n + 1 out.slot = out.slot or i end end
out.open = P.opened_gui_type == defines.gui_type.item and o ~= nil and o.is_blueprint == true and o.label == A.label
return helpers.table_to_json(out)`;

// Recipe facts the crafting panel shows: known, enabled (a recipe that is not enabled is not shown), how many can be crafted now
// (the game counts the intermediates it crafts itself), the search label, the categories the hand can craft, the technologies that unlock
// a recipe that is not available, and the recipes the search lists in the recipe's tab (in the order the panel draws them) with
// the tab's position and the position of the tab the search lands on.
export const CRAFTABLE = WORDS_LUA + `local P = game.get_player(A.player)
local F = P.force
local r = F.recipes[A.recipe]
if not r then return '{"known":false}' end
local pr = prototypes.recipe[A.recipe]
local label = words(A.recipe)
local hand = {}
local cats = {}
if P.character then for c in pairs(P.character.prototype.crafting_categories or {}) do hand[c] = true cats[#cats+1] = c end end
local function handok(p) for _, c in ipairs(p.categories) do if hand[c] then return true end end return false end
local o = {known = true, enabled = r.enabled, craftable = P.get_craftable_count(A.recipe), label = label, cats = cats,
  hand = (handok(pr) and not pr.hide_from_player_crafting) and true or false}
if not r.enabled then
  local t = {}
  for n, tp in pairs(prototypes.technology) do
    for _, e in ipairs(tp.effects or {}) do
      if e.type == 'unlock-recipe' and e.recipe == A.recipe and F.technologies[n] then t[#t+1] = {n, F.technologies[n].researched} end
    end
  end
  o.techs = t
  return helpers.table_to_json(o)
end
local groups, match = {}, {}
for n, rc in pairs(F.recipes) do
  local p = prototypes.recipe[n]
  -- the panel lists what a machine must make too (seen 2.1.25: thruster-fuel beside thruster): no hand test here
  if rc.enabled and not rc.hidden and not p.hide_from_player_crafting then
    groups[p.group.name] = p.group.order
    local hit = string.find(words(n), label, 1, true)
    if hit then match[#match+1] = {n = n, g = p.group.name, go = p.group.order, sn = p.subgroup.name, so = p.subgroup.order, o = p.order} end
  end
end
local function before(a, b) return a ~= b and a < b end
-- tabs and rows are ordered by their order string, then by name (the game's tie-break)
local function rank(g) local k = 0 for n, go in pairs(groups) do if go < groups[g] or (go == groups[g] and n < g) then k = k + 1 end end return k end
local land
for _, m in ipairs(match) do if land == nil or m.go < land.go or (m.go == land.go and m.g < land.g) then land = m end end
table.sort(match, function(x, y)
  if x.so ~= y.so then return x.so < y.so end
  if x.sn ~= y.sn then return x.sn < y.sn end
  if x.o ~= y.o then return x.o < y.o end
  return x.n < y.n
end)
local peers = {}
for _, m in ipairs(match) do if m.g == pr.group.name then peers[#peers+1] = {m.n, m.sn} end end
o.peers = peers
o.tab = rank(pr.group.name)
o.landing = land and rank(land.g) or o.tab
return helpers.table_to_json(o)`;

export const SELECTED_GUN = `local c = game.get_player(A.player).character return tostring(c and c.selected_gun_index or 1)`;

/** What an open window holds, for a refusal: at most six kinds, the most first. */
function holds(inventories: Record<string, { items: { name: string; count: number }[] }>): string {
  const all = [...sum(Object.entries(inventories).flatMap(([role, s]) => (role === 'trash' ? [] : s.items)))].sort((a, b) => b[1] - a[1]);
  return all.length ? `it holds ${all.slice(0, 6).map(([n, c]) => `${c} ${n}`).join(', ')}${all.length > 6 ? ` and ${all.length - 6} more kinds` : ''}` : 'it is empty';
}
const sum = (items: { name: string; count: number }[]) => {
  const m = new Map<string, number>();
  for (const i of items) m.set(i.name, (m.get(i.name) ?? 0) + i.count);
  return m;
};
const EXCHANGE_MIN = 5; // of a better kind in the bag before old magazines are taken out of a turret for it
const KEEP_BETTER = 3; // a turret with fewer of a better kind gets the worse one carried rather than run empty
const UPGRADE_MIN = 20; // of a better kind in the bag before a turret that is refilled anyway gets it instead of what was asked
const FINISH_MS = 4000; // to put the new magazines into a turret emptied by a call that was then stopped
const DROP_MAX = 50; // presses of the drop-item key per insert, so the most one call moves that way
const TURRET_FIRST = 10; // magazines each turret gets before any gets more (what a gun turret is given in play)
const BURST_GAP_MS = 35;
const TURRET_SPREAD = 30; // turrets farther than this from the first one of a call are not walked to
const TURRET_SEEN_MS = 4000; // a turret seen to hold enough is not opened again for this long (never with an enemy near)
const SHARE_MIN = aboutRange(TURRET_FIRST, 0).lo; // magazines kept for each turret of the call still to come, however many the one in hand could take
const TURRET_CLEAR_TILES = 40; // more than the first go in only with no enemy on screen this close
const MAGAZINE_STACK = 100; // of every kind, in the bag and in a gun turret (measured on 2.1.25: a turret takes a stack, never more)
const NOT_EASY = 'no easy number near it in the hand'; // dropItems stopped before pressing one by one
const BURST = 10; // presses of the drop-item key sent in a row into a turret before the count is read again
/** How long insert_into counts out fuel before it puts in an easy number instead. */
const FUEL_EXACT_MS = 1500;
const MAKE_ROOM = 'put things into a chest (insert_into), then the same call again';
/** With fewer free slots than this, what a picked-up thing holds may not fit (and the bag view counts them). */
export const FEW_SLOTS = 5;
const stayed = (name: string, free: number, what: 'is still there' | 'not tried') => free === 0
  ? `${name} ${what}: your bag is full (0 free slots), no room for it or what it holds; ${MAKE_ROOM}`
  : `${name} ${what}: only ${free} free slot${free === 1 ? '' : 's'} in your bag, what it holds may not fit; ${MAKE_ROOM}`;
const GHOSTS = ['entity-ghost', 'tile-ghost']; // mining one gives nothing
const BAG_FULL = 'your bag is full: put something away first (insert_into a chest), then call again';
const BODY_LEFT = 'your bag is full and left says what stays in the body: put something away (insert_into a chest), then call again';
const STACK_CLICKS = 5; // stack clicks sent in one go, about half a second: a stopped call ends between two
const SHORT_ROUNDS = 3; // looks that show less moved than clicked before a transfer ends
const GUN_RESERVE = 10; // magazines the slot of the gun in hand keeps, always, when magazines are handed out

// Cursor offsets (tiles) select() tries around an entity's position: above it first (tall sprites), then the sides.
const SELECT_OFFSETS: [number, number][] = [[0, -0.6], [0, -1.2], [-0.4, -0.6], [0.4, -0.6], [0, -1.8], [-0.4, 0], [0.4, 0], [-0.4, -1.2], [0.4, -1.2]];
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

/** Free ground is looked for here, in tiles from the body, to drop a blueprint: the nearest first. */
const DROP_SPOTS = Array.from({ length: 121 }, (_, i) => ({ x: (i % 11) - 5, y: Math.floor(i / 11) - 5 })).filter((p) => Math.hypot(p.x, p.y) >= 1.5).sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
/** The name of what builds or marks at every click, else undefined. */
const planIn = (name?: string | null): string | undefined => (name && /^(blueprint|blueprint-book|deconstruction-planner|upgrade-planner)$/.test(name) ? name : undefined);
const flat = (s: Step): Step[] => (s.op === 'seq' ? ((s.steps ?? []) as Step[]).flatMap(flat) : [s]);
/** Mouse buttons and keys pressed by one request; a key held for a click (Ctrl, Shift) belongs to that click. */
const presses = (s: Step): number => (s.op === 'seq' ? ((s.steps ?? []) as Step[]).reduce((n, x) => n + presses(x), 0)
  : s.down === true && (s.op === 'mouse_button' || (s.op === 'key' && !/Ctrl|Shift|Alt/.test(String(s.key)))) ? 1 : 0);

/** Recipes other than this one and the front one (it shrinks by itself) that the queue holds fewer of. */
function lostOthers(before: SelfState['crafting'], after: SelfState['crafting'], recipe: string): string[] {
  return [...new Set(before.map((e) => e.recipe))].filter((r) => r !== recipe && r !== before[0]?.recipe && queuedOf(after, r) < queuedOf(before, r));
}

/** A walk over twice the straight way and at least 40 tiles longer is named, with the foe nearest the straight way that the search kept off (foes unknown: a remembered way). */
export function detourNote(walked: number, from: Pos, to: Pos, foes?: Pos[]): string | undefined {
  const straight = dist(from, to);
  if (walked <= 2 * straight || walked - straight < 40) return undefined;
  const dx = to.x - from.x, dy = to.y - from.y;
  const off = (p: Pos) => {
    const t = Math.max(0, Math.min(1, ((p.x - from.x) * dx + (p.y - from.y) * dy) / (dx * dx + dy * dy || 1)));
    return dist(p, { x: from.x + t * dx, y: from.y + t * dy });
  };
  const foe = foes?.filter((f) => off(f) < KEEP[0]).sort((a, b) => off(a) - off(b))[0];
  const why = foe ? `: nest or enemies at ${Math.round(foe.x)},${Math.round(foe.y)}` : foes ? ': water or buildings in the way' : '';
  return `long detour, ${Math.round(walked)} tiles for ${Math.round(straight)} straight${why}`;
}


/**
 * Screen layout of the character screen (E), in window points, measured by clicking slots and
 * checking cursor_stack. Keyed by window size in points and GUI scale. Each slot is 40 GUI units =
 * 40 * scale / pxPerPt points. Slot centres: origin + slot * (index + 0.5).
 */
export const GUI_LAYOUTS: Record<string, { inventory: Pos; recipes: Pos; search: Pos; slot: number; cols: number; recipeCols: number }> = {
  '1280x720@1.25': {
    inventory: { x: 378.5, y: 248.5 }, // top-left corner of main inventory slot 1
    recipes: { x: 650.5, y: 273.5 }, // top-left corner of the first recipe slot
    search: { x: 880, y: 208 }, // the crafting panel's search button
    slot: 25,
    cols: 10,
    recipeCols: 10,
  },
};


// ---------- where to stand for a click ----------
// The camera is centred on the character, so a target's screen spot depends only on its offset from the character.
// The world is clickable inside the window minus one tile at every edge and outside the GUI the game draws over it: the
// hotbar and shortcut bar, the tool slots at the bottom left, the minimap column at the top right. Their rectangles are read
// from the game's own widget tree (layout.ts) and cached; a client without that op gets the measured bands below (2.1.25,
// window 1280 x 720 points, GUI scale 1.25, zoom 1.5: 7.5 tiles above and below the character, 13.3 to each side).
const GUI_BOTTOM_PT = 62, GUI_RIGHT_PT = 160, GUI_SCALE_MEASURED = 1.25;
/** Widget classes whose rectangles a click on the world must stay clear of. */
const GUI_CLASSES = ['RightContainer', 'QuickBarGui', 'ShortcutBarGui', 'ToolEquipGui'];
/** Spare distance kept when choosing a stand-off spot, so a walk that ends a little short still lands inside the box. */
const STAND_SLACK = 0.3;
/** Reach distance kept in hand: stand-off spots are chosen within reach minus this, like the walk before a build. */
const REACH_MARGIN = 1.5;

/** The measured bands as rectangles (window points), for a client whose layout cannot be read. */
export function fallbackGui(win: { w: number; h: number }, guiScale: number): Rect[] {
  const s = guiScale / GUI_SCALE_MEASURED;
  return [{ x: 0, y: win.h - GUI_BOTTOM_PT * s, w: win.w, h: GUI_BOTTOM_PT * s }, { x: win.w - GUI_RIGHT_PT * s, y: 0, w: GUI_RIGHT_PT * s, h: win.h }];
}

/** The offsets from the character (tiles) at which a target can be clicked: inside the edges and clear of the GUI rectangles. */
export interface ClickBox { minX: number; maxX: number; minY: number; maxY: number; k: number; cx: number; cy: number; gui: Rect[] }

/** True when a window point lies on a GUI rectangle grown by `margin` points (a click there hits the GUI). */
export function inGuiBand(p: Pos, gui: Rect[], margin = 0): boolean {
  return gui.some((r) => p.x >= r.x - margin && p.x <= r.x + r.w + margin && p.y >= r.y - margin && p.y <= r.y + r.h + margin);
}

export function clickBox(win: { w: number; h: number }, ptsPerTile: number, gui: Rect[]): ClickBox {
  const k = ptsPerTile;
  const e = (win.w / 2 - k) / k, f = (win.h / 2 - k) / k;
  return { minX: -e, maxX: e, minY: -f, maxY: f, k, cx: win.w / 2, cy: win.h / 2, gui };
}

/** Within reach minus the margin kept in hand (exactly that distance counts). */
export function inClickReach(offset: Pos, reach: number): boolean {
  return Math.hypot(offset.x, offset.y) <= reach - REACH_MARGIN;
}

/** Whether a target at this offset from the character is within reach, inside the edges and half a tile clear of the GUI. */
export function clickable(offset: Pos, box: ClickBox, reach: number): boolean {
  if (!inClickReach(offset, reach) || offset.x < box.minX || offset.x > box.maxX || offset.y < box.minY || offset.y > box.maxY) return false;
  return !inGuiBand({ x: box.cx + offset.x * box.k, y: box.cy + offset.y * box.k }, box.gui, box.k / 2);
}

/** The spot nearest to `from` inside [lo, hi] and within R of the target (alternating projections on two convex sets). */
function project(from: Pos, target: Pos, lo: Pos, hi: Pos, R: number): Pos {
  let s = { x: from.x, y: from.y };
  for (let i = 0; i < 30; i++) {
    s = { x: Math.min(hi.x, Math.max(lo.x, s.x)), y: Math.min(hi.y, Math.max(lo.y, s.y)) };
    const d = Math.hypot(s.x - target.x, s.y - target.y);
    if (d <= R) break;
    s = { x: target.x + ((s.x - target.x) * R) / d, y: target.y + ((s.y - target.y) * R) / d };
  }
  return s;
}

/**
 * Every spot worth a try, nearest to `from` first, none when standing at `from` already allows the click. The convex part
 * (edges and reach) is projected onto; a GUI rectangle over the target's screen spot is cleared by moving the target out of
 * it on one of its four sides (each side narrows the box, up to 3 rectangles deep). A few steps, not a re-plan.
 */
function standSpots(from: Pos, target: Pos, box: ClickBox, reach: number): Pos[] {
  if (clickable({ x: target.x - from.x, y: target.y - from.y }, box, reach)) return [];
  const R = reach - REACH_MARGIN - STAND_SLACK, k = box.k, m = k / 2 + STAND_SLACK * k;
  const lo0 = { x: target.x - box.maxX + STAND_SLACK, y: target.y - box.maxY + STAND_SLACK };
  const hi0 = { x: target.x - box.minX - STAND_SLACK, y: target.y - box.minY - STAND_SLACK };
  const found: Pos[] = [];
  const grow = (lo: Pos, hi: Pos, depth: number) => {
    const s = project(from, target, lo, hi, R);
    if (lo.x > hi.x || lo.y > hi.y) return;
    const off = { x: target.x - s.x, y: target.y - s.y };
    if (clickable(off, box, reach)) { found.push(s); return; }
    if (depth >= 3) return;
    const sc = { x: box.cx + off.x * k, y: box.cy + off.y * k };
    const r = box.gui.find((g) => inGuiBand(sc, [g], k / 2));
    if (!r) return;
    // The target's screen spot (cx + (t - spot) * k) must end left of, right of, above or below the rectangle.
    const sx = (e: number, cc: number) => target.x - (e - cc) / k, sy = (e: number, cc: number) => target.y - (e - cc) / k;
    grow({ x: Math.max(lo.x, sx(r.x - m, box.cx)), y: lo.y }, hi, depth + 1); // target left of r
    grow(lo, { x: Math.min(hi.x, sx(r.x + r.w + m, box.cx)), y: hi.y }, depth + 1); // right of r
    grow({ x: lo.x, y: Math.max(lo.y, sy(r.y - m, box.cy)) }, hi, depth + 1); // above r
    grow(lo, { x: hi.x, y: Math.min(hi.y, sy(r.y + r.h + m, box.cy)) }, depth + 1); // below r
  };
  grow(lo0, hi0, 0);
  return found.sort((a, c) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(c.x - from.x, c.y - from.y));
}

/** Null when standing at `from` already allows the click; else the nearest spot that does (null if there is none). */
export function standPoint(from: Pos, target: Pos, box: ClickBox, reach: number): Pos | null {
  return standSpots(from, target, box, reach)[0] ?? null;
}

/**
 * Spots to try for a click, best first, none when standing at `from` already allows it: the nearest spot (standPoint), the
 * same spot mirrored about the target (across x, across y, both), then a ring of spots 2 tiles around the target nearest
 * first (the sideways ones). Every spot has the target clickable (on screen clear of the bands, in reach).
 */
export function standCandidates(from: Pos, target: Pos, box: ClickBox, reach: number): Pos[] {
  const spots = standSpots(from, target, box, reach);
  if (!spots.length) return [];
  const first = spots[0];
  const o = { x: first.x - target.x, y: first.y - target.y };
  const raw: Pos[] = [...spots, { x: target.x - o.x, y: first.y }, { x: first.x, y: target.y - o.y }, { x: target.x - o.x, y: target.y - o.y }];
  const ring: Pos[] = [];
  for (let i = 0; i < 8; i++) ring.push({ x: target.x + 2 * Math.cos((i * Math.PI) / 4), y: target.y + 2 * Math.sin((i * Math.PI) / 4) });
  ring.sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y));
  const out: Pos[] = [];
  for (const c of [...raw, ...ring]) {
    if (!clickable({ x: target.x - c.x, y: target.y - c.y }, box, reach)) continue;
    if (out.some((q) => Math.hypot(q.x - c.x, q.y - c.y) < 0.5)) continue;
    out.push(c);
  }
  return out;
}

/** Most walks and most time (ms) one standOff may spend in all. */
export const STAND_MAX_WALKS = 3, STAND_MAX_MS = 15000;

/** What standOff needs: where the character is, a walk, and a cheap test whether a spot can be stood on. */
export interface StandHands {
  position(): Promise<Pos>;
  walk(to: Pos, timeoutMs: number): Promise<Result<unknown>>;
  standable(p: Pos): boolean;
  box: ClickBox;
}

/**
 * Takes the candidate spots in order (see standCandidates), skipping at once those that cannot be stood on, at most
 * STAND_MAX_WALKS walks and STAND_MAX_MS in all. After each walk, ended short or not, it re-checks from where the character
 * is: a click that is possible from there is ok. Fails only when no spot made the target clickable, naming that problem.
 */
export async function standOff(h: StandHands, target: Pos, reach: number, now: () => number = Date.now): Promise<Result<{ moved: boolean }>> {
  const t0 = now();
  let pos = await h.position();
  if (clickable({ x: target.x - pos.x, y: target.y - pos.y }, h.box, reach)) return { ok: true, moved: false };
  const cands = standCandidates(pos, target, h.box, reach);
  const usable = cands.filter((c) => h.standable(c));
  let walks = 0, last = '';
  for (const c of usable) {
    const left = STAND_MAX_MS - (now() - t0);
    if (walks >= STAND_MAX_WALKS || left <= 0) break;
    walks++;
    const w = await h.walk(c, left);
    if (!w.ok) last = w.reason;
    pos = await h.position();
    if (clickable({ x: target.x - pos.x, y: target.y - pos.y }, h.box, reach)) return { ok: true, moved: true };
  }
  const skipped = cands.length - usable.length;
  const where = `${target.x.toFixed(1)}, ${target.y.toFixed(1)}`;
  const why = skipped ? `water or obstacles on ${skipped} of ${cands.length} sides` : 'no side was reachable';
  return { ok: false, reason: `cannot stand anywhere to click ${where}: ${why}${walks ? `; ${walks} walk${walks > 1 ? 's' : ''} tried${last ? ' (' + last + ')' : ''}` : ''}`, position: pos };
}

/** ready(): a key press shows after 4 to 8 ticks, about 35 in the first seconds after a join (measured, local server). */
export const INPUT_LAG_TICKS = 12, INPUT_PROBES = 3, INPUT_WAIT_MS = 20_000;
const INPUT_SHOW_MS = 3000;
/** The map key shows after 50 to 260 ms, and after 1.2 to 1.5 s for up to a minute after a planet's land was made (measured, 2.1.28). Given up earlier, the map opens behind the back of the caller. */
const MAP_SHOW_MS = 4000;

export class Player {
  readonly bridge: Bridge;
  readonly name: string;
  /** Window size in points and points->pixels ratio, from the bridge ping. */
  window = { w: 1280, h: 720, pxPerPt: 2 };
  timeoutMs = 5000;

  constructor(bridge: Bridge, name: string) {
    this.bridge = bridge;
    this.name = name;
  }

  static async connect(socketPath: string, name: string): Promise<Player> {
    const p = new Player(await Bridge.connect(socketPath), name);
    const r = await p.call({ op: 'ping' });
    p.window = { w: r.window.w, h: r.window.h, pxPerPt: r.window.pixel_w / r.window.w };
    return p;
  }

  close(): void {
    this.bridge.close();
  }

  /** Keys and mouse buttons this Player may hold down right now (pessimistic: set before the request is sent, cleared once an "up" succeeded). */
  private heldKeys = new Set<string>();
  private heldButtons = new Set<number>();

  /** The blueprint or planner in the hand, by the last self() or life() read: the guard of a click asks no query of its own. */
  private inHand?: string;
  /** Where the mouse was sent last. */
  private pointer?: Pos;

  /**
   * A left click on the world with a blueprint or planner in the hand stamps or marks something. One that a tool did not mean
   * (the step's `plan` names what it means) first empties the hand; when that fails nothing is clicked. A click on a window or a
   * button passes. No query while the last look at the hand showed neither: life() reads it before input, at least once a second.
   */
  private async handFits(req: Step): Promise<void> {
    const before = this.pointer, clicks: { at?: Pos; plan?: string }[] = [];
    let alone = false; // a click where the mouse already is
    for (const s of flat(req)) {
      if (s.op === 'mouse_move') this.pointer = { x: Number(s.x), y: Number(s.y) };
      else if (s.op === 'mouse_button' && s.down && s.button === MOUSE.left) { clicks.push({ at: this.pointer, plan: s.plan as string | undefined }); if (this.pointer === before) alone = true; }
    }
    if (!this.inHand || clicks.every((c) => c.plan === this.inHand)) return;
    await this.self();
    const plan = this.inHand, stray = clicks.filter((c) => c.plan !== plan);
    if (!plan || !stray.length) return;
    const t = await readTree(this.bridge, this.window.pxPerPt).catch(() => null), after = this.pointer;
    if (t && stray.every((c) => c.at && onGui(t, c.at))) return;
    const c = await this.clearCursor();
    if (!c.ok) throw new Error(`nothing was clicked: your hand holds a ${plan}, and a click would build or mark with it. ${c.reason}`);
    if (c.note) throw new Error(`nothing was clicked: your hand held a ${plan}. It is free now (${c.note}): call again`);
    if (alone && before) await this.moveMouse(before);
    this.pointer = after;
  }

  private track(steps: Step[], when: 'before' | 'after'): void {
    for (const s of steps) {
      if (s.op === 'seq') { this.track(s.steps as Step[], when); continue; }
      const set: Set<any> | null = s.op === 'key' ? this.heldKeys : s.op === 'mouse_button' ? this.heldButtons : null;
      if (!set) continue;
      const id = s.op === 'key' ? s.key : s.button;
      if (s.down && when === 'before') set.add(id);
      if (!s.down && when === 'after') set.delete(id);
    }
  }

  private readonly stopCtl = new AbortController();
  /** Aborted by halt(): every call running on this Player is stopped with it (rig/src/cancel.ts). */
  readonly stopSignal: AbortSignal = this.stopCtl.signal;
  /**
   * Latch for a stopping run, never cleared: from now on every input call rejects with 'halted: the run is stopping', so a tool
   * that was abandoned in flight cannot press a key or reopen the map after neutralState. Senses still read. Only releaseAll and
   * neutralState (a cleanup) still send.
   */
  halt(): void { this.stopCtl.abort(new Cancelled('shutdown')); }
  /** The gate: input of a stopped call or a halted Player throws Cancelled; reads and a cleanup pass. */
  private gate(op: string): void { const c = READ_ONLY.has(op) ? undefined : this.stopped(); if (c) throw c; }
  /** Why the call this code runs in may send nothing any more; undefined while it may. For loops that wait without sending. */
  private stopped(): Cancelled | undefined { return inputStop(this.stopSignal); }

  /** Releases every key and mouse button this Player may hold. Safe when nothing is held. Throws if the release fails. */
  releaseAll(): Promise<void> { return cleanup(() => this.releaseHeld()); }
  /** The four walking keys up, also when this Player never pressed them: a process killed while walking leaves its key down in the client. */
  releaseWalk(): Promise<void> { return cleanup(async () => { await this.seq((['move-up', 'move-down', 'move-left', 'move-right'] as const).map((k) => ({ op: 'key', key: KEYS[k], down: false }))); }); }
  /** neutralState within ms, after which it sends nothing more: the cleanup of a stopped call. */
  neutral(ms: number): Promise<Neutral> { return cleanup(() => neutralState(this, { timeoutMs: ms }), ms); }
  /** The last step of a primitive that holds something: let go of it, also when the call was stopped meanwhile. */
  private async letGo(steps: Step[]): Promise<void> {
    try { await this.seq(steps); } catch (e) { if (!(e instanceof Cancelled)) throw e; await this.releaseAll(); }
  }
  private async releaseHeld(): Promise<void> {
    if (givenUp()) return; // the cleanup released what this call held; what is held now belongs to the next one
    const steps: Step[] = [
      ...[...this.heldKeys].map((key) => ({ op: 'key', key, down: false })),
      ...[...this.heldButtons].map((button) => ({ op: 'mouse_button', button, down: false })),
    ];
    if (steps.length) await this.seq(steps);
  }

  /** One bridge request with a timeout; throws on bridge errors, and before sending anything when a mouse position is no number. */
  async call(req: Step): Promise<any> {
    this.gate(req.op);
    const bad = badMouse(req);
    if (bad) throw new Error(`bridge ${req.op}: ${bad}; nothing was sent`);
    if (!READ_ONLY.has(req.op) && !inCleanup()) { await this.aliveOrThrow(); this.gate(req.op); } // asked again: the call may have been stopped during the read
    if (!READ_ONLY.has(req.op)) { await this.handFits(req); this.gate(req.op); }
    this.track([req], 'before');
    const cost = READ_ONLY.has(req.op) || !this.cost?.began ? undefined : this.cost, sent = Date.now();
    if (cost) cost.actions += presses(req);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const t = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`bridge ${req.op}: timeout`)), this.timeoutMs);
    });
    try {
      const r = await Promise.race([this.bridge.raw(req), t]);
      if (!r.ok) throw new Error(`bridge ${req.op}: ${r.error}`);
      this.track([req], 'after');
      return r;
    } finally {
      if (cost) cost.clickMs += Date.now() - sent;
      clearTimeout(timer);
    }
  }

  seq(steps: Step[]): Promise<any> {
    return this.call({ op: 'seq', steps });
  }

  // ---------- life ----------

  /** What the screen shows about being alive: a character, or after a death the respawn countdown. One read. */
  async life(detail = false): Promise<senses.Life> {
    const l = await senses.life(this.bridge, this.name, detail);
    this.inHand = planIn(l.hand);
    return l;
  }
  private lifeAt = 0;
  /**
   * Every input call passes here (not more than one read a second while alive): a dead player's input does nothing in the game,
   * so a tool called now fails at once with one clear sentence instead of "no character" or "not found". A failed read lets the call go on.
   */
  private async aliveOrThrow(): Promise<void> {
    if (Date.now() - this.lifeAt < LIFE_EVERY_MS) return;
    let l: senses.Life;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { l = await Promise.race([this.life(), new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('life read timed out')), LIFE_READ_MS); })]); } catch { return; } finally { clearTimeout(timer); }
    if (l.alive) { this.lifeAt = Date.now(); return; }
    throw new Error(deadReason(l));
  }
  /** Why there is no character: the dead sentence when the player is dead, else "no character" (just joined, remote view). */
  private async noCharacter(): Promise<string> {
    try { const l = await this.life(); return l.alive ? 'no character' : deadReason(l); } catch { return 'no character'; }
  }

  // ---------- senses ----------

  async self(): Promise<SelfState> {
    const s = await senses.self(this.bridge, this.name);
    this.inHand = planIn(s.cursor?.name);
    return s;
  }
  /**
   * The windows that cover the game right now (research screen, recipe picker, game menu), read from the widget tree like a
   * glance at the screen. They have no gui_type, so self() does not show them. Null when the tree cannot be read.
   */
  async coveringWindows(): Promise<string[] | null> {
    const t = await readTree(this.bridge, this.window.pxPerPt).catch(() => null);
    if (!t) return null;
    // Import string (a text box over the middle of the screen) takes the mouse like the others; Escape closes it.
    return [...coveringWindows(t), ...windows(t).map((w) => w.cls).filter((c) => c === 'ImportStringGui')];
  }
  /** Alt mode (recipe icons and so on) is switched on by ready() so viewers can read the factory. Set false to leave the view as it is. */
  altMode = true;
  /**
   * Turns alt mode on the way a player does: reads the state, taps the "show-info" key when it is off, reads again.
   * At most 2 presses, never throws (a failure only leaves the view as it was). Returns the state last read.
   */
  async ensureAltMode(): Promise<boolean> {
    let on = false;
    try {
      on = await senses.altMode(this.bridge, this.name);
      for (let tries = 0; !on && tries < 2; tries++) {
        await this.tap('show-info');
        // The toggle is an input action: in multiplayer it shows in the player's state only some ticks later. Pressing again
        // before it shows turns it back off (seen live: one agent ended with alt mode off after two presses), so wait for the change.
        for (let i = 0; i < 12 && !on; i++) { await new Promise((r) => setTimeout(r, 250)); on = await senses.altMode(this.bridge, this.name); }
      }
    } catch { /* a view without alt mode is not worth failing a run */ }
    return on;
  }
  /**
   * Waits until this player can act: the character exists, nothing covers the game, and input takes effect at normal speed.
   * For about 7 s after joining, the game applies every input some 35 ticks late (0.55 s): a walk overruns and a click lands
   * late. Call before the first step. After INPUT_WAIT_MS it goes on with slow input (a far server) and fails only when no input shows at all.
   */
  async ready(timeoutMs = 90_000): Promise<senses.Ready> {
    const t0 = Date.now();
    const r = await senses.ready(this.bridge, this.name, timeoutMs, () => neutralState(this)); // a map or window left open is closed, as a player would
    if (!r.ok) return r;
    // A window with no gui_type (research screen, Import string) hides from self() but takes the mouse: settle once more, which also reads the widget tree.
    const n = await neutralState(this);
    if (!n.ok) return { ok: false, reason: `player ${this.name} not ready: still open: ${n.open.join(', ')}`, waitedMs: Date.now() - t0 };
    const h = await this.inputAtSpeed(Math.min(INPUT_WAIT_MS, Math.max(5000, timeoutMs - (Date.now() - t0))));
    if (this.altMode) await this.ensureAltMode();
    await this.moveMouse({ x: this.window.w - 30, y: this.window.h - 30 }); // the game ignores the first mouse move after a join
    return h.ok ? { ok: true, waitedMs: Date.now() - t0 } : { ok: false, reason: h.reason, waitedMs: Date.now() - t0 };
  }

  /**
   * Taps the alt-mode key (it moves nothing and needs no target) until INPUT_PROBES taps in a row show within INPUT_LAG_TICKS,
   * then leaves alt mode as it was.
   */
  private async inputAtSpeed(timeoutMs: number): Promise<{ ok: true } | { ok: false; reason: string }> {
    const read = () => senses.altMode(this.bridge, this.name);
    const end = Date.now() + timeoutMs;
    const was = await read();
    let fast = 0, lag: number | null = null; // lag: of the last tap that showed
    while (fast < INPUT_PROBES && Date.now() < end) {
      const before = await read();
      const tick0 = await senses.tick(this.bridge);
      await this.tap('show-info');
      const seen = await this.until(read, (on) => on !== before, INPUT_SHOW_MS, 10);
      if (seen.held) lag = (await senses.tick(this.bridge)) - tick0;
      fast = seen.held && lag! <= INPUT_LAG_TICKS ? fast + 1 : 0;
    }
    if ((await read()) !== was) { await this.tap('show-info'); await this.until(read, (on) => on === was, INPUT_SHOW_MS); }
    if (fast >= INPUT_PROBES || lag !== null) return { ok: true }; // still slow but working after the wait: a far server, playable like for a person
    return { ok: false, reason: `player ${this.name}: no key press showed in the game for ${Math.round(timeoutMs / 1000)} s` };
  }
  nearby(radius = 32, opts: Parameters<typeof senses.nearby>[3] = {}): Promise<Entity[]> {
    return senses.nearby(this.bridge, this.name, radius, opts);
  }
  resources() {
    return senses.resources(this.bridge, this.name);
  }
  /** Console lines (chat and notices) this player has seen, oldest first, after `sinceTick`. */
  heard(sinceTick?: number, limit?: number): Promise<senses.ConsoleLine[]> {
    return senses.chat(this.bridge, sinceTick, limit);
  }
  view(): Promise<View> {
    return senses.query(this.bridge, VIEW, { player: this.name });
  }

  // ---------- screen <-> world ----------
  // In game view the camera is centred on the player. One tile is 32 * zoom * density pixels,
  // and a window point is pxPerPt pixels, so: pt = centre + (world - player) * 32 * zoom * density / pxPerPt.

  ptsPerTile(v: View): number {
    return (TILE_PX * v.zoom * v.density) / this.window.pxPerPt;
  }
  toScreen(world: Pos, v: View): Pos {
    const k = this.ptsPerTile(v);
    return { x: this.window.w / 2 + (world.x - v.position.x) * k, y: this.window.h / 2 + (world.y - v.position.y) * k };
  }
  toWorld(screen: Pos, v: View): Pos {
    const k = this.ptsPerTile(v);
    return { x: v.position.x + (screen.x - this.window.w / 2) / k, y: v.position.y + (screen.y - this.window.h / 2) / k };
  }
  onScreen(p: Pos, margin = 8): boolean {
    return p.x >= margin && p.y >= margin && p.x <= this.window.w - margin && p.y <= this.window.h - margin;
  }

  // ---------- raw input ----------

  async key(control: Control | string, down: boolean): Promise<void> {
    await this.call({ op: 'key', key: (KEYS as Record<string, string>)[control] ?? control, down });
  }
  /** Press and release a key (or control name) once. */
  async tap(control: Control | string, holdMs = 40): Promise<void> {
    const key = (KEYS as Record<string, string>)[control] ?? control;
    await this.seq([{ op: 'key', key, down: true }, { op: 'wait', ms: holdMs }, { op: 'key', key, down: false }]);
  }
  /** Hold a key for ms (blocks the bridge for that long; use key() down/up for long holds). */
  hold(control: Control | string, ms: number): Promise<void> {
    return this.tap(control, ms);
  }
  async moveMouse(p: Pos): Promise<void> {
    await this.call({ op: 'mouse_move', x: p.x, y: p.y });
  }
  /** plan: the blueprint or planner in the hand that this click is meant to use (handFits). */
  async click(p: Pos, button: number = MOUSE.left, holdMs = 40, plan?: string): Promise<void> {
    await this.seq([
      { op: 'mouse_move', x: p.x, y: p.y },
      { op: 'wait', ms: 30 },
      { op: 'mouse_button', button, down: true, ...(plan ? { plan } : {}) },
      { op: 'wait', ms: holdMs },
      { op: 'mouse_button', button, down: false },
    ]);
  }
  async wheel(notches: number): Promise<void> {
    const steps: Step[] = [];
    for (let i = 0; i < Math.abs(notches); i++) steps.push({ op: 'mouse_wheel', x: 0, y: Math.sign(notches) }, { op: 'wait', ms: 40 });
    await this.seq(steps);
  }
  /** Type text into whatever text box has focus. */
  async type(text: string): Promise<void> {
    await this.call({ op: 'text', text });
  }

  /** Polls a sense until pred holds or timeout; returns the last value and whether it held. Throws Cancelled when the call is stopped. */
  async until<T>(read: () => Promise<T>, pred: (v: T) => boolean, timeoutMs = 2000, everyMs = 50): Promise<{ held: boolean; value: T }> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const value = await read();
      if (pred(value)) return { held: true, value };
      if (Date.now() > end) return { held: false, value };
      const c = this.stopped();
      if (c) throw c;
      await new Promise((r) => setTimeout(r, everyMs));
    }
  }

  // ---------- movement ----------

  /** Where the walking keys have taken the body lately, oldest first: the way back for a walk cut by an attack (agent/src/walk-retreat.ts). */
  trail: Pos[] = [];
  private noteStep(p: Pos): void {
    const last = this.trail.at(-1);
    if (last && dist(last, p) < 2) return;
    if (last && dist(last, p) > 20) this.trail = []; // not walked there: another way begins
    this.trail.push({ x: p.x, y: p.y });
    if (this.trail.length > 100) this.trail.shift();
  }

  /** The car a walk got out of, until its owner has written down where it stands (agent/src/hands-guard.ts). loose: it still rolled. */
  leftCar?: { name: string; position: Pos; loose: boolean };

  /** Whether a walk may get out of this car. stay: why not, with an enemy close by. said: why it may among enemies all the same. */
  private async mayGetOut(car: Vehicle | null): Promise<{ stay?: string; said?: string }> {
    const near = car ? await this.enemyNear(OUT_TILES) : '';
    if (!car || !near) return {};
    const failed = failedDrives.get(this.bridge);
    const why = car.health < car.maxHealth * WRECK_HEALTH ? `its health is under ${WRECK_HEALTH * 100} %`
      : failed && Date.now() - failed.when < FAILED_DRIVE_MS && dist(failed.at, car.position) <= FAILED_DRIVE_TILES ? 'drive_to has just failed there' : '';
    if (why) return { said: `got out of the ${car.name} though ${near}, because ${why}` };
    return { stay: `you sit in the ${car.name} and ${near}, so you stayed in it, safer than on foot: drive_to a place away from there first (when drive_to fails here, a walk gets out)` };
  }

  /** Where the character came to stand after the walk keys went up: read until it neither walks nor moves, at most 1 s. Reads only, so it works in a stopped call. */
  private async standing(from: Pos): Promise<Pos> {
    let at = from, was: Pos | undefined;
    for (const end = Date.now() + 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
      let s: SelfState;
      try { s = await this.self(); } catch { break; } // a dead character: the last place read
      at = s.position;
      if (!s.walking?.walking && was && was.x === at.x && was.y === at.y) break;
      was = at;
    }
    return at;
  }

  /**
   * Walks to pos with W/A/S/D held, re-steering from the sensed position every ~50 ms.
   * Walks straight first. Stuck = less than 0.3 tiles progress in 1.5 s; then it plans a path
   * around what it can see (grid A*, see planPath) and follows its waypoints, re-planning up to
   * `detours` times before reporting stuck. With `round`, no path or stuck first tries the long way over the
   * known map (see walkRound). Keys are always released on return. A stopped call ends it at once: ok false with
   * interrupted (the reason) and where it came to stand. A call that says neither `detours` nor `round` is a journey:
   * it keeps off the nests on the map, a short one off those already known (see travel). Fights and clear_nest say them and steer as before.
   * In a car it gets out first, but not with an enemy within OUT_TILES: then it fails and names drive_to (see mayGetOut).
   */
  async walkTo(target: Pos, tolerance = 0.5, timeoutMs = 60000, detours?: number, round?: boolean): Promise<Result<{ position: Pos; offTarget?: number; note?: string }>> {
    if (detours === undefined && round === undefined) return this.travel(target, tolerance, timeoutMs);
    return this.steer(target, tolerance, timeoutMs, detours ?? 4, round ?? true);
  }

  /**
   * A walk that keeps off known nests (safe-route.ts): when the straight line passes one, it goes way point by way point
   * round it. A way point that cannot be reached leaves the rest to the long way over the known map, which keeps off them
   * too; if that finds none, the plain walk follows. No way round, or none that fits into the caller's time: it walks
   * as usual and says which nest it passes.
   * An agent's walk (threats.ts useKnown) also keeps off what its team knows, a walk under SHORT_TILES too, without a look at the
   * map; under own loaded turrets it goes straight. With no way round it does not pass the nest: it stops and says so, unless an order
   * names the place or the agent asked again. Then, and for a client without an agent, it keeps 45 tiles off, else 25, and says how
   * near it passes; straight only when neither has a way.
   */
  private async travel(target: Pos, tolerance: number, timeoutMs: number): Promise<Result<{ position: Pos; offTarget?: number; note?: string }>> {
    const start = Date.now(), seen = await this.view(), from = seen.position;
    const plain = () => this.steer(target, tolerance, timeoutMs, 4, true);
    const saying = (r: Result<{ position: Pos; offTarget?: number; note?: string }>, words: string) =>
      r.ok ? { ...r, note: [words, r.note].filter(Boolean).join('; ') } : { ...r, reason: `${r.reason}; ${words}` };
    if (this.stopped()) return plain();
    if (seen.driving) { // before a way is planned: steer() gets out, or not
      try {
        const { stay } = await this.mayGetOut(await readVehicle(this.bridge, this.name));
        if (stay) return { ok: false, reason: stay, position: from, distance: dist(from, target) };
      } catch (e) {
        if (e instanceof Cancelled) return plain();
        throw e;
      }
    }
    if (!this.shy) {
      const areas = await demolisherAreas(this.bridge, this.name, { surface: seen.surface });
      if (areas.chunks.size) return this.amongDemolishers(target, tolerance, timeoutMs);
    }
    let wary: Danger[] | undefined, blind = '';
    try { wary = await knownTo(this.bridge)?.wary?.(this.name); }
    catch (e) {
      if (e instanceof Cancelled) return plain();
      blind = `whether you can fight could not be read (${(e as Error).message}): seen enemies are not kept clear of`;
    }
    const before = this.wary;
    this.wary = wary;
    try {
      const r = await this.journey(target, tolerance, timeoutMs, start, from);
      return blind ? saying(r, blind) : r;
    } finally { this.wary = before; }
  }

  /** Only while a journey of an agent that cannot fight runs: what it keeps clear of besides the nests (Known.wary). */
  private wary?: Danger[];

  private async journey(target: Pos, tolerance: number, timeoutMs: number, start: number, from: Pos): Promise<Result<{ position: Pos; offTarget?: number; note?: string }>> {
    const plain = () => this.steer(target, tolerance, timeoutMs, 4, true);
    const saying = (r: Result<{ position: Pos; offTarget?: number; note?: string }>, words: string) =>
      r.ok ? { ...r, note: [words, r.note].filter(Boolean).join('; ') } : { ...r, reason: `${r.reason}; ${words}` };
    const known = knownTo(this.bridge), bodies = this.bodies(), wary = this.wary;
    if (dist(from, target) <= SHORT_TILES) {
      const near = known ? [...bodies, ...seenSoFar(this.bridge), ...(await known.dangers().catch(() => [])), ...(wary ?? [])] : bodies;
      if (planRoute(from, target, near, 0).kind === 'straight' && !followed(from, target, near)) return plain();
    }
    let nests: Danger[];
    try {
      nests = await this.foes(routeArea(from, target));
    } catch (e) {
      if (e instanceof Cancelled) return plain(); // the walk itself answers a stopped call
      if (!known) return saying(await plain(), `nests could not be read (${(e as Error).message}): the way may pass them`);
      nests = [...bodies, ...seenSoFar(this.bridge), ...(await known.dangers().catch(() => [])), ...(wary ?? [])]; // those remembered still count
    }
    // One that cannot fight keeps the full distance from the nests if it can, else WARY_TILES; never less.
    let waryRoute: Route | undefined;
    if (wary) {
      for (const most of [SPAWNER_TILES, WARY_TILES]) {
        const list = withKeep(nests).map((n) => ({ ...n, tiles: n.died ? n.keep : Math.min(n.keep, most) }));
        waryRoute = planRoute(from, target, list, 0);
        if (waryRoute.kind !== 'blocked') { nests = list; break; }
      }
    }
    const first = planRoute(from, target, nests, known || bodies.length ? 0 : SHORT_TILES);
    const planned = waryRoute ?? first;
    // The line may keep off where the keys, held at once, would not: then the line is walked in legs.
    let along = planned.kind === 'straight' ? followed(from, target, nests) : undefined;
    if (planned.kind === 'straight' && !along) return plain();
    let cover: Pos[] = []; // the turrets the legs may lie under
    if (!along && known) {
      const turrets = await known.turrets().catch(() => []);
      if (covered(from, target, nests, turrets)) {
        cover = turrets;
        along = followed(from, target, nests, turrets); // under cover along the line, not wherever the keys go
        if (!along) return plain();
      }
    }
    // A place where somebody died is passed when nothing else is left; a nest is not.
    let route: Route = along ?? (!wary && first.kind === 'blocked' && nests.some((n) => n.died) ? planRoute(from, target, nests.filter((n) => !n.died), 0) : planned);
    const met = route.kind === 'straight' ? (planned as Extract<Route, { nest: Danger }>).nest : route.nest, spot = `${Math.round(met.x)},${Math.round(met.y)}`;
    const body = met.name === DEMOLISHER, nest = met.died ? `the place at ${spot} where ${met.died}` : `the ${body ? DEMOLISHER : 'nest'} at ${spot}`;
    const passes = `the way passes ${met.died || body ? nest : `a nest at ${spot}`}`;
    if (route.kind === 'straight') return saying(await plain(), `${passes}: no other way was found`);
    /** What an agent's walk that will not pass the nest answers. */
    const refuse = async (at: Pos) => {
      if (wary && !body) {
        // The one the straight way comes nearest to, of those it comes too near.
        const off = (n: Danger) => offWay(at, target, n);
        const worst = nests.filter((n) => off(n) < (n.tiles ?? WARY_TILES)).sort((a, b) => off(a) - off(b))[0] ?? met;
        const p = `${Math.round(worst.x)},${Math.round(worst.y)}`;
        return { ok: false as const, position: at, distance: dist(at, target), reason: `not walked: you cannot fight and no way keeps clear (${WARY_TILES} tiles from nests, ${SEEN_TILES} from seen enemies and places you died at). The straight way comes within ${Math.round(off(worst))} tiles of ${worst.died ? `the place at ${p} where ${worst.died}` : `the nest at ${p}`}. Next: look_threats, then walk_to a place farther from it; or put on heavy armour first (gear_up)` };
      }
      if (body) return { ok: false as const, position: at, distance: dist(at, target), reason: `no way ${BODY_TILES} tiles off ${nest} was found, and a body in its way dies: wait a minute until it has moved on, or walk_to a place farther to the side first` };
      const clear = met.died || (await known?.noClearing().catch(() => false)) ? '' : ', or clear the nest (clear_nest, dry_run true)';
      const barred = await known?.barred?.(target).catch(() => undefined);
      const must = barred ? `; ${barred}` : '; if you must go there all the same, call walk_to for that place again';
      return { ok: false as const, position: at, distance: dist(at, target), reason: `no way round ${nest} was found, and the walk does not pass it: walk_to a place farther to the side first${clear}${must}` };
    };
    let words = along ? `kept to the straight line to keep clear of ${nest}` : `went round ${nest} to keep clear`;
    if (route.kind === 'blocked') {
      if (wary && !body) return refuse(from);
      const why = known && (await known.allows(target).catch(() => undefined));
      if (body || (known && !why)) return refuse(from);
      const because = why ? `, walked all the same because ${why}` : '', only = nests.filter((n) => !n.died);
      const closer = KEEP.flatMap((most) => [nests, only].map((list) => planRoute(from, target, withKeep(list).map((n) => ({ ...n, tiles: Math.min(n.keep, most) })), 0))).find((r) => r.kind !== 'blocked');
      if (!closer) return saying(await plain(), why ? `${passes}: no way round${because}` : passes);
      const way = [from, ...(closer.kind === 'round' ? closer.points : [target])];
      const [near, off] = only.map((n) => [n, Math.min(...way.slice(1).map((p, i) => offWay(way[i]!, p, n)))] as const).reduce((a, b) => (b[1] < a[1] ? b : a));
      words = `the way passes a nest at ${Math.round(near.x)},${Math.round(near.y)} (${Math.round(off)} tiles off): no way farther off was found${because}`;
      if (closer.kind === 'straight') return saying(await plain(), words);
      route = closer;
    }
    const length = route.points.reduce((s, p, i) => s + dist(i ? route.points[i - 1]! : from, p), 0);
    // The longer way gets the time it needs, up to 110 s (under the agents' 120 s tool deadline), like walkRound.
    const budget = timeoutMs > 50000 ? Math.max(timeoutMs, Math.min(110000, length * 250)) : timeoutMs;
    // A detour that does not fit into the caller's time would fail a walk that works straight.
    // An agent's walk goes round as far as its time reaches.
    if (!known && !body && length * 130 + DETOUR_MARGIN_MS > budget - (Date.now() - start)) return saying(await plain(), `${passes}: no time to go round`);
    let at = from, skipped = 0;
    /** Whether a failed leg point may be left out (a rock or water on it): the longer leg to the next one must keep off too. */
    const skips = (r: { reason?: string; interrupted?: string }, here: Pos, next: Pos | undefined, turrets: Pos[]) =>
      !!next && skipped < MAX_SKIPPED && !r.interrupted && r.reason !== 'timeout' && !this.shy?.met && !strays(here, next, nests, turrets) && ++skipped > 0;
    // Legs are halved where the keys would stray; such a leg ends close to its point, or the next starts off the line.
    const points = along ? route.points : keptLegs(from, route.points, nests), near = along || points.length > route.points.length ? CLOSE_TILES : 3;
    for (const [i, w] of points.entries()) {
      const last = i === points.length - 1, left = budget - (Date.now() - start);
      if (left <= 0) return saying({ ok: false, reason: 'timeout', position: at, distance: dist(at, target) }, words);
      const r = await this.steer(last ? target : w, last ? tolerance : near, left, 4, last);
      if (r.ok) { at = r.position; skipped = 0; if (last) return saying(r, words); if (r.note) words = `${r.note}; ${words}`; continue; }
      at = r.position as Pos;
      if (r.interrupted || last) return saying({ ...r, distance: dist(at, target) }, words);
      if (skips(r, at, points[i + 1], cover)) continue;
      // Water or buildings at a way point: the known map from here, keeping off the nests.
      let round: Awaited<ReturnType<Player['steer']>>;
      try {
        round = await this.walkRound(target, tolerance, budget, start, { ...(r as unknown as WalkFail), distance: dist(at, target) });
      } catch (e) {
        if (!(e instanceof Cancelled)) throw e; // told to stop while the way was searched
        at = await this.standing(at);
        return saying({ ok: false, reason: e.message, interrupted: e.why, position: at, distance: dist(at, target) }, words);
      }
      const rest = budget - (Date.now() - start);
      if (round.ok || round.interrupted || rest <= 0) return saying(round, words);
      const now = (round.position as Pos | undefined) ?? at;
      if (body && planRoute(now, target, nests, 0).kind !== 'straight') return refuse(now);
      if (known && planRoute(now, target, nests, 0).kind !== 'straight' && (wary || !(await known.allows(target).catch(() => undefined)))) return refuse(now);
      // The plain way is held to the same: in legs where the keys would stray.
      const turrets = (await known?.turrets().catch(() => [])) ?? [];
      const legs = followed(now, target, nests, turrets)?.points ?? [target];
      let end = now;
      skipped = 0;
      for (const [j, w] of legs.entries()) {
        const final = j === legs.length - 1, more = budget - (Date.now() - start);
        const s = more > 0 ? await this.steer(final ? target : w, final ? tolerance : CLOSE_TILES, more, 4, final) : { ok: false as const, reason: 'timeout', position: end, distance: dist(end, target) };
        end = (s.position as Pos | undefined) ?? end;
        if (s.ok) skipped = 0;
        else if (!final && skips(s, end, legs[j + 1], turrets)) continue;
        if (final || !s.ok) return saying(s.ok ? s : { ...s, distance: dist(end, target) }, `found no way round, walked the plain way: ${passes}`);
      }
    }
    return saying(await plain(), words); // not reached: a route has at least one point
  }

  /** Only while a journey goes over a planet with demolishers: their areas, the bodies seen last, and whether the walk came through an area. */
  private shy?: { areas: Areas; bodies: Pos[]; readAt: number; /** The nearest a body may come before the walk stops. */ least: number; crossed: boolean; met?: Pos };
  private bodies(): Danger[] { return (this.shy?.bodies ?? []).map((b) => ({ ...b, tiles: BODY_PLAN_TILES, name: DEMOLISHER })); }

  /** A journey where demolishers live: round the bodies the player sees, planned anew when one comes near on the way. An area may be crossed; that is said. */
  private async amongDemolishers(target: Pos, tolerance: number, timeoutMs: number): Promise<Result<{ position: Pos; offTarget?: number; note?: string }>> {
    const start = Date.now(), areas = await demolisherAreas(this.bridge, this.name);
    const shy = this.shy = { areas, bodies: [], readAt: 0, least: BODY_TILES, crossed: false } as NonNullable<Player['shy']>;
    try {
      for (let n = 1; ; n++) {
        shy.bodies = await readDemolishers(this.bridge, this.name);
        shy.readAt = Date.now();
        shy.met = undefined;
        const at = (await this.view()).position, off = (p: Pos) => Math.min(...shy.bodies.map((b) => dist(b, p)));
        shy.least = Math.min(BODY_TILES, off(at));
        const on = shy.bodies.find((b) => dist(b, target) === off(target));
        const said = <R extends Result<{ position: Pos; offTarget?: number; note?: string }>>(r: R): R => {
          const words = shy.crossed ? 'the way led through the area of a living demolisher (red on the map): build nothing there' : '';
          return !words ? r : r.ok ? { ...r, note: [words, r.note].filter(Boolean).join('; ') } : { ...r, reason: `${r.reason}; ${words}` };
        };
        if (on && off(target) < BODY_TILES && off(target) <= off(at)) {
          return said({ ok: false, position: at, distance: dist(at, target), reason: `a ${DEMOLISHER} is ${Math.round(off(target))} tiles from there, at ${Math.round(on.x)},${Math.round(on.y)}, and a body in its way dies: wait a minute until it has moved on, or go to another place` });
        }
        const r = await this.travel(target, tolerance, Math.max(1, timeoutMs - (Date.now() - start)));
        if (r.ok || !shy.met || n >= MAX_SHY || Date.now() - start >= timeoutMs || r.interrupted) return said(r);
      }
    } finally { this.shy = undefined; }
  }

  /** Looks about once a second whether a demolisher came near; the answer is why the walk stops. */
  private async bodyNear(pos: Pos): Promise<string | undefined> {
    const s = this.shy;
    if (!s) return undefined;
    s.crossed ||= inAreas(s.areas, pos);
    if (Date.now() - s.readAt >= SHY_MS) { s.bodies = await readDemolishers(this.bridge, this.name); s.readAt = Date.now(); }
    const near = s.bodies.reduce<Pos | undefined>((a, b) => (a && dist(a, pos) <= dist(b, pos) ? a : b), undefined);
    if (!near || dist(near, pos) >= s.least - 1) return undefined;
    s.met = near;
    return `stopped: a ${DEMOLISHER} is ${Math.round(dist(near, pos))} tiles away at ${Math.round(near.x)},${Math.round(near.y)}`;
  }

  private async steer(target: Pos, tolerance: number, timeoutMs: number, detours: number, round: boolean): Promise<Result<{ position: Pos; offTarget?: number; note?: string }>> {
    const held = new Set<string>();
    const set = async (want: Set<string>) => {
      const steps: Step[] = [];
      for (const k of held) if (!want.has(k)) steps.push({ op: 'key', key: k, down: false });
      for (const k of want) if (!held.has(k)) steps.push({ op: 'key', key: k, down: true });
      if (steps.length) await (want.size ? this.seq(steps) : this.letGo(steps));
      held.clear();
      for (const k of want) held.add(k);
    };
    const start = Date.now();
    let best = Infinity, bestAt = Date.now(), tries = 0, escapeMs = 0; // escapeMs: time spent in short step-out hops, capped at ESCAPE_CAP_MS in all
    const first = await this.view();
    let pos: Pos = first.position;
    try {
      // The walking keys would drive: a call that was killed under way may have left the character in its car.
      if (first.driving) {
        const c = this.stopped();
        if (c) throw c;
        const car = await readVehicle(this.bridge, this.name), { stay, said } = await this.mayGetOut(car);
        if (stay) return { ok: false, reason: stay, position: pos, distance: Math.hypot(target.x - pos.x, target.y - pos.y) };
        if (!(await leave(this))) return { ok: false, reason: 'you sit in a vehicle and could not get out', position: pos };
        const at = car && await restingPlace(this, car.name).catch(() => undefined); // not read: loose, and looked for by the next drive_to
        if (car) this.leftCar = { name: car.name, position: at ?? car.position, loose: !at };
        if (said) {
          const r = await this.steer(target, tolerance, timeoutMs - (Date.now() - start), detours, round);
          return r.ok ? { ...r, note: [said, r.note].filter(Boolean).join('; ') } : { ...r, reason: `${r.reason}; ${said}` };
        }
      }
      for (;;) {
        const c = this.stopped();
        if (c) throw c;
        const v = await this.view();
        pos = v.position;
        this.noteStep(pos);
        const dx = target.x - pos.x, dy = target.y - pos.y, d = Math.hypot(dx, dy);
        const body = await this.bodyNear(pos);
        if (d <= tolerance) return { ok: true, position: pos };
        if (body) return { ok: false, reason: body, position: pos, distance: d };
        if (v.render_mode !== 'game') return { ok: false, reason: 'not in game view', position: pos };
        if (d < best - 0.3) { best = d; bestAt = Date.now(); }
        if (Date.now() - bestAt > 1500) {
          if (tries >= detours) {
            const stuck = { ok: false as const, reason: `stuck${describeBlock(this.lastObstacles, pos, 3, ' near you')}`, position: pos, distance: d };
            if (!round) return stuck;
            await set(new Set());
            return await this.walkRound(target, tolerance, timeoutMs, start, stuck);
          }
          tries++;
          const path = await this.plan(pos, target, tolerance);
          if (!path) {
            const wall = enclosedBy(pos, this.lastObstacles);
            if (wall) return { ok: false, reason: `enclosed at ${pos.x.toFixed(1)},${pos.y.toFixed(1)} by ${wall.length ? wall.join(', ') : 'obstacles further than 3 tiles away'}`, position: pos, distance: d };
          }
          if (!path) {
            const none = { ok: false as const, reason: noWay(this.lastObstacles, target, this.lastMiss.nearest), position: pos, distance: d };
            if (!round) return none;
            await set(new Set());
            return await this.walkRound(target, tolerance, timeoutMs, start, none);
          }
          await set(new Set());
          let from = pos;
          for (const w of path) {
            if (Date.now() - start > timeoutMs) return { ok: false, reason: 'timeout', position: (await this.view()).position, distance: d };
            const last = w === path[path.length - 1];
            if (last && w.offTarget === undefined) break; // the final straight walk below ends at the target itself
            // short hops are the steps out of a pinned start: arrive closely, the gap is narrow
            const short = Math.hypot(w.x - from.x, w.y - from.y) < 1;
            if (short && escapeMs >= ESCAPE_CAP_MS) {
              return { ok: false, reason: `could not step out of the pinned start: stopped at ${pos.x.toFixed(1)},${pos.y.toFixed(1)} after ${(escapeMs / 1000).toFixed(0)} s, wanted ${w.x.toFixed(1)},${w.y.toFixed(1)}`, position: pos, distance: d };
            }
            const t0 = Date.now();
            const r = await this.walkTo(w, last ? Math.max(0.15, Math.min(tolerance, 0.3)) : short ? 0.15 : 0.6, short ? Math.min(15000, ESCAPE_CAP_MS - escapeMs) : 15000, 0, false);
            if (short) escapeMs += Date.now() - t0;
            if (!r.ok) {
              if (short && escapeMs >= ESCAPE_CAP_MS) {
                const at = (await this.view()).position;
                return { ok: false, reason: `could not step out of the pinned start: stopped at ${at.x.toFixed(1)},${at.y.toFixed(1)} after ${(escapeMs / 1000).toFixed(0)} s, wanted ${w.x.toFixed(1)},${w.y.toFixed(1)}`, position: at, distance: Math.hypot(target.x - at.x, target.y - at.y) };
              }
              break; // re-plan from wherever we are
            }
            from = w;
            if (last) return { ok: true, position: r.position, offTarget: w.offTarget };
          }
          best = Infinity;
          bestAt = Date.now();
          continue;
        }
        if (Date.now() - start > timeoutMs) return { ok: false, reason: 'timeout', position: pos, distance: d };
        // 8-way steering: an axis is used when it carries at least ~40% of the remaining distance
        // (22.5 degrees off the other axis), or when it is the only one left.
        const want = new Set<string>();
        const use = (a: number) => Math.abs(a) > Math.max(tolerance * 0.5, d * AXIS_SHARE);
        if (use(dx)) want.add(dx > 0 ? KEYS['move-right'] : KEYS['move-left']);
        if (use(dy)) want.add(dy > 0 ? KEYS['move-down'] : KEYS['move-up']);
        await set(want);
        await new Promise((r) => setTimeout(r, d < 2 ? 15 : 50));
      }
    } catch (e) {
      if (!(e instanceof Cancelled)) throw e;
      await set(new Set());
      pos = await this.standing(pos);
      return { ok: false, reason: e.message, interrupted: e.why, position: pos, distance: dist(target, pos) };
    } finally {
      await set(new Set());
    }
  }

  /**
   * The long way, for when the near planner finds nothing: way points over the known map (wayfind.ts), walked
   * leg by leg, searched again from where a leg failed. `failed` is the answer when the map knows no way either;
   * a walled-in start is told what closes the ring. A call with the default time limit or more gets the time the
   * way needs, up to 110 s for the whole call, walking before this one counted (under the agents' 120 s tool
   * deadline). The way keeps off the nests and worms on the map or remembered. A search that found no way (nests in the
   * way and stages towards a far target too) is remembered for 60 seconds (this process only) for a walk from within
   * 4 tiles of the same spot, unless it goes to attack: no new search, and only a wider tolerance walks to the nearest
   * spot found.
   */
  private async walkRound(target: Pos, tolerance: number, timeoutMs: number, walkStart: number, failed: WalkFail): Promise<Result<{ position: Pos; offTarget?: number; note?: string }>> {
    const start = Date.now(), spent = start - walkStart, timeLeft = timeoutMs - spent;
    let note: string | undefined, unread = '';
    const blocks = new Map<string, Promise<string>>(), read = readBlock(this.bridge, this.name);
    const known = knownTo(this.bridge), least = this.wary ? WARY_TILES : known && !(await known.allows(target).catch(() => undefined)) ? SPAWNER_TILES : KEEP[1]!; // an agent's walk goes no nearer unasked
    const key = `${Math.floor(target.x)},${Math.floor(target.y)},${least}`;
    let budget = timeLeft, last = failed, at = failed.position;
    let walked = 0, round: Danger[] | undefined; // round: the foes the last search kept off
    const arrived = (end: Pos) => {
      const words = [note, unread, detourNote(walked, failed.position, end, round)].filter(Boolean).join('; ');
      return words ? { note: words } : {};
    };
    for (let search = 0; search < 3; search++) {
      let way: Way & { keeps?: number };
      let remembered: Unreachable | undefined;
      try {
        const hopeless = await this.hopeless(key, at, target);
        if (hopeless && !(tolerance >= hopeless.gap)) return { ...last, reason: `${last.reason}; ${hopeless.why} ${Math.round((Date.now() - hopeless.at) / 1000)} s ago` };
        if (search === 0) remembered = hopeless;
        // Read afresh after a failed leg: something may stand there now.
        blocks.clear();
        round = undefined;
        way = remembered ? { ok: true, points: remembered.points } : await findSafeWay((x, y) => {
          const key = `${x},${y}`;
          if (!blocks.has(key)) blocks.set(key, read(x, y));
          return blocks.get(key)!;
        }, at, target, tolerance, await this.foes(searchArea(at, target)).catch((e) => {
          if (e instanceof Cancelled) throw e;
          unread = `nests could not be read (${(e as Error).message}): the way may pass them`;
          return noteWorms(this.bridge, []);
        }).then((f) => withKeep(round = f)), least);
        const stop = this.stopped(); // told to stop while the search ran
        if (stop) throw stop;
        if (!way.ok) {
          // Hopeless from here for a while. Only a target of this search's own has a nearest spot worth walking to.
          const own = !way.foes && searchArea(at, target).aim === target && way.near;
          if (way.foes || !way.closed) {
            const why = way.foes ? `no way there keeps ${this.shy ? 'clear of the demolishers' : `${least} tiles from the nests and worms`}, searched` : 'the map showed no way there';
            this.unreachable.set(key, { at: Date.now(), from: at, gap: own ? own.gap : Infinity, points: own ? own.points : [], why });
          }
          if (way.foes) return { ...last, reason: `${last.reason}; no way there keeps ${this.shy ? 'clear of the demolishers' : `${least} tiles from the nests and worms`}` };
          if (!way.closed || !way.ring.length) return last;
          const found = await readRing(this.bridge, this.name, way.ring);
          const out = await openings((x, y) => blocks.get(`${x},${y}`) ?? read(x, y), at, target, tolerance, way, found);
          return { ...last, reason: `walled in, no path: the ring round you is ${describeRing(at, way.ring, found.names)}`, openings: out };
        }
      } catch (e) {
        if (e instanceof Cancelled) throw e;
        return { ...last, reason: `${last.reason}; the map could not be searched: ${(e as Error).message}` };
      }
      if (!way.points.length) return last;
      if (way.keeps) note = `there was no other way: it passes within ${way.keeps < KEEP[0]! ? KEEP[0] : SPAWNER_TILES} tiles of a nest or worm, keeping ${way.keeps}`;
      const told = [note, unread].filter(Boolean).join('; '), said = told ? { note: told } : {};
      // said: for a failed walk; arrived(): for one that got there, naming a long detour too.
      const length = way.points.reduce((s, p, i) => s + dist(i ? way.points[i - 1] : at, p), 0);
      if (search === 0 && timeLeft > 50000) budget = Math.max(timeLeft, Math.min(110000 - spent, length * 250));
      const from = at;
      for (const [i, w] of way.points.entries()) {
        const left = budget - (Date.now() - start);
        if (left <= 0) return { ...last, ...said, reason: 'timeout', position: at, distance: dist(at, target) };
        const final = i === way.points.length - 1 && dist(w, target) <= Math.max(tolerance, 1.5);
        const r = await this.walkTo(final ? target : w, final ? tolerance : 1.2, left, 4, false);
        walked += dist(at, r.position as Pos);
        if (!r.ok) {
          if (r.interrupted) return { ...r, ...(told ? { reason: `${r.reason}; ${told}` } : {}), distance: dist(r.position as Pos, target) };
          at = r.position as Pos;
          last = { ...(r as unknown as WalkFail), distance: dist(at, target) };
          break;
        }
        at = r.position;
        if (final) return { ...r, ...arrived(at) };
        if (i === way.points.length - 1) {
          // The end of a stage towards a far target (or beside a target the map shows as blocked): search on from here.
          if (dist(at, target) <= Math.max(tolerance, 1.5)) return { ok: true, position: at, ...arrived(at) };
          last = { ok: false, reason: failed.reason, position: at, distance: dist(at, target) };
          if (dist(at, from) > 100) search--;
        }
      }
      if (dist(at, from) < 1 || remembered) break; // nothing moved: the same search would give the same way
    }
    return note || unread ? { ...last, reason: `${last.reason}; ${[note, unread].filter(Boolean).join('; ')}` } : last;
  }

  private unreachable = new Map<string, Unreachable>();

  /** A search for this target from within 4 tiles of here that found no way, if not too old; never for a walk to an attack. */
  private async hopeless(key: string, at: Pos, target: Pos): Promise<Unreachable | undefined> {
    const memo = this.unreachable.get(key);
    if (!memo || Date.now() - memo.at >= UNREACHABLE_MS || dist(at, memo.from) > 4) return undefined;
    // Only nests near the target matter here: a small read.
    const t = ATTACK_TILES, near = { x0: target.x - t, x1: target.x + t, y0: target.y - t, y1: target.y + t };
    const foes = await this.foes(near).catch((e) => {
      if (e instanceof Cancelled) throw e;
      return noteWorms(this.bridge, []);
    });
    return foes.some((f) => dist(f, target) < ATTACK_TILES) ? undefined : memo;
  }

  /** Nests and worms where a search would go: those the map shows on charted ground, those the team knows under fog, remembered worms, and the places where one of the team died. */
  private async foes({ x0, x1, y0, y1 }: { x0: number; x1: number; y0: number; y1: number }): Promise<Danger[]> {
    const told = (await knownTo(this.bridge)?.dangers().catch(() => [])) ?? [];
    let c = this.foesRead;
    if (!c || Date.now() - c.at >= FOES_MS || c.x0 > x0 || c.x1 < x1 || c.y0 > y0 || c.y1 < y1) {
      const seen = await readThreats(this.bridge, this.name, { left_top: { x: x0, y: y0 }, right_bottom: { x: x1, y: y1 } }, told.filter((n) => !n.died));
      this.foesRead = c = { at: Date.now(), x0, x1, y0, y1, nests: seen.nests };
    }
    return [...this.bodies(), ...c.nests, ...noteWorms(this.bridge, []).map((w) => ({ ...w, worm: true })), ...told.filter((n) => n.died), ...(this.wary ?? [])];
  }
  private foesRead?: { at: number; x0: number; x1: number; y0: number; y1: number; nests: Danger[] };

  /** Plans a walkable path to target from the obstacles in view (see planPath). */
  async plan(from: Pos, target: Pos, tolerance: number): Promise<Waypoint[] | null> {
    const center = { x: (from.x + target.x) / 2, y: (from.y + target.y) / 2 };
    const radius = Math.min(96, Math.max(Math.abs(from.x - target.x), Math.abs(from.y - target.y)) / 2 + 12);
    const obs = await senses.obstacles(this.bridge, this.name, center, radius);
    this.lastObstacles = obs;
    // The generous clearance keeps paths off walls; a gap one tile wide (between two machines or trees) is only open
    // with the character's real half width, so try that when the generous plan finds nothing.
    this.lastMiss = {};
    return planWays(from, target, tolerance, obs, center, radius, this.lastMiss);
  }
  private lastMiss: { nearest?: Pos } = {};
  private lastObstacles: { boxes: number[][]; water: number[][]; names?: string[] } | null = null;

  // ---------- pointing ----------

  private guiCache: { at: number; key: string; rects: Rect[] } | null = null;
  /** The rectangles the game's GUI covers over the world (window points), read from the widget tree and kept for 10 s. */
  async guiRects(guiScale: number): Promise<Rect[]> {
    const key = `${this.window.w}x${this.window.h}@${guiScale}`;
    if (this.guiCache && this.guiCache.key === key && Date.now() - this.guiCache.at < 10000) return this.guiCache.rects;
    const tree = await readTree(this.bridge, this.window.pxPerPt).catch(() => null);
    const rects = tree ? tree.widgets.filter((w) => GUI_CLASSES.includes(w.cls) && w.clip).map((w) => w.clip as Rect) : [];
    const out = rects.length ? rects : fallbackGui(this.window, guiScale);
    this.guiCache = { at: Date.now(), key, rects: out };
    return out;
  }

  /**
   * Walks the few steps (if any) after which a click on `target` is within `reach` and inside the clickable part of
   * the screen (see clickBox), trying other sides when the nearest spot is water or blocked (see standOff). Fails with
   * 'cannot stand anywhere to click X, Y: ...'.
   */
  async standForClick(target: Pos, reach: number, walk = true): Promise<Result<{ moved: boolean }>> {
    const [v, me] = await Promise.all([this.view(), this.self()]);
    if (v.render_mode !== 'game') return { ok: false, reason: 'not in game view' };
    const box = clickBox(this.window, this.ptsPerTile(v), await this.guiRects(me.scale));
    if (clickable({ x: target.x - v.position.x, y: target.y - v.position.y }, box, reach)) return { ok: true, moved: false };
    if (!walk) return { ok: false, reason: 'out of reach', distance: dist(v.position, target) };
    // One read of what is around the target tells which spots are water or inside something.
    const obs = await senses.obstacles(this.bridge, this.name, target, 12).catch(() => null);
    return standOff({
      position: async () => (await this.view()).position,
      walk: (to, ms) => this.walkTo(to, STAND_SLACK, ms),
      standable: (c) => !obs || standsFree(c, obs),
      box,
    }, target, reach);
  }

  /** Moves the cursor onto a world position (must be on screen in game view); returns what is selected. */
  async hover(world: Pos): Promise<Result<{ screen: Pos; selected: SelfState['selected'] }>> {
    const v = await this.view();
    if (v.render_mode !== 'game') return { ok: false, reason: 'not in game view' };
    const screen = this.toScreen(world, v);
    if (!this.onScreen(screen)) return { ok: false, reason: 'off screen', screen };
    if (inGuiBand(screen, await this.guiRects((await this.self()).scale), 0)) return { ok: false, reason: 'off screen (under the hotbar or the side panel)', screen };
    await this.moveMouse(screen);
    // The game picks the entity under the cursor about 4 to 5 ticks after the mouse moved (measured on 2.1.25), so
    // wait for 6 ticks by the game's own clock, not by the wall clock: a slow client needs longer.
    const settle = async () => {
      const t0 = (await this.self()).tick;
      return (await this.until(() => this.self(), (x) => x.tick >= t0 + 6, 800, 10)).value.selected;
    };
    let selected = await settle();
    if (selected === null) {
      // Nothing there, or the game ignored the first mouse move after the client joined (measured: it needs a second
      // move before it selects anything). Jiggle once and look again.
      await this.moveMouse({ x: screen.x + 2, y: screen.y + 1 });
      await this.moveMouse(screen);
      selected = await settle();
    }
    return { ok: true, screen, selected };
  }

  /**
   * The last check before a click or a key that acts under the cursor. The camera follows the character, which may have
   * moved since the mouse was put there (a walk that has just stopped, a belt under the feet, a push), so the point to
   * click is worked out again from where it is now. `screen` is where the mouse is, `at` the world point it is meant for.
   * An entity must be the selected one; a tile, while the mouse is still over it, must not have another tile's belt
   * selected when a belt is in the hand. When that does not hold the mouse is moved once more; then nothing is clicked.
   */
  async aim(at: Pos, screen: Pos, meant: Meant): Promise<Result<{ screen: Pos }>> {
    type Aim = View & { tick: number; scale: number; moving?: boolean; selected?: SelfState['selected'] };
    const read = (): Promise<Aim> => senses.query(this.bridge, AIM, { player: this.name });
    for (let attempt = 0; ; attempt++) {
      let now = await read();
      if (now.moving) {
        const stopped = await this.until(read, (x) => !x.moving, 600, 20);
        if (!stopped.held) return { ok: false, reason: 'still walking: nothing clicked' };
        now = stopped.value;
      }
      const fresh = this.toScreen(at, now);
      if (!this.onScreen(fresh)) return { ok: false, reason: 'off screen: nothing clicked' };
      // The GUI takes a click there; a caller walks so that the target is clear of it (standForClick).
      if (inGuiBand(fresh, await this.guiRects(now.scale))) return { ok: false, reason: 'off screen (under the hotbar or the side panel): nothing clicked' };
      const over = dist(this.toWorld(screen, now), at) <= AIM_OFF;
      const s = now.selected ?? null;
      const good = 'entity' in meant
        ? s?.name === meant.entity.name && dist(s.position, meant.entity.position) < 0.01
        // A tile: after one correction a drift that is left (a fast belt) is covered by the fresh point, but never
        // with a belt in the hand while another tile's belt is under the mouse.
        : (over || attempt > 0) && !(meant.belt && s && BELT_TYPES.includes(s.type) && dist(s.position, meant.tile) > 0.75);
      if (good) return { ok: true, screen: fresh };
      if (attempt > 0) return { ok: false, reason: 'the cursor is not on the target: nothing clicked', selected: s };
      screen = fresh;
      await this.moveMouse(screen);
      await this.until(read, (x) => x.tick >= now.tick + 6, 800, 10);
    }
  }

  /**
   * Hovers an entity and checks the game selected exactly it (by name and position). The cursor goes on the
   * entity's position first. In a forest a neighbour's selection box (a tree's reaches about 2 tiles above its
   * position) can cover that point and win, so when another entity is selected the cursor tries points around
   * and above the target until the target itself is selected.
   */
  async select(e: { name: string; position: Pos }, attempt = 0): Promise<Result<{ screen: Pos; at: Pos }>> {
    const is = (h: SelfState['selected']) => h?.name === e.name && dist(h.position, e.position) < 0.01;
    // An open GUI covers the cursor: nothing in the world can be selected through it.
    const gui = (await this.self()).opened;
    if (gui !== 'none') return { ok: false, reason: `a GUI is open (${gui}): close it first` };
    if (attempt > 0) { // second try: other points on the entity than the first try used (a neighbour may cover the first)
      let last: SelfState['selected'] = null;
      for (const [dx, dy] of [...SELECT_OFFSETS.slice(4), ...SELECT_OFFSETS.slice(0, 4)]) {
        const at = { x: e.position.x + dx, y: e.position.y + dy };
        const h = await this.hover(at);
        if (!h.ok) continue;
        last = h.selected;
        if (is(h.selected)) return { ok: true, screen: h.screen, at };
      }
      return { ok: false, reason: 'not selectable', selected: last };
    }
    // The view takes up to a second to settle after a walk (longer on a freshly joined client): until then the
    // cursor lands beside the target. So keep hovering the position for a while, longer while nothing is selected.
    const t0 = Date.now();
    const r = await this.until(
      () => this.hover(e.position),
      (h) => !h.ok || is(h.selected) || (h.selected !== null && Date.now() - t0 > 700),
      1800,
    );
    if (!r.value.ok) return r.value;
    if (is(r.value.selected)) return { ok: true, screen: r.value.screen, at: e.position };
    let last = r.value.selected;
    for (const [dx, dy] of SELECT_OFFSETS) {
      const at = { x: e.position.x + dx, y: e.position.y + dy };
      const h = await this.hover(at);
      if (!h.ok) continue;
      last = h.selected;
      if (is(h.selected)) return { ok: true, screen: h.screen, at };
    }
    return { ok: false, reason: 'not selectable', selected: last };
  }

  // ---------- mining ----------

  /**
   * Mines one entity (tree, rock, ore tile, building) by holding the right mouse button on it.
   * Walks into reach first (verified with the game's own reach check). Done when the entity is
   * gone or `want` items in total have been added to the inventory (default 1; ore tiles stay, so
   * with a larger want one hold mines the same tile again and again). The position may be off by up
   * to half a tile (a rounded coordinate): the nearest entity of that name there is mined.
   * alike: when a fully grown plant of the same name covers the target, that one is mined; instead says where it stood.
   */
  async mine(target: { name: string; position: Pos }, timeoutMs = 15000, want = 1, o: { alike?: boolean } = {}): Promise<Result<{ gained: Record<string, number>; instead?: Pos; /** A body the bag had no room for all of. */ left?: machines.BodyHolds; why?: string } & Losses>> {
    if (target.name === 'gun-turret') this.seenTurrets?.clear();
    const me = await this.self();
    if (!me.reach) return { ok: false, reason: await this.noCharacter() };
    // An open GUI covers the cursor and the world action would fail as "not selectable": close it, as a player would.
    if (me.opened !== 'none') {
      const g = await this.closeGui();
      if (!g.ok) return { ok: false, reason: `a GUI is open (${me.opened}) and would not close` };
    }
    const find = () => this.nearby(0.6, { center: target.position, names: [target.name], limit: 1, reach: true });
    let [e] = await find();
    if (!e) return { ok: false, reason: 'not found' };
    // Plants (yumako tree, jellystem) are mined from the reach of trees; from farther off was not tried.
    // Measured: hand-mining trees, rocks and ore needs the resource reach (2.7 tiles, to the
    // entity's box); other entities use the normal reach (10).
    const natural = ['resource', 'tree', 'plant', 'simple-entity'].includes(e.type);
    const half = Math.min(e.box.right_bottom.x - e.box.left_top.x, e.box.right_bottom.y - e.box.left_top.y) / 2;
    for (const slack of [0.5, 1.2]) {
      if (e.reachable) break;
      const tol = Math.max(0.3, (natural ? me.reach.resource : me.reach.reach) + half - slack);
      await this.walkTo(e.position, tol, timeoutMs);
      [e] = await find();
      if (!e) return { ok: false, reason: 'not found' };
    }
    if (!e.reachable) return { ok: false, reason: 'out of reach' };
    // The reach (10 tiles) is longer than half the screen is high: in reach can still be off the screen.
    if (!natural) { const st = await this.standForClick(e.position, me.reach.reach); if (!st.ok) return st; }
    const asked = e.position;
    const instead = () => (dist(e!.position, asked) < 0.01 ? {} : { instead: { x: e!.position.x, y: e!.position.y } });
    /** With alike: what is selected becomes the target when it is a grown plant of the same name in reach. */
    const adopt = async (s: SelfState['selected'] | undefined): Promise<boolean> => {
      if (!o.alike || s?.name !== e!.name) return false;
      const [x] = await this.nearby(0.1, { center: s.position, names: [s.name], limit: 1, reach: true });
      if (!x?.reachable || !x.minable || (x.grown ?? 0) < 100) return false;
      e = x;
      return true;
    };
    /** The same with what the cursor meets at a point. */
    const takeAlike = async (at: Pos): Promise<boolean> => {
      const h = o.alike ? await this.hover(at) : undefined;
      if (!h?.ok || !(await adopt(h.selected))) return false;
      sel = { ok: true, screen: h.screen, at };
      return true;
    };
    let sel = await this.select(e);
    if (!sel.ok && !(await takeAlike(e.position))) return sel;
    if (!sel.ok) return sel;
    if (e.name === machines.BODY) { // held down on a full bag it would only wait out the timeout
      const full = await this.noRoomToMine(e);
      if (full) return { ok: false, reason: full, ...(await this.bodyLeft()) };
    }
    const before = sum((await this.self()).inventory);
    const total = (inv: { name: string; count: number }[]) => Object.values(gained(inv)).reduce((a, n) => a + n, 0);
    const gained = (inv: { name: string; count: number }[]) => {
      const out: Record<string, number> = {};
      for (const [n, c] of sum(inv)) if (c > (before.get(n) ?? 0)) out[n] = c - (before.get(n) ?? 0);
      return out;
    };
    let inv = [...before].map(([name, count]) => ({ name, count })); // the bag as last read
    const isTarget = (s: { name: string; position: Pos }) => s.name === e.name && dist(s.position, e.position) < 0.01;
    // What stands round the target, to tell afterwards whether anything else went.
    const middle = e.position; // alike changes e: the place looked at stays the same
    const around = () => this.nearby(AROUND, { center: middle, resources: false, limit: 200 });
    const stood = await around();
    const seen: { name: string; position: Pos }[] = []; // other things the game had selected while the button was down
    /** What else is gone now: ours when it was under the cursor or its item came into the bag, else only maybe. */
    const also = async (why?: string): Promise<{ why?: string } & Losses> => {
      const key = (x: { name: string; position: Pos }) => `${x.name} ${x.position.x} ${x.position.y}`;
      let now: Set<string>;
      try { now = new Set((await around()).map(key)); } catch { return { why: [why, 'whether anything else was mined could not be read: look at what stands round the target'].filter(Boolean).join('; ') }; }
      const got = gained(inv), under = new Set(seen.map(key));
      const lost = stood.filter((x) => !isTarget(x) && !now.has(key(x)));
      const ours = new Set(lost.filter((x) => under.has(key(x)) && !passes(x)));
      // Items in the bag beyond what the target itself and the neighbours above account for.
      const spare = new Map(Object.entries(got));
      const take = (name: string) => spare.set(name, (spare.get(name) ?? 0) - 1);
      if (!now.has(key(e))) take(e.name);
      for (const x of ours) take(x.name);
      for (const x of lost) if (!ours.has(x) && (spare.get(x.name) ?? 0) > 0) { ours.add(x); take(x.name); }
      const out: Losses = {}, said: string[] = why ? [why] : [];
      const tell = (k: keyof Losses, list: typeof lost, text: (names: string) => string) => {
        if (!list.length) return;
        out[k] = list.map((x) => ({ name: x.name, x: x.position.x, y: x.position.y }));
        said.push(text(out[k].map((m) => `${m.name} at ${m.x}, ${m.y}`).join('; ')));
      };
      tell('also_mined', [...ours], (n) => `also mined, not asked for: ${n}. Put it back`);
      tell('maybe_mined', lost.filter((x) => !ours.has(x) && !passes(x) && !GHOSTS.includes(x.name)), (n) => `gone since mining began, and may have been mined: ${n}`);
      return { ...(said.length ? { why: said.join('; ') } : {}), ...out };
    };
    // Items count as done only where the thing stays when mined (an ore tile, a body): anything else is done when it is gone,
    // or an item from a neighbour would end it as a success.
    const byItems = e.type === 'resource' || e.name === machines.BODY;
    /** The target can go just after the last look at it, as another thing comes under the cursor: then it was mined. */
    const went = async () => {
      if ((await this.nearby(0.1, { center: e.position, names: [e.name], limit: 1 })).length) return undefined;
      const after = await this.until(async () => (inv = (await this.self()).inventory), (i) => Object.keys(gained(i)).length > 0, 500);
      return { ok: true as const, gained: gained(after.value), ...instead(), ...(await also()) };
    };
    const t0 = Date.now();
    for (let press = 1; ;) {
      const aimed = await this.aim(sel.at, sel.screen, { entity: e });
      if (!aimed.ok) {
        if (o.alike && press <= PRESSES && !(await went()) && (await takeAlike(sel.at))) { press++; continue; }
        if (passes((aimed as { selected?: { type?: string } }).selected) && Date.now() - t0 < timeoutMs) { await new Promise((r) => setTimeout(r, 100)); continue; }
        return (await went()) ?? { ...aimed, ...(await also()) };
      }
      await this.moveMouse(aimed.screen);
      const v = await this.view();
      let at = aimed.screen, down = true;
      const release = async () => {
        if (!down) return;
        await this.letGo([{ op: 'mouse_button', button: MOUSE.right, down: false }]);
        down = false;
      };
      let other: { name: string; type?: string; position: Pos } | undefined;
      await this.call({ op: 'mouse_button', button: MOUSE.right, down: true });
      try {
        // The game starts mining within a moment. If the character is not mining and nothing came in after
        // 2.5 s the tile is out of reach, blocked or empty: say so at once instead of waiting out the timeout.
        const p0 = Date.now();
        const r = await this.until(
          async () => {
            const s = await this.self();
            const there = async () => (await this.nearby(0.1, { center: e.position, names: [e.name], limit: 1 })).length > 0;
            // Another thing under the cursor: let go before reading anything else, a belt is mined in 0.2 s. A plant takes 1 s: time to see whether it is as good.
            const wrong = s.selected && !isTarget(s.selected) && !(o.alike && s.selected.name === e.name && (await there()) && (await adopt(s.selected))) ? s.selected : undefined;
            if (wrong) { await release(); seen.push(wrong); }
            const gone = !(await there());
            if (gone) await release(); // held on, it would mine what the cursor meets next
            else if (wrong) other = wrong;
            else if (s.position) { // a belt carries the character and the camera with it: the cursor stays on the target
              const p = this.toScreen(sel.ok ? sel.at : e.position, { ...v, position: s.position });
              if (dist(p, at) > 2) await this.moveMouse((at = p));
            }
            return { inv: (inv = s.inventory), mining: s.mining.mining, gone };
          },
          (s) => s.gone || !!other || (byItems && total(s.inv) >= want) || (!s.mining && Date.now() - p0 > 2500 && Object.keys(gained(s.inv)).length === 0),
          Math.max(0, timeoutMs - (Date.now() - t0)),
          want > 1 ? 60 : 20,
        );
        await release();
        if (!r.held) return { ok: false, reason: (await this.noRoomToMine(e)) ?? 'timeout', gained: gained(r.value.inv), ...(e.name === machines.BODY ? await this.bodyLeft() : {}), ...(await also()) };
        if (!other) {
          if (!r.value.gone && !(byItems && total(r.value.inv) >= want) && !r.value.mining) {
            const full = await this.noRoomToMine(e);
            if (e.name === machines.BODY) return { ok: false, reason: full ?? 'the body was not emptied: use take_from on it with count 0 and no item', gained: gained(r.value.inv), ...(await this.bodyLeft()), ...(await also()) };
            return { ok: false, reason: full ?? 'not mining: the tile is out of reach, blocked or used up; walk closer or pick another tile', gained: gained(r.value.inv), ...(await also()) };
          }
          // The entity can vanish a tick before its products land in the inventory.
          const after = await this.until(async () => (inv = (await this.self()).inventory), (i) => Object.keys(gained(i)).length > 0, 500);
          if (e.name === machines.BODY && !r.value.gone) {
            const left = await this.bodyLeft();
            if ('left' in left) return { ok: true, gained: gained(after.value), ...left, ...(await also(BODY_LEFT)) };
          }
          return { ok: true, gained: gained(after.value), ...instead(), ...(await also()) };
        }
      } catch (e) {
        if (!(e instanceof Cancelled)) throw e;
        await release();
        return { ok: false, reason: e.message, interrupted: e.why, gained: gained(inv), ...(await also()) };
      } finally {
        await release();
      }
      // The pointer goes back on the target and the button down again, a few times at most.
      // What moves by itself passes: it uses up no press, only time.
      const blocked = async () => {
        const done = await went();
        if (done) return done;
        const where = (await this.onBelt().catch(() => false)) ? 'Stand somewhere else (not on a belt) and call again' : 'Call again, from another side if it stays';
        return { ok: false as const, reason: `${other!.name} at ${other!.position.x}, ${other!.position.y} is under the cursor instead of ${e.name}: stopped, the button is up. ${where}`, gained: gained(inv), ...(await also()) };
      };
      const passing = passes(other);
      if (passing ? Date.now() - t0 >= timeoutMs : press++ >= PRESSES) return blocked();
      if (o.alike) {
        const done = await went();
        if (done) return done;
        if (await takeAlike(sel.at)) continue;
      }
      let again = await this.select(e);
      while (!again.ok && passes((again as { selected?: { type?: string } }).selected) && Date.now() - t0 < timeoutMs) {
        await new Promise((r) => setTimeout(r, 100));
        again = await this.select(e);
      }
      if (!again.ok) return blocked();
      sel = again;
    }
  }

  /** Whether the character stands on a belt, which carries it and the cursor along. */
  private async onBelt(): Promise<boolean> {
    const me = (await this.self()).position;
    const near = await this.nearby(1, { center: me, types: BELT_TYPES, resources: false, limit: 9 });
    return near.some((b) => Math.floor(b.position.x) === Math.floor(me.x) && Math.floor(b.position.y) === Math.floor(me.y));
  }

  // ---------- chat ----------

  /** Opens the console line, types text, sends it with Return. */
  async chat(text: string): Promise<Result> {
    await this.tap('toggle-console');
    try {
      await new Promise((r) => setTimeout(r, 150));
      await this.type(text);
      await new Promise((r) => setTimeout(r, 50));
      await this.tap('Return');
    } catch (e) {
      if (e instanceof Cancelled) await cleanup(() => this.tap('toggle-menu')); // the open console line would take every later key; no sense shows it
      throw e;
    }
    return { ok: true };
  }

  // ---------- GUIs ----------

  private async layout() {
    const s = await this.self();
    const key = `${this.window.w}x${this.window.h}@${s.scale}`;
    return GUI_LAYOUTS[key] ?? null;
  }

  async openInventory(): Promise<Result> {
    if ((await this.self()).opened === 'controller') return { ok: true };
    await this.closeGui();
    await this.tap('open-character-gui');
    const r = await this.until(() => this.self(), (s) => s.opened === 'controller', 1500);
    return r.held ? { ok: true } : { ok: false, reason: 'inventory did not open', opened: r.value.opened };
  }

  /** Closes the game's own menu when a stray Escape opened it: it hides from self() and takes every key. Escape goes back one level a press. */
  async closeMenu(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      const open = await this.coveringWindows().catch(() => null);
      if (!open?.some(isMenu)) return;
      await this.tap('toggle-menu');
      await new Promise((r) => setTimeout(r, 450));
    }
  }

  /** Closes whatever GUI is open (Escape leaves a focused text box first, then closes the GUI). */
  async closeGui(): Promise<Result> {
    await this.closeMenu();
    for (let i = 0; i < 3; i++) {
      if ((await this.self()).opened === 'none') return { ok: true };
      await this.tap('toggle-menu');
      // a cold client can take about a second to close a GUI the first time: wait for it before pressing again
      await this.until(() => this.self(), (s) => s.opened === 'none', 700, 40);
    }
    const s = await this.self();
    return s.opened === 'none' ? { ok: true } : { ok: false, reason: 'gui still open', opened: s.opened };
  }

  /**
   * Puts the cursor back into the inventory (Q). A full bag takes nothing: a blueprint or planner is then dropped on the ground
   * (note says so, or that the map was closed for it), anything else stays in the hand.
   */
  async clearCursor(): Promise<Result<{ note?: string }>> {
    const held = (await this.self()).cursor;
    if (!held) return { ok: true };
    let full = false, closed = false;
    for (let i = 0; i < 2 && !full; i++) {
      await this.tap('clear-cursor');
      if ((await this.until(() => this.self(), (s) => !s.cursor, 1000)).held) return { ok: true, ...(closed ? { note: 'the map was closed for it' } : {}) };
      const free = await this.freeSlots().catch(() => undefined);
      full = free === 0;
      if (full && planIn(held.name)) return this.dropPlan(held.name);
      if (free === undefined && planIn(held.name) && (await this.self()).render_mode !== 'game') { closed = (await this.closeMap()).ok; continue; } // the bag cannot be read, nor a thing dropped, with the map open
      await this.closeMenu(); // the key did nothing: the game menu may have it
    }
    return { ok: false, reason: full ? `cursor not cleared: your hand holds ${held.count} ${held.name} and ${BAG_FULL}` : 'cursor not cleared' };
  }

  /** Drops the blueprint or planner in the hand on the nearest free ground (Z): over a belt or a chest it would go in there. One try. */
  private async dropPlan(name: string): Promise<Result<{ note: string }>> {
    const fail = (why: string) => ({ ok: false as const, reason: `cursor not cleared: the bag is full, so Q cannot put the ${name} away, and ${why}: walk to open ground and call again` });
    let s = await this.self();
    const open = s.render_mode !== 'game' || s.opened !== 'none';
    if (s.render_mode !== 'game' && !(await this.closeMap()).ok) return fail('the map did not close');
    if (open && !(await this.closeGui()).ok) return fail('a window did not close');
    const v = await this.view(), me = v.position;
    const things = (await this.nearby(8, { resources: false })).filter((e) => e.name !== 'item-on-ground'), { water } = await senses.obstacles(this.bridge, this.name, me, 8);
    const free = (p: Pos) => !things.some(({ box: b }) => b && p.x > b.left_top.x - 0.5 && p.x < b.right_bottom.x + 0.5 && p.y > b.left_top.y - 0.5 && p.y < b.right_bottom.y + 0.5)
      && !water.some(([x, y]) => p.x > x! - 0.5 && p.x < x! + 1.5 && p.y > y! - 0.5 && p.y < y! + 1.5);
    const spot = DROP_SPOTS.map((d) => ({ x: me.x + d.x, y: me.y + d.y })).find((p) => Math.abs(p.y - me.y) * this.ptsPerTile(v) < this.window.h / 3 && free(p));
    if (!spot) return fail('no free ground is near to drop it');
    await this.moveMouse(this.toScreen(spot, v));
    await new Promise((r) => setTimeout(r, 150)); // the hover follows a few frames later
    s = await this.self();
    if (s.cursor?.name !== name) return s.cursor ? fail(`the hand holds ${s.cursor.name} now`) : { ok: true, note: `the ${name} is gone from the hand` };
    await this.tap('drop-cursor');
    if ((await this.until(() => this.self(), (n) => !n.cursor, 1000)).held) return { ok: true, note: `the bag was full: the ${name} was dropped on the ground` };
    return fail('it could not be dropped here');
  }

  /** Deletes a blueprint of this name from the bag as a player does: a right click on it opens its window, a click on the red bin there deletes it. ok when there is none. */
  async binBlueprint(label: string): Promise<Result> {
    const look = async (): Promise<{ n: number; slot?: number; open: boolean }> => senses.query(this.bridge, BLUEPRINT_NAMED, { player: this.name, label });
    const { slot, n } = await look();
    if (!slot) return { ok: true };
    try {
      const o = await this.openInventory();
      if (!o.ok) return o;
      const f = await this.guiSlot(null, 'character', slot);
      if (!f.ok) return f;
      await this.click(f.at, MOUSE.right);
      if (!(await this.until(look, (l) => l.open, 1000)).held) return { ok: false, reason: 'its window did not open' };
      const t = await this.until(() => readTree(this.bridge, this.window.pxPerPt), (x) => !!x && !!blueprintBin(x), 1000);
      if (!t.held) return { ok: false, reason: 'the bin was not found in its window: clicked nothing' };
      await this.click(centre(blueprintBin(t.value!)!));
      const gone = await this.until(look, (l) => l.n < n, 1000);
      return gone.held ? { ok: true } : { ok: false, reason: 'the click on the bin did not delete it' };
    } finally { await this.closeGui().catch(() => {}); }
  }

  /** Takes a whole stack of item into the hand by clicking its slot in the character screen: the first, or the one of least cost. */
  async pickItem(item: string, cost?: (count: number) => number): Promise<Result<{ count: number }>> {
    const s = await this.self();
    if (s.cursor?.name === item) return { ok: true, count: s.cursor.count };
    if (s.cursor) { const c = await this.clearCursor(); if (!c.ok) return c; }
    const slots: [number, string, number][] = await senses.query(this.bridge, SLOTS, { player: this.name });
    const mine = slots.filter(([, n]) => n === item);
    const slot = cost ? mine.reduce<(typeof mine)[0] | undefined>((a, b) => (a && cost(a[2]) <= cost(b[2]) ? a : b), undefined) : mine[0];
    if (!slot) return { ok: false, reason: 'not in inventory' };
    const o = await this.openInventory();
    if (!o.ok) return o;
    const f = await this.guiSlot(null, 'character', slot[0]); // where the window is now, read from the screen
    if (!f.ok) return f;
    const at = f.at;
    await this.click(at);
    const r = await this.until(() => this.self(), (x) => !!x.cursor, 800);
    if (r.value.cursor?.name !== item) {
      if (r.value.cursor) await this.putBack(at); // wrong item: put it back where it was
      return { ok: false, reason: 'layout mismatch', got: r.value.cursor?.name ?? null, at };
    }
    return { ok: true, count: r.value.cursor.count };
  }

  /**
   * Takes the stack of item from the weapon's ammunition slot into the hand: the HUD's bottom-left slots (two rows of three: guns, then
   * ammunition) are always on screen; a left click on the slot picks its stack up, as a player does. Where the slot is comes from the
   * game's GUI tree (the slots under ToolEquipTable). Verified by the cursor.
   */
  async takeFromAmmoSlot(item: string, index?: number): Promise<Result<{ count: number }>> {
    const s = await this.self();
    if (s.cursor?.name === item) return { ok: true, count: s.cursor.count };
    const slots: [number, string, number][] = await senses.query(this.bridge, AMMO_SLOTS, { player: this.name });
    const slot = slots.find(([i, n]) => n === item && (index === undefined || i === index));
    if (!slot) return { ok: false, reason: 'not in inventory' };
    if (s.cursor) { const c = await this.clearCursor(); if (!c.ok) return c; }
    const found = await this.ammoSlotAt(slot);
    if (!found.ok) return found;
    const at = found.at;
    await this.click(at);
    const r = await this.until(() => this.self(), (x) => !!x.cursor, 800);
    if (r.value.cursor?.name !== item) {
      if (r.value.cursor) await this.putBack(at);
      return { ok: false, reason: 'layout mismatch', got: r.value.cursor?.name ?? null, at };
    }
    return { ok: true, count: r.value.cursor.count };
  }

  /** Where the HUD's ammunition slot is, the window closed first: a window may cover it. */
  private async ammoSlotAt([index, item, count]: [number, string, number]): Promise<Result<{ at: Pos }>> {
    const c = await this.closeGui();
    if (!c.ok) return c;
    const t = await readTree(this.bridge, this.window.pxPerPt);
    const hud = t?.widgets.filter((w) => w.cls === 'InventoryGuiSlot' && t.widgets[w.parent].cls === 'ToolEquipTable') ?? [];
    const ys = [...new Set(hud.map((w) => w.rect.y))].sort((a, b) => a - b);
    const row = ys.length === 2 ? hud.filter((w) => w.rect.y === ys[1]).sort((a, b) => a.rect.x - b.rect.x) : [];
    const w = row[index - 1];
    if (!w) return { ok: false, reason: `your ${count} ${item} are in your weapon's ammo slot but its place on the screen was not found: clicked nothing` };
    return { ok: true, at: centre(w.rect) };
  }

  private async ammoSlots(): Promise<[number, string, number][]> {
    const slots = await senses.query(this.bridge, AMMO_SLOTS, { player: this.name });
    return Array.isArray(slots) ? slots : [];
  }

  /**
   * Fills the slot of the gun in hand to GUN_RESERVE: the magazines are taken up from another ammunition slot or the bag and put
   * in with right clicks, one each, the rest back where it came from. A kind already in the slot stays; an empty slot takes item,
   * else any magazine carried. Another kind of ammunition there is left alone. loaded says how many went in.
   */
  async loadGun(item?: string): Promise<Result<{ loaded: number }>> {
    const gun = Number(await senses.query(this.bridge, SELECTED_GUN, { player: this.name }));
    let loaded = 0;
    // each round fills the gun or uses a source up; the cap is for a click that does nothing
    for (let round = 0; round < 4; round++) {
      const slots = await this.ammoSlots();
      const [, kind, have] = slots.find(([i]) => i === gun) ?? [gun, undefined, 0];
      if (have >= GUN_RESERVE || (kind && !MAGAZINES.includes(kind))) break;
      let from: { kind: string; slot?: [number, string, number] } | undefined;
      for (const k of kind ? [kind] : [...new Set([...(item ? [item] : []), ...MAGAZINES])].filter((k) => MAGAZINES.includes(k))) {
        const slot = slots.find(([i, n]) => i !== gun && n === k);
        if (slot || (await this.held(k))) { from = { kind: k, slot }; break; }
      }
      if (!from) break;
      const n = GUN_RESERVE - have;
      let source: Pos | undefined;
      try {
        if (from.slot) {
          const s = await this.ammoSlotAt(from.slot);
          if (!s.ok) return s;
          source = s.at;
        }
        const taken = from.slot ? await this.takeFromAmmoSlot(from.kind, from.slot[0]) : await this.pickItem(from.kind);
        if (!taken.ok) return taken;
        const at = await this.ammoSlotAt([gun, from.kind, have]);
        if (!at.ok) return at;
        const placed = async () => taken.count - ((await this.self()).cursor?.count ?? 0);
        const want = Math.min(n, taken.count);
        await this.rightClicks(at.at, want, placed, want);
        const put = await placed();
        loaded += put;
        if (!put) return { ok: false, reason: `the ${from.kind} did not go into your gun's slot` };
      } finally {
        // Also in a stopped call. Back into its own slot: with a full bag there is nowhere else for it.
        await cleanup(async () => {
          try { if (source && (await this.self()).cursor) await this.putBack(source); } catch { /* the hand is cleared all the same */ }
          await this.clearCursor().catch(() => {});
          await this.closeGui().catch(() => {});
        }, FINISH_MS);
      }
    }
    return { ok: true, loaded };
  }

  /**
   * Moves magazines (any ammunition) from the weapon's ammunition slots into the main inventory, as far as a call that hands out
   * count of item to each of targets needs them there (no count: one stack). The gun in hand is filled to GUN_RESERVE first and
   * those stay in it, whatever the count: the call then hands out less. Shift+click on the HUD slot moves a whole stack; the slot
   * that keeps the reserve is taken up, the reserve put back with right clicks and the rest dropped into a free bag slot.
   * With a full bag and none of item in it, one slot's stack (less the reserve) stays in the hand instead (inHand): the caller
   * gives it from there, and returnBorrowed puts the rest back.
   * kept says what the gun holds, when something was looked for in the slots. Verified by the bag.
   */
  private async handOut(item: string, count: number | undefined, targets = 1): Promise<Result<{ kept?: string; inHand?: boolean }>> {
    // Also after a call that was stopped with the gun's stack taken up. A failed load does not stop the hand-out.
    await this.loadGun(MAGAZINES.includes(item) ? item : undefined);
    const all = await this.ammoSlots();
    const mine = all.filter(([, n]) => n === item);
    if (!mine.length) return { ok: true };
    const bag = await this.held(item);
    const want = count === undefined ? await this.stackSize(item) : count * targets;
    if (bag >= want) return { ok: true };
    const total = mine.reduce((s, [, , c]) => s + c, 0);
    const selected = Number(await senses.query(this.bridge, SELECTED_GUN, { player: this.name }));
    const inGun = all.find(([i]) => i === selected);
    const gun = !inGun || inGun[1] === item ? selected : 0;
    const reserve = gun ? Math.min(total, GUN_RESERVE) : 0;
    const need = Math.min(want - bag, total - reserve);
    if (need < 1) return bag ? { ok: true, ...(inGun ? { kept: `${inGun[2]} ${item} stay in your own gun` } : {}) } : { ok: false, reason: `only ${total} ${item}, and your own gun keeps ${GUN_RESERVE}: none to hand out` };
    let owed = reserve, got = 0;
    // The gun's own slot keeps the reserve first, and is touched last.
    const order = [...mine].sort((a, b) => Number(b[0] === gun) - Number(a[0] === gun))
      .map((slot) => { const keep = Math.min(owed, slot[2]); owed -= keep; return { slot, keep }; }).reverse();
    for (const { slot, keep } of order) {
      if (got >= need) break;
      if (keep >= slot[2]) continue;
      const moved = keep ? await this.unslotPart(slot, keep) : await this.unslotAll(slot);
      if (!moved.ok) {
        // A full bag: what is there of it goes first; with none of it, it is given straight from the hand.
        if (!moved.reason.startsWith('your bag is full') || sum((await this.self()).inventory).get(item)) return moved;
        return this.takeInHand(slot, keep);
      }
      got = (await this.held(item)) - bag;
    }
    const left = gun ? (await this.ammoSlots()).find(([i, n]) => i === gun && n === item)?.[2] : 0;
    return { ok: true, ...(left ? { kept: `${left} ${item} stay in your own gun` } : {}) };
  }

  /** The ammunition slot whose stack is in the hand because the bag is full: what is left of it goes back there. */
  private borrowed?: [number, string, number];

  /** All but keep of one ammunition slot into the hand, and it stays there. */
  private async takeInHand(slot: [number, string, number], keep: number): Promise<Result<{ inHand: boolean }>> {
    const [index, item] = slot;
    this.borrowed = slot;
    // already in the hand: unslotPart put the reserve back and could not empty the hand
    if ((await this.self()).cursor?.name !== item) {
      const at = await this.ammoSlotAt(slot);
      if (!at.ok) return at;
      const taken = await this.takeFromAmmoSlot(item, index);
      if (!taken.ok) return taken;
      if (keep) await this.rightClicks(at.at, keep, async () => taken.count - ((await this.self()).cursor?.count ?? 0), keep);
    }
    return { ok: true, inHand: true };
  }

  private async returnBorrowed(): Promise<void> {
    const slot = this.borrowed;
    if (!slot) return;
    this.borrowed = undefined;
    await cleanup(async () => {
      try {
        const hand = (await this.self()).cursor;
        if (hand?.name !== slot[1]) return;
        const at = await this.ammoSlotAt([slot[0], slot[1], hand.count]);
        if (at.ok) await this.putBack(at.at);
      } catch { /* clearCursor below is the last try */ }
      await this.clearCursor().catch(() => {});
    }, FINISH_MS);
  }

  /** Shift+click on an ammunition slot: its stack moves to the main inventory, with no window open. */
  private async unslotAll(slot: [number, string, number]): Promise<Result> {
    const c = await this.clearCursor();
    if (!c.ok) return c;
    const at = await this.ammoSlotAt(slot);
    if (!at.ok) return at;
    const before = await this.held(slot[1]);
    await this.modClicks('Left Shift', [at.at]);
    const r = await this.until(() => this.held(slot[1]), (n) => n > before, 800);
    // held counts bag and hand only, so a rise is what left the slot
    return r.held ? { ok: true } : { ok: false, reason: (await this.freeSlots()) === 0 ? BAG_FULL : `the ${slot[1]} did not leave the ammo slot` };
  }

  /** All but keep of one ammunition slot into the main inventory, by the hand. */
  private async unslotPart(slot: [number, string, number], keep: number): Promise<Result> {
    const [index, item] = slot;
    const at = await this.ammoSlotAt(slot);
    if (!at.ok) return at;
    try {
      const taken = await this.takeFromAmmoSlot(item, index);
      if (!taken.ok) return taken;
      const hand = async () => (await this.self()).cursor?.count ?? 0;
      await this.rightClicks(at.at, keep, async () => taken.count - (await hand()), keep);
      const size = Number(await senses.query(this.bridge, MAIN_SIZE, { player: this.name }));
      const used = new Set((await this.bagSlots()).map(([i]) => i));
      const free = Array.from({ length: size }, (_, i) => i + 1).find((i) => !used.has(i));
      if (free === undefined) return { ok: false, reason: BAG_FULL };
      const o = await this.openInventory();
      if (!o.ok) return o;
      const to = await this.guiSlot(null, 'character', free);
      if (!to.ok) return to;
      if (!(await this.putBack(to.at))) return { ok: false, reason: `the ${item} did not go into the bag` };
      return { ok: true };
    } finally {
      // Also in a stopped call. With a full bag a stopped call puts the stack back into its slot: it has nowhere else to go.
      const stopped = !!inputStop();
      await cleanup(async () => {
        await this.clearCursor().catch(() => {});
        try { if (stopped && (await this.self()).cursor) await this.putBack(at.at); } catch { /* the hand stays as it is */ }
        await this.closeGui().catch(() => {});
      }, FINISH_MS);
    }
  }

  /** The direction the build cursor holds, as far as this Player knows (R turns it; picking a fresh stack resets it to north). */
  private hand: { item: string; dir: number } | null = null;

  /**
   * Builds item at a world position: picks it from the inventory, closes the GUI, walks into
   * build reach, turns the cursor with R to the wanted direction, hovers and left-clicks; verified by the
   * entity appearing there and (for a rotatable entity) facing the wanted direction. When it faces another way
   * (the held direction was not what was assumed) the placed entity is turned with R, as a player would.
   * Without a direction the cursor keeps whatever it holds. A red spot comes back with what is in the way.
   * walk false: takes no step; a spot that cannot be clicked from here is 'out of reach'.
   */
  async place(item: string, pos: Pos, opts: { keepCursor?: boolean; direction?: Facing; walk?: boolean } = {}): Promise<Result<{ entity: Entity; direction?: Facing; pipes?: string; tile?: LaidTile; note?: string }>> {
    if (item === 'gun-turret') this.seenTurrets?.clear();
    const info: { name: string | false; type?: string | false; rot: boolean; eight?: boolean; pipes?: PipeSide[]; tile?: string | false } = await senses.query(this.bridge,
      `local p = prototypes.item[A.item] local r = p and p.place_result
      local pipes
      if r and r.type == 'fluid-turret' then
        for _, f in ipairs(r.fluidbox_prototypes) do for _, c in ipairs(f.pipe_connections) do
          if c.connection_type == 'normal' and c.positions and c.positions[1] then pipes = pipes or {} pipes[#pipes + 1] = {side = c.direction, x = c.positions[1].x, y = c.positions[1].y} end
        end end
      end
      local t = p and p.place_as_tile_result
      return helpers.table_to_json{tile = t and t.result.name or false, name = r and r.name or false, type = r and r.type or false, rot = r and r.supports_direction and true or false,
        eight = r and r.has_flag('building-direction-8-way') or false, pipes = pipes}`,
      { item });
    const entity = info.name || null;
    if (!entity) return info.tile ? this.layTile(item, info.tile, pos, opts) : { ok: false, reason: 'item cannot be placed' };
    if (opts.direction && !(opts.direction in DIR_NUM)) return { ok: false, reason: `unknown direction "${opts.direction}"` };
    const want = info.rot ? opts.direction : undefined;
    const me = await this.self();
    if (!me.reach) return { ok: false, reason: await this.noCharacter() };
    // The one way every part goes down by hand, whichever tool asks. A car is driven away again: no building.
    if (!/^(car|spider-vehicle)$/.test(info.type || '')) {
      const [guarded] = await guardedPlaces(this.bridge, this.name, [{ name: entity, position: pos }], me.render_mode === 'game' ? me.surface : undefined);
      if (guarded) return { ok: false, reason: `not built: ${pos.x}, ${pos.y} lies in ${guarded}` };
    }
    // A far target is walked toward first; a walk that fails there is not final: standForClick decides from where we stand.
    if (opts.walk !== false && !inClickReach({ x: pos.x - me.position.x, y: pos.y - me.position.y }, me.reach.build)) await this.walkTo(pos, me.reach.build - 2);
    const st = await this.standForClick(pos, me.reach.build, opts.walk !== false);
    if (!st.ok) return st;
    const at = (await this.self()).position; // reach is checked again after the move
    if (!inClickReach({ x: pos.x - at.x, y: pos.y - at.y }, me.reach.build)) return { ok: false, reason: 'out of reach', distance: dist(at, pos) };
    // A stack picked fresh starts facing north (measured); one already in the hand keeps what this Player turned it to.
    let known: number | null = !me.cursor || me.cursor.name !== item ? 0 : this.hand?.item === item ? this.hand.dir : null;
    // A better machine clicked onto the old one would swap it: that is upgrade's job, with its checks.
    const old: { name: string; new: string } | false = await senses.query(this.bridge, REPLACEABLE, { player: this.name, item, position: pos });
    if (old && old.new) return { ok: false, reason: upgradeHint(old.name, item) };
    const belt = BELT_TYPES.includes(info.type || '');
    // A belt clicked onto a standing belt turns it: only a caller that names a direction may ask for that.
    if (belt && !want) {
      const other = (await this.nearby(0.4, { center: pos, limit: 8 })).find((e) => BELT_TYPES.includes(e.type) && (known === null || e.direction !== known));
      if (other) return { ok: false, reason: `${other.name} facing ${dirOf(other.direction) ?? other.direction} stands there: give a direction to turn it`, entity: other };
    }
    const pick = await this.pickItem(item);
    if (!pick.ok) return pick;
    const c = await this.closeGui();
    if (!c.ok) return c;
    if (want && known !== null) {
      const step = info.eight ? 2 : 4, presses = pressesFor(known, DIR_NUM[want], step);
      for (let i = presses; i > 0; i--) await this.tap('rotate');
      known = (known + presses * step) % 16;
    }
    this.hand = known !== null ? { item, dir: known } : null;
    const standing = await this.nearby(0.5, { center: pos, names: [entity], limit: 1 }); // one there already (maybe another player's)?
    const n0 = await this.held(item);
    const h = await this.hover(pos);
    if (!h.ok) return h;
    const aimed = await this.aim(pos, h.screen, { tile: pos, belt });
    if (!aimed.ok) {
      if (!opts.keepCursor) { await this.clearCursor(); this.hand = null; }
      return aimed;
    }
    await this.click(aimed.screen);
    // Placed means the item count dropped, not that a machine of that name is there: it may have stood there before.
    const used = await this.until(() => this.held(item), (n) => n < n0, 1000);
    const r = used.held ? await this.until(() => this.nearby(0.5, { center: pos, names: [entity], limit: 1 }), (e) => e.length > 0, 1000) : { held: false, value: [] as Entity[] };
    if (!opts.keepCursor) { await this.clearCursor(); this.hand = null; }
    if (!used.held && standing.length) return { ok: false, reason: `occupied by an existing ${entity}`, entity: standing[0] };
    if (!r.held) {
      const why = await canPlace(this.bridge, this.name, [{ name: entity, position: pos, direction: want ?? (known === null ? 'north' : dirOf(known) ?? 'north') }]).catch(() => []);
      return { ok: false, reason: notPlaced(why[0]) };
    }
    let placed = r.value[0];
    if (want) {
      const got = facingName(placed.direction);
      // What the cursor really held; a pipe-to-ground in the hand turns round for the other end of the pair (measured, 2.1.28).
      if (got) this.hand = { item, dir: (placed.direction + (info.type === 'pipe-to-ground' ? 8 : 0)) % 16 };
      if (!(got && facingAccepted(entity, got, want))) {
        // Turning a placed entity needs an empty hand (R would turn the held item): a kept hand is not touched.
        if (opts.keepCursor) return { ok: false, reason: `placed facing ${got ?? placed.direction}, not ${want}; not turned because the hand is kept (use rotateEntity)`, entity: placed };
        const fix = await this.rotateEntity(placed, want);
        if (!fix.ok) return { ok: false, reason: `placed facing ${got ?? placed.direction}, turning it to ${want} failed: ${fix.reason}`, entity: placed };
        placed = fix.entity;
      }
    }
    const direction = facingName(placed.direction) ?? undefined;
    const pipes = info.pipes && direction && dirOf(placed.direction) ? pipeSides(info.pipes, placed.direction) : undefined;
    return { ok: true, entity: placed, direction, ...(pipes ? { pipes } : {}) };
  }

  /**
   * A tile item (landfill, soil, concrete): the same walk, pick and click, with the floor brush made 1 x 1 first. Verified by the
   * bag losing the item and the tile under the click reading differently. The `entity` returned is the tile itself, type 'tile'.
   */
  private async layTile(item: string, tile: string, pos: Pos, opts: { keepCursor?: boolean; walk?: boolean }): Promise<Result<{ entity: Entity; tile: LaidTile; note?: string }>> {
    const at = { x: Math.floor(pos.x) + 0.5, y: Math.floor(pos.y) + 0.5 };
    const me = await this.self();
    if (!me.reach) return { ok: false, reason: await this.noCharacter() };
    const [guarded] = await guardedPlaces(this.bridge, this.name, [{ name: tile, position: at }], me.render_mode === 'game' ? me.surface : undefined);
    if (guarded) return { ok: false, reason: `not built: ${at.x}, ${at.y} lies in ${guarded}` };
    const far = () => !inClickReach({ x: at.x - me.position.x, y: at.y - me.position.y }, me.reach!.build);
    if (opts.walk !== false && far()) await this.walkTo(at, me.reach.build - 2);
    const st = await this.standForClick(at, me.reach.build, opts.walk !== false);
    if (!st.ok) return st;
    const now = (await this.self()).position;
    if (!inClickReach({ x: at.x - now.x, y: at.y - now.y }, me.reach.build)) return { ok: false, reason: 'out of reach', distance: dist(now, at) };
    // The tile on the screen under the cursor-to-be.
    const look = async (): Promise<string> => (await senses.query(this.bridge,
      TILE_HERE,
      { player: this.name, x: Math.floor(at.x), y: Math.floor(at.y) })).tile_here;
    const was = await look();
    if (was === tile) return { ok: false, reason: `${tile} is already laid at ${at.x}, ${at.y}` };
    /** Empties the hand on the way out; a hand that stays full is said with the result. */
    const done = async <R extends Result<{ note?: string }>>(r: R): Promise<R> => {
      if (opts.keepCursor) return r;
      const c = await this.clearCursor();
      if (c.ok) return r;
      return (r.ok ? { ...r, note: c.reason } : { ...r, reason: `${r.reason}; ${c.reason}` }) as R;
    };
    try {
      const pick = await this.pickItem(item);
      if (!pick.ok) return await done(pick);
      const c = await this.closeGui();
      if (!c.ok) return await done(c);
      this.hand = null;
      // The floor brush is 2 x 2 or wider unless made small (measured): the game shows its size only on screen.
      for (let i = 0; i < 8; i++) await this.tap('brush-smaller');
      const n0 = await this.held(item);
      const h = await this.hover(at);
      if (!h.ok) return await done(h);
      const aimed = await this.aim(at, h.screen, { tile: at, belt: false });
      if (!aimed.ok) return await done(aimed);
      await this.click(aimed.screen);
      const used = await this.until(() => this.held(item), (n) => n < n0, 1000);
      const after = await this.until(look, (name) => name !== was, used.held ? 1000 : 0);
      const laid = n0 - used.value;
      if (!after.held) return await done({ ok: false as const, reason: laid > 0
        ? `${laid} ${item} used, but the tile at ${at.x}, ${at.y} is still ${was}: look where they went`
        : `no tile laid: ${item} was not accepted on ${was} at ${at.x}, ${at.y} (it does not go on that tile, or something is in the way)` });
      if (laid <= 0) return await done({ ok: false as const, reason: `the tile at ${at.x}, ${at.y} is now ${after.value}, but no ${item} left your bag` });
      const entity: Entity = { name: after.value, type: 'tile', position: at, box: { left_top: { x: at.x - 0.5, y: at.y - 0.5 }, right_bottom: { x: at.x + 0.5, y: at.y + 0.5 } }, direction: 0, minable: true, dist: dist(now, at) };
      return await done({ ok: true as const, entity, tile: { name: after.value, was, laid, x: at.x, y: at.y } });
    } catch (e) {
      // a stopped call leaves no floor item in the hand: the next click would lay it
      if (e instanceof Cancelled && !opts.keepCursor) await cleanup(() => this.clearCursor(), CLEANUP_MS).catch(() => {});
      throw e;
    }
  }

  /**
   * Fast replace: the better thing in the hand, turned as the old one faces, clicked on the old one; the game keeps contents and
   * connections and the old one goes into the bag. Walks into build reach. The stack stays in the hand for the next one.
   * Verified by the new entity standing there.
   */
  async replaceEntity(e: { name: string; position: Pos }, item: string): Promise<Result<{ entity: Entity }>> {
    const info: { name: string | false; rot: boolean; eight?: boolean } = await senses.query(this.bridge,
      'local p = prototypes.item[A.item] local r = p and p.place_result return helpers.table_to_json{name = r and r.name or false, rot = r and r.supports_direction and true or false, eight = r and r.has_flag("building-direction-8-way") or false}',
      { item });
    if (!info.name) return { ok: false, reason: 'item cannot be placed' };
    const me = await this.self();
    if (!me.reach) return { ok: false, reason: await this.noCharacter() };
    if (!inClickReach({ x: e.position.x - me.position.x, y: e.position.y - me.position.y }, me.reach.build)) await this.walkTo(e.position, me.reach.build - 2);
    const st = await this.standForClick(e.position, me.reach.build);
    if (!st.ok) return st;
    const [old] = await this.nearby(0.1, { center: e.position, names: [e.name], limit: 1 });
    if (!old) return { ok: false, reason: `no ${e.name} there` };
    // A stack picked fresh faces north; one in the hand that this Player did not turn is put back and picked again.
    const hand = (await this.self()).cursor;
    if (hand?.name === item && this.hand?.item !== item) { const c = await this.clearCursor(); if (!c.ok) return c; }
    const known = hand?.name === item && this.hand?.item === item ? this.hand.dir : 0;
    const pick = await this.pickItem(item);
    if (!pick.ok) return pick;
    const g = await this.closeGui();
    if (!g.ok) return g;
    const want = info.rot ? old.direction : null;
    if (want !== null) for (let i = pressesFor(known, want, info.eight ? 2 : 4); i > 0; i--) await this.tap('rotate');
    this.hand = { item, dir: want ?? known };
    const sel = await this.select(old);
    if (!sel.ok) return sel;
    const aimed = await this.aim(sel.at, sel.screen, { entity: old });
    if (!aimed.ok) return aimed;
    await this.click(aimed.screen);
    const r = await this.until(() => this.nearby(0.1, { center: e.position, names: [info.name as string], limit: 1 }), (x) => x.length > 0, 1200);
    return r.held ? { ok: true, entity: r.value[0] } : { ok: false, reason: `still a ${e.name}: the click did not swap it` };
  }

  /**
   * Turns a placed entity with R while hovering it until it faces `direction` (turnTo: read after each press, at most 8).
   * The hand must be empty (R would turn the held item). A thing that turns in steps of 45 degrees is longer than wide, and R
   * on the built one only turns it round: for any other way it is left alone and the reason names the next step.
   */
  async rotateEntity(e: { name: string; position: Pos }, direction: Facing): Promise<Result<{ entity: Entity }>> {
    if (!(direction in DIR_NUM)) return { ok: false, reason: `unknown direction "${direction}"` };
    const found = await this.inReach(e);
    if (!found.ok) return found;
    const want = DIR_NUM[direction];
    if (found.entity.direction === want) return { ok: true, entity: found.entity };
    const faced = (n: number) => facingName(n) ?? String(n);
    // How many directions it has (read before pressing anything): 1 = cannot turn, 2 = only the opposite side, 4 = all.
    const [n, eight]: [number, boolean?] = await senses.query(this.bridge, `local p = prototypes.entity[A.name]
      local n = 0
      if p and p.supports_direction then n = 4; local ok, c = pcall(function() return p.direction_count end) if ok and type(c) == 'number' and c > 0 and c < 4 then n = c end end
      return helpers.table_to_json{n, p and p.has_flag('building-direction-8-way') or false}`, { name: e.name });
    if (n <= 1) return { ok: false, reason: `${e.name} cannot be rotated` };
    const half = (want - found.entity.direction + 16) % 8 === 0; // the opposite side
    if (n === 2 && !half) return { ok: false, reason: `${e.name} only faces two ways; ${direction} is not one of them` };
    // R only turns a built 45 degree thing round (measured 2.1.25, flamethrower turret).
    if (eight && !half) {
      return { ok: false, reason: flipOnly(e.name, found.entity.direction, direction), entity: found.entity };
    }
    const c = await this.clearCursor();
    if (!c.ok) return c;
    const g = await this.closeGui();
    if (!g.ok) return g;
    const sel = await this.select(found.entity);
    if (!sel.ok) return sel;
    let cur = found.entity;
    let failed: { ok: false; reason: string } | undefined;
    let missed = false; // one press may get lost while the game is slow: it is pressed once more
    const turned = await turnTo(want, cur.direction, async () => {
      for (;;) {
        const before = cur.direction;
        const aimed = await this.aim(sel.at, sel.screen, { entity: found.entity });
        if (!aimed.ok) { failed = aimed; return null; }
        await this.tap('rotate');
        const r = await this.until(() => this.nearby(0.5, { center: e.position, names: [e.name], limit: 1 }), (x) => x.length > 0 && x[0].direction !== before, 900);
        if (r.held) { cur = r.value[0]; return cur.direction; }
        if (missed) { cur = r.value[0] ?? cur; return null; }
        missed = true;
      }
    });
    if (turned.ok) return { ok: true, entity: cur };
    const why = failed?.reason ?? (turned.why === 'stuck' ? `${e.name} did not turn (blocked by a neighbour?)`
      : `${e.name} faces ${faced(cur.direction)}, not ${direction}: ${turned.presses} presses of R never turned it there`);
    return { ok: false, reason: why, entity: cur };
  }

  /** Picks a placed entity up by mining it (what a player does with a right click hold); its contents come along. Verified: it is gone. */
  async pickUpEntity(e: { name: string; position: Pos }): Promise<Result<{ gained: Record<string, number>; why?: string } & Losses>> {
    const [found] = await this.nearby(0.6, { center: e.position, names: [e.name], limit: 1 });
    if (!found) return { ok: false, reason: 'not found' };
    if (!found.minable) return { ok: false, reason: `${e.name} cannot be picked up` };
    // The same thing stayed for a full bag and nothing has changed: say so before walking or mining.
    if (this.stayedFull !== undefined) {
      const free = await this.freeSlots().catch(() => undefined);
      if (free === 0 && e.name === this.stayedFull && !(await this.roomForYield(found).catch(() => true))) return { ok: false, reason: stayed(e.name, 0, 'not tried') };
      if (free !== 0) this.stayedFull = undefined;
    }
    const r = await this.mine({ name: found.name, position: found.position });
    if (!r.ok && 'interrupted' in r) return r;
    const also: { why?: string } & Losses = {};
    if (r.ok) { if (r.why) also.why = r.why; addLosses(also, r); }
    if (r.ok) {
      const left = await this.until(() => this.nearby(0.6, { center: found.position, names: [e.name], limit: 1 }), (x) => x.length === 0, 800);
      if (left.held) return { ok: true, gained: r.gained, ...also };
    }
    // Only when the mining itself went on and the thing stayed can the bag be why: 'out of reach' and the like keep their reason.
    const stuck = (r.ok || /^(timeout|not mining|your bag is full)/.test(r.reason)) && !GHOSTS.includes(e.name);
    const free = stuck ? await this.freeSlots().catch(() => undefined) : undefined;
    if (free === undefined || free >= FEW_SLOTS) return r.ok ? { ok: false, reason: `${e.name} is still there`, ...also } : r;
    if (free === 0) this.stayedFull = e.name;
    return { ...(r.ok ? also : r), ok: false, reason: stayed(e.name, free, 'is still there') };
  }

  /** The entity pick_up_entity last left standing with no slot free. Not kept over a restart. */
  private stayedFull?: string;

  /**
   * Whether what mining it gives has somewhere to go, a free slot or a stack with room. A ghost gives nothing; a tree gives wood,
   * a rock stone or coal, a plant of Gleba its fruit, anything else the item of its own name (an approximation: the prototype's products are not read).
   */
  private async roomForYield(e: { name: string; type?: string }): Promise<boolean> {
    if (GHOSTS.includes(e.name)) return true;
    const body = e.name === machines.BODY ? await senses.hovered(this.bridge, this.name) : null; // the cursor is on it
    const items = body?.name === machines.BODY ? [...new Set((body.contents ?? []).map((i) => i.name))] : e.type === 'tree' ? ['wood'] : PLANT_FRUIT[e.name] ? [PLANT_FRUIT[e.name]!] : e.type === 'simple-entity' ? ['stone', 'coal'] : [e.name];
    for (const item of items) if ((await this.roomInBag(item)) > 0) return true;
    return false;
  }

  /** What the body under the cursor still holds, as its hover panel shows it; {} when none is there any more. */
  private async bodyLeft(): Promise<{ left?: machines.BodyHolds }> {
    const h = await senses.hovered(this.bridge, this.name).catch(() => null);
    return h?.name === machines.BODY && h.contents?.length ? { left: machines.bodyHolds(h.contents, h.slots ?? 0) } : {};
  }

  /** The reason a mine got nowhere when it is the bag: no slot free and no stack with room for what it gives. Undefined otherwise. */
  private async noRoomToMine(e: { name: string; type: string }): Promise<string | undefined> {
    try {
      if ((await this.freeSlots()) !== 0 || (await this.roomForYield(e))) return undefined;
    } catch { return undefined; } // unread: the reason stays as it was
    return `your bag is full (0 free slots), so what you mine does not fit: ${MAKE_ROOM}`;
  }

  /**
   * Hand-crafts `count` of a recipe the way a player does: character screen (the crafting panel is then on screen and the recipe
   * facts are read), search by name, click the recipe's own cell (the search lists every recipe with that word, burner-inserter before
   * inserter), then look at the crafting queue at the bottom left: an item that is not this recipe or one of its ingredients is
   * cancelled by clicking its queue entry. The game crafts the intermediates itself. A failure says why from what the panel and the
   * bag show: a recipe not listed is not available (the unlocking technology is named), a short bag is counted through the
   * intermediates. `reason` is the short code, `why` the sentence, `fix` what would change the outcome, `bag` the bag as it was.
   */
  async craft(recipe: string, count = 1): Promise<Result<{ queued: number; ready_in_seconds?: number; note?: string }>> {
    const L = await this.layout();
    const o = await this.openInventory();
    if (!o.ok) return o;
    let r: Result<{ queued: number; ready_in_seconds?: number; note?: string }>;
    try { r = await this.craftOpen(recipe, count, L); } finally { await this.closeGui().catch((e) => { if (!(e instanceof Cancelled)) throw e; }); } // stopped: the cleanup closes it
    if (r.ok) return r;
    const bag = [...sum((await this.self().catch(() => ({ inventory: [] }))).inventory)].sort().map(([k, v]) => `${k}:${v}`).join(',');
    return { ...r, bag };
  }

  /** The craft with the character screen open. */
  private async craftOpen(recipe: string, count: number, L: (typeof GUI_LAYOUTS)[string] | null): Promise<Result<{ queued: number; ready_in_seconds?: number; note?: string }>> {
    const info = await senses.query(this.bridge, CRAFTABLE, { player: this.name, recipe, shown: SHOWN_NAMES });
    if (!info.known) return { ok: false, reason: 'unknown recipe', why: `unknown recipe ${recipe}: no recipe of that name exists (names are like iron-gear-wheel)` };
    const me = await this.self(), bag = sum(me.inventory);
    const hand = new Set<string>(info.cats ?? []);
    if (!info.enabled) {
      const techs: [string, boolean][] = Array.isArray(info.techs) ? info.techs : [];
      const open = techs.filter(([, done]) => !done).map(([n]) => n);
      const need = open.length ? `it needs the technology ${open.join(' or ')} researched` : 'no technology unlocks it';
      return { ok: false, reason: 'recipe not researched', why: `${recipe} is not available yet: ${need}`, fix: open.length ? `research ${open[0]} first` : 'craft something else' };
    }
    if (!info.hand) {
      let scrap = false;
      try { scrap = scrapOn(loadGameData().recipes, me.surface).has(recipe); } catch { /* no game data: the plain sentence stays */ }
      return { ok: false, reason: 'not hand-craftable', why: `${recipe} cannot be crafted by hand: ${scrap ? 'it comes out of scrap in a recycler or by hand' : 'a machine makes it (a furnace or assembling machine)'}`, fix: scrap ? 'recycle scrap, or take it where recycled scrap lies' : 'build the machine that makes it' };
    }
    let allowed: Set<string> | null = null; // the recipe and what the game crafts for it: anything else in the queue is a wrong click
    if (info.craftable < count) {
      let missing: Record<string, number> | undefined, why = `missing ingredients for ${count} ${recipe}`, fix = 'get the missing ingredients first, or craft fewer';
      try {
        const data = loadGameData();
        const s = shortfall(data.recipes, recipe, count, bag, hand);
        const scrap = scrapOn(data.recipes, me.surface);
        if (s.short.length) ({ why, fix, missing } = partialText(data.recipes, recipe, count, info.craftable, bag, hand, s, scrap));
        else { why = missingText(recipe, count, s, scrap); fix = missingFix(s); }
      } catch { /* no game data: the plain sentence stays */ }
      const queued = queuedNote((await this.self()).crafting, recipe);
      if (queued) { why = info.craftable > 0 ? `${why}. ${queued}` : `${queued}. To queue more: ${why}`; fix = `wait for the queued ${recipe}`; missing = undefined; }
      return { ok: false, reason: 'missing ingredients', craftable: info.craftable, why, fix, ...(missing ? { missing } : {}) };
    }
    let per = 0; // items one craft puts in the bag; 0: unknown, only the queue is counted
    try {
      const data = loadGameData();
      allowed = queueNames(data.recipes, recipe);
      per = data.recipes[recipe]?.results.find((p) => p.name === recipe)?.amount ?? 0;
    } catch { /* no game data: wrong clicks cannot be told */ }
    const cell = await this.findCraftCell(recipe, info, L);
    if (!cell.ok) return cell;
    let n = 0; // crafts seen to begin (the queue shrinks as items finish, so count gains between looks)
    let fives = true; // a right click queues 5 at once, as a player does; back to single clicks when one does not
    let seen: SelfState | null = null; // the last look already counted
    let first: SelfState | null = null; // the look before the first click: what stood in the queue then
    const gain = (from: SelfState, to: SelfState) => Math.max(0, Math.floor(madeOf(to, recipe, per) - madeOf(from, recipe, per) + 1e-9));
    const look = (from: SelfState, ms: number) =>
      this.until(() => this.self(), (x) => gain(from, x) > 0 || (!!allowed && wrongGain(from.crafting, x.crafting, allowed).length > 0), ms);
    for (let i = 0; n < count && i < count; i++) {
      try {
        const before = await this.self();
        if (seen) n += gain(seen, before); // a click that showed late
        seen = before;
        first ??= before;
        if (n >= count) break;
        const five = fives && count - n >= 5;
        await this.click(cell.at, five ? MOUSE.right : MOUSE.left);
        let r = await look(before, 800);
        // An unseen right click may still be on its way: falling back at once would queue up to 5 too many.
        if (!r.held && five) r = await look(before, 1000);
        const wrong = allowed ? wrongGain(before.crafting, r.value.crafting, allowed) : [];
        if (wrong.length) return { ...(await this.undoWrong(recipe, wrong)), queued: n };
        seen = r.value;
        if (r.held) { const g = gain(before, r.value); n += five ? fiveGain(g) : g; continue; }
        if (five) { fives = false; i--; continue; } // not counted as a try of the single clicks
        if (n > 0) continue;
        const now = await this.self();
        if (gain(before, now) > 0) continue; // counted at the top of the next round
        const q = now.crafting.map((e) => `${e.recipe} x${e.count}`).join(', ') || 'empty';
        return { ok: false, reason: 'click did not queue the recipe', why: `the craft queue did not take ${recipe}: I clicked its cell in the crafting list (${cell.where}) and the queue stayed ${q}`, fix: 'look at the crafting queue and the inventory, then do something else' };
      } catch (e) {
        if (!(e instanceof Cancelled)) throw e;
        return { ok: false, reason: `${e.message}: ${n} of ${count} queued`, interrupted: e.why, queued: n };
      }
    }
    return { ok: true, queued: n, ...(first && seen ? queuedReport(recipe, first.crafting, seen.crafting, (seen.tick - first.tick) / 60 || 0) : {}) };
  }

  /**
   * Takes crafts out of the crafting queue (bottom left) as a player does: a right click on the entry cancels 5, a left click 1.
   * count 'all' or more than queued: every one. Verified by the queue; `back` is what the bag gained meanwhile.
   */
  async cancelCraft(recipe: string, count: number | 'all' = 'all'): Promise<Result<{ cancelled: number; left: number; back: Record<string, number>; queue: string; also_cancelled?: string[] }>> {
    for (const c of [await this.closeMap(), await this.closeGui()]) if (!c.ok) return c;
    const start = await this.self();
    // The entries asked for; an intermediate of another craft only when there is nothing else (cancelling it cancels that craft).
    const asked = wanted(start.crafting).some((e) => e.recipe === recipe);
    const pool = (q: SelfState['crafting']) => (asked ? wanted(q) : q);
    const had = queuedOf(pool(start.crafting), recipe);
    if (!had) return { ok: false, reason: `${recipe} is not in the crafting queue (${start.crafting.map((e) => `${e.recipe} x${e.count}`).join(', ') || 'empty'})` };
    const want = count === 'all' ? Infinity : count;
    const mine = (e: SelfState['crafting'][number]) => e.recipe === recipe && !(asked && e.prerequisite);
    let left = had, taken = 0; // taken: crafts a click of this call removed, not those that finished by themselves
    let instead: string[] = [];
    const until = Date.now() + 60_000;
    try {
      while (taken < want && left > 0 && Date.now() < until) {
        const r = await this.cancelClick(
          // an entry that is on screen (the furthest back of them), else the first one there is
          (q, shown) => { const seen = q.slice(0, shown).findLastIndex(mine); return seen >= 0 ? seen : q.findIndex(mine); },
          (e) => (want - taken >= 5 && e.count >= 5 ? MOUSE.right : MOUSE.left),
          (q) => queuedOf(pool(q), recipe));
        if (r === 'none') { left = 0; break; }
        if (r === 'unreadable') break; // no blind click
        if (r === 'moved') continue;
        left = queuedOf(pool(r.after), recipe);
        const drop = queuedOf(pool(r.before), recipe) - left;
        if (drop > 0) { taken += Math.min(drop, r.button === MOUSE.right ? 5 : 1); continue; }
        instead = lostOthers(r.before, r.after, recipe);
        break;
      }
    } finally { await this.closeQueueList(); }
    const end = await this.self();
    left = queuedOf(pool(end.crafting), recipe);
    // Not the products of other entries that finished meanwhile.
    let own: Set<string> | null = null;
    try { own = queueNames(loadGameData().recipes, recipe); } catch { /* no game data: every gain is named */ }
    const was = sum([...start.inventory, ...start.ammo]);
    const back = Object.fromEntries([...sum([...end.inventory, ...end.ammo])].map(([k, v]) => [k, v - (was.get(k) ?? 0)] as const)
      .filter(([k, v]) => v > 0 && (!own || own.has(k) || !start.crafting.some((e) => e.recipe === k))));
    const still = sum(wanted(end.crafting).map((e) => ({ name: e.recipe, count: e.count })));
    // Other crafts that left the queue without reaching the bag: they needed what was cancelled.
    const gone = [...new Set(wanted(start.crafting).map((e) => e.recipe))].filter((k) => k !== recipe && !still.has(k) && !back[k] && !sum(end.inventory).has(k));
    const out = { cancelled: taken, left, back, queue: [...still].map(([k, v]) => `${k} x${v}`).join(', ') || 'empty', ...(gone.length ? { also_cancelled: gone } : {}) };
    if (instead.length) return { ok: false, reason: `the click cancelled ${instead.join(', ')} instead of ${recipe}: look at the crafting queue and craft it again`, ...out };
    return left === 0 || taken >= want ? { ok: true, ...out } : { ok: false, reason: `${left} ${recipe} still in the crafting queue: the click on its entry did not cancel`, ...out };
  }

  private queueShut: number | null = null; // slots on the HUD before queueSlot opened the whole list; null: not opened by us

  /**
   * The queue slots on the HUD, in queue order, and the button beside them. A long queue shows only its first entries there; the
   * button opens the whole list (and closes it again).
   */
  private async queueSlots(): Promise<{ at: Pos[]; button: Pos | null }> {
    const tree = await readTree(this.bridge, this.window.pxPerPt).catch(() => null);
    const slots = (tree?.widgets ?? []).filter((x) => x.cls === 'CraftingQueueSlot' && x.clip).sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
    const button = slots.length ? tree!.widgets.find((x) => x.cls === 'IconButton' && x.clip && x.parent === slots[0]!.parent) : undefined;
    const mid = (r: { x: number; y: number; w: number; h: number }) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
    return { at: slots.map((s) => mid(s.rect)), button: button ? mid(button.rect) : null };
  }

  /**
   * One click on a queue entry, on the queue as it is at the click: a front entry that finishes within a second is waited out, and
   * the queue is read again after the slot is found. 'moved': it shifted, nothing was clicked. `left` counts what the click should lower.
   */
  private async cancelClick(find: (q: SelfState['crafting'], shown: number) => number, button: (e: SelfState['crafting'][number]) => number,
    left: (q: SelfState['crafting']) => number): Promise<'none' | 'unreadable' | 'moved' | { before: SelfState['crafting']; after: SelfState['crafting']; button: number }> {
    const ending = (q: SelfState['crafting']) => (q[0]?.ready_in ?? Infinity) <= 1;
    const shown = (await this.queueSlots()).at.length;
    const q = (await this.self()).crafting;
    const at = find(q, shown);
    if (at < 0) return 'none';
    const slot = await this.queueSlot(q.length, at);
    const now = (await this.self()).crafting;
    if (ending(now)) { await this.until(() => this.self(), (s) => s.crafting.length !== now.length || !ending(s.crafting), 1500); return 'moved'; }
    if (now.length !== q.length || now[at]!.recipe !== q[at]!.recipe || now[at]!.prerequisite !== q[at]!.prerequisite) return 'moved';
    if (!slot) return 'unreadable';
    const b = button(now[at]!);
    await this.click(slot, b);
    const r = await this.until(() => this.self().then((s) => s.crafting), (c) => left(c) < left(now), 1500);
    return { before: now, after: r.value, button: b };
  }

  /** Closes the whole list when queueSlot opened it: left open it covers the world, and a click there cancels crafts. Also after a stop. */
  private async closeQueueList(): Promise<void> {
    const shut = this.queueShut;
    if (shut === null) return;
    this.queueShut = null;
    await cleanup(async () => {
      const s = await this.queueSlots();
      if (s.button && s.at.length > shut) await this.click(s.button); // a queue that fits the HUD again has closed it itself
    }, 2000).catch(() => {});
  }

  /** The point of the entry `at` of a queue of `length`, opening the whole list when the HUD shows only part; null: no blind click. */
  private async queueSlot(length: number, at: number): Promise<Pos | null> {
    let s = await this.queueSlots();
    if (s.at.length < length && s.button) {
      this.queueShut ??= s.at.length;
      await this.click(s.button);
      await new Promise((r) => setTimeout(r, 300));
      s = await this.queueSlots();
    }
    return s.at.length === length ? s.at[at] ?? null : null;
  }

  /** A click queued something else: click its entry in the queue (bottom left) until it is gone; say what happened either way. */
  private async undoWrong(recipe: string, wrong: { recipe: string; gained: number }[]): Promise<{ ok: false; reason: string; why: string; fix: string }> {
    const left: string[] = [];
    try {
      for (const w of wrong) {
        const count = (q: SelfState['crafting']) => q.find((e) => e.recipe === w.recipe)?.count ?? 0;
        const base = (count((await this.self()).crafting) || w.gained) - w.gained;
        for (let k = 0, tries = 0; k < w.gained + 1 && tries < 40; tries++) {
          const r = await this.cancelClick((q) => (count(q) > base ? q.findIndex((e) => e.recipe === w.recipe) : -1), () => MOUSE.left, count);
          if (r === 'none' || r === 'unreadable') break;
          if (r === 'moved') continue;
          k++;
          if (count(r.after) >= count(r.before) && lostOthers(r.before, r.after, w.recipe).length) break; // no second click on a wrong entry
        }
        if (count((await this.self()).crafting) > base) left.push(w.recipe);
      }
    } finally { await this.closeQueueList(); }
    const names = wrong.map((w) => w.recipe).join(', ');
    return left.length
      ? { ok: false, reason: 'wrong recipe queued', why: `queued ${left.join(', ')} by mistake: cancel it in the crafting queue (bottom left)`, fix: `click its entry in the crafting queue to cancel it, then look at the crafting screen` }
      : { ok: false, reason: 'wrong recipe queued', why: `the click queued ${names} instead of ${recipe}; I cancelled it in the crafting queue`, fix: 'look at the crafting screen' };
  }

  /**
   * Opens the search, types the recipe's words and finds the cell of this very recipe among the ones the panel lists. The widget tree
   * gives a cell's rectangle and its place in the grid, not a name, so the recipe is found by its place in the panel's order (order
   * string, subgroup, recipe order, name) and checked twice: the number of cells equals the recipes the search should list, and the
   * cell's grid index equals the one the order predicts. When either differs nothing is clicked. The measured table is the fallback
   * when no tree can be read. The tab is switched when the search landed on another one.
   */
  private async findCraftCell(recipe: string, info: any, L: (typeof GUI_LAYOUTS)[string] | null): Promise<Result<{ at: Pos; where: string }>> {
    const peers: [string, string][] = Array.isArray(info.peers) ? info.peers : [];
    const index = peers.findIndex(([n]) => n === recipe);
    if (index < 0) return { ok: false, reason: 'not listed by the search', why: `${recipe} is not shown in the crafting list when searching "${info.label}"`, fix: 'craft something else' };
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let tree = await readTree(this.bridge, this.window.pxPerPt).catch(() => null);
    const bar = tree?.widgets.find((w) => w.cls === 'SearchBar')?.rect;
    const search = bar ? { x: bar.x + bar.w / 2, y: bar.y + bar.h / 2 } : L?.search;
    if (!search) return { ok: false, reason: 'no GUI layout for this window size and scale' };
    await this.click(search);
    await pause(150);
    await this.type(info.label);
    await pause(250);
    tree = await readTree(this.bridge, this.window.pxPerPt).catch(() => null);
    if (tree && info.tab !== info.landing) {
      const tab = tree.widgets.filter((w) => w.cls === 'ItemGroupTab')[info.tab];
      if (tab) { await this.click({ x: tab.rect.x + tab.rect.w / 2, y: tab.rect.y + tab.rect.h / 2 }); await pause(250); tree = await readTree(this.bridge, this.window.pxPerPt).catch(() => null); }
    }
    const where = `cell ${index + 1} of ${peers.length}`;
    const grid = gridIndexes(peers, L?.recipeCols ?? 10);
    if (tree) {
      const cells = tree.widgets.filter((w) => w.cls === 'RecipeSlot' && w.clip && w.clip.w >= w.rect.w / 2 && w.clip.h >= w.rect.h / 2);
      const c = cells.length === peers.length && cells[index]!.index === grid[index] ? cells[index] : undefined;
      if (c) return { ok: true, at: { x: c.rect.x + c.rect.w / 2, y: c.rect.y + c.rect.h / 2 }, where };
      if (cells.length) return { ok: false, reason: 'crafting list differs', why: `the crafting list shows ${cells.length} recipes (grid places ${cells.map((x) => x.index).join(',')}) for "${info.label}" but ${peers.length} were expected (${peers.map(([n]) => n).join(', ')}; grid places ${grid.join(',')})`, fix: 'look at the crafting screen' };
    }
    if (!L) return { ok: false, reason: 'no GUI layout for this window size and scale' };
    // table fallback: the grid in the panel's order, each subgroup starting a new row
    const at = grid[index]!;
    return { ok: true, at: { x: L.recipes.x + (at % L.recipeCols + 0.5) * L.slot, y: L.recipes.y + (Math.floor(at / L.recipeCols) + 0.5) * L.slot }, where };
  }

  // ---------- machines and containers ----------

  /** What the open entity GUI shows (null when none is open). */
  opened(): Promise<machines.Opened | null> {
    return machines.readOpened(this.bridge, this.name);
  }

  /** Total of an item in the main inventory plus the cursor (moves between the two do not change it). */
  private async held(item: string): Promise<number> {
    const s = await this.self();
    return (sum(s.inventory).get(item) ?? 0) + (s.cursor?.name === item ? s.cursor.count : 0);
  }

  /** Left or right click with Left Ctrl held (fast transfer). Ctrl is always released. */
  async ctrlClick(p: Pos, button: number = MOUSE.left): Promise<void> {
    try {
      await this.seq([
        { op: 'mouse_move', x: p.x, y: p.y }, { op: 'wait', ms: 60 },
        { op: 'key', key: 'Left Ctrl', down: true }, { op: 'wait', ms: 50 },
        { op: 'mouse_button', button, down: true }, { op: 'wait', ms: 50 },
        { op: 'mouse_button', button, down: false }, { op: 'wait', ms: 60 },
        { op: 'key', key: 'Left Ctrl', down: false },
      ]);
    } catch (err) {
      await this.releaseAll(); // a failed release throws too: broken plumbing, not a game situation
      throw err;
    }
  }

  /** Finds the entity with the game's reach check; walking into reach is the caller's job. */
  private async inReach(e: { name: string; position: Pos }): Promise<Result<{ entity: Entity }>> {
    const me = await this.self();
    if (!me.reach) return { ok: false, reason: await this.noCharacter() };
    const [found] = await this.nearby(0.1, { center: e.position, names: [e.name], limit: 1, reach: true });
    if (!found) return { ok: false, reason: 'not found' };
    if (!found.reachable) return { ok: false, reason: 'out of reach', distance: found.dist };
    // In reach but maybe off screen or under the hotbar: take the few steps that make the click possible.
    const st = await this.standForClick(found.position, me.reach.reach);
    if (!st.ok) return st;
    if (!st.moved) return { ok: true, entity: found };
    const [again] = await this.nearby(0.1, { center: e.position, names: [e.name], limit: 1, reach: true });
    if (!again) return { ok: false, reason: 'not found' };
    if (!again.reachable) return { ok: false, reason: 'out of reach', distance: again.dist };
    return { ok: true, entity: again };
  }

  /** Left-clicks an entity in reach to open its GUI; verified: the opened GUI is that entity. */
  async openEntity(e: { name: string; position: Pos }): Promise<Result<{ opened: machines.Opened }>> {
    const cur = await this.opened();
    if (cur && cur.name === e.name && dist(cur.position, e.position) < 0.5) return { ok: true, opened: cur };
    const r = await this.inReach(e);
    if (!r.ok) return r;
    const c = await this.clearCursor();
    if (!c.ok) return c;
    const g = await this.closeGui();
    if (!g.ok) return g;
    // The entity found by the game's own query is the one meant, also when the caller's position was rounded.
    const want = r.entity;
    const isWant = (o: machines.Opened | null) => !!o && o.name === want.name && dist(o.position, want.position) < 0.01;
    let why: Result<{ opened: machines.Opened }> = { ok: false, reason: 'gui did not open' };
    for (let attempt = 0; attempt < 2; attempt++) {
      const sel = await this.select(want, attempt);
      if (!sel.ok) return attempt === 0 ? sel : why;
      const aimed = await this.aim(sel.at, sel.screen, { entity: want });
      if (!aimed.ok) { why = aimed; continue; }
      await this.click(aimed.screen);
      const o = await this.until(() => this.opened(), (x) => x !== null, 1500);
      if (isWant(o.value)) return { ok: true, opened: o.value! };
      if (o.value) { // another entity's window: close it and try other points on the right one
        await this.closeGui();
        why = { ok: false, reason: 'opened a different entity', opened: o.value.name };
      } else why = { ok: false, reason: 'gui did not open' };
    }
    return why;
  }

  /**
   * Fast transfer into an entity in reach with the fewest actions (transfer-plan.ts). With count, never more than count (a fuel slot
   * excepted: when the exact number takes longer than FUEL_EXACT_MS, a half or whole stack goes in and why says so), unless about lets
   * an easy number near it do; without, all that fits (a turret: one stack; several machines: even shares). From the own gun, never
   * the last of it (up to GUN_RESERVE stay). A chest is filled in its window. A machine gets the hand's stack or half of it with no
   * window open; below that slot clicks (fuel, furnace, assembler with a recipe), else the drop-item key, at most DROP_MAX presses per
   * call. Nothing moved is ok: false. Verified by the player's item total (inventory + hand).
   */
  async insertInto(e: { name: string; position: Pos }, item: string, count?: number, opts: { /** Further ones of the same kind, served in the same call; count is for each. */ also?: Pos[]; /** Turrets only, for routines: the whole count also with an enemy near. */ exact?: boolean; /** Gun turrets and magazines only: count is what each holds afterwards, not what is added. */ level?: boolean; /** Turrets only: this kind and no better one that is carried. */ asked?: boolean; /** An easy number near count will do (aboutRange). false: exactly count also in a furnace, assembling machine or fuel slot, where up to a fifth less may go in otherwise, and in a gun turret, where an easy number is the rule. */ about?: boolean; /** Chests only: also an item nothing the chest feeds uses (feedsOther). */ mixed?: boolean } = {}): Promise<Result<{ moved: number; requested: number | null; from?: string; why?: string; /** The chest feeds something that is not on screen. */ note?: string; turrets?: { x: number; y: number; moved: number }[]; machines?: { x: number; y: number; moved: number }[] }>> {
    let before: number | undefined;
    this.startCost();
    try {
      before = await this.have(item);
      if (e.name === 'locomotive') return await this.fuelLoco(e, item, count, opts.about, opts.also);
      // A tower takes seeds (and modules): its window says which, and anything else is refused with nothing moved.
      if (e.name === machines.TOWER && !isModule(item)) {
        const o = await this.openEntity(e);
        if (!o.ok) return { ...o, moved: 0 };
        const g = await this.closeGui();
        if (!g.ok) return { ...g, moved: 0 };
        const seeds = o.opened.seeds ?? [];
        if (!seeds.includes(item)) return { ok: false, reason: `an agricultural tower takes only seeds (${seeds.join(', ')}), not ${item}`, moved: 0 };
      }
      // A gun turret holding another kind: the exchange is loadTurrets' work, also without a count.
      if (count === undefined && e.name === 'gun-turret' && !opts.also?.length && MAGAZINES.includes(item)) {
        const r = await this.inReach(e);
        const lies = r.ok ? await this.turretAmmo(r.entity) : undefined;
        if (lies && lies.name !== item) return { ...await this.loadTurrets(e.name, [e.position], item, DROP_MAX, false), requested: null };
      }
      if (/turret$/.test(e.name) && count !== undefined) return await this.loadTurrets(e.name, [e.position, ...(opts.also ?? [])], item, count, !!opts.exact, !!opts.level && e.name === 'gun-turret' && MAGAZINES.includes(item), !!opts.asked, !opts.exact && opts.about !== false);
      if (opts.also?.length && !/turret$/.test(e.name)) return await this.insertMany(e.name, [e.position, ...opts.also], item, count, opts.about, opts.mixed);
      if (opts.also?.length) return { ok: false, reason: 'also for turrets needs a count', moved: 0 };
      const other = opts.mixed ? undefined : await this.feedsOther(e, item);
      if (other?.refuse) return { ok: false, reason: other.refuse, moved: 0 };
      const put: Result<{ moved: number; requested: number | null; from?: string; why?: string; note?: string; turrets?: { x: number; y: number; moved: number }[] }> = await this.insertItems(e, item, count, opts.about);
      if (other?.note && put.ok) put.note = other.note;
      if (e.name !== 'gun-turret' || !put.moved) return put;
      // as with loadTurrets: the turret's centre is named when it is not the spot asked, so it is noted once
      const t = (await this.nearby(0.1, { center: e.position, names: [e.name], limit: 1 }).catch(() => undefined))?.[0];
      return t && dist(t.position, e.position) > 0 ? { ...put, turrets: [{ x: t.position.x, y: t.position.y, moved: Number(put.moved) }] } : put;
    } catch (err) {
      if (!(err instanceof Cancelled)) throw err;
      await this.stoppedTransfer();
      const moved = before === undefined ? 0 : Math.max(0, before - (await this.have(item)));
      return { ok: false, reason: `${err.message}; moved ${moved}${count === undefined ? '' : ` of ${count}`} ${item} before that`, interrupted: err.why, moved };
    } finally {
      await this.returnBorrowed();
      this.endCost();
    }
  }

  /**
   * Arms turrets with count of item each. With an enemy on the minimap within TURRET_CLEAR_TILES every one gets TURRET_FIRST and no more
   * (exact: TURRET_FIRST each, then the rest, whatever is near). One stack stays in the hand from turret to turret, no window opens on a turret.
   * Magazines for gun turrets from TURRET_FIRST up go in by the whole or half hand (easy): a fifth less to half a stack more than count; exact, or about false: by presses
   * where no half fits, never more than count. When the magazines are too few for all, each turret gets an even share. Turrets after the first are walked to when out of reach, up to TURRET_SPREAD from the first and with no enemy
   * within TURRET_CLEAR_TILES. A missing or destroyed turret is named and the others still get theirs. From the own gun, GUN_RESERVE stay.
   * A gun turret is hovered first: with a worse kind in it, that comes out and the better one goes in on the same visit (kindFor), and
   * a call stopped between the two still fills the turret in hand. A turret holding a better kind than asked is left alone.
   */
  private async loadTurrets(name: string, spots: Pos[], item: string, count: number, exact: boolean, level = false, asked = false, about = !exact): Promise<Result<{ moved: number; requested: number; kept?: string; why?: string; came_back?: Record<string, number>; turrets?: { x: number; y: number; moved: number }[] }>> {
    const each = Math.min(count, DROP_MAX);
    const easy = about && each >= TURRET_FIRST && name === 'gun-turret' && MAGAZINES.includes(item);
    const least = (n: number) => (easy ? aboutRange(n, 0).lo : n); // what counts as n in a turret
    const got = spots.map(() => 0);
    const notes = new Set<string>();
    const failed = new Set<number>();
    let first = '';
    let handed: Result<{ kept?: string; inHand?: boolean }> | undefined; // the magazines in the gun's slots, moved to the bag on the first visit
    const had: (number | undefined)[] = []; // level only: what each held before, as the hover showed it
    const holds = (i: number) => (had[i] ?? 0) + got[i];
    const total = () => got.reduce((s, n) => s + n, 0);
    const centres: Pos[] = [...spots]; // each turret's own centre, once found: a spot asked may be anywhere on it
    const offCentre = () => centres.some((c, i) => dist(c, spots[i]) > 0);
    const perTurret = () => centres.map((p, i) => ({ x: p.x, y: p.y, moved: got[i], ...(had[i] === undefined ? {} : { holds: holds(i) }) }));
    const at = (p: Pos) => `the ${name} at ${p.x}, ${p.y}`;
    const before = await this.have(item);
    const cameBack = () => (Object.keys(back).length ? { came_back: back } : {});
    let current = 0, enemy = '';
    const kinds: string[] = []; // what each turret gets, decided on the first visit
    const looked = new Set<number>(); // turrets that refused what was asked without a hover: hovered on the second try
    const back: Record<string, number> = {}; // what came out of turrets into the bag
    /** The turret being exchanged, until the new magazines are in it. */
    let pending: { i: number; entity: Entity; kind: string; old: { name: string; count: number }; n: number; start: number } | undefined;
    const finish = async () => {
      const x = pending;
      pending = undefined;
      if (!x) return;
      const lies = await this.turretAmmo(x.entity);
      if (lies?.name === x.old.name) return; // clearly still in it: an unreadable hover is filled
      back[x.old.name] = (back[x.old.name] ?? 0) + x.old.count;
      const n = x.n - (x.start - (await this.held(x.kind)));
      if (n > 0) await this.dropItems(x.entity, x.kind, n, BURST);
      got[x.i] = x.start - (await this.held(x.kind));
    };
    /** Easy only: what this call may give away in all. tight: no more than asked, as the caller may have promised the rest to somebody. */
    let purse: { of: number; tight: boolean } | undefined;
    /**
     * How many of the held ones turret i gets: n; with easy anything from lo to hi will do. Too few for all: an even share. hi is half as
     * much again or a quarter of a stack, and half a stack more while there are plenty; the purse bounds both, so that turrets of a later
     * call find some too, and those after it in this round keep SHARE_MIN each. handOnly: what is held is not all there is (a full bag),
     * so nothing is shared.
     */
    const share = (i: number, target: number, held: number, handOnly: boolean): { n: number; lo: number; hi: number } => {
      const need = target - holds(i), asked = target * spots.length;
      const later = spots.filter((p, j) => j > i && !failed.has(j) && holds(j) < target && dist(spots[0], p) <= TURRET_SPREAD).length;
      if (handOnly) { const n = Math.min(need, held); return { n, lo: n, hi: n }; }
      if (!purse) {
        const tight = total() + held < asked + Math.max(asked / 4, 2 * GUN_RESERVE);
        purse = { tight, of: Math.min(total() + held, tight ? asked : Math.floor(Math.max(asked * 1.25, held / 2))) };
      }
      const left = purse.of - total(), have = easy && purse.tight ? Math.min(held, left) : held;
      const even = Math.max(1, Math.floor(have / (later + 1)));
      const n = Math.min(need, have, have < need + later * target ? even : need);
      if (!easy || n <= FEW_SINGLES) return { n, lo: n, hi: n };
      const more = Math.min(Math.max(Math.floor(need * 1.5), MAGAZINE_STACK / 4), left - later * Math.min(SHARE_MIN, even));
      const plenty = Math.min(aboutRange(need, MAGAZINE_STACK).hi, left - later * target);
      return { n, lo: Math.min(n, Math.max(1, n < need ? SHARE_MIN : least(target) - holds(i))), hi: Math.max(n, more, plenty) };
    };
    try {
      if (each > TURRET_FIRST && !exact) enemy = await this.enemyNear();
      rounds: for (const target of each <= TURRET_FIRST ? [each] : exact ? [TURRET_FIRST, each] : [enemy ? TURRET_FIRST : each]) {
        for (let i = 0; i < spots.length; i++) {
          const position = spots[i];
          if (level && had[i] === undefined && !got[i]) {
            const n = this.turretHeld(position, item);
            if (n !== undefined && n >= each && !(await this.enemyNear())) had[i] = n; // seen full a moment ago: not opened, not walked to
          }
          if (failed.has(i) || holds(i) >= target) continue;
          current = i;
          if (dist(spots[0], position) > TURRET_SPREAD) {
            failed.add(i);
            notes.add(`${at(position)} is ${Math.round(dist(spots[0], position))} tiles from the first: not walked to, load it in a call of its own`);
            continue;
          }
          const e = { name, position };
          let r = await this.inReach(e);
          // The first turret with nothing done yet hands its reason back, so the caller walks as for any machine.
          if (!r.ok && (i > 0 || total() > 0) && /out of reach|off screen/.test(r.reason)) {
            const near = await this.enemyNear();
            if (near) { first ||= near; failed.add(i); notes.add(`${near}: not walked to ${at(position)}`); continue; }
            const w = await this.walkBetween(position);
            r = w.ok ? await this.inReach(e) : w;
          }
          if (!r.ok) {
            this.seenTurrets?.clear(); // it may be lost
            const stop = (r as { interrupted?: StopReason }).interrupted;
            if (stop) throw new Cancelled(stop);
            first ||= r.reason;
            failed.add(i);
            // The first turret out of reach hands the reason back, so the caller walks; any other fault leaves the others to be loaded.
            if (spots.length === 1 || (i === 0 && total() === 0 && /out of reach|off screen/.test(r.reason))) break rounds;
            notes.add(`${at(position)}: ${r.reason}`);
            continue;
          }
          centres[i] = r.entity.position;
          // looked at first: a full turret takes nothing out of the own gun's slot
          const lay = level && had[i] === undefined ? await this.turretAmmo(r.entity) : undefined;
          const missing = lay?.name === item ? Math.max(0, each - lay.count) : each;
          if (missing) handed ??= await this.handOut(item, spots.length === 1 ? missing : each, spots.length - failed.size);
          let old: { name: string; count: number } | undefined;
          if (kinds[i] === undefined) {
            const d = name === 'gun-turret' && MAGAZINES.includes(item) ? await this.kindFor(r.entity, item, looked.has(i), back, asked) : { kind: item };
            if ('skip' in d) {
              first ||= d.skip;
              failed.add(i);
              notes.add(`${at(position)}: ${d.skip}`);
              continue;
            }
            kinds[i] = d.kind;
            old = d.old;
          }
          const kind = kinds[i];
          if (level && had[i] === undefined) {
            const lies = old ? null : lay;
            if (lies !== undefined) had[i] = lies?.count ?? 0; // whatever kind: it is what the turret holds
            if (had[i] !== undefined) this.noteTurret([position, centres[i]], lies?.name ?? kind, had[i]!);
            if (holds(i) >= target) continue;
          }
          let held = await this.held(kind);
          // A full bag stopped the hand-out: what was given since has made room.
          if (handed && kind === item && (handed.ok ? handed.inHand && !held : held < target - holds(i))) {
            handed = await this.handOut(item, spots.length === 1 ? target - holds(i) : each, spots.length - failed.size);
            held = await this.held(kind);
          }
          if (held === 0 && total() > 0 && (!handed || handed.ok)) { notes.add(`no more ${kind} to give`); if (kind === item) break rounds; continue; } // the own gun is not opened half way
          const { n, lo, hi } = share(i, target, held, !!handed && (!handed.ok || !!handed.inHand));
          if (n < 1) {
            first ||= !handed || handed.ok ? 'not in inventory' : handed.reason;
            notes.add(`no more ${item} to give`);
            break rounds;
          }
          if (old) {
            pending = { i, entity: r.entity, kind, old, n, start: held };
            const out = await this.emptyTurret(r.entity);
            if (!out.ok) {
              pending = undefined;
              first ||= out.reason;
              failed.add(i);
              notes.add(`${at(position)}: ${out.reason}`);
              continue;
            }
          }
          const d = await this.giveNear(r.entity, kind, n, easy ? { lo, hi } : undefined, !handed || (handed.ok && !handed.inHand));
          got[i] += d.moved;
          if (d.gone) this.seenTurrets?.clear();
          else if (had[i] !== undefined && d.moved) this.noteTurret([position, centres[i]], kind, holds(i));
          // Refused without a hover: look, it may hold a few of a better kind (changed back) or many (left alone).
          if (!d.moved && !d.gone && !old && !got[i] && name === 'gun-turret' && MAGAZINES.includes(item) && !looked.has(i)) {
            looked.add(i);
            delete kinds[i];
            i--;
            continue;
          }
          if (old) {
            pending = undefined;
            back[old.name] = (back[old.name] ?? 0) + old.count;
            if (!d.moved && !d.gone && (await this.turretAmmo(r.entity))?.name === old.name) {
              back[old.name] -= old.count;
              notes.add(`${at(position)}: its ${old.name} did not come out`);
            } else if (!d.moved && !d.gone) { // never leave it empty: the old ones go back
              if (!(await this.held(old.name))) await this.takeFromAmmoSlot(old.name); // they may have joined the gun's own
              const re = await this.dropItems(r.entity, old.name, old.count, BURST);
              back[old.name] -= re.moved;
              notes.add(re.moved ? `${at(position)}: the new ones did not go in, ${re.moved} ${old.name} are back in it` : `${at(position)} is EMPTY now: ${d.why}`);
            }
          }
          if (kind !== item && d.moved) notes.add(`${kind} went in instead of ${item}: it is better and you carry it`);
          if (d.gone) {
            const gone = `${at(position)} is gone (destroyed): ${got[i]} ${item} had gone in and went with it${d.lying ? `, ${d.lying} lying on the ground there` : ''}`;
            first ||= gone;
            failed.add(i);
            notes.add(gone);
          } else if (d.moved < lo) {
            first ||= d.why;
            failed.add(i);
            notes.add(d.moved ? `the ${name} takes no more: the rest stays in your bag` : `a ${name} took nothing: ${d.why}`);
          } else if (handed && (!handed.ok || handed.inHand) && kind === item && d.moved >= held && holds(i) < least(target)) i--; // the rest, from the slots
        }
      }
    } catch (err) {
      // A turret emptied for better magazines is filled first, also in a stopped call.
      if (pending) await cleanup(async () => { await this.releaseAll(); await finish(); }, FINISH_MS).catch(() => {});
      if (!(err instanceof Cancelled)) throw err;
      await this.stoppedTransfer();
      if (kinds.every((k) => k === item)) {
        const moved = Math.max(total(), before - (await this.have(item)));
        got[current] += moved - total(); // what the stopped burst had put in
      }
      return { ok: false, reason: `${err.message}; moved ${total()} of ${count * spots.length} ${item} before that`, interrupted: err.why, moved: total(), turrets: perTurret(), ...cameBack() };
    } finally {
      await this.clearCursor().catch(() => {});
    }
    const moved = total();
    const full = level && spots.every((_, i) => had[i] !== undefined && holds(i) >= each);
    if (!moved && !full) return { ok: false, reason: first || (enemy ? `${enemy}: each holds ${TURRET_FIRST} or more, the rest when it is clear` : 'nothing moved'), moved: 0 };
    if (full && !moved) notes.add(`nothing given: ${spots.length > 1 ? 'every turret holds' : 'it holds'} ${each} or more already`);
    if (count > DROP_MAX) notes.add(`one call puts at most ${DROP_MAX} into a ${name}: call again for the rest`);
    if (enemy && got.some((_, i) => holds(i) < least(each))) notes.add(`${enemy}: only the first ${TURRET_FIRST} or a part of a stack went into each; call again when it is clear for the rest`);
    if (spots.length > 1 && got.some((_, i) => holds(i) < least(each))) notes.add(`${got.filter((_, i) => holds(i) >= least(each)).length} of ${spots.length} got all ${each}`);
    for (const [n, c] of Object.entries(back)) notes.add(`${c} ${n} came out to you (your bag, or your gun's slot)`);
    return {
      ...cameBack(),
      ok: true, moved, requested: level ? moved + spots.reduce((s, _, i) => s + (holds(i) < least(each) ? each - holds(i) : 0), 0) : count * spots.length, ...(handed?.ok && handed.kept ? { kept: handed.kept } : {}),
      ...(notes.size ? { why: [...notes].join('; ') } : {}), ...(level || spots.length > 1 || offCentre() ? { turrets: perTurret() } : {}),
    };
  }

  private seenTurrets?: Map<string, { name: string; count: number; at: number }>;

  private noteTurret(at: Pos[], name: string, count: number): void {
    for (const p of at) (this.seenTurrets ??= new Map()).set(`${p.x},${p.y}`, { name, count, at: Date.now() });
  }

  /** How many of item (or better) the gun turret there was seen to hold in the last TURRET_SEEN_MS; undefined when not seen. */
  turretHeld(p: Pos, item: string): number | undefined {
    const s = this.seenTurrets?.get(`${p.x},${p.y}`);
    return s && Date.now() - s.at < TURRET_SEEN_MS && (s.name === item || betterAmmo(s.name, item)) ? s.count : undefined;
  }

  /** What a hover shows in a gun turret: null empty, undefined when it could not be seen. */
  private async turretAmmo(e: Entity): Promise<{ name: string; count: number } | null | undefined> {
    try {
      await this.closeGui();
      if (!(await this.select(e)).ok) return undefined;
      const h = await senses.hovered(this.bridge, this.name);
      if (!h || h.name !== e.name) return undefined;
      return h.ammo?.[0] ? { name: h.ammo[0].name, count: h.ammo[0].count } : null;
    } catch (err) {
      if (err instanceof Cancelled) throw err;
      return undefined;
    }
  }

  /**
   * Which magazine this turret gets when item was asked, and what has to come out of it first. The hover is skipped when nothing carried
   * could make an exchange (the worst kind asked, too few of a better one), unless look says the turret refused it.
   */
  private async kindFor(e: Entity, item: string, look = false, came: Record<string, number> = {}, asked = false): Promise<{ kind: string; old?: { name: string; count: number } } | { skip: string }> {
    let upgrade: string | undefined;
    for (const kind of asked ? [] : MAGAZINES) {
      if (betterAmmo(kind, item) && (await this.held(kind)) >= UPGRADE_MIN) { upgrade = kind; break; }
    }
    if (!look && !upgrade && !MAGAZINES.some((k) => betterAmmo(item, k))) return { kind: item };
    const lies = await this.turretAmmo(e);
    if (lies === undefined) return { kind: item };
    if (lies && lies.name !== item && !betterAmmo(item, lies.name)) {
      // Nearly empty and nothing better to give: what is carried beats an empty turret.
      // (What this call itself took out of turrets does not count as carried.)
      if (lies.count < KEEP_BETTER && (await this.held(lies.name)) - (came[lies.name] ?? 0) < EXCHANGE_MIN && (await this.held(item)) >= EXCHANGE_MIN) return { kind: item, old: lies };
      return { skip: `it holds ${lies.name}, as good as or better than ${item}: left alone` };
    }
    if (lies && lies.name !== item) {
      const held = await this.held(item);
      if (held < EXCHANGE_MIN) return { skip: `only ${held} ${item} in your bag (${EXCHANGE_MIN} needed): its ${lies.name} stay in it` };
      return { kind: item, old: lies };
    }
    return upgrade ? { kind: upgrade, ...(lies ? { old: lies } : {}) } : { kind: item };
  }

  /** Ctrl+click with an empty hand on a turret takes its magazines into the bag; verified by the hover. */
  private async emptyTurret(e: Entity): Promise<Result> {
    const c = await this.clearCursor();
    if (!c.ok) return c;
    const g = await this.closeGui();
    if (!g.ok) return g;
    const sel = await this.select(e);
    if (!sel.ok) return sel;
    const aimed = await this.aim(sel.at, sel.screen, { entity: e });
    if (!aimed.ok) return aimed;
    await this.ctrlClick(aimed.screen);
    const r = await this.until(() => this.turretAmmo(e), (a) => a === null, 800);
    // Only a hover that shows them still there stops the exchange: an unreadable one is treated as emptied, and filled.
    return r.value ? { ok: false, reason: 'its old magazines did not come out (bag full?)' } : { ok: true };
  }

  /** Why more than the first magazines (or getting out of a car) should wait, or '' when the minimap shows no enemy that near. */
  private async enemyNear(tiles = TURRET_CLEAR_TILES): Promise<string> {
    try {
      const c: { close: number } = await senses.query(this.bridge, ENEMY_CLOSE, { player: this.name, tiles });
      return c.close > 0 ? `an enemy is within ${tiles} tiles` : '';
    } catch (err) {
      if (err instanceof Cancelled) throw err;
      return `could not look for enemies (${(err as Error).message.slice(0, 60)})`;
    }
  }

  private async insertItems(e: { name: string; position: Pos }, item: string, count?: number, about?: boolean): Promise<Result<{ moved: number; requested: number | null; from?: string; why?: string }>> {
    const r = await this.inReach(e);
    if (!r.ok) return r;
    const slotted = isModule(item) ? await this.giveModules(r.entity, item, count) : undefined;
    if (slotted) return slotted.ok ? { ...slotted, requested: count ?? null } : slotted;
    let moved = 0;
    // A full bag stops the hand-out from the gun's slots: what the bag holds goes first, then the slots as room appears.
    for (let round = 0; ; round++) {
      const left = count === undefined ? undefined : count - moved;
      // Crafted and quick-transferred ammunition lands in the weapon's ammo slots, not in the bag: it goes to the bag first.
      const handed = await this.handOut(item, left);
      if (!handed.ok && !(await this.held(item))) return moved ? { ok: true, moved, requested: count ?? null, why: handed.reason } : { ...handed, moved: 0 };
      const own = handed.ok && handed.kept ? { kept: handed.kept } : {};
      const put = handed.ok && handed.inHand ? await this.putHeld(r.entity, item, left, own) : await this.putCarried(r.entity, e, item, left, own, about);
      if (!put.ok) return moved ? { ok: true, moved, requested: count ?? null, why: put.reason } : put;
      moved += put.moved;
      if (handed.ok || left === undefined || !put.moved || put.moved >= left || round === 3) return { ...put, moved, requested: count ?? null };
    }
  }

  /**
   * insertItems' part for a module that goes into the module slots; undefined when it goes elsewhere (a chest, an ingredient of the recipe).
   * One Ctrl+click fills every slot, also those of a lower module of the same kind, which comes back to the bag: used when that is what is
   * wanted. Fewer than that are put into the empty slots one by one. share: its part of the bag when several machines are filled without a count. Which modules the machine and its recipe take is read before anything moves.
   */
  private async giveModules(entity: Entity, item: string, count?: number, share?: number): Promise<Result<{ moved: number; why?: string }> | undefined> {
    const fit = await readModuleFit(this.bridge, this.name, entity.name, entity.position, item);
    if (!fit || fit.input) return undefined;
    const bar = moduleRefusal(entity.name, item, fit);
    if (bar) return { ok: false, reason: bar, moved: 0 };
    if (!fit.slots) return undefined;
    const start = await this.held(item), room = moduleRoom(fit), want = Math.min(count ?? share ?? room, room, start);
    if (!start) return { ok: false, reason: 'not in inventory', moved: 0 };
    if (!room) return this.fullSlots(entity, item, fit, Math.min(count ?? share ?? fit.slots, start));
    const click = want === room || want === start;
    let moved = 0, why = '';
    try {
      if (click) {
        const pick = await this.pickItem(item, (n) => (n >= want ? 0 : 1));
        if (!pick.ok) return { ...pick, moved: 0 };
        const g = await this.closeGui();
        if (!g.ok) return { ...g, moved: 0 };
        const sel = await this.select(entity);
        if (!sel.ok) return { ...sel, moved: 0 };
        const aimed = await this.aim(sel.at, sel.screen, { entity });
        if (!aimed.ok) return { ...aimed, moved: 0 };
        await this.ctrlClick(aimed.screen);
        moved = start - (await this.until(() => this.held(item), (n) => n <= start - want, 800)).value;
      }
      const left = Math.min(want, fit.empty) - moved;
      if (left > 0) {
        const d = await this.dropItems(entity, item, left);
        moved += d.moved;
        why = d.why;
      }
    } finally {
      await this.clearCursor().catch(() => {});
    }
    // Every empty slot has its module and yet fewer went in than wanted: lower modules stayed where they are.
    if (moved < want && moved >= fit.empty) why = await this.lowerStayed(item, room - Math.max(0, moved), room, want, start, click);
    if (moved <= 0) return { ok: false, reason: why, moved: 0 };
    const notes = [
      ...(moved > fit.empty ? [`${moved - fit.empty} lower module${moved - fit.empty > 1 ? 's' : ''} came out to your bag`] : []),
      ...(moved < want ? [why] : count !== undefined && moved < count ? [moved >= room ? `all ${fit.slots} module slots are full now: the rest stays in your bag` : `no more ${item} to give`] : []),
    ];
    return { ok: true, moved, ...(notes.length ? { why: notes.join('; ') } : {}) };
  }

  /** Refused full-slot calls (machine kind, module, what sits there), so a repeat answers in one line. A player knows no tasks: forgotten after 10 minutes. */
  private fullRefused?: Map<string, { at: string; time: number }>;

  /** A machine without a slot for the module: it has that very module everywhere (nothing to do), or others sit there, with the calls that swap them. */
  private fullSlots(entity: Entity, item: string, fit: ModuleFit, want: number): Result<{ moved: number; why?: string }> {
    const items = fit.items ?? [], others = items.filter((i) => i.name !== item);
    if (!others.length) return { ok: true, moved: 0, why: `the ${entity.name} already has them: ${item} in all ${fit.slots} module slots, nothing to do` };
    const { x, y } = entity.position, key = [entity.name, item, ...items.map((i) => `${i.count} ${i.name}`)].join('|');
    const first = (this.fullRefused ??= new Map()).get(key);
    // By slot, never take_from by name: on a machine that uses or makes the module that takes ingredients or output. The first want + own slots hold at least want other modules.
    const own = items.reduce((s, i) => s + (i.name === item ? i.count : 0), 0);
    const picked = Array.from({ length: Math.min(fit.slots, want + own) }, (_, i) => i + 1);
    if (first && Date.now() - first.time < 600_000) return { ok: false, reason: `module slots full as before: swap as answered for ${first.at} (pick_from_slot role modules slot ${picked.join(', ')} at ${x}, ${y}, then insert_into)`, moved: 0 };
    this.fullRefused.set(key, { at: `${x}, ${y}`, time: Date.now() });
    const takes = picked.map((slot) => `pick_from_slot {"name":"${entity.name}","x":${x},"y":${y},"role":"modules","slot":${slot},"reason":""}`);
    return { ok: false, reason: `${fullText(entity.name, fit)}. To swap, call ${takes.join(' and ')}, then call insert_into again`, moved: 0 };
  }

  /** Why `left` lower modules are still in the slots of a machine that got `want` of the `start` modules carried. Read with an empty hand: the slot a stack came from counts as free. */
  private async lowerStayed(item: string, left: number, room: number, want: number, start: number, clicked: boolean): Promise<string> {
    const lower = `${left} lower module${left > 1 ? 's' : ''} stayed in the slots`;
    if (!clicked) return `${lower}: to change them call for this machine alone, without a count and with ${room} ${item} in your bag (this call had ${want} for it)`;
    if ((await this.freeSlots().catch(() => undefined)) === 0) return `${lower}, there is no room for them: ${BAG_FULL}`;
    return start < room ? `${lower}: ${room} ${item} are needed to change them all, you had ${start}` : `${lower}: the click did not change them`;
  }

  /** insertItems' part for a stack that stays in the hand (the bag is full): straight from it, whatever the target, so no window. */
  private async putHeld(entity: Entity, item: string, count: number | undefined, own: { kept?: string }): Promise<Result<{ moved: number; requested: number | null; why?: string }>> {
    const held = await this.held(item), n = Math.min(count ?? held, held);
    const d = await this.dropItems(entity, item, n, BURST);
    if (!d.moved) return { ok: false, reason: d.why, moved: 0 };
    const why = d.moved < (count ?? held) ? 'your bag is full, so it was given from your hand: call again for the rest' : undefined;
    return { ok: true, moved: d.moved, requested: count ?? null, ...own, ...(why ? { why } : {}) };
  }

  /**
   * insertInto's part for a locomotive: the fuel goes from the hand into it with no window (Ctrl+click for all of a stack, the drop-item
   * key for fewer). Its own window opens in the map view, with no bag to take from. One that moves and a thing it does not burn are refused.
   */
  private async fuelLoco(e: { name: string; position: Pos }, item: string, count: number | undefined, about?: boolean, also?: Pos[]): Promise<Result<{ moved: number; requested: number | null; why?: string }>> {
    const no = (reason: string) => ({ ok: false as const, reason, moved: 0 });
    const { x, y } = e.position;
    if (also?.length) return no('one locomotive a call: call again for the other one with its x, y');
    const l = await readFuelling(this.bridge, this.name, e.position, item);
    if (!l) return no(`no locomotive at ${x}, ${y}: a train that drove off is elsewhere now, look for it again`);
    if (!l.fuel) return no(`${item} is not a fuel a locomotive burns: give a fuel such as solid-fuel, rocket-fuel or coal`);
    if (l.speed !== 0) return no(`the train at ${x}, ${y} is moving: a locomotive is fuelled only while it stands, so call again when it has stopped`);
    // open_entity on a locomotive leaves the map view up: back to the character first
    const g = await this.closeGui();
    if (!g.ok) return { ...g, moved: 0 };
    const m = await this.closeMap();
    if (!m.ok) return { ...m, moved: 0 };
    const r = await this.inReach(e);
    if (!r.ok) return { ...r, moved: 0 };
    return this.putCarried(r.entity, e, item, count, {}, about);
  }

  /** Ctrl+click on a bag stack beside the open window of e: every stack of it, as far as e takes it. 0: nothing went, the hand is next. */
  private async giveAll(e: { name: string; position: Pos }, item: string, start: number): Promise<number> {
    const o = await this.openEntity(e);
    if (!o.ok) return 0;
    try {
      const at = await this.slotFinder(o.opened), slot = (await this.bagSlots()).find(([, name]) => name === item)?.[0];
      const point = typeof at === 'string' || !slot ? null : at('character', slot);
      if (!point) return 0;
      await this.modClicks('Left Ctrl', [point]);
      const got = start - (await this.until(() => this.held(item), (n) => n < start, 800)).value;
      if (got <= 0) this.cost?.failed.add('all');
      return Math.max(0, got);
    } finally {
      await this.closeGui().catch(() => {});
    }
  }

  /**
   * The same item for several machines or chests of one kind: the stack stays in the hand and each gets count (none: an even share of
   * the bag) by Ctrl+left or Ctrl+right, no window open. Those out of reach are walked to as with loadTurrets.
   */
  private async insertMany(name: string, spots: Pos[], item: string, count: number | undefined, about?: boolean, mixed?: boolean): Promise<Result<{ moved: number; requested: number | null; why?: string; machines: { x: number; y: number; moved: number }[] }>> {
    const got = spots.map(() => 0), notes: string[] = [];
    let first = '';
    const total = () => got.reduce((s, n) => s + n, 0);
    try {
      for (const [i, position] of spots.entries()) {
        const e = { name, position }, where = `the ${name} at ${position.x}, ${position.y}`;
        const skip = (why: string) => { first ||= why; notes.push(`${where}: ${why}`); };
        if (dist(spots[0], position) > TURRET_SPREAD) { skip(`${Math.round(dist(spots[0], position))} tiles from the first, not walked to: a call of its own`); continue; }
        let r = await this.inReach(e);
        if (!r.ok && /out of reach|off screen/.test(r.reason)) {
          if (i === 0) return { ...r, moved: 0 }; // the caller walks, as for one machine
          const near = await this.enemyNear();
          if (near) { skip(`${near}: not walked to`); continue; }
          const w = await this.walkBetween(position);
          r = w.ok ? await this.inReach(e) : w;
        }
        if (!r.ok) {
          const stop = (r as { interrupted?: StopReason }).interrupted;
          if (stop) throw new Cancelled(stop);
          skip(r.reason);
          continue;
        }
        const other = mixed ? undefined : await this.feedsOther(e, item);
        if (other?.refuse) { skip(other.refuse); continue; }
        if (i === 0) await this.handOut(item, count, spots.length);
        const held = await this.held(item);
        if (!held) { skip(total() ? `no more ${item} to give` : 'not in inventory'); break; }
        const want = Math.min(held, count ?? Math.max(1, Math.floor(held / (spots.length - i))));
        const slotted = isModule(item) ? await this.giveModules(r.entity, item, count, want) : undefined;
        if (slotted) {
          got[i] = Number(slotted.moved);
          if (!slotted.ok) skip(slotted.reason);
          else if (slotted.why) notes.push(`${where}: ${slotted.why}`);
          continue;
        }
        const easy = about || (count === undefined && want >= 10);
        const d = await this.dropItems(r.entity, item, want, BURST, easy ? await this.near(item, want) : undefined);
        got[i] = d.moved;
        if (!d.moved && !d.gone && easy) { // no easy number in the hand: by the slots of its window
          await this.clearCursor();
          const put = await this.putCarried(r.entity, e, item, want, {}, about === false ? false : undefined);
          got[i] = Number(put.moved) || 0;
          if (!put.ok) d.why = put.reason;
        }
        if (!got[i]) skip(d.gone ? 'it is gone' : d.why);
        else if (got[i]! < (easy ? aboutRange(want, 0).lo : want)) notes.push(`${where}: only ${got[i]} went in`);
        else if (count !== undefined && want < count) notes.push(`${where}: ${got[i]}, no more ${item} to give`);
        if (got[i] && other?.note) notes.push(other.note);
      }
    } finally {
      await this.clearCursor().catch(() => {});
    }
    // Notes without anything moved and nothing refused: every machine has the modules already.
    if (!total() && (first || !notes.length)) return { ok: false, reason: first || 'nothing moved', moved: 0 };
    return { ok: true, moved: total(), requested: count === undefined ? null : count * spots.length, ...(notes.length ? { why: notes.join('; ') } : {}), machines: spots.map((p, i) => ({ x: p.x, y: p.y, moved: got[i]! })) };
  }

  private async near(item: string, count: number): Promise<{ lo: number; hi: number }> { return aboutRange(count, await this.stackSize(item)); }

  /** insertItems' part for what the bag holds. */
  private async putCarried(entity: Entity, e: { name: string; position: Pos }, item: string, count: number | undefined, own: { kept?: string }, about?: boolean): Promise<Result<{ moved: number; requested: number | null; from?: string; why?: string }>> {
    // A chest: stacks are moved inside its window, whatever the number.
    // So is the trunk of a car or tank (its fuel slot is filled by drive_to).
    if (/chest|^car$|^tank$/.test(e.name)) { const put = await this.fillChest(e, item, count, about); return put.ok ? { ...put, ...own } : put; }
    const start = await this.held(item);
    if (!start) return { ok: false, reason: 'not in inventory', moved: 0 };
    if (about && count !== undefined && count < start) {
      // The hand's stack or half of it, no window open. Nothing done when that is no easy number: the slot clicks below then.
      const d = await this.dropItems(entity, item, count, 1, await this.near(item, count));
      await this.clearCursor();
      if (d.moved) return { ok: true, moved: d.moved, requested: count, ...own, ...(d.moved < aboutRange(count, 0).lo ? { why: `${d.why}: the rest stays in your bag` } : {}) };
    }
    if (count !== undefined && count < start && e.name !== 'locomotive') {
      // Ctrl+click moves a whole stack. For an exact count the target decides where the item goes, and the count is split off
      // with right clicks, as a player does. Rule: a container takes it in its main inventory (a slot already holding the item,
      // else the first empty one); a machine with a fuel inventory takes a fuel item there (a burner machine's fuel wins over
      // being an ingredient, e.g. wood or coal); a furnace takes anything else in its input slot; an assembling machine and a rocket silo have one input
      // slot per ingredient of its recipe, in the recipe's order. Every other target (turrets; labs: slot depends on the pack) gets
      // the items one at a time with the drop-item key, below.
      const pr: { fuel: boolean; stack: number } = await senses.query(this.bridge, 'local p = prototypes.item[A.item] return helpers.table_to_json{fuel = p and p.fuel_value and p.fuel_value > 0 and true or false, stack = p and p.stack_size or 1}', { item });
      let moved = 0, why = 'no slot takes it';
      try {
        let again = true, enough = count;
        // A fuel slot: after this, counted from the open window, the count is given up for the nearest easy number.
        let until: number | undefined;
        while (moved < enough && again) {
          const o = await this.openEntity(e);
          if (!o.ok) { why = o.reason; break; }
          until ??= about === false ? Infinity : Date.now() + FUEL_EXACT_MS;
          const inv = o.opened.inventories;
          let where: { role: string; slots: number[] } | null = null;
          if (inv.contents) {
            const items = inv.contents.items;
            const same = items.filter((i) => i.name === item).map((i) => i.slot);
            const empty = Array.from({ length: inv.contents.size }, (_, k) => k + 1).filter((k) => !items.some((i) => i.slot === k));
            where = { role: 'contents', slots: [...same, ...empty.slice(0, 1)] };
          } else if (inv.input && o.opened.type === machines.TOWER) {
            const items = inv.input.items;
            const same = items.filter((i) => i.name === item).map((i) => i.slot);
            const empty = Array.from({ length: inv.input.size }, (_, k) => k + 1).filter((k) => !items.some((i) => i.slot === k));
            where = { role: 'input', slots: [...same, ...empty.slice(0, 1)] };
          } else if (inv.fuel && pr.fuel) where = { role: 'fuel', slots: [1] };
          else if (inv.input && /furnace/.test(e.name)) where = { role: 'input', slots: [1] };
          else if (inv.input && (o.opened.type === 'assembling-machine' || o.opened.type === 'rocket-silo') && o.opened.recipe) {
            const solid: { names: string[] } = await senses.query(this.bridge, 'local r, n = prototypes.recipe[A.recipe], {} for _, i in ipairs(r and r.ingredients or {}) do if i.type ~= "fluid" then n[#n+1] = i.name end end return helpers.table_to_json{names = n}', { recipe: o.opened.recipe });
            const at = Array.isArray(solid.names) ? solid.names.indexOf(item) + 1 : 0;
            if (at > 0) where = { role: 'input', slots: [at] };
          }
          if (!where) { if (moved === 0) { await this.closeGui(); where = null; } break; }
          again = false;
          // A machine or fuel slot may end up to a fifth short when 20 or more are asked and that saves clicks; a chest never, nor a machine that waits for all of it.
          enough = count >= 20 && about !== false && where.role !== 'contents' && !waitsForAll(e.name) ? count - Math.floor(count / 5) : count;
          for (const slot of where.slots) {
            const n = Math.min(count - moved, pr.stack);
            const before = await this.held(item);
            const put = await this.putInSlot(e, where.role, slot, { item, n, min: Math.min(n, Math.max(1, enough - moved)), ...(where.role === 'fuel' ? { until } : {}) });
            await this.clearCursor();
            if (put.ok) { moved += put.count; again = true; break; }
            why = put.reason;
            // A click that was only late has landed by now: count it and plan again, never ask for the same items twice.
            const late = before - (await this.held(item));
            if (late > 0) { moved += late; again = true; break; }
          }
        }
        await this.clearCursor();
        await this.closeGui();
      } catch (err) {
        await this.clearCursor().catch(() => {});
        throw err;
      }
      if (moved > count) return { ok: true, moved, requested: count, why: `${moved} went in instead of ${count}: the exact number could not be counted out quickly, and extra fuel is no harm` };
      if (moved > 0) return { ok: true, moved, requested: count, ...own };
      if (why !== 'no slot takes it' && !/^assembling-machine/.test(e.name)) return { ok: false, reason: why, moved: 0 };
      // no known slot for this target (or an assembling machine's slot refused the split): fall through to the whole-stack move below
    }
    let last = start;
    try {
      const n = Math.min(count ?? start, start);
      // Less than all of it: only presses can do that. A whole-stack move here would put in too much.
      if (n < start) {
        const d = await this.dropItems(entity, item, n, BURST);
        if (!d.moved) return { ok: false, reason: d.why, moved: 0 };
        const part = count === undefined ? undefined : d.moved < Math.min(n, DROP_MAX) ? `the ${e.name} takes no more: the rest stays in your bag` : d.moved < n ? `one call puts at most ${DROP_MAX} into a ${e.name}: call again for the rest` : undefined;
        return { ok: true, moved: d.moved, requested: count ?? null, ...own, ...(part ? { why: part } : {}) };
      }
      // Several stacks and all of them wanted: one Ctrl+click in the machine's window gives what fits.
      if (!/turret$|^locomotive$/.test(e.name) && (await this.bagSlots()).filter(([, name]) => name === item).length > 1) {
        const all = await this.giveAll(e, item, start);
        if (all) return { ok: true, moved: all, requested: count ?? null, ...own, ...(all < start ? { why: `the ${e.name} took only that much: the rest stays in your bag` } : {}) };
      }
      // A locomotive's hand fills up again from the bag once a whole stack went in: only a part of one says it is full.
      const loco = e.name === 'locomotive';
      let full = false;
      for (;;) {
        const pick = await this.pickItem(item);
        if (!pick.ok) return { ...pick, moved: start - last };
        const g = await this.closeGui();
        if (!g.ok) return { ...g, moved: start - last };
        const sel = await this.select(entity);
        if (!sel.ok) return { ...sel, moved: start - last };
        const aimed = await this.aim(sel.at, sel.screen, { entity: entity });
        if (!aimed.ok) return { ...aimed, moved: start - last };
        await this.ctrlClick(aimed.screen);
        const t = await this.until(() => this.held(item), (n) => n < last, 800);
        if (!t.held && last < start) { full = loco; break; } // full after the stacks before
        if (!t.held) return { ok: false, reason: 'nothing moved (full, or it does not take this item)', moved: start - last };
        const went = last - t.value;
        last = t.value;
        // the target took a part of the stack: the hand keeps the rest
        const part = loco ? went < pick.count : !!(await this.self()).cursor?.count;
        await this.clearCursor();
        if (part) return { ok: true, moved: start - last, requested: count ?? null, why: `the ${e.name} took only that much: the rest stays in your bag` };
        if ((count === undefined && /turret$/.test(e.name)) || start - last >= (count ?? start) || last === 0) break; // a turret holds one stack
      }
      return { ok: true, moved: start - last, requested: count ?? null, ...own, ...(full ? { why: `the ${e.name} took only that much: the rest stays in your bag` } : {}) };
    } finally {
      await this.clearCursor().catch(() => {});
    }
  }

  /**
   * Puts n of item into e from the hand, no window open, with the fewest actions (planGive): Ctrl+left gives all the hand holds,
   * Ctrl+right half of it, the drop-item key one (measured: one press moves one item into a gun turret and a lab). about: an easy
   * number in lo..hi will do, with at most FEW_SINGLES presses. Keys and clicks only while the game has exactly e selected, so nothing
   * lands on the ground. Each step is verified by the item total; two presses in a row that change nothing stop it (full, or it does
   * not take the item), and so do DROP_MAX presses. The rest stays in the hand: the caller clears it.
   */
  private async dropItems(e: Entity, item: string, n: number, burst = 1, about?: { lo: number; hi: number }): Promise<{ moved: number; why: string; gone?: boolean; lying?: number }> {
    const start = await this.held(item);
    let last = start;
    let why = 'nothing moved (full, or it does not take this item)';
    const without = new Set<Give>();
    let pressedAll = 0;
    const planned = (have: number, given: number) => planGive(have, n - given, { without, ...(about ? { lo: about.lo - given, hi: about.hi - given } : {}) });
    for (let dud = 0; start - last < (about?.lo ?? n) && dud < 2 && pressedAll < (about ? FEW_SINGLES + 2 : DROP_MAX);) {
      let s = await this.self();
      if (s.cursor?.name !== item) {
        const pick = await this.pickItem(item, (count) => { const g = planned(count, start - last); return g.gives.length + (g.moves < n - (start - last) ? 2 : 0); });
        if (!pick.ok) { why = pick.reason; break; }
        const g = await this.closeGui();
        if (!g.ok) { why = g.reason; break; }
        s = await this.self();
      }
      const hand = s.cursor?.count, plan = hand === undefined ? undefined : planned(hand, start - last), next = plan?.gives[0];
      if (about && plan && plan.singles > FEW_SINGLES) { why = NOT_EASY; break; } // too many presses: the caller has another way
      if (next === 'all' || next === 'half') {
        const sel = await this.select(e);
        const aimed = sel.ok ? await this.aim(sel.at, sel.screen, { entity: e }) : sel;
        if (!aimed.ok) { why = `could not put the cursor on the ${e.name}: ${aimed.reason}`; break; }
        await this.ctrlClick(aimed.screen, next === 'half' ? MOUSE.right : MOUSE.left);
        const goal = next === 'all' ? hand! : Math.floor(hand! / 2), was = last;
        last = (await this.until(() => this.held(item), (k) => k <= was - goal, 800)).value;
        if (last < was - Math.ceil(goal + 1)) { without.add(next); this.cost?.failed.add(`hand ${next} gave ${was - last}`); }
        if (last === was) { without.add('all').add('half'); this.cost?.failed.add(next === 'all' ? 'hand stack' : 'hand half'); if (about) break; } // one press tells whether it is full
        else if (was - last < goal) { why = `the ${e.name} takes no more`; break; }
        continue;
      }
      if (!(s.selected?.name === e.name && dist(s.selected.position, e.position) < 0.01)) {
        const sel = await this.select(e);
        if (!sel.ok) { why = `could not put the cursor on the ${e.name}: ${sel.reason}`; break; }
      }
      // One press first; once one has moved an item, up to burst of them in a row (each at most one item, so never more than n).
      const ones = plan ? plan.gives.findIndex((g) => g !== 'one') : -1;
      const size = dud === 0 && last < start ? Math.min(burst, ones > 0 ? ones : n - (start - last), last, DROP_MAX - pressedAll) : 1;
      let pressed = 0;
      while (pressed < size) {
        if (pressed) { // presses with no frame between them are lost (measured; 20 ms is enough); the gap is used to look
          const [, there] = await Promise.all([new Promise((r) => setTimeout(r, BURST_GAP_MS)), this.stillSelected(e)]);
          if (!there) break;
        }
        await this.tap('drop-cursor', 25);
        pressed++;
      }
      pressedAll += pressed;
      if (this.cost) this.cost.singles += pressed;
      const lost = burst > 1 && !(await this.stillSelected(e));
      const t = await this.until(() => this.held(item), (k) => k <= last - pressed, pressed > 1 ? 400 : 800);
      t.held = t.value < last;
      dud = t.held ? (t.value > last - pressed ? 1 : 0) : dud + 1; // only a part of a row went in: probably full, one press tells
      last = t.value;
      if (lost && await this.isGone(e)) break;
    }
    if (burst > 1 && start - last < n && await this.isGone(e)) {
      // Presses sent before the client showed it gone dropped their item where it stood: what lies there did not go in.
      const lying = Math.min(start - last, (await this.lyingAt(e.position)));
      return { moved: start - last - lying, why, gone: true, lying };
    }
    return { moved: start - last, why };
  }

  /**
   * Takes the stack of magazines, or with a right click half of it, into the hand from which one Ctrl+click gives a number in lo..hi. Nothing is
   * clicked when the hand does already, or no stack would. The hand is a full stack again after each give while the bag has more (measured
   * on 2.1.25), so a quarter of a stack needs this each time.
   */
  private async handNear(item: string, n: number, about: { lo: number; hi: number }): Promise<void> {
    const hand = (await this.self()).cursor;
    if (hand?.name === item && planGive(hand.count, n, about).singles <= FEW_SINGLES) return;
    const held = await this.held(item), stack = MAGAZINE_STACK; // the bag merges its stacks: full ones and one rest
    let best: { count: number; half: boolean; off: number } | undefined;
    for (const count of [Math.min(held, stack), held % stack]) for (const half of [false, true]) {
      const h = half ? Math.ceil(count / 2) : count;
      for (const g of [h, Math.floor(h / 2)]) if (g > 0 && g >= about.lo && g <= about.hi && (!best || Math.abs(g - n) < best.off)) best = { count, half, off: Math.abs(g - n) };
    }
    if (!best || !(await this.clearCursor()).ok) return;
    const slot = (await this.bagSlots()).find(([, name, count]) => name === item && count === best.count);
    if (!slot || !(await this.openInventory()).ok) return;
    const f = await this.guiSlot(null, 'character', slot[0]);
    if (f.ok) {
      await this.click(f.at, best.half ? MOUSE.right : MOUSE.left);
      await this.until(() => this.self(), (s) => !!s.cursor, 800);
    }
    await this.closeGui();
  }

  /** dropItems with an easy number near n when the hand has one, or gets one from the bag (pick); else exactly n by presses. */
  private async giveNear(e: Entity, item: string, n: number, about?: { lo: number; hi: number }, pick = false): ReturnType<Player['dropItems']> {
    if (!about) return await this.dropItems(e, item, n, BURST);
    if (pick && about.lo > FEW_SINGLES) await this.handNear(item, n, about);
    const d = await this.dropItems(e, item, n, BURST, about);
    if (d.gone || d.moved >= about.lo || d.why !== NOT_EASY) return d;
    const rest = await this.dropItems(e, item, n - d.moved, BURST);
    return { ...rest, moved: d.moved + rest.moved };
  }

  private async stillSelected(e: Entity): Promise<boolean> {
    try {
      const a = await this.self();
      return a.selected?.name === e.name && dist(a.selected.position, e.position) < 0.01;
    } catch (err) {
      if (err instanceof Cancelled) throw err;
      return false; // cannot see it: send nothing more blind
    }
  }

  /** Items lying on the ground where an entity stood (on screen; a press drops one item each). */
  private async lyingAt(at: Pos): Promise<number> {
    try {
      const found = await this.nearby(2.5, { center: at, names: ['item-on-ground'], limit: 20 });
      return Array.isArray(found) ? found.length : 0;
    } catch (err) {
      if (err instanceof Cancelled) throw err;
      return 0;
    }
  }

  /** True only when the game's query answers and e is not there. */
  private async isGone(e: Entity): Promise<boolean> {
    try {
      const found = await this.nearby(0.1, { center: e.position, names: [e.name], limit: 1 });
      return Array.isArray(found) && !found.length;
    } catch (err) {
      if (err instanceof Cancelled) throw err;
      return false;
    }
  }

  /**
   * Fast transfer out of an entity in reach: with an empty hand, Ctrl+left-click takes the whole
   * output (furnace, assembler) or the whole contents (chest). Verified by the inventory growing.
   * Returns what was gained.
   */
  async takeFrom(e: { name: string; position: Pos }, item?: string, opts: { /** With item: click only a slot of the output, never the input or fuel. */ outputOnly?: boolean; /** Exactly this many; 0 or omitted: all. */ count?: number; /** An easy number near count will do. */ about?: boolean } = {}): Promise<Result<{ taken: Record<string, number>; requested?: number; /** What stays in a body taken as a whole. */ left?: machines.BodyHolds; why?: string }>> {
    if (e.name === 'locomotive') return { ok: false, reason: LOCO_KEEPS };
    const bagged = async (): Promise<Map<string, number>> => sum(await this.carried());
    const inSlots = async () => sum((await this.ammoSlots()).map(([, name, count]) => ({ name, count })));
    let before: Map<string, number> | undefined;
    this.startCost();
    try {
      // without an item the click would take the robots out of the network
      if (e.name === 'roboport' && item === undefined) return { ok: false, reason: 'say which item to take from a roboport (construction-robot, logistic-robot or repair-pack): took nothing' };
      before = await bagged();
      const slots = await inSlots();
      if (e.name === 'gun-turret') this.seenTurrets?.clear();
      const r = e.name === 'gun-turret' ? await this.takeFromTurret(e, item, opts.count)
        : opts.count ? await this.takeCount(e, item, opts.count, !!opts.outputOnly, !!opts.about) : await this.takeAll(e, item, opts);
      if (!r.ok) return r;
      // Quick-transferred ammunition may land in the gun's slots: say which of it did.
      const landed = [...await inSlots()].map(([n, c]) => [n, Math.min(c - (slots.get(n) ?? 0), r.taken[n] ?? 0)] as const).filter(([, c]) => c > 0);
      return landed.length ? { ...r, in_ammo_slots: Object.fromEntries(landed) } as typeof r : r;
    } catch (err) {
      if (!(err instanceof Cancelled)) throw err;
      await this.stoppedTransfer();
      const taken: Record<string, number> = {};
      for (const [n, c] of before ? await bagged() : []) if (c > (before!.get(n) ?? 0)) taken[n] = c - (before!.get(n) ?? 0);
      const got = Object.entries(taken).map(([n, c]) => `${c} ${n}`).join(', ') || 'nothing';
      return { ok: false, reason: `${err.message}; took ${got} before that`, interrupted: err.why, taken };
    } finally {
      this.endCost();
    }
  }

  /** take_from on a gun turret, hand empty: Ctrl+click takes its magazines, Ctrl+right click half of them. No window opens. */
  private async takeFromTurret(e: { name: string; position: Pos }, item?: string, count?: number): Promise<Result<{ taken: Record<string, number>; requested?: number; why?: string }>> {
    const r = await this.inReach(e);
    if (!r.ok) return r;
    const c = await this.clearCursor();
    if (!c.ok) return c;
    const lies = await this.turretAmmo(r.entity);
    if (lies === undefined) return { ok: false, reason: 'could not see what is in the turret: took nothing' };
    if (!lies) return { ok: false, reason: 'the turret is empty' };
    if (item !== undefined && item !== lies.name) return { ok: false, reason: `the turret holds ${lies.count} ${lies.name}, no ${item}` };
    const half = !!count && count < lies.count;
    const most = Math.max(1, Math.floor(lies.count / 2)); // the game rounds half down
    if (half && count! < most) return { ok: false, reason: `a turret gives all ${lies.count} or half (${most}) at once: ask for one of those` };
    const sel = await this.select(r.entity);
    if (!sel.ok) return sel;
    const aimed = await this.aim(sel.at, sel.screen, { entity: r.entity });
    if (!aimed.ok) return aimed;
    const before = await this.have(lies.name); // they may join the own gun's stack instead of the bag
    await this.ctrlClick(aimed.screen, half ? MOUSE.right : MOUSE.left);
    const got = (await this.until(async () => (await this.have(lies.name)) - before, (n) => n > 0, 800)).value;
    if (got <= 0) return { ok: false, reason: 'nothing came out (bag full?)' };
    return { ok: true, taken: { [lies.name]: got }, ...(count ? { requested: count, ...(got !== count ? { why: `a turret gives all or half: ${got} came out` } : {}) } : {}) };
  }

  private async takeAll(e: { name: string; position: Pos }, item: string | undefined, opts: { outputOnly?: boolean }): Promise<Result<{ taken: Record<string, number> }>> {
    const r = await this.inReach(e);
    if (!r.ok) return r;
    const c = await this.clearCursor();
    if (!c.ok) return c;
    const before = sum(await this.carried());
    const gain = (inv: { name: string; count: number }[]) => {
      const out: Record<string, number> = {};
      for (const [n, c] of sum(inv)) if (c > (before.get(n) ?? 0)) out[n] = c - (before.get(n) ?? 0);
      return out;
    };
    const wait = () => this.until(async () => gain(await this.carried()), (x) => Object.keys(x).length > 0, 800);
    if (item === undefined && e.name === machines.BODY) return this.emptyBody(e);
    if (item === undefined) {
      const g = await this.closeGui();
      if (!g.ok) return g;
      const sel = await this.select(r.entity);
      if (!sel.ok) return sel;
      const aimed = await this.aim(sel.at, sel.screen, { entity: r.entity });
      if (!aimed.ok) return aimed;
      await this.ctrlClick(aimed.screen);
      const t = await wait();
      if (!t.held) return { ok: false, reason: (await this.freeSlots()) === 0 ? BAG_FULL : 'nothing taken (empty, or no output)' };
      return { ok: true, taken: t.value };
    }
    // One item: open the GUI and Ctrl+left-click one slot that holds it. Never click an empty
    // slot: that moves everything out.
    const o = await this.openEntity(e);
    if (!o.ok) return o;
    try {
      const spots = Object.entries(o.opened.inventories).filter(([role]) => role !== 'trash' && (!opts.outputOnly || role === 'output'))
        .flatMap(([role, s]) => s.items.filter((it) => it.name === item).map((it) => ({ role, slot: it.slot })));
      if (!spots.length) return { ok: false, reason: `item not in the entity: ${holds(o.opened.inventories)}` };
      const at = await this.guiSlot(o.opened, spots[0].role, spots[0].slot);
      if (!at.ok) return at;
      await this.ctrlClick(at.at); // measured: one Ctrl+click moves every stack of that item
      const t = await wait();
      if (!t.held) return { ok: false, reason: (await this.roomInBag(item)) === 0 ? BAG_FULL : 'nothing taken' };
      return { ok: true, taken: t.value };
    } finally {
      await this.closeGui().catch(() => {});
    }
  }

  /**
   * Everything out of a dead player's body (measured, 2.1.28): Ctrl+click on the body itself does nothing and mining it takes 4 s, but
   * in its window one Ctrl+click empties the slots of one kind and a second one on a slot now empty moves all the rest. What does not
   * fit stays, and left says what. The game takes the body away, and its window, when nothing is left in it.
   */
  private async emptyBody(e: { name: string; position: Pos }): Promise<Result<{ taken: Record<string, number>; left?: machines.BodyHolds; why?: string }>> {
    const o = await this.openEntity(e);
    if (!o.ok) return o;
    try {
      const had = o.opened.inventories.contents?.items ?? [];
      if (!had.length) return { ok: false, reason: 'the body is empty' };
      const kinds = [...new Set(had.map((i) => i.name))].map((n) => had.filter((i) => i.name === n)).sort((a, b) => a.length - b.length);
      const now = async () => { const w = await this.opened(); return w?.name === machines.BODY ? w.inventories.contents?.items ?? [] : null; };
      const total = (l: { count: number }[] | null) => (l ?? []).reduce((s, i) => s + i.count, 0);
      let stays: machines.Slots['items'] | null = had;
      /** One Ctrl+click on a slot; whether anything moved. */
      const click = async (slot: number): Promise<boolean> => {
        const at = await this.guiSlot(o.opened, 'contents', slot);
        if (!at.ok) return false;
        const was = total(stays);
        await this.ctrlClick(at.at);
        const r = await this.until(now, (l) => l === null || total(l) < was, 800);
        stays = r.value;
        return r.held;
      };
      if ((await this.freeSlots()) > 0) {
        const first = kinds[0]!;
        await click(first[0]!.slot); // the kind with the fewest stacks: a slot of it is empty then
        const gap = first.find((i) => stays && !stays.some((s) => s.slot === i.slot));
        if (stays?.length && gap) await click(gap.slot);
      } else { // no slot free: only what joins a part stack in the bag
        for (const k of kinds) if (stays?.length && (await this.roomInBag(k[0]!.name)) > 0) await click(k[0]!.slot);
      }
      if (stays === null && (await this.nearby(0.1, { center: o.opened.position, names: [e.name], limit: 1 })).length) return { ok: false, reason: 'the window of the body closed before it was empty: call again' };
      const rest: machines.Slots['items'] = stays ?? [];
      const taken: Record<string, number> = {};
      for (const [n, c] of sum(had)) { const got = c - (sum(rest).get(n) ?? 0); if (got > 0) taken[n] = got; }
      const left = rest.length ? { left: machines.bodyHolds(rest, rest.length) } : {};
      const free = await this.freeSlots();
      if (!Object.keys(taken).length) return { ok: false, reason: free === 0 ? BAG_FULL : 'nothing taken: call again', ...left };
      return { ok: true, taken, ...left, ...(rest.length ? { why: free === 0 ? BODY_LEFT : 'not all came out: call again' } : {}) };
    } finally {
      await this.closeGui().catch(() => {});
    }
  }

  // ---------- stacks between the bag and an open window ----------

  /** How many of item this player has on it: bag, hand and ammunition slots (ammunition taken from a chest may land there). */
  private async have(item: string): Promise<number> {
    const ammo: [number, string, number][] = await senses.query(this.bridge, AMMO_SLOTS, { player: this.name });
    return (await this.held(item)) + (Array.isArray(ammo) ? ammo : []).reduce((s, [, n, c]) => s + (n === item ? c : 0), 0);
  }

  /** Bag and ammunition slots, as the screen shows them. */
  private async carried(): Promise<{ name: string; count: number }[]> {
    return [...(await this.self()).inventory, ...(await this.ammoSlots()).map(([, name, count]) => ({ name, count }))];
  }

  private async bagSlots(): Promise<[number, string, number][]> {
    const slots = await senses.query(this.bridge, SLOTS, { player: this.name });
    return Array.isArray(slots) ? slots : [];
  }

  async freeSlots(): Promise<number> {
    const size = Number(await senses.query(this.bridge, MAIN_SIZE, { player: this.name }));
    return Math.max(0, size - (await this.bagSlots()).length);
  }

  private async stackSize(item: string): Promise<number> {
    return Number(await senses.query(this.bridge, 'local p = prototypes.item[A.item] return tostring(p and p.stack_size or 1)', { item })) || 1;
  }

  private async roomInBag(item: string): Promise<number> {
    const stack = await this.stackSize(item);
    const partial = (await this.bagSlots()).reduce((s, [, n, c]) => s + (n === item ? Math.max(0, stack - c) : 0), 0);
    return (await this.freeSlots()) * stack + partial;
  }

  /** Where the slots of the open window and of the bag beside it are, from one read of the screen; a reason when it cannot be read. */
  private async slotFinder(opened: machines.Opened, scrollTo: number[] = []): Promise<((role: string, slot: number) => Pos | null) | string> {
    if (opened.name === machines.BODY && scrollTo.length) await this.scrollBody(opened, scrollTo);
    const t = await readTree(this.bridge, this.window.pxPerPt);
    if (!t) return `cannot read the ${opened.name} window (${lastTreeError() || 'no gui op'}): clicked nothing`;
    const main = Number(await senses.query(this.bridge, MAIN_SIZE, { player: this.name }));
    const sizes: Record<string, number> = { ...Object.fromEntries(Object.entries(opened.inventories).map(([r, s]) => [r, s.size])), character: main };
    const body = opened.name === machines.BODY ? bodySlots(t, opened.inventories.contents?.size ?? 0) : null;
    return (role, slot) => {
      if (body && role === 'contents') { const w = body.get(slot); return w?.shown ? centre(w.rect) : null; }
      return (role === 'character' ? characterSlot(t, main, slot) : entitySlot(t, sizes, role, slot))?.at ?? null;
    };
  }

  /** Turns the wheel over the open window of a body until these slots are in sight; one notch is one row (measured, 2.1.28). */
  private async scrollBody(opened: machines.Opened, slots: number[]): Promise<void> {
    for (let i = 0; i < 10; i++) {
      const t = await readTree(this.bridge, this.window.pxPerPt), seen = t && bodySlots(t, opened.inventories.contents?.size ?? 0);
      if (!seen || slots.every((s) => seen.get(s)?.shown)) return;
      const inSight = [...seen].filter(([, w]) => w.shown).map(([n]) => n), first = Math.min(...inSight), last = Math.max(...inSight);
      if (!inSight.length) return;
      const lo = Math.min(...slots), hi = Math.max(...slots), up = lo < first;
      await this.moveMouse(centre(seen.get(first)!.rect));
      await this.wheel((up ? 1 : -1) * Math.max(1, Math.ceil((up ? first - lo : hi - last) / 10)));
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  /** One modifier held over a few clicks: Left Shift moves the stack under the cursor (right button: half of it), Left Ctrl every stack of its item. */
  private async modClicks(key: 'Left Shift' | 'Left Ctrl', points: Pos[], button: number = MOUSE.left): Promise<void> {
    try {
      await this.seq([
        { op: 'key', key, down: true }, { op: 'wait', ms: 40 },
        ...points.flatMap((p) => [
          { op: 'mouse_move', x: p.x, y: p.y }, { op: 'wait', ms: 30 },
          { op: 'mouse_button', button, down: true }, { op: 'wait', ms: 30 },
          { op: 'mouse_button', button, down: false }, { op: 'wait', ms: 30 },
        ]),
        { op: 'key', key, down: false },
      ]);
    } catch (err) {
      await this.releaseAll();
      throw err;
    }
  }

  /**
   * What insertInto and takeFrom took since the last transferCost(), which gives it once and starts anew. The loop writes it on the
   * tool's span: this is how it is found out in play which way of moving items works. began: only while a transfer runs.
   */
  private cost?: { began?: number; ms: number; actions: number; singles: number; clickMs: number; walkMs: number; failed: Set<string> };
  transferCost(): { actions: number; single_actions: number; click_ms: number; read_ms: number; walk_ms: number; failed_ways?: string } | undefined {
    const c = this.cost;
    this.cost = undefined;
    if (!c) return undefined;
    return {
      actions: c.actions, single_actions: c.singles, click_ms: Math.round(c.clickMs), walk_ms: Math.round(c.walkMs),
      read_ms: Math.max(0, Math.round(c.ms + (c.began ? Date.now() - c.began : 0) - c.clickMs - c.walkMs)), ...(c.failed.size ? { failed_ways: [...c.failed].join(', ') } : {}),
    };
  }
  private startCost(): void { (this.cost ??= { ms: 0, actions: 0, singles: 0, clickMs: 0, walkMs: 0, failed: new Set() }).began = Date.now(); }
  private endCost(): void {
    if (!this.cost?.began) return;
    this.cost.ms += Date.now() - this.cost.began;
    this.cost.began = undefined;
  }
  /** A walk inside a transfer: its time and keys are no clicks. */
  private async walkBetween(to: Pos): ReturnType<Player['walkTo']> {
    const c = this.cost, from = Date.now();
    this.cost = undefined;
    try { return await this.walkTo(to, 6); } finally { this.cost = c; if (c) c.walkMs += Date.now() - from; }
  }

  /** The cleanup of a stopped transfer: keys up, an empty hand, the window closed. */
  private async stoppedTransfer(): Promise<void> {
    await cleanup(async () => {
      await this.releaseAll();
      await this.emptyHand();
      await this.closeGui();
    }).catch(() => {});
  }

  /** Where the hand's stack goes back to before the window closes, while it holds items taken out of the entity. */
  private owed: Pos | null = null;
  private async emptyHand(): Promise<void> {
    if (this.owed && (await this.self()).cursor) await this.putBack(this.owed);
    this.owed = null;
    await this.clearCursor();
  }

  /**
   * Moves want of item between the bag and the window that is open with the fewest clicks (transfer-plan.ts), a surplus back too.
   * about: an easy number near want will do. The clicks of one plan go out together, then one look, and it is planned again from
   * what this player has now, so never from what the clicks should have done. A way that moved nothing is not used again in the
   * call (transferCost names it), and after SHORT_ROUNDS looks with less than clicked it ends. why: what stopped it short.
   */
  private async moveStacks(o: machines.Opened, roles: string[], item: string, want: number, dir: 'in' | 'out', about = false): Promise<{ moved: number; why?: string }> {
    const stack = await this.stackSize(item);
    let at = await this.slotFinder(o);
    const start = await this.have(item);
    const moved = async () => ((await this.have(item)) - start) * (dir === 'in' ? -1 : 1);
    if (typeof at === 'string') return { moved: 0, why: at };
    const without = new Set<TransferWay>();
    const main = Number(await senses.query(this.bridge, MAIN_SIZE, { player: this.name }));
    let why: string | undefined;
    for (let short = 0, round = 0; round < 20; round++) {
      const done = await moved();
      const w = await this.opened();
      if (!w) { why = 'the window closed'; break; }
      const bag = await this.bagSlots();
      const inBag: Slot[] = bag.filter(([, n]) => n === item).map(([slot, , count]) => ({ role: 'character', slot, count }));
      const inIt: Slot[] = roles.flatMap((role) => (w.inventories[role]?.items ?? []).filter((i) => i.name === item).map((i) => ({ role, slot: i.slot, count: i.count })));
      // A chest limited with the red X takes nothing into the slots behind it.
      const usable = Math.min(w.inventories[roles[0]]?.size ?? 0, roles[0] === 'contents' ? w.limit ?? Infinity : Infinity);
      const taken = new Set((w.inventories[roles[0]]?.items ?? []).map((i) => i.slot));
      const box = { stacks: inIt.map((s) => s.count), free: Array.from({ length: usable }, (_, i) => i + 1).filter((s) => !taken.has(s)).length };
      const mine = { stacks: inBag.map((s) => s.count), free: Math.max(0, main - bag.length), sorts: true };
      const [from, to] = dir === 'in' ? [mine, box] : [box, mine];
      const plan = planTransfer({ from, to, stack, n: want, done, about, oneWay: roles.length > 1 || roles[0] !== 'contents', without });
      if (!plan.acts.length || plan.moves === 0) {
        const room = to.free * stack + to.stacks.reduce((s, c) => s + Math.max(0, stack - c), 0);
        if (done >= want || (about && done >= aboutRange(want, stack).lo)) break;
        if (!from.stacks.length) why = dir === 'in' ? `you have no more ${item}` : `it holds no more ${item}`;
        else if (room <= 0) why = dir === 'in' ? `the ${o.name} is full${w.limit === undefined ? '' : ` (its slots are limited to ${w.limit})`}: the rest stays in your bag; put it in another chest or place a new one` : BAG_FULL;
        else why ??= `no click moved the rest (tried: ${[...without].join(', ')})`;
        break;
      }
      const batch = firstBatch(plan.acts, dir === 'in' ? inBag : inIt, dir === 'in' ? inIt : inBag, { from: dir === 'in', to: dir === 'out' });
      const clicked = [...batch.clicks.map((c) => c.at), ...(batch.hand ? [batch.hand.at] : [])];
      if (o.name === machines.BODY) { // a big one scrolls
        const f = await this.slotFinder(o, clicked.filter((s) => s.role === 'contents').map((s) => s.slot));
        if (typeof f === 'string') { why = f; break; }
        at = f;
      }
      const find = at, points = clicked.map((s) => find(s.role, s.slot));
      if (points.some((p) => !p)) { why = `cannot find the slot in the ${o.name} window: clicked nothing more`; break; }
      if (batch.hand) {
        const out = (dir === 'out') !== batch.back; // out of the entity
        const slotFor = (role: string) => async () => {
          const q = await this.slotWithRoom(role, item, stack);
          return q === null ? null : find(role, q);
        };
        await this.splitByHand(points[0]!, batch.hand.at.count, batch.hand.n, out, slotFor(out ? 'character' : roles[0]), out ? async () => points[0]! : slotFor('character'));
      } else {
        for (let i = 0; i < batch.clicks.length;) { // one key and button held over as many clicks as follow each other
          const { way } = batch.clicks[i]!;
          let j = i;
          while (j < batch.clicks.length && j - i < STACK_CLICKS && batch.clicks[j]!.way === way) j++;
          await this.modClicks(way === 'all' || way === 'halves' ? 'Left Ctrl' : 'Left Shift', points.slice(i, j) as Pos[], ...(way === 'halves' || way === 'half' ? [MOUSE.right] : []));
          i = j;
        }
      }
      const room = (batch.back ? from : to).free * stack + (batch.back ? from : to).stacks.reduce((s, c) => s + Math.max(0, stack - c), 0);
      const goal = Math.min(Math.abs(batch.moves), room), did = (m: number) => (batch.back ? done - m : m - done);
      const t = did((await this.until(moved, (m) => did(m) >= goal, 800)).value);
      if (t === goal) continue;
      if (t <= 0 || t > goal) for (const way of batch.hand ? ['hand' as const] : new Set(batch.clicks.map((c) => c.way))) { without.add(way); this.cost?.failed.add(way); } // it does nothing here, or something else than its text says
      if (t < goal && ++short === SHORT_ROUNDS) { why = `nothing more moved after ${SHORT_ROUNDS} tries (the ${dir === 'in' ? o.name : 'bag'} may be full)`; break; }
    }
    return { moved: Math.max(0, await moved()), why };
  }

  /**
   * A slot of role that takes another item now: one holding it with room, else an empty one. Read afresh before every click, because
   * the bag sorts itself and a stack moves to another slot.
   */
  private async slotWithRoom(role: string, item: string, stack: number): Promise<number | null> {
    let size: number, items: { slot: number; name: string; count: number }[];
    if (role === 'character') {
      size = Number(await senses.query(this.bridge, MAIN_SIZE, { player: this.name }));
      items = (await this.bagSlots()).map(([slot, name, count]) => ({ slot, name, count }));
    } else {
      const inv = (await this.opened())?.inventories[role];
      size = inv?.size ?? 0;
      items = inv?.items ?? [];
    }
    const partial = items.find((i) => i.name === item && i.count < stack);
    if (partial) return partial.slot;
    return Array.from({ length: size }, (_, i) => i + 1).find((s) => !items.some((i) => i.slot === s)) ?? null;
  }

  /**
   * Exactly n (less than the stack of have at from) out of that stack by the hand: all or half of it is taken up, then single clicks
   * either put the surplus back (back) or n into the other side (to).
   */
  private async splitByHand(from: Pos, have: number, n: number, out: boolean, to: () => Promise<Pos | null>, back: () => Promise<Pos | null>): Promise<void> {
    const hand = async () => (await this.self()).cursor?.count ?? 0;
    const singles = async (k: number, where: () => Promise<Pos | null>) => {
      for (let i = 0; i < k; i++) {
        const q = await where();
        const was = await hand();
        if (!q || !was) return;
        await this.rightClicks(q, 1, async () => was - (await hand()));
        if ((await hand()) === was) return;
      }
    };
    const plan = clickPlan(have, n, n);
    if (out) this.owed = from;
    await this.click(from, plan.half ? MOUSE.right : MOUSE.left);
    const got = (await this.until(hand, (c) => c > 0, 800)).value;
    if (got) {
      if (plan.singles) await singles(plan.singles, to);
      else {
        if (plan.back && got > n) await singles(got - n, back);
        const keep = await hand();
        const q = keep <= n ? await to() : null;
        if (q) {
          await this.click(q);
          await this.until(hand, (c) => c < keep, 800);
        }
      }
    }
    await this.emptyHand();
  }

  /** Why an item does not belong into a chest in reach: the chest feeds machines that cannot use it (feed-chest.ts); a note when their line goes on off screen and the item may go in (mayGoIn). A look that fails holds nothing up and is said on the console. */
  private async feedsOther(e: { name: string; position: Pos }, item: string): Promise<{ refuse?: string; note?: string } | undefined> {
    if (!/chest$/.test(e.name)) return undefined;
    try {
      const f = await chestFeeds(this.bridge, this.name, e.position, item, this.window);
      return f && (mayGoIn(f) ? { note: chestNote(f, item) } : { refuse: chestRefusal(f, item) });
    } catch (err) {
      if (err instanceof Cancelled) throw err;
      console.warn(`what the ${e.name} at ${e.position?.x},${e.position?.y} feeds could not be read: ${(err as Error).message.slice(0, 200)}`);
      return undefined;
    }
  }

  /** insert_into on a chest: count of item from the bag (omitted: all of it), moved inside its window. */
  private async fillChest(e: { name: string; position: Pos }, item: string, count?: number, about = false): Promise<Result<{ moved: number; requested: number | null; why?: string }>> {
    const c = await this.clearCursor();
    if (!c.ok) return { ...c, moved: 0 };
    const have = await this.held(item);
    if (!have) return { ok: false, reason: 'not in inventory', moved: 0 };
    const want = Math.min(count ?? have, have);
    const o = await this.openEntity(e);
    if (!o.ok) return { ...o, moved: 0 };
    try {
      if (!o.opened.inventories.contents) return { ok: false, reason: `${e.name} has no inventory to put ${item} in`, moved: 0 };
      const m = await this.moveStacks(o.opened, ['contents'], item, want, 'in', about);
      if (!m.moved) return { ok: false, reason: m.why ?? 'nothing moved', moved: 0 };
      const why = m.moved < want ? m.why : want < (count ?? 0) ? `you had only ${have}` : undefined;
      return { ok: true, moved: m.moved, requested: count ?? null, ...(why ? { why } : {}) };
    } finally {
      await this.emptyHand().catch(() => {});
      await this.closeGui().catch(() => {});
    }
  }

  /** take_from with a count: exactly that many of one item (about: an easy number near it; or all there is), out of the contents or output first. */
  private async takeCount(e: { name: string; position: Pos }, item: string | undefined, count: number, outputOnly: boolean, about = false): Promise<Result<{ taken: Record<string, number>; requested: number; why?: string }>> {
    const c = await this.clearCursor();
    if (!c.ok) return c;
    const o = await this.openEntity(e); // checks reach and walks the few steps the click needs
    if (!o.ok) return o;
    try {
      // Without an item: what was made or stored, never the fuel, ingredients or modules.
      const roles = Object.keys(o.opened.inventories).filter((r) => r !== 'trash' && (!outputOnly || r === 'output') && (item !== undefined || r === 'output' || r === 'contents'));
      const names = [...new Set(roles.flatMap((r) => o.opened.inventories[r].items.map((i) => i.name)))];
      if (item === undefined && names.length > 1) return { ok: false, reason: `say which item to take: it holds ${names.join(', ')}` };
      const what = item ?? names[0];
      if (what === undefined || !names.includes(what)) return { ok: false, reason: item === undefined ? 'nothing taken (empty, or no output)' : `item not in the entity: ${holds(o.opened.inventories)}` };
      if ((await this.roomInBag(what)) === 0) return { ok: false, reason: BAG_FULL };
      const m = await this.moveStacks(o.opened, roles, what, count, 'out', about);
      if (!m.moved) return { ok: false, reason: m.why ?? 'nothing taken' };
      return { ok: true, taken: { [what]: m.moved }, requested: count, ...(m.moved < count && m.why ? { why: m.why } : {}) };
    } finally {
      await this.emptyHand().catch(() => {});
      await this.closeGui().catch(() => {});
    }
  }

  /**
   * Gives whole bag stacks of item to a chest in reach, the biggest first, while the sum stays within n (moveStacks). A chest with no
   * room for them leaves the rest in the bag and the result says so. moved is what left the bag; the hand is empty on every exit.
   * foreign: nothing went in because of what the chest feeds (feedsOther). mixed skips that check, for what came out of this chest.
   */
  async stashInto(e: { name: string; position: Pos }, item: string, n: number, opts: { mixed?: boolean } = {}): Promise<Result<{ moved: number; note?: string }>> {
    const other = opts.mixed ? undefined : await this.feedsOther(e, item);
    if (other?.refuse) return { ok: false, reason: other.refuse, moved: 0, foreign: true };
    const c = await this.clearCursor();
    if (!c.ok) return c;
    const o = await this.openEntity(e);
    if (!o.ok) return o;
    try {
      const role = Object.keys(o.opened.inventories).find((r) => r === 'contents') ?? Object.keys(o.opened.inventories).find((r) => r !== 'trash');
      if (!role) return { ok: false, reason: `${e.name} has no inventory to put ${item} in`, moved: 0 };
      let whole = 0;
      for (const [, , count] of (await this.bagSlots()).filter(([, name]) => name === item).sort((a, b) => b[2] - a[2])) if (whole + count <= n) whole += count;
      if (!whole) return { ok: true, moved: 0 };
      const m = await this.moveStacks(o.opened, [role], item, whole, 'in');
      return m.moved < whole ? { ok: false, reason: m.why ?? 'nothing moved', moved: m.moved } : { ok: true, moved: m.moved, ...(other?.note ? { note: other.note } : {}) };
    } finally {
      await this.emptyHand().catch(() => {});
      await this.closeGui().catch(() => {});
    }
  }

  /** Clicks a slot to put the hand's stack back and waits for the hand to be empty; says so when it is not. */
  private async putBack(at: Pos): Promise<boolean> {
    await this.click(at);
    return (await this.until(() => this.self(), (x) => !x.cursor, 800)).held;
  }

  /**
   * Where a slot is on screen now. The window is open, so its widget tree says where the slot is whatever the GUI scale, the
   * research state or a dragged window made of it. The measured table only cross-checks: a difference over DISAGREE points is
   * recorded once (layout.drift) and the tree wins. When the tree cannot be read or does not show the slot, nothing is clicked.
   * opened null: the character screen alone (role 'character').
   */
  private async guiSlot(opened: machines.Opened | null, role: string, slot: number): Promise<Result<{ at: Pos; rect: Rect; off?: number }>> {
    const where = opened ? `${opened.name} window` : 'character window';
    const body = opened?.name === machines.BODY && role === 'contents';
    if (body) await this.scrollBody(opened, [slot]);
    const t = await readTree(this.bridge, this.window.pxPerPt);
    if (!t) return { ok: false, reason: `cannot read the ${where} (${lastTreeError() || 'no gui op'}): clicked nothing` };
    const main = Number(await senses.query(this.bridge, MAIN_SIZE, { player: this.name }));
    let w: { at: Pos; rect: Rect } | null;
    if (role === 'character') w = characterSlot(t, main, slot);
    else if (body) { const s = bodySlots(t, opened.inventories.contents?.size ?? 0)?.get(slot); w = s?.shown ? { at: centre(s.rect), rect: s.rect } : null; }
    else if (opened) {
      const sizes: Record<string, number> = Object.fromEntries(Object.entries(opened.inventories).map(([r, s]) => [r, s.size]));
      sizes.character = main;
      w = entitySlot(t, sizes, role, slot);
    } else w = null;
    if (!w) return { ok: false, reason: `cannot find the ${role} slot ${slot} in the ${where}: clicked nothing` };
    // the measured table for 1280x720 at scale 1.25 is the cross-check
    const key = await this.layoutKey();
    let table: Pos | null = null;
    if (opened) table = machines.slotPoint(key, opened.name, role, slot);
    else { const L = GUI_LAYOUTS[key]; const i = slot - 1; if (L) table = { x: L.inventory.x + L.slot * ((i % L.cols) + 0.5), y: L.inventory.y + L.slot * (Math.floor(i / L.cols) + 0.5) }; }
    if (!table) return { ok: true, at: w.at, rect: w.rect };
    const off = Math.round(dist(table, w.at) * 10) / 10;
    if (off > DISAGREE) noteDrift(`${opened?.name ?? 'character'} ${role}`, off);
    return { ok: true, at: w.at, rect: w.rect, off };
  }

  private async layoutKey(): Promise<string> {
    return `${this.window.w}x${this.window.h}@${(await this.self()).scale}`;
  }

  /** The opened entity must be e, with a known slot layout; returns the slot's screen point and contents. */
  private async slotOf(e: { name: string; position: Pos }, role: string, slot: number):
    Promise<Result<{ at: Pos; opened: machines.Opened; item: { name: string; count: number } | null }>> {
    const o = await this.openEntity(e);
    if (!o.ok) return o;
    const inv = o.opened.inventories[role];
    if (role === 'modules' && !inv?.size) return { ok: false, reason: `${e.name} has no module slots` };
    if (!inv) return { ok: false, reason: `${e.name} has no ${role} inventory${e.name === machines.TOWER ? ' (a tower has input, its seeds, and output, its harvest)' : ''}` };
    if (role === 'modules' && o.opened.type === 'assembling-machine' && !o.opened.recipe) return { ok: false, reason: 'it has no recipe yet, so its window shows no slots: set_recipe first' };
    const slots = role === 'cargo' ? Math.max(inv.size + 1, 10) : inv.size; // a rocket's cargo has the size of its stacks, its window shows free slots after them
    if (slot < 1 || slot > slots) return { ok: false, reason: `slot ${slot} outside 1..${slots}` };
    const f = await this.guiSlot(o.opened, role, slot);
    if (!f.ok) return f;
    const it = inv.items.find((i) => i.slot === slot);
    return { ok: true, at: f.at, opened: o.opened, item: it ? { name: it.name, count: it.count } : null };
  }

  /**
   * Opens e and takes the stack in one slot into the hand (left click), or exactly n of it:
   * a right click takes half of the stack, then right clicks put single items back until n is
   * left. Verified by the hand and by a re-read of the slot. The hand keeps the items.
   */
  async pickFromSlot(e: { name: string; position: Pos }, role: string, slot: number, n?: number):
    Promise<Result<{ item: string; count: number }>> {
    if (e.name === 'locomotive') return { ok: false, reason: LOCO_KEEPS };
    const c = await this.clearCursor();
    if (!c.ok) return c;
    const s = await this.slotOf(e, role, slot);
    if (!s.ok) return s;
    if (!s.item) return { ok: false, reason: 'slot is empty' };
    const total = s.item.count;
    if (n !== undefined && (n < 1 || n > total)) return { ok: false, reason: `slot holds ${total}, asked for ${n}` };
    const hand = async () => (await this.until(() => this.self(), (x) => !!x.cursor, 800)).value.cursor;
    const back = (count: number) => { // put single items back into the slot, one right click each
       let start: number | undefined; return this.rightClicks(s.at, count, async () => { const c = (await this.self()).cursor?.count ?? 0; return (start ??= c) - c; }); };
    try {
      let want = n ?? total;
      await this.click(s.at, n !== undefined && n <= Math.floor(total / 2) ? MOUSE.right : MOUSE.left);
      let cur = await hand();
      if (cur && n !== undefined && cur.count < n) { // half was too little: put it back and take it all
        await this.click(s.at);
        await this.until(() => this.self(), (x) => !x.cursor, 800);
        await this.click(s.at);
        cur = await hand();
      }
      if (!cur || cur.name !== s.item.name) return { ok: false, reason: 'layout mismatch', got: cur?.name ?? null, at: s.at };
      if (cur.count > want) {
        await back(cur.count - want);
        cur = (await this.until(() => this.self(), (x) => x.cursor?.count === want, 1500)).value.cursor;
      }
      if (!cur || cur.count !== want) return { ok: false, reason: 'could not take exactly that many', held: cur?.count ?? 0 };
      const after = await this.until(() => this.opened(), (o) => (o?.inventories[role].items.find((i) => i.slot === slot)?.count ?? 0) === total - want, 1000);
      if (!after.held) return { ok: false, reason: 'slot does not show the expected rest' };
      return { ok: true, item: cur.name, count: cur.count };
    } catch (err) {
      await this.clearCursor().catch(() => {});
      throw err;
    }
  }

  /**
   * Right clicks on one point, one at a time, until `done` (how many items the clicks have moved so far, 0 at the start) reaches n:
   * each click must raise it before the next. A click sent in a burst is lost while a fresh client lags (measured: 3 of 6 came
   * through), so a click that changed nothing is sent again, at most `most` clicks in all and never three dead ones in a row.
   * Where one item too many must not happen, `most` is the limit: a click that is only late still lands.
   */
  private async rightClicks(at: Pos, n: number, done: () => Promise<number>, most = 3 * n, until = Infinity): Promise<void> {
    let now = await done();
    for (let sent = 0, dead = 0; now < n && sent < most && dead < 3 && Date.now() <= until; sent++) {
      if (this.cost) this.cost.singles++;
      await this.seq([
        { op: 'mouse_move', x: at.x, y: at.y }, { op: 'wait', ms: 40 },
        { op: 'mouse_button', button: MOUSE.right, down: true }, { op: 'wait', ms: 40 },
        { op: 'mouse_button', button: MOUSE.right, down: false }]);
      const r = await this.until(done, (c) => c > now, 700, 40);
      dead = r.held ? 0 : dead + 1;
      now = r.value;
    }
  }

  /**
   * The hand part of putInSlot for insertInto, hand empty, the window open: takes from the bag stack that needs the fewest clicks
   * (see clickPlan), halving it with a right click, and puts surplus back one by one. Nothing is clicked into the slot at `to`
   * while the hand holds more than n (a bag stack can grow by crafting): the hand is emptied and it plans again. Puts up to n into
   * the slot (less than min when the bag stack is smaller or a click was lost: the caller comes again). Returns how many left the
   * hand.
   */
  private async putFromBag(opened: machines.Opened, to: Pos, item: string, n: number, min: number, until = Infinity): Promise<Result<{ item: string; count: number }>> {
    const hand = async () => (await this.self()).cursor?.count ?? 0;
    const changed = async (was: number) => (await this.until(hand, (c) => c !== was, 800)).value;
    let held = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      const slots: [number, string, number][] = await senses.query(this.bridge, SLOTS, { player: this.name });
      let best: { slot: number; count: number; plan: ClickPlan } | undefined;
      for (const [slot, name, count] of slots) {
        if (name !== item) continue;
        const plan = clickPlan(count, n, min);
        if (!best || plan.cost < best.plan.cost) best = { slot, count, plan };
      }
      if (!best) return { ok: false, reason: 'not in inventory' };
      let { plan } = best;
      // Out of time (a fuel slot only): the half or the whole stack as it comes, one click.
      if (Date.now() > until) plan = { half: Math.ceil(best.count / 2) >= min, back: 0, singles: 0, cost: 2 };
      const from = await this.guiSlot(opened, 'character', best.slot);
      if (!from.ok) return from;
      await this.click(from.at, plan.half ? MOUSE.right : MOUSE.left);
      await changed(0);
      const inHand = (await this.self()).cursor;
      if (inHand?.name !== item) return { ok: false, reason: 'layout mismatch', got: inHand?.name ?? null, at: from.at };
      const start = inHand.count;
      if (plan.back && start > n && Date.now() <= until) {
        // Surplus goes back into a bag cell that stays empty: the bag sorts itself, so the cell the stack came from may now
        // hold a full stack, and a click there puts nothing back. Two cells past the last stack, as a remainder may add one.
        const main = Number(await senses.query(this.bridge, MAIN_SIZE, { player: this.name }));
        const last = slots.reduce((m, [i]) => Math.max(m, i), 0);
        const spare = last < main ? await this.guiSlot(opened, 'character', Math.min(last + 2, main)) : from;
        if (!spare.ok) return spare;
        await this.rightClicks(spare.at, start - n, async () => start - (await hand()), undefined, until);
      }
      const got = await hand();
      if (plan.singles) {
        await this.rightClicks(to, plan.singles, async () => got - (await hand()), n, until);
        if (got - (await hand()) < min && Date.now() > until) { // too slow one by one: the rest of the hand goes in whole
          const was = await hand();
          await this.click(to);
          await changed(was);
        }
      } else if (got <= n || (until !== Infinity && (Date.now() > until || attempt === 2))) { // a fuel slot takes a surplus: more fuel is no harm
        await this.click(to);
        await changed(got);
      } else {
        held = got;
        const c = await this.clearCursor();
        if (!c.ok) return c;
        continue;
      }
      const placed = got - (await hand());
      if (placed <= 0) return { ok: false, reason: 'nothing was put in (slot full or does not take it)' };
      return { ok: true, item, count: placed };
    }
    return { ok: false, reason: 'could not take exactly that many', held };
  }

  /**
   * Puts items into one slot of e. With `item`: opens e, takes that item's stack from the
   * player's inventory panel shown beside it, and puts it in. Without: the hand must already hold
   *a stack and e's GUI must already be open (opening would clear the hand). Left click puts the
   * whole stack, also when n is all of it; a smaller n is put by right clicks, one item each. Verified by a re-read of the slot
   * (with n: by the hand). What is left stays in the hand.
   * With min (and item), for a caller that clears the hand: between min and n go in, with the fewest clicks (putFromBag).
   */
  async putInSlot(e: { name: string; position: Pos }, role: string, slot: number, opts: { item?: string; n?: number; min?: number; until?: number; /** Skips the check of what a chest feeds: for what came out of it. */ mixed?: boolean } = {}):
    Promise<Result<{ item: string; count: number; note?: string }>> {
    if (e.name === 'locomotive') return { ok: false, reason: LOCO_NO_SLOT };
    const { item, n, min } = opts;
    let held = (await this.self()).cursor;
    if (item) {
      if (held && held.name !== item) { const c = await this.clearCursor(); if (!c.ok) return c; held = null; }
    } else {
      if (!held) return { ok: false, reason: 'hand is empty' };
      const cur = await this.opened();
      if (!cur || cur.name !== e.name || dist(cur.position, e.position) > 0.5) return { ok: false, reason: 'open the entity first (opening clears the hand)' };
    }
    const other = role !== 'contents' || opts.mixed ? undefined : await this.feedsOther(e, item ?? held!.name);
    if (other?.refuse) return { ok: false, reason: other.refuse };
    const s = await this.slotOf(e, role, slot);
    if (!s.ok) return s;
    const module = role === 'modules' ? item ?? held?.name : undefined;
    if (module && isModule(module)) {
      const fit = await readModuleFit(this.bridge, this.name, s.opened.name, s.opened.position, module);
      const bar = fit && moduleRefusal(e.name, module, fit);
      if (bar) return { ok: false, reason: bar };
    }
    if (!held && item && n !== undefined && min !== undefined) {
      if (s.item && s.item.name !== item) return { ok: false, reason: `slot holds ${s.item.name}` };
      return this.putFromBag(s.opened, s.at, item, n, min, opts.until);
    }
    if (!held) {
      const slots: [number, string, number][] = await senses.query(this.bridge, SLOTS, { player: this.name });
      const mine = slots.find(([, name]) => name === item);
      if (!mine) return { ok: false, reason: 'not in inventory' };
      const f = await this.guiSlot(s.opened, 'character', mine[0]);
      if (!f.ok) return f;
      const at = f.at;
      await this.click(at);
      held = (await this.until(() => this.self(), (x) => !!x.cursor, 800)).value.cursor;
      if (held?.name !== item) {
        if (held) await this.putBack(at);
        return { ok: false, reason: 'layout mismatch', got: held?.name ?? null, at };
      }
    }
    if (!held) return { ok: false, reason: 'hand is empty' };
    if (n !== undefined && (n < 1 || n > held.count)) return { ok: false, reason: `hand holds ${held.count}, asked for ${n}` };
    if (s.item && s.item.name !== held.name) return { ok: false, reason: `slot holds ${s.item.name}` };
    const had = s.item?.count ?? 0;
    if (n === undefined) await this.click(s.at);
    else if (n === held.count) {
      await this.click(s.at);
      await this.until(() => this.self(), (x) => (x.cursor?.count ?? 0) < n, 800);
    } else {
      // Count clicks by the hand, not the slot: a running furnace smelts one ore out of its input slot at once.
      const startHand = held.count;
      await this.rightClicks(s.at, n, async () => startHand - ((await this.self()).cursor?.count ?? 0));
    }
    const slotCount = (o: machines.Opened | null) => o?.inventories[role].items.find((i) => i.slot === slot)?.count ?? 0;
    if (n !== undefined) { // the hand says how many went in
      const placed = held.count - ((await this.self()).cursor?.count ?? 0);
      if (placed === 0) return { ok: false, reason: 'nothing was put in (slot full or does not take it)' };
      return { ok: true, item: held.name, count: placed, ...(other?.note ? { note: other.note } : {}) };
    }
    const r = await this.until(() => this.opened(), (o) => slotCount(o) >= had + 1, 1500);
    if (slotCount(r.value) === had) return { ok: false, reason: 'nothing was put in (slot full or does not take it)' };
    return { ok: true, item: held.name, count: slotCount(r.value) - had, ...(other?.note ? { note: other.note } : {}) };
  }

  // ---------- map ----------

  async openMap(): Promise<Result<{ render_mode: string }>> {
    let v = await this.view();
    if (v.render_mode === 'game') await this.tap('toggle-map');
    const r = await this.until(() => this.view(), (x) => x.render_mode !== 'game', MAP_SHOW_MS);
    return r.held ? { ok: true, render_mode: r.value.render_mode } : { ok: false, reason: 'map did not open' };
  }

  async closeMap(): Promise<Result> {
    const v = await this.view();
    if (v.aboard) return { ok: true }; // the view of the own platform cannot be left
    if (v.render_mode !== 'game') {
      // The 'New space platform' dialog keeps the keyboard in its name box: the map key does nothing until Escape has closed it.
      const t = await readTree(this.bridge, this.window.pxPerPt);
      if (t && newPlatformButton(t)) {
        await this.tap('toggle-menu');
        await new Promise((done) => setTimeout(done, 400));
      }
      await this.tap('toggle-map');
    }
    const r = await this.until(() => this.view(), (x) => x.render_mode === 'game' || !!x.aboard, MAP_SHOW_MS);
    return r.held ? { ok: true } : { ok: false, reason: 'map did not close' };
  }

  /** Scrolls the wheel (one notch per step; positive zooms in) and waits until zoom settles. */
  async zoom(notches: number): Promise<Result<{ zoom: number; render_mode: string }>> {
    const before = await this.view();
    await this.moveMouse({ x: this.window.w / 2, y: this.window.h / 2 });
    await this.wheel(notches);
    let last = before.zoom;
    const r = await this.until(
      () => this.view(),
      (v) => { const still = v.zoom === last && v.zoom !== before.zoom; last = v.zoom; return still || v.render_mode !== before.render_mode; },
      2000, 100,
    );
    if (!r.held) return { ok: false, reason: 'zoom did not change' };
    return { ok: true, zoom: r.value.zoom, render_mode: r.value.render_mode };
  }
}

/** A fluid turret's pipe connection in its prototype, facing north: the side it opens to and where on the thing it lies. */
type PipeSide = { side: number; x: number; y: number };
/** "pipe connections on the north and south sides, at the back" for a turret facing one of the four straight ways. */
export function pipeSides(pipes: PipeSide[], facing: number): string {
  const sides = pipes.map((p) => facingName((p.side + facing) % 16)).join(' and ');
  return `pipe connections on the ${sides} sides${pipes.every((p) => p.y > 0) ? `, at the back (${facingName((facing + 8) % 16)}) end` : ''}`;
}

/** Why a standing thing that turns in steps of 45 degrees is left as it is when asked for another way, and what to do instead. */
export function flipOnly(name: string, from: number, want: Facing): string {
  const flip = dirOf((from + 8) % 16);
  return `${name} faces ${facingName(from) ?? from}, not ${want}: R only flips a built one by 180 degrees${flip ? ` (done when you ask for ${flip})` : ''}; for ${want}, first look that no enemy is near and accept that its oil is lost, then pick_up_entity and place it with direction ${want}`;
}

/**
 * A built entity faces `want` as far as a player can tell: an offshore pump takes its facing from the shore (R on the cursor does not
 * turn it, nor can it be turned once built), and a steam engine has two ways only (south is north, west is east).
 */
export function facingAccepted(entity: string, got: Facing, want: Facing): boolean {
  if (got === want || entity === 'offshore-pump') return true;
  return entity === 'steam-engine' && (DIR_NUM[got] - DIR_NUM[want]) % 8 === 0; // measured: R on its cursor and on the built engine toggles north/east only
}

/** " (blocked by: 3 x stone-furnace, water)" for what lies within r tiles of at, or "" when nothing is known there. */
export function describeBlock(obs: { boxes: number[][]; water: number[][]; names?: string[] } | null, at: Pos, r: number, where: string): string {
  if (!obs) return '';
  const count = new Map<string, number>();
  obs.boxes.forEach((b, i) => {
    const [ax, ay, bx, by] = bounds(b);
    if (ax - r <= at.x && at.x <= bx + r && ay - r <= at.y && at.y <= by + r) count.set(obs.names?.[i] ?? 'obstacle', (count.get(obs.names?.[i] ?? 'obstacle') ?? 0) + 1);
  });
  const water = obs.water.filter(([x, y]) => Math.abs(x + 0.5 - at.x) <= r && Math.abs(y + 0.5 - at.y) <= r).length;
  const parts = [...count].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n, c]) => `${c} ${n}`);
  if (water) parts.push('water');
  return parts.length ? ` (blocked by${where}: ${parts.join(', ')})` : ` (no known obstacle${where}: the way may be walled in beyond the area searched)`;
}

const HALF = 0.2; // the character's real half width
const BLOCKED_START = 0.7; // tiles: how far from a start the map calls blocked the first free spot may be; more would step through a wall
const ESCAPE_CAP_MS = 20000; // all short step-out hops of one walkTo together

/** True when a character centred at p overlaps no real obstacle box or water tile. */
function standsFree(p: Pos, obs: { boxes: number[][]; water: number[][] }): boolean {
  for (const b of obs.boxes) if (hits(b, p, HALF)) return false;
  for (const [tx, ty] of obs.water) if (p.x > tx - HALF && p.x < tx + 1 + HALF && p.y > ty - HALF && p.y < ty + 1 + HALF) return false;
  return true;
}

/**
 * Pinned start: searches in steps of 0.1 tile over spots free by the REAL collision boxes (no padding), starting
 * from 'from', for the nearest spot that 'wanted' accepts. Returns waypoints to
 * it (empty when from itself is wanted), or null when enclosed: no wanted spot within R tiles.
 * A start the map calls blocked (the character does stand there) leaves through the free spot nearest to it.
 */
function escapeSteps(from: Pos, obs: { boxes: number[][]; water: number[][] }, wanted: (p: Pos) => boolean, R = 4): Pos[] | null {
  const S = 0.1;
  const near = { boxes: boxesNear(obs.boxes, from, R + HALF),
    water: obs.water.filter(([x, y]) => x - HALF < from.x + R && x + 1 + HALF > from.x - R && y - HALF < from.y + R && y + 1 + HALF > from.y - R) };
  const n = Math.ceil((2 * R) / S) + 1, at = (i: number, j: number) => ({ x: from.x - R + i * S, y: from.y - R + j * S });
  const si = Math.round(R / S), sj = si;
  // The game's shore is cut diagonally across a water tile, so a character can stand up to about a tile inside the
  // square this model blocks. A start like that may cross water squares (not real boxes) within LENIENT tiles of it.
  const LENIENT = 1.2, startInWater = standsFree(from, { boxes: near.boxes, water: [] }) && !standsFree(from, near); // only water pins it, not a real box
  const stepFree = (p: Pos) => standsFree(p, near) || (startInWater && Math.hypot(p.x - from.x, p.y - from.y) <= LENIENT && standsFree(p, { boxes: near.boxes, water: [] }));
  let out = 0; // how far the nearest free spot is from a blocked start: blocked spots up to there may be crossed
  if (!stepFree(from)) {
    const first = nearestStandable(from, BLOCKED_START, near);
    if (first) out = dist(first, from) + S;
  }
  const prev = new Int32Array(n * n).fill(-2);
  prev[sj * n + si] = -1;
  const queue = [sj * n + si];
  for (let q = 0; q < queue.length; q++) {
    const k = queue[q], i = k % n, j = (k - i) / n, p = at(i, j);
    if (k !== sj * n + si && wanted(p)) {
      const pts: Pos[] = [];
      for (let m = k; m >= 0 && m !== sj * n + si; m = prev[m]) pts.unshift(at(m % n, Math.floor(m / n)));
      // keep about every 0.3 tiles plus the end
      return pts.filter((_, x) => x % 3 === 2 || x === pts.length - 1);
    }
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const a = i + di, b = j + dj;
      if ((!di && !dj) || a < 0 || b < 0 || a >= n || b >= n || prev[b * n + a] !== -2) continue;
      const far = Math.hypot(a - si, b - sj) * S;
      if (far > R || (far > out && !stepFree(at(a, b)))) continue;
      prev[b * n + a] = k;
      queue.push(b * n + a);
    }
  }
  return null;
}

/**
 * Why no path exists, once: water near the target means it is across water (name the nearest spot the start does reach);
 * anything else keeps the plain 'no path' with what blocks near the target.
 */
export function noWay(obs: { boxes: number[][]; water: number[][]; names?: string[] } | null, target: Pos, nearest: Pos | undefined): string {
  const wet = !!obs && obs.water.some(([x, y]) => Math.hypot(Math.max(x - target.x, 0, target.x - x - 1), Math.max(y - target.y, 0, target.y - y - 1)) <= 6);
  if (!wet || !nearest) return `no path${describeBlock(obs, target, 4, ' near the target')}`;
  const d = dist(nearest, target);
  return `cannot be reached on foot from here: water in between; nearest point I can stand is ${nearest.x.toFixed(1)}, ${nearest.y.toFixed(1)}, ${d.toFixed(0)} tiles from it`;
}

/** Names of what encloses a character at p by the real collision boxes: those within 1 tile, else the nearest within 3; null when it can step out. */
export function enclosedBy(p: Pos, obs: { boxes: number[][]; water: number[][]; names?: string[] } | null): string[] | null {
  if (!obs) return null;
  if (escapeSteps(p, obs, (q) => Math.hypot(q.x - p.x, q.y - p.y) >= 3)) return null;
  const waterGap = ([x, y]: number[]) => Math.hypot(Math.max(x - p.x, 0, p.x - x - 1), Math.max(y - p.y, 0, p.y - y - 1));
  const seen: [string, number][] = [];
  obs.boxes.forEach((b, i) => seen.push([obs.names?.[i] ?? 'obstacle', gapTo(b, p)]));
  obs.water.forEach((w) => seen.push(['water', waterGap(w)]));
  const within = (r: number) => [...new Set(seen.filter(([, d]) => d <= r).sort((a, b) => a[1] - b[1]).map(([n]) => n))];
  const close = within(1);
  return close.length ? close : within(3).slice(0, 3);
}

/**
 * Grid A* on half-tile cells inside the square (center, radius). A cell is blocked when the
 * character (half width 0.2, plus margin) would overlap an obstacle box or a blocking tile.
 * Succeeds at the first free cell within tolerance of target. Returns line-of-sight-smoothed
 * waypoints (last one is the reached goal cell), or null when there is no way.
 */
export function planPath(from: Pos, target: Pos, tolerance: number,
  obs: { boxes: number[][]; water: number[][] }, center: Pos, radius: number, margin = 0.3, escaped = false, miss?: { nearest?: Pos }): Waypoint[] | null {
  const C = 0.5, M = margin; // cell size, clearance around obstacles
  const x0 = center.x - radius, y0 = center.y - radius, n = Math.ceil((2 * radius) / C);
  const blocked = new Uint8Array(n * n);
  const mark = (box: SolidBox) => {
    const [ax, ay, bx, by] = bounds(box);
    const i0 = Math.max(0, Math.floor((ax - M - x0) / C)), i1 = Math.min(n - 1, Math.floor((bx + M - x0) / C));
    const j0 = Math.max(0, Math.floor((ay - M - y0) / C)), j1 = Math.min(n - 1, Math.floor((by + M - y0) / C));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cx = x0 + (i + 0.5) * C, cy = y0 + (j + 0.5) * C;
      if (hits(box, { x: cx, y: cy }, M)) blocked[j * n + i] = 1;
    }
  };
  for (const b of obs.boxes) mark(b);
  for (const [tx, ty] of obs.water) mark([tx, ty, tx + 1, ty + 1]);
  const cell = (p: Pos) => [Math.floor((p.x - x0) / C), Math.floor((p.y - y0) / C)];
  const mid = (i: number, j: number) => ({ x: x0 + (i + 0.5) * C, y: y0 + (j + 0.5) * C });
  const [si, sj] = cell(from);
  if (si < 0 || sj < 0 || si >= n || sj >= n) return null;
  blocked[sj * n + si] = 0; // we are standing here
  const search = (tgt: Pos, tol: number, wantCell?: (p: Pos) => boolean, s = sj * n + si) => {
    const g = new Float64Array(n * n).fill(Infinity), prev = new Int32Array(n * n).fill(-1);
    const open: [number, number][] = []; // [f, index]; small binary heap
    const push = (f: number, k: number) => {
      open.push([f, k]);
      for (let i = open.length - 1; i > 0;) { const p = (i - 1) >> 1; if (open[p][0] <= open[i][0]) break; [open[p], open[i]] = [open[i], open[p]]; i = p; }
    };
    const pop = () => {
      const top = open[0], last = open.pop()!;
      if (open.length) {
        open[0] = last;
        for (let i = 0; ;) {
          const l = 2 * i + 1, r = l + 1; let s = i;
          if (l < open.length && open[l][0] < open[s][0]) s = l;
          if (r < open.length && open[r][0] < open[s][0]) s = r;
          if (s === i) break; [open[s], open[i]] = [open[i], open[s]]; i = s;
        }
      }
      return top;
    };
    const h = (i: number, j: number) => Math.max(0, dist(mid(i, j), tgt) - tol);
    g[s] = 0; push(h(s % n, Math.floor(s / n)), s);
    let goal = -1;
    while (open.length) {
      const [, k] = pop();
      const i = k % n, j = (k - i) / n;
      if (dist(mid(i, j), tgt) <= tol && (!wantCell || wantCell(mid(i, j)))) { goal = k; break; }
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const a = i + di, b = j + dj;
        if (a < 0 || b < 0 || a >= n || b >= n || blocked[b * n + a]) continue;
        if (di && dj && (blocked[j * n + a] || blocked[b * n + i])) continue; // no corner cutting
        const c = g[k] + (di && dj ? Math.SQRT2 : 1) * C;
        if (c < g[b * n + a]) { g[b * n + a] = c; prev[b * n + a] = k; push(c + h(a, b), b * n + a); }
      }
    }
    return { goal, g, prev };
  };
  let found = search(target, tolerance), end: Pos | null = null, via: Pos[] = [];
  const index = (p: Pos) => { const [i, j] = cell(p); return i >= 0 && j >= 0 && i < n && j < n ? j * n + i : -1; };
  // A gap narrower than the grid can see (beside a pole between two engines) may run farther than the usual 4 tiles:
  // the last try, with the real half width, follows it up to 10.
  const escape = (p: Pos, wanted: (p: Pos) => boolean) => escapeSteps(p, obs, wanted) ?? (M < 0.25 ? escapeSteps(p, obs, wanted, 10) : null);
  if (found.goal < 0) {
    // The target may sit inside a padded margin yet be free by the real boxes: plan to the nearest real spot (within the
    // tolerance or 1.5 tiles) and say how far from the target the walk ends.
    const spot = nearestStandable(target, Math.max(tolerance, 1.5), obs);
    if (spot) {
      // the way from the spot out to the nearest grid cell the start reaches (fine steps by the real boxes), then A* to that cell
      const reached = found.g;
      const lead = escape(spot, (p) => { const k = index(p); return k >= 0 && reached[k] !== Infinity; });
      if (lead && lead.length) {
        const e = lead[lead.length - 1], [ei, ej] = cell(e);
        const alt = search(e, 0.4, (p) => { const [i, j] = cell(p); return i === ei && j === ej; });
        if (alt.goal >= 0) { found = alt; end = spot; via = [...lead].reverse(); }
      }
    }
  }
  if (found.goal < 0 && miss) { // no way: say which spot the start does reach comes closest to the target
    let bd = Infinity;
    for (let k = 0; k < n * n; k++) {
      if (found.g[k] === Infinity) continue;
      const m = mid(k % n, Math.floor(k / n)), d = dist(m, target);
      if (d < bd) { bd = d; miss.nearest = m; }
    }
  }
  if (found.goal < 0) {
    if (escaped) return null;
    // Pinned or in a pocket: the way out needs a gap the margins closed. Step to the nearest spot, free by the real boxes,
    // outside the area this start reaches and with a way on to the target, then plan from there.
    const reached = found.g;
    const esc = escape(from, (p) => {
      const k = index(p);
      if (k < 0 || blocked[k] || reached[k] !== Infinity) return false;
      const on = search(target, Math.max(tolerance, 1.5), undefined, k);
      if (on.goal >= 0) return true;
      on.g.forEach((g, c) => { if (g !== Infinity) reached[c] = g; }); // a dead end too: not tried again
      return false;
    });
    if (!esc || !esc.length) return null;
    const rest = planPath(esc[esc.length - 1], target, tolerance, obs, center, radius, margin, true, miss);
    return rest ? [...esc, ...rest] : null;
  }
  const { goal, prev } = found;
  const cells: Pos[] = [];
  for (let k = goal; k >= 0; k = prev[k]) cells.unshift(mid(k % n, Math.floor(k / n)));
  cells[0] = from;
  // Smooth: from each waypoint jump to the farthest cell still in clear line of sight.
  const clear = (a: Pos, b: Pos) => {
    const steps = Math.ceil(dist(a, b) / (C / 2));
    for (let t = 1; t < steps; t++) {
      const [i, j] = cell({ x: a.x + ((b.x - a.x) * t) / steps, y: a.y + ((b.y - a.y) * t) / steps });
      if (blocked[j * n + i]) return false;
    }
    return true;
  };
  const out: Waypoint[] = [];
  for (let at = 0; at < cells.length - 1;) {
    let next = at + 1;
    for (let k = cells.length - 1; k > at + 1; k--) if (clear(cells[at], cells[k])) { next = k; break; }
    out.push(cells[next]);
    at = next;
  }
  if (end) {
    out.push(...via); // from the last grid cell back along the fine steps to the spot
    out.push({ x: end.x, y: end.y, offTarget: dist(end, target) });
  }
  return out;
}

type WalkFail = { ok: false; reason: string; position: Pos; distance: number };

/** The path with the generous clearance; where that finds none or ends beside the target, also with the real half
 *  width, and the shorter of the two (the tiles left to the target counted). */
export function planWays(from: Pos, target: Pos, tolerance: number,
  obs: { boxes: number[][]; water: number[][] }, center: Pos, radius: number, miss?: { nearest?: Pos }): Waypoint[] | null {
  const wide = planPath(from, target, tolerance, obs, center, radius, 0.3, false, miss);
  if (wide && wide.at(-1)?.offTarget === undefined) return wide;
  const tight = planPath(from, target, tolerance, obs, center, radius, 0.21, false, miss);
  if (!wide || !tight) return wide ?? tight;
  const length = (path: Waypoint[]) => path.reduce((sum, p, i) => sum + dist(i ? path[i - 1]! : from, p), path.at(-1)?.offTarget ?? 0);
  return length(tight) < length(wide) ? tight : wide;
}

/** A path waypoint; the last one carries offTarget (tiles) when the walk ends beside a target inside an obstacle margin. */
export type Waypoint = Pos & { offTarget?: number };

/** The spot nearest to target, free by the real collision boxes (steps of 0.1 tile), within r tiles; null when none. */
function nearestStandable(target: Pos, r: number, obs: { boxes: number[][]; water: number[][] }): Pos | null {
  const near = { boxes: boxesNear(obs.boxes, target, r + HALF),
    water: obs.water.filter(([x, y]) => x - HALF < target.x + r && x + 1 + HALF > target.x - r && y - HALF < target.y + r && y + 1 + HALF > target.y - r) };
  let best: Pos | null = null, bd = Infinity;
  const k = Math.ceil(r / 0.1);
  for (let j = -k; j <= k; j++) for (let i = -k; i <= k; i++) {
    const d = Math.hypot(i, j) * 0.1;
    if (d > r || d >= bd) continue;
    const p = { x: target.x + i * 0.1, y: target.y + j * 0.1 };
    if (standsFree(p, near)) { best = p; bd = d; }
  }
  return best;
}

/** What neutralState needs from a player. */
export type NeutralHands = Pick<Player, 'self' | 'closeMap' | 'closeGui' | 'clearCursor' | 'releaseAll'> & Partial<Pick<Player, 'coveringWindows' | 'tap' | 'releaseWalk'>>;
export type Neutral = { ok: boolean; open: string[] };

/**
 * Back to the plain game view with nothing in the hands: keys and buttons released, the map closed (the map key), a window
 * closed (Escape), the cursor cleared (Q). What is open is read through the senses; closing is real input. A window that has
 * no gui_type (research screen, recipe picker, game menu) is read from the widget tree and closed with Escape only while it is
 * seen, as with no window open Escape would open the game menu. Done when two reads
 * 300 ms apart find nothing open and the character standing: not walking, and where it was at the read before (a tool that was
 * abandoned may still be moving). At timeoutMs ok is false and `open` names what is still open, or says `still walking`. Not covered: a focused text box, which no sense reports.
 */
export function neutralState(p: NeutralHands, opts: { timeoutMs?: number } = {}): Promise<Neutral> {
  const end = Date.now() + (opts.timeoutMs ?? 5000);
  // One at a time per client (a stopped tool and a stopping run may both ask): two that see the same window would press Escape twice, and the second opens the menu.
  const client = (p as { bridge?: object }).bridge ?? p;
  const mine = (settling.get(client) ?? Promise.resolve()).then(() => cleanup(() => neutralLoop(p, end))); // its own input passes a halted Player
  settling.set(client, mine.catch(() => {}));
  return mine;
}
const settling = new WeakMap<object, Promise<unknown>>();

async function neutralLoop(p: NeutralHands, end: number): Promise<Neutral> {
  let clean = 0, walks = 0, drift = 0, was: string | undefined; // was: where the character was at the read before; drift: reads in a row that moved with no walk (a belt carries it)
  await p.releaseAll().catch(() => {});
  let open: string[] = [];
  while (Date.now() < end) {
    let s: SelfState;
    try { s = await p.self(); } catch (e) { return { ok: false, open: [`unreadable: ${(e as Error).message.slice(0, 80)}`] }; }
    const at = `${s.position?.x},${s.position?.y}`;
    drift = !s.walking?.walking && was !== undefined && at !== was ? drift + 1 : 0;
    const stands = !s.walking?.walking && (at === was || drift > 8); // a character on a running belt never holds one place
    was = at;
    open = senses.openThings(s);
    let covering: string[] = [];
    // Also with an item in the hand: a covering window takes the key that would put it away.
    const map = s.render_mode !== 'game' && !s.aboard;
    if (!map && (!s.opened || s.opened === 'none') && p.coveringWindows) {
      covering = (await p.coveringWindows().catch(() => null)) ?? [];
      open = [...covering.map((c) => `a covering window (${c})`), ...open];
    }
    if (open.length === 0) {
      if (!stands) { // the first read, or the character still moves: nothing to press, look again
        clean = 0;
        open = ['still walking'];
        if (s.walking?.walking && ++walks % 5 === 0) await p.releaseWalk?.().catch(() => {}); // a key held by another process, killed while walking
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      if (++clean >= 2) return { ok: true, open };
      await new Promise((r) => setTimeout(r, 300)); // the settle: input already queued in the bridge shows by now
      continue;
    }
    clean = 0;
    try {
      if (map) await p.closeMap();
      else if (s.opened && s.opened !== 'none') await p.closeGui();
      else if (covering.length && p.tap) { await p.tap('toggle-menu'); await new Promise((r) => setTimeout(r, 450)); }
      else await p.clearCursor();
    } catch { /* plumbing trouble: the next read decides */ }
  }
  return { ok: false, open };
}
