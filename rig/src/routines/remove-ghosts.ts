// remove_ghosts: takes ghosts off the map in an area, from wherever the body stands, so that robots do not bring part after part to a place that
// is given up. As a player does it: the map is opened there, the deconstruction planner is dragged over ghosts with nothing else between them, and
// a ghost that lies among standing things is right-clicked alone. What stands, trees, rocks, cliffs, items and other ghosts are kept out of every
// rectangle; a look afterwards proves that no cross came on anything, and one that did is taken off again. laser_strike clears its ghosts with
// the same hands (ghostHands). Plain code, no model; only mouse and keyboard, every read is of the open map.
import { query, CHARTED, type Box, type Pos } from '../senses.ts';
import { platformView, wait, type ViewResult } from './platform-view.ts';
import type { RobotBuildHands } from './robot-build.ts';
import { groupsClearOf, type Thing } from './strike-plan.ts';
import { cleanup, rest } from '../cancel.ts';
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
/** One stroke with the planner, the taking off of any cross it made and the look afterwards: this runs to its end also when the call is stopped. */
const UNDO_MS = 3000;
const PLANNER = 'deconstruction-planner';
/** The call that takes just these ghosts away, ready to copy: their kinds, and no more ground than they lie on. */
export const removeText = (of: Thing[]): string => {
  const xs = of.map((p) => p.x), ys = of.map((p) => p.y);
  return `remove_ghosts with x1 ${Math.floor(Math.min(...xs))}, y1 ${Math.floor(Math.min(...ys))}, x2 ${Math.ceil(Math.max(...xs))}, y2 ${Math.ceil(Math.max(...ys))}, names "${[...new Set(of.map((t) => t.name))].join(', ')}"`;
};

export type GhostHands = RobotBuildHands;
type Own = Pick<ReturnType<typeof platformView>, 'guard' | 'until' | 'pointOf' | 'screen'>;
/** keep: what no rectangle may touch. marked: how many things that stand have a cross they had not before. trees: those of keep that are trees without a
 *  cross; the crown of one may hide a ghost altogether. */
