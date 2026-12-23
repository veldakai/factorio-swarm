// Research like a player: open the research screen (T), read what it shows, queue a technology
// by searching for it and clicking Start research, and feed science packs to a lab. Acts only
// through bridge input; every effect is verified by a read-only query of the force's research
// queue or the lab's inventory.
//
// The research screen has no entry in opened_gui_type, so it cannot be read back. Its open state
// is therefore never assumed beyond one call: every function here opens it, works, and closes it
// again before returning, also on failure.
import { query, type Pos } from './senses.ts';
import { totals } from './machines.ts';
import { readTree, researchScreen, centre, queueCrossOf, coveringWindows, noteFallback, lastTreeError, type ResearchScreen } from './layout.ts';
import type { Player, Result } from './player.ts';
import { TECH_SHOWN_NAMES, WORDS_LUA } from './shown-names.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A technology the labs can research now (what the research screen shows in yellow). */
export type Tech = { name: string; units: number; seconds: number; packs: Record<string, number>; progress: number; /** Recipes it unlocks, else the kind of bonus. */ unlocks?: string[] };
/** What the research screen shows: the queue (first is current), what can be started, what completes by a game action. */
export type ResearchView = {
  current: { name: string; progress: number } | null;
  queue: string[];
  available: Tech[];
  by_action: { name: string; trigger: string }[]; // researched by doing something (craft an item, build ...), not by labs
  researched: string[]; // the finished technologies the screen lists (visible ones only)
};

/**
 * Where the research screen's controls sit, in window points, measured on screenshots at half
 * scale (Factorio 2.1.25). Keyed by window size and GUI scale. The fallback for a bridge without
 * the `gui` op: with it, the controls are found on screen (layout.ts). The list of technologies is a grid
 * of cells; with a search the first result is the first cell. Queue cells are in one row.
 */
export type ResearchLayout = {
  search: Pos; // the magnifier above the list: opens the search box, and closes it again (which clears the filter)
  firstResult: Pos; // centre of the first cell of the list
  cell: { w: number; h: number; cols: number };
  start: Pos; // "Start research" (reads "Enqueue research" when the queue is not empty)
  queueRemove: Pos; // the red cross on the first queue cell, shown on hover (the sixth other cell's is at x = 321)
  queuePitch: number;
  queueGap: number; // from the first cell's cross to the second cell's
};
export const RESEARCH_LAYOUTS: Record<string, ResearchLayout> = {
  '1280x720@1.25': {
    search: { x: 327, y: 288 }, firstResult: { x: 32, y: 327 }, cell: { w: 45, h: 62.5, cols: 7 },
    start: { x: 298, y: 264 }, queueRemove: { x: 44, y: 86 }, queuePitch: 45, queueGap: 52,
  },
};

/** Centre of result cell k (0-based) of the technology list. */
export function resultPoint(l: ResearchLayout, k: number): Pos {
  return { x: l.firstResult.x + l.cell.w * (k % l.cell.cols), y: l.firstResult.y + l.cell.h * Math.floor(k / l.cell.cols) };
}

/** What a player types to find a technology: the name the screen shows ("portable solar panel" for solar-panel-equipment), not the internal one. */
export const searchText = (name: string) => TECH_SHOWN_NAMES[name] ?? name.replace(/-/g, ' ');

const PRE = `local P = game.get_player(A.player)
local f = P.force
local J = helpers.table_to_json
local function nm(v) if type(v) == 'table' then return v.name end return v end
local function ready(t)
  if not t.enabled or t.researched then return false end
  for _, pr in pairs(t.prerequisites) do if not pr.researched then return false end end
  return true
end
local function trigger(t)
  local tr = t.prototype.research_trigger
  if not tr then return nil end
  local function g(k) local ok, v = pcall(function() return tr[k] end) if ok then return nm(v) end end
  local c = g('count')
  return tr.type .. (g('item') and (' ' .. g('item')) or '') .. (g('entity') and (' ' .. g('entity')) or '') .. (c and (' x' .. c) or '')
end
local function queue() local q = {} for _, t in ipairs(f.research_queue) do q[#q+1] = t.name end return q end
local function current() local c = f.current_research return c and {name = c.name, progress = f.research_progress} or nil end
`;

