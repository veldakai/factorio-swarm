// Unit: which drills count as empty, and where move_drills puts them, on drawn fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { Bridge } from '../../src/bridge.ts';
import { DRILLS, DRY_DRILLS, dugAt, emptyFields, EMPTY, LINE_MS, LINE_ORES, MAX_BELTS, noteDug, readDrills, type DrillSeen } from '../../src/dry-drills.ts';
import { Memory } from '../../src/memory.ts';
import { groundOf, LAVA, TAKEN, BELTS } from '../../src/routines/belt-route.ts';
import { emptyGroup, MIN_MINUTES, planMove, strangeLine, unfinishedMoves, POLES, type MoveLook, type MovePlan, type SeenBelt, type SeenDrill } from '../../src/routines/move-drills.ts';
import { vec, type Dir } from '../../src/build.ts';

const X = -50, Y = -50, S = 100;
const cell = (x: number, y: number) => (Math.floor(y) - Y) * S + Math.floor(x) - X;
type Draw = { ore: (x: number, y: number) => number; other?: (x: number, y: number) => boolean; blocked?: (x: number, y: number) => number; kind?: string; time?: number };
/** Ten empty drills on both sides of a belt that runs east at y 0 into a chest at x 20, small poles beside them. */
function field(o: Draw): MoveLook {
  const kind = o.kind ?? 'electric-mining-drill', size = DRILLS[kind]!.size, half = (size - 1) / 2;
  const l: MoveLook = { ground: groundOf(X, Y, S, S), ore: new Float64Array(S * S), other: new Uint8Array(S * S), drills: [], belts: [], poles: [], time: o.time ?? 1 };
  for (let x = X; x < X + S; x++) for (let y = Y; y < Y + S; y++) { l.ore[cell(x, y)] = o.ore(x, y); l.other[cell(x, y)] = o.other?.(x, y) ? 1 : 0; l.ground.cells[cell(x, y)] = o.blocked?.(x, y) ?? 0; }
  const start = 19 - 5 * size;
  for (let x = start; x < 20; x++) { l.belts.push({ name: 'transport-belt', type: 'transport-belt', x: x + 0.5, y: 0.5, direction: 'east' }); l.ground.cells[cell(x, 0)] = TAKEN | BELTS; }
  l.ground.cells[cell(20, 0)] = TAKEN;
  for (let i = 0; i < 5; i++) for (const s of [-1, 1]) {
    const x = start + i * size + half + 0.5, y = 0.5 + s * (half + 1);
    l.drills.push({ name: kind, x, y, drop: { x: Math.floor(x), y: 0 }, status: EMPTY, carries: ['coal'], digs: true });
    for (let a = -half; a <= half; a++) for (let b = -half; b <= half; b++) l.ground.cells[cell(x + a, y + b)] = TAKEN;
  }
  for (let x = start; x < 20; x += 6) { const y = -size - 0.5; l.poles.push({ name: 'small-electric-pole', x: x + 0.5, y }); l.ground.cells[cell(x, y)] = TAKEN; }
  return l;
}
const wishOf = (l: MoveLook, bag: Record<string, number>) => { const g = emptyGroup(l, 'coal', { x: 10, y: 0 }); return { kind: g.drills[0]!.name, count: g.drills.length, drops: g.drills.map((d) => d.drop), leave: g.drills.map((d) => ({ x: d.x, y: d.y })), bag }; };
const BAG = { 'transport-belt': 200, 'small-electric-pole': 40 };
const plan = (l: MoveLook, bag: Record<string, number> = BAG): MovePlan => { const r = planMove(l, wishOf(l, bag)); assert.ok(r.ok, JSON.stringify(r)); return r.plan; };

