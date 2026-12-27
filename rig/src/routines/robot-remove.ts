// robot_remove: has construction robots take down, or turn, things of the team that stand, from wherever the body is. As a player does it:
// the map is opened at the place and the deconstruction planner is dragged so that only the named things get a cross; a turn is tried with R
// on the map first and, when the game does not turn it there, the thing is taken down and drawn anew (robot_build). The planner is put away
// and the map closed however the call ends. Plain code, no model; only mouse and keyboard, every read is of the open map.
import { query, CHARTED, type Box, type Pos } from '../senses.ts';
import { protos, type Proto } from '../build.ts';
import { INFO as RECIPE_INFO } from '../recipes.ts';
import { SHOWN_NAMES, shownName } from '../shown-names.ts';
import { readLocked } from './platform-look.ts';
import { itemOf } from '../robots.ts';
import { platformView, wait, type ViewResult } from './platform-view.ts';
import { ghostHand, face, DIRECTIONS } from './ghost-hand.ts';
import { ghostHands, readGhostsIn, freePoint, type GhostHands } from './remove-ghosts.ts';
import { readReach, robotBuild, type Reach, type RobotEntry } from './robot-build.ts';
import { groupsClearOf, type Thing } from './strike-plan.ts';
import { cleanup } from '../cancel.ts';
import type { Spot } from '../robots.ts';

export const ROBOT_REMOVE = { name: 'robot_remove', version: 1 } as const;
export const MOST_ENTRIES = 40;
/** How long a call looks on while the robots work; the same call again goes on. */
export const WATCH_SECONDS = 60;
/** Marking and turning, then the watching, then one robot_build for what is turned by drawing anew. */
export const ROBOT_REMOVE_SECONDS = 300;
const BODY_TILES = 25;
/** The part of the map worked on at once, as for remove_ghosts. */
const CELL_TILES = 44;
/** A thing told about (a chest with content) goes when the same call comes again within this time. */
const ASK_AGAIN_MS = 2 * 60_000;
/** A finished entry is remembered this long: the same call again reports it as done. */
export const DONE_MS = 10 * 60_000;
const DOT = 0.1;
const UNDO_MS = 3000;

/** direction: the game's direction to have; recipe: of an assembling machine. Either one makes it a turn: it stays, or is built again. */
export type RemoveEntry = { name: string; x: number; y: number; direction?: keyof typeof DIRECTIONS; recipe?: string };
/** The team's say before a thing is marked: a refusal in words, or what to run around the marking. */
export type May = { reason?: string; before?: () => Promise<void>; after?: () => Promise<void>; /** Instead of after, when it was turned where it stands. */ turned?: () => Promise<void> };
export type RobotRemoveOptions = {
  entities: RemoveEntry[]; reason?: string; dryRun?: boolean;
  may?: (e: { name: string; position: Pos }) => Promise<May>;
  /** As robot_build's. */ drawing?: (ghosts: Spot[]) => Promise<void>;
  /** For tests. */ watchSeconds?: number; build?: typeof robotBuild;
};
export type RobotRemoveResult = ViewResult & {
  line?: string; counts?: { gone: number; marked: number; turned: number; refused: number };
  gone?: string[]; marked?: string[]; /** Turns still owed: taken down or marked, not drawn anew yet. */ redraw?: string[]; turned?: string[]; refused?: string[]; problems?: string[]; rebuilt?: unknown;
  /** The things robots took down, for the caller. */ removed?: Thing[];
};

