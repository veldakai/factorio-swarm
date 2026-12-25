// What is solid for a car and what for a walker: the Lua reads run in a real interpreter over a surface that filters by
// collision mask as the game does (masks of 2.1.28). Then the way round rows of pipe ends, and the name of what was hit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { CAR, planDrive, readGround, TANK, type Drive } from '../../src/drive-path.ts';
import { driveWay, touched } from '../../src/drive.ts';
import { aheadOf } from '../../src/tank.ts';
import { BLOCK, readBlock, type ReadBlock } from '../../src/wayfind.ts';
import { SimCar } from './drive-sim.ts';

type Pos = { x: number; y: number };
const hasLua = (() => { try { execFileSync('lua', ['-v'], { timeout: 5000 }); return true; } catch { return false; } })();

// ---------- the reads ----------

const BUILDING = ['item', 'meltable', 'object', 'player', 'water_tile', 'is_object', 'is_lower_object'], BELT = ['floor', 'meltable', 'object', 'transport_belt', 'water_tile'];
const MASKS: Record<string, string[]> = {
  car: ['player', 'car', 'train', 'is_object'], 'pipe-to-ground': ['item', 'meltable', 'floor', 'car', 'water_tile', 'transport_belt', 'is_lower_object'], pipe: BUILDING,
  'transport-belt': BELT, 'underground-belt': BELT, 'straight-rail': ['floor', 'item', 'object', 'rail', 'water_tile', 'is_lower_object'], 'rail-signal': ['floor', 'item', 'rail', 'water_tile', 'is_lower_object'],
  'heat-pipe': ['floor', 'meltable', 'object', 'water_tile', 'is_lower_object'], 'offshore-pump': ['is_lower_object', 'is_object', 'object', 'train'], locomotive: ['train'],
  gate: ['item', 'meltable', 'object', 'player', 'train', 'water_tile', 'is_object', 'is_lower_object'],
};
/** half: of its box, in tiles. */
type Ent = Pos & { type: string; half?: [number, number]; speed?: number; height?: number };
const HALF: Record<string, [number, number]> = { 'pipe-to-ground': [0.29, 0.245], 'offshore-pump': [0.6, 0.67], locomotive: [0.6, 2.6], car: [0.7, 1] };
const luaOf = (v: unknown): string => (Array.isArray(v) ? '{' + v.map(luaOf).join(',') + '}' : v && typeof v === 'object' ? '{' + Object.entries(v).map(([k, x]) => '[' + JSON.stringify(k) + ']=' + luaOf(x)).join(',') + '}' : JSON.stringify(v));
const layers = (type: string) => Object.fromEntries((MASKS[type] ?? BUILDING).map((l) => [l, true]));

/** A bridge whose Lua sees these things; the player sits in the car when it is given. */
const surface = (ents: Ent[], car?: Pos & { orientation: number }) => ({ raw: async (r: { code: string }) => {
  const args = JSON.parse(/\[==\[(.*?)\]==\]/s.exec(r.code)![1]!);
  const list = [...ents, ...(car ? [{ ...car, type: 'car', own: true }] : [])].map((e) => {
    const [w, h] = (e as Ent).half ?? HALF[e.type] ?? [0.4, 0.4];
    return { name: e.type, speed: 0, height: 0, ...e, layers: layers(e.type), position: { x: e.x, y: e.y }, bounding_box: { left_top: { x: e.x - w, y: e.y - h }, right_bottom: { x: e.x + w, y: e.y + h } } };
  });
  const out = execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `
local function enc(v) if type(v) == 'table' then local o = {} if #v > 0 then for _, x in ipairs(v) do o[#o+1] = enc(x) end return '[' .. table.concat(o, ',') .. ']' end
  for k, x in pairs(v) do o[#o+1] = string.format('%q', k) .. ':' .. enc(x) end return '{' .. table.concat(o, ',') .. '}' elseif type(v) == 'string' then return string.format('%q', v) end return tostring(v) end
helpers = {table_to_json = enc, json_to_table = function() return ${luaOf(args)} end}
defines = {render_mode = {game = 1}}
prototypes = {entity = {car = {collision_mask = {layers = ${luaOf(layers('car'))}}}}}
local force = {name = 'player', is_chunk_charted = function() return true end, is_chunk_visible = function() return true end}
local ents, vehicle = ${luaOf(list)}, nil
for _, e in ipairs(ents) do
  e.force = force
  if e.type == 'locomotive' then e.draw_data = {height = e.height} end
  if e.own then vehicle = e; e.prototype = {collision_box = {right_bottom = {x = 0.7, y = 1}}} end
end
-- A layer, a list of layers or a dictionary of layers: any one that both have.
local function meets(layers, m)
  if type(m) == 'string' then return layers[m] == true end
  for k, v in pairs(m) do if layers[type(k) == 'number' and v or k] then return true end end
  return false
end
local s = {find_tiles_filtered = function() return {} end, find_entities_filtered = function(q)
  local a, out = q.area or {{q.position.x - q.radius, q.position.y - q.radius}, {q.position.x + q.radius, q.position.y + q.radius}}, {}
  for _, e in ipairs(ents) do
    local b, kind = e.bounding_box, q.type == nil
    for _, t in ipairs(q.type or {}) do kind = kind or t == e.type end
    if kind and (not q.collision_mask or meets(e.layers, q.collision_mask)) and b.right_bottom.x > a[1][1] and b.left_top.x < a[2][1] and b.right_bottom.y > a[1][2] and b.left_top.y < a[2][2] then out[#out + 1] = e end
  end
  return out
end}
game = {get_player = function() return {surface = s, force = force, vehicle = vehicle, render_mode = 1} end}
local function read()
${r.code}
end
io.write(read())` });
  return { ok: true, result: out };
} }) as any;