/** Parts overlap nothing, every drill drops on a new belt, digs only its ore, has power from the old network, and the belts lead to the old one. */
function sound(l: MoveLook, p: MovePlan): void {
  const taken = new Set<string>(), belts = new Map<string, Dir>(), left = new Set(l.drills.flatMap((d) => { const h = (DRILLS[d.name]!.size - 1) / 2, out = []; for (let a = -h; a <= h; a++) for (let b = -h; b <= h; b++) out.push(cell(d.x + a, d.y + b)); return out; }));
  const put = (x: number, y: number, what: string) => { const k = `${Math.floor(x)},${Math.floor(y)}`; assert.ok(!taken.has(k), `two parts on ${k} (${what})`); taken.add(k); assert.ok(left.has(cell(x, y)) || !(l.ground.cells[cell(x, y)]! & TAKEN), `${what} on taken ground ${k}`); };
  for (const b of p.belts) { put(b.x, b.y, b.name); belts.set(`${b.x},${b.y}`, b.direction!); }
  for (const d of p.drills) {
    const { size, reach } = DRILLS[d.name]!, h = (size - 1) / 2, v = vec(d.direction);
    for (let a = -h; a <= h; a++) for (let b = -h; b <= h; b++) put(d.x + a, d.y + b, d.name);
    assert.ok(belts.has(`${d.x + v.x * (h + 1)},${d.y + v.y * (h + 1)}`), `the drill at ${d.x},${d.y} drops on no new belt`);
    for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) assert.ok(!l.other[cell(d.x + a, d.y + b)], 'digs another ore');
    assert.ok(p.poles.some((q) => { const k = POLES[q.name]!; return Math.abs(q.x - d.x) < k.supply + size / 2 && Math.abs(q.y - d.y) < k.supply + size / 2; }), `the drill at ${d.x},${d.y} has no power`);
    assert.ok(d.minutes >= MIN_MINUTES, `${d.minutes} minutes under the drill at ${d.x},${d.y}`);
  }
  for (const q of p.poles) if (POLES[q.name]!.size === 1) put(q.x, q.y, q.name); else for (const a of [-0.5, 0.5]) for (const b of [-0.5, 0.5]) put(q.x + a, q.y + b, q.name);
  const net = new Set([...l.poles.slice(0, 1)] as { name: string; x: number; y: number }[]);
  for (const a of net) for (const q of [...l.poles, ...p.poles]) if (Math.hypot(a.x - q.x, a.y - q.y) <= Math.min(POLES[a.name]!.wire, POLES[q.name]!.wire)) net.add(q);
  for (const q of p.poles) assert.ok(net.has(q), `the pole at ${q.x},${q.y} is not in the old network`);
  // from the first belt of the plan on to the old line
  const old = new Set(l.belts.map((b) => `${b.x},${b.y}`)), byAt = new Map(p.belts.map((b) => [`${b.x},${b.y}`, b]));
  for (const b of p.belts) {
    let cur = b, n = 0;
    for (; n < 500; n++) {
      const v = vec(cur.direction!);
      let k = 1;
      if (cur.underground === 'input') while (k < 6 && byAt.get(`${cur.x + v.x * k},${cur.y + v.y * k}`)?.underground !== 'output') k++;
      const to = `${cur.x + v.x * k},${cur.y + v.y * k}`;
      if (old.has(to)) break;
      assert.ok(byAt.has(to), `the belt ends at ${cur.x},${cur.y}`);
      cur = byAt.get(to)!;
    }
    assert.ok(n < 500, 'the belt runs in a ring');
  }
}
const north = (x: number, y: number) => (x >= -12 && x <= 25 && y >= -30 && y <= -9 ? 3000 : 0);

test('ten drills with ore 9 tiles north of them: all go there, on one belt into the old one, with power', () => {
  const l = field({ ore: north }), p = plan(l);
  sound(l, p);
  assert.equal(p.drills.length, 10);
  assert.deepEqual(p.notes, []);
});

test('big drills, with medium poles and with big ones only: no small pole is asked for', () => {
  const l = field({ ore: (x, y) => (x >= -30 && x <= 40 && y >= -48 && y <= -12 ? 9000 : 0), kind: 'big-mining-drill' });
  for (const pole of ['medium-electric-pole', 'big-electric-pole']) {
    const p = plan(l, { 'turbo-transport-belt': 200, [pole]: 40 });
    sound(l, p);
    assert.equal(p.drills.length, 10);
    assert.deepEqual([...new Set(p.poles.map((q) => q.name))], [pole]);
  }
});

