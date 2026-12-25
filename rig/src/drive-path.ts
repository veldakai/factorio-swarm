// A way for a car over the known map: A* in 1 tile cells for the least driving time (narrow places are slow, open
// ground is fast), then a smooth line with a speed for every tile of it. Read-only. The ground is what the map shows:
// water, cliffs, trees, rocks and buildings stand in the way, belts and floor do not. Uncharted land counts as
// probably open. What is solid for a car is asked by the car's own collision mask: more than for a walker, first of all
// the ends of underground pipes. Keeps away from the nests and worms the player knows of. The driving itself is drive.ts.
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Pos } from './senses.ts';
import { BLOCK, type ReadBlock } from './wayfind.ts';

/** What the way has to suit. least: tiles between the middle of a cell it drives over and of a blocked one, the first that has a way. */
export type Body = { least: number[]; /** When no least has a way: how it passes between pipe ends, the first that has one. */ gaps: Gap[]; /** Full speed on open ground (tiles/s). */ top: number; /** Turning used in a curve (rad/s). */ turn: number; /** Slowing down counted on (tiles/s2). */ brake: number };
/** least: tiles kept from the middle of a pipe end. mid: where in a tile the way runs, 0.5 its middle, 0 its corner. */
type Gap = { mid: number; least: number };
/** Between two pipe ends lie 2.42 tiles where 2 tiles are free, 1.42 where 1 is. The car is 1.4 wide, the tank 1.8: through 2 along the edge between them, through 1 along the middle. */
const BY_TWO: Gap = { mid: 0, least: 1.5 }, BY_ONE: Gap = { mid: 0.5, least: 1 };
export const CAR: Body = { least: [2, 1.4], gaps: [BY_TWO, BY_ONE], top: 26, turn: 2, brake: 16 };
/** The tank brakes with 5.4 (measured on 2.1.28, coal): from full speed it needs 27 tiles and over 3 s. */
export const TANK: Body = { least: [2.2, 2], gaps: [BY_TWO], top: 17, turn: 0.8, brake: 5 };

/** v: the speed to have here (tiles/s). unknown: on land that is not charted, as far as was looked. dark: it was not when the way was made; stays when the land shows. */
export type Way = Pos & { v: number; unknown?: boolean; dark?: boolean };
export type Drive =
  /** gap: tiles from the end of the way to the target; narrow: it squeezes through; keeps: tiles kept from nests when less than wanted. */
  | { ok: true; way: Way[]; tiles: number; gap: number; narrow?: boolean; keeps?: number }
  /** person: somebody stands in the only way, here. */
  | { ok: false; reason: string; person?: Pos };

/** The way ends this near the target when it can: within a hand's reach. */
export const ARRIVE = 7;
/** It may end up to this far from it, where the car comes no nearer. */
export const NEAREST = 45;
/** Tiles kept from nests and worms: the first that has a way. */
export const KEEP = [45, 28];
/** What the way keeps off. least: never nearer than this, also where nothing else is left. */
export type Foe = Pos & { least?: number };
/** No way is planned farther than this. */
export const FARTHEST = 1500;
const MARGIN = 160; // tiles searched beyond the box from here to the target
const FAR = 6; // clearance is counted up to this many tiles
const WALK_COST = 0.4; // seconds a tile on foot at the end counts
const ACROSS_COST = 60; // seconds more when water or a cliff lies between the end of the way and the target
const DANGER = 4; // time counts so many times inside a nest circle that holds the start or the target
/** Driving time counts so many times over land nobody has seen: a way over known land is taken although it is longer. */
const DARK = 3;
const UNKNOWN_SPEED = 12, START_SPEED = 2, START_TILES = 5;
/** Tiles round a person that count as solid: with the room a car needs beside it the way keeps some 4 tiles off. */
const PERSON = 2;
const BESIDE_START = 1.6; // tiles from the start that stay free when somebody stands right beside the car
/** Nearer than this to a pipe end the car scrapes along it. Only a start may be that near, and a way between pipe ends. */
const TIGHT = 1.4;
const SQUEEZE = 10; // seconds a step nearer to a pipe end than TIGHT counts, or one across its corner: away from it first, then round
const BETWEEN = 2; // nearer than this to a pipe end a way between them is driven at START_SPEED and in a straight line
const STEADY = 8; // tiles round that line on which it is as slow: only a slow car is straight in the gap (a tank turns within 3 tiles then)
const LEAD = 3; // tiles of that straight line before and behind the gap, where there is room
const SHORT = 2; // pipe ends that keep it more than this farther from the target than wanted are passed between too
const EAGER = 1.15; // A* weight: a little off the best way for far less searching
const SLICE_MS = 40;
const SLOW = 1;
const FREE = 0, SOLID = 1, UNKNOWN = 2, WATER = 3, BELT = 4, END = 5;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