const VIEW = PRE + `
local av, act = {}, {}
for n, t in pairs(f.technologies) do
  if ready(t) then
    local tg = trigger(t)
    if tg then act[#act+1] = {name = n, trigger = tg}
    else
      local packs = {}
      for _, i in ipairs(t.research_unit_ingredients) do packs[i.name] = i.amount end
      local ok, pr = pcall(function() return f.get_saved_technology_progress(n) end)
      local un = {}
      for _, fx in ipairs(t.prototype.effects) do un[#un+1] = fx.type == 'unlock-recipe' and fx.recipe or fx.type end
      av[#av+1] = {name = n, unlocks = un, units = t.research_unit_count, seconds = t.research_unit_energy / 60, packs = packs, progress = ok and pr or 0}
    end
  end
end
table.sort(av, function(a, b) return a.name < b.name end)
table.sort(act, function(a, b) return a.name < b.name end)
local done = {}
for n, t in pairs(f.technologies) do
  if t.researched and t.enabled and not t.prototype.hidden then done[#done+1] = n end
end
table.sort(done)
return J{current = current(), queue = queue(), available = av, by_action = act, researched = done}`;

// One technology as the research screen would show it, plus the queue.
const TECH = PRE + WORDS_LUA + `
local t = f.technologies[A.name]
local q, cur = queue(), current()
if not t then return J{known = false, queue = q, current = cur} end
local missing = {}
for n, pr in pairs(t.prerequisites) do if not pr.researched then missing[#missing+1] = n end end
table.sort(missing)
local cands = 0
for n, o in pairs(f.technologies) do
  if ready(o) and not trigger(o) and words(n):find(A.text, 1, true) then cands = cands + 1 end
end
return J{known = true, researched = t.researched, enabled = t.enabled, missing = missing, trigger = trigger(t) or '\\0',
  queue = q, current = cur, candidates = cands}`;

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const nul = <T>(v: T | undefined): T | null => (v === undefined ? null : v);

/** The force's research as the screen shows it (read-only). */
export async function readView(p: Player): Promise<ResearchView> {
  const r = await query(p.bridge, VIEW, { player: p.name });
  const available = arr<Tech>(r.available).map((t) => ({ ...t, packs: t.packs ?? {}, unlocks: arr<string>(t.unlocks) }));
  return { current: nul(r.current), queue: arr<string>(r.queue), available, by_action: arr(r.by_action), researched: arr<string>(r.researched) };
}

const GLANCE = PRE + `return J{current = current(), queue = queue()}`;
/** The current research, its progress and the queue's names (read-only): the research box on screen and the technology screen. */
export type ResearchGlance = { current: ResearchView['current']; queue: string[] };
export async function researchGlance(p: Pick<Player, 'bridge' | 'name'>): Promise<ResearchGlance> {
  const r = await query(p.bridge, GLANCE, { player: p.name });
  return { current: nul(r.current), queue: arr<string>(r.queue) };
}

type TechState = { known: boolean; researched?: boolean; enabled?: boolean; missing?: string[]; trigger?: string; queue: string[]; current: ResearchView['current']; candidates?: number };
export async function techState(p: Player, name: string, text = searchText(name)): Promise<TechState> {
  const r = await query(p.bridge, TECH, { player: p.name, name, text, shown: TECH_SHOWN_NAMES });
  return { ...r, queue: arr<string>(r.queue), missing: arr<string>(r.missing), current: nul(r.current), trigger: r.trigger === '\0' ? undefined : r.trigger };
}

async function layoutOf(p: Player): Promise<{ key: string; layout: ResearchLayout | null }> {
  const key = `${p.window.w}x${p.window.h}@${(await p.self()).scale}`;
  return { key, layout: RESEARCH_LAYOUTS[key] ?? null };
}

/**
 * Moves the mouse to a point where nothing is selected. A later click-to-open that starts with the
 * cursor over another entity can land on the old selection (a stale hover for one frame).
 */
export async function parkMouse(p: Player): Promise<void> {
  const { w, h } = p.window;
  for (const [fx, fy] of [[0.5, 0.08], [0.2, 0.15], [0.8, 0.2], [0.1, 0.5], [0.9, 0.7], [0.3, 0.95]]) {
    await p.moveMouse({ x: w * fx, y: h * fy });
    await sleep(80);
    if ((await p.self()).selected === null) return;
  }
}

/**
 * Is a window that covers the world open (the research screen, the game menu)? Neither has a gui_type, but
 * while one is open the game selects nothing under the mouse: hover an entity on screen and see. A player does
 * the same by glancing at the hover panel. 'unknown' when there is nothing on screen to hover.
 */