const at = (s: string, x: number, y: number) => s[y * BLOCK + x];

test('a pipe end is solid for a car and open for a walker; belts, rails, signals and heat pipes are open for both', { skip: !hasLua }, async () => {
  const b = surface([{ type: 'pipe-to-ground', x: 5.5, y: 5.5 }, { type: 'transport-belt', x: 9.5, y: 5.5 }, { type: 'underground-belt', x: 11.5, y: 5.5 }, { type: 'straight-rail', x: 14, y: 6 }, { type: 'rail-signal', x: 17.5, y: 5.5 }, { type: 'heat-pipe', x: 20.5, y: 5.5 }, { type: 'pipe', x: 23.5, y: 5.5 }]);
  const car = await readGround(b, 't')(0, 0), foot = await readBlock(b, 't')(0, 0), row = (s: string) => [5, 9, 11, 14, 17, 20, 23].map((x) => at(s, x, 5)).join('');
  assert.equal(row(car), 'pbb0001');
  assert.equal(row(foot), '0000001');
  assert.equal([...car].filter((c) => c === '1' || c === 'p').length, 2, 'one tile each');
});

test('for a car: an offshore pump and a standing train are solid; a rolling train, one on an elevated rail, a gate and the own car are not', { skip: !hasLua }, async () => {
  const b = surface([{ type: 'offshore-pump', x: 5.5, y: 5.5 }, { type: 'locomotive', x: 12, y: 6 }, { type: 'locomotive', x: 20, y: 6, speed: 0.3 }, { type: 'locomotive', x: 28, y: 6, height: 3 }, { type: 'gate', x: 34.5, y: 5.5 }, { type: 'car', x: 40.5, y: 5.5 }, { type: 'car', x: 50.5, y: 5.5 }]);
  const s = await readGround(b, 't', { x: 40.5, y: 5.5 })(0, 0);
  assert.equal([5, 12, 20, 28, 34, 40, 50].map((x) => at(s, x, 5)).join(''), '1100001');
});

test('what lies before the vehicle: a pipe end is there, belts and what is overhead are not', { skip: !hasLua }, async () => {
  const things: Ent[] = [{ type: 'pipe-to-ground', x: 14.5, y: 10.5 }, { type: 'transport-belt', x: 12.5, y: 10.5 }, { type: 'locomotive', x: 16, y: 10.5, height: 3 }];
  const l = await aheadOf(surface(things, { x: 10.5, y: 10.5, orientation: 0.25 }), 't', 20);
  assert.deepEqual(l.map((e) => [e.name, e.own]), [['pipe-to-ground', true]]);
});

test('what it touches: the thing right before the vehicle, not one behind, beside, farther off or passable', { skip: !hasLua }, async () => {
  const pipe = (x: number, y: number): Ent => ({ type: 'pipe-to-ground', x, y }), east = { x: 10.5, y: 10.5, orientation: 0.25 };
  const name = (...e: Ent[]) => touched(surface(e, east), 't');
  assert.equal(await name(pipe(11.9, 10.5), { type: 'transport-belt', x: 11.5, y: 10.5 }), 'pipe-to-ground');
  assert.equal(await name({ type: 'pipe', x: 12.4, y: 10.5 }, pipe(11.9, 11)), 'pipe-to-ground'); // the nearer one
  for (const p of [pipe(9.1, 10.5), pipe(11, 12.5), pipe(13, 10.5)]) assert.equal(await name(p), undefined, JSON.stringify(p));
});

// ---------- the way ----------