/** Speed for the free tiles round a cell. */
export function speedFor(clear: number, top: number): number {
  const v = clear < 2 ? 4 : clear < 3 ? 8 : clear < 4 ? 13 : clear < 5 ? 18 : clear < FAR ? 22 : top;
  return Math.min(v, top);
}

/** Lua: the layers that stop a car (the tank has the same). A thing with any of them is solid: buildings and trees, and unlike for a walker pipe-to-ground.
 *  Not belts, rails, rail signals and heat pipes. over(e): a train on an elevated rail, under which a car passes. */
export const STOPS_CAR = `local STOPS = prototypes.entity.car.collision_mask.layers
local TRAIN = {locomotive = true, ['cargo-wagon'] = true, ['fluid-wagon'] = true, ['artillery-wagon'] = true, ['infinity-cargo-wagon'] = true}
local function over(e) return TRAIN[e.type] and e.draw_data.height > 1 end
`;

// '0' open, 'b' open with a belt on it (a car left there would be carried off), '1' blocked, 'p' the end of an underground pipe, 'w' water or cliff, '?' not charted. Other than for a walker, inserters and small poles count.
// Gates count as open, units and rolling trains as gone by the time the car comes, people are looked at apart (drive.ts peopleNear); A.mine is the own car's place.
const GROUND = `local P = game.get_player(A.player)
local S = P.surface
` + CHARTED + STOPS_CAR + `
local x0, y0, n = A.x, A.y, A.size
local cell = {}
for cy = 0, n / 32 - 1 do for cx = 0, n / 32 - 1 do
  local lx, ly = x0 + cx * 32, y0 + cy * 32
  if not charted(lx, ly) then
    for j = 0, 31 do for i = 0, 31 do cell[(cy * 32 + j) * n + cx * 32 + i + 1] = '?' end end
  else
    for _, t in ipairs(S.find_tiles_filtered{area = {{lx, ly}, {lx + 32, ly + 32}}, collision_mask = STOPS}) do
      local i, j = t.position.x - x0, t.position.y - y0
      if i >= 0 and j >= 0 and i < n and j < n then cell[j * n + i + 1] = 'w' end
    end
  end
end end
local skip = {character = true, unit = true, gate = true, ['spider-vehicle'] = true, ['spider-leg'] = true, ['spider-unit'] = true, ['combat-robot'] = true, ['entity-ghost'] = true, fish = true}
for _, e in ipairs(S.find_entities_filtered{area = {{x0, y0}, {x0 + n, y0 + n}}, collision_mask = STOPS}) do
  local p = e.position
  local own = e.type == 'car' and A.mine and math.abs(p.x - A.mine.x) < 1 and math.abs(p.y - A.mine.y) < 1
  if not skip[e.type] and not own and shown(e) and not (TRAIN[e.type] and (e.speed ~= 0 or over(e))) then
    local c = e.type == 'cliff' and 'w' or e.type == 'pipe-to-ground' and 'p' or '1'
    for _, b in ipairs({e.bounding_box, e.secondary_bounding_box}) do
      -- A slanted thing (most cliffs) has its box given upright with its turn, as in wayfind.ts. A tile counts when the box touches it by 0.1 or more.
      local turn, w, h = b.orientation or 0, b.right_bottom.x - b.left_top.x, b.right_bottom.y - b.left_top.y
      local s, t = math.cos(turn * 2 * math.pi), math.sin(turn * 2 * math.pi)
      local as, at = math.abs(s), math.abs(t)
      local mx, my = b.left_top.x + w / 2 - x0 - 0.5, b.left_top.y + h / 2 - y0 - 0.5
      local rx, ry, grow = (w * as + h * at) / 2 + 0.4, (w * at + h * as) / 2 + 0.4, 0.4 * (as + at)
      for j = math.max(0, math.ceil(my - ry)), math.min(n - 1, math.floor(my + ry)) do
        for i = math.max(0, math.ceil(mx - rx)), math.min(n - 1, math.floor(mx + rx)) do
          local dx, dy, k = i - mx, j - my, j * n + i + 1
          if math.abs(dx * s + dy * t) < w / 2 + grow and math.abs(dy * s - dx * t) < h / 2 + grow and cell[k] ~= '?' and cell[k] ~= 'w' and not (c == 'p' and cell[k]) then cell[k] = c end
        end
      end
    end
  end
end
for _, e in ipairs(S.find_entities_filtered{area = {{x0, y0}, {x0 + n, y0 + n}}, type = {'transport-belt', 'underground-belt', 'splitter'}}) do
  local k = (math.floor(e.position.y) - y0) * n + math.floor(e.position.x) - x0 + 1
  if shown(e) and cell[k] == nil then cell[k] = 'b' end
end
for k = 1, n * n do cell[k] = cell[k] or '0' end
return helpers.table_to_json{cells = table.concat(cell)}`;

