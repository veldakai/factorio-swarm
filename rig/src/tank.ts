// The hands to fight from inside a tank: load it, choose its gun, aim and shoot (standing or in the same steps that steer),
// circle a point, shuttle over short ways, get out and repair it. All by keyboard and mouse, all read back by senses.
// The driving is drive.ts, the way drive-path.ts; which nest, when to go back and where the turrets stand is up to the caller.
import type { Step } from './bridge.ts';
import { Cancelled, cleanup, inputStop, rest, STOP_WORDS, stoppable, type StopReason } from './cancel.ts';
import type { Combat } from './combat.ts';
import { besides, driveWay, enter, leave, parkedNear, peopleNear, readVehicle, restingPlace, standStill, type Drove, type Vehicle } from './drive.ts';
import { planDrive, readGround, speedFor, speeds, STOPPING, STOPS_CAR, TANK, wrap, type Body, type Drive, type Way } from './drive-path.ts';
import { centre, characterSlot, coveringWindows, descendants, entitySlot, readTree, type Tree } from './layout.ts';
import { KEYS } from './keys.ts';
import { ENEMY_CLOSE, inGuiBand, MAIN_SIZE, OUT_TILES, SLOTS, type Player, type Result } from './player.ts';
import { FUELS } from './routines/drive-to.ts';
import { PACK, repairArea, repairHandsOf, type RepairResult } from './routines/repair-area.ts';
import { query, type Pos } from './senses.ts';
import { BLOCK, type ReadBlock } from './wayfind.ts';

export type Gun = 'cannon' | 'machine gun';
export const GUN_NAMES: Record<Gun, string> = { cannon: 'tank-cannon', 'machine gun': 'tank-machine-gun' };
/** The game's controls (config.ini of 2.1.28, and measured): next-weapon, shoot-enemy (the enemy nearest to the mouse), and with Shift shoot-selected (for the cannon: at the mouse). */
export const NEXT_WEAPON = 'C', SHOOT = 'Space', SELECTED = 'Left Shift';
/** Tiles the guns reach from the middle of the tank. */
export const REACH: Record<Gun, number> = { cannon: 35, 'machine gun': 20 };
/** So many biters within CROWD tiles: the machine gun, not the cannon. */
export const CROWD_COUNT = 3, CROWD = 24;
/** Tiles beside a shell's way that must be free of own things. */
export const LINE = 1.5;
const PAST = 2; // tiles behind the target that must be free too
const WIDE = 9; // points a tile at the most: 35 tiles to every side are clear of the hotbar
const MOST_NOTCHES = 24;
const WIDE_TURNS = 5; // turns of the wheel until the view is wide
const LAG = 5; // ticks until a key or the mouse shows
const BODY: Body = TANK;
const TURRET = 0.35; // turns a second of the gun: a target on the other side costs 1.4 s without a shot
const SHY = 8, SHY_TILES = 25; // tiles/s with somebody so near the way: it could not stop from more
const SHOWS = 20; // ticks until a change of the gun must show in a look
const STALE = 40; // ticks: an older look is not shot by
const LOOK_MS = 60;
/** Tiles a person runs (9 a second) until a shot by the oldest look flies: so much more room they get on every side of a shell's way. */
export const RUN = (9 * (STALE + LAG)) / 60;
/** Shells that hit everything 4 tiles round where they end: not fired, whatever stands near. */
const BLAST = /^explosive-/;
/** Ticks a gun that is to fire may stay silent before the keys are pressed anew: the cannon fires every 90, a change of the gun shows after some 30. */
const SILENT: Record<Gun | 'change', number> = { cannon: 150, 'machine gun': 60, change: 120 };
const ASIDE = 0.05; // turns: a gun that points so far beside its target has still to turn
/** So often they are pressed anew. */
export const TRIES = 2;
const WINDOWS_MS = 400; // between two looks for windows that only the widgets show (research, pickers, the game menu)
const TANK_NEAR = 10;
const MOST_LEGS = 12;
const INSIDE = 5; // a way round the circle's point comes at most so much nearer to it
const PERSON = 3;

export type TankHands = Pick<Player, 'bridge' | 'name' | 'window' | 'seq' | 'key' | 'tap' | 'click' | 'releaseAll' | 'until' | 'self' | 'view' | 'ptsPerTile' | 'toScreen' | 'onScreen' | 'guiRects' | 'moveMouse' | 'wheel'
  | 'opened' | 'openEntity' | 'insertInto' | 'takeFrom' | 'clearCursor' | 'closeGui' | 'closeMap'>;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x)},${Math.round(p.y)}`;

// ---------- what the tank holds ----------

/** One gun of the tank and its slot: item and how many lie there, rounds with the magazine that is begun. */
export type GunSlot = { slot: number; gun: string; ammo: string | null; count: number; rounds: number };
/** The tank the player sits in, or whose window is open: what the screen and that window show. */
export type TankState = { tick: number; name: string; position: Pos; seated: boolean; speed: number; health: number; maxHealth: number; /** The chosen gun (null: none). */ gun: Gun | string | null; guns: GunSlot[]; fuel: { name: string; count: number }[]; trunk: { name: string; count: number }[] };

const HOLDS = `local function guns(v)
  local proto, ammo, out = v.prototype, v.get_inventory(defines.inventory.car_ammo), {}
  for i, g in ipairs(proto.indexed_guns or {}) do
    local s = ammo and ammo[i]
    local has = s and s.valid_for_read
    out[i] = {slot = i, gun = g.name, ammo = has and s.name or nil, count = has and s.count or 0, rounds = has and (s.count - 1) * s.prototype.magazine_size + s.ammo or 0}
  end
  return out
end
`;
const TANK_STATE = `local P = game.get_player(A.player)
local v, o = P.vehicle, P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not v and o and o.valid and o.type == 'car' then v = o end
if not v and A.at then
  for _, e in ipairs(P.surface.find_entities_filtered{position = A.at, radius = 1, name = 'tank', force = P.force}) do
    if P.force.is_chunk_charted(P.surface, {math.floor(e.position.x / 32), math.floor(e.position.y / 32)}) then v = e end
  end
