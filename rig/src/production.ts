// Production like a player: open the production statistics window (P), click the time frame, read, close it.
// What is read, exactly: the force's flow statistics (items made and used per minute) for the REQUESTED frame, which
// are the numbers the window draws once that frame is selected. The frame button is found on screen with the bridge's gui
// op and the look is only taken once that button shows pressed in (what the player sees selected). The game creates the
// statistics of a surface when Lua first asks for them, which desyncs the client: they are asked for only while the
// window shows a row, which proves that they exist. Without the gui op there is no look. Acts only through bridge input.
// On request also the graph over that frame, minute by minute, for some items and, on the Fluids tab, some fluids.
import { query, self } from './senses.ts';
import { closeModals } from './research.ts';
import { readTree, productionWindow, centre, lastTreeError } from './layout.ts';
import type { Player, Result } from './player.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The time frames of the window a player uses for rates: the last minute, ten minutes, hour. */
export type Frame = '1m' | '10m' | '1h';
/** button: its place in the window's row of frame buttons (5s, 1m, 10m, 1h, ...). */
export const FRAMES: Record<Frame, { minutes: number; index: string; button: number }> = {
  '1m': { minutes: 1, index: 'one_minute', button: 1 },
  '10m': { minutes: 10, index: 'ten_minutes', button: 2 },
  '1h': { minutes: 60, index: 'one_hour', button: 3 },
};
export const FRAME_NAMES = Object.keys(FRAMES) as Frame[];

/** The shortest frame that covers a window of this many minutes (a longer frame only underestimates a rate that just started); null beyond an hour. */
export function frameFor(minutes: number): Frame | null {
  return FRAME_NAMES.find((f) => FRAMES[f].minutes >= minutes) ?? null;
}

/** One look kept for the history: the tick it was read at and what it showed. */
export type ProductionSample = { tick: number; rows: ProductionRow[] };
export const HISTORY_MAX = 24;
/** Looks of one frame no further apart than this many frame lengths still cover the time between them (a little slack for the walk between looks). */
export const COVER_SLACK = 1.1;

/**
 * How long an item has been on target without a gap, from the looks of one frame (oldest first). Each look says the average of the
 * frame before it, so a run of looks no more than one frame apart covers the whole time from the first look minus the frame to the
 * last look. Null when the newest look is below target. spanTicks is that covered time.
 */
export function onTargetRun(history: ProductionSample[], item: string, perMinute: number, frame: Frame): { spanTicks: number; looks: number } | null {
  const frameTicks = FRAMES[frame].minutes * 3600;
  const on = (s: ProductionSample) => (s.rows.find((r) => r.item === item)?.produced ?? 0) >= perMinute;
  const last = history.at(-1);
  if (!last || !on(last)) return null;
  let oldest = last, looks = 1;
  for (let i = history.length - 2; i >= 0; i--) {
    const s = history[i];
    if (!on(s) || oldest.tick - s.tick > frameTicks * COVER_SLACK) break;
    oldest = s; looks++;
  }
  return { spanTicks: last.tick - oldest.tick + frameTicks, looks };
}

/** One row of the Items tab: what was made and what was used, per minute averaged over the frame. */
export type ProductionRow = { item: string; produced: number; consumed: number };
/** The graph of one item or fluid: how much was made and used in each minute of the frame, the newest first. */
export type Flow = { made: number[]; used: number[] };
/** By name; what had no flow in the frame is not in it. */
export type Flows = Record<string, Flow>;
/** Whose graph is wanted. */
export type GraphOf = { items: string[]; fluids: string[] };
/** What the Items tab shows for a frame: only items with some flow in it. graph: only when asked for. */
export type ProductionView = { frame: Frame; rows: ProductionRow[]; graph?: Flows };
/** The points the window draws over a frame. */
const POINTS = 300;