/** The ground of one block as a car sees it; mine: where the own car stands, which is not in its own way. */
export const readGround = (b: Bridge, player: string, mine?: Pos): ReadBlock => async (bx, by) =>
  (await query(b, GROUND, { player, x: bx * BLOCK, y: by * BLOCK, size: BLOCK, mine })).cells as string;

/** The cells read that stop a car. */
export const STOPPING = '1pw';

/** Offsets of the points within FAR tiles of the middle of a cell, with their distance. mid: where in their cells the points lie. */
const ring = (mid: number) => Array.from({ length: (2 * FAR + 1) ** 2 }, (_, n) => ({ i: (n % (2 * FAR + 1)) - FAR, j: Math.floor(n / (2 * FAR + 1)) - FAR }))
  .map((c) => ({ ...c, d: Math.hypot(c.i + mid - 0.5, c.j + mid - 0.5) })).filter((c) => c.d < FAR);

/** The same ground with people as solid discs; one who stands beside the start leaves the car the room to get away. */
function withPeople(read: ReadBlock, people: Pos[], from: Pos): ReadBlock {
  if (!people.length) return read;
  const startX = Math.floor(from.x), startY = Math.floor(from.y);
  return async (bx, by) => {
    let s = await read(bx, by);
    for (const p of people) {
      const r = Math.min(PERSON, dist(p, from) - BESIDE_START);
      for (let y = Math.floor(p.y) - PERSON; y <= Math.floor(p.y) + PERSON; y++) for (let x = Math.floor(p.x) - PERSON; x <= Math.floor(p.x) + PERSON; x++) {
        const i = x - bx * BLOCK, j = y - by * BLOCK;
        if (i < 0 || j < 0 || i >= BLOCK || j >= BLOCK || (x === startX && y === startY)) continue;
        if (dist({ x: x + 0.5, y: y + 0.5 }, p) >= r && !(x === Math.floor(p.x) && y === Math.floor(p.y))) continue;
        const k = j * BLOCK + i;
        s = s.slice(0, k) + '1' + s.slice(k + 1);
      }
    }
    return s;
  };
}

