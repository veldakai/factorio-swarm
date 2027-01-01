// Where the game's own GUI controls are on screen, found at run time. The bridge op `gui` lists
// the visible widgets of the game's GUI toolkit with their rectangles (what the player sees), so a
// slot, a search button or a result cell is found where it is now, whatever was researched or how
// big the window is. The measured tables in machines.ts, recipes.ts and research.ts are the
// fallback for a bridge library without the op; when both answer, the distance between them is
// reported so a stale table shows up.
import type { Bridge } from './bridge.ts';
import type { Pos } from './senses.ts';

export type Rect = { x: number; y: number; w: number; h: number };
/**
 * One visible widget, in window points. `clip` is its rectangle cut to every sized ancestor (a scrolled-away cell has none).
 * `toggled`: for a text button, whether it is pressed in (a selected time frame); null for every other widget.
 */
export type Widget = { i: number; cls: string; rect: Rect; clip: Rect | null; depth: number; index: number; parent: number; toggled: boolean | null };
export type Tree = { widgets: Widget[]; children: number[][] };

/** A point to click, how it was found, and how sure that is (1: a widget whose count matched what the game reports). */
export type Found = { at: Pos; rect?: Rect; method: 'widget' | 'table'; confidence: number; table?: Pos; off?: number; fallback?: string };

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
export function parseTree(reply: { widgets: unknown[][]; fields?: string[] }, pxPerPt: number): Tree {
  const widgets: Widget[] = [];
  const children: number[][] = [];
  const tg = reply.fields?.indexOf('toggled') ?? -1;
  reply.widgets.forEach((w, i) => {
    const [cls, x, y, ww, hh, depth, index, parent] = w as [string, number, number, number, number, number, number, number];
    const toggled = tg >= 0 && typeof w[tg] === 'boolean' ? (w[tg] as boolean) : null;
    const rect = { x: x / pxPerPt, y: y / pxPerPt, w: ww / pxPerPt, h: hh / pxPerPt };
    let clip: Rect | null = rect.w > 0 && rect.h > 0 ? rect : null;
    for (let j = parent; clip && j >= 0; j = widgets[j].parent) {
      const a = widgets[j].rect;
      if (a.w > 0 && a.h > 0) clip = intersect(clip, a);
    }
    widgets.push({ i, cls: demangle(cls), rect, clip, depth, index, parent, toggled });
    children.push([]);
    if (parent >= 0) children[parent].push(i);
  });
  return { widgets, children };
}

// ---------- falling back to the tables ----------

/** Every use of a measured table instead of the screen, by what was looked for and why: a silent fallback must show. */
export const fallbacks = new Map<string, number>();
const listeners: ((what: string, reason: string) => void)[] = [];
/** Calls fn on every fallback (the agent run counts them as the metric swarm.gui.layout_fallbacks). */
export function onFallback(fn: (what: string, reason: string) => void): void { listeners.push(fn); }
/** Records that `what` (slot, picker, research, modal) was found by table, not on screen, and why. */
export function noteFallback(what: string, reason: string): void {
  const k = `${what}: ${reason}`;
  fallbacks.set(k, (fallbacks.get(k) ?? 0) + 1);
  for (const fn of listeners) { try { fn(what, reason); } catch { /* a listener never breaks the hands */ } }
}

// ---------- a table that disagrees with the screen ----------

/** Table-versus-screen differences by what was clicked (first one only): { off: points apart, count: how often seen }. */
export const drift = new Map<string, { off: number; count: number }>();
const driftListeners: ((what: string, off: number) => void)[] = [];
/** Calls fn the first time a table and the screen disagree for a kind of window (the agent run records it once). */
export function onDrift(fn: (what: string, off: number) => void): void { driftListeners.push(fn); }
/** Records that the table for `what` (e.g. "stone-furnace fuel") is `off` points from the screen; reports only the first time. */
export function noteDrift(what: string, off: number): void {
  const d = drift.get(what);
  if (d) { d.count++; return; }
  drift.set(what, { off, count: 1 });
  for (const fn of driftListeners) { try { fn(what, off); } catch { /* a listener never breaks the hands */ } }
}

const absent = new WeakMap<Bridge, string>();
/**
 * The visible widgets now, or null when they cannot be read: a bridge library without the `gui` op, a game build whose
 * symbols are gone, or any other error. Null means "use the tables"; it never throws. lastTreeError says why.
 */
export async function readTree(b: Bridge, pxPerPt: number): Promise<Tree | null> {
  if (absent.has(b)) return null;
  let r: Awaited<ReturnType<Bridge['raw']>>;
  try { r = await b.raw({ op: 'gui' }, 5000); } catch (e) { lastError = String((e as Error).message); return null; }
  if (!r.ok) {
    lastError = String(r.error);
    if (/unknown op|symbols missing/.test(lastError)) absent.set(b, lastError); // will not change while this client runs
    return null;
  }
  if (!Array.isArray(r.widgets)) { lastError = 'gui reply without widgets'; return null; }
  return parseTree(r as unknown as { widgets: unknown[][]; fields?: string[] }, pxPerPt);
}
let lastError = '';
/** Why the last readTree gave null. */
export const lastTreeError = (): string => lastError;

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

