// Clears a stretch of belt as a player does: picks the pieces up (what lies on them comes along) and lays them again, a few tiles at a time.
// Measured in a game: walking along with the pick-up key (F) held took 23 of 383 coal in 30 s, so that is not how it is done.
import type { Bridge } from '../bridge.ts';
import { Cancelled, type StopReason } from '../cancel.ts';
import { addLosses, type Losses, type Player } from '../player.ts';
import { CHARTED, query } from '../senses.ts';
import { beltsStood, mendBelts, withMend, type Mend, type Stood } from './belt-guard.ts';
import { dirOf, layBelt, type BeltHands, type Dir } from '../build.ts';

type Pos = { x: number; y: number };
export type ClearHands = BeltHands & Pick<Player, 'pickUpEntity' | 'place'>;
type Load = Record<string, number>;
/** A path tile left standing because this routine cannot lay it again. */
export type Skipped = Pos & { name: string };
export type ClearResult = Mend & Losses & ({ ok: true; before: Load; after: Load; gained: Load; tiles: number; seconds: number; skipped?: Skipped[] }
  | { ok: false; reason: string; gained?: Load; skipped?: Skipped[]; open?: Pos[]; direction?: Dir; interrupted?: StopReason });
/** The belts this routine lifts and lays again, each with its own item. */
const LIFTED = new Set(['transport-belt', 'fast-transport-belt', 'express-transport-belt']);
/** The longest stretch one call clears. */
export const MAX_TILES = 150;

const PATH = `local P = game.get_player(A.player)
local J = helpers.table_to_json
${CHARTED}
local s = P.surface
local kinds = {'transport-belt', 'underground-belt', 'splitter'}
local function belt(x, y) return charted(x, y) and s.find_entities_filtered{type = kinds, position = {x, y}, force = P.force, limit = 1}[1] or nil end
local a, z = belt(A.x1, A.y1), belt(A.x2, A.y2)
if not a or not z then return J{missing = not a and 'first' or 'last'} end
local from, list, k = {[a.unit_number] = 0}, {a}, 1
while list[k] and not from[z.unit_number] and k <= 600 do
  local e, next = list[k], {}
  for _, n in ipairs(e.belt_neighbours.outputs) do next[#next + 1] = n end
  if e.type == 'underground-belt' and e.belt_to_ground_type == 'input' and e.underground_belt_neighbour then next[#next + 1] = e.underground_belt_neighbour end
  for _, n in ipairs(next) do if n.type ~= 'entity-ghost' and not from[n.unit_number] and charted(n.position.x, n.position.y) then from[n.unit_number] = e list[#list + 1] = n end end
  k = k + 1
end
if not from[z.unit_number] then return J{apart = true} end
local back, load, e = {}, {}, z
while e ~= 0 do
  table.insert(back, 1, {x = e.position.x, y = e.position.y, name = e.name, d = e.direction})
  for i = 1, math.min(2, e.get_max_transport_line_index()) do for _, c in pairs(e.get_transport_line(i).get_contents()) do load[c.name] = (load[c.name] or 0) + c.count end end
  e = from[e.unit_number]
end
return J{path = back, load = load}`;

type Tile = Pos & { name: string; d: number };
type Path = { missing?: string; apart?: boolean; path?: Tile[]; load?: Load | unknown[] };
const loadOf = (l: Path['load']): Load => (l && !Array.isArray(l) ? l : {});
export const readPath = (b: Bridge, player: string, a: Pos, z: Pos): Promise<Path> => query(b, PATH, { player, x1: a.x, y1: a.y, x2: z.x, y2: z.y });

/** Pieces picked up before they are laid again: what stands open when a call is stopped in the middle. */
export const PIECE = 10;
/** Straight runs of one kind of belt, at most PIECE long, all facing one way. Everything else is left standing. */
export function pieces(path: Tile[]): Tile[][] {
  const out: Tile[][] = [];
  let cur: Tile[] = [];
  const flush = () => { if (cur.length) out.push(cur); cur = []; };
  for (const t of path) {
    const p = cur[cur.length - 1];
    if (!LIFTED.has(t.name)) { flush(); continue; }
    if (p && (p.name !== t.name || p.d !== t.d || Math.abs(p.x - t.x) + Math.abs(p.y - t.y) !== 1 || cur.length >= PIECE)) flush();
    cur.push(t);
  }
  flush();
  return out;
}
const bag = (inv: { name: string; count: number }[]): Load => { const m: Load = {}; for (const i of inv) m[i.name] = (m[i.name] ?? 0) + i.count; return m; };
const at = (p: Pos) => `${p.x}, ${p.y}`;
const why = (e: unknown): { reason: string; interrupted?: StopReason } => e instanceof Cancelled ? { reason: e.message, interrupted: e.why } : { reason: (e as Error).message };

/** The tiles of a run that no longer hold their belt facing the run's way, read back; if the read fails, the ones picked up. */
async function openTiles(h: ClearHands, run: Tile[], up: Tile[]): Promise<Tile[]> {
  const a = run[0], z = run[run.length - 1];
  try {
    const found = await h.nearby(Math.hypot(z.x - a.x, z.y - a.y) / 2 + 1, { center: { x: (a.x + z.x) / 2, y: (a.y + z.y) / 2 }, names: [a.name], limit: 100 });
    return run.filter((t) => !found.some((e) => Math.floor(e.position.x) === Math.floor(t.x) && Math.floor(e.position.y) === Math.floor(t.y) && e.direction === t.d));
  } catch { return up; }
}

