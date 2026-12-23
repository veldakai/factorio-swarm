// gear_up: make and wear the submachine gun and heavy armour once they are researched; when asked by name modular or power armour
// too, with the equipment for its grid. The best armour in the bag is worn, and equipment in the bag goes into the grid. The weapon, ammunition and armour
// slots are the HUD's bottom-left slots, always on screen: an item is taken into the hand in the character screen and clicked
// into its slot (a gun swaps with the one there, so its magazines stay). Every step is verified by reading; expected problems
// come back as ok false with what was done so far.
import * as senses from '../senses.ts';
import { MAGAZINES, betterAmmo } from './arm.ts';
import { loadGameData, type Recipe } from '../gamedata.ts';
import { readTree, centre, characterSlot } from '../layout.ts';
import type { Player } from '../player.ts';
import type { Pos } from '../senses.ts';
import { ARMOURS, defaultGrid, EQUIPMENT, freeSpot, gridHandsOf, inGrid, rank, type Grid, type GridHands } from './armour-grid.ts';

export const GUN = 'submachine-gun';
export const ARMOR = 'heavy-armor';
/** Armour that is made only when asked for by name: it costs what other things need. */
export const DEAR = ['modular-armor', 'power-armor'];
/** The longest one craft is waited for (ms); a longer queue ends the call, the next one puts the item on. */
export const CRAFT_WAIT_MS = 45_000;

export type Stack = { name: string; count: number };
/** What the HUD and the crafting panel show. guns and ammo are the three slots in order. */
export type Gear = {
  guns: (string | null)[]; ammo: (Stack | null)[]; armor: string | null; selected: number;
  known: { gun: boolean; armor: boolean }; queued: string[];
  /** Which of the dear armours and the grid's equipment are researched. */
  knows?: Record<string, boolean>;
  /** Items in the crafting queue, with their number. */
  making?: Record<string, number>;
};
export type Slot = 'gun' | 'ammo' | 'armor';
export type GearHands = Pick<Player, 'self' | 'craft' | 'pickItem' | 'takeFromAmmoSlot' | 'clearCursor' | 'closeGui' | 'click' | 'openInventory'> & {
  gear(): Promise<Gear>;
  /** Screen point of the first empty bag slot in the open character screen, or null. */
  freeBagSlot(): Promise<Pos | null>;
  /** Screen point of a HUD slot (index 0..2; armour has one), or null. */
  hudSlot(slot: Slot, index: number): Promise<Pos | null>;
  grid?: GridHands;
};
export type GearResult = {
  ok: boolean; reason?: string;
  /** One line: what is worn and what is missing. */
  line: string;
  did: string[];
  /** Materials missing per item that could not be made ("2 energy-shield-equipment" for more than one). */
  missing: Record<string, Record<string, number>>;
  /** What the grid of the worn armour holds, when its window was opened. */
  grid?: { size: string; holds: Record<string, number>; shield: number };
};

const GEAR = `local P = game.get_player(A.player)
local c = P.character
local inv = P.get_main_inventory()
if not c or not inv then return '{}' end
local d = defines.inventory
local g, a, r = c.get_inventory(d.character_guns), c.get_inventory(d.character_ammo), c.get_inventory(d.character_armor)
local guns, ammo = {}, {}
for i = 1, 3 do
  local s, t = g and i <= #g and g[i], a and i <= #a and a[i]
  guns[i] = s and s.valid_for_read and s.name or false
  ammo[i] = t and t.valid_for_read and {name = t.name, count = t.count} or false
end
local queued, making, knows = {}, {}, {}
for _, n in ipairs(A.more) do local p = P.force.recipes[n] knows[n] = p and p.enabled or false end
local free = 0
for i = 1, #inv do if not inv[i].valid_for_read then free = i break end end
for i = 1, c.crafting_queue_size do
  local q = c.crafting_queue[i]
  queued[i] = q.recipe
  if not q.prerequisite then making[q.recipe] = (making[q.recipe] or 0) + q.count end
end
return helpers.table_to_json{guns = guns, ammo = ammo, armor = r and r[1].valid_for_read and r[1].name or false,
  selected = c.selected_gun_index, queued = queued, making = making, knows = knows, size = #inv, free = free,
  known = {gun = P.force.recipes[A.gun].enabled, armor = P.force.recipes[A.armor].enabled}}`;