const inToolTip = (t: Tree, w: Widget): boolean => { for (let x: Widget | undefined = w; x; x = t.widgets[x.parent]) if (/ToolTip/.test(x.cls)) return true; return false; };
/** Whether a click there goes to a window, or to a button or slot of the HUD, and not to the world. A tooltip, with the slots drawn in it, takes no click. */
export const onGui = (t: Tree, p: { x: number; y: number }): boolean => t.widgets.some((w) => !!w.clip && p.x >= w.clip.x && p.y >= w.clip.y && p.x <= w.clip.x + w.clip.w && p.y <= w.clip.y + w.clip.h
  && !inToolTip(t, w) && (w.depth === 1 ? !HUD.has(w.cls) && w.cls !== 'RemoteControllerView::FrameAround' : // the frame round the open map, as large as the screen (read on 2.1.28)
    /Slot|Button|CheckBox|TextField|SearchBar|Tab$/.test(w.cls)));

/** The red bin of the open window of a blueprint item, right of its export button: a click deletes the blueprint at once (read and tried on 2.1.28). Null when the window is not open. */
export function blueprintBin(t: Tree): Rect | null {
  const win = dialog(t, (c) => c === 'BlueprintSetupGui'), all = win ? descendants(t, win.i) : [], share = all.find((w) => w.cls === 'ExportBlueprintButton');
  const right = share ? all.filter((w) => w.cls === 'IconButton' && w.parent === share.parent && w.rect.x > share.rect.x && shown(w)) : [];
  return right.length === 1 ? right[0]!.rect : null;
}

/** The game's own menu and its screens (settings, save, load): a stray Escape opens it, and it takes every key until Escape closes it, one level a press. */
export const isMenu = (cls: string): boolean => /(Menu|Settings|SaveGame|SaveMap|LoadMap|LoadGame)Gui$/.test(cls);

/** The windows that cover the game and take the mouse: the research screen, the recipe picker, the game menu. Null without a tree. */
export function coveringWindows(t: Tree): string[] {
  return windows(t).map((w) => w.cls).filter((c) => c === 'TechnologyGui' || c === 'AssemblingMachineSelectRecipeGui' || c.includes('SelectListGui') || isMenu(c));
}

// ---------- production statistics ----------

export type ProductionWindow = { frames: { rect: Rect; toggled: boolean }[]; tabs: Rect[]; rows: number | null };
/**
 * The production window, when open: its row of time-frame buttons (5s, 1m, 10m, 1h, ... in order; the selected one pressed in), its tabs (Items first)
 * and how many rows its lists (made and used) show now; rows is null when the two lists are not found.
 */
export function productionWindow(t: Tree): ProductionWindow | null {
  const win = dialog(t, (c) => c === 'ProductionGui');
  if (!win) return null;
  const all = descendants(t, win.i);
  const row = all.find((w) => t.children[w.i].filter((k) => t.widgets[k].cls === 'agui::TextButton' && t.widgets[k].toggled !== null).length >= 4);
  const tabs = all.find((w) => w.cls === 'agui::TabbedPane');
  if (!row || !tabs) return null;
  const frames = t.children[row.i].map((k) => t.widgets[k]).filter((w) => w.cls === 'agui::TextButton' && w.toggled !== null).map((w) => ({ rect: w.rect, toggled: w.toggled! }));
  const lists = all.filter((w) => w.cls === 'agui::Table' && ancestry(t, w.i)[1] === 'agui::VerticalScrollPane');
  const rows = lists.length === 2 ? lists.reduce((n, w) => n + t.children[w.i].length, 0) : null;
  return { frames, tabs: descendants(t, tabs.i).filter((w) => w.cls === 'agui::Tab').map((w) => w.rect), rows };
}

// ---------- entity windows ----------

/** Inventory roles of an opened entity in the order its window shows their slot tables (fuel and burnt are in the burner panel). */
const ROLE_ORDER = ['contents', 'input', 'output', 'modules', 'cargo', 'robots', 'repair'];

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
  // A silo's cargo inventory has size 0 while empty; its window shows the row of slots all the same.
  const want = (role: string) => (role === 'cargo' ? role in sizes : (sizes[role] ?? 0) > 0);
  if (want('fuel')) { const b = burner.shift(); if (!b) return null; out.fuel = b.slots; }
  if (want('burnt')) { const b = burner.shift(); if (!b) return null; out.burnt = b.slots; }
  for (const role of ROLE_ORDER.filter(want)) {
    const x = rest.shift();
    if (!x) return null;
    out[role] = x.slots;
  }
  // A rocket's cargo grows with what is in it; its window always shows a full row.
  for (const [role, slots] of Object.entries(out)) if (role !== 'character' && (role === 'cargo' ? slots.length < sizes[role] : slots.length !== sizes[role])) return null;
  return out;
}

