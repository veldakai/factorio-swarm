// Production like a player: open the production statistics window (P), pick a time frame, read what it
// shows for that frame (items made and used per minute), close it. The window has its own gui type, so the
// client can say whether it is open; its frame buttons cannot be read back, so the frame is clicked and trusted.
// Acts only through bridge input; the read is the force's flow statistics, exactly the numbers the window draws.
import { query, type Pos } from './senses.ts';
import { closeModals } from './research.ts';
import type { Player, Result } from './player.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The time frames of the window a player uses for rates: the last minute, ten minutes, hour. */
export type Frame = '1m' | '10m' | '1h';
export const FRAMES: Record<Frame, { minutes: number; index: string }> = {
  '1m': { minutes: 1, index: 'one_minute' },
  '10m': { minutes: 10, index: 'ten_minutes' },
  '1h': { minutes: 60, index: 'one_hour' },
};
export const FRAME_NAMES = Object.keys(FRAMES) as Frame[];

/** The shortest frame that covers a window of this many minutes (a longer frame only underestimates a rate that just started); null beyond an hour. */
export function frameFor(minutes: number): Frame | null {
  return FRAME_NAMES.find((f) => FRAMES[f].minutes >= minutes) ?? null;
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
  if (!l) return { ok: false, reason: `no production window layout for ${key}` };
  try {
    const o = await open(p);
    if (!o.ok) return o;
    await p.click(l.itemsTab); await sleep(200);
    await p.click(l.frames[frame]); await sleep(300);
    const w = await readWindow(p, frame);
    if (!w.open) return { ok: false, reason: 'production window closed before it was read' };
    return { ok: true, view: { frame, rows: w.rows } };
  } catch (e) {
    return { ok: false, reason: `production look failed: ${(e as Error).message}` };
  } finally {
    await p.releaseAll().catch(() => {});
    const c = await p.closeGui().catch(() => ({ ok: false }) as Result);
    if (!c.ok) await p.tap('production-statistics').catch(() => {}); // the key toggles it
  }
}
