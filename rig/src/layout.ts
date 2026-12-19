// Where the game's own GUI controls are on screen, found at run time. The bridge op `gui` lists
// the visible widgets of the game's GUI toolkit with their rectangles (what the player sees), so a
// slot, a search button or a result cell is found where it is now, whatever was researched or how
// big the window is. The measured tables in machines.ts, recipes.ts and research.ts are the
// fallback for a bridge library without the op; when both answer, the distance between them is
// reported so a stale table shows up.
import type { Bridge } from './bridge.ts';
import type { Pos } from './senses.ts';

export type Rect = { x: number; y: number; w: number; h: number };
/** One visible widget, in window points. `clip` is its rectangle cut to every sized ancestor (a scrolled-away cell has none). */
export type Widget = { i: number; cls: string; rect: Rect; clip: Rect | null; depth: number; index: number; parent: number };
export type Tree = { widgets: Widget[]; children: number[][] };

/** A point to click, how it was found, and how sure that is (1: a widget whose count matched what the game reports). */
export type Found = { at: Pos; rect?: Rect; method: 'widget' | 'table'; confidence: number; table?: Pos; off?: number };

/** Class names come mangled from the C++ type info ("10ItemSlot", "N4agui6ButtonE"); template arguments are kept as they are. */
export function demangle(s: string): string {
  let t = s.startsWith('N') ? s.slice(1) : s;
  const parts: string[] = [];
  while (t.length && /^\d/.test(t)) {
    const m = /^(\d+)/.exec(t)!;
    const n = Number(m[1]);
    parts.push(t.slice(m[1].length, m[1].length + n));
    t = t.slice(m[1].length + n);
  }
  return parts.length ? parts.join('::') : s;
}

const intersect = (a: Rect, b: Rect): Rect | null => {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.w, b.x + b.w), btm = Math.min(a.y + a.h, b.y + b.h);
  return r > x && btm > y ? { x, y, w: r - x, h: btm - y } : null;
};
export const centre = (r: Rect): Pos => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Builds the tree from a `gui` reply; pxPerPt converts the toolkit's window pixels to points. */
export function parseTree(reply: { widgets: unknown[][] }, pxPerPt: number): Tree {
  const widgets: Widget[] = [];
  const children: number[][] = [];
  reply.widgets.forEach((w, i) => {
    const [cls, x, y, ww, hh, depth, index, parent] = w as [string, number, number, number, number, number, number, number];
    const rect = { x: x / pxPerPt, y: y / pxPerPt, w: ww / pxPerPt, h: hh / pxPerPt };
    let clip: Rect | null = rect.w > 0 && rect.h > 0 ? rect : null;
    for (let j = parent; clip && j >= 0; j = widgets[j].parent) {
      const a = widgets[j].rect;
      if (a.w > 0 && a.h > 0) clip = intersect(clip, a);
    }
    widgets.push({ i, cls: demangle(cls), rect, clip, depth, index, parent });
    children.push([]);
    if (parent >= 0) children[parent].push(i);
  });
  return { widgets, children };
}

const absent = new WeakSet<Bridge>();
/** The visible widgets now, or null when the bridge library has no `gui` op (then use the tables). */
export async function readTree(b: Bridge, pxPerPt: number): Promise<Tree | null> {
  if (absent.has(b)) return null;
  const r = await b.raw({ op: 'gui' }, 5000);
  if (!r.ok) {
    if (/unknown op/.test(String(r.error))) { absent.add(b); return null; }
    throw new Error(`bridge gui: ${r.error}`);
  }
  return parseTree(r as unknown as { widgets: unknown[][] }, pxPerPt);
}