export type WipeNow = { mine: Thing[]; keep: Box[]; marked: number; trees?: Box[] };
type Part = Thing & { box?: Box };
/** Half a side of the smallest square drawn with the planner, in tiles. */
const DOT = 0.1;
const touches = (b: Box, p: Pos, by: number) => p.x + by > b.left_top.x && p.x - by < b.right_bottom.x && p.y + by > b.left_top.y && p.y - by < b.right_bottom.y;
/** Where on the ghost nothing else lies: its middle, else a point of a grid over it. */
export function freePoint(g: Part, keep: Box[]): Pos | undefined {
  const b = g.box, spots: Pos[] = [{ x: g.x, y: g.y }];
  if (b) for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) spots.push({ x: b.left_top.x + ((b.right_bottom.x - b.left_top.x) * i) / 8, y: b.left_top.y + ((b.right_bottom.y - b.left_top.y) * j) / 8 });
  return spots.find((p) => !keep.some((k) => touches(k, p, DOT + 0.05)));
}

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
   *  pointer. at: where on it to point. */
  const takeAway = async (t: Thing, shown: string, gone: () => Promise<boolean>, at: Pos = t): Promise<boolean> => {
    await guard();
    await h.moveMouse(await pointOf(at));
    if (!(await until(screen, (s) => s.selected === shown && !!s.at && dist(s.at, t) < 0.1, 800)).held) return false;
    await h.seq([{ op: 'mouse_button', button: MOUSE.right, down: true }]);
    const done = await until(gone, (g) => g, HOLD_MS).finally(() => h.seq([{ op: 'mouse_button', button: MOUSE.right, down: false }]));
    return done.held;
  };
  /** As until, for what runs in a cleanup: a stop does not end it. */
  const settle = async <T>(read: () => Promise<T>, ok: (v: T) => boolean, ms: number): Promise<boolean> => {
    for (const end = Date.now() + ms; ; await rest(60)) { const v = await read(); if (ok(v) || Date.now() > end) return ok(v); }
  };
  type Stroke = { a: Pos; b: Pos };
  const over = async (l: Pos[], by = 0.3): Promise<Stroke> => {
    const xs = l.map((q) => q.x), ys = l.map((q) => q.y);
    return { a: await pointOf({ x: Math.min(...xs) - by, y: Math.min(...ys) - by }), b: await pointOf({ x: Math.max(...xs) + by, y: Math.max(...ys) + by }) };
  };
  /** One drag; with Shift it takes crosses off. */
  const drag = ({ a, b }: Stroke, shift: boolean) => {
    const key = (down: boolean) => (shift ? [{ op: 'key' as const, key: 'Left Shift', down }, { op: 'wait' as const, ms: 50 }] : []);
    return [...key(true), { op: 'mouse_move' as const, x: a.x, y: a.y }, { op: 'wait' as const, ms: 60 }, { op: 'mouse_button' as const, button: MOUSE.left, down: true, plan: PLANNER }, { op: 'wait' as const, ms: 60 },
      { op: 'mouse_move' as const, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, { op: 'wait' as const, ms: 60 }, { op: 'mouse_move' as const, x: b.x, y: b.y }, { op: 'wait' as const, ms: 60 }, { op: 'mouse_button' as const, button: MOUSE.left, down: false }, { op: 'wait' as const, ms: 60 }, ...key(false)];
  };
  const withPlanner = async (work: () => Promise<void>): Promise<void> => {
    try {
      await h.seq([{ op: 'key', key: 'Left Option', down: true }, { op: 'wait', ms: 50 }, { op: 'key', key: 'D', down: true }, { op: 'wait', ms: 50 }, { op: 'key', key: 'D', down: false }, { op: 'key', key: 'Left Option', down: false }]);
      if (await settle(() => readHeld(h), (n) => n === PLANNER, 800)) await work();
    } finally { await cleanup(async () => { if ((await readHeld(h)) === PLANNER) await h.tap('clear-cursor'); }, 2000); }
  };
  /** Takes the crosses under these strokes off, the planner in the hand, until read() finds no more than `most`. */
  const uncross = async (l: Stroke[], read: () => Promise<{ marked: number }>, most = 0): Promise<number> => {
    let n = (await read()).marked;
    for (let i = 0; i < 3 && n > most; i++) {
      for (const s of l) await h.seq(drag(s, true));
      await settle(read, (r) => (n = r.marked) <= most, 600);
    }
    return n;
  };
  /** Takes crosses off again that an earlier call left at these places. */
  const takeOff = async (at: Pos[], read: () => Promise<{ marked: number }>): Promise<void> => {
    const l: Stroke[] = [];
    for (const p of at) l.push(await over([p], DOT));
    await withPlanner(async () => { await uncross(l, read); });
  };
  /** The ghosts of these parts: with the planner in as few drags as leave out what read().keep names, one that lies alone among it by right-click.
   *  Under the crown of a tree the pointer finds only the tree: there the planner draws a dot. Every stroke is followed in the same breath by the same one
   *  with Shift, so what was built there in that moment, or the tree, keeps no cross; nothing that stops the call comes between. stop: begin no further one. */
  const wipe = async (parts: Part[], read: () => Promise<WipeNow>, stop: () => boolean = () => false): Promise<void> => {
    const first = await read();
    if (!first.mine.length) return;
    const isMine = (n: WipeNow, q: Thing) => n.mine.some((m) => same(m, q));
    const groups = groupsClearOf(parts, first.keep).filter((g) => g.length > 1 && g.some((q) => isMine(first, q)));
    let others = 0; // crosses that do not come off: somebody else's, made in the meantime
    const undo = async (s: Stroke) => { others = Math.max(others, await uncross([s], read, others)); };
    const strike = async (of: Thing[], s: Stroke) => {
      await wait(0); // a stopped call begins none
      await cleanup(async () => {
        await h.seq([...drag(s, false), ...drag(s, true)]);
        await settle(read, (n) => !of.some((q) => isMine(n, q)), 600);
        await undo(s);
      }, UNDO_MS);
    };
    if (groups.length) await withPlanner(async () => { for (const g of groups) { await guard(); await strike(g, await over(g)); } });
    const now = await read(), part = (q: Thing): Part => parts.find((o) => same(o, q)) ?? q;
    for (const q of now.mine) { // no planner, one it left, or one among other things
      if (stop()) break;
      const at = part(q).box ? freePoint(part(q), now.keep) : q;
      if (!at) continue;
      const s = await over([q]);
      let went = false;
      try { went = await takeAway(q, 'entity-ghost', async () => !isMine(await read(), q), at); } finally {
        await cleanup(async () => {
          if (!went) await rest(200); // the press may still be on its way to the server
          if ((await read()).marked > others) await withPlanner(() => undo(s));
        }, UNDO_MS);
      }
    }
    // Those the pointer did not find: a dot where nothing else lies, or over a tree.
    const left = await read(), dots = left.mine.flatMap((q) => {
      const p = part(q), at = p.box && freePoint(p, left.keep), under = left.keep.filter((k) => touches(k, q, DOT + 0.05));
      return at ? [{ q, at }] : p.box && under.every((k) => left.trees?.includes(k)) ? [{ q, at: { x: q.x, y: q.y } }] : [];
    });
    if (dots.length && !stop()) await withPlanner(async () => {
      for (const { q, at } of dots) { if (stop()) break; await guard(); await strike([q], await over([at], DOT)); }
    });
  };
  // over, drag, withPlanner and settle: robot_remove draws with the same planner over things that stand
  return { takeAway, takeOff, wipe, over, drag, withPlanner, settle };
}