export function gearHandsOf(h: Player): GearHands {
  const hands: GearHands = {
    self: () => h.self(), craft: (r, n) => h.craft(r, n), pickItem: (i) => h.pickItem(i), takeFromAmmoSlot: (i) => h.takeFromAmmoSlot(i),
    clearCursor: () => h.clearCursor(), closeGui: () => h.closeGui(), click: (p, b) => h.click(p, b),
    gear: async () => {
      const g = await senses.query(h.bridge, GEAR, gearArgs(h.name));
      if (!g.guns) throw new Error('there is no character (dead or in remote view)');
      return { guns: g.guns.map((n: string | false) => n || null), ammo: g.ammo.map((s: Stack | false) => s || null), armor: g.armor || null, selected: g.selected,
        known: g.known, queued: Array.isArray(g.queued) ? g.queued : [], knows: g.knows, making: g.making };
    },
    openInventory: () => h.openInventory(),
    freeBagSlot: async () => {
      const g = await senses.query(h.bridge, GEAR, gearArgs(h.name));
      const t = await readTree(h.bridge, h.window.pxPerPt);
      return (t && g.free ? characterSlot(t, g.size, g.free)?.at : null) ?? null;
    },
    hudSlot: async (slot, index) => {
      const t = await readTree(h.bridge, h.window.pxPerPt);
      const all = t?.widgets.filter((w) => w.cls === 'InventoryGuiSlot') ?? [];
      // guns and ammunition sit in ToolEquipTable (upper row guns, lower row ammunition); the armour slot beside it, one layout deeper
      const hud = all.filter((w) => t!.widgets[w.parent].cls === 'ToolEquipTable');
      if (slot === 'armor') {
        const w = all.find((x) => t!.widgets[x.parent].cls !== 'ToolEquipTable' && t!.widgets[t!.widgets[x.parent].parent]?.cls === 'ToolEquipTable');
        return w ? centre(w.rect) : null;
      }
      const ys = [...new Set(hud.map((w) => w.rect.y))].sort((a, b) => a - b);
      if (ys.length !== 2) return null;
      const w = hud.filter((x) => x.rect.y === ys[slot === 'gun' ? 0 : 1]).sort((a, b) => a.rect.x - b.rect.x)[index];
      return w ? centre(w.rect) : null;
    },
  };
  hands.grid = gridHandsOf(h, () => hands.hudSlot('armor', 0));
  return hands;
}

const gearArgs = (name: string) => ({ player: name, gun: GUN, armor: ARMOR, more: [...DEAR, ...EQUIPMENT] });

const count = (inv: Stack[], name: string) => inv.filter((s) => s.name === name).reduce((n, s) => n + s.count, 0);

/** The raw materials the bag is short of for one of item, crafting hand-craftable intermediates from it. {} = it can be made. */
export function shortOf(item: string, bag: Stack[], recipes: Record<string, Recipe>, n = 1): Record<string, number> {
  const have = new Map<string, number>();
  for (const s of bag) have.set(s.name, (have.get(s.name) ?? 0) + s.count);
  const missing: Record<string, number> = {};
  const need = (name: string, n: number, make: boolean) => {
    const use = make ? 0 : Math.min(n, have.get(name) ?? 0);
    have.set(name, (have.get(name) ?? 0) - use);
    const rest = n - use;
    if (rest <= 0) return;
    const r = recipes[name];
    if (!r || !r.categories.includes('crafting')) { missing[name] = (missing[name] ?? 0) + rest; return; }
    const runs = Math.ceil(rest / (r.results.find((x) => x.name === name)?.amount ?? 1));
    for (const i of r.ingredients) need(i.name, i.amount * runs, false);
  };
  need(item, n, true);
  return missing;
}
/** The ingredients themselves the bag is short of for n of an item; what it holds is used up in bag, so that two items do not count it twice. */
function shortParts(item: string, n: number, bag: Stack[], recipes: Record<string, Recipe>): Record<string, number> {
  const missing: Record<string, number> = {};
  for (const i of recipes[item]?.ingredients ?? []) {
    let need = i.amount * n;
    for (const s of bag) if (s.name === i.name) { const use = Math.min(need, s.count); s.count -= use; need -= use; }
    if (need > 0) missing[i.name] = need;
  }
  return missing;
}