/**
 * Centre of slot n (1-based) of the player's own inventory in whatever window shows it (the character screen or an entity
 * window beside its own tables), or null. mainSize: the size of the main inventory as the player knows it (an open window
 * may show other tables too: armor, trash, requests; the table that is claimed is the one under InventoryGui of that size).
 */
export function characterSlot(t: Tree, mainSize: number, slot: number): { at: Pos; rect: Rect } | null {
  for (const win of windows(t).filter((w) => !HUD.has(w.cls))) {
    const groups = new Map<number, Widget[]>();
    for (const d of descendants(t, win.i)) {
      if (d.cls !== 'InventoryGuiSlot' || t.widgets[d.parent].cls !== 'agui::Table') continue;
      if (!groups.has(d.parent)) groups.set(d.parent, []);
      groups.get(d.parent)!.push(d);
    }
    for (const [parent, slots] of groups) {
      if (slots.length !== mainSize || !ancestry(t, parent).slice(0, 4).includes('InventoryGui')) continue;
      const w = slots[slot - 1];
      return w && shown(w) ? { at: centre(w.rect), rect: w.rect } : null;
    }
  }
  return null;
}

/** Centre of slot n (1-based) of an inventory role in the open entity window, or null. */
export function entitySlot(t: Tree, sizes: Record<string, number>, role: string, slot: number): { at: Pos; rect: Rect } | null {
  const w = entitySlots(t, sizes)?.[role]?.[slot - 1];
  return w && shown(w) ? { at: centre(w.rect), rect: w.rect } : null;
}

// ---------- rocket silo ----------

/** The three buttons of an open rocket silo window, top to bottom, or null when it is not open or shows other buttons. */
export function siloButtons(t: Tree): { deliver: Rect; build: Rect; travel: Rect } | null {
  const win = dialog(t, (c) => c === 'RocketSiloGui');
  const b = win ? descendants(t, win.i).filter((w) => w.cls === 'agui::TextButton' && shown(w)).sort((a, c) => a.rect.y - c.rect.y) : [];
  return b.length === 3 ? { deliver: b[0].rect, build: b[1].rect, travel: b[2].rect } : null;
}
/** The box 'Automatic requests from space platforms' in the window of a rocket silo, or null when it is not in sight. */
export function siloBox(t: Tree): Rect | null {
  const win = dialog(t, (c) => c === 'RocketSiloGui');
  return win ? descendants(t, win.i).find((w) => w.cls === 'agui::CheckBox' && ancestry(t, w.i).includes('LogisticGuiSection') && shown(w))?.rect ?? null : null;
}
/** The Create button of the 'New space platform' dialog (its name box holds the keyboard), or null when the dialog is not open. */
export function newPlatformButton(t: Tree): Rect | null {
  const win = dialog(t, (c) => c === 'NewSpacePlatformGui');
  return win ? descendants(t, win.i).find((w) => w.cls === 'agui::TextButton' && shown(w))?.rect ?? null : null;
}
/** The rows of the 'Select rocket destination' list, top to bottom, with whether each can be clicked now; null when it is not open. */
export function destinationRows(t: Tree): { rect: Rect; shown: boolean }[] | null {
  const win = dialog(t, (c) => c === 'RocketTargetSelectionGui');
  if (!win) return null;
  return descendants(t, win.i).filter((w) => w.cls === 'agui::TextButton' && ancestry(t, w.i).includes('agui::ListBox')).map((w) => ({ rect: w.rect, shown: shown(w) }));
}

/**
 * The passenger's controls beside the remote view aboard a space platform: 'Drop to a planet' with the cross that takes the order back,
 * and 'Travel to a platform' with its cross. Null when they are not on screen (on the ground).
 */
export function passengerButtons(t: Tree): { drop: Rect; cancelDrop: Rect; travel: Rect; cancelTravel: Rect } | null {
  const part = t.widgets.find((w) => w.cls === 'RemoteViewGui');
  const of = (cls: string) => (part ? descendants(t, part.i).filter((w) => w.cls === cls && shown(w)).sort((a, c) => a.rect.y - c.rect.y).map((w) => w.rect) : []);
  const b = of('agui::TextButton'), x = of('IconButton');
  return b.length === 2 && x.length === 2 ? { drop: b[0], cancelDrop: x[0], travel: b[1], cancelTravel: x[1] } : null;
}
/** The rows of the 'Select planet to drop to' list, top to bottom, with whether each can be clicked now; null when it is not open. */
export function planetRows(t: Tree): { rect: Rect; shown: boolean }[] | null {
  const win = dialog(t, (c) => c === 'DropToPlanetSelectionGui');
  if (!win) return null;
  return descendants(t, win.i).filter((w) => w.cls === 'agui::TextButton' && ancestry(t, w.i).includes('agui::ListBox')).map((w) => ({ rect: w.rect, shown: shown(w) }));
}

