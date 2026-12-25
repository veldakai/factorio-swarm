// remove_ghosts: takes ghosts off the map in an area, from wherever the body stands, so that robots do not bring part after part to a place that
// is given up. As a player does it: the map is opened there, the deconstruction planner is dragged over ghosts with nothing else between them, and
// a ghost that lies among standing things is right-clicked alone. What stands, trees, rocks, cliffs, items and other ghosts are kept out of every
// rectangle; a look afterwards proves that no cross came on anything, and one that did is taken off again. laser_strike clears its ghosts with
// the same hands (ghostHands). Plain code, no model; only mouse and keyboard, every read is of the open map.
import { query, CHARTED, type Box, type Pos } from '../senses.ts';
import { platformView, type ViewResult } from './platform-view.ts';
import type { RobotBuildHands } from './robot-build.ts';
import { groupsClearOf, type Thing } from './strike-plan.ts';
import { cleanup } from '../cancel.ts';
import { MOUSE } from '../keys.ts';

export const REMOVE_GHOSTS = { name: 'remove_ghosts', version: 1 } as const;
/** The longest side of the area, in tiles. */
export const MOST_SIDE = 200;
/** The part of the map worked on at once: every ghost in it is large enough to point at. */
const CELL_TILES = 44;
export const REMOVE_SECONDS = 110;
/** No new ghost is begun after this; the answer says to call again. */
const WORK_MS = 85_000;
/** An attack this near the body ends the call. */
const BODY_TILES = 25;
/** The game takes a thing away when the right button is held on it this long (measured 2.1.28: 150 ms is too short, 400 enough). */
const HOLD_MS = 1200;
const PLANNER = 'deconstruction-planner';

/** The call that takes the ghosts at these places away, ready to copy. */
export const removeText = (at: Pos[]): string => {
  const xs = at.map((p) => p.x), ys = at.map((p) => p.y);
  return `remove_ghosts with x1 ${Math.floor(Math.min(...xs)) - 1}, y1 ${Math.floor(Math.min(...ys)) - 1}, x2 ${Math.ceil(Math.max(...xs)) + 1}, y2 ${Math.ceil(Math.max(...ys)) + 1}`;
};

export type GhostHands = RobotBuildHands;
type Own = Pick<ReturnType<typeof platformView>, 'guard' | 'until' | 'pointOf' | 'screen'>;
/** keep: what no rectangle may touch. marked: how many things that stand have a cross they had not before. */
export type WipeNow = { mine: Thing[]; keep: Box[]; marked: number };

/** What the hand holds: the planner's name, or false. */
const HAND = `local c = game.get_player(A.player).cursor_stack
return helpers.table_to_json{name = c and c.valid_for_read and c.name or false}`;
export const readHeld = async (h: Pick<GhostHands, 'bridge' | 'name'>): Promise<string | false> => (await query(h.bridge, HAND, { player: h.name })).name;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const same = (a: Thing, b: Thing) => a.name === b.name && dist(a, b) < 0.1;