// ---------- the routine ----------

export type RemoveOptions = { x1: number; y1: number; x2: number; y2: number; /** Only ghosts of these; none given: all. */ names?: string[]; dryRun?: boolean;
  /** Why some of these stay, by the team's rules. */ spare?: (ghosts: Thing[]) => Promise<Map<Thing, string>> };
export type RemoveResult = ViewResult & { line?: string; /** By name. */ removed?: Record<string, number>; would_remove?: Record<string, number>; left?: string[]; stands?: Record<string, number>; check?: string; /** The ghosts taken away, for the caller. */ gone?: Thing[]; seconds?: number };

export type GhostSeen = Thing & { box: Box };
/** stands: what the planner could mark, other people's ghosts of tiles too. marked: what has a cross. */
export type GhostsSeen = { ghosts: GhostSeen[]; stands: (Thing & { box: Box; tree?: true })[]; marked: Thing[] };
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
      o.stands[#o.stands+1] = {name = e.name, x = p.x, y = p.y, box = both(e), tree = e.type == 'tree' or nil}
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

/** Crosses a call made and did not see gone again, by client, for the next call, which must not take them for old ones. keys: which; without them no look was
 *  possible and it is any in the box that is not among the old. */
type Doubt = { surface: string; box: Box; old: Set<string>; keys?: Set<string> };
const doubts = new WeakMap<object, Doubt[]>();
const within = (b: Box, p: Pos) => p.x >= b.left_top.x && p.x <= b.right_bottom.x && p.y >= b.left_top.y && p.y <= b.right_bottom.y;

const count = (l: { name: string }[]): Record<string, number> => { const o: Record<string, number> = {}; for (const t of l) o[t.name] = (o[t.name] ?? 0) + 1; return o; };
const said = (l: { name: string }[]): string => Object.entries(count(l)).map(([n, c]) => `${c} ${n}`).join(', ');
const places = (l: Thing[]) => `${l.slice(0, 5).map((t) => `${t.x}, ${t.y}`).join(' and ')}${l.length > 5 ? ` and ${l.length - 5} more` : ''}`;
const where = (t: Pos) => `${t.x}, ${t.y}`;
const key = (t: Thing) => `${t.name}@${t.x},${t.y}`;

export async function removeGhosts(h: GhostHands, o: RemoveOptions): Promise<RemoveResult> {
  const res: RemoveResult = { ok: false }, t0 = Date.now();
  const own = platformView(h, res, { alertTiles: BODY_TILES }), { refuse, guard } = own, hands = ghostHands(h, own);
  const area: Box = { left_top: { x: Math.min(o.x1, o.x2), y: Math.min(o.y1, o.y2) }, right_bottom: { x: Math.max(o.x1, o.x2), y: Math.max(o.y1, o.y2) } };
  const inside = (p: Pos) => within(area, p);
  const showMap = async (box: Box, near: boolean) => {
    const m = await h.looks.map(box, { refresh: true, keepOpen: true });
    if (!m.ok) refuse(`the map did not show the place (${m.reason}). Next: call again`);
    if (near && (await h.view()).render_mode !== 'chart_zoomed_in') refuse('the map does not show the place from near. Next: call again with a smaller area');
  };
  const why = new Map<string, Thing[]>(), leave = (reason: string, t: Thing) => { const l = why.get(reason); if (l) l.push(t); else why.set(reason, [t]); };
  const gone: Thing[] = [];
  let before = new Set<string>(), checked = 0, looked = false, unseen: Box | undefined, off = '', surface = '';
  const crossed = new Map<string, Thing>();
  /** What came of these ghosts, and whether anything has a cross now that had none. */
  const tally = async (box: Box, list: GhostSeen[], late: () => boolean) => {
    const now = await readGhostsIn(h, box);
    for (const g of list) {
      if (now.ghosts.some((q) => same(q, g))) leave(late() ? 'no time was left: call again' : 'not taken: something lies over it, or it was put back at once', g);
      else if (now.stands.some((q) => same(q, g))) leave('built in the meantime, it stands now', g);
      else gone.push({ name: g.name, x: g.x, y: g.y });
    }
    looked = true;
    checked += now.stands.length;
    const bad = now.marked.filter((m) => !before.has(key(m)));
    for (const m of bad) crossed.set(key(m), m);
    return bad;
  };
  const doubt = (d: Doubt) => { doubts.set(h.bridge, [...(doubts.get(h.bridge) ?? []), d].slice(-50)); return d; };
  const sure = (...l: Doubt[]) => { doubts.set(h.bridge, (doubts.get(h.bridge) ?? []).filter((d) => !l.includes(d))); };

  await own.run(async () => {
    const w = area.right_bottom.x - area.left_top.x, d = area.right_bottom.y - area.left_top.y;
    if (![w, d].every((n) => Number.isFinite(n) && n <= MOST_SIDE)) refuse(`the area is ${Math.round(w)} by ${Math.round(d)} tiles, at most ${MOST_SIDE} by ${MOST_SIDE} at once. Next: name the part with the ghosts`);
    await guard();
    const wide = { left_top: { x: area.left_top.x - 2, y: area.left_top.y - 2 }, right_bottom: { x: area.right_bottom.x + 2, y: area.right_bottom.y + 2 } };
    await showMap(wide, false);
    const first = await readGhostsIn(h, wide), all = first.ghosts.filter((g) => inside(g));
    surface = (await own.screen()).surface;
    const open = (doubts.get(h.bridge) ?? []).filter((d) => d.surface === surface);
    const ours = first.marked.filter((m) => open.some((d) => (d.keys ? d.keys.has(key(m)) : within(d.box, m) && !d.old.has(key(m)))));
    before = new Set(first.marked.filter((m) => !ours.includes(m)).map(key));
    if (o.dryRun) for (const m of ours) crossed.set(key(m), m);
    else if (ours.length) {
      const old = first.stands.filter((t) => before.has(key(t))).map((t) => t.box), spot = (m: Thing): Pos => freePoint(first.stands.find((t) => same(t, m)) ?? m, old) ?? m;
      const still = async () => { const n = await readGhostsIn(h, wide); return n.marked.filter((m) => ours.some((q) => same(q, m))); };
      for (const m of ours) {
        await showMap({ left_top: { x: m.x - 10, y: m.y - 10 }, right_bottom: { x: m.x + 10, y: m.y + 10 } }, true);
        await cleanup(() => hands.takeOff([spot(m)], async () => ({ marked: (await still()).filter((q) => same(q, m)).length })), UNDO_MS);
      }
      const left = await still(), went = ours.filter((m) => !left.some((q) => same(q, m)));
      sure(...open);
      if (left.length) doubt({ surface, box: wide, old: before, keys: new Set(left.map(key)) });
      for (const m of left) crossed.set(key(m), m);
      if (went.length) off = `the cross an earlier call left on ${said(went)} at ${places(went)} is off again`;
      looked = true;
      await showMap(wide, false);
    }
    if (!all.length) refuse('no ghosts in that area: they are gone or built already, or the place is another one');
    const others = o.names?.length ? all.filter((g) => !o.names!.includes(g.name)) : [], wanted = all.filter((g) => !others.includes(g));
    for (const g of others) leave('not among the names you gave', g);
    const spared = wanted.length ? await o.spare?.(wanted) : undefined, list = wanted.filter((g) => !spared?.has(g));
    for (const [g, reason] of spared ?? []) leave(reason, g);
    if (o.dryRun) {
      const stands = first.stands.filter(inside);
      res.would_remove = count(list);
      if (stands.length) res.stands = count(stands);
      res.line = list.length ? `${list.length} ghost${list.length === 1 ? '' : 's'} would go (${said(list)})${stands.length ? '; what stands there stays' : ''}` : 'none of the ghosts there would go, see left';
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
      const parts = cell.map((g) => ({ name: g.name, x: g.x, y: g.y, box: g.box }));
      const read = async (): Promise<WipeNow> => {
        const n = await readGhostsIn(h, box), mine = n.ghosts.filter((g) => parts.some((q) => same(q, g)));
        return { mine: mine.map(({ name, x, y }) => ({ name, x, y })), keep: [...n.ghosts.filter((g) => !mine.includes(g)), ...n.stands].map((t) => t.box), marked: n.marked.filter((m) => !before.has(key(m))).length,
          trees: n.stands.filter((t) => t.tree && !n.marked.some((m) => same(m, t))).map((t) => t.box) };
      };
      await guard();
      await showMap(box, true);
      const open = doubt({ surface, box, old: before }); // until a look has shown what came of it
      unseen = box;
      try { await hands.wipe(parts, read, late); } finally {
        await cleanup(async () => {
          const bad = await tally(box, cell, late).catch(() => undefined);
          if (!bad) return;
          unseen = undefined;
          sure(open);
          if (bad.length) doubt({ ...open, keys: new Set(bad.map(key)) });
        }, UNDO_MS);
      }
      if (unseen) refuse('the look after the last stroke failed');
    }
    res.ok = true;
  }, REMOVE_SECONDS);

  if (why.size) res.left = [...why].map(([reason, l]) => `${said(l)}, the first at ${where(l[0]!)}: ${reason}`);
  const bad = [...crossed.values()];
  if (looked && !(off && !gone.length && !why.size)) {
    res.gone = gone;
    res.removed = count(gone);
    res.line = `${gone.length} ghost${gone.length === 1 ? '' : 's'} removed${gone.length ? ` (${said(gone)})` : ''}`;
  }
  const check = [
    bad.length ? `${said(bad)} has a cross that was not there before, at ${places(bad)}` : '',
    unseen ? `not looked again round ${Math.round((unseen.left_top.x + unseen.right_bottom.x) / 2)}, ${Math.round((unseen.left_top.y + unseen.right_bottom.y) / 2)}: whether something there has a new cross is not known` : '',
    off || (looked && !bad.length && !unseen ? `looked again: none of the ${checked} other things there has a new cross` : ''),
  ].filter(Boolean).join('; ');
  if (check) res.check = check;
  if (bad.length || unseen) {
    res.ok = false;
    res.reason = `${res.reason ? `${res.reason}. Besides: ` : ''}${check}. Next: call again${o.dryRun ? ' with dry_run false' : ''}, it takes the cross off; when it stays, tell the others and a human, robots take the thing away`;
  } else if (looked) {
    if (res.ok && !gone.length) { res.ok = false; res.reason = 'no ghost was removed, see left. Next: call again'; }
    else if ([...why.keys()].some((k) => /call again|not taken/.test(k))) res.next ??= 'call again for what is left';
  }
  res.seconds = Math.round((Date.now() - t0) / 1000);
  return res;
}