// ---------- space platform hub ----------

export const HUB_COLUMNS = 10;
/**
 * The slots of the hub's inventory in the open window of a space platform's hub, by slot number, each with whether a player can see
 * it. A hub with many cargo bays scrolls, and the window then holds only the rows in sight. Null when it is not open or its table
 * has another number of rows than `size` slots take.
 */
export function hubSlots(t: Tree, size: number): Map<number, { rect: Rect; shown: boolean }> | null {
  const win = dialog(t, (c) => c === 'SpacePlatformHubGui');
  const table = win && descendants(t, win.i).find((w) => w.cls === 'agui::Table' && ancestry(t, w.i).includes('InventoryWithBarGui'));
  const cells = table ? t.children[table.i].map((k) => t.widgets[k]).filter((w) => w.cls === 'InventoryGuiSlot') : [];
  // The last cell of the table is the button that limits the inventory.
  return table ? rowsInSight(table, cells, size + 1) : null;
}
/** Cells of a scrolled table of ten columns by slot number: the tree holds only the rows in sight, the table's height tells all of them. */
function rowsInSight(table: Widget, cells: Widget[], count: number): Map<number, { rect: Rect; shown: boolean }> | null {
  if (!cells.length || Math.round(table.rect.h / cells[0].rect.h) !== Math.ceil(count / HUB_COLUMNS)) return null;
  const out = new Map<number, { rect: Rect; shown: boolean }>();
  for (const w of cells) {
    const column = Math.round((w.rect.x - table.rect.x) / w.rect.w), row = Math.round((w.rect.y - table.rect.y) / w.rect.h);
    out.set(row * HUB_COLUMNS + column + 1, { rect: w.rect, shown: shown(w) });
  }
  return out;
}

/**
 * The slots of a dead player's body (size of them) in its open window, by slot number, each with whether a player can see it. The
 * window is a chest's; over about 18 rows it scrolls. Null when it is not open or its table has another number of rows.
 */
export function bodySlots(t: Tree, size: number): Map<number, { rect: Rect; shown: boolean }> | null {
  const win = dialog(t, (c) => c === 'ContainerGui');
  const tables = win ? descendants(t, win.i).filter((w) => w.cls === 'agui::Table' && ancestry(t, w.i).includes('InventoryGui') && t.children[w.i].some((k) => t.widgets[k].cls === 'InventoryGuiSlot')) : [];
  const table = tables[1]; // the first is the player's own bag
  return table ? rowsInSight(table, t.children[table.i].map((k) => t.widgets[k]).filter((w) => w.cls === 'InventoryGuiSlot'), size) : null;
}

/** Whether a tip button of the game lies over the middle of a widget: it floats over windows and takes the click. */
function underTip(t: Tree): (r: Rect) => boolean {
  const tips = t.widgets.filter((w) => w.cls === 'TipsAndTricksNotificationButton').map((w) => w.rect);
  return (r) => { const c = centre(r); return tips.some((b) => c.x >= b.x && c.x <= b.x + b.w && c.y >= b.y && c.y <= b.y + b.h); };
}

/** A widget and whether a click reaches it now: scrolled into sight and not under a tip. */
export type Spot = { rect: Rect; free: boolean };
/** A wait condition of a stop: its number of seconds (time) or its item, comparison and number (item count). */
/** mode: the word between it and the condition before, AND or OR. */
export type ConditionRow = { time?: Spot; item?: Spot; compare?: Spot; number?: Spot; mode?: Spot; cross?: Spot };
/** The flight plan in the open hub window: the words beside its switch, its stops and their conditions by place (from 0), the button that adds a
 *  stop, and the part that scrolls. The window holds only what is in sight: a stop or button scrolled away is missing. */