/** Never throws on game situations or a stop: ok false says what was cleared, what stands open and what was left standing. */
export async function clearBelt(h: ClearHands, a: Pos, z: Pos, opts: { maxSeconds?: number; now?: () => number } = {}): Promise<ClearResult> {
  const now = opts.now ?? Date.now, t0 = now(), left = () => (opts.maxSeconds ?? 60) * 1000 - (now() - t0);
  let done: Tile | undefined, had: Load | undefined, skipped: Skipped[] = [];
  let stood: Stood[] | null = null, path: Tile[] = [], mend: Mend | undefined;
  /** Once: the belts around the stretch are as they stood before, or are put back. The stretch itself counts too. */
  const check = async (cut = false): Promise<Mend> => (mend ??= await mendBelts(h, stood, path, [], cut));
  const losses: Losses = {}; // what picking up took beside the belt, or may have
  const rest = () => ({ ...losses, ...(skipped.length ? { skipped } : {}) });
  const gained = async (): Promise<Load> => {
    const g: Load = {};
    if (had) for (const [n, c] of Object.entries(bag((await h.self().catch(() => ({ inventory: [] }))).inventory))) if (!LIFTED.has(n) && c > (had[n] ?? 0)) g[n] = c - (had[n] ?? 0);
    return g;
  };
  const stopped = async (reason: string, extra: { open?: Pos[]; direction?: Dir; interrupted?: StopReason } = {}): Promise<ClearResult> =>
    withMend<ClearResult>({ ok: false, reason: `${reason}; ${done ? `cleared up to ${at(done)}` : 'nothing cleared yet'}`, gained: await gained(), ...rest(), ...extra }, await check(extra.interrupted !== undefined));
  try {
    const first = await readPath(h.bridge, h.name, a, z);
    if (first.missing) return { ok: false, reason: `no belt on the ${first.missing} tile` };
    if (first.apart || !first.path?.length) return { ok: false, reason: 'the belt does not run from the first tile to the last: give them in the direction it runs' };
    if (first.path.length > MAX_TILES) return { ok: false, reason: `${first.path.length} tiles is too long for one call: at most ${MAX_TILES}` };
    skipped = first.path.filter((t) => !LIFTED.has(t.name)).map((t) => ({ x: t.x, y: t.y, name: t.name }));
    const runs = pieces(first.path);
    if (!runs.length) return { ok: false, reason: 'nothing on this stretch can be lifted: only yellow, red and blue belts are', ...rest() };
    await h.closeGui();
    await h.clearCursor();
    had = bag((await h.self()).inventory);
    path = first.path;
    stood = await beltsStood(h, path);
    for (const run of runs) { // from the first tile on: what follows from behind is the fresh load
      if (left() < 8000) return stopped('out of time, call it again from there');
      const item = run[0].name, mid = run[Math.floor(run.length / 2)], end = run[run.length - 1], dir = dirOf(run[0].d) as Dir;
      const up: Tile[] = [];
      let failed: { reason: string; interrupted?: StopReason } | undefined, relaid = true;
      try {
        const w = await h.walkTo(mid, 3, Math.max(1000, left()));
        if (!w.ok) return stopped(`could not walk along the belt: ${w.reason}`, 'interrupted' in w ? { interrupted: w.interrupted as StopReason } : {});
        for (const t of run) {
          const r = await h.pickUpEntity({ name: t.name, position: t });
          addLosses(losses, r);
          if (!r.ok) { failed = { reason: `the belt at ${at(t)} did not come up: ${r.reason}`, ...('interrupted' in r ? { interrupted: r.interrupted as StopReason } : {}) }; break; }
          up.push(t);
        }
        if (up.length && !failed?.interrupted) {
          const last = up[up.length - 1];
          const back = up.length === 1 ? await h.place(item, last, { direction: dir }) : await layBelt(h, up[0], last, { item, endDirection: dir, maxSeconds: 30 });
          if (!back.ok) { relaid = false; failed = { reason: back.reason, ...('interrupted' in back ? { interrupted: back.interrupted as StopReason } : {}) }; }
        }
      } catch (e) {
        await h.releaseAll().catch(() => {});
        relaid = false;
        failed = why(e);
      }
      if (failed) {
        const stop = failed.interrupted ? { interrupted: failed.interrupted } : {};
        await check(failed.interrupted !== undefined); // first put back what it can: only what is still open is named
        const open = relaid && !failed.interrupted ? [] : await openTiles(h, run, up);
        if (!open.length) return stopped(failed.reason, stop);
        const a0 = open[0], z0 = open[open.length - 1];
        const again = item === 'transport-belt' && open.length > 1
          ? `close it with lay_belt {from_x: ${a0.x}, from_y: ${a0.y}, to_x: ${z0.x}, to_y: ${z0.y}}`
          : `close it with ${open.map((t) => `place {item: "${item}", x: ${t.x}, y: ${t.y}, direction: "${dir}"}`).join(', then ')}`;
        return stopped(`THE BELT IS OPEN from ${at(open[0])} to ${at(open[open.length - 1])}, running ${dir} (${failed.reason}): ${again}`,
          { open: open.map((t) => ({ x: t.x, y: t.y })), direction: dir, ...stop });
      }
      done = end;
    }
    const after = await readPath(h.bridge, h.name, a, z);
    return withMend<ClearResult>({ ok: true, before: loadOf(first.load), after: loadOf(after.load), gained: await gained(), tiles: first.path.length - skipped.length, seconds: Math.round((now() - t0) / 100) / 10, ...rest() }, await check());
  } catch (e) {
    const f = why(e);
    return stopped(f.reason, f.interrupted ? { interrupted: f.interrupted } : {});
  }
}