/** The way for `body` from `from` to near `target`, keeping off `foes` and round `people`. */
export async function planDrive(read: ReadBlock, from: Pos, target: Pos, body: Body, foes: Foe[] = [], arrive = ARRIVE, people: Pos[] = []): Promise<Drive> {
  const d = await planOnce(withPeople(read, people, from), from, target, body, foes, arrive);
  if (d.ok || !people.length) return d;
  const without = await planOnce(read, from, target, body, foes, arrive);
  if (!without.ok) return d;
  const off = (p: Pos) => Math.min(...without.way.map((q) => dist(p, q)));
  const person = people.reduce((a, b) => (off(b) < off(a) ? b : a));
  return { ok: false, reason: `somebody stands in the only way for a car, at ${Math.round(person.x)},${Math.round(person.y)}`, person };
}

async function planOnce(read: ReadBlock, from: Pos, target: Pos, body: Body, foes: Foe[], arrive: number): Promise<Drive> {
  if (dist(from, target) > FARTHEST) return { ok: false, reason: `${Math.round(dist(from, target))} tiles is too far for one drive (at most ${FARTHEST}): drive to a place between first` };
  const blocks = new Map<string, Promise<string>>();
  const once: ReadBlock = (x, y) => {
    const k = `${x},${y}`;
    let r = blocks.get(k);
    if (!r) blocks.set(k, (r = read(x, y)));
    return r;
  };
  let banned = 0, ends = false;
  const look = async (keep: number, narrow: boolean, least: number, by?: Gap, within = NEAREST): Promise<Extract<Drive, { ok: true }> | undefined> => {
    const r = await search(once, from, target, body, least, foes, keep, arrive, by, within);
    banned = r.banned; ends ||= r.ends;
    if (r.there) return { ok: true, way: [], tiles: 0, gap: r.gap };
    if (!r.way.length) return undefined;
    const kept = keep === KEEP[0] ? Infinity : Math.min(...foes.filter((f) => r.way.some((p) => dist(p, f) < KEEP[0]!)).map((f) => Math.max(keep, f.least ?? 0)));
    return { ok: true, way: r.way, tiles: r.tiles, gap: r.gap, ...(narrow ? { narrow } : {}), ...(kept < KEEP[0]! ? { keeps: kept } : {}) };
  };
  let keeps = foes.length ? KEEP : [0], found: Extract<Drive, { ok: true }> | undefined;
  for (const keep of keeps) for (const [n, least] of body.least.entries()) if (!found && (found = await look(keep, n > 0, least))) keeps = [keep];
  // Pipe ends never close the only way: between them when there is no other, or when they alone keep it off the target.
  const between = async (within: number) => {
    for (const keep of keeps) for (const by of body.gaps) { const d = await look(keep, true, body.least.at(-1)!, by, within); if (d) return d; }
    return undefined;
  };
  if (ends && !found) found = await between(NEAREST);
  if (ends && found && found.gap > arrive + SHORT) found = await between(arrive + SHORT) ?? found;
  if (found) return found;
  return { ok: false, reason: banned ? `no way for a car keeps ${banned} tiles from the known nests${ends ? '; the ends of underground pipes stand in the way too' : ''}` : `the map shows no way for a car: water, cliffs, trees${ends ? ', buildings or the ends of underground pipes' : ' or buildings'} close it` };
}