export type SchedulePane = { automatic: Spot; paused: Spot; stops: Map<number, { remove?: Spot; add?: Spot; conditions: Map<number, ConditionRow> }>; add?: Spot; pane: Rect };
export function schedulePane(t: Tree): SchedulePane | null {
  const win = dialog(t, (c) => c === 'SpacePlatformHubGui');
  const all = win ? descendants(t, win.i) : [], gui = all.find((w) => w.cls === 'ScheduleGui'), sw = all.find((w) => w.cls === 'LabeledSwitch');
  const words = sw ? descendants(t, sw.i).filter((w) => w.cls === 'agui::Label') : [], inside = gui ? descendants(t, gui.i) : [];
  const pane = inside.find((w) => w.cls === 'agui::VerticalScrollPane'), flow = pane && inside.find((w) => w.parent === pane.i);
  if (words.length !== 2 || !pane || !flow) return null;
  const under = underTip(t), spot = (w: Widget): Spot => ({ rect: w.rect, free: shown(w) && !under(w.rect) });
  const kids = (w: Widget) => t.children[w.i].map((k) => t.widgets[k]);
  const stops: SchedulePane['stops'] = new Map();
  for (const s of inside.filter((w) => w.cls === 'ScheduleStationGui')) {
    const head = kids(s).find((w) => w.cls === 'agui::Frame'), more = kids(s).find((w) => w.cls === 'agui::TextButton');
    const icons = head ? descendants(t, head.i).filter((w) => w.cls === 'IconButton') : []; // go there, change the stop, remove
    const conditions = new Map<number, ConditionRow>();
    for (const c of descendants(t, s.i).filter((w) => w.cls === 'ScheduleConditionGui')) {
      const part = (cls: string, within: string) => { const w = descendants(t, c.i).find((x) => x.cls === cls && ancestry(t, x.i).includes(within)); return w && spot(w); };
      const between = kids(c).find((w) => w.cls === 'agui::Frame' && w.index === 0), word = between && descendants(t, between.i).find((x) => x.cls === 'agui::TextButton');
      conditions.set(c.index, {
        // It is drawn half over the row before, outside its own row: the lower part of it is what the tree calls visible.
        ...(word ? { mode: { rect: word.clip ?? word.rect, free: !!word.clip && word.clip.h >= word.rect.h / 3 && !under(word.clip) } } : {}),
        time: part('agui::TextButton', 'ScheduleConditionGui::TimeConditionEdit'), item: part('ChooseButton', 'CircuitConditionGui'),
        compare: part('agui::DropDown', 'CircuitConditionGui'), number: part('ChooseSignalOrNumberButton', 'CircuitConditionGui'),
        cross: part('IconButton', 'ScheduleConditionGui'), // not 'remove': that is the stop's button
      });
    }
    stops.set(s.index, { ...(icons.length === 3 ? { remove: spot(icons[2]) } : {}), ...(more ? { add: spot(more) } : {}), conditions });
  }
  // Below the stops: the button that adds one, the head of the interrupts, the interrupts, the button that adds one.
  const interrupts = kids(flow).find((w) => w.cls === 'agui::Frame'), add = kids(flow).find((w) => w.cls === 'agui::TextButton');
  const own = add && (interrupts ? add.index < interrupts.index : stops.size > 0);
  return { automatic: spot(words[0]), paused: spot(words[1]), stops, ...(own ? { add: spot(add) } : {}), pane: pane.rect };
}
/** The tree with a locomotive's window passed off as a platform's hub window, so that the flight plan's readers above read a train's
 *  schedule too (measured, 2.1.28: the same parts; the window lies deeper in the tree). Without that window, the tree as it is. */
export function trainTree(t: Tree): Tree {
  return { ...t, widgets: t.widgets.map((w) => (w.cls === 'TrainGui' ? { ...w, cls: 'SpacePlatformHubGui', depth: 1 } : w)) };
}
export type SchedulePart = { stop: number; part: 'remove' | 'add' } | { stop: number; condition: number; part: keyof ConditionRow } | { part: 'station'; stops: number };
/** Where a part of the plan is, or which way to scroll to it. station: the button that adds a stop after so many. Null: not where it should be (yet). */
export function schedulePart(p: SchedulePane, want: SchedulePart): Spot | 'up' | 'down' | null {
  const seen = [...p.stops.keys()], last = Math.max(-1, ...seen);
  if (want.part === 'station') return last >= want.stops ? null : !p.add ? 'down' : last === want.stops - 1 ? p.add : null;
  const s = p.stops.get(want.stop);
  if (!s) return seen.length && want.stop < Math.min(...seen) ? 'up' : 'down';
  if (want.part === 'remove') return s.remove ?? 'up';
  if (want.part === 'add') return s.add ?? 'down';
  if (!('condition' in want)) return null;
  const rows = [...s.conditions.keys()], row = s.conditions.get(want.condition);
  // The row at an edge of the sight is there without its parts until it is scrolled further in (measured: the number of the last row).
  if (row) return row[want.part] ?? (rows.length < 2 ? null : want.condition === Math.max(...rows) ? 'down' : want.condition === Math.min(...rows) ? 'up' : null);
  return rows.length ? (want.condition < Math.min(...rows) ? 'up' : 'down') : s.remove ? 'down' : 'up';
}
/** The rows of the list that opens under 'Add station' or 'Add wait condition', or of the comparison of an item count; null when it is not open. */
export function scheduleList(t: Tree, kind: 'stations' | 'conditions' | 'compare'): Rect[] | null {
  const cls = { stations: 'StationsList', conditions: 'WaitConditionsList', compare: 'agui::ListBox' }[kind], win = windows(t).find((w) => w.cls === cls);
  return win ? descendants(t, win.i).filter((w) => w.cls === 'agui::TextButton' && shown(w)).map((w) => w.rect) : null;
}
/** The number box of a wait condition and the button that takes the number: a small window for the seconds, the lower part of the signal window for an item count. */
export function scheduleNumber(t: Tree): { field: Rect; ok: Rect } | null {
  const small = windows(t).find((w) => w.cls === 'NumberInputWindow'), big = windows(t).find((w) => w.cls === 'SignalOrNumberSelectGui'), win = small ?? big;
  const all = win ? descendants(t, win.i).filter((w) => small || ancestry(t, w.i).includes('FrameWithSubheader')) : [];
  const field = all.find((w) => w.cls === 'agui::TextField'), ok = all.find((w) => w.cls === (small ? 'IconButton' : 'agui::TextButton'));
  return field && ok ? { field: field.rect, ok: ok.rect } : null;
}

