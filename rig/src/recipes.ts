// Setting an assembling machine's recipe like a player: open the machine, open the recipe picker
// (it opens by itself on a machine without a recipe, or from the recipe button), search the name,
// click the result. Acts only through bridge input; verified by the recipe the opened machine reports.
//
// The picker has no entry in opened_gui_type, so it cannot be read back: it is opened by a known
// gesture and the machine's recipe is the proof. Whatever happens, the machine window is closed
// before returning.
import { query, type Pos } from './senses.ts';
import { Cancelled } from './cancel.ts';
import { parkMouse, closeModals } from './research.ts';
import { SHOWN_NAMES, WORDS_LUA, shownName } from './shown-names.ts';
import { readTree, picker, recipeButton, centre, noteFallback, lastTreeError, type Picker } from './layout.ts';
import type { Player, Result } from './player.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Where the recipe picker's controls sit, in window points (Factorio 2.1.25), measured on
 * screenshots at half scale. Keyed by window size and GUI scale. The picker is a centred dialog;
 * with a search, results fill the grid from the first cell, 25 points per cell.
 */
export type PickerLayout = {
  search: Pos; firstCell: Pos; cell: number; cols: number; change: Pos;
  // The dialog is as tall as its tab rows and its grid rows need and is centred, so all of it moves with them. Measured at
  // the reference of 4 grid rows and 1 tab row; each grid row fewer moves it down half a cell, each further tab row up half a tab row and puts the grid a tab row further below the magnifier.
  ref: { rows: number; tabRows: number }; footer: number; confirm: Pos; tabsPerRow: number; tabRow: number;
};
export const PICKER_LAYOUTS: Record<string, PickerLayout> = {
  '1280x720@1.25': {
    search: { x: 705, y: 246 }, firstCell: { x: 527, y: 322 }, cell: 25, cols: 10,
    change: { x: 887, y: 358 }, // the recipe button in the machine window; opens the picker (assembling machine 1 and 2)
    ref: { rows: 4, tabRows: 1 }, confirm: { x: 761, y: 333 }, // with the quality bar a click only selects the recipe; this green check (y relative to the magnifier) applies it
    footer: 46, // the 'Ingredient quality' bar once quality is unlocked adds this height (measured: 9 rows and the bar at 160)
    tabsPerRow: 5, tabRow: 46, // 258 measured with 3 grid rows; tab row height from the icons (44) and the gap: a first guess the scan corrects
  },
};

/** Centre of result cell k (0-based), for a dialog moved down by dy points from the measured one. */
export function cellPoint(l: PickerLayout, k: number, dy = 0): Pos {
  return { x: l.firstCell.x + l.cell * (k % l.cols), y: l.firstCell.y + l.cell * Math.floor(k / l.cols) + dy };
}

/** The search magnifier of a dialog moved down by dy. */
export const searchPoint = (l: PickerLayout, dy: number): Pos => ({ x: l.search.x, y: l.search.y + dy });

/** How far the dialog sits below the measured one, from what decides its height: grid rows (most subgroups in any tab) and tabs. */
export function pickerShift(l: PickerLayout, rows: number, groups: number, quality = false): number {
  return (l.cell / 2) * (l.ref.rows - rows) - (quality ? l.footer / 2 : 0) - (l.tabRow / 2) * (tabRows(l, groups) - l.ref.tabRows);
}
const tabRows = (l: PickerLayout, groups: number) => Math.max(1, Math.ceil(groups / l.tabsPerRow));

/** How much further below the magnifier the grid starts than in the measured dialog: one tab row per extra row of tabs. */
export const gridExtra = (l: PickerLayout, groups: number): number => l.tabRow * (tabRows(l, groups) - l.ref.tabRows);

/** Dialog shifts to try: the predicted one, then steps of half a cell either way, nearest first. */
export function shiftOrder(predicted: number, step: number, count = 7): number[] {
  const out = [predicted];
  for (let i = 1; out.length < count; i++) out.push(predicted + step * i, predicted - step * i);
  return out.slice(0, count);
}

// What the first dialog shift that worked was, per layout and (rows, groups): the next call goes straight there.
const learned = new Map<string, number>();
const SHIFT_STEP = 12.5; // half a cell: the dialog moves in these steps, so no shift is jumped over
const SHIFTS = 21;
const MAX_ATTEMPTS = 24;