/** within: the way ends at most this far from the target. by: between pipe ends too; least is then the room to everything else. ends: a pipe end stood in the way. */
async function search(read: ReadBlock, from: Pos, target: Pos, body: Body, least: number, foes: Foe[], keep: number, arrive: number, by?: Gap, within = NEAREST) {
  const mid = by?.mid ?? 0.5, RING = ring(mid);
  const down = (n: number) => Math.floor(n / BLOCK) * BLOCK, up = (n: number) => Math.ceil(n / BLOCK) * BLOCK;
  const x0 = down(Math.min(from.x, target.x) - MARGIN), x1 = up(Math.max(from.x, target.x) + MARGIN);
  const y0 = down(Math.min(from.y, target.y) - MARGIN), y1 = up(Math.max(from.y, target.y) + MARGIN);
  const w = x1 - x0, h = y1 - y0;
  const cells = new Uint8Array(w * h), clear = new Float32Array(w * h).fill(FAR), pipes = new Float32Array(w * h).fill(FAR), loaded = new Uint8Array((w / BLOCK) * (h / BLOCK));
  const zone = new Uint8Array(w * h); // SLOW: near a foe that is near the start or the target too; more: closed, the way must keep so many tiles off the foe there
  // clear: tiles to the nearest thing that stops it, with by all but pipe ends; pipes: to the nearest pipe end.
  let slice = performance.now(), banned = 0, ends = false;
  const breathe = async () => {
    if (performance.now() - slice < SLICE_MS) return;
    await new Promise((r) => setImmediate(r));
    slice = performance.now();
  };
  for (const f of foes) {
    await breathe();
    // A foe near the start or the target does not close them. One with a least is not gone nearer to than they are.
    const off = Math.max(keep, f.least ?? 0), end = Math.min(dist(f, target), dist(f, from)), closed = end >= off ? off : f.least ? Math.min(f.least, end - 1) : 0;
    for (let j = Math.max(0, Math.floor(f.y - off) - y0); j <= Math.min(h - 1, Math.ceil(f.y + off) - y0); j++) {
      for (let i = Math.max(0, Math.floor(f.x - off) - x0); i <= Math.min(w - 1, Math.ceil(f.x + off) - x0); i++) {
        const d = Math.hypot(x0 + i + mid - f.x, y0 + j + mid - f.y);
        if (d < off) zone[j * w + i] = Math.max(zone[j * w + i]!, d < closed ? Math.max(SLOW + 1, Math.round(closed)) : SLOW);
      }
    }
  }
  const load = async (i: number, j: number) => {
    if (i < 0 || j < 0 || i >= w || j >= h) return;
    const bi = Math.floor(i / BLOCK), bj = Math.floor(j / BLOCK), id = bj * (w / BLOCK) + bi;
    if (loaded[id]) return;
    loaded[id] = 1;
    const s = await read(x0 / BLOCK + bi, y0 / BLOCK + bj);
    for (let y = 0; y < BLOCK; y++) for (let x = 0; x < BLOCK; x++) {
      const c = s[y * BLOCK + x], a = bi * BLOCK + x, b = bj * BLOCK + y;
      const v = c === '1' ? SOLID : c === 'p' ? END : c === 'w' ? WATER : c === '?' ? UNKNOWN : c === 'b' ? BELT : FREE;
      cells[b * w + a] = v;
      if (v !== SOLID && v !== WATER && v !== END) continue;
      for (const o of RING) {
        const p = a + o.i, q = b + o.j;
        if (p < 0 || q < 0 || p >= w || q >= h) continue;
        const k = q * w + p;
        if (o.d < clear[k]! && !(by && v === END)) clear[k] = o.d;
        if (o.d < pipes[k]! && v === END) pipes[k] = o.d;
      }
    }
  };
  /** A cell is judged once every block within FAR of it is read. */
  const around = async (i: number, j: number) => { for (const b of [j - FAR, j + FAR]) for (const a of [i - FAR, i + FAR]) await load(a, b); };
  const solid = (k: number) => cells[k] === SOLID || cells[k] === WATER || cells[k] === END;
  const at = (k: number): Pos => ({ x: x0 + (k % w) + mid, y: y0 + Math.floor(k / w) + mid });
  const cellOf = (p: Pos) => Math.floor(p.y - y0 + 0.5 - mid) * w + Math.floor(p.x - x0 + 0.5 - mid);
  const roomAt = (k: number) => Math.min(clear[k]!, pipes[k]!);
  const slow = (k: number) => roomAt(k) < least || (!!by && pipes[k]! < BETWEEN);
  const start = cellOf(from);
  const g = new Float32Array(w * h).fill(Infinity), prev = new Int32Array(w * h).fill(-1), done = new Uint8Array(w * h);
  const heap: [number, number][] = [];
  const push = (f: number, k: number) => {
    heap.push([f, k]);
    for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p]![0] <= heap[i]![0]) break; [heap[p], heap[i]] = [heap[i]!, heap[p]!]; i = p; }
  };
  const pop = () => {
    const top = heap[0]!, last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1; let s = i;
        if (l < heap.length && heap[l]![0] < heap[s]![0]) s = l;
        if (r < heap.length && heap[r]![0] < heap[s]![0]) s = r;
        if (s === i) break; [heap[s], heap[i]] = [heap[i]!, heap[s]!]; i = s;
      }
    }
    return top;
  };
  const open = (k: number) => !solid(k) && zone[k]! <= SLOW && clear[k]! >= least && !(by && pipes[k]! < by.least);
  /** Whether a way leads from the places it may end at out of the land round the target, or to the start: looked at from there, or a target nothing leads to would cost a search of all the land. */
  const leadsOut = async (): Promise<boolean> => {
    const seen = new Uint8Array(w * h), next: number[] = [], add = (k: number) => { if (!seen[k]) { seen[k] = 1; if (open(k)) next.push(k); } };
    const r = Math.ceil(within), c = cellOf(target);
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (gapOf(c + j * w + i) <= within) { await around((c % w) + i, Math.floor(c / w) + j); add(c + j * w + i); }
    for (let k = next.pop(); k !== undefined; k = next.pop()) {
      if (gapOf(k) > NEAREST || dist(at(k), from) <= START_TILES) return true;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const n = k + j * w + i; await around(n % w, Math.floor(n / w)); add(n); }
    }
    return false;
  };
  const onBelt = (k: number) => [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1].some((o) => cells[k + o] === BELT);
  const gapOf = (k: number) => dist(at(k), target);
  /** What the rest of the way costs on foot from here; more when water or a cliff lies between. */
  const onFoot = (k: number, gap: number) => {
    if (gap <= arrive) return 0;
    const a = at(k), steps = Math.ceil(gap);
    let wet = 0;
    for (let t = 1; t < steps; t++) if (cells[cellOf({ x: a.x + ((target.x - a.x) * t) / steps, y: a.y + ((target.y - a.y) * t) / steps })] === WATER) wet++;
    return (gap - arrive) * WALK_COST + (wet ? ACROSS_COST : 0);
  };
  const h0 = (k: number) => (EAGER * Math.max(0, gapOf(k) - arrive)) / body.top;
  g[start] = 0; push(h0(start), start);
  let best = -1, bestCost = Infinity, popped = 0;
  await load(target.x - x0 - NEAREST, target.y - y0); await load(target.x - x0 + NEAREST, target.y - y0);
  await load(target.x - x0, target.y - y0 - NEAREST); await load(target.x - x0, target.y - y0 + NEAREST);
  if (within < NEAREST && !(await leadsOut())) return { way: [] as Way[], tiles: 0, gap: 0, banned, ends, there: false };
  while (heap.length) {
    if (++popped % 256 === 0) await breathe();
    const [f, k] = pop();
    if (f >= bestCost) break;
    if (done[k]) continue;
    done[k] = 1;
    const i = k % w, j = (k - i) / w, gap = gapOf(k);
    await around(i, j);
    if (gap <= within && cells[k] !== BELT && !onBelt(k) && (k === start || open(k))) {
      const cost = g[k]! + onFoot(k, gap);
      if (cost < bestCost) { bestCost = cost; best = k; }
    }
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const a = i + di, b = j + dj, n = b * w + a;
      if ((!di && !dj) || a < 1 || b < 1 || a >= w - 1 || b >= h - 1 || done[n]) continue;
      if (solid(n)) { ends ||= cells[n] === END; continue; }
      if (zone[n]! > SLOW) { banned = Math.max(banned, zone[n]!); continue; }
      const near = dist(at(n), from) <= START_TILES;
      if (clear[n]! < least && !(near && clear[n]! >= 1)) { ends ||= pipes[n]! < least; continue; }
      const across = !!di && !!dj && (cells[j * w + a] === END || cells[b * w + i] === END);
      if (by && (pipes[n]! < by.least || (across && mid))) { ends = true; continue; }
      const v = slow(n) ? START_SPEED : cells[n] === UNKNOWN ? Math.min(UNKNOWN_SPEED, speedFor(roomAt(n), body.top)) : speedFor(roomAt(n), body.top);
      const squeeze = pipes[n]! < TIGHT && (pipes[n]! < pipes[k]! || across) ? SQUEEZE : 0;
      const c = g[k]! + squeeze + ((di && dj ? Math.SQRT2 : 1) / v) * (zone[n] ? DANGER : 1) * (cells[n] === UNKNOWN ? DARK : 1);
      if (c < g[n]!) { g[n] = c; prev[n] = k; push(c + h0(n), n); }
    }
  }
  if (best < 0) return { way: [] as Way[], tiles: 0, gap: 0, banned, ends, there: false };
  if (best === start) return { way: [] as Way[], tiles: 0, gap: gapOf(start), banned, ends, there: true };
  const path: number[] = [];
  for (let k = best; k >= 0; k = prev[k]!) path.unshift(k);
  const room = (p: Pos) => { const k = cellOf(p); return solid(k) || zone[k]! > SLOW ? 0 : roomAt(k); }, off = (p: Pos) => pipes[cellOf(p)]!;
  const points = [from, ...path.slice(1).map(at)];
  const straight = by ? leads(points, off, (p) => open(cellOf(p))) : [];
  const line = smooth(pull(points, room, (p) => cells[cellOf(p)] === UNKNOWN, off, straight), room, straight);
  const way = speeds(line, body, (p) => {
    const k = cellOf(p), v = by && pipes[k]! < BETWEEN || straight.some((q) => dist(p, q) < STEADY) ? START_SPEED : slow(k) ? START_SPEED * 2 : speedFor(roomAt(k), body.top);
    return cells[k] === UNKNOWN ? { v: Math.min(v, UNKNOWN_SPEED), unknown: true, dark: true } : { v };
  });
  return { way, tiles: length(line), gap: dist(line.at(-1)!, target), banned, ends, there: false };
}