// ---------- cargo landing pad ----------

/**
 * The filter slot of a storage chest's open window: the choose button of the window that is not a request slot. Made after the
 * pad's parts; not confirmed in a client.
 */
export function storageFilter(t: Tree): Rect | null {
  for (const win of windows(t).filter((w) => !HUD.has(w.cls) && w.cls !== 'CharacterGui')) {
    const b = descendants(t, win.i).find((w) => /Choose/.test(w.cls) && !ancestry(t, w.i).includes('ItemLogisticGui') && shown(w));
    if (b) return b.rect;
  }
  return null;
}

/** The logistic part of a cargo landing pad's or a logistic chest's open window: per section its request slots in order (free: a click reaches it, nothing hides it), and the button that adds a section. */
export type PadWindow = { sections: { rect: Rect; free: boolean }[][]; add: Rect | null };
export function padWindow(t: Tree): PadWindow | null {
  // by the logistic part, not the window's class: the pad's, a requester chest's and a platform hub's are built of it (the character screen has one too)
  const win = windows(t).find((w) => !HUD.has(w.cls) && w.cls !== 'CharacterGui' && descendants(t, w.i).some((d) => d.cls === 'ItemLogisticGui'));
  const part = win && descendants(t, win.i).find((w) => w.cls === 'ItemLogisticGui');
  if (!part) return null;
  const under = underTip(t), all = descendants(t, part.i);
  return {
    sections: all.filter((w) => w.cls === 'LogisticGuiSection').map((s) => descendants(t, s.i).filter((w) => w.cls === 'ChooseLogisticRequestAndTrashButton' || w.cls === 'ChooseOrbitalRequestButton').map((w) => ({ rect: w.rect, free: shown(w) && !under(w.rect) }))),
    add: all.filter((w) => w.cls === 'agui::TextButton' && !ancestry(t, w.i).includes('LogisticGuiSection') && shown(w)).pop()?.rect ?? null,
  };
}

/** The box 'Personal logistics' of the character window: above the request sections, left of 'Trash unrequested'. */
export function personalSwitch(t: Tree): Rect | null {
  const win = windows(t).find((w) => w.cls === 'ControllerGui'), part = win && descendants(t, win.i).find((w) => w.cls === 'ItemLogisticGui');
  const b = part && descendants(t, part.i).filter((w) => w.cls === 'agui::CheckBox' && !ancestry(t, w.i).includes('LogisticGuiSection') && shown(w)).sort((x, y) => x.rect.x - y.rect.x)[0];
  return b?.rect ?? null;
}

/** The trash slots of the character window: the slot table below the requests, in the order of the slots. */
export function trashSlots(t: Tree): Rect[] {
  const win = windows(t).find((w) => w.cls === 'ControllerGui'), all = win ? descendants(t, win.i) : [], part = all.find((w) => w.cls === 'ItemLogisticGui');
  const inv = part && all.find((w) => w.cls === 'InventoryGui' && w.parent === part.parent);
  return inv ? descendants(t, inv.i).filter((w) => w.cls === 'InventoryGuiSlot').map((w) => w.rect) : [];
}

/** The box 'Request from buffer chests' of a requester chest's open window: the lower of the two above the sections (measured, 2.1.28; the upper one is 'Trash unrequested'). Null when there are not just the two. */
export function bufferBox(t: Tree): Rect | null {
  const part = t.widgets.find((w) => w.cls === 'ItemLogisticGui' && !ancestry(t, w.i).includes('CharacterGui'));
  const boxes = part ? descendants(t, part.i).filter((w) => w.cls === 'agui::CheckBox' && !ancestry(t, w.i).includes('LogisticGuiSection') && shown(w)).sort((a, b) => a.rect.y - b.rect.y) : [];
  return boxes.length === 2 ? boxes[1]!.rect : null;
}