export const wantsGun = (g: Gear) => g.known.gun && !g.guns.includes(GUN);
/** A pistol kept beside a submachine gun, or a submachine gun that is not the selected weapon. */
export const wantsSwap = (g: Gear) => g.guns.includes(GUN) && (g.guns[g.selected - 1] !== GUN || g.guns.includes('pistol'));
export const wantsArmor = (g: Gear) => g.known.armor && rank(g.armor) < rank(ARMOR);
/** The best armour in the bag, when it beats the one worn. */
export const betterArmour = (g: Pick<Gear, 'armor'>, bag: Stack[]): string | undefined => {
  const best = ARMOURS.filter((a) => count(bag, a) > 0).at(-1);
  return rank(best) > rank(g.armor) ? best : undefined;
};
/** Equipment in the bag that belongs in the grid of the worn armour (there may be no room left for it). */
export const forGrid = (g: Pick<Gear, 'armor'>, bag: Stack[]): string[] => (defaultGrid(g.armor) ?? []).map(([i]) => i).filter((i) => count(bag, i) > 0);
/** The submachine gun is worn with an empty ammunition slot and there are magazines to put there, or the bag holds better ones. */
export const wantsAmmo = (g: Gear, bag: Stack[]) => {
  const i = g.guns.indexOf(GUN);
  const worn = i >= 0 ? g.ammo[i]?.name : undefined;
  if (worn) return MAGAZINES.some((m) => betterAmmo(m, worn) && count(bag, m) >= 5);
  return i >= 0 && (MAGAZINES.some((m) => count(bag, m) > 0) || g.ammo.some((s) => s && MAGAZINES.includes(s.name)));
};
export const missingLine = (item: string, m: Record<string, number>) => `${item} needs ${Object.entries(m).map(([k, v]) => `${v} more ${k}`).join(', ')}`;

function lineOf(g: Gear, missing: GearResult['missing']): string {
  const i = g.selected - 1;
  const a = g.ammo[i];
  const worn = `wearing ${g.guns[i] ?? 'no gun'} (${a ? `${a.count} ${a.name}` : 'no magazines'}), ${g.armor ?? 'no armour'}`;
  const short = Object.entries(missing).map(([k, m]) => missingLine(k, m));
  return short.length ? `${worn}; ${short.join('; ')}` : worn;
}