/** Every widget below i (depth first, screen order). */
export function descendants(t: Tree, i: number): Widget[] {
  const out: Widget[] = [];
  const stack = [...t.children[i]].reverse();
  while (stack.length) {
    const j = stack.pop()!;
    out.push(t.widgets[j]);
    for (let k = t.children[j].length - 1; k >= 0; k--) stack.push(t.children[j][k]);
  }
  return out;
}
/** Class names from i up to the root. */
export const ancestry = (t: Tree, i: number): string[] => {
  const out: string[] = [];
  for (let j = t.widgets[i].parent; j >= 0; j = t.widgets[j].parent) out.push(t.widgets[j].cls);
  return out;
};
/** The windows open on top of the game (depth 1 below the top container), by class: MiningDrillGui, TechnologyGui, ... */
export const windows = (t: Tree): Widget[] => t.widgets.filter((w) => w.depth === 1);
const HUD = new Set(['agui::Window', 'agui::VerticalFlow', 'InteractionArea', 'agui::ToolTip']);
const dialog = (t: Tree, test: (cls: string) => boolean): Widget | null =>
  windows(t).find((w) => !HUD.has(w.cls) && test(w.cls)) ?? null;
/** Can a player see and click it: on screen, inside every scrolled area. */
const shown = (w: Widget): boolean => !!w.clip && w.clip.w >= w.rect.w / 2 && w.clip.h >= w.rect.h / 2;

// ---------- entity windows ----------

/** Inventory roles of an opened entity in the order its window shows their slot tables (fuel and burnt are in the burner panel). */
const ROLE_ORDER = ['contents', 'input', 'output', 'modules'];

/**
 * The slot tables of the open entity window by role: 'character' (the player's inventory beside it), then the entity's.
 * sizes: slot count per role as the opened entity reports it (machines.readOpened), plus character: the main inventory size.
 * Null when no entity window is open, or when the tables do not match the sizes (a window this does not know yet).
 */
export function entitySlots(t: Tree, sizes: Record<string, number>): Record<string, Widget[]> | null {
  const win = windows(t).find((w) => !HUD.has(w.cls) && descendants(t, w.i).some((d) => d.cls === 'InventoryGuiSlot'));
  if (!win) return null;
  const groups = new Map<number, Widget[]>();
  for (const d of descendants(t, win.i)) {
    if (d.cls !== 'InventoryGuiSlot' || t.widgets[d.parent].cls !== 'agui::Table') continue;
    if (!groups.has(d.parent)) groups.set(d.parent, []);
    groups.get(d.parent)!.push(d);
  }
  const tables = [...groups.entries()].map(([parent, slots]) => ({ slots, burner: ancestry(t, parent).slice(0, 2).includes('BurnerInfo'), inv: ancestry(t, parent).includes('InventoryGui') }));
  const out: Record<string, Widget[]> = {};
  // The player's own inventory is the first table (the left half of every entity window); claimed only when its size matches.
  if (tables[0]?.inv) { const c = tables.shift()!; if (c.slots.length === sizes.character) out.character = c.slots; }
  const burner = tables.filter((x) => x.burner);
  const rest = tables.filter((x) => !x.burner);
  const want = (role: string) => (sizes[role] ?? 0) > 0;
  if (want('fuel')) { const b = burner.shift(); if (!b) return null; out.fuel = b.slots; }
  if (want('burnt')) { const b = burner.shift(); if (!b) return null; out.burnt = b.slots; }
  for (const role of ROLE_ORDER.filter(want)) {
    const x = rest.shift();
    if (!x) return null;
    out[role] = x.slots;
  }
  for (const [role, slots] of Object.entries(out)) if (role !== 'character' && slots.length !== sizes[role]) return null;
  return out;
}

/** Centre of slot n (1-based) of an inventory role in the open entity window, or null. */
export function entitySlot(t: Tree, sizes: Record<string, number>, role: string, slot: number): { at: Pos; rect: Rect } | null {
  const w = entitySlots(t, sizes)?.[role]?.[slot - 1];
  return w && shown(w) ? { at: centre(w.rect), rect: w.rect } : null;
}

// ---------- recipe picker ----------

export type Picker = { search: Rect; field: Rect | null; cells: Rect[]; confirm: Rect | null };
/**
 * The recipe picker, when open: its search button, the search field once opened, the result cells a player can see (screen
 * order), and the confirm button that shows once quality is researched (then a click on a cell only selects it).
 */