export type RequestPicker = { search: Rect; field: Rect | null; tabs: Rect[]; cells: Rect[]; /** The number asked for (left of the slider), the most to keep (right of it, not in a hub's) and the green check. */ low: Rect; high?: Rect; ok: Rect;
  /** A platform hub's only: the box 'Custom minimum payload' with its number, and the button of the planet to import from. */ orbital?: { box: Rect; least: Rect; planet: Rect } };
/** The selection window of a request slot, when open: like the filter one, with the least and the most to keep and a check mark. */
export function requestPicker(t: Tree): RequestPicker | null {
  const win = dialog(t, (c) => c === 'ItemAndDoubleCountSelectGui' || c === 'OrbitalRequestSelectGui');
  if (!win) return null;
  const all = descendants(t, win.i), of = (cls: string) => all.filter((w) => w.cls === cls);
  const search = of('SearchBar')[0], slider = of('agui::DoubleSlider')[0];
  if (!search || !slider) return null;
  const beside = (s: Widget) => (w: Widget) => Math.abs(centre(w.rect).y - centre(s.rect).y) < s.rect.h, hub = win.cls === 'OrbitalRequestSelectGui';
  // The hub's window has its check mark below the slider, in the row of the planet.
  const low = of('agui::TextField').find((w) => beside(slider)(w) && w.rect.x < slider.rect.x), high = hub ? undefined : of('agui::TextField').find((w) => beside(slider)(w) && w.rect.x > slider.rect.x), ok = of('IconButton').filter(hub ? (w) => w.rect.y > slider.rect.y : beside(slider)).pop();
  const box = of('agui::CheckBox')[0], second = of('agui::Slider')[0], least = second && of('agui::TextField').find(beside(second)), planet = of('ChooseButton')[0];
  if (!low || !ok || (hub && !(box && least && planet))) return null;
  const rects = (cls: string) => of(cls).filter(shown).map((w) => w.rect);
  return { search: search.rect, field: of('agui::TextField').find((w) => ancestry(t, w.i).includes('SearchPopup'))?.rect ?? null, tabs: rects('ItemGroupTab'), cells: rects('SimpleSlot'), low: low.rect, ...(high ? { high: high.rect } : {}), ok: ok.rect,
    ...(hub ? { orbital: { box: box.rect, least: least!.rect, planet: planet.rect } } : {}) };
}

/** The cells of the small list of planets that the planet button of a hub's request opens, or null when it is not open. */
export const originCells = (t: Tree): Rect[] | null => originList(t)?.cells ?? null;
/** The same list with the cross that closes it. */
export function originList(t: Tree): { cells: Rect[]; close: Rect | null } | null {
  const win = dialog(t, (c) => c === 'SelectListGui');
  if (!win) return null;
  const all = descendants(t, win.i);
  return { cells: all.filter((w) => w.cls === 'SimpleSlot' && shown(w)).map((w) => w.rect), close: all.find((w) => w.cls === 'CloseButton')?.rect ?? null };
}

// ---------- shortcut bar and the import dialog ----------

/** The small button at the right end of the shortcut bar that opens the list of all shortcuts, or null. */
export function shortcutListButton(t: Tree): Rect | null {
  const bar = t.widgets.find((w) => w.cls === 'ShortcutBarGui');
  return bar ? descendants(t, bar.i).filter((w) => w.cls === 'IconButton' && !!w.clip).sort((a, b) => b.rect.x - a.rect.x)[0]?.rect ?? null : null;
}
/** The buttons on the bar itself in their order: down the first column, then the next. An empty place is a button too. */
export function shortcutBar(t: Tree): Rect[] {
  const bar = t.widgets.find((w) => w.cls === 'ShortcutBarGui');
  return bar ? descendants(t, bar.i).filter((w) => w.cls === 'ShortcutButton' && !!w.clip && !ancestry(t, w.i).includes('ShortcutBarGui::ShortcutRow')).map((w) => w.rect) : [];
}
export type ShortcutList = { search: Rect | null; field: Rect | null; close: Rect | null; rows: { icon: Rect | null; box: Rect | null }[] };
/**
 * The open list of shortcuts: one row each with its small icon, the box that puts it on the bar, and its name; the head has the
 * search and the closing button. Null when it is not open. The class of the rows is in the game's binary and the look of the list on
 * screenshots of 2.1.25; its tree has not been read in a client yet.
 */