test('nothing of the kind of pole in the bag: medium ones are named, they need no wood', () => {
  const l = field({ ore: north }), p = plan(l, {});
  assert.deepEqual([...new Set(p.poles.map((q) => q.name))], ['medium-electric-pole']);
});

test('lava and a cliff inside the field are built round', () => {
  const lava = (x: number, y: number) => (x >= -2 && x <= 7 && y >= -24 && y <= -14 ? LAVA : x >= 14 && x <= 15 && y >= -20 && y <= -6 ? TAKEN : 0);
  const l = field({ ore: (x, y) => (lava(x, y) ? 0 : north(x, y)), blocked: lava }), p = plan(l);
  sound(l, p);
  assert.equal(p.drills.length, 10);
});

test('ground that would dig another ore too, and ground with a few minutes of ore, is no place', () => {
  const l = field({ ore: (x, y) => (y >= -14 && y <= -5 ? 20 : north(x, y)), other: (x, y) => x >= 5 && y < -5 }), p = plan(l);
  sound(l, p);
  assert.ok(p.drills.every((d) => d.x < 5 && d.y < -11), JSON.stringify(p.drills)); // each reaches the rich ground from y -15 on
});

test('exactly MIN_MINUTES of ore is enough, a little less is not', () => {
  // one drill of 5x5 tiles alone on a spot of 5x5: 30 a minute
  const one = (n: number) => { const l = field({ ore: (x, y) => (x >= 0 && x < 5 && y >= -20 && y < -15 ? n : 0) }); return planMove(l, { ...wishOf(l, BAG), count: 1 }); };
  assert.equal(one((MIN_MINUTES * 30) / 25).ok, true);
  assert.equal((one((MIN_MINUTES * 30) / 25 - 1) as { usedUp?: boolean }).usedUp, true);
});

test('a field used up says so', () => {
  const l = field({ ore: () => 0 }), r = planMove(l, wishOf(l, BAG));
  assert.ok(!r.ok && r.usedUp);
});

test('drills that still work, those under the fog and those of another belt or ore are left alone', () => {
  const l = field({ ore: north });
  l.drills[0]!.status = 'working'; l.drills[1]!.status = EMPTY; l.drills[1]!.hidden = true;
  for (const [y, ore] of [[14, 'coal'], [24, 'iron-ore']] as const) {
    l.drills.push({ ...l.drills[3]!, x: 5.5, y: y - 1.5, drop: { x: 5, y }, carries: [ore] } as SeenDrill);
    l.belts.push({ name: 'transport-belt', type: 'transport-belt', x: 5.5, y: y + 0.5, direction: 'east' } as SeenBelt);
  }
  const g = emptyGroup(l, 'coal', { x: 10, y: 0 });
  assert.equal(g.drills.length, 8);
  assert.equal(g.rest, 1);
});

const drill = (x: number, y: number, empty: boolean, o: Partial<DrillSeen> = {}): DrillSeen => ({ name: 'electric-mining-drill', x, y, drop: { x: Math.floor(x), y: 0 }, empty, ore: 'coal', ...o });
test('two empty drills of a field are work; one is only when half of its belt row is empty', () => {
  assert.equal(emptyFields([drill(0, 2, true), drill(3, 2, true), drill(6, 2, false), drill(9, 2, false), drill(12, 2, false)])[0]!.drills.length, 2);
  assert.equal(emptyFields([drill(0, 2, true), drill(3, 2, false), drill(6, 2, false)]).length, 0);
  assert.equal(emptyFields([drill(0, 2, true), drill(3, 2, false)])[0]!.of, 2); // exactly half
  assert.equal(emptyFields([drill(0, 2, true), drill(300, 2, true), drill(3, 2, false), drill(6, 2, false), drill(303, 2, false), drill(306, 2, false)]).length, 0); // two fields
  assert.equal(emptyFields([drill(0, 2, true, { ore: undefined }), drill(3, 2, true, { ore: undefined })]).length, 0); // nothing says what they dug
});

// ---------- which ore a line of belt is of ----------