export async function modalOpen(p: Player): Promise<'open' | 'closed' | 'unknown'> {
  // With the gui op the open windows are seen directly (research screen, recipe picker, game menu); hovering is the fallback.
  const t = await readTree(p.bridge, p.window.pxPerPt);
  if (t) return coveringWindows(t).length ? 'open' : 'closed';
  noteFallback('modal', lastTreeError() || 'no gui op');
  const v = await p.view();
  if (v.render_mode !== 'game') return 'unknown';
  const { w, h } = p.window;
  const spots = (await p.nearby(14))
    .filter((e) => e.type !== 'character')
    .map((e) => e.position)
    .filter((q) => { const s = p.toScreen(q, v); return s.x > w * 0.1 && s.x < w * 0.8 && s.y > h * 0.12 && s.y < h * 0.8; })
    .slice(0, 3);
  if (!spots.length) return 'unknown';
  // A client that has just joined or been moved takes about a second before it selects anything: keep trying until the deadline.
  const deadline = Date.now() + 1800;
  do {
    for (const q of spots) {
      for (const dy of [0, -0.6]) { // a tree's selection box sits above its position
        await p.moveMouse(p.toScreen({ x: q.x, y: q.y + dy }, v));
        await sleep(250); // selection updates on the next frame
        if ((await p.self()).selected !== null) return 'closed';
      }
    }
  } while (Date.now() < deadline);
  return 'open';
}

/** Presses Escape until no covering window is open (each press closes one; with none open it would open the game menu, so it is only pressed when one is seen). */
export async function closeModals(p: Player): Promise<'closed' | 'open' | 'unknown'> {
  let st = await modalOpen(p);
  for (let i = 0; i < 3 && st === 'open'; i++) {
    await p.tap('toggle-menu');
    await sleep(450);
    st = await modalOpen(p);
  }
  return st;
}

/**
 * Opens the research screen with T from a clean state (game view, empty hand, no window), and proves it open:
 * with it open the game selects nothing under the mouse. T that did not open it (a chat box had the key) is
 * answered by Escape, then tried once more.
 */
async function openScreen(p: Player): Promise<Result> {
  if ((await p.self()).render_mode !== 'game') return { ok: false, reason: 'map view is open: close it first' };
  const c = await p.clearCursor();
  if (!c.ok) return c;
  const g = await p.closeGui();
  if (!g.ok) return g;
  const st = await closeModals(p); // a research screen or game menu left open is closed first
  if (st === 'unknown') return { ok: false, reason: 'nothing on screen to tell whether a window is open: stand near an entity or a tree' };
  if (st === 'open') return { ok: false, reason: 'a window covering the game would not close' };
  for (let attempt = 0; attempt < 2; attempt++) {
    await p.tap('open-technology-gui');
    await sleep(900);
    if ((await modalOpen(p)) === 'open') return { ok: true };
    await p.tap('toggle-menu'); // closes a chat box that swallowed T; with nothing to close it opens the game menu
    await sleep(400);
    await closeModals(p);
  }
  return { ok: false, reason: 'research screen did not open' };
}

/** Closes the research screen (search box first, with its magnifier at searchAt) and proves no covering window is left. */
async function closeScreen(p: Player, searchAt: Pos | null): Promise<void> {
  try {
    if (searchAt) { await p.click(searchAt); await sleep(250); }
    await closeModals(p);
    await parkMouse(p);
  } finally {
    await p.releaseAll().catch(() => {});
  }
}

/** Look at the research screen: open it with T, read what it shows, close it. */
export async function lookResearchScreen(p: Player): Promise<Result<{ view: ResearchView }>> {
  const o = await openScreen(p);
  if (!o.ok) return o;
  try {
    return { ok: true, view: await readView(p) };
  } finally {
    await closeScreen(p, null);
  }
}

/** The research queue holds at most this many technologies. */
export const QUEUE_MAX = 7;

/** The research screen as it is on screen now, or null when the bridge cannot list widgets or the screen is not open. */
async function onScreen(p: Player): Promise<ResearchScreen | null> {
  const t = await readTree(p.bridge, p.window.pxPerPt);
  return t && researchScreen(t);
}

/** Cross that removes queue cell k (0 = the current research, drawn apart from the six others), shown on hover. */
export function queueCross(l: ResearchLayout, k: number): Pos {
  return { x: k === 0 ? l.queueRemove.x : l.queueRemove.x + l.queueGap + l.queuePitch * (k - 1), y: l.queueRemove.y };
}