export function shortcutList(t: Tree): ShortcutList | null {
  const rows = t.widgets.filter((w) => w.cls === 'ShortcutBarGui::ShortcutRow' && shown(w));
  if (!rows.length) return null;
  // The head: what stands right above the first row, no wider than the rows.
  const top = Math.min(...rows.map((w) => w.rect.y)), left = rows[0].rect.x, right = left + rows[0].rect.w;
  const head = t.widgets.filter((w) => { const c = centre(w.rect); return !!w.clip && c.y < top && c.y > top - 60 && c.x > left - 20 && c.x < right + 20; }).sort((a, b) => a.rect.x - b.rect.x);
  const buttons = head.filter((w) => w.cls === 'IconButton'), close = buttons.pop();
  const search = head.find((w) => w.cls === 'SearchBar') ?? buttons[0];
  return {
    search: search?.rect ?? null, close: close?.rect ?? null, field: head.find((w) => w.cls === 'agui::TextField')?.rect ?? null,
    rows: rows.map((r) => {
      const d = descendants(t, r.i).filter((w) => w.rect.w > 0 && w.rect.w < 40).sort((a, b) => a.rect.x - b.rect.x);
      return { icon: d.find((w) => /Button|Slot/.test(w.cls))?.rect ?? null, box: d.find((w) => w.cls === 'agui::CheckBox')?.rect ?? null };
    }),
  };
}
/**
 * The 'Import string' dialog, when open: its Import button and the cross. Its other button, Paste, reads the Mac's clipboard and must
 * never be clicked: with anything but two buttons side by side, the right one for Import, ok is null.
 */
export function importDialog(t: Tree): { ok: Rect | null; close: Rect | null } | null {
  const win = dialog(t, (c) => c === 'ImportStringGui');
  if (!win) return null;
  const all = descendants(t, win.i), b = all.filter((w) => w.cls === 'agui::TextButton' && shown(w)).sort((a, c) => a.rect.x - c.rect.x);
  const right = b[1] && b[0].rect.x + b[0].rect.w < b[1].rect.x && centre(b[1].rect).x > centre(win.rect).x && Math.abs(b[0].rect.y - b[1].rect.y) < 4;
  return { ok: b.length === 2 && right ? b[1].rect : null, close: all.filter((w) => w.cls === 'IconButton' && shown(w)).sort((a, c) => a.rect.y - c.rect.y)[0]?.rect ?? null };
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

// ---------- item filters ----------

export type FilterPicker = { search: Rect; field: Rect | null; tabs: Rect[]; cells: Rect[]; confirm: Rect | null };
/** The selection window of a filter slot, when open: like the recipe picker, with a tab per item group. After a search only tabs with a match can be clicked. */
export const filterPicker = (t: Tree): FilterPicker | null => itemPicker(t, 'FilterSelectGui');
/** The same for the item of a wait condition. */
export const signalPicker = (t: Tree): FilterPicker | null => itemPicker(t, 'IDWithQualityIDSelectListGui');
function itemPicker(t: Tree, cls: string): FilterPicker | null {
  const win = dialog(t, (c) => c === cls);
  if (!win) return null;
  const all = descendants(t, win.i);
  const search = all.find((w) => w.cls === 'SearchBar');
  if (!search) return null;
  const quality = all.find((w) => w.cls === 'QualityConditionGui' || w.cls === 'QualityGui');
  let bar = quality ? quality.parent : -1;
  while (bar >= 0 && t.widgets[bar].cls !== 'agui::Frame') bar = t.widgets[bar].parent;
  const confirm = bar >= 0 ? descendants(t, bar).filter((w) => w.cls === 'IconButton' && !ancestry(t, w.i).includes('QualitySelector')).pop() : undefined;
  const rects = (cls: string) => all.filter((w) => w.cls === cls && shown(w)).map((w) => w.rect);
  return { search: search.rect, field: all.find((w) => w.cls === 'agui::TextField')?.rect ?? null, tabs: rects('ItemGroupTab'), cells: rects('SimpleSlot'), confirm: confirm?.rect ?? null };
}

/** The filter part of an open inserter or splitter window. left and right are the words beside the switch: whitelist and blacklist, or L and R. A click on a word sets that side, the switch itself has a middle. */
export type FilterControls = { tick: Rect; left: Rect; right: Rect; slots: Rect[] };
export function filterControls(t: Tree): FilterControls | null {
  const inserter = dialog(t, (c) => c === 'InserterGui'), win = inserter ?? dialog(t, (c) => c === 'SplitterGui');
  if (!win) return null;
  const all = descendants(t, win.i), of = (cls: string) => all.filter((w) => w.cls === cls);
  // An inserter's filter row comes first in its window; a splitter's row of output priority and filter stands below the one of the input priority.
  const n = inserter ? 0 : 1, tick = of('agui::CheckBox')[n], sw = of('LabeledSwitch')[n];
  const words = sw ? t.children[sw.i].map((k) => t.widgets[k]).filter((w) => w.cls === 'agui::Label') : [];
  // The filter slots share the row of the first: the circuit panel of a wired entity has signal buttons of its own (measured 2.1.28).
  const choose = of('ChooseButton'), slots = choose.filter((w) => w.parent === choose[0].parent);
  return tick && words.length === 2 && slots.length ? { tick: tick.rect, left: words[0].rect, right: words[1].rect, slots: slots.map((w) => w.rect) } : null;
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