/** Which cells to try, in order: the predicted one first (rank among the matches of its own group), then the others. */
export function cellOrder(rank: number, matches: number, max = 4): number[] {
  const order = [Math.min(Math.max(rank, 0), Math.max(matches - 1, 0))];
  for (let k = 0; k < matches && order.length < max; k++) if (!order.includes(k)) order.push(k);
  return order;
}

// Does the force have the recipe, can this machine make it, and which recipes the search would list
// (enabled, this machine's categories, name containing the text) in picker order: group, subgroup, order, name.
export const INFO = WORDS_LUA + `local P = game.get_player(A.player)
local J = helpers.table_to_json
local r = P.force.recipes[A.recipe]
if not r then return J{known = false} end
local proto = prototypes.entity[A.entity]
local cats = proto and proto.crafting_categories or {}
local function can(rc) for _, c in ipairs(rc.prototype.categories) do if cats[c] then return true end end return false end
local list = {}
local shown = {}
for _, rc in pairs(P.force.recipes) do
  if rc.enabled and not rc.hidden and not rc.prototype.parameter and can(rc) then
    shown[rc.group.name] = shown[rc.group.name] or {}
    shown[rc.group.name][rc.subgroup.name] = true
  end
end
local groups, rows = 0, 0
for _, sg in pairs(shown) do
  groups = groups + 1
  local c = 0 for _ in pairs(sg) do c = c + 1 end
  if c > rows then rows = c end
end
for n, rc in pairs(P.force.recipes) do
  if rc.enabled and not rc.hidden and can(rc) and words(n):find(A.text, 1, true) then
    list[#list+1] = {n = n, g = rc.group.name, go = rc.group.order, so = rc.subgroup.order, o = rc.order}
  end
end
table.sort(list, function(a, b)
  if a.go ~= b.go then return a.go < b.go end
  if a.so ~= b.so then return a.so < b.so end
  if a.o ~= b.o then return a.o < b.o end
  return a.n < b.n
end)
local mine, rank, same = nil, 0, 0
for _, x in ipairs(list) do if x.n == A.recipe then mine = x end end
if mine then for _, x in ipairs(list) do if x.g == mine.g then if x.n == A.recipe then rank = same end same = same + 1 end end end
return J{known = true, enabled = r.enabled, can = can(r), matches = #list, rank = rank, groups = groups, rows = rows, quality = P.force.technologies['quality-module'] ~= nil and P.force.technologies['quality-module'].researched}`;

/** Polls the widgets on screen until the recipe picker shows (with field: and its search box is open), or null after ms. */
async function pickerNow(p: Player, ms: number, field = false): Promise<Picker | null> {
  const end = Date.now() + ms;
  do {
    const t = await readTree(p.bridge, p.window.pxPerPt);
    const pk = t && picker(t);
    if (pk && (!field || pk.field)) return pk;
    await sleep(100);
  } while (Date.now() < end);
  return null;
}

/**
 * setRecipe with every control found on screen (bridge `gui` op, layout.ts): the recipe button in the
 * machine window, the picker's search button, and the result cells it shows after the search. Each
 * try starts from a freshly opened machine; the machine's recipe is the proof. Works at any window
 * size and whatever the dialog's height.
 */