/** What one visit to the screen shares between the technologies it queues. */
type Visit = { l: ResearchLayout | null; widgets: boolean; fallback?: string; /** Set while the search box is open. */ searchAt: Pos | null };

/** Queues one technology with the research screen open. */
async function queueOne(p: Player, name: string, text: string, ctx: Visit): Promise<Result<{ current: ResearchView['current']; queue: string[]; already?: true; attempts?: number; layout?: 'widget' | 'table' }>> {
  const { l } = ctx;
  let { widgets } = ctx;
  const s = await techState(p, name, text);
  if (!s.known) return { ok: false, reason: 'unknown technology', queue: s.queue };
  if (s.researched) return { ok: false, reason: 'already researched' };
  if (s.trigger) return { ok: false, reason: `researched by an action, not by labs: ${s.trigger}` };
  if (!s.enabled) return { ok: false, reason: 'technology is not available in this game' };
  if (s.missing!.length) return { ok: false, reason: `prerequisites not researched: ${s.missing!.join(', ')}` };
  if (s.queue.includes(name)) return { ok: true, current: s.current, queue: s.queue, already: true };
  if (s.queue.length >= QUEUE_MAX) return { ok: false, reason: `research queue is full (${QUEUE_MAX})`, queue: s.queue };
  const method = widgets ? 'widget' as const : 'table' as const; // decided once the screen was seen
  const scr0 = widgets ? await onScreen(p) : null;
  const search = scr0 ? centre(scr0.search) : l!.search;
  await p.click(search); ctx.searchAt = search; await sleep(250);
  await p.type(text); await sleep(450);
  const tries = Math.min(Math.max(s.candidates ?? 1, 1), 4); // available technologies whose name contains this one: the first may be another
  for (let k = 0; k < tries; k++) {
    const scr = widgets ? await onScreen(p) : null;
    if (widgets && !scr?.results[k]) break; // the screen shows no further result
    await p.click(scr ? centre(scr.results[k]) : resultPoint(l!, k)); await sleep(300);
    const sel = widgets ? await onScreen(p) : null; // the start button moves with the selected technology's text
    if (widgets && !sel?.start && l) { ctx.fallback = 'start button not found on screen'; noteFallback('research', ctx.fallback!); }
    const start = sel?.start ? centre(sel.start) : l?.start;
    if (!start) return { ok: false, reason: 'start research button not found on screen' };
    await p.click(start);
    const r = await p.until(() => techState(p, name, text), (x) => x.queue.includes(name), 1500, 100);
    if (r.held) return { ok: true, current: r.value.current, queue: r.value.queue, attempts: k + 1, layout: method };
    // Another technology may have been queued by mistake: take it out again with its cross, and check it by name.
    for (const wrong of r.value.queue.filter((n) => !s.queue.includes(n))) {
      const idx = r.value.queue.indexOf(wrong);
      const cell = widgets ? (await onScreen(p))?.queue[idx] : undefined;
      const cross = cell ? queueCrossOf(cell) : l ? queueCross(l, idx) : null;
      if (!cross) return { ok: false, reason: `could not find the queue cell of ${wrong} to take it out again`, queue: r.value.queue };
      await p.moveMouse({ x: cross.x - 20, y: cross.y - 10 }); await sleep(200); // the cross shows on hover
      await p.click(cross);
      const gone = await p.until(() => techState(p, name, text), (x) => !x.queue.includes(wrong), 1500, 100);
      if (!gone.held) return { ok: false, reason: `could not take ${wrong} out of the queue again`, queue: gone.value.queue };
    }
  }
  return { ok: false, reason: 'technology was not queued (the search found no startable match)', queue: (await techState(p, name, text)).queue };
}

export type Queued = {
  current: ResearchView['current']; queue: string[];
  /** Names this call added to the queue, and those that stood in it already. */
  queued: string[]; already: string[];
  attempts?: number; layout?: 'widget' | 'table'; fallback?: string;
};

/**
 * Starts technologies, or adds them to the end of the queue, in one visit to the screen: T, then for each
 * one search its name, click the result, click Start research. Everything is read with the screen open and
 * verified by the force's research queue containing it. A name fails with a reason when it is unknown,
 * researched, researched by an action (craft, build) instead of labs, when its prerequisites are not
 * researched, and when the queue is full; the others are still queued. The answer always says what is
 * queued, also when the call was stopped part way. opts.search is what to type for a single name
 * that is not what the screen shows (default: the name with spaces for dashes).
 */