export function picker(t: Tree): Picker | null {
  const win = dialog(t, (c) => c === 'AssemblingMachineSelectRecipeGui' || c.includes('SelectListGui'));
  if (!win) return null;
  const all = descendants(t, win.i);
  const search = all.find((w) => w.cls === 'SearchBar');
  if (!search) return null;
  const field = all.find((w) => w.cls === 'agui::TextField') ?? null;
  const quality = all.find((w) => w.cls === 'QualityGui');
  let bar = quality ? quality.parent : -1;
  while (bar >= 0 && t.widgets[bar].cls !== 'agui::Frame') bar = t.widgets[bar].parent;
  const confirm = bar >= 0 ? descendants(t, bar).filter((w) => w.cls === 'IconButton' && !ancestry(t, w.i).includes('QualitySelector')).pop() : undefined;
  return { search: search.rect, field: field?.rect ?? null, cells: all.filter((w) => w.cls === 'RecipeSlot' && shown(w)).map((w) => w.rect), confirm: confirm?.rect ?? null };
}

/** The button in an assembling machine's window that opens the picker (beside the recipe shown), or null. */
export function recipeButton(t: Tree): Rect | null {
  const info = t.widgets.find((w) => w.cls === 'RecipeInfoWidget');
  if (!info) return null;
  let j = info.i;
  while (t.widgets[j].parent >= 0 && !t.children[t.widgets[j].parent].some((k) => t.widgets[k].cls === 'IconButton')) j = t.widgets[j].parent;
  const p = t.widgets[j].parent;
  const b = p >= 0 ? t.children[p].map((k) => t.widgets[k]).find((w) => w.cls === 'IconButton') : undefined;
  return b ? b.rect : null;
}

// ---------- research screen ----------

export type ResearchScreen = { search: Rect; field: Rect | null; start: Rect | null; results: Rect[]; queue: Rect[] };
/** The research screen, when open: search button and field, the start button of the selected technology, the list cells a player can see, the queue cells. */
export function researchScreen(t: Tree): ResearchScreen | null {
  const win = dialog(t, (c) => c === 'TechnologyGui');
  if (!win) return null;
  const all = descendants(t, win.i);
  const search = all.find((w) => w.cls === 'SearchBar');
  if (!search) return null;
  const field = all.find((w) => w.cls === 'agui::TextField' && ancestry(t, w.i).includes('SearchPopup')) ?? null;
  const under = (cls: string) => (w: Widget) => ancestry(t, w.i).includes(cls);
  const start = all.find((w) => w.cls === 'agui::TextButton' && under('FeaturedTechnologyGui')(w)) ?? null;
  const results = all.filter((w) => w.cls === 'TechnologySlot' && under('TechnologyListGui')(w) && shown(w)).map((w) => w.rect);
  const queue = all.filter((w) => w.cls === 'TechnologySlot' && under('ResearchQueueGui')(w)).map((w) => w.rect);
  return { search: search.rect, field: field?.rect ?? null, start: start?.rect ?? null, results, queue };
}

/** The cross that removes a queue cell, shown on hover: near its bottom right (measured 2.1.25: 34, 56 from the cell's corner at scale 1.25). */
export const queueCrossOf = (cell: Rect): Pos => ({ x: cell.x + cell.w * (34 / 45), y: cell.y + cell.h * (56 / 62.5) });

// ---------- found, with the table as check and fallback ----------

/** Combines a widget answer with the measured table: the widget wins, the table is the fallback, and their distance is kept. */
export function choose(widget: { at: Pos; rect?: Rect } | null, table: Pos | null): Found | null {
  if (widget) {
    const f: Found = { at: widget.at, rect: widget.rect, method: 'widget', confidence: 1 };
    if (table) { f.table = table; f.off = Math.round(Math.hypot(table.x - widget.at.x, table.y - widget.at.y) * 10) / 10; }
    return f;
  }
  return table ? { at: table, method: 'table', confidence: 0.5 } : null;
}

/** A table disagrees with the screen when their points are further apart than this (points; a slot is 25). */
export const DISAGREE = 6;