/** Pipe ends and walls as the read gives them. */
const map = (end: (x: number, y: number) => boolean, wall: (x: number, y: number) => boolean = () => false): ReadBlock => async (bx, by) => {
  let s = '';
  for (let y = by * BLOCK; y < (by + 1) * BLOCK; y++) for (let x = bx * BLOCK; x < (bx + 1) * BLOCK; x++) s += wall(x, y) ? '1' : end(x, y) ? 'p' : '0';
  return s;
};
const ok = (d: Drive) => { assert.ok(d.ok, JSON.stringify(d)); return d; };
/** The tightest place of the way: tiles from its line to the middle of a solid tile. */
const tightest = (way: Pos[], solid: (x: number, y: number) => boolean) => {
  let least = Infinity;
  for (const p of way.slice(1)) for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) { const x = Math.floor(p.x) + i, y = Math.floor(p.y) + j; if (solid(x, y)) least = Math.min(least, Math.hypot(x + 0.5 - p.x, y + 0.5 - p.y)); }
  return least;
};

test('a row of pipe ends with gaps of one tile is driven round, from afar and from right beside it', async () => {
  const row = (x: number, y: number) => x === 3 && Math.abs(y) <= 30 && y % 2 === 0;
  for (const body of [CAR, TANK]) for (const x of [-40.5, 0.5, 1.5, 2.5]) {
    const d = ok(await planDrive(map(row), { x, y: 0.5 }, { x: 150.5, y: 0.5 }, body));
    assert.ok(d.gap <= 8, String(d.gap));
    const cross = d.way.find((p) => p.x > 3 && p.x < 5)!;
    assert.ok(Math.abs(cross.y) > 31, 'from ' + x + ' it goes through the row at ' + cross.y);
  }
});

test('a start and a target right beside pipe ends are no refusal, nor is a car shut in by them; none is driven over', { skip: !hasLua }, async () => {
  const ends = [[1, 0], [0, 2], [-1, -1], [75, 0], [151, 0], [149, 1], [150, -2]], solid = (x: number, y: number) => ends.some((e) => e[0] === x && e[1] === y);
  const read = readGround(surface(ends.map(([x, y]) => ({ type: 'pipe-to-ground', x: x! + 0.5, y: y! + 0.5 }))), 't');
  const d = ok(await planDrive(read, { x: 0.5, y: 0.5 }, { x: 150.5, y: 0.5 }, CAR));
  assert.ok(d.gap <= 8, String(d.gap));
  assert.ok(tightest(d.way.slice(5), solid) > 1.4);
  const ring = (x: number, y: number) => Math.max(Math.abs(x), Math.abs(y)) === 4 && (x + y) % 2 === 0;
  ok(await planDrive(map(ring), { x: 0.5, y: 0.5 }, { x: 150.5, y: 0.5 }, CAR));
});

/** Rows of pipe ends in a square, r tiles from its middle, with so many free tiles between them. */
const square = (r: number, gap: number, cx = 0) => (x: number, y: number) => {
  const i = x - cx, side = (a: number, b: number) => Math.abs(a) === r && Math.abs(b) <= r && ((b + r) % (gap + 1) === 0 || b === r);
  return side(i, y) || side(y, i);
};
const FROM = { x: 0.5, y: 0.5 }, FAR_OFF = { x: 150.5, y: 0.5 };
/** It passes the pipe ends slowly and with the room that the gap gives: 1 tile to the middle of each end, 1.5 where two tiles are free. */
const passes = (d: Drive, end: (x: number, y: number) => boolean, gap: number, what: string) => {
  const { way, narrow } = ok(d), least = tightest(way, end);
  assert.equal(narrow, true, what);
  assert.ok(least >= (gap === 1 ? 0.99 : 1.45) && least < 2, `${what}: ${least} tiles`);
  for (const p of way) if (tightest([p, p], end) < 1.6) assert.ok(p.v <= 2, `${what}: ${p.v} tiles/s at ${p.x},${p.y}`);
};

test('shut in by pipe ends 6, 8 or 12 tiles off: the car goes between them where 1 tile is free, the tank where 2 are', async () => {
  for (const r of [6, 8, 12]) for (const [body, gap] of [[CAR, 1], [CAR, 2], [TANK, 2]] as const) {
    const end = square(r, gap), d = ok(await planDrive(map(end), FROM, FAR_OFF, body)), what = `${body === CAR ? 'car' : 'tank'}, ${r} off, ${gap} free`;
    assert.ok(d.gap <= 8, `${what}: ${d.gap} left`);
    passes(d, end, gap, what);
  }
});

test('a yard with walls and pipe ends in its only opening, 20 tiles off', async () => {
  const wall = (x: number, y: number) => Math.max(Math.abs(x), Math.abs(y)) === 20 && !(x === 20 && Math.abs(y) <= 6);
  for (const [body, gap] of [[CAR, 1], [CAR, 2], [TANK, 2]] as const) {
    const end = (x: number, y: number) => x === 20 && Math.abs(y) <= 6 && (y + 6) % (gap + 1) === 0, d = ok(await planDrive(map(end, wall), FROM, FAR_OFF, body));
    assert.ok(d.gap <= 8, String(d.gap));
    passes(d, end, gap, `${gap} free`);
    assert.ok(tightest(d.way, wall) >= 1.4);
  }
});