export type Info = { name: string; x: number; y: number; ours: boolean; ghost: boolean; type: string; dir: number; recipe?: string; items: number; marked: boolean; /** What it holds that a drawing anew would not have. */ kept?: string[] };
// With the map open on the place: what stands or is a ghost under each point, whose it is, how it faces, its recipe, what lies in a chest,
// whether it has a cross already, and what it holds that a new ghost would lose. Reads only.
export const INFO = `local P = game.get_player(A.player)
${CHARTED}local out = {}
for i, c in ipairs(A.list) do
  out[i] = false
  for _, e in ipairs(P.surface.find_entities_filtered{position = {c.x, c.y}}) do
    local ghost = e.type == 'entity-ghost'
    if (ghost and e.ghost_name or e.name) == c.name and shown(e) then
      local t = ghost and e.ghost_type or e.type
      local items = 0
      if not ghost and (t == 'container' or t == 'logistic-container') then items = e.get_inventory(defines.inventory.chest).get_item_count() end
      local r = t == 'assembling-machine' and e.get_recipe() or nil
      local kept = {}
      if not ghost then
        local m = e.get_module_inventory()
        if m and not m.is_empty() then kept[#kept+1] = 'modules' end
        for k = 1, e.filter_slot_count do
          if e.get_filter(k) then kept[#kept+1] = 'a filter' break end
        end
        if t == 'splitter' and (e.splitter_filter or e.splitter_input_priority ~= 'none' or e.splitter_output_priority ~= 'none') then kept[#kept+1] = 'a filter or priority' end
        if t == 'assembling-machine' and e.mirroring then kept[#kept+1] = 'a mirrored layout' end
        if e.quality.name ~= 'normal' then kept[#kept+1] = e.quality.name .. ' quality' end
        if t == 'logistic-container' then
          local s = e.get_logistic_sections()
          for _, x in ipairs(s and s.sections or {}) do
            if x.filters_count > 0 then kept[#kept+1] = 'chest requests' break end
          end
        end
        for _, id in ipairs{'circuit_red', 'circuit_green', 'combinator_input_red', 'combinator_input_green', 'combinator_output_red', 'combinator_output_green'} do
          local w = e.get_wire_connector(defines.wire_connector_id[id], false)
          if w and w.connection_count > 0 then kept[#kept+1] = 'circuit wires' break end
        end
      end
      out[i] = {name = c.name, x = e.position.x, y = e.position.y, ours = e.force == P.force, ghost = ghost, type = t, dir = e.direction,
        recipe = r and r.name or nil, items = items, marked = not ghost and e.to_be_deconstructed(), kept = #kept > 0 and kept or nil}
    end
  end
end
return helpers.table_to_json(out)`;
export async function readInfo(h: Pick<GhostHands, 'bridge' | 'name'>, list: Pick<RemoveEntry, 'name' | 'x' | 'y'>[]): Promise<(Info | undefined)[]> {
  const r = await query(h.bridge, INFO, { player: h.name, list: list.map(({ name, x, y }) => ({ name, x, y })) });
  return list.map((_, i) => (Array.isArray(r) ? (r[i] as Info | false) : false) || undefined);
}

/** Kinds that go only when the reason names them: the word the reason has to hold. */
export function namedKind(type: string, name: string): string | undefined {
  if (type.endsWith('turret')) return 'turret';
  if (type === 'wall' || type === 'gate') return 'wall';
  if (type === 'roboport') return 'roboport';
  if (type === 'rocket-silo') return 'silo';
  if (type === 'cargo-landing-pad') return 'landing pad';
  if (type === 'reactor' || type === 'fusion-reactor') return 'reactor';
  if (type === 'electric-pole') return name === 'substation' ? 'substation' : 'pole';
  return undefined;
}

/** Whether robots can work at this place; the words when not. */
export function noRobots(p: Pos, r: Pick<Reach, 'ports' | 'nets'>): string | undefined {
  const over = r.ports.filter((q) => q.on && q.net !== undefined && Math.abs(q.x - p.x) <= q.half && Math.abs(q.y - p.y) <= q.half);
  if (!over.length) return 'it lies outside the building area of every robot network';
  return over.some((q) => r.nets.some((n) => n.id === q.net && n.all > 0)) ? undefined : 'the robot network there has no construction robots';
}

