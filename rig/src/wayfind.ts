// The long way round: when the walk's own planner (a small square of fine cells) finds nothing, a coarse
// search over the known map in 1 tile cells: water and building footprints of charted land, as the map view
// shows them. Read-only. Uncharted land counts as probably open (walking there charts it). The read goes in
// blocks of 2 x 2 chunks, only those the search reaches, so no single Lua call is long. The way keeps away from
// the nests and worms the player knows of (findSafeWay).
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Pos } from './senses.ts';

export const BLOCK = 64; // tiles per side of one read
const LEG = 32; // tiles between way points at most
const MARGIN = 160; // tiles searched beyond the box from here to the goal
const MAX_SIDE = 640; // tiles
const REACH = 448; // a farther target is approached in stages of about this much
const FREE = 0, SOLID = 1, UNKNOWN = 2;

/** A block's tiles, row by row from its north west corner: '0' open, '1' blocked, '?' not charted. */
export type ReadBlock = (bx: number, by: number) => Promise<string>;
export type Way =
  | { ok: true; points: Pos[] } // way points from the start (not included) to the end of the way
  // closed: the start is walled in; ring: the blocked tiles round it; foes: a nest circle stood in the search's way;
  // near: the reachable spot nearest the aim, gap tiles from it, and the way there
  | { ok: false; closed: boolean; ring: Pos[]; /** Per ring tile: an open tile on its far side. */ beyond?: (Pos | undefined)[]; foes?: boolean; near?: { gap: number; points: Pos[] } };

/** Tiles kept from nests and worms: the first that has a way. */
export const KEEP = [45, 25];
const DANGER_COST = 8; // inside a circle that holds the start or the target: go in no farther than needed
const SLICE_MS = 50; // the longest a search computes before it lets the process do other things

const BLOCKS = `local P = game.get_player(A.player)
local S = P.surface
` + CHARTED + `
local x0, y0, n = A.x, A.y, A.size
local cell = {}
for cy = 0, n / 32 - 1 do for cx = 0, n / 32 - 1 do
  local lx, ly = x0 + cx * 32, y0 + cy * 32
  if not charted(lx, ly) then
    for j = 0, 31 do for i = 0, 31 do cell[(cy * 32 + j) * n + cx * 32 + i + 1] = '?' end end
  else
    for _, t in ipairs(S.find_tiles_filtered{area = {{lx, ly}, {lx + 32, ly + 32}}, collision_mask = 'player'}) do
      local i, j = t.position.x - x0, t.position.y - y0
      if i >= 0 and j >= 0 and i < n and j < n then cell[j * n + i + 1] = '1' end
    end
  end
end end
local skip = {character = true, unit = true, car = true, ['spider-vehicle'] = true, ['spider-leg'] = true, gate = true, ['combat-robot'] = true}
for _, e in ipairs(S.find_entities_filtered{area = {{x0, y0}, {x0 + n, y0 + n}}, collision_mask = 'player'}) do
  if not skip[e.type] and shown(e) then
    for _, b in ipairs({e.bounding_box, e.secondary_bounding_box}) do
      local turn, w, h = b.orientation, b.right_bottom.x - b.left_top.x, b.right_bottom.y - b.left_top.y
      if turn then
        -- Slanted (most cliffs): the box is given upright with its turn. A tile counts when a character in its middle touches it.
        local c, s = math.cos(turn * 2 * math.pi), math.sin(turn * 2 * math.pi)
        local ac, as = math.abs(c), math.abs(s)
        local mx, my = b.left_top.x + w / 2 - x0 - 0.5, b.left_top.y + h / 2 - y0 - 0.5
        local rx, ry, grow = (w * ac + h * as) / 2 + 0.2, (w * as + h * ac) / 2 + 0.2, 0.2 * (ac + as)
        for j = math.max(0, math.ceil(my - ry)), math.min(n - 1, math.floor(my + ry)) do
          for i = math.max(0, math.ceil(mx - rx)), math.min(n - 1, math.floor(mx + rx)) do
            local dx, dy = i - mx, j - my
            if math.abs(dx * c + dy * s) < w / 2 + grow and math.abs(dy * c - dx * s) < h / 2 + grow and cell[j * n + i + 1] ~= '?' then cell[j * n + i + 1] = '1' end
          end
        end
      -- Not inserters and small poles: a character passes beside them, and they must not seal a gap one tile wide.
      elseif w >= 0.5 or h >= 0.5 then
        for j = math.max(0, math.ceil(b.left_top.y - 0.7) - y0), math.min(n - 1, math.floor(b.right_bottom.y - 0.3) - y0) do
          for i = math.max(0, math.ceil(b.left_top.x - 0.7) - x0), math.min(n - 1, math.floor(b.right_bottom.x - 0.3) - x0) do
            if cell[j * n + i + 1] ~= '?' then cell[j * n + i + 1] = '1' end
          end
        end
      end
    end
  end
end
for k = 1, n * n do cell[k] = cell[k] or '0' end
return helpers.table_to_json{cells = table.concat(cell)}`;