test('a target shut in by pipe ends is driven to; one tile farther off than wanted is no reason to go between them', async () => {
  for (const r of [6, 8, 12]) for (const [body, gap] of [[CAR, 1], [CAR, 2], [TANK, 2]] as const) {
    const end = square(r, gap, 150), d = ok(await planDrive(map(end), FROM, FAR_OFF, body, [], 1.5));
    assert.ok(d.gap <= 3, `${r} off, ${gap} free: ${d.gap} left`);
    passes(d, end, gap, `${r} off, ${gap} free`);
  }
  const near = ok(await planDrive(map(square(6, 1, 150)), FROM, FAR_OFF, CAR));
  assert.equal(near.narrow, undefined);
  assert.ok(near.gap <= 9 && tightest(near.way, square(6, 1, 150)) >= 1.9);
});

test('no gap wide enough: refused, and the reason names the pipe ends; it does not where none is in the way', async () => {
  const reason = async (read: ReadBlock, body = CAR) => String((await planDrive(read, FROM, FAR_OFF, body) as { reason?: string }).reason);
  assert.match(await reason(map(square(8, 0))), /no way for a car: .*the ends of underground pipes close it/);
  assert.match(await reason(map(square(8, 1)), TANK), /the ends of underground pipes close it/);
  assert.match(await reason(map(() => false, square(8, 0))), /trees or buildings close it/);
  assert.match(await reason(map(() => false, square(8, 1))), /trees or buildings close it/, 'a gap of one tile between buildings stays closed');
});

test('a gate 1 or 2 tiles wide right beside the start is driven through, not round', async () => {
  for (const wide of [1, 2]) {
    const wall = (x: number, y: number) => x === 3 && Math.abs(y) <= 60 && !(y >= 0 && y < wide), d = ok(await planDrive(map(() => false, wall), FROM, FAR_OFF, CAR));
    assert.ok(d.tiles < 150, `${wide} wide: ${d.tiles} tiles`);
  }
});

test('driven in the simulation: out between pipe ends with 2 tiles free, nothing touched, no key held', async () => {
  for (const [name, body] of [['car', CAR], ['tank', TANK]] as const) for (const r of [6, 8, 12]) for (const heading of name === 'car' ? [1.57, 2, 4] : [1.57, 2]) {
    const end = square(r, 2), car = new SimCar({ solid: () => false, ends: end, name, ...(name === 'tank' ? { rot: 0.0035, brake: 0.00114 } : {}) }, FROM, heading), h = car.hands();
    const run = await driveWay(h, ok(await planDrive(map(end), FROM, { x: 60.5, y: 20.5 }, body)).way, { maxMs: 60_000, pause: car.pause });
    assert.deepEqual([run.ok, run.crashes, car.hits, car.down.size], [true, 0, 0, 0], `${name}, ${r} off, heading ${heading}: ${run.reason} at ${car.x},${car.y}`);
  }
});

// ---------- what was hit ----------

test('a crash names the pipe end it ran into, a car that stands against one too; a look that fails is told', async () => {
  const run = async (wall: number, look: () => unknown) => {
    const car = new SimCar({ solid: (x) => x === wall }, { x: 0.5, y: 0.5 }, Math.PI / 2), h = car.hands(), raw = h.bridge.raw;
    h.bridge.raw = async (r: any) => (r.code.includes('A.gap') ? { ok: true, result: JSON.stringify(look()) } : raw(r));
    const way = Array.from({ length: 120 }, (_, x) => ({ x: x + 0.5, y: 0.5, v: 20 }));
    return { r: await driveWay(h, way, { maxMs: 60_000, pause: car.pause }), car };
  };
  const pipe = () => ({ name: 'pipe-to-ground' });
  const { r, car } = await run(60, pipe);
  assert.deepEqual([r.ok, r.reason, r.hit, r.again, r.crashes], [false, 'ran into a pipe-to-ground', 'a pipe-to-ground', true, 1]);
  assert.equal(car.down.size, 0);
  assert.equal((await run(1, pipe)).r.reason, 'did not move against a pipe-to-ground');
  assert.equal((await run(60, () => ({ name: 'offshore-pump' }))).r.reason, 'ran into an offshore-pump');
  assert.equal((await run(60, () => ({}))).r.reason, 'ran into something');
  const failed = await run(60, () => { throw new Error('no answer'); });
  assert.deepEqual([failed.r.reason, failed.r.crashes, failed.car.down.size], ['ran into something (what it was could not be read: no answer)', 1, 0]);
});
