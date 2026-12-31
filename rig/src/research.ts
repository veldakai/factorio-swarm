// Research like a player: open the research screen (T), read what it shows, queue a technology
// (with the prerequisites it lacks) by searching for it and clicking Start research, move queue
// entries to the front by dragging them, and feed science packs to a lab. Acts only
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
import { lookProduction, type ProductionRow } from './production.ts';
import { MOUSE } from './keys.ts';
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
  /** The tree of a named goal, when one was asked for: what is still to research on the way to it, in a possible order, the goal last. */
  goal?: Goal;
};
export type ChainTech = { name: string; prerequisites: string[]; packs: Record<string, number>; units: number; /** Finished by this action, not by labs. */ trigger?: string; unlocks?: string[] };
export type Goal = { name: string; known: boolean; researched: boolean; chain: ChainTech[] };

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
-- what is not researched on the way to t (the tree the screen shows), prerequisites before what needs them, t last
local function chain(t)
  local out, seen = {}, {}
  local function walk(o)
    if seen[o.name] or o.researched then return end
    seen[o.name] = true
    local pres = {}
    for n in pairs(o.prerequisites) do pres[#pres+1] = n end
    table.sort(pres)
    for _, n in ipairs(pres) do walk(o.prerequisites[n]) end
    out[#out+1] = o
  end
  walk(t)
  return out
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
local goal
if A.goal then
  local t = f.technologies[A.goal]
  goal = {name = A.goal, known = t ~= nil, researched = t ~= nil and t.researched, chain = {}}
  for _, o in ipairs(t and chain(t) or {}) do
    local packs, pres, un = {}, {}, {}
    for _, i in ipairs(o.research_unit_ingredients) do packs[i.name] = i.amount end
    for n in pairs(o.prerequisites) do pres[#pres+1] = n end
    for _, fx in ipairs(o.prototype.effects) do un[#un+1] = fx.type == 'unlock-recipe' and fx.recipe or fx.type end
    goal.chain[#goal.chain+1] = {name = o.name, prerequisites = pres, packs = packs, units = o.research_unit_count, trigger = trigger(o), unlocks = un}
  end
end
return J{current = current(), queue = queue(), available = av, by_action = act, researched = done, goal = goal}`;

// One technology as the research screen would show it, plus the queue.
const TECH = PRE + WORDS_LUA + `
local t = f.technologies[A.name]
local q, cur = queue(), current()
if not t then return J{known = false, queue = q, current = cur} end
local way = {}
for _, o in ipairs(chain(t)) do
  local packs = {}
  for _, i in ipairs(o.research_unit_ingredients) do packs[#packs+1] = i.name end
  way[#way+1] = {name = o.name, trigger = trigger(o), enabled = o.enabled, packs = packs}
end
-- A technology with endless levels is listed once, with its levels on the icon: the screen's search does not find it by a number.
local typed = A.text
if t.prototype.max_level > t.prototype.level then typed = (typed:gsub(' %d+$', '')) end
local cands = 0
for n, o in pairs(f.technologies) do
  if o.enabled and not o.researched and not trigger(o) and words(n):find(typed, 1, true) then cands = cands + 1 end
end
return J{known = true, researched = t.researched, enabled = t.enabled, chain = way, trigger = trigger(t) or '\\0',
  queue = q, current = cur, candidates = cands, typed = typed}`;

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const nul = <T>(v: T | undefined): T | null => (v === undefined ? null : v);

/** The force's research as the screen shows it (read-only). */
export async function readView(p: Player, goal?: string): Promise<ResearchView> {
  const r = await query(p.bridge, VIEW, { player: p.name, ...(goal ? { goal } : {}) });
  const g = r.goal as Goal | undefined;
  const way = g && { ...g, chain: arr<ChainTech>(g.chain).map((t) => ({ ...t, prerequisites: arr<string>(t.prerequisites), packs: t.packs ?? {}, unlocks: arr<string>(t.unlocks) })) };
  const available = arr<Tech>(r.available).map((t) => ({ ...t, packs: t.packs ?? {}, unlocks: arr<string>(t.unlocks) }));
  return { current: nul(r.current), queue: arr<string>(r.queue), available, by_action: arr(r.by_action), researched: arr<string>(r.researched), ...(way ? { goal: way } : {}) };
}

const GLANCE = PRE + `return J{current = current(), queue = queue()}`;
/** The current research, its progress and the queue's names (read-only): the research box on screen and the technology screen. */
export type ResearchGlance = { current: ResearchView['current']; queue: string[] };
export async function researchGlance(p: Pick<Player, 'bridge' | 'name'>): Promise<ResearchGlance> {
  const r = await query(p.bridge, GLANCE, { player: p.name });
  return { current: nul(r.current), queue: arr<string>(r.queue) };
}

type TechState = { known: boolean; researched?: boolean; enabled?: boolean; /** Unresearched technologies on the way, in order, this one last. */ chain?: { name: string; trigger?: string; enabled: boolean; packs?: string[] }[]; trigger?: string; queue: string[]; current: ResearchView['current']; candidates?: number; /** What to type to find it: the name without its level number when its levels are endless. */ typed?: string };
export async function techState(p: Player, name: string, text = searchText(name)): Promise<TechState> {
  const r = await query(p.bridge, TECH, { player: p.name, name, text, shown: TECH_SHOWN_NAMES });
  return { ...r, queue: arr<string>(r.queue), chain: arr<NonNullable<TechState['chain']>[number]>(r.chain), current: nul(r.current), trigger: r.trigger === '\0' ? undefined : r.trigger };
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

/** Look at the research screen: open it with T, read what it shows, close it. With a goal, search and select it first, so that its tree is what is shown. */
export async function lookResearchScreen(p: Player, goal?: string): Promise<Result<{ view: ResearchView }>> {
  const o = await openScreen(p);
  if (!o.ok) return o;
  let searchAt: Pos | null = null;
  try {
    const scr = goal ? await onScreen(p) : null;
    if (scr) {
      searchAt = centre(scr.search);
      await p.click(searchAt); await sleep(250);
      await p.type((await techState(p, goal!)).typed ?? searchText(goal!)); await sleep(450);
      const found = (await onScreen(p))?.results[0];
      if (found) { await p.click(centre(found)); await sleep(300); }
    }
    return { ok: true, view: await readView(p, goal) };
  } finally {
    await closeScreen(p, searchAt);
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

/** Takes a queue entry out by name with its red cross. The queue is read again right before the click, so a shifted entry is not mistaken for it. */
async function crossOut(p: Player, ctx: Visit, name: string): Promise<{ gone: boolean; queue: string[] }> {
  let { queue } = await researchGlance(p);
  for (let attempt = 0; attempt < 3; attempt++) {
    const idx = queue.indexOf(name);
    if (idx < 0) return { gone: true, queue };
    const cell = ctx.widgets ? (await onScreen(p))?.queue[idx] : undefined;
    const cross = cell ? queueCrossOf(cell) : ctx.l ? queueCross(ctx.l, idx) : null;
    if (!cross) break;
    await p.moveMouse({ x: cross.x - 20, y: cross.y - 10 }); await sleep(200); // the cross shows on hover
    ({ queue } = await researchGlance(p));
    if (queue.indexOf(name) !== idx) continue; // moved meanwhile: aim again
    await p.click(cross);
    const r = await p.until(() => researchGlance(p), (x) => !x.queue.includes(name), 1500, 100);
    return { gone: r.held, queue: r.value.queue };
  }
  return { gone: false, queue };
}

/** One frame of the production window. */
export type PackLook = (frame: '10m' | '1h') => Promise<Result<{ rows: ProductionRow[] }>>;

/** The science packs among production rows that were made or used. */
export const packsIn = (rows: ProductionRow[]): string[] => rows.filter((x) => x.item.endsWith('-science-pack') && (x.produced > 0 || x.consumed > 0)).map((x) => x.item);

/**
 * The science packs that can be had, one rule for start_research and the research job: made or used in the last ten
 * minutes or the last hour (production window), or among `known` (seen in a lab, or made earlier in this game).
 * Ten minutes alone would stop research for good once the labs had been idle that long.
 */
export async function packsAvailable(look: PackLook, known: Iterable<string> = []): Promise<Result<{ packs: Set<string> }>> {
  const packs = new Set(known);
  for (const frame of ['10m', '1h'] as const) {
    const r = await look(frame);
    if (!r.ok) return r;
    for (const x of packsIn(r.rows)) packs.add(x);
  }
  return { ok: true, packs };
}

/** Stocked packs that count when the team stands on the planet with the labs, and when the asker is away from it: about 10 minutes of research. */
export const HELD_PACKS = 50;
export const AWAY_PACKS = 600;
/** What is known of the science packs on the planet with the labs (agent/src/run.ts). */
export type LabSupply = {
  /** The asker is on another surface. */ away: boolean;
  /** Packs in chests the team saw there and, on that planet, in its robot networks (the landing pad is in one). */ stock: Record<string, number>;
  /** Packs seen inside labs; labsSeen false: nobody has looked. */ inLabs: string[]; labsSeen: boolean;
  /** Chests that feed the labs and the science packs they ask for (away: hold), the first the one to name. */ askers: { name: string; x: number; y: number; asks: string[] }[];
};
/** What the look at the packs found. notes: said with a queued technology; stalled: packs no lab gets; short: why stock did not count. */
export type PacksSeen = { packs: Set<string>; notes?: Record<string, string>; stalled?: Record<string, string>; short?: Record<string, string>; /** Nothing was known without the stock: nothing is refused. */ unknown?: boolean };

/** Adds to the known packs those the labs' planet has in stock, and says of each needed one that no lab gets it. */
export function judgePacks(known: Set<string>, needs: Iterable<string>, s: LabSupply): Required<PacksSeen> {
  const out: Required<PacksSeen> = { packs: new Set(known), notes: {}, stalled: {}, short: {}, unknown: !known.size };
  for (const pack of needs) {
    const n = s.stock[pack] ?? 0;
    if (!out.packs.has(pack)) {
      if (n >= (s.away ? AWAY_PACKS : HELD_PACKS)) {
        out.packs.add(pack);
        if (s.away) out.notes[pack] = `you are away from the labs, so they cannot be seen from here: queued because the team saw ${n} ${pack} stocked by them`;
      } else if (n > 0) out.short[pack] = `the team saw only ${n} of it by the labs, ${s.away ? 'under 10 minutes of research' : `under ${HELD_PACKS}`}`;
    }
    if (!out.packs.has(pack) || s.inLabs.includes(pack)) continue;
    const asked = s.askers.some((c) => c.asks.includes(pack)), c = s.askers[0];
    const at = s.askers.slice(0, 3).map((c) => `${c.name} at ${c.x},${c.y}`).join(', ');
    const ask = asked ? '' : c
      ? `; no lab chest asks for it: request it in a chest that feeds the labs (${at}): chest_request {"name":"${c.name}","x":${c.x},"y":${c.y},"item":"${pack}","count":200,"radius":0}`
      : `; an agent by the labs requests it in a chest that feeds them (chest_request, item ${pack})`;
    // No lab looked at lately: the stock counted here does not show that the labs get it. A pack known without it is never held back.
    if (!s.labsSeen) { if (known.size && !known.has(pack)) out.stalled[pack] = `${pack} is stocked (${n}), but no lab was looked at lately, so nothing shows that the labs get it (open_entity on a lab shows it)${ask}`; }
    else if (!asked && (s.away || c)) out.stalled[pack] = `${pack} is there${n ? ` (${n} in stock)` : ''}, but no lab seen holds one${ask}`;
  }
  return out;
}

const windowLook = (p: Player): PackLook => async (frame) => {
  const r = await lookProduction(p, frame);
  return r.ok ? { ok: true, rows: r.view.rows } : r;
};

/** Queues one technology with the research screen open. */
async function queueOne(p: Player, name: string, text: string, ctx: Visit): Promise<Result<{ current: ResearchView['current']; queue: string[]; already?: true; attempts?: number; layout?: 'widget' | 'table' }>> {
  const { l } = ctx;
  let { widgets } = ctx;
  const s = await techState(p, name, text);
  if (!s.known) return { ok: false, reason: 'unknown technology', queue: s.queue };
  if (s.researched) return { ok: false, reason: 'already researched' };
  if (s.trigger) return { ok: false, reason: `researched by an action, not by labs: ${s.trigger}` };
  if (!s.enabled) return { ok: false, reason: 'technology is not available in this game' };
  const unmet = s.chain!.filter((c) => c.name !== name && !s.queue.includes(c.name));
  if (unmet.length) return { ok: false, reason: `prerequisites not researched: ${unmet.map((c) => c.name).join(', ')}` };
  if (s.queue.includes(name)) return { ok: true, current: s.current, queue: s.queue, already: true };
  if (s.queue.length >= QUEUE_MAX) return { ok: false, reason: `research queue is full (${QUEUE_MAX})`, queue: s.queue };
  const method = widgets ? 'widget' as const : 'table' as const; // decided once the screen was seen
  const scr0 = widgets ? await onScreen(p) : null;
  const search = scr0 ? centre(scr0.search) : l!.search;
  await p.click(search); ctx.searchAt = search; await sleep(250);
  const typed = s.typed ?? text;
  await p.type(typed); await sleep(450);
  const tries = Math.min(Math.max(s.candidates ?? 1, 1), 6); // unresearched technologies whose name contains this one: the first may be another
  for (let k = 0; k < tries; k++) {
    const scr = widgets ? await onScreen(p) : null;
    if (widgets && !scr?.results[k]) break; // the screen shows no further result
    await p.click(scr ? centre(scr.results[k]) : resultPoint(l!, k)); await sleep(300);
    const sel = widgets ? await onScreen(p) : null; // the start button moves with the selected technology's text
    if (widgets && !sel?.start && l) { ctx.fallback = 'start button not found on screen'; noteFallback('research', ctx.fallback!); }
    const start = sel?.start ? centre(sel.start) : l?.start;
    if (!start) return { ok: false, reason: 'start research button not found on screen' };
    const before = (await researchGlance(p)).queue; // right before the click: what a teammate added until now is not ours
    await p.click(start);
    const r = await p.until(() => techState(p, name, text), (x) => x.queue.includes(name), 1500, 100);
    if (r.held) return { ok: true, current: r.value.current, queue: r.value.queue, attempts: k + 1, layout: method };
    // Another technology may have been queued by mistake: take it out again with its cross. Only a new entry that the
    // search text lists can be what was clicked; anything else in the queue is somebody else's.
    for (const wrong of r.value.queue.filter((n) => !before.includes(n) && searchText(n).includes(typed))) {
      const out = await crossOut(p, ctx, wrong);
      if (!out.gone) return { ok: false, reason: `could not take ${wrong} out of the queue again`, queue: out.queue };
    }
  }
  return { ok: false, reason: 'technology was not queued (the search found no startable match)', queue: (await techState(p, name, text)).queue };
}

/** Centre of queue cell k with the measured table. */
export function queuePoint(l: ResearchLayout, k: number): Pos {
  const c = queueCross(l, k);
  return { x: c.x - 11.5, y: c.y - 25 };
}

/** Where queue cell k is on screen now. */
async function cellAt(p: Player, ctx: Visit, k: number): Promise<Pos | null> {
  if (!ctx.widgets) return ctx.l ? queuePoint(ctx.l, k) : null;
  const cell = (await onScreen(p))?.queue[k];
  return cell ? centre(cell) : null;
}

/** Drags queue cell `from` onto cell `to` (the drag a player does): the entry lands there and those between move back one. */
async function dragCell(p: Player, ctx: Visit, from: number, to: number): Promise<boolean> {
  const a = await cellAt(p, ctx, from), b = await cellAt(p, ctx, to);
  if (!a || !b) return false;
  await p.moveMouse(a); await sleep(200);
  try {
    await p.seq([{ op: 'mouse_button', button: MOUSE.left, down: true }]);
    await sleep(100);
    for (let k = 1; k <= 8; k++) { await p.moveMouse({ x: a.x + (b.x - a.x) * k / 8, y: a.y + (b.y - a.y) * k / 8 }); await sleep(30); }
    await sleep(120);
  } finally {
    await p.seq([{ op: 'mouse_button', button: MOUSE.left, down: false }]);
  }
  await sleep(200);
  return true;
}

export type Queued = {
  current: ResearchView['current']; queue: string[];
  /** Names this call added to the queue (also prerequisites it brought along), and those that stood in it already. */
  queued: string[]; already: string[];
  attempts?: number; layout?: 'widget' | 'table'; fallback?: string;
  /** Taken out: what `remove` named (and what needed it), and with first on a full queue the last entries, to make room. */ removed?: string[];
  /** The science packs of the named technologies and of what they still need. */ packs?: Record<string, string[]>;
  /** What to know or do about the packs of what was queued. */ notes?: string[];
};
/** first: to the front of the queue. after: with first, behind the last of these that is queued. behind: with first, this queued one stands right behind them, whatever packs it needs. */
export type Place = { first?: boolean; after?: string[]; behind?: string; /** With first: never taken out of a full queue, nor what they need. */ keep?: string[]; /** Taken out of the queue before anything is added (progress is kept by the game). */ remove?: string[] };

/**
 * Starts technologies, or adds them to the queue, in one visit to the screen: T, then for each one search
 * its name, click the result, click Start research. A technology's unresearched prerequisites that are not
 * queued yet are queued before it. What a name needs (its chain) is decided before the first click: of a chain
 * that does not fit, the first prerequisites that do are queued and the rest is named. Only with first are
 * queue entries that are not on the way taken out, from the end, to make room (`removed`). Everything is read with the screen open and verified by the force's
 * research queue containing it. A name fails with a reason when it is unknown, researched, researched by an
 * action (craft, build) instead of labs, or needs such a one, or when its chain does not fit whole; the
 * others are still queued. With first, the accepted technologies and what they need are then dragged to the
 * front of the queue (research progress is kept by the game).
 * The answer always says what is queued, also when the call was stopped part way. opts.search is what to
 * type for a single name that is not what the screen shows (default: the name with spaces for dashes).
 * A chain with a science pack that is not available (packsAvailable) is refused; the answer names the
 * technology and the pack.
 */
export async function startResearchAll(p: Player, names: string[], opts: Place & { search?: string; /** The look at which science packs are made (tests). */ made?: (p: Player, needs: string[]) => Promise<Result<PacksSeen>> } = {}): Promise<Result<Queued>> {
  if (!names.length && !opts.remove?.length) return { ok: false, reason: 'no technology named' };
  const { key, layout: l } = await layoutOf(p);
  const ctx: Visit = { l, widgets: (await readTree(p.bridge, p.window.pxPerPt)) !== null, searchAt: null }; // widgets: the bridge can list the screen's widgets
  if (!ctx.widgets) ctx.fallback = lastTreeError() || 'no gui op';
  if (!l && !ctx.widgets) return { ok: false, reason: `no research screen layout for ${key}` };
  if (ctx.fallback) noteFallback('research', ctx.fallback);
  // A technology whose science pack nobody makes would stand the labs still: looked up before anything is queued.
  const needs = new Set<string>(), onTheWay = new Set<string>(), packs: Record<string, string[]> = {};
  const chains = new Map<string, { name: string }[]>();
  for (const name of new Set(names)) for (const c of (await techState(p, name, opts.search ?? searchText(name))).chain ?? []) { chains.set(name, [...(chains.get(name) ?? []), c]); onTheWay.add(c.name); packs[c.name] = arr<string>(c.packs); for (const x of arr<string>(c.packs)) needs.add(x); }
  let made: Set<string> | undefined, found: PacksSeen | undefined;
  if (needs.size) {
    const seen: Result<PacksSeen> = await (opts.made ? opts.made(p, [...needs]) : packsAvailable(windowLook(p)));
    if (!seen.ok) return { ok: false, reason: `could not see which science packs are made: ${seen.reason}` };
    // none seen and none remembered (a new process, quiet labs): unknown, which refuses nothing
    if (seen.packs.size && !seen.unknown) made = seen.packs;
    found = seen;
  }
  const notes = new Set<string>(), still = new Set<string>(); // still: would stand the labs still, so never moved ahead of running research
  const stalls = (c: { name: string }) => (packs[c.name] ?? []).some((x) => found?.stalled?.[x]);
  const o = await openScreen(p);
  if (!o.ok) return o;
  const out: Queued = { current: null, queue: [], queued: [], already: [], packs };
  const kept = new Set<string>();
  const stays = (n: string) => onTheWay.has(n) || kept.has(n); // never taken out to make room
  const failed: string[] = [], notFit: string[] = [];
  const clearSearch = async () => { if (ctx.searchAt) { await p.click(ctx.searchAt); ctx.searchAt = null; await sleep(250); } }; // closing the box clears the filter
  try {
    // Every control is looked up on screen right before its click; the measured table only without the gui op.
    if (ctx.widgets && !(await onScreen(p))) { // the screen does not show what layout.ts looks for (a class renamed by an update): use the table
      if (!l) return { ok: false, reason: 'research screen not found on screen' };
      ctx.widgets = false; ctx.fallback = 'research screen not found on screen'; noteFallback('research', ctx.fallback);
    }
    // What each name needs, itself last; a name that cannot be queued is left out with its reason.
    const wanted: string[] = [];
    for (const name of new Set(opts.remove)) {
      const { queue } = await researchGlance(p);
      if (!queue.includes(name)) { failed.push(`${name} is not in the research queue`); continue; }
      const gone = await crossOut(p, ctx, name);
      if (gone.gone) (out.removed ??= []).push(...queue.filter((n) => !gone.queue.includes(n)));
      else failed.push(`could not take ${name} out of the queue`);
    }
    const { queue: standing } = await researchGlance(p);
    if (opts.first && standing.length) for (const n of new Set([...(opts.after ?? []), ...(opts.behind ? [opts.behind] : []), ...(opts.keep ?? [])])) {
      if (standing.includes(n)) for (const c of (await techState(p, n)).chain!) kept.add(c.name); // the game would take it out with what it needs
    }
    // Nothing that would stand still pushes running research aside: it goes to the end.
    const first = opts.first && !(standing.length && [...new Set(names)].every((n) => chains.get(n)?.some(stalls)));
    // With first, the entries that are not on the way make room, from the end of the queue.
    let room = QUEUE_MAX - (first ? standing.filter(stays) : standing).length;
    for (const name of new Set(names)) {
      const s = await techState(p, name, opts.search ?? searchText(name));
      const why = (r: string) => failed.push(names.length > 1 ? `${name}: ${r}` : r);
      if (!s.known) { why('unknown technology'); continue; }
      if (s.researched) { why('already researched'); continue; }
      if (s.trigger) { why(`researched by an action, not by labs: ${s.trigger}`); continue; }
      if (!s.enabled) { why('technology is not available in this game'); continue; }
      const blocked = s.chain!.filter((c) => c.name !== name && !s.queue.includes(c.name) && (c.trigger || !c.enabled));
      if (blocked.length) { why(`prerequisites not researched: ${blocked.map((c) => (c.trigger ? `${c.name} (researched by an action: ${c.trigger})` : `${c.name} (not available)`)).join(', ')}`); continue; }
      const needsUnmade = s.chain!.flatMap((c) => arr<string>(c.packs).filter((x) => made && !made.has(x)).map((x) => ({ at: c.name, pack: x })))[0];
      if (needsUnmade) { why(`not queued: ${needsUnmade.at} needs ${needsUnmade.pack}, ${found?.short?.[needsUnmade.pack] ? `and too little of it is at hand: ${found.short[needsUnmade.pack]} (none seen made or used in the last hour)` : 'which nobody makes (none seen made or used in the last hour, and too few in the chests and labs the team has seen)'}; an agent on the planet with the labs can try, or open a lab that holds it with open_entity and call again`); continue; }
      const from = s.chain!.findIndex(stalls);
      for (const c of from < 0 ? [] : s.chain!.slice(from)) if (!standing.includes(c.name)) still.add(c.name);
      for (const c of s.chain!) for (const x of packs[c.name] ?? []) for (const line of [found?.notes?.[x], found?.stalled?.[x]]) if (line) notes.add(line);
      const fresh = s.chain!.map((c) => c.name).filter((n) => !wanted.includes(n));
      const add = fresh.filter((n) => !standing.includes(n));
      const left = add.slice(Math.max(0, room)); // the chain is in order: what fits are its first steps
      notFit.push(...left.filter((n) => !notFit.includes(n)));
      room -= add.length - left.length;
      wanted.push(...fresh.filter((n) => !left.includes(n)));
      if (standing.includes(name)) out.already.push(name);
    }
    for (const name of wanted) {
      if ((await researchGlance(p)).queue.includes(name)) continue;
      await clearSearch();
      if (first && !still.has(name)) {
        const { queue } = await researchGlance(p);
        // The last one that is not on the way: nothing behind it needs it (the game would take that out too). Its progress is kept.
        const last = queue.length >= QUEUE_MAX ? queue.findLast((n) => !stays(n)) : undefined;
        if (last) {
          const gone = await crossOut(p, ctx, last);
          if (gone.gone) (out.removed ??= []).push(last);
        }
      }
      const r = await queueOne(p, name, (names.length === 1 && name === names[0] ? opts.search : undefined) ?? searchText(name), ctx);
      if (!r.ok) { failed.push(wanted.length > 1 ? `${name}: ${r.reason}` : r.reason); continue; }
      (r.already ? out.already : out.queued).push(name);
      out.attempts = r.attempts ?? out.attempts; out.layout = r.layout ?? out.layout;
    }
    if (notFit.length) failed.push(`research queue is full (${QUEUE_MAX}), did not fit: ${notFit.join(', ')}`);
    if (opts.first && standing.length && still.size) notes.add(`not moved ahead of the running research, for the labs may stand still on it: ${[...still].join(', ')}`);
    if (first) {
      await clearSearch();
      let at = 0;
      if (opts.after?.length) { const { queue } = await researchGlance(p); at = 1 + Math.max(-1, ...opts.after.map((n) => queue.indexOf(n))); }
      for (const name of [...wanted, ...(opts.behind && wanted.length ? [opts.behind] : [])].filter((n) => !standing.length || !still.has(n))) { // prerequisites come first in wanted, so the game allows each move
        const { queue } = await researchGlance(p);
        const i = queue.indexOf(name);
        if (i < at) continue; // not queued, or ahead already
        if (i !== at) {
          const moved = (await dragCell(p, ctx, i, at)) && (await p.until(() => researchGlance(p), (x) => x.queue[at] === name, 1500, 100)).held;
          if (!moved) { failed.push(`could not move ${name} to the front of the queue`); break; }
        }
        at++;
      }
    }
    if (notes.size) out.notes = [...notes];
    Object.assign(out, await researchGlance(p), ctx.fallback ? { fallback: ctx.fallback } : {});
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