test('a line of iron takes no copper drill, a mixed line and an unknown one none at all, and each says to check the belt', () => {
  const l = field({ ore: north }), near = { x: 10, y: 0 }, set = (carries: string[], dug?: string) => { for (const d of l.drills) { d.carries = carries; if (dug) d.dug = dug; else delete d.dug; } };
  const refused = (ore: string) => { const g = emptyGroup(l, ore, near); assert.equal(g.drills.length, 0); const s = strangeLine(ore, g.strange!); assert.match(s.next, /check what the belt feeds/); return s; };
  set(['iron-ore']);
  assert.match(refused('copper-ore').reason, /not of copper-ore alone: iron-ore is on it/);
  assert.equal(emptyGroup(l, 'iron-ore', near).drills.length, 10);
  assert.equal(emptyGroup(l, 'iron-ore', near).strange, undefined);
  set(['copper-ore', 'iron-ore']);
  for (const ore of ['iron-ore', 'copper-ore', 'coal']) assert.match(refused(ore).reason, /copper-ore and iron-ore are on it/);
  set([]);
  assert.match(refused('iron-ore').reason, /is not known/);
  set([], 'iron-ore');
  assert.equal(emptyGroup(l, 'iron-ore', near).drills.length, 10);
  refused('copper-ore');
  set(['copper-ore'], 'iron-ore');
  refused('copper-ore'); refused('iron-ore');
  // one drill that was seen digging tells it for the whole line
  set([]); l.drills[7]!.dug = 'iron-ore';
  assert.equal(emptyGroup(l, 'iron-ore', near).drills.length, 10);
});

/** A client that answers the look at the drills. */
const client = (a: object) => ({ raw: async () => ({ ok: true, result: JSON.stringify({ seen: [], hidden: {}, lines: [], surface: 'nauvis', tick: 5, ...a }) }) }) as unknown as Bridge;
const seen = <T extends object>(x: number, o: T) => ({ name: 'electric-mining-drill', x, y: 2, dx: Math.floor(x), dy: 0, ...o });

test('empty drills are of the ore of their line, else of what they were seen digging; else no field', async () => {
  const empties = [seen(1.5, { empty: true, line: 1 }), seen(4.5, { empty: true, line: 1 })], read = (lines: unknown, m = new Memory()) => readDrills(client({ seen: empties, lines }), 'a', [], m);
  assert.equal(emptyFields(await read([['iron-ore']]))[0]!.ore, 'iron-ore');
  assert.equal(emptyFields(await read([{}])).length, 0);
  assert.equal(emptyFields(await read([['copper-ore', 'iron-ore']])).length, 0);
  assert.equal(emptyFields(await readDrills(client({ seen: empties.map(({ line: _, ...d }) => d) }), 'a', [], new Memory())).length, 0, 'on no belt');
  const m = new Memory();
  await readDrills(client({ seen: [seen(1.5, { empty: false, ore: 'iron-ore' })] }), 'a', [], m);
  const later = new Memory(); // over a restart
  later.restore(JSON.parse(JSON.stringify(m.snapshot())));
  assert.deepEqual((await read([{}], later)).map((d) => d.ore), ['iron-ore', 'iron-ore']);
  assert.equal(emptyFields(await read([['copper-ore']], later)).length, 0, 'the line shows another ore than was dug for it');
});

test('what was dug on one planet is not known on another, and nothing is read for the wrong one', async () => {
  const m = new Memory();
  noteDug(m, [{ x: 1.5, y: 2, ore: 'iron-ore' }], { tick: 1, wall: 1 });
  const v = m.version;
  noteDug(m, [{ x: 1.5, y: 2, ore: 'iron-ore' }], { tick: 9, wall: 9 });
  assert.equal(m.version, v, 'nothing new is no reason to save');
  m.moveTo('vulcanus');
  assert.equal(dugAt(m, { x: 1.5, y: 2 }), undefined);
  await assert.rejects(readDrills(client({ seen: [seen(1.5, { empty: false, ore: 'coal' })] }), 'a', [], m), /are on nauvis/);
  assert.equal(dugAt(m, { x: 1.5, y: 2 }), undefined);
});