// Nothing when the window is not open. A.made: the window shows a row, so the statistics of this surface exist. Never ask for them
// without that: get_item_production_statistics creates them on first use, a write that desyncs the client (measured, 2.1.28).
// A.surface: the surface whose rows were seen. On another one the statistics may not exist, so they are not touched.
// A.fluids: the statistics of fluids instead. The screen does not say which tab its rows are of, so here a pumpjack that holds what it pumped
// is the proof that they exist. A.graph: the names whose graph is wanted; A.per: points a minute.
const READ = `local P = game.get_player(A.player)
if P.opened_gui_type ~= defines.gui_type.production then return helpers.table_to_json{open = false} end
if P.surface.name ~= A.surface then return helpers.table_to_json{open = true, changed = true} end
if not A.made then return helpers.table_to_json{open = true, rows = {}} end
local st
if A.fluids then
  local pumped = false
  for _, e in ipairs(P.surface.find_entities_filtered{type = 'mining-drill', force = P.force}) do
    if e.prototype.resource_categories['basic-fluid'] and next(e.get_fluid_contents()) then pumped = true break end
  end
  if not pumped then return helpers.table_to_json{open = true, rows = {}} end
  st = P.force.get_fluid_production_statistics(P.surface)
else st = P.force.get_item_production_statistics(P.surface) end
local idx = defines.flow_precision_index[A.index]
local names = {}
for n in pairs(st.input_counts) do names[n] = true end
for n in pairs(st.output_counts) do names[n] = true end
local rows = {}
for n in pairs(names) do
  local made = st.get_flow_count{name = n, category = 'input', precision_index = idx}
  local used = st.get_flow_count{name = n, category = 'output', precision_index = idx}
  if made > 0 or used > 0 then rows[#rows + 1] = {item = n, produced = made, consumed = used} end
end
table.sort(rows, function(a, b) return a.item < b.item end)
local graph
for _, n in ipairs(A.graph or {}) do if names[n] then
  local function line(category)
    local l = {}
    for i = 1, ${POINTS} do
      local m = math.ceil(i / A.per)
      l[m] = (l[m] or 0) + st.get_flow_count{name = n, category = category, precision_index = idx, sample_index = i, count = true}
    end
    return l
  end
  graph = graph or {}
  graph[n] = {made = line('input'), used = line('output')}
end end
return helpers.table_to_json{open = true, rows = rows, graph = graph}`;

/** Time for the window to redraw its rows after a click on a frame (measured: 30 ms). */
const ROWS_MS = 200;
const r2 = (n: number) => Math.round(n * 100) / 100;

const onScreen = async (p: Player) => { const t = await readTree(p.bridge, p.window.pxPerPt); return t && productionWindow(t); };

/**
 * The Items tab of the open window for the frame selected in it (`open: false` when the window is not open). No row on screen: nothing
 * was made or used in the frame, and the statistics are not asked for. Throws when the screen does not say whether there are rows,
 * or when the player is no longer on the surface the look started on (by default: the one it is on when this is called).
 */
export async function readWindow(p: Player, frame: Frame, surface?: string, more: { graph?: string[]; fluids?: boolean } = {}): Promise<{ open: boolean; rows: ProductionRow[]; graph?: Flows }> {
  const at = surface ?? (await self(p.bridge, p.name)).surface;
  const shown = (await onScreen(p))?.rows ?? null;
  const r = await query(p.bridge, READ, { player: p.name, index: FRAMES[frame].index, made: (shown ?? 0) > 0, surface: at, ...more, per: POINTS / FRAMES[frame].minutes });
  if (r.changed === true) throw new Error('surface changed during the look');
  if (r.open === true && shown === null) throw new Error('the rows of the production window were not found on screen');
  const rows: ProductionRow[] = Array.isArray(r.rows) ? r.rows.map((x: ProductionRow) => ({ item: x.item, produced: r2(x.produced), consumed: r2(x.consumed) })) : [];
  return { open: r.open === true, rows, ...(more.graph ? { graph: (r.graph ?? {}) as Flows } : {}) };
}