export const readBlock = (b: Bridge, player: string): ReadBlock => async (bx, by) =>
  (await query(b, BLOCKS, { player, x: bx * BLOCK, y: by * BLOCK, size: BLOCK })).cells as string;

/** What stands on each of the given tiles, by name ('water' for water), as the map shows it. */
const NAMES = `local P = game.get_player(A.player)
local S = P.surface
` + CHARTED + `
local out, at = {}, {}
local dirs = {[0] = 'north', [4] = 'east', [8] = 'south', [12] = 'west'}
for k, t in ipairs(A.tiles) do
  at[k] = false
  local name = 'obstacle'
  if charted(t.x, t.y) then
    local tile = S.get_tile(t.x, t.y)
    if tile.collides_with('player') then name = tile.name:find('water') and 'water' or tile.name end
    for _, e in ipairs(S.find_entities_filtered{area = {{t.x + 0.3, t.y + 0.3}, {t.x + 0.7, t.y + 0.7}}, collision_mask = 'player'}) do
      if e.type ~= 'character' and shown(e) then name, at[k] = e.name, {x = e.position.x, y = e.position.y, direction = e.supports_direction and dirs[e.direction] or ''} break end
    end
  end
  out[k] = name
end
return helpers.table_to_json{names = out, at = at}`;

/** The entity on a tile: its centre and the way it faces ('' for one that does not turn). */
export type At = Pos & { direction: string };
export async function readRing(b: Bridge, player: string, tiles: Pos[]): Promise<{ names: string[]; at: (At | false)[] }> {
  const r = await query(b, NAMES, { player, tiles });
  return { names: r.names as string[], at: (r.at ?? []) as (At | false)[] };
}
export const readNames = async (b: Bridge, player: string, tiles: Pos[]): Promise<string[]> => (await readRing(b, player, tiles)).names;

/** One tile things that go back as they were, the cheapest to take out first. Not machines, and no chest that keeps requests. */
const REMOVABLE = [/^pipe$/, /^stone-wall$/, /^(medium|small)-electric-pole$/, /^(fast-|express-|turbo-)?transport-belt$/, /^(wooden-chest|iron-chest|steel-chest|passive-provider-chest|storage-chest)$/];
/** So many ring pieces at most are tried, and so many that open a way are kept. */
const MAX_TRIED = 24, MAX_OPENINGS = 8;
/** `through`: the free tile beyond the piece, to walk to before it is put back. */
export type Opening = { name: string; position: At; through: Pos };

/** The ring pieces whose removal alone opens a way from `from` towards `target`, cheapest first (then nearest). */
export async function openings(read: ReadBlock, from: Pos, target: Pos, radius: number, way: Way, found: { names: string[]; at: (At | false)[] }, foes: Foe[] = []): Promise<Opening[]> {
  if (way.ok || !way.beyond) return [];
  const rank = (n: string) => REMOVABLE.findIndex((r) => r.test(n));
  const d = (p: Pos) => Math.hypot(p.x - from.x, p.y - from.y);
  const pieces = (way.ring.map((t, i) => ({ name: found.names[i]!, position: found.at[i], beyond: way.beyond![i] }))
    .filter((p) => p.position && p.beyond && rank(p.name) >= 0) as { name: string; position: At; beyond: Pos }[])
    .sort((a, b) => rank(a.name) - rank(b.name) || d(a.position) - d(b.position));
  const out: Opening[] = [];
  for (const p of pieces.slice(0, MAX_TRIED)) {
    // From the far side: open when the search from there is not shut in as well (a second wall behind the first).
    const past = await findWay(read, p.beyond, target, radius, foes, KEEP[1]!);
    if (past.ok || !past.closed) out.push({ name: p.name, position: p.position, through: p.beyond });
    if (out.length >= MAX_OPENINGS) break;
  }
  return out;
}