test('a move that was begun is known after a restart until it is done', () => {
  const m = new Memory(), s = { at: { x: 1, y: 2 }, wish: { kind: 'big-mining-drill' }, from: '10 big-mining-drill round 1, 2 without ore' };
  m.remember('move-drills', 'coal', s, { tick: 1, wall: 1 });
  const later = new Memory(); later.restore(JSON.parse(JSON.stringify(m.snapshot())));
  assert.deepEqual(unfinishedMoves(later), [{ ore: 'coal', at: s.at, kind: 'big-mining-drill', from: s.from }]);
  later.remember('move-drills', 'coal', { ...s, done: true }, { tick: 2, wall: 2 });
  assert.deepEqual(unfinishedMoves(later), []);
});

test('places where the drills share the ore down to less than MIN_MINUTES are named, those with just as much are not', () => {
  let named = 0;
  for (let n = 60; n < 400; n += 10) {
    const l = field({ ore: (x, y) => (north(x, y) ? n : 0) }), r = planMove(l, wishOf(l, BAG));
    if (!r.ok) continue;
    const poor = r.plan.drills.filter((d) => d.minutes < MIN_MINUTES), note = r.plan.notes.find((x) => /less than 60 minutes/.test(x));
    assert.equal(!!note, poor.length > 0);
    if (note) { named++; for (const d of poor) assert.ok(note.includes(`${d.x}, ${d.y} (${d.minutes})`), note); }
  }
  assert.ok(named > 0, 'no such place in any of the fields');
});

const skip = spawnSync('lua', ['-v']).status === 0 ? false : 'no lua on this machine';
type Piece = { x: number; y: number; on?: string[]; to: number[]; type?: string; pair?: number; fog?: boolean };
const t = (v: unknown): string => Array.isArray(v) ? `{${v.map(t).join(',')}}` : v && typeof v === 'object' ? `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${k}=${t(x)}`).join(',')}}` : JSON.stringify(v);
/** Runs a read's own Lua on a drawn line of belt: to names the pieces each runs into. */
function lua(code: string, belts: Piece[], drills: { x: number; y: number; empty: boolean; ore?: string; drop: [number, number] }[], args: string): any {
  const world = `local B, D = ${t(belts)}, ${t(drills)}
defines = {entity_status = {no_minable_resources = 1, working = 2}}
local ore = {type = 'resource'}
prototypes = {entity = {['iron-ore'] = ore, ['copper-ore'] = ore, ['iron-plate'] = nil, ['iron-chest'] = {type = 'container'}}}
local F = {name = 'player'}
function F.is_chunk_charted() return true end
function F.is_chunk_visible(_, c) for _, b in ipairs(B) do if b.fog and math.floor(b.x / 32) == c[1] and math.floor(b.y / 32) == c[2] then return false end end return true end
local E = {}
for i, b in ipairs(B) do E[i] = {unit_number = i, type = b.type or 'transport-belt', force = F, position = {x = b.x + 0.5, y = b.y + 0.5}, belt_neighbours = {inputs = {}, outputs = {}},
  get_max_transport_line_index = function() return 1 end, get_transport_line = function() return {get_contents = function() local l = {} for k, n in ipairs(b.on or {}) do l[k] = {name = n} end return l end} end} end