/** What an earlier call marked or means to draw anew, per client. Lost on a restart. */
type Pending = { at: Thing; turn?: RobotEntry; /** The planner or somebody's cross is on it. */ sent?: boolean; /** When it was finished. */ done?: number };
const pending = new WeakMap<object, Map<string, Pending>>();
const told = new WeakMap<object, Map<string, number>>();
const bookOf = <T>(map: WeakMap<object, Map<string, T>>, k: object): Map<string, T> => map.get(k) ?? map.set(k, new Map<string, T>()).get(k)!;

const spot = (t: { name: string; x: number; y: number }) => `${t.name} at ${t.x}, ${t.y}`;
const keyOf = (t: { name: string; x: number; y: number }) => `${t.name}@${t.x},${t.y}`;
const same = (a: Thing, b: Thing) => a.name === b.name && Math.hypot(a.x - b.x, a.y - b.y) < 0.1;

type Want = { entry: RemoveEntry; at: Info; key: string; may?: May; said?: boolean };

/** Why a turn cannot be had at all, asked before anything is touched: the direction and the recipe, as robot_build would ask. */
async function badTurn(h: GhostHands, e: RemoveEntry, at: Info, proto: Proto | undefined): Promise<string | undefined> {
  if (e.direction && DIRECTIONS[e.direction] !== at.dir && !proto?.supportsDirection) return 'it cannot be turned: leave the direction out';
  if (!e.recipe || e.recipe === at.recipe) return undefined;
  if (at.type !== 'assembling-machine') return 'only an assembling machine has a recipe to change';
  const r = await query(h.bridge, RECIPE_INFO, { player: h.name, entity: at.name, recipe: e.recipe, text: shownName(e.recipe), shown: SHOWN_NAMES });
  if (!r.known) return `there is no recipe ${e.recipe}`;
  if (!r.enabled) return `the recipe ${e.recipe} is not researched yet`;
  return r.can ? undefined : `it cannot make ${e.recipe}`;
}

/** Why it must not be taken down to be drawn anew: robot_build would refuse it, or the new one would have less than this one. */
async function noRedraw(h: GhostHands, at: Info, turn: RobotEntry, proto: Proto | undefined): Promise<string | undefined> {
  if (/underground|pipe-to-ground|loader|rail/.test(at.type)) return 'its kind (underground, loader or rail) is not drawn anew';
  if (!proto?.item) return 'it cannot be built';
  if (at.kept?.length) return `it has ${at.kept.join(', ')}, which a new ghost would not have`;
  const quarter = (DIRECTIONS[turn.direction as keyof typeof DIRECTIONS] ?? at.dir) % 8 !== at.dir % 8;
  if (quarter && proto.tileWidth !== proto.tileHeight) return 'it is not square: turned it would not fit the same spot';
  const locked = await readLocked(h, [proto.item, ...(turn.recipe ? [turn.recipe] : [])]);
  return locked.length ? `${locked[0]} is not researched yet` : undefined;
}