export async function startResearchAll(p: Player, names: string[], opts: { search?: string } = {}): Promise<Result<Queued>> {
  if (!names.length) return { ok: false, reason: 'no technology named' };
  const { key, layout: l } = await layoutOf(p);
  const ctx: Visit = { l, widgets: (await readTree(p.bridge, p.window.pxPerPt)) !== null, searchAt: null }; // widgets: the bridge can list the screen's widgets
  if (!ctx.widgets) ctx.fallback = lastTreeError() || 'no gui op';
  if (!l && !ctx.widgets) return { ok: false, reason: `no research screen layout for ${key}` };
  if (ctx.fallback) noteFallback('research', ctx.fallback);
  const o = await openScreen(p);
  if (!o.ok) return o;
  const out: Queued = { current: null, queue: [], queued: [], already: [] };
  const failed: string[] = [];
  try {
    // Every control is looked up on screen right before its click; the measured table only without the gui op.
    if (ctx.widgets && !(await onScreen(p))) { // the screen does not show what layout.ts looks for (a class renamed by an update): use the table
      if (!l) return { ok: false, reason: 'research screen not found on screen' };
      ctx.widgets = false; ctx.fallback = 'research screen not found on screen'; noteFallback('research', ctx.fallback);
    }
    for (const name of [...new Set(names)]) {
      if (ctx.searchAt) { await p.click(ctx.searchAt); ctx.searchAt = null; await sleep(250); } // closing the box clears the filter
      const r = await queueOne(p, name, opts.search ?? searchText(name), ctx);
      if (!r.ok) { failed.push(names.length > 1 ? `${name}: ${r.reason}` : r.reason); continue; }
      (r.already ? out.already : out.queued).push(name);
      out.current = r.current; out.queue = r.queue;
      out.attempts = r.attempts ?? out.attempts; out.layout = r.layout ?? out.layout;
    }
    const g = await researchGlance(p);
    Object.assign(out, g, ctx.fallback ? { fallback: ctx.fallback } : {});
    return failed.length ? { ok: false, reason: failed.join('; '), ...out } : { ok: true, ...out };
  } catch (e) {
    const g = await researchGlance(p).catch(() => undefined);
    const why = e instanceof Error ? e.message : String(e);
    return { ok: false, ...out, ...g, reason: `${g ? `queued by then: ${g.queue.join(', ') || 'nothing'}` : 'the queue could not be read'} (${why})` };
  } finally {
    await closeScreen(p, ctx.searchAt).catch(() => {}); // a stopped call: its input is refused, and the stop cleans up
  }
}

/** startResearchAll for one technology. already: it stood in the queue before the call. */
export async function startResearch(p: Player, name: string, opts: { search?: string } = {}): Promise<Result<{ current: ResearchView['current']; queue: string[]; already?: true; attempts?: number; layout?: 'widget' | 'table'; fallback?: string }>> {
  const r = await startResearchAll(p, [name], opts);
  if (!r.ok) return r;
  const { queued: _, already, ...rest } = r;
  return { ...rest, ...(already.length ? { already: true as const } : {}) };
}

/** What a lab reports: its status and the packs inside. */
export type LabState = { status: string; packs: Record<string, number> };

/**
 * Puts science packs from the inventory into a lab in reach (Ctrl+click fast transfer, as
 * insertInto does) and reads the lab's window: status and packs inside. Verified by the lab's
 * contents having grown.
 */
export async function feedLab(p: Player, lab: { name: string; position: Pos }, pack: string, count?: number): Promise<Result<{ moved: number; lab: LabState }>> {
  if ((await closeModals(p)) === 'open') return { ok: false, reason: 'a window covering the game would not close' };
  const before = await p.openEntity(lab);
  if (!before.ok) return before;
  if (before.opened.type !== 'lab') { await p.closeGui(); return { ok: false, reason: `${lab.name} is not a lab` }; }
  const had = totals(before.opened.inventories.input)[pack] ?? 0;
  await p.closeGui();
  const r = await p.insertInto(lab, pack, count);
  if (!r.ok) return r;
  const after = await p.openEntity(lab);
  if (!after.ok) return after;
  try {
    const packs = totals(after.opened.inventories.input);
    if ((packs[pack] ?? 0) <= had) return { ok: false, reason: 'the lab did not take the packs', moved: r.moved };
    return { ok: true, moved: r.moved, lab: { status: after.opened.status, packs } };
  } finally {
    await p.closeGui().catch(() => {});
    await parkMouse(p).catch(() => {});
  }
}