for i, b in ipairs(B) do for _, j in ipairs(b.to) do table.insert(E[i].belt_neighbours.outputs, E[j]) table.insert(E[j].belt_neighbours.inputs, E[i]) end if b.pair then E[i].underground_belt_neighbour = E[b.pair] end end
local S = {name = 'nauvis'}
function S.find_entities_filtered(q)
  local l = {}
  if q.type == 'resource' then error('no read of the ground') end
  if q.position then for i, b in ipairs(B) do if b.x == math.floor(q.position[1]) and b.y == math.floor(q.position[2]) then l[#l + 1] = E[i] end end return l end
  for _, d in ipairs(D) do l[#l + 1] = {name = 'electric-mining-drill', position = {x = d.x, y = d.y}, drop_position = {x = d.drop[1] + 0.5, y = d.drop[2] + 0.3}, status = d.empty and 1 or 2, mining_target = d.ore and {name = d.ore} or nil} end
  return l
end
game = {tick = 7, get_player = function() return {force = F, surface = S} end}
local function json(v)
  if type(v) ~= 'table' then return type(v) == 'string' and string.format('%q', v) or tostring(v) end
  local o = {}
  if #v > 0 then for _, x in ipairs(v) do o[#o + 1] = json(x) end return '[' .. table.concat(o, ',') .. ']' end
  for k, x in pairs(v) do o[#o + 1] = '"' .. k .. '":' .. json(x) end
  return '{' .. table.concat(o, ',') .. '}'
end
helpers = {table_to_json = json}
local A = ${args}
`;
  const r = spawnSync('lua', ['-e', `${world}local function run() ${code}\nend print(run())`], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
/** A belt east from x 0; the first drops of the row are empty, iron lies farther on, past an underground. */
const LINE: Piece[] = [{ x: 0, y: 0, to: [2] }, { x: 1, y: 0, to: [3] }, { x: 2, y: 0, to: [], type: 'underground-belt', pair: 4 }, { x: 6, y: 0, to: [5], type: 'underground-belt', pair: 3 }, { x: 7, y: 0, to: [], on: ['iron-ore', 'iron-plate'] }];
const twoEmpty = [{ x: 0.5, y: 2, empty: true, drop: [0, 0] as [number, number] }, { x: 1.5, y: 2, empty: true, drop: [1, 0] as [number, number] }];

test('the Lua: an empty drop tile takes the ore of the whole line, up and down it and through an underground, and never looks at the ground', { skip }, () => {
  const args = "{player = 'a', names = {}, known = {}}", ores = (belts: Piece[], drills: Parameters<typeof lua>[2] = twoEmpty) => { const r = lua(DRY_DRILLS, belts, drills, args); return r.lines[r.seen[0].line - 1]; };
  assert.deepEqual(ores(LINE), ['iron-ore']);
  const bare = LINE.map(({ on: _, ...b }) => b);
  assert.deepEqual(ores(bare), {});
  assert.deepEqual(ores(bare, [...twoEmpty, { x: 7.5, y: 2, empty: false, ore: 'iron-ore', drop: [7, 0] }]), ['iron-ore'], 'a drill that works there tells it too');
  assert.deepEqual(ores([...LINE, { x: 1, y: 1, to: [2], on: ['copper-ore'] }]), ['copper-ore', 'iron-ore'], 'a belt that joins from the side');
  assert.deepEqual(ores([...LINE, { x: 9, y: 9, to: [], on: ['copper-ore'] }]), ['iron-ore'], 'another belt');
  assert.deepEqual(ores(LINE.map((b, i) => (i === 4 ? { ...b, x: 40, fog: true } : b))), {}, 'under the fog no load is seen');
  assert.deepEqual(lua(LINE_ORES, LINE, [], "{player = 'a', at = {{x = 0, y = 0}, {x = 30, y = 30}}}").ores, ['iron-ore']);
});

/** A client that runs the look on a drawn world; walks: how many lines each look followed. */
function drawn(world: { belts: Piece[]; drills: Parameters<typeof lua>[2] }) {
  const walks: number[] = [];
  return { walks, bridge: { raw: async (q: { code: string }) => {
    const [, args, code] = /^local A = helpers\.json_to_table\(\[==\[(.*)\]==\]\)\n([\s\S]*)$/.exec(q.code)!, r = lua(code!, world.belts, world.drills, t(JSON.parse(args!)));
    walks.push(Array.isArray(r.lines) ? r.lines.length : 0);
    return { ok: true, result: JSON.stringify(r) };
  } } as unknown as Bridge };
}

test('a line of belt is followed once in 10 minutes: the next look follows only what is new, and none when the known drills are forgotten', { skip }, async (c) => {
  c.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const world = { belts: [...LINE, { x: 0, y: 9, to: [], on: ['copper-ore'] }], drills: [...twoEmpty] }, { bridge, walks } = drawn(world), ores = (l: DrillSeen[]) => l.map((d) => d.ore);
  const first = await readDrills(bridge, 'a');
  assert.deepEqual([ores(first), walks], [['iron-ore', 'iron-ore'], [1]]);
  let known = await readDrills(bridge, 'a', first);
  assert.deepEqual([ores(known), walks], [['iron-ore', 'iron-ore'], [1, 0]]);
  world.drills.push({ x: 0.5, y: 11, empty: true, drop: [0, 9] });
  c.mock.timers.tick(LINE_MS - 1);
  known = await readDrills(bridge, 'a', known);
  assert.deepEqual([ores(known), walks], [['iron-ore', 'iron-ore', 'copper-ore'], [1, 0, 1]], 'only the new tile');
  c.mock.timers.tick(1);
  known = await readDrills(bridge, 'a', known);
  assert.deepEqual([ores(known), walks.at(-1)], [['iron-ore', 'iron-ore', 'copper-ore'], 1], 'the first line again, the new one not yet');
  await readDrills(bridge, 'a', known);
  assert.equal(walks.at(-1), 0);
  await readDrills(bridge, 'a', []); // what a change of planet leaves
  assert.equal(walks.at(-1), 2);
});

test('what a new drill shows of a line counts for the drills whose line was kept', { skip }, async () => {
  const bare = LINE.map(({ on: _, ...b }) => b), world = { belts: bare, drills: [twoEmpty[0]!] as Parameters<typeof lua>[2] }, { bridge, walks } = drawn(world), m = new Memory();
  noteDug(m, [{ x: 0.5, y: 2, ore: 'iron-ore' }, { x: 1.5, y: 2, ore: 'copper-ore' }], { tick: 1, wall: 1 });
  let known = await readDrills(bridge, 'a', [], m);
  assert.deepEqual(known.map((d) => d.ore), ['iron-ore']);
  world.drills = [...twoEmpty];
  known = await readDrills(bridge, 'a', known, m);
  assert.deepEqual(known.map((d) => d.ore), [undefined, undefined], 'one line, two ores');
  // a working drill put on a kept tile, with nothing followed
  world.belts = LINE; world.drills = [...twoEmpty];
  known = await readDrills(bridge, 'a');
  world.drills = [...twoEmpty, { x: 0.5, y: -2, empty: false, ore: 'copper-ore', drop: [0, 0] }];
  assert.deepEqual((await readDrills(bridge, 'a', known)).map((d) => d.ore), [undefined, undefined, 'copper-ore']);
  assert.deepEqual(walks, [1, 1, 1, 0]);
});

test('a line that was not followed to its end is of an unknown ore: 3000 belts are followed, 3001 are not', { skip }, async () => {
  const belts = (n: number, end?: string): Piece[] => Array.from({ length: n }, (_, i) => ({ x: i, y: 0, to: i + 1 < n ? [i + 2] : [], ...(i === 0 ? { on: ['iron-ore'] } : i === n - 1 && end ? { on: [end] } : {}) }));
  const ends = (n: number) => [twoEmpty[0]!, { x: n - 0.5, y: 2, empty: true, drop: [n - 1, 0] as [number, number] }];
  const ores = async (n: number, end?: string) => (await readDrills(drawn({ belts: belts(n, end), drills: ends(n) }).bridge, 'a')).map((d) => d.ore);
  assert.deepEqual(await ores(MAX_BELTS), ['iron-ore', 'iron-ore']);
  assert.deepEqual(await ores(MAX_BELTS + 1), [undefined, undefined]);
  assert.deepEqual(await ores(MAX_BELTS + 1, 'copper-ore'), [undefined, undefined]);
  assert.deepEqual(await ores(MAX_BELTS + 100, 'copper-ore'), [undefined, undefined], 'nor is the rest of it a line of its own');
  // nothing on the belts followed: still not known, whatever its drills dug
  const m = new Memory(), bare = belts(MAX_BELTS + 1).map(({ on: _, ...b }) => b);
  noteDug(m, [{ x: 0.5, y: 2, ore: 'iron-ore' }], { tick: 1, wall: 1 });
  for (const memory of [undefined, m]) assert.equal((await readDrills(drawn({ belts: bare, drills: [twoEmpty[0]!] }).bridge, 'a', [], memory))[0]!.ore, undefined);
  // the last look of move_drills refuses it too
  const last = lua(LINE_ORES, belts(MAX_BELTS + 1), [], "{player = 'a', at = {{x = 0, y = 0}}}").ores as string[];
  assert.ok(last.some((x) => x !== 'iron-ore'));
});
