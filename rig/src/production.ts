// Production like a player: open the production statistics window (P), click the time frame, read, close it.
// What is read, exactly: the force's flow statistics (items made and used per minute) for the REQUESTED frame, which
// are the numbers the window draws once that frame is selected. With the bridge's gui op the frame button is found on
// screen and the look is only taken once that button shows pressed in (what the player sees selected); without the op the
// measured layout is clicked and the frame cannot be checked. Open state is read by gui type production. Acts only
// through bridge input; the Lua is read-only.
import { query, type Pos } from './senses.ts';
import { closeModals } from './research.ts';
import { readTree, productionWindow, centre, noteFallback, lastTreeError } from './layout.ts';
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
/** What the Items tab shows for a frame: only items with some flow in it. */
export type ProductionView = { frame: Frame; rows: ProductionRow[] };

/** Where the window's controls sit, in window points, measured on a half-scale screenshot (Factorio 2.1.25). Keyed by window size and GUI scale. */
export type ProductionLayout = { itemsTab: Pos; frames: Record<Frame, Pos> };
export const PRODUCTION_LAYOUTS: Record<string, ProductionLayout> = {
  '1280x720@1.25': { itemsTab: { x: 314, y: 82 }, frames: { '1m': { x: 400, y: 52 }, '10m': { x: 479, y: 52 }, '1h': { x: 558, y: 52 } } },
};

// Read-only: nothing when the window is not open.
const READ = `local P = game.get_player(A.player)
if P.opened_gui_type ~= defines.gui_type.production then return helpers.table_to_json{open = false} end
local st = P.force.get_item_production_statistics(P.surface)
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
return helpers.table_to_json{open = true, rows = rows}`;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The Items tab of the open window for a frame (read-only; `open: false` when the window is not open). */
export async function readWindow(p: Player, frame: Frame): Promise<{ open: boolean; rows: ProductionRow[] }> {
  const r = await query(p.bridge, READ, { player: p.name, index: FRAMES[frame].index });
  const rows: ProductionRow[] = Array.isArray(r.rows) ? r.rows.map((x: ProductionRow) => ({ item: x.item, produced: r2(x.produced), consumed: r2(x.consumed) })) : [];
  return { open: r.open === true, rows };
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
  if (o !== 'none' && o !== 'production') { // the character screen or a machine window: close it, as a player would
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
 * does not open or there is no layout for this window size. The window is closed on every exit path and no key is left held.
 */
export async function lookProduction(p: Player, frame: Frame): Promise<Result<{ view: ProductionView }>> {
  if (!FRAMES[frame]) return { ok: false, reason: `unknown time frame ${frame} (${FRAME_NAMES.join(', ')})` };
  const key = `${p.window.w}x${p.window.h}@${(await p.self()).scale}`;
  const l = PRODUCTION_LAYOUTS[key];
  const widgets = (await readTree(p.bridge, p.window.pxPerPt)) !== null;
  if (!l && !widgets) return { ok: false, reason: `no production window layout for ${key}` };
  try {
    const o = await open(p);
    if (!o.ok) return o;
    const seen = async () => { const t = await readTree(p.bridge, p.window.pxPerPt); return t && productionWindow(t); };
    const win = widgets ? await seen() : null;
    if (win && win.tabs.length && win.frames.length > FRAMES[frame].button) {
      await p.click(centre(win.tabs[0])); await sleep(200); // Items
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        await p.click(centre(win.frames[FRAMES[frame].button].rect));
        const r = await p.until(seen, (w) => !!w?.frames[FRAMES[frame].button]?.toggled, 1000, 100);
        ok = r.held;
      }
      if (!ok) return { ok: false, reason: `the ${frame} button did not show selected` };
    } else {
      if (!l) return { ok: false, reason: 'production window controls not found on screen' };
      noteFallback('production', widgets ? 'production window controls not found on screen' : lastTreeError() || 'no gui op');
      await p.click(l.itemsTab); await sleep(200);
      await p.click(l.frames[frame]); await sleep(300);
    }
    const w = await readWindow(p, frame);
    if (!w.open) return { ok: false, reason: 'production window closed before it was read' };
    return { ok: true, view: { frame, rows: w.rows } };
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