async function setRecipeOnScreen(p: Player, machine: { name: string; position: Pos }, recipe: string, seen: Seen):
  Promise<Result<{ recipe: string; changed: boolean; layout: 'widget'; position?: Pos }>> {
  const info = await query(p.bridge, INFO, { player: p.name, entity: machine.name, recipe, text: shownName(recipe), shown: SHOWN_NAMES });
  if (!info.known) return { ok: false, reason: 'unknown recipe' };
  if (!info.enabled) return { ok: false, reason: 'recipe not researched' };
  if (!info.can) return { ok: false, reason: `${machine.name} cannot make this recipe` };
  // missing: a control was not found on screen (a class renamed by a game update, say): the caller falls back to the tables.
  const missing = (reason: string) => ({ ok: false as const, reason, missing: true });
  if ((await closeModals(p)) === 'open') return { ok: false, reason: 'a window covering the game would not close' };
  let last: string | null = null;
  try {
    for (const k of cellOrder(info.rank, info.matches)) {
      await p.closeGui();
      const o = await p.openEntity(machine);
      if (!o.ok) return o;
      if (o.opened.type !== 'assembling-machine') return { ok: false, reason: `${machine.name} has no recipe to set` };
      if (seen.was === undefined) seen.was = o.opened.recipe;
      if (o.opened.recipe === recipe) return { ok: true, recipe, changed: false, layout: 'widget', position: o.opened.position };
      if (o.opened.recipe !== null) { // the picker opens by itself only on a machine without a recipe
        const t = await readTree(p.bridge, p.window.pxPerPt);
        const b = t && recipeButton(t);
        if (!b) return missing('recipe button not found on screen');
        await p.click(centre(b));
      }
      const pk = await pickerNow(p, 1500);
      if (!pk) return missing('recipe picker not found on screen');
      if (!pk.field) await p.click(centre(pk.search));
      if (!(await pickerNow(p, 1000, true))) return missing('the picker search box not found on screen');
      await sleep(250); // the box takes the keyboard a frame after it shows
      await p.type(shownName(recipe));
      // The search has worked once the picker shows no more cells than recipes match it.
      const end = Date.now() + 1500;
      let shown = await pickerNow(p, 500);
      while (shown && shown.cells.length > info.matches && Date.now() < end) { await sleep(100); shown = await pickerNow(p, 500); }
      if (!shown || shown.cells.length > info.matches) return { ok: false, reason: 'the picker search did not filter the recipes' };
      const cell = shown.cells[k];
      if (!cell) break; // the picker shows no further result
      await p.click(centre(cell));
      let r = await p.until(async () => (await p.opened())?.recipe ?? null, (x) => x === recipe, 1200, 100);
      const confirm = r.held ? null : (await pickerNow(p, 300))?.confirm; // with quality researched the cell is only selected
      if (confirm) { await p.click(centre(confirm)); r = await p.until(async () => (await p.opened())?.recipe ?? null, (x) => x === recipe, 1200, 100); }
      if (r.held) return { ok: true, recipe, changed: true, layout: 'widget', position: o.opened.position };
      last = r.value;
    }
    return { ok: false, reason: 'recipe was not set (the picker search found no match)', recipe: last };
  } finally {
    await p.closeGui().catch(() => {});
    await closeModals(p).catch(() => {});
    await parkMouse(p).catch(() => {});
  }
}

/**
 * Sets the recipe of an assembling machine in reach: opens it, opens the picker, searches the
 * recipe's name and clicks the first predicted result (then the next ones if the recipe is not
 * the one asked for). Verified by the machine's recipe. Fails with a reason for an unknown or
 * unresearched recipe, one this machine cannot make, and a machine that is not an assembling
 * machine. Leaves no window open. A call stopped after the window opened says what the machine is set to.
 */
export async function setRecipe(p: Player, machine: { name: string; position: Pos }, recipe: string):
  Promise<Result<{ recipe: string; changed: boolean; shift?: number; layout: 'widget' | 'table'; fallback?: string; position?: Pos }>> {
  const seen: Seen = {};
  try {
    return await setRecipeIn(p, machine, recipe, seen);
  } catch (err) {
    if (!(err instanceof Cancelled) || seen.was === undefined) throw err;
    // The stopped call has not closed the window yet: what it shows is what stands.
    const o = await p.opened().catch(() => null), words = (r: string | null) => r ?? 'no recipe';
    const stands = o?.name === machine.name
      ? `the machine is set to ${words(o.recipe)} now (before the call: ${words(seen.was)})`
      : `what the machine is set to now was not read (before the call: ${words(seen.was)}): look_at it`;
    return { ok: false, reason: `${err.message}; ${stands}`, interrupted: err.why };
  }
}

/** The recipe the machine had when its window first opened; undefined: it never did. */
type Seen = { was?: string | null };