/** The hands that take ghosts away on the open map. */
export function ghostHands(h: GhostHands, own: Own) {
  const { guard, until, pointOf, screen } = own;
  /** Holds the right button on a thing or ghost until it is gone or crossed out, as a player clears it by hand. shown: what the game calls it under the
   *  pointer. aside: how far from its middle it is looked for when something else lies over that. */
  const takeAway = async (t: Thing, shown: string, gone: () => Promise<boolean>, aside = 0): Promise<boolean> => {
    let on = false;
    for (const [dx, dy] of aside ? [[0, 0], [-1, -1], [1, 1], [1, -1], [-1, 1]] as const : [[0, 0]] as const) {
      await guard();
      await h.moveMouse(await pointOf({ x: t.x + dx * aside, y: t.y + dy * aside }));
      on = (await until(screen, (s) => s.selected === shown && !!s.at && dist(s.at, t) < 0.1, dx ? 300 : 800)).held;
      if (on) break;
    }
    if (!on) return false;
    await h.seq([{ op: 'mouse_button', button: MOUSE.right, down: true }]);
    const done = await until(gone, (g) => g, HOLD_MS).finally(() => h.seq([{ op: 'mouse_button', button: MOUSE.right, down: false }]));
    return done.held;
  };
  const drag = async (l: Pos[], shift: boolean) => {
    const xs = l.map((q) => q.x), ys = l.map((q) => q.y), a = await pointOf({ x: Math.min(...xs) - 0.3, y: Math.min(...ys) - 0.3 }), b = await pointOf({ x: Math.max(...xs) + 0.3, y: Math.max(...ys) + 0.3 });
    const key = (down: boolean) => (shift ? [{ op: 'key' as const, key: 'Left Shift', down }, { op: 'wait' as const, ms: 50 }] : []);
    await h.seq([...key(true), { op: 'mouse_move', x: a.x, y: a.y }, { op: 'wait', ms: 60 }, { op: 'mouse_button', button: MOUSE.left, down: true }, { op: 'wait', ms: 60 },
      { op: 'mouse_move', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, { op: 'wait', ms: 60 }, { op: 'mouse_move', x: b.x, y: b.y }, { op: 'wait', ms: 60 }, { op: 'mouse_button', button: MOUSE.left, down: false }, { op: 'wait', ms: 60 }, ...key(false)]);
  };
  const withPlanner = async (work: () => Promise<void>): Promise<void> => {
    try {
      await h.seq([{ op: 'key', key: 'Left Option', down: true }, { op: 'wait', ms: 50 }, { op: 'key', key: 'D', down: true }, { op: 'wait', ms: 50 }, { op: 'key', key: 'D', down: false }, { op: 'key', key: 'Left Option', down: false }]);
      if ((await until(() => readHeld(h), (n) => n === PLANNER, 800)).held) await work();
    } finally { await cleanup(async () => { if ((await readHeld(h)) === PLANNER) await h.tap('clear-cursor'); }, 2000); }
  };
  /** The ghosts of these parts: with the planner in as few drags as leave out what read().keep names, one that lies alone among it by right-click.
   *  A cross on something that stands is taken off again by the same drag with Shift. stop: begin no further one. */
  const wipe = async (parts: (Thing & { half?: number })[], read: () => Promise<WipeNow>, stop: () => boolean = () => false): Promise<void> => {
    const first = await read();
    if (!first.mine.length) return;
    const isMine = (n: WipeNow, q: Thing) => n.mine.some((m) => same(m, q));
    const groups = groupsClearOf(parts, first.keep).filter((g) => g.length > 1 && g.some((q) => isMine(first, q)));
    const uncross = async (over: Pos[][]) => {
      for (let i = 0; i < 3 && (await read()).marked; i++) { for (const g of over) await drag(g, true); await until(read, (n) => !n.marked, 600); }
    };
    if (groups.length) await withPlanner(async () => {
      for (const g of groups) { await guard(); await drag(g, false); }
      await until(read, (n) => !groups.some((g) => g.some((q) => isMine(n, q))), 600);
      await uncross(groups);
    });
    const alone: Pos[][] = []; // no planner, one it left, or one among other things
    for (const g of (await read()).mine) {
      if (stop()) break;
      await takeAway(g, 'entity-ghost', async () => !isMine(await read(), g), parts.find((q) => same(q, g))?.half);
      alone.push([g]);
    }
    if (alone.length && (await read()).marked) await withPlanner(() => uncross(alone));
  };
  return { takeAway, wipe };
}

// ---------- the routine ----------

export type RemoveOptions = { x1: number; y1: number; x2: number; y2: number; /** Only ghosts of these; none given: all. */ names?: string[]; dryRun?: boolean;
  /** Why some of these stay, by the team's rules. */ spare?: (ghosts: Thing[]) => Promise<Map<Thing, string>> };
export type RemoveResult = ViewResult & { line?: string; /** By name. */ removed?: Record<string, number>; would_remove?: Record<string, number>; left?: string[]; stands?: Record<string, number>; check?: string; /** The ghosts taken away, for the caller. */ gone?: Thing[]; seconds?: number };

export type GhostSeen = Thing & { box: Box };
/** stands: what the planner could mark, other people's ghosts of tiles too. marked: what has a cross. */
export type GhostsSeen = { ghosts: GhostSeen[]; stands: (Thing & { box: Box })[]; marked: Thing[] };
// Of a box on the open map: the own ghosts, everything there that a deconstruction planner could mark, and what is marked already.
export const GHOSTS_IN = `local P = game.get_player(A.player)
${CHARTED}local surf, o = P.surface, {ghosts = {}, stands = {}, marked = {}}
local area = {{A.box.left_top.x, A.box.left_top.y}, {A.box.right_bottom.x, A.box.right_bottom.y}}
local function both(e)
  local a, b = e.selection_box, e.bounding_box
  return {left_top = {x = math.min(a.left_top.x, b.left_top.x), y = math.min(a.left_top.y, b.left_top.y)}, right_bottom = {x = math.max(a.right_bottom.x, b.right_bottom.x), y = math.max(a.right_bottom.y, b.right_bottom.y)}}
end
local always = {['item-entity'] = true, cliff = true, ['tile-ghost'] = true}
for _, e in ipairs(surf.find_entities_filtered{area = area, type = {'resource', 'character', 'corpse', 'unit', 'unit-spawner', 'turret', 'construction-robot', 'logistic-robot', 'combat-robot', 'fish', 'item-request-proxy', 'deconstructible-tile-proxy'}, invert = true}) do
  if (e.force == P.force or e.force.name == 'neutral') and shown(e) then
    local p = e.position
    if e.type == 'entity-ghost' then o.ghosts[#o.ghosts+1] = {name = e.ghost_name, x = p.x, y = p.y, box = both(e)}
    elseif always[e.type] or e.minable then
      o.stands[#o.stands+1] = {name = e.name, x = p.x, y = p.y, box = both(e)}
      if e.type ~= 'tile-ghost' and e.to_be_deconstructed() then o.marked[#o.marked+1] = {name = e.name, x = p.x, y = p.y} end
    end
  end
end
for _, e in ipairs(surf.find_entities_filtered{area = area, type = 'deconstructible-tile-proxy', force = P.force}) do o.marked[#o.marked+1] = {name = 'floor', x = e.position.x, y = e.position.y} end
return helpers.table_to_json(o)`;
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
export async function readGhostsIn(h: Pick<GhostHands, 'bridge' | 'name'>, box: Box): Promise<GhostsSeen> {
  const r = await query(h.bridge, GHOSTS_IN, { player: h.name, box });
  return { ghosts: arr(r.ghosts), stands: arr(r.stands), marked: arr(r.marked) };
}

const count = (l: { name: string }[]): Record<string, number> => { const o: Record<string, number> = {}; for (const t of l) o[t.name] = (o[t.name] ?? 0) + 1; return o; };
const said = (l: { name: string }[]): string => Object.entries(count(l)).map(([n, c]) => `${c} ${n}`).join(', ');
const where = (t: Pos) => `${t.x}, ${t.y}`;
const key = (t: Thing) => `${t.name}@${t.x},${t.y}`;

export async function removeGhosts(h: GhostHands, o: RemoveOptions): Promise<RemoveResult> {
  const res: RemoveResult = { ok: false }, t0 = Date.now();
  const own = platformView(h, res, { alertTiles: BODY_TILES }), { refuse, guard } = own, hands = ghostHands(h, own);
  const area: Box = { left_top: { x: Math.min(o.x1, o.x2), y: Math.min(o.y1, o.y2) }, right_bottom: { x: Math.max(o.x1, o.x2), y: Math.max(o.y1, o.y2) } };
  const inside = (p: Pos) => p.x >= area.left_top.x && p.x <= area.right_bottom.x && p.y >= area.left_top.y && p.y <= area.right_bottom.y;
  const showMap = async (box: Box, near: boolean) => {
    const m = await h.looks.map(box, { refresh: true, keepOpen: true });
    if (!m.ok) refuse(`the map did not show the place (${m.reason}). Next: call again`);
    if (near && (await h.view()).render_mode !== 'chart_zoomed_in') refuse('the map does not show the place from near. Next: call again with a smaller area');
  };
  const why = new Map<string, Thing[]>(), leave = (reason: string, t: Thing) => { const l = why.get(reason); if (l) l.push(t); else why.set(reason, [t]); };
  const gone: Thing[] = [];
  let before = new Set<string>(), checked = 0;
  const crossed = new Map<string, Thing>();
  /** What came of these ghosts, and whether anything has a cross now that had none. */
  const tally = async (box: Box, list: GhostSeen[], late: () => boolean) => {
    const now = await readGhostsIn(h, box);
    for (const g of list) {
      if (now.ghosts.some((q) => same(q, g))) leave(late() ? 'no time was left: call again' : 'not taken: something lies over it, or it was put back at once', g);
      else if (now.stands.some((q) => same(q, g))) leave('built in the meantime, it stands now', g);
      else gone.push({ name: g.name, x: g.x, y: g.y });
    }
    checked += now.stands.length;
    for (const m of now.marked) if (!before.has(key(m))) crossed.set(key(m), m);
  };

  await own.run(async () => {
    const w = area.right_bottom.x - area.left_top.x, d = area.right_bottom.y - area.left_top.y;
    if (![w, d].every((n) => Number.isFinite(n) && n <= MOST_SIDE)) refuse(`the area is ${Math.round(w)} by ${Math.round(d)} tiles, at most ${MOST_SIDE} by ${MOST_SIDE} at once. Next: name the part with the ghosts`);
    await guard();
    const wide = { left_top: { x: area.left_top.x - 2, y: area.left_top.y - 2 }, right_bottom: { x: area.right_bottom.x + 2, y: area.right_bottom.y + 2 } };
    await showMap(wide, false);
    const first = await readGhostsIn(h, wide), all = first.ghosts.filter((g) => inside(g));
    before = new Set(first.marked.map(key));
    if (!all.length) refuse('no ghosts in that area: they are gone or built already, or the place is another one');
    const others = o.names?.length ? all.filter((g) => !o.names!.includes(g.name)) : [], wanted = all.filter((g) => !others.includes(g));
    for (const g of others) leave('not among the names you gave', g);
    const spared = wanted.length ? await o.spare?.(wanted) : undefined, list = wanted.filter((g) => !spared?.has(g));
    for (const [g, reason] of spared ?? []) leave(reason, g);
    if (o.dryRun) {
      const stands = first.stands.filter(inside);
      res.would_remove = count(list);
      if (stands.length) res.stands = count(stands);
      res.line = list.length ? `${list.length} ghosts would go (${said(list)})${stands.length ? '; what stands there stays' : ''}` : 'none of the ghosts there would go, see left';
      if (list.length) res.next = 'call again with dry_run false';
      res.ok = true;
      return;
    }
    if (!list.length) refuse('none of the ghosts there may go, see left');
    // part by part, each as large as the map shows from near
    const cells = new Map<string, GhostSeen[]>();
    for (const g of list) { const k = `${Math.floor((g.x - area.left_top.x) / CELL_TILES)},${Math.floor((g.y - area.left_top.y) / CELL_TILES)}`; cells.set(k, [...(cells.get(k) ?? []), g]); }
    const late = () => Date.now() - t0 > WORK_MS;
    for (const cell of cells.values()) {
      if (late()) { for (const g of cell) leave('no time was left: call again', g); continue; }
      const box: Box = { left_top: { x: Math.min(...cell.map((g) => g.box.left_top.x)) - 2, y: Math.min(...cell.map((g) => g.box.left_top.y)) - 2 }, right_bottom: { x: Math.max(...cell.map((g) => g.box.right_bottom.x)) + 2, y: Math.max(...cell.map((g) => g.box.right_bottom.y)) + 2 } };
      const parts = cell.map((g) => ({ name: g.name, x: g.x, y: g.y, half: (g.box.right_bottom.x - g.box.left_top.x) / 4 }));
      const read = async (): Promise<WipeNow> => {
        const n = await readGhostsIn(h, box), mine = n.ghosts.filter((g) => parts.some((q) => same(q, g)));
        return { mine: mine.map(({ name, x, y }) => ({ name, x, y })), keep: [...n.ghosts.filter((g) => !mine.includes(g)), ...n.stands].map((t) => t.box), marked: n.marked.filter((m) => !before.has(key(m))).length };
      };
      await guard();
      await showMap(box, true);
      try { await hands.wipe(parts, read, late); } finally { await cleanup(() => tally(box, cell, late), 3000); }
    }
    res.ok = true;
  }, REMOVE_SECONDS);

  if (why.size) res.left = [...why].map(([reason, l]) => `${said(l)}, the first at ${where(l[0]!)}: ${reason}`);
  if (!o.dryRun && (gone.length || checked)) {
    res.gone = gone;
    res.removed = count(gone);
    res.line = `${gone.length} ghosts removed${gone.length ? ` (${said(gone)})` : ''}`;
    const bad = [...crossed.values()];
    res.check = bad.length ? `${said(bad)} has a cross that was not there before, the first at ${where(bad[0]!)}` : `looked again: none of the ${checked} other things there has a new cross`;
    if (bad.length) { res.ok = false; res.reason ??= `${res.check}. Next: tell the others and a human, robots take it away`; }
    else if (res.ok && !gone.length) { res.ok = false; res.reason = 'no ghost was removed, see left. Next: call again'; }
    else if ([...why.keys()].some((k) => /call again|not taken/.test(k))) res.next ??= 'call again for what is left';
  }
  res.seconds = Math.round((Date.now() - t0) / 1000);
  return res;
}