const length = (l: Pos[]) => l.reduce((s, p, i) => s + (i ? dist(l[i - 1]!, p) : 0), 0);

/** Makes the way go straight through each gap between pipe ends, LEAD tiles before and behind it where that is open. Changes path; the points of it that have to stay. */
function leads(path: Pos[], off: (p: Pos) => number, open: (p: Pos) => boolean): Pos[] {
  const out: Pos[] = [], tight = path.map((p) => off(p) < BETWEEN);
  const free = (a: Pos, b: Pos) => { const n = Math.ceil(dist(a, b) * 2); for (let t = 0; t <= n; t++) if (!open({ x: a.x + ((b.x - a.x) * t) / (n || 1), y: a.y + ((b.y - a.y) * t) / (n || 1) })) return false; return true; };
  let last = 0; // the last point that has to stay
  for (let s = 1; s < path.length; s++) {
    if (!tight[s]) continue;
    let e = s, m = s;
    while (e + 1 < path.length && tight[e + 1]) if (off(path[++e]!) < off(path[m]!)) m = e;
    const c = path[m]!, a = path[m - 1]!, b = path[m + 1] ?? c, d = { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) };
    out.push(c);
    let end = m;
    for (const dir of [-1, 1]) for (let i = LEAD; i > 0; i--) {
      const to = m + dir * i, next = path[to + dir], p = { x: c.x + dir * i * d.x, y: c.y + dir * i * d.y };
      if (to <= last || to >= path.length || !free(c, p) || (next && !free(p, next))) continue;
      for (let j = 1; j <= i; j++) out.push((path[m + dir * j] = { x: c.x + dir * j * d.x, y: c.y + dir * j * d.y }));
      if (dir > 0) end = to;
      break;
    }
    for (let i = s; i <= e; i++) if (!out.includes(path[i]!)) out.push(path[i]!);
    last = Math.max(end, e); s = last;
  }
  return out;
}