export type GearOptions = {
  signal?: AbortSignal; recipes?: Record<string, Recipe>; craftWaitMs?: number;
  /** Armour to make when a worse one is worn, one of DEAR with the equipment for its grid. Without it heavy armour. */
  armour?: string;
  /** Leaves guns and ammunition alone. */
  armourOnly?: boolean;
};
export async function gearUp(h: GearHands, o: GearOptions = {}): Promise<GearResult> {
  const recipes = o.recipes ?? loadGameData().recipes;
  const did: string[] = [], missing: GearResult['missing'] = {};
  let g: Gear | undefined;
  let grid: Grid | null = null;
  const notes: string[] = [];
  const stopped = () => o.signal?.aborted;
  const holds = (): Record<string, number> => Object.fromEntries([...new Set(grid?.has.map((p) => p.name))].map((n) => [n, inGrid(grid!, n)]));
  const line = (): string => [g ? lineOf(g, missing) : 'gear unknown',
    ...(grid ? [`grid ${grid.width}x${grid.height}: ${Object.entries(holds()).map(([k, n]) => `${n} ${k}`).join(', ') || 'empty'} (shields ${grid.shield})`] : []), ...new Set(notes)].join('; ');
  const result = () => ({ line: line(), did, missing, ...(grid ? { grid: { size: `${grid.width}x${grid.height}`, holds: holds(), shield: grid.shield } } : {}) });
  const fail = async (reason: string): Promise<GearResult> => {
    await h.clearCursor().catch(() => {});
    await h.closeGui().catch(() => {});
    g = await h.gear().catch(() => g);
    return { ok: false, reason, ...result(), line: `${line()}; stopped: ${reason}` };
  };
  const bag = async () => (await h.self()).inventory;

  /** The item in the bag, crafting it first when needed; false: materials are missing (noted). */
  const obtain = async (item: string): Promise<true | false | string> => {
    if (count(await bag(), item) > 0) return true;
    // the game wears a new gun or armour by itself when a slot is free, so a finished craft may show there and never in the bag
    const made = async () => count(await bag(), item) > 0 || (await h.gear().then((x) => x.guns.includes(item) || x.armor === item));
    if (!(await h.gear()).queued.includes(item)) {
      const has = await bag(), short = shortOf(item, has, recipes);
      if (Object.keys(short).length) { missing[item] = DEAR.includes(item) ? shortParts(item, 1, has.map((s) => ({ ...s })), recipes) : short; return false; }
      const c = await h.craft(item, 1);
      if (!c.ok) return `could not craft ${item}: ${c.reason}`;
      did.push(`crafted ${item}`);
    }
    const end = Date.now() + (o.craftWaitMs ?? CRAFT_WAIT_MS);
    while (!(await made())) {
      if (stopped()) return 'stopped';
      if (Date.now() > end) return `${item} is still crafting: call gear_up again`;
      await new Promise((r) => setTimeout(r, 500));
    }
    return true;
  };

  const until = async (test: () => Promise<boolean>, ms = 1500) => {
    for (const end = Date.now() + ms; !(await test());) {
      if (Date.now() > end) return false;
      await new Promise((r) => setTimeout(r, 100));
    }
    return true;
  };

  /** Clicks a HUD slot (the character screen closed: it may cover them). */
  const clickSlot = async (slot: Slot, index: number): Promise<string | undefined> => {
    const c = await h.closeGui();
    if (!c.ok) return c.reason;
    const at = await h.hudSlot(slot, index);
    if (!at) return `the ${slot} slot was not found on the screen: clicked nothing`;
    await h.click(at);
    return undefined;
  };

  /** Puts what the hand holds into an empty bag slot. Not Q: that lets the game wear a gun again in a free slot. */
  const toBag = async (): Promise<string | undefined> => {
    if (!(await h.self()).cursor) return undefined;
    const o = await h.openInventory();
    if (!o.ok) return o.reason;
    const free = await h.freeBagSlot();
    if (!free) return 'no empty bag slot for what the hand holds';
    await h.click(free);
    if (!(await until(async () => !(await h.self()).cursor, 800))) return 'what the hand holds did not go into the bag';
    const c = await h.closeGui();
    return c.ok ? undefined : c.reason;
  };

  /** Takes the item into the hand (from the bag, or a gun or ammunition slot) and clicks it into the HUD slot; what was there goes to the bag. */
  const putOn = async (item: string, slot: Slot, index: number, from?: 'ammo' | number): Promise<string | undefined> => {
    if (stopped()) return 'stopped';
    if (typeof from === 'number') {
      const why = await h.clearCursor().then((c) => (c.ok ? clickSlot('gun', from) : c.reason));
      if (why) return why;
      if (!(await until(async () => (await h.self()).cursor?.name === item, 800))) return `could not take ${item} out of its slot`;
    } else {
      const take = from === 'ammo' ? await h.takeFromAmmoSlot(item) : await h.pickItem(item);
      if (!take.ok) return `could not take ${item}: ${take.reason}`;
    }
    const why = await clickSlot(slot, index);
    if (why) return why;
    const worn = async () => { g = await h.gear(); return (slot === 'gun' ? g.guns[index] : slot === 'ammo' ? g.ammo[index]?.name : g.armor) === item; };
    if (!(await until(worn))) return `${item} did not go into the ${slot} slot`;
    const back = await toBag();
    if (back) return back;
    did.push(`put on ${item}`);
    return undefined;
  };

  /** Takes the old gun out of its slot into the bag. */
  const stow = async (index: number): Promise<string | undefined> => {
    if (stopped()) return 'stopped';
    const why = await h.clearCursor().then((c) => (c.ok ? clickSlot('gun', index) : c.reason));
    if (why) return why;
    if (!(await until(async () => !(g = await h.gear()).guns[index]))) return 'the old gun did not leave its slot';
    const back = await toBag();
    if (back) return back;
    did.push('put the pistol into the bag');
    return undefined;
  };

  /** The best armour of the bag, then the one to make: heavy, or a dear one asked for by name. */
  const armourOn = async (): Promise<string | undefined> => {
    g = await h.gear();
    const best = betterArmour(g, await bag());
    if (best) { const why = await putOn(best, 'armor', 0); if (why) return why; }
    const dear = o.armour && DEAR.includes(o.armour) ? o.armour : undefined;
    if (dear && !g.knows?.[dear]) notes.push(`${dear} is not researched`);
    // heavy armour as well while the material for the dear one is missing
    for (const item of [...(dear && g.knows?.[dear] ? [dear] : []), ...(g.known.armor ? [ARMOR] : [])]) {
      if (rank(g.armor) >= rank(item)) break;
      const got = await obtain(item);
      if (typeof got === 'string') return got;
      if (got && (await h.gear()).armor !== item) { const why = await putOn(item, 'armor', 0); if (why) return why; }
      g = await h.gear();
    }
    return undefined;
  };

  /** Puts what the bag holds of the default set into the open grid, as many as belong there and fit. */
  const intoGrid = async (hands: GridHands, items: [string, number][]): Promise<string | undefined> => {
    for (const [item, n] of items) {
      let left = Math.min(n - inGrid(grid!, item), count(await bag(), item));
      if (left <= 0) continue;
      let put = 0;
      if (freeSpot(grid!, item)) {
        const t = await hands.take(item);
        if (!t.ok) return t.reason;
      }
      for (; left > 0; left--) {
        if (stopped()) return 'stopped';
        const p = freeSpot(grid!, item);
        if (!p) { notes.push(`no room in the grid for ${left} more ${item}`); break; }
        const at = await hands.spot(grid!, p);
        if (!at) return 'the grid was not found on the screen';
        await h.click(at);
        const before = inGrid(grid!, item);
        if (!(await until(async () => { const now = await hands.read(); if (now) grid = now; return inGrid(grid!, item) > before; }))) return `${item} did not go into the grid at ${p.x}, ${p.y}`;
        put++;
      }
      const c = await h.clearCursor(); // the rest of the stack back into the bag
      if (!c.ok) return c.reason;
      if (put) did.push(`put ${put} ${item} into the grid`);
    }
    return undefined;
  };

  /** The grid of the worn armour: what the bag holds goes in; with a dear armour asked for, what is lacking is made as far as the bag goes. */
  const fillGrid = async (): Promise<string | undefined> => {
    g = await h.gear();
    const want = defaultGrid(g.armor), hands = h.grid;
    // the armour asked for could not be made yet: what its grid will need is named with it, for one trip to the chests
    if (!want && o.armour && missing[o.armour]) {
      const rest = (await bag()).map((s) => ({ ...s }));
      shortParts(o.armour, 1, rest, recipes);
      for (const [item, n] of defaultGrid(o.armour) ?? []) {
        const lacking = n - count(rest, item), short = lacking > 0 && g.knows?.[item] ? shortParts(item, lacking, rest, recipes) : {};
        if (Object.keys(short).length) missing[lacking > 1 ? `${lacking} ${item}` : item] = short;
      }
    }
    if (!want || !hands) return undefined;
    const look = async (): Promise<string | undefined> => {
      if (stopped()) return 'stopped';
      const r = await hands.open();
      if (!r.ok) return r.reason;
      grid = await hands.read();
      return grid ? undefined : 'the grid could not be read';
    };
    const why = await look() ?? await intoGrid(hands, want);
    if (why) return why;
    const making: string[] = [];
    let left = (await bag()).map((s) => ({ ...s }));
    for (const [item, n] of want) {
      let lacking = n - inGrid(grid!, item) - (g.making?.[item] ?? 0) - count(left, item);
      if (g.making?.[item]) making.push(item);
      if (lacking <= 0) continue;
      if (!g.knows?.[item]) { notes.push(`${item} is not researched`); continue; }
      if (o.armour && DEAR.includes(o.armour)) {
        let k = lacking;
        while (k > 0 && Object.keys(shortOf(item, left, recipes, k)).length) k--;
        if (k > 0) {
          if (stopped()) return 'stopped';
          const c = await h.craft(item, k);
          if (!c.ok) return `could not craft ${item}: ${c.reason}`;
          did.push(`crafting ${k} ${item}`);
          making.push(item);
          lacking -= k;
          left = (await bag()).map((s) => ({ ...s })); // the game takes the material when a craft is queued
        }
      }
      if (lacking > 0) {
        const short = shortParts(item, lacking, left, recipes);
        if (Object.keys(short).length) missing[lacking > 1 ? `${lacking} ${item}` : item] = short;
        else notes.push(`the bag holds the material for ${lacking} ${item}: call gear_up with armour ${g.armor === 'modular-armor' ? 'modular-armor' : 'power-armor'}`);
      }
    }
    if (!making.length) return undefined;
    const queue = async () => Object.entries((await h.gear()).making ?? {}).filter(([k, n]) => making.includes(k) && n > 0);
    const end = Date.now() + (o.craftWaitMs ?? CRAFT_WAIT_MS);
    while ((await queue()).length && Date.now() < end) {
      if (stopped()) return 'stopped';
      await new Promise((r) => setTimeout(r, 500));
    }
    const rest = await queue();
    if (rest.length) notes.push(`still crafting ${rest.map(([k, n]) => `${n} ${k}`).join(', ')}: call gear_up again`);
    return forGrid(g, await bag()).length ? await look() ?? await intoGrid(hands, want) : undefined;
  };

  /** The submachine gun, its magazines, and the pistol out of the way. */
  const gunOn = async (): Promise<string | undefined> => {
    g = await h.gear();
    if (wantsGun(g)) {
      const got = await obtain(GUN);
      if (typeof got === 'string') return got;
    }
    g = await h.gear();
    // the submachine gun goes into the selected slot, so no weapon key is needed
    const i = g.selected - 1;
    if (g.guns[i] !== GUN) {
      const elsewhere = g.guns.indexOf(GUN);
      if (elsewhere >= 0 || count(await bag(), GUN) > 0) {
        const why = await putOn(GUN, 'gun', i, elsewhere >= 0 ? elsewhere : undefined);
        if (why) return why;
      }
    }
    g = await h.gear();
    if (wantsAmmo(g, await bag())) {
      const at = g.guns.indexOf(GUN);
      const inBag = await bag();
      const mine = MAGAZINES.find((m) => count(inBag, m) > 0);
      const other = g.ammo.find((s) => s && MAGAZINES.includes(s.name));
      const why = mine ? await putOn(mine, 'ammo', at) : await putOn(other!.name, 'ammo', at, 'ammo');
      if (why) return why;
    }
    g = await h.gear();
    const old = g.guns.indexOf('pistol');
    if (old >= 0 && g.guns[g.selected - 1] === GUN) { const why = await stow(old); if (why) return why; }
    return undefined;
  };

  try {
    const why = (o.armourOnly ? undefined : await gunOn()) ?? await armourOn() ?? await fillGrid();
    if (why) return fail(why);
    g = await h.gear();
    await h.closeGui();
    return { ok: true, ...result() };
  } catch (e) {
    return fail((e as Error).message.slice(0, 160));
  }
}
