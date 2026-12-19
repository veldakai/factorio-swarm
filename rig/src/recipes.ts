// Setting an assembling machine's recipe like a player: open the machine, open the recipe picker
// (it opens by itself on a machine without a recipe, or from the recipe button), search the name,
// click the result. Acts only through bridge input; verified by the recipe the opened machine reports.
//
// The picker has no entry in opened_gui_type, so it cannot be read back: it is opened by a known
// gesture and the machine's recipe is the proof. Whatever happens, the machine window is closed
// before returning.
import { query, type Pos } from './senses.ts';
import { searchText, parkMouse, closeModals } from './research.ts';
import type { Player, Result } from './player.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Where the recipe picker's controls sit, in window points (Factorio 2.1.25), measured on
 * screenshots at half scale. Keyed by window size and GUI scale. The picker is a centred dialog;
 * with a search, results fill the grid from the first cell, 25 points per cell.
 */
export type PickerLayout = { search: Pos; firstCell: Pos; cell: number; cols: number; change: Pos };
export const PICKER_LAYOUTS: Record<string, PickerLayout> = {
  '1280x720@1.25': {
    search: { x: 705, y: 246 }, firstCell: { x: 527, y: 322 }, cell: 25, cols: 10,
    change: { x: 887, y: 358 }, // the recipe button in the machine window; opens the picker (assembling machine 1 and 2)
  },
};

/** Centre of result cell k (0-based). */
export function cellPoint(l: PickerLayout, k: number): Pos {
  return { x: l.firstCell.x + l.cell * (k % l.cols), y: l.firstCell.y + l.cell * Math.floor(k / l.cols) };
}

/** Which cells to try, in order: the predicted one first (rank among the matches of its own group), then the others. */
export function cellOrder(rank: number, matches: number, max = 4): number[] {
  const order = [Math.min(Math.max(rank, 0), Math.max(matches - 1, 0))];
  for (let k = 0; k < matches && order.length < max; k++) if (!order.includes(k)) order.push(k);
  return order;
}

// Does the force have the recipe, can this machine make it, and which recipes the search would list
// (enabled, this machine's categories, name containing the text) in picker order: group, subgroup, order, name.
const INFO = `local P = game.get_player(A.player)
local J = helpers.table_to_json
local r = P.force.recipes[A.recipe]
if not r then return J{known = false} end
local proto = prototypes.entity[A.entity]
local cats = proto and proto.crafting_categories or {}
local function can(rc) for _, c in ipairs(rc.prototype.categories) do if cats[c] then return true end end return false end
local list = {}
for n, rc in pairs(P.force.recipes) do
  if rc.enabled and not rc.hidden and can(rc) and n:gsub('-', ' '):find(A.text, 1, true) then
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
return J{known = true, enabled = r.enabled, can = can(r), matches = #list, rank = rank}`;

/**
 * Sets the recipe of an assembling machine in reach: opens it, opens the picker, searches the
 * recipe's name and clicks the first predicted result (then the next ones if the recipe is not
 * the one asked for). Verified by the machine's recipe. Fails with a reason for an unknown or
 * unresearched recipe, one this machine cannot make, and a machine that is not an assembling
 * machine. Leaves no window open.
 */
export async function setRecipe(p: Player, machine: { name: string; position: Pos }, recipe: string): Promise<Result<{ recipe: string; changed: boolean }>> {
  const key = `${p.window.w}x${p.window.h}@${(await p.self()).scale}`;
  const l = PICKER_LAYOUTS[key];
  if (!l) return { ok: false, reason: `no recipe picker layout for ${key}` };
  const info = await query(p.bridge, INFO, { player: p.name, entity: machine.name, recipe, text: searchText(recipe) });
  if (!info.known) return { ok: false, reason: 'unknown recipe' };
  if (!info.enabled) return { ok: false, reason: 'recipe not researched' };
  if (!info.can) return { ok: false, reason: `${machine.name} cannot make this recipe` };

  if ((await closeModals(p)) === 'open') return { ok: false, reason: 'a window covering the game would not close' }; // the game menu, for one
  const o = await p.openEntity(machine);
  if (!o.ok) return o;
  try {
    if (o.opened.type !== 'assembling-machine') return { ok: false, reason: `${machine.name} has no recipe to set` };
    if (o.opened.recipe === recipe) return { ok: true, recipe, changed: false };
    let recipeNow = o.opened.recipe;
    let pickerOpen = recipeNow === null; // a machine without a recipe shows the picker by itself
    for (const k of cellOrder(info.rank, info.matches)) {
      if (!pickerOpen) {
        await p.click(l.change); await sleep(450);
        await p.click(l.search); await sleep(250);
        await p.type(searchText(recipe)); await sleep(450);
      } else if (k === cellOrder(info.rank, info.matches)[0]) {
        await p.click(l.search); await sleep(250);
        await p.type(searchText(recipe)); await sleep(450);
      }
      await p.click(cellPoint(l, k));
      const r = await p.until(async () => (await p.opened())?.recipe ?? null, (x) => x === recipe, 1500, 100);
      if (r.held) return { ok: true, recipe, changed: true };
      // The picker closed on another recipe (reopen it next time), or nothing happened (it is still open).
      pickerOpen = r.value === recipeNow;
      recipeNow = r.value;
    }
    return { ok: false, reason: 'recipe was not set (the picker search found no match)', recipe: recipeNow };
  } finally {
    await p.closeGui().catch(() => {});
    await closeModals(p).catch(() => {}); // a picker or menu left behind would show here
    await parkMouse(p).catch(() => {});
  }
}