async function setRecipeIn(p: Player, machine: { name: string; position: Pos }, recipe: string, seen: Seen):
  Promise<Result<{ recipe: string; changed: boolean; shift?: number; layout: 'widget' | 'table'; fallback?: string; position?: Pos }>> {
  // Every control is found on screen with the bridge's gui op; the measured layout is the fallback without it, or when the
  // screen does not show what layout.ts looks for. A fallback is counted (layout.noteFallback) and named in the result.
  let fallback: string;
  if (await readTree(p.bridge, p.window.pxPerPt)) {
    const w = await setRecipeOnScreen(p, machine, recipe, seen);
    if (w.ok || !w.missing) return w;
    fallback = String(w.reason);
  } else fallback = lastTreeError() || 'no gui op';
  noteFallback('picker', fallback);
  const t = await setRecipeByTable(p, machine, recipe, seen);
  return { ...t, layout: 'table', fallback } as Awaited<ReturnType<typeof setRecipe>>;
}

/** setRecipe by the measured picker layout (PICKER_LAYOUTS), for a bridge without the gui op. */
async function setRecipeByTable(p: Player, machine: { name: string; position: Pos }, recipe: string, seen: Seen): Promise<Result<{ recipe: string; changed: boolean; shift?: number; position?: Pos }>> {
  const key = `${p.window.w}x${p.window.h}@${(await p.self()).scale}`;
  const l = PICKER_LAYOUTS[key];
  const info = await query(p.bridge, INFO, { player: p.name, entity: machine.name, recipe, text: shownName(recipe), shown: SHOWN_NAMES });
  if (!info.known) return { ok: false, reason: 'unknown recipe' };
  if (!info.enabled) return { ok: false, reason: 'recipe not researched' };
  if (!info.can) return { ok: false, reason: `${machine.name} cannot make this recipe` };
  if (!l) return { ok: false, reason: `no recipe picker layout for ${key}` };

  if ((await closeModals(p)) === 'open') return { ok: false, reason: 'a window covering the game would not close' }; // the game menu, for one
  const sig = `${key}|${info.rows}|${info.groups}`;
  const shifts = learned.has(sig) ? [learned.get(sig)!] : shiftOrder(pickerShift(l, info.rows, info.groups, !!info.quality), SHIFT_STEP, SHIFTS);
  const extra = gridExtra(l, info.groups);
  let attempts = 0;
  let last: string | null = null;
  try {
    for (const dy of shifts) {
      // Each shift starts from a clean machine window: the picker opens by itself on a machine without a recipe,
      // or from the recipe button; a miss of the magnifier must not leave a box half open for the next try.
      await p.closeGui();
      const o = await p.openEntity(machine);
      if (!o.ok) return o;
      if (o.opened.type !== 'assembling-machine') return { ok: false, reason: `${machine.name} has no recipe to set` };
      if (seen.was === undefined) seen.was = o.opened.recipe;
      if (o.opened.recipe === recipe) return { ok: true, recipe, changed: false, position: o.opened.position };
      let recipeNow = o.opened.recipe;
      let searched = false;
      for (const k of cellOrder(info.rank, info.matches)) {
        if (attempts++ >= MAX_ATTEMPTS) break;
        if (recipeNow !== null && !searched) { await p.click(l.change); await sleep(450); } // the picker is open by itself only without a recipe
        if (!searched) {
          await p.click(searchPoint(l, dy)); await sleep(250);
          await p.type(shownName(recipe)); await sleep(450);
          searched = true;
        }
        await p.click(cellPoint(l, k, dy + extra));
        if (info.quality) { await sleep(250); await p.click({ x: l.confirm.x, y: l.search.y + dy + l.confirm.y }); }
        const r = await p.until(async () => (await p.opened())?.recipe ?? null, (x) => x === recipe, 1200, 100);
        if (r.held) { learned.set(sig, dy); return { ok: true, recipe, changed: true, shift: dy, position: o.opened.position }; }
        last = r.value;
        // Nothing changed: the magnifier or the cell was missed at this shift, try the next shift. Another recipe came
        // out: the search worked and this was the wrong result, so the picker is closed: open it again for the next cell.
        if (r.value === recipeNow) break;
        recipeNow = r.value;
        searched = false;
      }
      if (attempts >= MAX_ATTEMPTS) break;
    }
    learned.delete(sig);
    return { ok: false, reason: 'recipe was not set (the picker search found no match)', recipe: last };
  } finally {
    await p.closeGui().catch(() => {});
    await closeModals(p).catch(() => {}); // a picker or menu left behind would show here
    await parkMouse(p).catch(() => {});
  }
}