export async function robotRemove(h: GhostHands, o: RobotRemoveOptions): Promise<RobotRemoveResult> {
  const res: RobotRemoveResult = { ok: false };
  const own = platformView(h, res, { alertTiles: BODY_TILES }), { refuse, guard } = own, hands = ghostHands(h, own);
  const book = bookOf(pending, h.bridge), asked = bookOf(told, h.bridge);
  const gone: string[] = [], marked: string[] = [], turned: string[] = [], refused: string[] = [], removed: Thing[] = [];
  const redraw: RobotEntry[] = [];
  // the entries of this call that are in the book, and those seen to be gone: what every way out has to name
  const mine = new Set<string>(), taken = new Set<string>();
  const say = async (w: Want) => { if (!w.said) { w.said = true; await w.may?.before?.(); } };
  const finish = (k: string) => { const p = book.get(k); if (p) p.done = Date.now(); };
  for (const [k, p] of book) if (p.done !== undefined && Date.now() - p.done > DONE_MS) book.delete(k);
  let kinds: Record<string, Proto> = {};

  const showMap = async (of: Thing[]) => {
    const xs = of.map((t) => t.x), ys = of.map((t) => t.y);
    const m = await h.looks.map({ left_top: { x: Math.min(...xs) - 10, y: Math.min(...ys) - 10 }, right_bottom: { x: Math.max(...xs) + 10, y: Math.max(...ys) + 10 } }, { refresh: true, keepOpen: true });
    if (!m.ok) refuse(`the map did not show the place (${m.reason}). Next: call again`);
    if ((await h.view()).render_mode !== 'chart_zoomed_in') refuse('the map does not show the place from near. Next: name fewer things that lie nearer together');
  };
  const cellsOf = <T extends { x: number; y: number }>(l: T[]): T[][] => {
    const m = new Map<string, T[]>();
    for (const t of l) { const k = `${Math.floor(t.x / CELL_TILES)},${Math.floor(t.y / CELL_TILES)}`; m.set(k, [...(m.get(k) ?? []), t]); }
    return [...m.values()];
  };
  const around = (l: Thing[]): Box => ({ left_top: { x: Math.min(...l.map((t) => t.x)) - 8, y: Math.min(...l.map((t) => t.y)) - 8 }, right_bottom: { x: Math.max(...l.map((t) => t.x)) + 8, y: Math.max(...l.map((t) => t.y)) + 8 } });

  /** The planner over these things and nothing else: in groups where nothing lies between them, else a dot on each. */
  const mark = async (cell: Want[]) => {
    const things = cell.map((w) => w.at), box = around(things);
    const first = await readGhostsIn(h, box);
    const before = new Set(first.marked.map(keyOf));
    const mine = first.stands.filter((t) => things.some((q) => same(q, t)));
    const others = [...first.stands.filter((t) => !mine.includes(t)), ...first.ghosts].map((t) => t.box);
    const groups = groupsClearOf(mine, others).filter((g) => g.length > 1);
    const strokes: { of: Thing[]; points: Pos[]; by: number }[] = groups.map((g) => ({ of: g, points: g, by: 0.3 }));
    for (const t of mine) {
      if (groups.some((g) => g.some((q) => same(q, t)))) continue;
      const p = freePoint(t, others);
      if (p) strokes.push({ of: [t], points: [p], by: DOT }); else refused.push(`${spot(t)}: no point of it is free of its neighbours, the planner would mark them too`);
    }
    for (const t of things.filter((q) => !mine.some((m) => same(m, q)))) refused.push(`${spot(t)}: the planner cannot mark it`);
    if (!strokes.length) return;
    let drew = false;
    await hands.withPlanner(async () => {
      drew = true;
      for (const s of strokes) {
        await guard();
        const of = cell.filter((w) => s.of.some((t) => same(t, w.at)));
        for (const w of of) await say(w);
        // noted before the stroke: what the robots take in a call that is stopped then is still known to the next one
        for (const w of of) book.set(w.key, { at: w.at, ...(turnOf(w) ? { turn: turnOf(w) } : {}) });
        const line = await hands.over(s.points, s.by);
        await wait(0); // a stopped call begins none
        // the stroke, the look and the taking off of a wrong cross run to their end also when the call is stopped
        await cleanup(async () => {
          await h.seq(hands.drag(line, false));
          for (const w of of) { const p = book.get(w.key); if (p) p.sent = true; }
          let now = await readGhostsIn(h, box);
          await hands.settle(async () => (now = await readGhostsIn(h, box)), (n) => s.of.every((t) => n.marked.some((m) => same(m, t))), 600);
          const wrong = now.marked.filter((m) => !before.has(keyOf(m)) && !things.some((t) => same(t, m)));
          if (!wrong.length) return;
          for (const w of of) book.delete(w.key);
          await h.seq(hands.drag(line, true));
          await hands.settle(() => readGhostsIn(h, box), (n) => wrong.every((t) => !n.marked.some((m) => same(m, t))), 600);
          const left = (await readGhostsIn(h, box)).marked;
          const stuck = wrong.filter((t) => left.some((m) => same(m, t)));
          refused.push(`${of.map((w) => spot(w.at)).join('; ')}: ${wrong[0]!.name} came under the drag; ${stuck.length ? `ITS CROSS IS STILL ON at ${stuck[0]!.x}, ${stuck[0]!.y}: take it off` : 'the crosses are off again'}`);
        }, UNDO_MS);
        // a cross, or no longer standing: the robots can be done before this look, and the team is told all the same
        const then = await readGhostsIn(h, box);
        for (const w of of) if (then.marked.some((m) => same(m, w.at)) || !then.stands.some((t) => same(t, w.at))) await w.may?.after?.();
      }
    });
    if (!drew) refuse('the deconstruction planner did not come into the hand. Next: close_gui, then call again');
  };
  const turnOf = (w: Want): RobotEntry | undefined => {
    const { direction, recipe } = w.entry;
    if (!direction && !recipe) return undefined;
    const dir = direction ?? (face(w.at.dir) as keyof typeof DIRECTIONS), make = recipe ?? w.at.recipe;
    return { name: w.at.name, x: w.at.x, y: w.at.y, direction: dir, ...(make ? { recipe: make } : {}) };
  };

  /** R on the map, and the recipe in its window; false: the game did not do it there. */
  const turnThere = async (w: Want): Promise<boolean> => {
    const t = turnOf(w)!, part = { name: w.at.name, x: w.at.x, y: w.at.y, dir: DIRECTIONS[t.direction as keyof typeof DIRECTIONS], rotates: !!w.entry.direction, ...(t.recipe ? { recipe: t.recipe } : {}) };
    const thingAt = async () => (await readInfo(h, [part]))[0];
    const hand = ghostHand<typeof part>(h as unknown as Parameters<typeof ghostHand>[0], own, thingAt);
    if (await hand.setFacing(part)) return false;
    if (w.entry.recipe && w.entry.recipe !== w.at.recipe && await hand.setRecipe(part)) return false;    await w.may?.turned?.();
    return true;
  };

  let wanted: Want[] = [], stop: string[] = [];
  await own.run(async () => {
    if (!o.entities.length || o.entities.length > MOST_ENTRIES) refuse(`name 1 to ${MOST_ENTRIES} things`);
    if (o.entities.some((e) => !Number.isFinite(e.x) || !Number.isFinite(e.y))) refuse('every entry needs a finite x and y');
    await guard();
    const turning = o.entities.filter((e) => e.direction || e.recipe).map((e) => e.name);
    if (turning.length) kinds = await protos(h.bridge, [...new Set(turning)]);
    const info: (Info | undefined)[] = [];
    let reach: Reach | undefined;
    const ports: Reach['ports'] = [], nets: Reach['nets'] = [];
    for (const cell of cellsOf(o.entities.map((e, i) => ({ ...e, i })))) {
      await showMap(cell);
      const got = await readInfo(h, cell);
      cell.forEach((e, k) => { info[e.i] = got[k]; });
      const parts = got.flatMap((t) => (t && !t.ghost ? [{ name: t.name, x: t.x, y: t.y, item: itemOf(t.name), box: { left_top: { x: t.x - 0.5, y: t.y - 0.5 }, right_bottom: { x: t.x + 0.5, y: t.y + 0.5 } } }] : []));
      if (!parts.length) continue;
      reach = await readReach(h, parts);
      if (reach.platform) refuse('this is a space platform: no construction robots work there');
      ports.push(...reach.ports); nets.push(...reach.nets);
    }
    for (const [i, e] of o.entities.entries()) {
      const at = info[i], earlier = [...book].find(([, p]) => p.at.name === e.name && Math.abs(p.at.x - e.x) < 1 && Math.abs(p.at.y - e.y) < 1);
      const no = (why: string) => stop.push(`${spot(e)}: ${why}`);
      if (!at || at.ghost) {
        if (!earlier) no(at?.ghost ? 'only a ghost is there: remove_ghosts takes it away' : 'no such thing there');
        else {
          const [k, p] = earlier;
          if (p.done !== undefined) (p.turn ? turned : gone).push(p.turn ? `${spot(p.at)}: drawn anew by an earlier call` : spot(p.at));
          else { // an earlier call marked it and the robots have taken it
            mine.add(k); taken.add(k); gone.push(spot(p.at));
            if (p.turn) redraw.push(p.turn);
            else if (!o.dryRun) finish(k);
          }
        }
        continue;
      }
      if (!at.ours) { no('it is not ours'); continue; }
      const key = keyOf(at), w: Want = { entry: e, at, key };
      if (book.get(key)?.done !== undefined && !o.dryRun) book.delete(key); // it stands: a new matter
      if (book.has(key)) mine.add(key);
      const turn = turnOf(w);
      if (turn && (!e.direction || DIRECTIONS[e.direction] === at.dir) && (!e.recipe || e.recipe === at.recipe)) { turned.push(`${spot(at)} is as asked`); book.delete(key); continue; }
      const robots = noRobots(at, { ports, nets });
      if (robots) { no(robots); continue; }
      const kind = namedKind(at.type, at.name), why = (o.reason ?? '').toLowerCase();
      if (kind && !why.includes(kind) && !why.includes(at.name)) { no(`a ${kind} goes only with a reason that names it ("${kind}")`); continue; }
      if (turn) {
        const bad = await badTurn(h, e, at, kinds[at.name]) ?? (at.marked ? await noRedraw(h, at, turn, kinds[at.name]) : undefined);
        if (bad) { no(at.marked ? `it is marked already, and ${bad}` : bad); continue; }
      }
      if (at.items > 0 && !at.marked && Date.now() - (asked.get(key) ?? -Infinity) > ASK_AGAIN_MS) {
        if (!o.dryRun) asked.set(key, Date.now());
        no(`${at.items} items lie in it; they go into the robots' store. To take it down all the same, make the same call again within 2 minutes`);
        continue;
      }
      // somebody's cross is no leave to draw the thing anew: the team is asked for that too
      if (!o.dryRun && (!at.marked || (turn && !book.get(key)?.turn))) {
        w.may = await o.may?.({ name: at.name, position: { x: at.x, y: at.y } });
        if (w.may?.reason) { no(w.may.reason); continue; }
      }
      wanted.push(w);
    }
    if (stop.length) { res.problems = stop; refuse(`nothing was marked: ${stop[0]}${stop.length > 1 ? ` (and ${stop.length - 1} more, see problems)` : ''}`); }
    if (o.dryRun) {
      res.line = `${wanted.length} would be ${wanted.some((w) => turnOf(w)) ? 'taken down or turned' : 'taken down'}, ${gone.length} are gone, ${turned.length} are as asked`;
      res.next = wanted.length ? 'call again with dry_run false' : undefined;
      res.ok = true;
      return;
    }

    // ----- turn on the map what the game turns there, mark the rest -----
    for (const cell of cellsOf(wanted.map((w) => ({ ...w.at, w })))) {
      await guard();
      await showMap(cell);
      const down: Want[] = [];
      for (const { w } of cell) {
        const turn = turnOf(w);
        if (turn && !w.at.marked) {
          await say(w);
          if (await turnThere(w)) { turned.push(`${spot(w.at)} turned on the map`); book.delete(w.key); continue; }
          const why = await noRedraw(h, w.at, turn, kinds[w.at.name]);
          if (why) { refused.push(`${spot(w.at)}: the map did not turn it, and it is not taken down: ${why}`); continue; }
        }
        mine.add(w.key);
        if (w.at.marked) {
          if (turn) await say(w);
          book.set(w.key, { at: w.at, sent: true, ...(turn ? { turn } : {}) });
        } else down.push(w);
      }
      if (down.length) await mark(down);
    }

    // ----- watch the robots -----
    let open = wanted.filter((w) => { const p = book.get(w.key); return p && p.done === undefined; });
    const end = Date.now() + (o.watchSeconds ?? WATCH_SECONDS) * 1000;
    /** Still standing, so true; else the robots have taken it: counted, and owed a new ghost when it was a turn. */
    const stands = (w: Want, is: Info | undefined) => {
      if (is && !is.ghost) return true;
      gone.push(spot(w.at)); removed.push({ name: w.at.name, x: w.at.x, y: w.at.y });
      const p = book.get(w.key)!;
      taken.add(w.key);
      if (p.turn) redraw.push(p.turn); else finish(w.key);
      return false;
    };
    for (;;) {
      const is = await readInfo(h, open.map((w) => w.at));
      open = open.filter((w, i) => stands(w, is[i]));
      if (!open.length || Date.now() >= end) break;
      await guard(); await wait(1000);
    }
    const is = await readInfo(h, open.map((w) => w.at));
    open.forEach((w, i) => {
      if (!stands(w, is[i])) return; // gone since the look before
      if (is[i]!.marked) marked.push(spot(w.at));
      else { refused.push(`${spot(w.at)}: it has no cross`); book.delete(w.key); }
    });
    res.ok = true;
  }, ROBOT_REMOVE_SECONDS - 180);

  // ----- what was taken down for a turn is drawn anew, as robot_build draws -----
  if (res.ok && !o.dryRun && redraw.length) {
    const b = await (o.build ?? robotBuild)(h, { entities: redraw, watchSeconds: 10, ...(o.drawing ? { drawing: o.drawing } : {}) });
    res.rebuilt = { ok: b.ok, line: b.line, reason: b.reason, waits: b.waits, bring: b.bring };
    if (b.ok) for (const t of redraw) finish(keyOf(t));
    else { res.ok = false; res.reason = `taken down, but not drawn anew: ${b.reason}. Next: call again with the same list`; }
  }

  // what is left, on every way out: stopped, failed, or the robots not there yet
  const left = [...mine].flatMap((k) => { const p = book.get(k); return p && p.done === undefined && p.sent ? [{ k, p }] : []; });
  for (const { k, p } of left) if (!taken.has(k) && !marked.includes(spot(p.at))) marked.push(spot(p.at));
  const owed = o.dryRun ? [] : left.filter(({ p }) => p.turn).map(({ p }) => spot(p.at));
  if (owed.length) res.redraw = owed;
  if (!res.ok && (marked.length || owed.length)) {
    res.reason = [res.reason, marked.length ? `marked for the robots: ${marked.join('; ')}` : '', owed.length ? `still to be drawn anew: ${owed.join('; ')}` : ''].filter(Boolean).join('. ');
    res.next = 'call again with the same list: it goes on';
  }

  res.counts = { gone: gone.length, marked: marked.length, turned: turned.length, refused: refused.length + stop.length };
  if (gone.length) res.gone = gone;
  if (marked.length) res.marked = marked;
  if (turned.length) res.turned = turned;
  if (refused.length) res.refused = refused;
  if (removed.length) res.removed = removed;
  if (res.ok && !o.dryRun) {
    res.line = `${gone.length} gone, ${marked.length} still marked, ${turned.length} turned or as asked, ${refused.length} refused`;
    if (owed.length) res.line += `; still to be drawn anew: ${owed.join('; ')}`;
    res.next = marked.length ? `the robots are on their way: do other work; the same call says how far it is${owed.length ? ' and draws anew what is gone' : ''}` : undefined;
  }
  return res;
}