/** Straight pieces where the cut has as much room as what it replaces (more than 5 tiles are not asked for), and leads through the dark only where that did.
 *  off: tiles to the nearest pipe end, to which no cut comes nearer than what it replaces. stay: points no cut leaves out. */
function pull(path: Pos[], room: (p: Pos) => number, dark: (p: Pos) => boolean, off: (p: Pos) => number, stay: Pos[]): Pos[] {
  const out = [path[0]!];
  for (let n = 0; n < path.length - 1;) {
    let next = n + 1, need = 5, beside = 5, blind = false;
    for (let m = n + 1; m <= Math.min(path.length - 1, n + 90); m++) {
      if (beside < TIGHT && off(path[m - 1]!) >= TIGHT) break; // out of the tight start: a cut on from here would lead through any gap as tight
      if (m > n + 1 && stay.includes(path[m - 1]!)) break;
      need = Math.min(need, room(path[m]!));
      beside = Math.min(beside, off(path[m]!));
      blind ||= dark(path[m]!);
      const a = path[n]!, b = path[m]!, steps = Math.ceil(dist(a, b) * 2);
      let free = true;
      for (let t = 1; t < steps && free; t++) { const p = { x: a.x + ((b.x - a.x) * t) / steps, y: a.y + ((b.y - a.y) * t) / steps }; free = room(p) >= need && off(p) >= beside && (blind || !dark(p)); }
      if (free) next = m;
    }
    out.push(path[next]!);
    n = next;
  }
  return out;
}