end
if not v or v.type ~= 'car' then return '{}' end
` + HOLDS + `
local function list(inv) local out = {} if inv then for _, i in ipairs(inv.get_contents()) do out[#out + 1] = {name = i.name, count = i.count} end end return out end
return helpers.table_to_json{tick = game.tick, name = v.name, position = v.position, seated = P.vehicle == v, speed = v.speed * 60, health = v.health, maxHealth = v.max_health,
  slot = v.selected_gun_index, guns = guns(v), fuel = list(v.get_fuel_inventory()), trunk = list(v.get_inventory(defines.inventory.car_trunk))}`;

const gunOf = (slot: number | undefined, guns: GunSlot[]): Gun | string | null => {
  const name = guns.find((g) => g.slot === slot)?.gun;
  return (Object.keys(GUN_NAMES) as Gun[]).find((g) => GUN_NAMES[g] === name) ?? name ?? null;
};
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}
const slots = (v: unknown): GunSlot[] => list<GunSlot>(v).map((g) => ({ ...g, ammo: g.ammo ?? null }));

/** Health, speed, the chosen gun, what lies in every slot. Null on foot with no window of a car open; with at: of the own tank that stands there, as its window would show it. */
export async function readTank(b: Player['bridge'], player: string, at?: Pos): Promise<TankState | null> {
  const r = await query(b, TANK_STATE, { player, ...(at ? { at: { x: at.x, y: at.y } } : {}) });
  if (!r || typeof r.name !== 'string') return null;
  const guns = slots(r.guns);
  return { tick: r.tick, name: r.name, position: r.position, seated: r.seated, speed: r.speed, health: r.health, maxHealth: r.maxHealth, gun: gunOf(r.slot, guns), guns, fuel: list(r.fuel), trunk: list(r.trunk) };
}
const slotFor = (t: { guns: GunSlot[] }, gun: Gun) => t.guns.find((g) => g.gun === GUN_NAMES[gun]);

// ---------- load ----------

export const SHELL = 'cannon-shell', MAGAZINE = 'piercing-rounds-magazine';
export type FuelItem = { name: string; count: number };
export type Load = {
  /** At least so many in the gun's slot, when the bag has them (default 100, a full slot). */ shells?: number; magazines?: number;
  /** Pieces of the first of FUELS in the bag, or so many of each kind, every entry in a slot of its own (what lies there goes to the bag). */ fuel?: number | FuelItem[];
  /** First out of the trunk, as far as it lies there: until so many of the item are in the bag. */ unpack?: Record<string, number>;
  /** Into the trunk: how many of which item. Shells and magazines go into the gun's slot first while that has room. */ spare?: Record<string, number>;
};
export type Loaded = Result<{ tank: TankState; /** What the bag gave. */ gave: Record<string, number>; /** What could not be done. */ short?: string[] }>;

/** The slots of the guns in the open window of a car or tank, left to right: single slots, not in a table. */
export function gunSlots(t: Tree): Pos[] {
  const win = t.widgets.find((w) => w.depth === 1 && w.cls === 'CarGui');
  return win ? descendants(t, win.i).filter((w) => w.cls === 'InventoryGuiSlot' && w.clip && t.widgets[w.parent]!.cls !== 'agui::Table').sort((a, b) => a.rect.x - b.rect.x).map((w) => centre(w.rect)) : [];
}

/** Puts shells, magazines and fuel from the bag into the slots of the tank beside the player or round it, and spares into its trunk. */
export async function loadTank(h: TankHands, o: Load = {}): Promise<Loaded> {
  const short: string[] = [], gave: Record<string, number> = {};
  const bag = async () => { const m: Record<string, number> = {}; for (const [, n, c] of list<[number, string, number]>(await query(h.bridge, SLOTS, { player: h.name }))) m[n] = (m[n] ?? 0) + c; return m; };
  try {
    const seat = await readVehicle(h.bridge, h.name);
    if (seat && Math.abs(seat.speed) > 0.3) await standStill(h);
    const at0 = seat ? (await readVehicle(h.bridge, h.name))?.position : (await parkedNear(h.bridge, h.name, TANK_NEAR)).find((c) => c.name === 'tank')?.position;
    if (!at0 || (seat && seat.name !== 'tank')) return { ok: false, reason: seat ? `you sit in a ${seat.name}, not in a tank` : `no empty tank of yours stands within ${TANK_NEAR} tiles` };
    const e = { name: 'tank', position: at0 };
    await h.closeMap();
    const holds0 = await readTank(h.bridge, h.name, at0), has0 = await bag();
    const inGuns = (t: TankState | null, item: string) => t?.guns.reduce((n, g) => n + (g.ammo === item ? g.count : 0), 0) ?? 0;
    for (const [item, n] of Object.entries(o.unpack ?? {})) for (let i = 0; i < 3; i++) { // a click may take the stack of the gun first: then again
      const c = inputStop();
      if (c) throw c;
      const t = i ? await readTank(h.bridge, h.name, at0) : holds0, lies = t?.trunk.find((x) => x.name === item)?.count ?? 0;
      const lack = n + inGuns(holds0, item) - inGuns(t, item) - ((i ? await bag() : has0)[item] ?? 0);
      if (lack <= 0 || !lies) break;
      const r = await h.takeFrom(e, item, { count: Math.min(lack, lies) });
      if (!r.ok) { short.push(`${item} in the trunk: ${r.reason}`); break; }
    }
    const before = await bag();
    const opened = await h.openEntity(e);
    if (!opened.ok) return { ok: false, reason: `the window of the tank did not open: ${opened.reason}` };
    const main = Number(await query(h.bridge, MAIN_SIZE, { player: h.name }));
    /** Moves stacks (or half of one) of the item into one slot until want lie there. */
    const fill = async (role: 'ammo' | 'fuel', slot: number, item: string, want: number): Promise<string | undefined> => {
      for (let i = 0, last = -1; i < 6; i++) {
        const w = await h.opened();
        if (!w) return 'the window closed';
        const lies = w.inventories[role]?.items.find((x) => x.slot === slot), have = lies?.name === item ? lies.count : 0;
        if (have >= want) return undefined;
        if (have === last) return `its slot takes no more than ${have}`;
        last = have;
        const stacks = list<[number, string, number]>(await query(h.bridge, SLOTS, { player: h.name })).filter(([, n]) => n === item).sort((a, b) => b[2] - a[2]);
        if (!stacks.length) return `only ${have} of ${want}: no more in your bag`;
        const half = stacks.filter(([, , c]) => c > want - have && Math.ceil(c / 2) >= want - have).at(-1), [from] = half ?? stacks[0]!;
        const t = await readTree(h.bridge, h.window.pxPerPt);
        const a = t && characterSlot(t, main, from)?.at;
        const b = t && (role === 'ammo' ? gunSlots(t)[slot - 1] : entitySlot(t, { ...Object.fromEntries(Object.entries(w.inventories).map(([r, s]) => [r, s.size])), character: main }, role, slot)?.at);
        if (!a || !b) return 'cannot find its slot in the window: clicked nothing';
        await h.click(a, half ? 3 : 1);
        const up = (await h.until(() => h.self(), (x) => x.cursor?.name === item, 900)).value.cursor;
        if (up?.name !== item) { await h.clearCursor(); return 'could not pick it up in the bag'; }
        await h.click(b);
        await h.until(() => h.self(), (x) => x.cursor?.name !== item || x.cursor.count < up.count, 900);
        await h.clearCursor(); // what the slot did not take, or what lay in it before, goes to the bag
      }
      return undefined;
    };
    const s0 = await readTank(h.bridge, h.name);
    for (const [gun, item, want] of [['cannon', SHELL, o.shells ?? 100], ['machine gun', MAGAZINE, o.magazines ?? 100]] as const) {
      const slot = s0 && slotFor(s0, gun);
      if (!slot) { short.push(`${item}: the tank shows no ${gun}`); continue; }
      const why = want > 0 ? await fill('ammo', slot.slot, item, want) : undefined;
      if (why) short.push(`${item}: ${why}`);
    }
    const first = FUELS.find(([i]) => before[i])?.[0], fuels = typeof o.fuel === 'object' ? o.fuel : (o.fuel ?? 20) > 0 && first ? [{ name: first, count: o.fuel ?? 20 }] : [];
    const lies = (await h.opened())?.inventories.fuel, taken = new Set<number>(), all = Array.from({ length: lies?.size ?? 1 }, (_, i) => i + 1);
    if (!first && !lies?.items.length && (typeof o.fuel === 'object' || (o.fuel ?? 20) > 0)) short.push('fuel: none in your bag');
    const take = (is: (slot: number) => boolean) => { const s = all.find((i) => !taken.has(i) && is(i)); if (s) taken.add(s); return s; };
    const holds = (slot: number) => lies?.items.find((x) => x.slot === slot)?.name;
    // Slots that hold the kind already go first, then empty ones. A slot with another kind is only changed when the kinds were given.
    const same = fuels.map((f) => take((i) => holds(i) === f.name));
    for (const [k, f] of fuels.entries()) {
      const slot = same[k] ?? take((i) => !holds(i)) ?? (typeof o.fuel === 'object' ? take(() => true) : undefined);
      const why = slot ? await fill('fuel', slot, f.name, f.count) : undefined; // both slots full of another fuel: enough
      if (why) short.push(`fuel: ${why}`);
    }
    for (const [item, n] of Object.entries(o.spare ?? {})) {
      const c = inputStop();
      if (c) throw c;
      const has = (await bag())[item] ?? 0;
      if (n <= 0) continue;
      if (!has) { short.push(`${item}: none left in your bag for the trunk`); continue; }
      const r = await h.insertInto(e, item, Math.min(n, has));
      if (!r.ok) short.push(`${item}: ${r.reason}`); else if (r.moved < n) short.push(`${item}: ${r.moved} of ${n} into the trunk`);
    }
    const re = await h.openEntity(e); // read back from the window
    const tank = re.ok ? await readTank(h.bridge, h.name) : null, after = await bag();
    for (const [n, c] of Object.entries(before)) if (c > (after[n] ?? 0)) gave[n] = c - (after[n] ?? 0);
    if (!tank) return { ok: false, reason: 'the tank could not be read back', gave };
    return { ok: true, tank, gave, ...(short.length ? { short } : {}) };
  } catch (e) {
    return { ok: false, reason: (e as Error).message, gave, ...(e instanceof Cancelled ? { interrupted: e.why } : {}) };
  } finally {
    await cleanup(async () => { await h.releaseAll(); await h.clearCursor(); await h.closeGui(); }).catch(() => {});
  }
}

// ---------- the gun ----------

/** Presses the game's next-weapon key until the tank shows that gun. A gun without ammunition is never chosen by the game, so it is refused. */
export async function chooseGun(h: Pick<TankHands, 'bridge' | 'name' | 'seq' | 'until' | 'releaseAll' | 'closeGui' | 'closeMap'>, gun: Gun): Promise<Result<{ gun: Gun; rounds: number; presses: number }>> {
  try {
    await h.closeMap(); await h.closeGui();
    let t = await readTank(h.bridge, h.name), presses = 0;
    for (;; presses++) {
      if (!t?.seated) return { ok: false, reason: 'you do not sit in a tank' };
      const s = slotFor(t, gun);
      if (!s) return { ok: false, reason: `the ${t.name} has no ${gun}` };
      if (t.gun === gun) return { ok: true, gun, rounds: s.rounds, presses };
      if (!s.count) return { ok: false, reason: `no ammunition for the ${gun}: the game does not change to it` };
      if (presses >= t.guns.length) return { ok: false, reason: `the tank still shows the ${t.gun} after ${presses} presses of ${NEXT_WEAPON}` };
      const was: string | null = t.gun;
      await h.seq([{ op: 'key', key: NEXT_WEAPON, down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: NEXT_WEAPON, down: false }]);
      t = (await h.until(() => readTank(h.bridge, h.name), (x) => x?.gun !== was, 1000)).value;
    }
  } catch (e) {
    await cleanup(() => h.releaseAll()).catch(() => {});
    return { ok: false, reason: (e as Error).message, ...(e instanceof Cancelled ? { interrupted: e.why } : {}) };
  }
}

// ---------- what to shoot at ----------

export type Foe = Pos & { name: string; kind: string; distance: number; /** A spawner or worm the line to which was not looked at: no shell flies there. */ unread?: boolean };
/** An own thing a shell would hit, by its box. */
export type Box = { name: string; x0: number; y0: number; x1: number; y1: number };
/** One look from the seat: the enemies on the screen, the guns, and the own things near the lines to the spawners and worms in reach. */
export type Sight = { tick: number; position: Pos; zoom: number; density: number; render_mode: string; half: Pos; health: number; maxHealth: number; slot?: number; /** Where the gun points: turns, 0 north, clockwise. */ turret?: number; guns: GunSlot[]; foes: Foe[]; own: Box[]; /** More own things than were read: no shell flies. */ crowded?: boolean; /** The window that is open over the game. */ window?: string; /** Kinds of acid that show on the tank: one a size of spitter or worm. */ acid?: number };

const SIGHT = `local P = game.get_player(A.player)
local v = P.vehicle
if not v or v.type ~= 'car' then return '{}' end
` + HOLDS + `
local function acid(v) local n = 0 for _, q in ipairs(v.stickers or {}) do if q.name:find('acid', 1, true) then n = n + 1 end end return n end
local S, o = P.surface, v.position
local ppt = 32 * P.zoom * P.display_density_scale
local hw, hh = math.min(P.display_resolution.width / ppt / 2, A.half.x), math.min(P.display_resolution.height / ppt / 2, A.half.y)
local out = {tick = game.tick, position = o, zoom = P.zoom, density = P.display_density_scale, render_mode = P.render_mode == defines.render_mode.game and 'game' or 'map', half = {x = hw, y = hh},
  health = v.health, maxHealth = v.max_health, slot = v.selected_gun_index, turret = v.relative_turret_orientation and (v.orientation + v.relative_turret_orientation) % 1 or nil, guns = guns(v), foes = {}, own = {}, acid = acid(v)}
for k, x in pairs(defines.gui_type) do if x == P.opened_gui_type and k ~= 'none' then out.window = k end end
if out.render_mode ~= 'game' then return helpers.table_to_json(out) end
local moving, still = {}, {}
for _, e in ipairs(S.find_entities_filtered{area = {{o.x - hw, o.y - hh}, {o.x + hw, o.y + hh}}, force = 'enemy', type = {'unit', 'turret', 'unit-spawner', 'spider-unit', 'segmented-unit'}}) do
  local p = e.position
  if P.force.is_chunk_visible(S, {math.floor(p.x / 32), math.floor(p.y / 32)}) then
    local l = (e.type == 'turret' or e.type == 'unit-spawner') and still or moving
    l[#l + 1] = {name = e.name, kind = e.type, x = p.x, y = p.y, distance = math.sqrt((p.x - o.x) ^ 2 + (p.y - o.y) ^ 2)}
  end
end
local function near(a, b) return a.distance < b.distance end
-- A target that was given comes first: it is never cut off by the limit.
local function asked(f) return A.at ~= nil and (f.x - A.at.x) ^ 2 + (f.y - A.at.y) ^ 2 < 9 end
table.sort(moving, near)
table.sort(still, function(a, b) local s, t = asked(a), asked(b) if s ~= t then return s end return near(a, b) end)
for i = 1, math.min(#moving, 30) do out.foes[#out.foes + 1] = moving[i] end
-- The line to every one in reach is looked at for own things that stop a shell. One stays unread until that is done.
local aims, x0, y0, x1, y1 = {}, o.x, o.y, o.x, o.y
for i = 1, math.min(#still, 40) do
  local f = still[i]
  f.unread = true
  out.foes[#out.foes + 1] = f
  if f.distance <= A.reach then
    aims[#aims + 1] = f
    x0, y0, x1, y1 = math.min(x0, f.x), math.min(y0, f.y), math.max(x1, f.x), math.max(y1, f.y)
  end
end
if #aims == 0 then return helpers.table_to_json(out) end
-- The shot leaves from where the tank is by then: that much wider is looked.
local moved = math.abs(v.speed) * A.ticks
local m, things, seen = A.person + A.past + moved, {}, {}
for _, e in ipairs(S.find_entities_filtered{area = {{x0 - m, y0 - m}, {x1 + m, y1 + m}}, force = P.force, collision_mask = 'player'}) do
  if e ~= v and e ~= P.character and e.type ~= 'entity-ghost' and not (e.type == 'character' and e.player and e.player.vehicle == v) then
    local b = e.bounding_box
    things[#things + 1] = {box = {name = e.name, x0 = b.left_top.x, y0 = b.left_top.y, x1 = b.right_bottom.x, y1 = b.right_bottom.y},
      x = (b.left_top.x + b.right_bottom.x) / 2 - o.x, y = (b.left_top.y + b.right_bottom.y) / 2 - o.y,
      room = (b.right_bottom.x - b.left_top.x + b.right_bottom.y - b.left_top.y) / 2 + (e.type == 'character' and A.person or A.line) + moved}
  end
end
for i, f in ipairs(aims) do
  local d = math.max(0.1, f.distance)
  local dx, dy, full = (f.x - o.x) / d, (f.y - o.y) / d, false
  for k, t in ipairs(things) do
    local along = t.x * dx + t.y * dy
    if not seen[k] and math.abs(t.x * dy - t.y * dx) < t.room and along > -t.room and along < d + A.past + t.room then
      if #out.own >= 100 then full = true break end
      seen[k] = true
      out.own[#out.own + 1] = t.box
    end
  end
  if full then out.crowded = i == 1 or nil break end
  f.unread = nil
end
return helpers.table_to_json(out)`;

export async function readSight(b: Player['bridge'], player: string, aim?: Pos): Promise<Sight | null> {
  const r = await query(b, SIGHT, { player, half: { x: 75, y: 45 }, reach: REACH.cannon + 3, line: LINE, person: LINE + RUN, past: PAST, ticks: STALE + LAG, ...(aim ? { at: { x: aim.x, y: aim.y } } : {}) });
  if (!r || typeof r.tick !== 'number') return null;
  return { ...r, guns: slots(r.guns), foes: list<Foe>(r.foes), own: list<Box>(r.own) };
}

/** The first own thing within LINE tiles of the straight way of a shell, or undefined. A person may be on it by the time it flies: RUN tiles more, on every side. */
export function onLine(from: Pos, to: Pos, own: Box[], beside = LINE): Box | undefined {
  const d = dist(from, to) || 0.1, ux = (to.x - from.x) / d, uy = (to.y - from.y) / d;
  let first: Box | undefined, least = Infinity;
  for (const b of own) {
    const mx = (b.x0 + b.x1) / 2 - from.x, my = (b.y0 + b.y1) / 2 - from.y, w = (b.x1 - b.x0) / 2, h = (b.y1 - b.y0) / 2;
    const along = mx * ux + my * uy, off = Math.abs(mx * uy - my * ux);
    const deep = Math.abs(ux) * w + Math.abs(uy) * h, wide = Math.abs(uy) * w + Math.abs(ux) * h;
    const run = b.name === 'character' ? RUN : 0;
    if (off < wide + beside + run && along > -deep - run && along < d + PAST + deep + run && along < least) { least = along; first = b; }
  }
  return first;
}

const still = (f: Foe) => f.kind === 'turret' || f.kind === 'unit-spawner';
/** What to shoot. gun: only this one. at: the spawner or worm for the cannon (else the nearest with a free line). */
export type Order = { gun?: Gun; at?: Pos };
export type Shot = { gun: Gun; at: Pos; name: string };

/** The next shot from this place, or why there is none: the machine gun on a crowd, the cannon on a spawner or worm, else the machine gun on what is near. */
export function chooseShot(s: Sight, from: Pos, o: Order = {}): Shot | { hold: string } {
  const foes = s.foes.map((f) => ({ ...f, distance: dist(f, from) })).sort((a, b) => a.distance - b.distance);
  const has = (g: Gun) => (o.gun ?? g) === g && (slotFor(s, g)?.count ?? 0) > 0;
  // The gun turns slowly: among biters round the tank the nearest changes all the time and it would only turn, so near ones where it points go first.
  const cost = (f: Foe) => turnTo(s, from, f) / TURRET + f.distance / 15;
  const near = foes.filter((f) => f.distance <= REACH['machine gun']), moving = near.filter((f) => !still(f));
  const mg = (moving.length ? moving : near).sort((a, b) => cost(a) - cost(b))[0];
  const crowd = foes.filter((f) => !still(f) && f.distance <= CROWD).length >= CROWD_COUNT;
  const gun = (f: Foe): Shot => ({ gun: 'machine gun', at: { x: f.x, y: f.y }, name: f.name });
  if (crowd && mg && has('machine gun')) return gun(mg);
  let why = '';
  const shell = slotFor(s, 'cannon')?.ammo ?? '';
  if (has('cannon') && BLAST.test(shell)) why = `the cannon holds ${shell}, which hits everything 4 tiles round: it is not fired, load ${SHELL}`;
  else if (has('cannon')) {
    const marks = foes.filter((f) => still(f) && f.distance <= REACH.cannon && (!o.at || dist(f, o.at) < 3));
    for (const f of marks) {
      const own = onLine(from, f, s.own);
      if (!own && !s.crowded && !f.unread) return { gun: 'cannon', at: { x: f.x, y: f.y }, name: f.name };
      why ||= own ? `${own.name === 'character' ? 'a teammate' : `your ${own.name}`} at ${at({ x: (own.x0 + own.x1) / 2, y: (own.y0 + own.y1) / 2 })} stands on the line of the cannon` : s.crowded ? 'too many own things stand near the line of the cannon' : `the line of the cannon to ${at(f)} was not looked at`;
    }
    if (!marks.length) why = 'no spawner or worm in reach of the cannon';
  }
  if (mg && has('machine gun')) return gun(mg);
  const empty = (Object.keys(GUN_NAMES) as Gun[]).filter((g) => (o.gun ?? g) === g).every((g) => !slotFor(s, g)?.count);
  return { hold: empty ? 'no ammunition' : why || 'no enemy in reach' };
}

// ---------- aim and fire ----------

export type Rounds = Record<Gun, number>;
/** How far the gun has to turn to point there: 0 to half a turn. */
const turnTo = (s: Sight, from: Pos, to: Pos): number => { if (s.turret === undefined) return 0; const t = Math.atan2(to.x - from.x, -(to.y - from.y)) / (2 * Math.PI) - s.turret; return Math.abs(t - Math.round(t)); };
const left = (s: Sight | undefined, g: Gun) => (s ? slotFor(s, g)?.rounds ?? 0 : 0);

/** Why nothing can be aimed at in this look: the map or a window is open. */
const covered = (s: Sight): string | undefined => (s.render_mode !== 'game' ? 'the map is open: no shot' : s.window ? `a window is open (${s.window}): no shot` : undefined);

/** The one who aims: look() reads the screen, steps() gives the keys and the mouse for this moment, never a wait. The caller sends them. */
export function gunner(h: TankHands, order: Order, gui: { x: number; y: number; w: number; h: number }[] = []) {
  let sight: Sight | undefined, first: Sight | undefined, held: '' | 'enemy' | 'selected' = '', next = false, changed = -Infinity, armed = '', hold = 'no look yet', called = 0, failed = '', shot: Shot | undefined, cover: string | undefined, asked = -Infinity, over: string | undefined;
  // How long the gun was to fire (ticks of the looks) and no round left it, and how often the keys were pressed anew for that.
  let silent = 0, tries = 0, rounds = NaN, seenAt = NaN, faced: number | undefined, wished = false, was: Gun | 'change' | undefined, mute: string | undefined;
  const key = (k: string, down: boolean): Step => ({ op: 'key', key: k, down });
  const letGo = (): Step[] => {
    const out = [...(held ? [key(SHOOT, false)] : []), ...(held === 'selected' ? [key(SELECTED, false)] : []), ...(next ? [key(NEXT_WEAPON, false)] : [])];
    held = ''; next = false; armed = '';
    return out;
  };
  /** Told at every step with a shot to make. True: silent too long. Time without a target does not count, nor while the gun still turns to it. */
  const jammed = (s: Sight, c: Shot, from: Pos, right: boolean): boolean => {
    const now = left(s, 'cannon') + left(s, 'machine gun'), doing = right ? c.gun : 'change';
    if (now !== rounds) { rounds = now; silent = 0; tries = 0; mute = undefined; seenAt = s.tick; faced = s.turret; was = doing; wished = true; return false; }
    if (doing !== was) { was = doing; silent = 0; }
    if (s.tick !== seenAt) {
      const turns = right && turnTo(s, from, c.at) > ASIDE && s.turret !== faced;
      if (wished && !turns) silent += s.tick - seenAt;
      seenAt = s.tick; faced = s.turret;
    }
    wished = true;
    if (silent < SILENT[doing]) return false;
    silent = 0; tries++;
    if (tries > TRIES) mute = right ? `the ${c.gun} does not fire, with ${left(s, c.gun)} rounds in it and ${c.name} in reach: the keys were pressed anew ${TRIES} times` : `the ${c.gun} could not be chosen: ${NEXT_WEAPON} was pressed anew ${TRIES} times`;
    return true;
  };
  return {
    look: async (): Promise<Sight | undefined> => {
      try {
        if (Date.now() - asked >= WINDOWS_MS) { // no tree (an old bridge library): only what the game's own field shows
          const t = await readTree(h.bridge, h.window.pxPerPt);
          asked = Date.now(); cover = t ? coveringWindows(t)[0] : undefined;
        }
        const r = await readSight(h.bridge, h.name, order.at), s = r && cover && !r.window ? { ...r, window: cover } : r;
        if (s) {
          over = covered(s) ?? over; sight = s; first ??= s; failed = '';
        }
        return s ?? undefined;
      } catch (e) { if (e instanceof Cancelled) throw e; failed = (e as Error).message; return undefined; }
    },
    steps: (v: Pick<Vehicle, 'tick' | 'position' | 'heading' | 'speed'>): Step[] => {
      called = Date.now();
      shot = undefined;
      const before = wished;
      wished = false;
      const s = sight, why = s && covered(s);
      if (why) { hold = why; return letGo(); }
      if (!s || v.tick - s.tick > STALE) { hold = failed ? `the screen could not be read (${failed})` : 'no fresh look'; return letGo(); }
      const run = (v.speed * LAG) / 60, from = { x: v.position.x + Math.sin(v.heading) * run, y: v.position.y - Math.cos(v.heading) * run };
      const c = chooseShot(s, from, order);
      if ('hold' in c) { hold = c.hold; return letGo(); }
      const slot = slotFor(s, c.gun)!.slot;
      wished = before;
      if (jammed(s, c, from, s.slot === slot)) { // every key up, whatever this side thinks is held; the next steps choose the gun and press
        letGo(); changed = -Infinity;
        hold = 'pressing anew';
        return [key(SHOOT, false), key(SELECTED, false), key(NEXT_WEAPON, false)];
      }
      if (next) { next = false; changed = v.tick; return [key(NEXT_WEAPON, false)]; }
      if (s.slot !== slot) {
        hold = 'changing the gun';
        if (held) return letGo();
        if (s.tick < changed + SHOWS) return [];
        next = true;
        return [key(NEXT_WEAPON, true)];
      }
      const p = h.toScreen(c.at, { ...s, position: from });
      if (!h.onScreen(p) || inGuiBand(p, gui)) { hold = 'the target is not on the screen'; wished = false; return letGo(); }
      hold = ''; shot = c;
      const move: Step = { op: 'mouse_move', x: p.x, y: p.y };
      if (c.gun === 'machine gun') {
        if (held === 'enemy') return [move];
        const up = letGo();
        held = 'enemy';
        return [...up, move, key(SHOOT, true)];
      }
      // A shell flies to where the mouse is: on another target the mouse goes first, the key a step later.
      const mark = at(c.at);
      if (armed !== mark) { const up = letGo(); armed = mark; return [...up, move]; }
      if (held) return [move];
      held = 'selected';
      return [move, key(SELECTED, true), key(SHOOT, true)];
    },
    /** Lets go when nobody asked for steps for so long (the driver brakes without asking). */
    idle: async (ms: number) => { if ((held || next) && Date.now() - called > ms) await h.seq(letGo()); },
    stop: async () => { const up = letGo(); if (up.length) await cleanup(() => h.seq(up)); },
    /** Every key is up already (the driver let go of all). */
    forget: () => { letGo(); },
    get sight() { return sight; }, get hold() { return hold; }, get shot() { return shot; }, get failed() { return failed; },
    /** The map or a window was open at some look, and the gun silent. */
    get covered() { return over; },
    /** Why the gun is taken for broken: it was to fire and did not, also after TRIES new presses. */
    get mute() { return mute; },
    used: (): Rounds => ({ cannon: Math.max(0, left(first, 'cannon') - left(sight, 'cannon')), 'machine gun': Math.max(0, left(first, 'machine gun') - left(sight, 'machine gun')) }),
  };
}

/**
 * Zooms out until 35 tiles to every side are on the screen; the function given back restores the zoom. A client that has just started
 * takes a second and more to follow the wheel (measured), so each turn waits until the zoom rests, one without effect is tried again,
 * and the way back is counted from the zoom that is there, not from the notches sent: those that had no effect would zoom in.
 */
export async function wideView(h: Pick<TankHands, 'view' | 'ptsPerTile' | 'moveMouse' | 'wheel' | 'window' | 'closeMap' | 'closeGui' | 'until'>): Promise<() => Promise<void>> {
  let from: number | undefined;
  const notches = (ratio: number) => Math.log(ratio) / Math.log(1.105);
  const rested = async () => { let last = NaN; return (await h.until(() => h.view(), (x) => { const still = x.zoom === last; last = x.zoom; return still; }, 2000, 120)).value; };
  const back = async () => {
    const to = from;
    from = undefined;
    if (to) await cleanup(async () => { await h.closeMap(); await h.closeGui(); const n = Math.round(notches(to / (await rested()).zoom)); if (n > 0) await h.wheel(Math.min(MOST_NOTCHES, n)); });
  };
  try {
    let v = await h.view();
    for (let turn = 0; turn < WIDE_TURNS && h.ptsPerTile(v) > WIDE; turn++) {
      from ??= v.zoom;
      await h.moveMouse({ x: h.window.w / 2 + turn, y: h.window.h / 2 }); // over the world: over a window or the minimap the wheel does something else
      const was = v.zoom;
      await h.wheel(-Math.max(1, Math.min(MOST_NOTCHES, Math.floor(notches(h.ptsPerTile(v) / WIDE)))));
      await h.until(() => h.view(), (x) => x.zoom < was, 2500);
      v = await rested();
    }
    return back;
  } catch (e) { await back().catch(() => {}); throw e; }
}

/** The gun is empty: what the trunk still has for it. Loading takes the tank's window, which is not opened in a fight. */
async function emptyGun(h: TankHands, o: Order): Promise<string> {
  const trunk = (await readTank(h.bridge, h.name).catch((e) => { if (e instanceof Cancelled) throw e; return null; }))?.trunk ?? [], lies = [SHELL, MAGAZINE].filter((i) => i !== (o.gun === 'machine gun' ? SHELL : o.gun === 'cannon' ? MAGAZINE : '')).flatMap((i) => { const n = trunk.reduce((k, x) => k + (x.name === i ? x.count : 0), 0); return n ? [`${n} ${i}`] : []; });
  return `no ammunition in the gun${lies.length ? `: ${lies.join(' and ')} lie in the trunk` : ''}`;
}

const guiOf = async (h: TankHands) => h.guiRects((await h.self()).scale);
const vehicleOut = 'the tank was destroyed';

export type Fired = { ok: boolean; reason?: string; interrupted?: StopReason; /** The gun does not fire (reason: why): whoever counts on it leaves. */ mute?: boolean; /** With mute: it has no ammunition. */ empty?: boolean; /** at is gone from the screen. */ killed?: boolean; rounds: Rounds; seconds: number; health: number; maxHealth: number };

/**
 * Shoots from where the tank stands until the target is dead (at given) or nothing has been in reach for quietMs. The cannon holds
 * its fire while something of the own side stands on the line. Every key is up at the end, the zoom as before.
 */
export async function shootFrom(h: TankHands, o: Order & { maxMs?: number; quietMs?: number; /** Ends it early (ok). */ until?: (s: Sight) => boolean } = {}): Promise<Fired> {
  const t0 = Date.now();
  let s: Sight | undefined, g: ReturnType<typeof gunner> | undefined, back: (() => Promise<void>) | undefined;
  const done = (ok: boolean, reason?: string, more: Partial<Fired> = {}): Fired => ({ ok, ...(reason ? { reason } : {}), rounds: g?.used() ?? { cannon: 0, 'machine gun': 0 }, seconds: Math.round((Date.now() - t0) / 100) / 10, health: Math.round(s?.health ?? 0), maxHealth: s?.maxHealth ?? 0, ...more });
  try {
    if ((await readVehicle(h.bridge, h.name))?.name !== 'tank') return done(false, 'you do not sit in a tank');
    await h.closeMap(); await h.closeGui(); await h.clearCursor();
    back = await wideView(h);
    g = gunner(h, o, await guiOf(h));
    s = await g.look();
    const there = (x: Sight) => x.foes.some((f) => still(f) && dist(f, o.at!) < 3);
    const shut = s && covered(s);
    if (shut) return done(false, shut);
    if (s && o.at && !there(s)) return done(false, `no spawner or worm at ${at(o.at)} on the screen`);
    if (s && o.at && dist(s.position, o.at) > REACH.cannon) return done(false, `${at(o.at)} is ${Math.round(dist(s.position, o.at))} tiles off: the cannon reaches ${REACH.cannon}`);
    for (let idle = Date.now(); ;) {
      const c = inputStop();
      if (c) throw c;
      if (Date.now() - t0 > (o.maxMs ?? 30_000)) return done(false, `out of time${g.hold ? `: ${g.hold}` : ''}`);
      const v = await readVehicle(h.bridge, h.name);
      if (!v) return done(false, vehicleOut, { health: 0 });
      const now = await g.look();
      if (now) {
        s = now;
        const why = covered(s); // nothing on it says that the target is dead
        if (why) return done(false, why);
        if (o.at && !there(s)) {
          const shows = Math.abs(o.at.x - s.position.x) <= s.half.x && Math.abs(o.at.y - s.position.y) <= s.half.y;
          return shows ? done(true, undefined, { killed: true }) : done(false, `${at(o.at)} is not on the screen any more`);
        }
        if (o.until?.(s)) return done(true, 'ended early');
      }
      const steps = g.steps(v);
      if (steps.length) await h.seq(steps);
      if (g.mute) return done(false, g.mute, { mute: true });
      if (!g.hold || g.hold === 'changing the gun' || g.hold === 'pressing anew') idle = Date.now();
      else if (g.hold === 'no ammunition') return done(false, await emptyGun(h, o), { mute: true, empty: true });
      else if (Date.now() - idle > (o.quietMs ?? 2000)) return done(!o.at && g.hold === 'no enemy in reach', g.hold);
      await rest(LOOK_MS);
    }
  } catch (e) {
    return done(false, (e as Error).message, e instanceof Cancelled ? { interrupted: e.why } : {});
  } finally {
    await g?.stop().catch(() => {});
    await cleanup(() => h.releaseAll()).catch(() => {});
    await back?.().catch(() => {});
  }
}

export type DriveOptions = Parameters<typeof driveWay>[2];
/** driveWay with the gun: what is aimed at and the keys go out in the steps that steer, with no wait of their own. The view must be wide already (wideView). */
export async function shootWhileDriving(h: TankHands, way: Way[], drive: DriveOptions, order: Order = {}): Promise<Drove & { rounds: Rounds; hold?: string; /** The map or a window was open on the way, and the gun silent. */ covered?: string }> {
  const g = gunner(h, order, await guiOf(h));
  await g.look();
  let on = true;
  const looking = (async () => { try { while (on) { await g.look(); await g.idle(150); await rest(LOOK_MS); } } catch { /* stopped: the driver sees the same stop */ } })();
  try {
    const r = await driveWay(h, way, { ...drive, also: (v) => [...(drive.also?.(v) ?? []), ...g.steps(v)] });
    on = false; await looking;
    await g.look().catch(() => {});
    return { ...r, rounds: g.used(), ...(g.failed ? { hold: `the screen could not be read (${g.failed})` } : g.hold ? { hold: g.hold } : {}), ...(g.covered ? { covered: g.covered } : {}) };
  } finally {
    on = false;
    await looking;
    await g.stop().catch(() => {});
  }
}

// ---------- the ways ----------

/** The ground with more of it closed. */
const shut = (read: ReadBlock, closed: (p: Pos) => boolean): ReadBlock => async (bx, by) => {
  const s = await read(bx, by);
  let out = '';
  for (let k = 0; k < s.length; k++) out += closed({ x: bx * BLOCK + (k % BLOCK) + 0.5, y: by * BLOCK + Math.floor(k / BLOCK) + 0.5 }) ? '1' : s[k];
  return out;
};
/** Free tiles round a place, up to 6. */
function roomOf(read: ReadBlock): (p: Pos) => Promise<number> {
  const blocks = new Map<string, Promise<string>>();
  return async (p) => {
    const x = Math.floor(p.x), y = Math.floor(p.y);
    let least = 6;
    for (let j = -6; j <= 6; j++) for (let i = -6; i <= 6; i++) {
      const d = Math.hypot(i, j);
      if (d >= least) continue;
      const bx = Math.floor((x + i) / BLOCK), by = Math.floor((y + j) / BLOCK), k = `${bx},${by}`;
      if (!blocks.has(k)) blocks.set(k, read(bx, by));
      if (STOPPING.includes((await blocks.get(k)!)[(y + j - by * BLOCK) * BLOCK + x + i - bx * BLOCK]!)) least = d;
    }
    return least;
  };
}

export type Round = { ok: true; way: Way[]; /** Radians of the circle the way covers. */ sweep: number } | { ok: false; reason: string; person?: Pos };
/**
 * A way onto the circle round centre and along it for sweep radians (dir 1: clockwise on the screen). Where something stands on the
 * circle the way goes round it, never more than 5 tiles nearer to the centre. A whole turn ends 3 tiles beside where it began.
 */
export async function planCircle(ground: ReadBlock, from: Pos, middle: Pos, radius: number, sweep: number, dir: 1 | -1, people: Pos[] = []): Promise<Round> {
  const d0 = dist(from, middle), core = Math.min(radius - INSIDE, d0 - 4);
  const read = shut(ground, (p) => dist(p, middle) < core), closed = shut(read, (p) => people.some((q) => dist(p, q) < PERSON && dist(q, from) > PERSON + 1)), room = roomOf(closed);
  const least = TANK.least[0]!, a0 = Math.atan2(from.y - middle.y, from.x - middle.x) + (d0 > radius ? dir * Math.acos(radius / d0) : 0);
  const n = Math.max(2, Math.ceil(sweep * radius)), whole = sweep > 2 * Math.PI - 0.3;
  const ring = Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + (dir * sweep * i) / n, r = radius + (whole ? 3 * Math.max(0, 1 - (n - i) / 12) : 0);
    return { x: middle.x + Math.cos(a) * r, y: middle.y + Math.sin(a) * r };
  });
  const free = await Promise.all(ring.map(async (p) => (await room(p)) >= least));
  let i = free.indexOf(true);
  if (i < 0) return { ok: false, reason: `the whole circle of ${radius} tiles round ${at(middle)} is closed for a tank` };
  const to = async (a: Pos, b: Pos): Promise<Drive> => { const d = await planDrive(read, a, b, TANK, [], 1.5, people); return d.ok && d.gap > 4 ? { ok: false, reason: `no way for a tank to ${at(b)}` } : d; };
  const line: Pos[] = [];
  const add = (l: Pos[]) => { for (const p of l) if (!line.length || dist(line.at(-1)!, p) > 0.4) line.push({ x: p.x, y: p.y }); };
  const start = i;
  if (dist(from, ring[i]!) > 1) {
    const d = await to(from, ring[i]!);
    if (!d.ok) return d;
    add(d.way);
  }
  let end = i;
  while (i <= n) {
    if (free[i]) { add([ring[i]!]); end = i++; continue; }
    let j = i;
    while (j <= n && !free[j]) j++;
    if (j > n) break; // the rest of the circle is closed: it ends before
    j = Math.min(n, j + 3);
    while (!free[j]) j--;
    // The way round begins a little before what stands there.
    for (let k = 0; k < 4 && line.length > 2 && end > start; k++) { line.pop(); end--; }
    const d = await to(line.at(-1) ?? from, ring[j]!);
    if (!d.ok) return { ...d, reason: `the circle is closed at ${at(ring[i]!)}: ${d.reason}` };
    add(d.way);
    end = j; i = j + 1;
  }
  const rooms = new Map<Pos, number>();
  for (const p of line) rooms.set(p, await room(p));
  return { ok: true, way: speeds(line, BODY, (p) => ({ v: speedFor(rooms.get(p)!, TANK.top) })), sweep: (sweep * (end - start)) / n };
}

export type RideOptions = {
  maxMs?: number; /** What to shoot on the way; false: nothing. */ shoot?: Order | false;
  /** Asked five times a second: once it holds, the tank brakes to a stand (ended). */ until?: () => Promise<boolean>;
  /** Told of every new start and why. */ log?: (line: string) => void;
};
export type Rode = { ok: boolean; reason?: string; interrupted?: StopReason; ended?: boolean; lost?: boolean; position: Pos; tiles: number; seconds: number; crashes: number; health: number; maxHealth: number; rounds: Rounds; /** The map or a window was open on the way, and the gun silent. */ covered?: string };

/** Where the tank stood fast, and what was done about it there. */
export type Tried = { at: Pos; done: string[] };
const FREED = 1.5, SAME_PLACE = 2.5; // tiles
const PUSH_MS = 1000; // 0.35 s of gas, enough for a car, does not move a tank at all
/**
 * Off what the tank stands against. One thing at a time, a second each, and never the same again at a place before all were tried:
 * back, forward by another heading, a shell at what blocks it, forward by a heading to the other side. The machine gun fires meanwhile.
 */
export async function unstick(h: TankHands, v: Vehicle, was?: Tried): Promise<Tried> {
  const t: Tried = was && dist(was.at, v.position) < SAME_PLACE ? was : { at: v.position, done: [] };
  const moved = async () => { const n = await readVehicle(h.bridge, h.name); return !n || dist(n.position, v.position) > FREED; };
  const push = async (key: string, ms = PUSH_MS) => { await h.key(key, true); try { await rest(ms); } finally { await cleanup(() => h.key(key, false)); } };
  const byTurn = async (side: 1 | -1) => {
    for (const off of [0.8, 1.6, 2.4]) if (await freeAt(h, v, v.heading + side * off, 5)) { await face(h, v.heading + side * off); await push(KEYS['move-up']); return true; }
    return false;
  };
  const steps: Record<string, () => Promise<boolean>> = {
    back: async () => { if (!(await freeBehind(h, v, 3))) return false; await push(KEYS['move-down']); return true; },
    right: () => byTurn(1),
    shell: () => shellAhead(h, v),
    left: () => byTurn(-1),
  };
  const fires = (await readTank(h.bridge, h.name).catch(() => null))?.gun === 'machine gun';
  if (fires) await h.key(SHOOT, true);
  try {
    for (const [name, step] of Object.entries(steps)) {
      const c = inputStop();
      if (c) throw c;
      if (t.done.includes(name)) continue;
      t.done.push(name);
      if (await step() && await moved()) return t;
    }
    t.done.length = 0; // all tried: from the first again
    return t;
  } finally {
    await cleanup(() => h.releaseAll());
  }
}

const AHEAD_BOX = `local P = game.get_player(A.player)
` + STOPS_CAR + `local v, out = P.vehicle, {}
if not v or P.render_mode ~= defines.render_mode.game then return '[]' end
local o, a = v.position, v.orientation * 2 * math.pi
local fx, fy = math.sin(a), -math.cos(a)
for _, e in ipairs(P.surface.find_entities_filtered{position = o, radius = A.tiles, collision_mask = STOPS}) do
  local dx, dy = e.position.x - o.x, e.position.y - o.y
  local along, side = dx * fx + dy * fy, math.abs(dy * fx - dx * fy)
  if e ~= v and not over(e) and along > 0 and side < 3 then out[#out + 1] = {x = e.position.x, y = e.position.y, name = e.name, along = along, side = side, own = e.force == P.force} end
end
table.sort(out, function(p, q) return p.along < q.along end)
return #out > 0 and helpers.table_to_json(out) or '[]'`;
/** What stands before the tank, the nearest first, within so many tiles: the screen shows it. */
export const aheadOf = (b: Player['bridge'], player: string, tiles: number): Promise<{ x: number; y: number; name: string; along: number; side: number; own: boolean }[]> => query(b, AHEAD_BOX, { player, tiles });
const SHELL_CLEAR = 20; // tiles ahead with nothing of the own side
/** One shell at what stands right before the tank. Not with anything own or a person ahead. False: nothing was shot. */
async function shellAhead(h: TankHands, v: Vehicle): Promise<boolean> {
  const l = await aheadOf(h.bridge, h.name, SHELL_CLEAR), first = l.find((e) => e.along < 6 && e.side < 1.8);
  if (!first || l.some((e) => e.own) || (await peopleNear(h.bridge, h.name, 40)).length) return false;
  const p = h.toScreen(first, await h.view());
  if (!h.onScreen(p) || !(await chooseGun(h, 'cannon')).ok) return false;
  await h.moveMouse(p);
  await rest(300); // the gun turns there
  await h.seq([{ op: 'key', key: SELECTED, down: true }, { op: 'key', key: SHOOT, down: true }, { op: 'wait', ms: 700 }, { op: 'key', key: SHOOT, down: false }, { op: 'key', key: SELECTED, down: false }]);
  await h.key(KEYS['move-up'], true);
  try { await rest(PUSH_MS); } finally { await cleanup(() => h.key(KEYS['move-up'], false)); }
  void v;
  return true;
}

const TURN_RATE = 1.32; // radians a second on the spot, measured on 2.1.28
/** Turns the standing tank on the spot until it looks there. Pushing forward to turn, as a car does, it stays against a shore. */
export async function face(h: TankHands, heading: number): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const v = await readVehicle(h.bridge, h.name), off = v ? wrap(heading - v.heading) : 0;
    if (Math.abs(off) < 0.12) return;
    const key = off > 0 ? KEYS['move-right'] : KEYS['move-left'];
    await h.key(key, true);
    try { await rest((1000 * Math.abs(off)) / TURN_RATE); } finally { await cleanup(() => h.key(key, false)); }
    await rest(150); // until the turn shows
  }
}
/** Along the first tiles of a way, when it looks more than 45 degrees away from them. */
export async function faceWay(h: TankHands, v: Vehicle, way: Way[]): Promise<void> {
  const to = way[Math.min(5, way.length - 1)], heading = to && Math.atan2(to.x - v.position.x, v.position.y - to.y);
  if (heading !== undefined && Math.abs(v.speed) < 0.5 && Math.abs(wrap(heading - v.heading)) > 0.8) await face(h, heading);
}
export async function freeBehind(h: TankHands, v: Vehicle, tiles = 8): Promise<boolean> {
  return !besides(v, await peopleNear(h.bridge, h.name, 30)).behind && freeAt(h, v, v.heading, tiles);
}
/** Ground free for a tank's width behind it, or, with another heading, in the way it would drive by that. */
async function freeAt(h: TankHands, v: Vehicle, heading: number, tiles: number): Promise<boolean> {
  const back = heading === v.heading;
  if (!back && besides({ ...v, heading }, await peopleNear(h.bridge, h.name, 30)).front) return false;
  const read = readGround(h.bridge, h.name, v.position), sign = back ? 1 : -1, f = { x: sign * Math.sin(heading), y: -sign * Math.cos(heading) };
  for (let a = 1; a <= tiles; a++) for (const s of [-1, 0, 1]) {
    const x = Math.floor(v.position.x - f.x * a - f.y * s), y = Math.floor(v.position.y - f.y * a + f.x * s), bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK);
    if (STOPPING.includes((await read(bx, by))[(y - by * BLOCK) * BLOCK + x - bx * BLOCK]!)) return false;
  }
  return true;
}

/** The way with the speeds the tank can brake from, slow where people are near. */
const paced = (way: Way[], people: Pos[]): Way[] => speeds(way, BODY, (p) => ({ v: people.some((q) => dist(q, p) < SHY_TILES) ? Math.min((p as Way).v, SHY) : (p as Way).v }));

/** Plans and drives, again from where it stands when something came between. plan with no way: it is there. */
async function ride(h: TankHands, plan: (from: Pos, people: Pos[]) => Promise<{ ok: true; way: Way[] } | { ok: false; reason: string; person?: Pos }>, o: RideOptions, seen?: (v: Vehicle) => void): Promise<Rode> {
  const t0 = Date.now(), maxMs = o.maxMs ?? 60_000, rounds: Rounds = { cannon: 0, 'machine gun': 0 };
  let v: Vehicle | null = null, tiles = 0, crashes = 0, jam: Tried | undefined, back: (() => Promise<void>) | undefined, health = 0, over: string | undefined;
  const out = (ok: boolean, reason?: string, more: Partial<Rode> = {}): Rode => ({ ok, ...(reason ? { reason } : {}), position: v?.position ?? { x: 0, y: 0 }, tiles: Math.round(tiles), seconds: Math.round((Date.now() - t0) / 100) / 10, crashes, health: Math.round(health), maxHealth: v?.maxHealth ?? 0, rounds, ...(over ? { covered: over } : {}), ...more });
  try {
    v = await readVehicle(h.bridge, h.name);
    if (v?.name !== 'tank') return out(false, 'you do not sit in a tank');
    health = v.health;
    await h.closeMap(); await h.closeGui(); await h.clearCursor();
    if (o.shoot !== false) back = await wideView(h);
    const enemy = async () => ((await query(h.bridge, ENEMY_CLOSE, { player: h.name, tiles: 10 })) as { close: number }).close > 0;
    let why = 'too many new starts';
    for (let leg = 0; leg < MOST_LEGS; leg++) {
      const c = inputStop();
      if (c) throw c;
      if (Date.now() - t0 >= maxMs) return out(false, 'out of time');
      if (leg) await standStill(h);
      const now = await readVehicle(h.bridge, h.name);
      if (!now) return out(false, vehicleOut, { lost: true, health: 0 });
      v = now; health = v.health;
      const people = await peopleNear(h.bridge, h.name, 100), d = await plan(v.position, people);
      if (!d.ok) { why = d.reason; if (!d.person) return out(false, why); await rest(500); continue; }
      if (!d.way.length) return out(true);
      if (leg) await faceWay(h, v, d.way);
      const drive: DriveOptions = { maxMs: maxMs - (Date.now() - t0), read: readGround(h.bridge, h.name, v.position), people: () => peopleNear(h.bridge, h.name, 60), enemy, ...(o.until ? { until: o.until } : {}), ...(seen ? { seen } : {}) };
      const r: Drove & { rounds?: Rounds; covered?: string } = o.shoot === false ? await driveWay(h, paced(d.way, people), drive) : await shootWhileDriving(h, paced(d.way, people), drive, o.shoot);
      tiles += r.tiles; crashes += r.crashes; health = r.health; v = { ...v, position: r.position };
      over = r.covered ?? over;
      if (r.rounds) for (const g of Object.keys(rounds) as Gun[]) rounds[g] += r.rounds[g];
      if (r.ok) return out(true);
      why = r.reason ?? 'it stopped';
      o.log?.(`${why} at ${at(r.position)} after ${Math.round(r.tiles)} tiles`);
      if (r.interrupted) await cleanup(() => standStill(h), 400).catch(() => {}); // it brakes slower than the driver waits
      if (r.interrupted || r.ended || r.lost || !r.again) return out(!!r.ended, why, { ...(r.interrupted ? { interrupted: r.interrupted } : {}), ...(r.ended ? { ended: true } : {}), ...(r.lost ? { lost: true, health: 0 } : {}) });
      const stood = await readVehicle(h.bridge, h.name);
      if ((r.crashes || r.mob) && stood) jam = await unstick(h, stood, jam);
    }
    return out(false, why);
  } catch (e) {
    return out(false, (e as Error).message, e instanceof Cancelled ? { interrupted: e.why } : {});
  } finally {
    await cleanup(() => h.releaseAll()).catch(() => {});
    await back?.().catch(() => {});
  }
}

/**
 * Drives round a point at a distance (default 27 tiles, a whole turn), shooting on the way. turned: radians driven round it. The way
 * keeps clear of everything solid, own turrets too. dir 1: clockwise on the screen; left out: whichever is nearer.
 */
export async function circle(h: TankHands, middle: Pos, o: RideOptions & { radius?: number; sweep?: number; dir?: 1 | -1 } = {}): Promise<Rode & { turned: number }> {
  const radius = o.radius ?? 27, sweep = o.sweep ?? 2 * Math.PI;
  let turned = 0, last: number | undefined, dir = o.dir;
  const seen = (v: Vehicle) => { // counted while on the circle, not on the way to it
    if (Math.abs(dist(v.position, middle) - radius) > INSIDE + 3) { last = undefined; return; }
    const a = Math.atan2(v.position.y - middle.y, v.position.x - middle.x);
    if (last !== undefined) turned += (dir ?? 1) * Math.atan2(Math.sin(a - last), Math.cos(a - last));
    last = a;
  };
  const length = (w: Way[]) => w.reduce((s, p, i) => s + (i ? dist(w[i - 1]!, p) : 0), 0);
  const r = await ride(h, async (from, people) => {
    const rest = sweep - turned;
    if (rest < 0.15) return { ok: true, way: [] };
    const read = readGround(h.bridge, h.name, from);
    const tries = await Promise.all((dir ? [dir] : [1, -1] as const).map(async (d) => ({ d, r: await planCircle(read, from, middle, radius, rest, d, people) })));
    const good = tries.flatMap((t) => (t.r.ok ? [{ d: t.d, way: t.r.way }] : [])).sort((a, b) => length(a.way) - length(b.way))[0];
    if (!good) return tries[0]!.r as Extract<Round, { ok: false }>;
    dir = good.d; last = undefined;
    return { ok: true, way: good.way };
  }, o, seen);
  return { ...r, turned: Math.round(turned * 100) / 100 };
}

/** Drives to a place near by (there is no least distance) and stands there. off: places the way keeps away from (nests, worms), 28 tiles or more. */
export async function shuttle(h: TankHands, to: Pos, o: RideOptions & { off?: Pos[] } = {}): Promise<Rode & { from_target: number }> {
  const r = await ride(h, async (from, people) => {
    if (dist(from, to) < 2.5) return { ok: true, way: [] };
    const d = await planDrive(readGround(h.bridge, h.name, from), from, to, TANK, o.off ?? [], 1.5, people);
    return d.ok && d.gap > 5 ? { ok: false, reason: `a tank comes no nearer to ${at(to)} than ${Math.round(d.gap)} tiles` } : d;
  }, o);
  return { ...r, from_target: Math.round(dist(r.position, to) * 10) / 10 };
}

// ---------- repair ----------

export type Mended = { ok: boolean; reason?: string; interrupted?: StopReason; seated: boolean; health: number; maxHealth: number; packs: number; seconds: number };
/** Gets out beside the tank, repairs it with repair packs from the bag, gets in again. Only with no enemy within 25 tiles, looked at all the time it is out; when one comes it gets in at once. Crafts nothing. */
export async function repairTank(p: Player, o: { maxSeconds?: number; signal?: AbortSignal } = {}): Promise<Mended> {
  const t0 = Date.now(), name = 'tank';
  let health = 0, maxHealth = 0, packs = 0, place: Pos | undefined, out = false, near = 0, blind = '', none = false;
  const close = async () => ((await query(p.bridge, ENEMY_CLOSE, { player: p.name, tiles: OUT_TILES })) as { close: number }).close;
  const done = async (ok: boolean, reason?: string, more: Partial<Mended> = {}): Promise<Mended> => ({ ok, ...(reason ? { reason } : {}), seated: (await readVehicle(p.bridge, p.name).catch(() => null))?.name === name, health: Math.round(health), maxHealth, packs, seconds: Math.round((Date.now() - t0) / 100) / 10, ...more });
  try {
    const v = await readVehicle(p.bridge, p.name);
    if (v?.name !== name) return await done(false, 'you do not sit in a tank');
    health = v.health; maxHealth = v.maxHealth;
    if (health >= maxHealth) return await done(true);
    if (!(await p.self()).inventory.some((i) => i.name === PACK)) return await done(false, `no ${PACK} in your bag`);
    const n = await close();
    if (n) return await done(false, `${n} enemies within ${OUT_TILES} tiles: you stay in the tank`);
    out = true;
    // The watch looks twice a second, also while it walks, takes a pack or waits, and stops all input; the hold on the tank looks at every step.
    const look = async (): Promise<number> => (near = Math.max(near, await close()));
    const seconds = o.maxSeconds ?? 60;
    const s = await stoppable(async (): Promise<RepairResult | undefined> => {
      if (!(await leave(p))) return undefined;
      place = await restingPlace(p, name) ?? v.position;
      const hands = repairHandsOf(p);
      return repairArea({ ...hands, damaged: async () => { const l = (await hands.damaged()).filter((d) => d.name === name && dist(d.position, place!) < 1); if (l[0]) health = l[0].health; return l; },
        // The alerts of the fight that is over do not count, every enemy near does.
        combat: async () => ({ tick: 0, alerts: [], enemies: await look() ? [{ name: 'enemy', kind: 'unit', count: near, nearest: place!, distance: 0 }] : [] }) as unknown as Combat,
        room: async () => true, craft: async () => { none = true; return { ok: false, reason: 'nothing is crafted beside the tank' }; },
      }, { x: place.x, y: place.y, radius: 6, maxSeconds: seconds, ...(o.signal ? { signal: o.signal } : {}) });
    }, {
      hands: { releaseAll: () => p.releaseAll() }, limitMs: seconds * 1000 + 10_000, ...(o.signal ? { signals: [o.signal] } : {}),
      watch: async () => { try { return (await look()) ? 'alarm' : undefined; } catch (e) { blind = (e as Error).message; return 'alarm'; } },
    });
    packs = s.value?.packs_used ?? 0;
    const c = inputStop();
    if (c) throw c;
    if (s.error && !s.why) throw s.error;
    if (!(await back())) return await done(false, 'could not get into the tank again');
    health = (await readVehicle(p.bridge, p.name))?.health ?? health;
    if (s.value?.ok) return await done(true);
    return await done(false, near ? `${near} enemies within ${OUT_TILES} tiles: back in the tank` : blind ? `the enemies near could not be read (${blind}): back in the tank`
      : none ? `no ${PACK} left in your bag` : s.value?.reason ?? (s.why ? `stopped: ${STOP_WORDS[s.why]}` : 'could not get out'));
  } catch (e) {
    // A stopped call gets back in: beside a tank is no place to be left.
    if (out) await cleanup(async () => { await p.releaseAll(); await back(); }, 4000).catch(() => {});
    return await done(false, (e as Error).message, e instanceof Cancelled ? { interrupted: e.why } : {});
  } finally {
    await cleanup(() => p.releaseAll()).catch(() => {});
  }
  async function back(): Promise<boolean> {
    if ((await readVehicle(p.bridge, p.name))?.name === name) return true;
    await p.clearCursor(); await p.closeGui();
    if (place && dist((await p.self()).position, place) > 3.5) await p.walkTo(place, 2.6, 5000);
    return enter(p, name);
  }
}