/** "pipe from -20,-58 to 6,-57; water on the west": what closes the ring, the nearest to `from` first. */
export function describeRing(from: Pos, tiles: Pos[], names: string[]): string {
  const groups = new Map<string, Pos[]>();
  tiles.forEach((t, i) => {
    const n = names[i]?.startsWith('tree-') || names[i]?.startsWith('dead-') ? 'trees' : names[i] ?? 'obstacle';
    groups.set(n, [...(groups.get(n) ?? []), t]);
  });
  const near = (ts: Pos[]) => Math.min(...ts.map((t) => Math.hypot(t.x + 0.5 - from.x, t.y + 0.5 - from.y)));
  return [...groups].sort((a, b) => near(a[1]) - near(b[1])).slice(0, 4).map(([name, ts]) => {
    const xs = ts.map((t) => t.x), ys = ts.map((t) => t.y);
    if (name === 'water') {
      const dx = xs.reduce((s, x) => s + x + 0.5, 0) / ts.length - from.x, dy = ys.reduce((s, y) => s + y + 0.5, 0) / ts.length - from.y;
      return `water on the ${Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'west' : 'east') : (dy < 0 ? 'north' : 'south')}`;
    }
    const a = `${Math.min(...xs)},${Math.min(...ys)}`, z = `${Math.max(...xs)},${Math.max(...ys)}`;
    return a === z ? `${name} at ${a}` : `${name} from ${a} to ${z}`;
  }).join('; ');
}

/** Where a search from `from` towards `target` aims, and the box (tiles) it covers. */
export function searchArea(from: Pos, target: Pos) {
  const d0 = Math.hypot(target.x - from.x, target.y - from.y);
  const aim = d0 > REACH ? { x: from.x + ((target.x - from.x) * REACH) / d0, y: from.y + ((target.y - from.y) * REACH) / d0 } : target;
  const axis = (a: number, b: number) => {
    const mid = (a + b) / 2, half = Math.min(MAX_SIDE, Math.abs(a - b) + 2 * MARGIN) / 2;
    return [Math.floor((mid - half) / BLOCK) * BLOCK, Math.ceil((mid + half) / BLOCK) * BLOCK];
  };
  const [x0, x1] = axis(from.x, aim.x), [y0, y1] = axis(from.y, aim.y);
  return { d0, aim, x0, x1, y0, y1 };
}

/** A foe that says how far to keep from it (safe-route.ts withKeep); one that does not is kept KEEP[0] from. */
export type Foe = Pos & { keep?: number };
/** findWay keeping from each of `foes` what it asks for (45 tiles when it says nothing), else 45, else `least`; `keeps` is set when it had to be less. */
export async function findSafeWay(read: ReadBlock, from: Pos, target: Pos, radius: number, foes: Foe[], least = KEEP[1]!): Promise<Way & { keeps?: number }> {
  let way: Way & { keeps?: number } = await findWay(read, from, target, radius, foes, KEEP[0], true);
  for (const keep of [...(foes.some((f) => (f.keep ?? 0) > KEEP[0]!) ? [KEEP[0]!] : []), KEEP[1]!]) {
    if (way.ok || !way.foes || keep < least) return way;
    way = await findWay(read, from, target, radius, foes, keep);
    if (way.ok) return { ...way, keeps: keep };
  }
  return way;
}

/**
 * A* from `from` to within `radius` tiles of `target` over the blocks `read` gives. No cell within `keep` tiles
 * of a foe is used, except in a circle that holds the start or the target, where each step costs much more.
 * keep: `most`, less where a foe asks for less; with `own` what each foe asks for.
 */