/** The line in steps of about 1 tile with its corners rounded where there is room. stay: points it goes on leading through. */
export function smooth(corners: Pos[], room: (p: Pos) => number, stay: Pos[] = []): Pos[] {
  const line = [corners[0]!, ...corners.slice(1).flatMap((b, i) => {
    const a = corners[i]!, n = Math.max(1, Math.round(dist(a, b)));
    return Array.from({ length: n }, (_, t) => ({ x: a.x + ((b.x - a.x) * (t + 1)) / n, y: a.y + ((b.y - a.y) * (t + 1)) / n }));
  })];
  const need = line.map((p) => (stay.some((q) => dist(p, q) < 0.75) ? Infinity : Math.min(4, room(p))));
  for (let round = 0; round < 40; round++) for (let i = 1; i < line.length - 1; i++) {
    const a = line[i - 1]!, b = line[i + 1]!, p = line[i]!, q = { x: p.x / 2 + (a.x + b.x) / 4, y: p.y / 2 + (a.y + b.y) / 4 };
    if (room(q) >= need[i]!) line[i] = q;
  }
  return line;
}

/** The speed at each point: what the room and the curve there allow, and slow enough before what comes; it ends standing. */
export function speeds(line: Pos[], body: Body, here: (p: Pos) => { v: number; unknown?: boolean }): Way[] {
  const way = line.map((p) => ({ ...p, ...here(p) })) as Way[];
  const heading = (a: Pos, b: Pos) => Math.atan2(b.y - a.y, b.x - a.x);
  for (let i = 1; i < way.length - 1; i++) {
    const a = way[Math.max(0, i - 3)]!, p = way[i]!, b = way[Math.min(way.length - 1, i + 3)]!;
    const bend = Math.abs(wrap(heading(p, b) - heading(a, p))), run = (dist(a, p) + dist(p, b)) / 2;
    if (bend > 0.02) p.v = Math.min(p.v, Math.max(3, (body.turn * run) / bend));
  }
  if (way.length) way[way.length - 1]!.v = 0;
  for (let i = way.length - 2; i >= 0; i--) way[i]!.v = Math.min(way[i]!.v, Math.sqrt(way[i + 1]!.v ** 2 + 2 * body.brake * dist(way[i]!, way[i + 1]!)));
  return way;
}

/** An angle in -pi..pi. */
export const wrap = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