/**
 * Opens the window with P from game view and proves it open by its gui type. P that did not open it (a chat box had the key,
 * or the game menu was open) is answered by Escape and the game menu is closed again if that opened it; then tried once more.
 */
async function open(p: Player): Promise<Result> {
  if ((await p.self()).render_mode !== 'game') return { ok: false, reason: 'map view is open: close it first' };
  const c = await p.clearCursor(); // a held item would be built by the click on the world if the window is not there
  if (!c.ok) return c;
  const o = (await p.self()).opened;
  if (o !== 'none') { // another window, or this one from before: a new one starts on Items of this surface, without a "Universe statistics" tick
    const g = await p.closeGui();
    if (!g.ok) return g;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    if ((await p.self()).opened === 'production') return { ok: true };
    await p.tap('production-statistics');
    const r = await p.until(() => p.self(), (s) => s.opened === 'production', 1500, 50);
    if (r.held) return { ok: true };
    await p.tap('toggle-menu');
    await sleep(400);
    await closeModals(p);
  }
  return { ok: false, reason: 'production window did not open' };
}

/**
 * Look at production: open the window (P), click Items and the frame, read the rates, close it. Fails with a reason when the window
 * does not open or its controls are not found on screen. The window is closed on every exit path and no key is left held.
 * graph: the graphs of these too; for fluids the Fluids tab is clicked after the Items tab was read.
 */
export async function lookProduction(p: Player, frame: Frame, graph?: GraphOf): Promise<Result<{ view: ProductionView }>> {
  if (!FRAMES[frame]) return { ok: false, reason: `unknown time frame ${frame} (${FRAME_NAMES.join(', ')})` };
  if ((await readTree(p.bridge, p.window.pxPerPt)) === null) return { ok: false, reason: `the screen cannot be read: ${lastTreeError() || 'no gui op'}` };
  try {
    const o = await open(p);
    if (!o.ok) return o;
    const seen = () => onScreen(p);
    const win = await seen();
    if (!win?.tabs.length || win.frames.length <= FRAMES[frame].button) return { ok: false, reason: 'production window controls not found on screen' };
    await p.click(centre(win.tabs[0])); await sleep(200); // Items
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      await p.click(centre(win.frames[FRAMES[frame].button].rect));
      const r = await p.until(seen, (w) => !!w?.frames[FRAMES[frame].button]?.toggled, 1000, 100);
      ok = r.held;
    }
    if (!ok) return { ok: false, reason: `the ${frame} button did not show selected` };
    const { surface } = await p.self();
    await sleep(ROWS_MS); // the rows of the frame are drawn a moment after its button
    const w = await readWindow(p, frame, surface, graph ? { graph: graph.items } : {});
    if (!w.open) return { ok: false, reason: 'production window closed before it was read' };
    if (!graph) return { ok: true, view: { frame, rows: w.rows } };
    let fluids: Flows = {};
    if (graph.fluids.length && win.tabs[1]) {
      await p.click(centre(win.tabs[1])); await sleep(ROWS_MS); // Fluids
      const f = await readWindow(p, frame, surface, { graph: graph.fluids, fluids: true });
      if (!f.open) return { ok: false, reason: 'production window closed before its fluids were read' };
      fluids = f.graph!;
    }
    return { ok: true, view: { frame, rows: w.rows, graph: { ...w.graph, ...fluids } } };
  } catch (e) {
    return { ok: false, reason: `production look failed: ${(e as Error).message}` };
  } finally {
    await p.releaseAll().catch(() => {});
    // Close only a window that is seen open: the key toggles, so a blind press can open it.
    const seen = await p.self().then((s) => s.opened, () => 'none');
    if (seen !== 'none') {
      const c = await p.closeGui().catch(() => ({ ok: false }) as Result);
      if (!c.ok && (await p.self().then((s) => s.opened, () => 'none')) === 'production') await p.tap('production-statistics').catch(() => {});
    }
  }
}