export async function findWay(read: ReadBlock, from: Pos, target: Pos, radius: number, foes: Foe[] = [], most = KEEP[0]!, own = false): Promise<Way> {
  const { d0, aim, x0, x1, y0, y1 } = searchArea(from, target);
  let goalR = d0 > REACH ? 8 : Math.max(radius, 1.5);
  const w = x1 - x0, h = y1 - y0;
  const cells = new Uint8Array(w * h), loaded = new Uint8Array((w / BLOCK) * (h / BLOCK));
  const zone = new Uint8Array(w * h); // 1: too near a foe, 2: near one, but passable at a price
  let slice = performance.now();
  const breathe = async () => {
    if (performance.now() - slice < SLICE_MS) return;
    await new Promise((r) => setImmediate(r));
    slice = performance.now();
  };
  for (const f of foes) {
    await breathe();
    const keep = own ? f.keep ?? most : Math.min(most, f.keep ?? most);
    const dt = Math.hypot(f.x - target.x, f.y - target.y), exempt = dt < keep || Math.hypot(f.x - from.x, f.y - from.y) < keep;
    // A stage's aim inside a circle cannot be reached: stop short of it, outside.
    const da = Math.hypot(f.x - aim.x, f.y - aim.y);
    if (!exempt && d0 > REACH && da < keep) goalR = Math.max(goalR, keep - da + 8);
    for (let j = Math.max(0, Math.floor(f.y - keep) - y0); j <= Math.min(h - 1, Math.ceil(f.y + keep) - y0); j++) {
      for (let i = Math.max(0, Math.floor(f.x - keep) - x0); i <= Math.min(w - 1, Math.ceil(f.x + keep) - x0); i++) {
        if (Math.hypot(x0 + i + 0.5 - f.x, y0 + j + 0.5 - f.y) >= keep) continue;
        const k = j * w + i;
        if (!exempt) zone[k] = 1; else if (!zone[k]) zone[k] = 2;
      }
    }
  }
  const load = async (i: number, j: number) => {
    const bi = Math.floor(i / BLOCK), bj = Math.floor(j / BLOCK), id = bj * (w / BLOCK) + bi;
    if (loaded[id]) return;
    const s = await read(x0 / BLOCK + bi, y0 / BLOCK + bj);
    for (let y = 0; y < BLOCK; y++) for (let x = 0; x < BLOCK; x++) {
      const c = s[y * BLOCK + x];
      cells[(bj * BLOCK + y) * w + bi * BLOCK + x] = c === '1' ? SOLID : c === '?' ? UNKNOWN : FREE;
    }
    loaded[id] = 1;
  };
    // A cell may be judged once its own block and its neighbours' blocks are read.
  const around = async (i: number, j: number) => {
    for (const [a, b] of [[i - 2, j - 2], [i + 2, j - 2], [i - 2, j + 2], [i + 2, j + 2]]) if (a >= 0 && b >= 0 && a < w && b < h) await load(a, b);
  };
  const beside = (k: number) => cells[k - 1] === SOLID || cells[k + 1] === SOLID || cells[k - w] === SOLID || cells[k + w] === SOLID;
  // A character touching a wall may stand in a tile counted as blocked: start on the open tile nearest it,
  // or the search would leave through the wall.
  let si = Math.floor(from.x) - x0, sj = Math.floor(from.y) - y0;
  await around(si, sj);
  if (cells[sj * w + si] === SOLID) {
    const off = [-2, -1, 0, 1, 2].flatMap((dj) => [-2, -1, 0, 1, 2].map((di) => ({ i: si + di, j: sj + dj })))
      .filter((c) => c.i >= 0 && c.j >= 0 && c.i < w && c.j < h && cells[c.j * w + c.i] !== SOLID)
      .sort((a, b) => Math.hypot(x0 + a.i + 0.5 - from.x, y0 + a.j + 0.5 - from.y) - Math.hypot(x0 + b.i + 0.5 - from.x, y0 + b.j + 0.5 - from.y));
    if (off[0]) ({ i: si, j: sj } = off[0]);
  }
  const start = sj * w + si;
  const g = new Float32Array(w * h).fill(Infinity), prev = new Int32Array(w * h).fill(-1), done = new Uint8Array(w * h);
  const heap: [number, number][] = [];
  const push = (f: number, k: number) => {
    heap.push([f, k]);
    for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1; let s = i;
        if (l < heap.length && heap[l][0] < heap[s][0]) s = l;
        if (r < heap.length && heap[r][0] < heap[s][0]) s = r;
        if (s === i) break; [heap[s], heap[i]] = [heap[i], heap[s]]; i = s;
      }
    }
    return top;
  };
  const gap = (i: number, j: number) => Math.hypot(x0 + i + 0.5 - aim.x, y0 + j + 0.5 - aim.y);
  g[start] = 0; push(gap(si, sj), start);
  let goal = -1, open = false, hit = false, best = start; // open: the search left the known, walled area (map edge of the search, uncharted land)
  const ring = new Set<number>();
  let popped = 0;
  while (heap.length) {
    if (++popped % 256 === 0) await breathe();
    const k = pop()[1];
    if (done[k]) continue;
    done[k] = 1;
    const i = k % w, j = (k - i) / w;
    if (gap(i, j) <= goalR) { goal = k; break; }
    if (gap(i, j) < gap(best % w, Math.floor(best / w))) best = k;
    await around(i, j);
    if (i < 2 || j < 2 || i >= w - 2 || j >= h - 2 || cells[k] === UNKNOWN) open = true;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const a = i + di, b = j + dj, n = b * w + a;
      if ((!di && !dj) || a < 1 || b < 1 || a >= w - 1 || b >= h - 1) continue;
      if (cells[n] === SOLID) { if (!di || !dj) ring.add(n); continue; }
      if (zone[n] === 1) { hit = open = true; continue; }
      if (di && dj && (cells[j * w + a] === SOLID || cells[b * w + i] === SOLID)) continue; // no corner cutting
      const c = g[k] + (di && dj ? Math.SQRT2 : 1) * (cells[n] === UNKNOWN ? 1.5 : beside(n) ? 2 : 1) * (zone[n] ? DANGER_COST : 1);
      if (c < g[n]) { g[n] = c; prev[n] = k; push(c + gap(a, b), n); }
    }
  }
  const at = (k: number): Pos => ({ x: x0 + (k % w) + 0.5, y: y0 + Math.floor(k / w) + 0.5 });
  // Straighten: from each way point go to the farthest cell (at most LEG away) in a clear line with room beside it.
  const clear = (a: Pos, b: Pos, inDanger: boolean) => {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2);
    for (let t = 1; t < steps; t++) {
      const k = Math.floor(a.y + ((b.y - a.y) * t) / steps - y0) * w + Math.floor(a.x + ((b.x - a.x) * t) / steps - x0);
      if (cells[k] === SOLID || beside(k) || zone[k] === 1 || (zone[k] === 2 && !inDanger)) return false;
    }
    return true;
  };
  const straighten = async (end: number) => {
    const path: number[] = [];
    for (let k = end; k >= 0; k = prev[k]) path.unshift(k);
    const points: Pos[] = [];
    for (let n = 0; n < path.length - 1;) {
      await breathe();
      let next = n + 1;
      const a = at(path[n]);
      for (let m = Math.min(path.length - 1, n + 2 * LEG); m > n + 1; m--) {
        const b = at(path[m]);
        if (Math.hypot(b.x - a.x, b.y - a.y) <= LEG && clear(a, b, zone[path[n]] === 2)) { next = m; break; }
      }
      points.push(at(path[next]));
      n = next;
    }
    return points;
  };
  if (goal < 0) {
    const d = (k: number) => Math.hypot(at(k).x - from.x, at(k).y - from.y);
    const tiles = open ? [] : [...ring].sort((a, b) => d(a) - d(b)).slice(0, 400).map((k) => ({ x: at(k).x - 0.5, y: at(k).y - 0.5 }));
    const beyond: (Pos | undefined)[] = [];
    for (const t of tiles) {
      const i = Math.floor(t.x) - x0, j = Math.floor(t.y) - y0;
      let out: Pos | undefined;
      if (i >= 2 && j >= 2 && i < w - 2 && j < h - 2) {
        await around(i, j);
        const m = [j * w + i - 1, j * w + i + 1, (j - 1) * w + i, (j + 1) * w + i].find((m) => !done[m] && cells[m] !== SOLID);
        if (m !== undefined) out = at(m);
      }
      beyond.push(out);
    }
    const near = { gap: gap(best % w, Math.floor(best / w)), points: await straighten(best) };
    return { ok: false, closed: !open, ring: tiles, beyond, foes: hit, near };
  }
  return { ok: true, points: await straighten(goal) };
}
