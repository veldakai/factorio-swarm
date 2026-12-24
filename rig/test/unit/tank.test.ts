// The hands in a tank against fakes: what is shot at and what is not, the order of keys and mouse, that every key comes up when a
// look fails, a circle round what stands in the way in the driving simulation, and the refusals.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { inputStop, stoppable } from '../../src/cancel.ts';
import type { Step } from '../../src/bridge.ts';
import { readGround, TANK } from '../../src/drive-path.ts';
import { chooseGun, chooseShot, circle, CROWD_COUNT, gunner, LINE, loadTank, onLine, planCircle, REACH, readSight, readTank, repairTank, RUN, shootFrom, shootWhileDriving, shuttle, unstick, wideView, type Box, type Foe, type Sight } from '../../src/tank.ts';
import { SimCar, type World } from './drive-sim.ts';
import { hasLua } from './lua-fake.ts';

const guns = (shells = 50, rounds = 1000) => [{ slot: 1, gun: 'tank-cannon', ammo: 'cannon-shell', count: shells, rounds: shells }, { slot: 2, gun: 'tank-machine-gun', ammo: 'piercing-rounds-magazine', count: Math.ceil(rounds / 10), rounds }, { slot: 3, gun: 'tank-flamethrower', ammo: null, count: 0, rounds: 0 }];
const sight = (o: Partial<Sight> = {}): Sight => ({ tick: 100, position: { x: 0, y: 0 }, zoom: 0.28, density: 1, render_mode: 'game', half: { x: 71, y: 40 }, health: 2000, maxHealth: 2000, slot: 1, guns: guns(), foes: [], own: [], ...o });
const foe = (name: string, x: number, y: number, kind = 'unit'): Foe => ({ name, kind, x, y, distance: Math.hypot(x, y) });
const nest = (x: number, y: number) => foe('biter-spawner', x, y, 'unit-spawner');
const turret = (x: number, y: number): Box => ({ name: 'gun-turret', x0: x - 0.7, y0: y - 0.7, x1: x + 0.7, y1: y + 0.7 });
const O = { x: 0, y: 0 };

test('a shell line: own things between and just behind the target count, those beside, behind the tank and far behind the target do not', () => {
  const to = { x: 27, y: 0 };
  assert.equal(onLine(O, to, [turret(14, 0)])?.name, 'gun-turret');
  assert.ok(onLine(O, to, [turret(28.5, 0)]));
  assert.equal(onLine(O, to, [turret(31, 0), turret(-3, 0)]), undefined);
  assert.ok(onLine(O, to, [turret(14, 0.7 + LINE - 0.01)]));
  assert.equal(onLine(O, to, [turret(14, 0.7 + LINE)]), undefined, 'exactly at the distance it is free');
  assert.deepEqual(onLine(O, { x: 20, y: 20 }, [turret(15, 15), turret(6, 6)]), turret(6, 6), 'the first one is named');
});

test('what is shot at: a crowd by machine gun, a spawner by cannon with fewer biters, another mark when the first is behind an own turret', () => {
  const biters = (n: number) => Array.from({ length: n }, (_, i) => foe('medium-biter', 10 + i, 5));
  assert.equal((chooseShot(sight({ foes: [nest(27, 0), ...biters(CROWD_COUNT)] }), O) as any).gun, 'machine gun');
  assert.deepEqual(chooseShot(sight({ foes: [nest(27, 0), ...biters(CROWD_COUNT - 1)] }), O), { gun: 'cannon', at: { x: 27, y: 0 }, name: 'biter-spawner' });
  const two = sight({ foes: [nest(22, 0), nest(0, 25)], own: [turret(10, 0)] });
  assert.deepEqual((chooseShot(two, O) as any).at, { x: 0, y: 25 });
  assert.match((chooseShot(two, O, { at: { x: 22, y: 0 } }) as any).hold, /your gun-turret at 10,0 stands on the line/);
  assert.match((chooseShot({ ...two, own: [{ ...turret(10, 0), name: 'character' }] }, O, { at: { x: 22, y: 0 } }) as any).hold, /a teammate/);
  assert.ok('hold' in chooseShot(sight({ foes: [nest(25, 0)], crowded: true }), O), 'own things that were not all read stop the cannon');
  assert.ok('gun' in chooseShot(sight({ foes: [nest(REACH.cannon, 0)] }), O));
  assert.match((chooseShot(sight({ foes: [nest(REACH.cannon + 0.1, 0)] }), O) as any).hold, /no spawner or worm in reach/);
  assert.equal((chooseShot(sight({ foes: [nest(27, 0), ...biters(1)] }), O, { gun: 'machine gun' }) as any).name, 'medium-biter');
  assert.equal((chooseShot(sight({ guns: guns(0, 0), foes: [nest(20, 0)] }), O) as any).hold, 'no ammunition');
});

const person = (x: number, y: number): Box => ({ name: 'character', x0: x - 0.2, y0: y - 0.2, x1: x + 0.2, y1: y + 0.2 });

test('a person beside the line of a shell stops it as far off as they run until the oldest look is shot by, a building does not', () => {
  const to = { x: 27, y: 0 }, free = 0.2 + LINE + RUN;
  assert.ok(RUN >= 9 * 0.67, '9 tiles a second, looks up to 0.67 s old');
  assert.equal(onLine(O, to, [person(14, free - 0.01)])?.name, 'character');
  assert.equal(onLine(O, to, [person(14, free)]), undefined, 'exactly at the distance it is free');
  assert.ok(onLine(O, to, [person(27 + 2 + RUN, 0)]), 'behind the target');
  assert.equal(onLine(O, to, [turret(14, free - 0.01)]), undefined);
  assert.match((chooseShot(sight({ foes: [nest(27, 0)], own: [person(14, 6)] }), O) as any).hold, /a teammate/);
});

test('a target whose line was not looked at is never fired on, the next one with a free line is', () => {
  const blocked = [nest(21, 0), nest(0, 22), nest(-24, 0)], own = [turret(10, 0), turret(0, 10), turret(-10, 0)];
  const fourth = { ...nest(0, -27), unread: true };
  assert.match((chooseShot(sight({ foes: [...blocked, fourth], own }), O) as any).hold, /your gun-turret/);
  assert.match((chooseShot(sight({ foes: [fourth] }), O) as any).hold, /to 0,-27 was not looked at/);
  assert.deepEqual((chooseShot(sight({ foes: [...blocked, nest(0, -27)], own }), O) as any).at, { x: 0, y: -27 });
});

test('explosive shells are not fired by the cannon, the machine gun still shoots', () => {
  for (const ammo of ['explosive-cannon-shell', 'explosive-uranium-cannon-shell']) {
    const g = guns().map((x) => (x.slot === 1 ? { ...x, ammo } : x));
    assert.match((chooseShot(sight({ guns: g, foes: [nest(27, 0)] }), O) as any).hold, new RegExp(`holds ${ammo}.*4 tiles round`));
    assert.equal((chooseShot(sight({ guns: g, foes: [nest(15, 0)] }), O) as any).gun, 'machine gun');
  }
});

/** The look's own Lua in a real interpreter: spawners, own things and an open window of a made-up place. */
async function look(w: { nests: number[][]; own?: (Box & { type?: string })[]; speed?: number; opened?: number; aim?: { x: number; y: number } }): Promise<Sight> {
  const own = (w.own ?? []).map((b) => `{name = '${b.name}', type = '${b.type ?? b.name}', bounding_box = {left_top = {x = ${b.x0}, y = ${b.y0}}, right_bottom = {x = ${b.x1}, y = ${b.y1}}}}`);
  const world = `local function enc(v)
  if type(v) == 'string' then return string.format('%q', v) elseif type(v) ~= 'table' then return tostring(v) end
  local o = {}
  if #v > 0 then for _, x in ipairs(v) do o[#o + 1] = enc(x) end return '[' .. table.concat(o, ',') .. ']' end
  for k, x in pairs(v) do o[#o + 1] = string.format('%q', k) .. ':' .. enc(x) end
  return '{' .. table.concat(o, ',') .. '}'
end
helpers = {table_to_json = enc}
defines = {gui_type = {none = 0, entity = 1}, render_mode = {game = 1, chart = 2}, inventory = {car_ammo = 1}}
local foes, own = {}, {${own.join(', ')}}
for _, n in ipairs{${w.nests.map(([x, y]) => `{${x}, ${y}}`).join(', ')}} do foes[#foes + 1] = {name = 'biter-spawner', type = 'unit-spawner', position = {x = n[1], y = n[2]}} end
local P = {zoom = 0.28, display_density_scale = 1, display_resolution = {width = 1280, height = 720}, render_mode = 1, opened_gui_type = ${w.opened ?? 0}, force = {is_chunk_visible = function() return true end}}
P.vehicle = {type = 'car', position = {x = 0, y = 0}, health = 1, max_health = 1, orientation = 0, speed = ${w.speed ?? 0}, prototype = {}, get_inventory = function() end}
P.surface = {find_entities_filtered = function(q)
  if q.force == 'enemy' then return foes end
  local out = {}
  for _, e in ipairs(own) do local b = e.bounding_box
    if b.right_bottom.x >= q.area[1][1] and b.left_top.x <= q.area[2][1] and b.right_bottom.y >= q.area[1][2] and b.left_top.y <= q.area[2][2] then out[#out + 1] = e end end
  return out
end}
game = {tick = 1, get_player = function() return P end}
`;
  const raw = async (r: { code: string }) => {
    const args = Object.entries(JSON.parse(/\[==\[(.*)\]==\]/s.exec(r.code)![1]!)).map(([k, v]) => `${k} = ${typeof v === 'object' ? `{x = ${(v as any).x}, y = ${(v as any).y}}` : JSON.stringify(v)}`);
    const input = `${world}local A = {${args.join(', ')}}\nio.write((function()\n${r.code.slice(r.code.indexOf('\n') + 1)}\nend)())`;
    return { ok: true, result: execFileSync('lua', ['-'], { input, encoding: 'utf8', timeout: 10_000 }) };
  };
  return { ...(await readSight({ raw } as any, 't', w.aim))!, guns: guns() };
}
const four = [[21, 0], [0, 22], [-24, 0], [0, -27]];

test('the look reads the line to every target that may be shot at: with three blocked, a fourth behind an own turret or a teammate is spared', { skip: !hasLua }, async () => {
  const three = [turret(10, 0), turret(0, 10), turret(-10, 0)];
  for (const last of [turret(0, -14), person(5, -14)]) {
    const s = await look({ nests: four, own: [...three, last] });
    assert.equal(s.own.length, 4, 'what stands on the fourth line was read');
    assert.equal(s.foes.filter((f) => f.unread).length, 0);
    assert.ok('hold' in chooseShot(s, O));
  }
  assert.deepEqual((chooseShot(await look({ nests: four, own: three }), O) as any).at, { x: 0, y: -27 });
  const ring = Array.from({ length: 12 }, (_, i) => [Math.round(30 * Math.cos(i / 2)), Math.round(30 * Math.sin(i / 2))]);
  const s = await look({ nests: [...ring, [37, 5], [50, 0]], own: ring.map(([x, y]) => turret(x! / 2, y! / 2)) });
  for (const f of s.foes) assert.ok(f.unread ? f.distance > REACH.cannon : s.own.some((b) => onLine(O, f, [b])), `${f.x},${f.y}`);
  assert.ok('hold' in chooseShot(s, O));
});

test('the look: a driving tank looks wider, too many own things leave the far lines unread, a given target is not cut off, an open window shows', { skip: !hasLua }, async () => {
  const beside = [turret(12, 8)];
  assert.equal((await look({ nests: [[27, 0]], own: beside })).own.length, 0);
  assert.equal((await look({ nests: [[27, 0]], own: beside, speed: 0.2 })).own.length, 1, '9 tiles on until the shot');
  const wall = Array.from({ length: 120 }, (_, i) => turret(-10 - (i % 12), (i % 10) / 10));
  const s = await look({ nests: [[21, 0], [-24, 0]], own: wall });
  assert.deepEqual(s.foes.map((f) => !!f.unread), [false, true]);
  assert.deepEqual((chooseShot(s, O) as any).at, { x: 21, y: 0 });
  assert.equal((await look({ nests: [[-24, 0]], own: wall })).crowded, true);
  const many = Array.from({ length: 45 }, (_, i) => [10 + (i % 5), Math.floor(i / 5)]);
  assert.ok((await look({ nests: [...many, [-30, 0]], aim: { x: -30, y: 0 } })).foes.some((f) => f.x === -30 && !f.unread));
  assert.deepEqual([(await look({ nests: [] })).window, (await look({ nests: [], opened: 1 })).window], [undefined, 'entity']);
});

test('among biters round the tank the one the gun points at comes first, not the nearest behind it', () => {
  const s = sight({ foes: [foe('medium-biter', 0, 2), foe('medium-biter', 0, -4), foe('medium-biter', 3, 3)] });
  assert.deepEqual((chooseShot({ ...s, turret: 0 }, O) as any).at, { x: 0, y: -4 });
  assert.deepEqual((chooseShot({ ...s, turret: 0.99 }, O) as any).at, { x: 0, y: -4 });
  assert.deepEqual((chooseShot({ ...s, turret: 0.5 }, O) as any).at, { x: 0, y: 2 });
});

/** Hands whose looks come from now(). */
function seat(now: () => unknown) {
  const sent: Step[] = [], down = new Set<string>(), wheel: number[] = [];
  let zoom = 0.28;
  const seq = async (steps: Step[]) => { for (const s of steps) { sent.push(s); if (s.op === 'key') { if (s.down) down.add(s.key as string); else down.delete(s.key as string); } } };
  const h: any = {
    name: 't', window: { w: 1280, h: 720, pxPerPt: 1 }, seq, key: (key: string, d: boolean) => seq([{ op: 'key', key, down: d }]),
    bridge: { raw: async (r: { code: string }) => {
      if (r.code.includes('riding_state')) return { ok: true, result: JSON.stringify({ tick: 100, name: 'tank', position: O, orientation: 0, speed: 0, health: 2000, max: 2000, fuel: 5, gas: 0, wheel: 1 }) };
      return { ok: true, result: JSON.stringify(now()) };
    } },
    self: async () => ({ scale: 1, position: O, cursor: null, inventory: [] }), view: async () => ({ position: O, zoom, density: 1, render_mode: 'game' }),
    ptsPerTile: (v: { zoom: number }) => 32 * v.zoom, toScreen: (p: { x: number; y: number }, v: { position: { x: number; y: number } }) => ({ x: 640 + (p.x - v.position.x) * 9, y: 360 + (p.y - v.position.y) * 9 }),
    onScreen: (p: { x: number; y: number }) => p.x > 0 && p.y > 0 && p.x < 1280 && p.y < 720, guiRects: async () => [], moveMouse: async () => {},
    wheel: async (n: number) => { wheel.push(n); zoom *= 1.104 ** n; }, until: async (read: () => Promise<unknown>, pred: (v: unknown) => boolean) => { const value = await read(); return { held: pred(value), value }; },
    closeMap: async () => {}, closeGui: async () => {}, clearCursor: async () => {}, releaseAll: async () => { down.clear(); },
  };
  return { h, sent, down, wheel, zoom: (z?: number) => (zoom = z ?? zoom) };
}
const show = (steps: Step[]) => steps.map((s) => (s.op === 'key' ? (s.down ? '+' : '-') + s.key : s.op)).join(' ');
const v = (tick: number) => ({ tick, position: O, heading: 0, speed: 0 });

test('the cannon: the mouse a step before the key; another target lets the key go first; an old look lets go', async () => {
  let s: Sight = sight({ foes: [nest(27, 0)] });
  const w = seat(() => s), g = gunner(w.h, {});
  assert.equal(show(g.steps(v(100))), '', 'no look, no shot');
  await g.look();
  assert.equal(show(g.steps(v(101))), 'mouse_move');
  assert.equal(show(g.steps(v(104))), 'mouse_move +Left Shift +Space');
  assert.equal(show(g.steps(v(107))), 'mouse_move');
  s = sight({ tick: 110, foes: [nest(0, 27)] });
  await g.look();
  assert.equal(show(g.steps(v(111))), '-Space -Left Shift mouse_move');
  assert.equal(show(g.steps(v(114))), 'mouse_move +Left Shift +Space');
  assert.equal(show(g.steps(v(150))), 'mouse_move', '40 ticks old is still good');
  assert.equal(show(g.steps(v(151))), '-Space -Left Shift');
});

test('another gun: one press of the key, held for a step, and none more until a look could show it', async () => {
  let s: Sight = sight({ foes: [foe('medium-biter', 5, 5)] });
  const w = seat(() => s), g = gunner(w.h, {});
  await g.look();
  assert.deepEqual([show(g.steps(v(101))), show(g.steps(v(104))), show(g.steps(v(107)))], ['+C', '-C', '']);
  s = { ...s, tick: 115 }; await g.look();
  assert.equal(show(g.steps(v(116))), '', 'the look is too young to show the change');
  s = { ...s, tick: 125, slot: 2 }; await g.look();
  assert.equal(show(g.steps(v(126))), 'mouse_move +Space');
  await g.stop();
  assert.equal(show(w.sent), '-Space');
});

test('a look that fails in the middle of the shooting: a reason, every key up, the zoom back', async () => {
  let looks = 0;
  const w = seat(() => { if (++looks > 4) throw new Error('no answer'); return sight({ foes: [nest(27, 0)] }); });
  w.zoom(1);
  let tick = 100;
  const raw = w.h.bridge.raw;
  w.h.bridge.raw = async (r: { code: string }) => { const a = await raw(r); if (!r.code.includes('riding_state')) return a; tick += 5; return { ...a, result: a.result.replace('"tick":100', `"tick":${tick}`) }; };
  const r = await shootFrom(w.h, { at: { x: 27, y: 0 }, quietMs: 200, maxMs: 5000 });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /could not be read \(no answer\)/);
  assert.ok(w.sent.some((s) => s.key === 'Space' && s.down), 'it did shoot');
  assert.equal(w.down.size, 0);
  assert.equal(w.wheel.reduce((a, b) => a + b, 0), 0, 'as many notches in as out');
  assert.ok(w.wheel.length >= 2);
});

test('shootFrom stopped while it shoots: every key is up', async () => {
  const w = seat(() => sight({ foes: [nest(27, 0)] }));
  const s = await stoppable(() => shootFrom(w.h, { at: { x: 27, y: 0 } }), { limitMs: 10_000, hands: w.h, signals: [AbortSignal.timeout(400)] });
  assert.ok(w.sent.some((x) => x.key === 'Space' && x.down));
  assert.equal(w.down.size, 0);
  assert.equal((s.value as { interrupted?: string }).interrupted, 'takeover');
});

/** A tank gun that fires as the game does: 15 rounds a second while Space is down, the machine gun chosen and a round in it. Every look is 6 ticks on. */
function gunWorld(o: { slot?: number; rounds?: number; trunk?: { name: string; count: number }[]; tick?: (g: { tick: number; slot: number; rounds: number; space: boolean; jam: boolean; deaf: boolean; turret: number }) => void } = {}) {
  const g = { tick: 100, slot: o.slot ?? 2, rounds: o.rounds ?? 1000, space: false, jam: false, deaf: false, turret: 0.25 }, silent: number[] = [];
  let quiet = 0;
  const w = seat(() => {
    for (let i = 0; i < 6; i++) { g.tick++; o.tick?.(g); if (g.space && g.slot === 2 && !g.jam && g.rounds && g.tick % 4 === 0) { g.rounds--; silent.push(quiet); quiet = 0; } else quiet++; }
    return { ...sight({ tick: g.tick, slot: g.slot, turret: g.turret, foes: [foe('big-spitter', 12, 0)], guns: guns(50, g.rounds) }), trunk: o.trunk ?? {}, name: 'tank', fuel: {}, seated: true, speed: 0 };
  });
  const seq = w.h.seq, raw = w.h.bridge.raw;
  w.h.seq = async (steps: Step[]) => { await seq(steps); for (const s of steps) { if (s.key === 'Space') g.space = !!s.down; if (s.key === 'C' && s.down && !g.deaf) g.slot = g.slot === 2 ? 1 : 2; } };
  w.h.bridge.raw = async (r: { code: string }) => { const a = await raw(r); return r.code.includes('riding_state') ? { ...a, result: a.result.replace('"tick":100', `"tick":${g.tick}`) } : a; };
  return { ...w, g, presses: (k: string) => w.sent.filter((s) => s.key === k && s.down).length, longest: () => Math.max(...silent) };
}
const MG = { gun: 'machine gun' } as const;

test('Space comes up in the middle of a bout: pressed again within about a second, and it fires on', async () => {
  const w = gunWorld({ tick: (g) => { if (g.tick === 160) g.space = false; } });
  const r = await shootFrom(w.h, { ...MG, maxMs: 4000 });
  assert.deepEqual([r.reason, r.mute], ['out of time', undefined], JSON.stringify(r));
  assert.equal(w.presses('Space'), 2);
  assert.ok(w.longest() >= 55 && w.longest() <= 85, `${w.longest()} ticks without a round`);
  assert.ok(r.rounds['machine gun'] > 40, JSON.stringify(r.rounds));
  assert.equal(w.down.size, 0);
});

test('the other gun gets chosen in the middle of a bout: chosen back, and it fires on; the key without effect ends the bout', async () => {
  const w = gunWorld({ tick: (g) => { if (g.tick === 160) g.slot = 1; } }), r = await shootFrom(w.h, { ...MG, maxMs: 4000 });
  assert.deepEqual([r.reason, r.mute, w.g.slot, w.presses('C')], ['out of time', undefined, 2, 1], JSON.stringify(r));
  assert.ok(w.longest() <= 60, `${w.longest()} ticks without a round`);
  const deaf = gunWorld({ slot: 1, tick: (g) => { g.deaf = true; } }), no = await shootFrom(deaf.h, { ...MG, maxMs: 15_000 });
  assert.deepEqual([no.ok, no.mute, no.reason], [false, true, 'the machine gun could not be chosen: C was pressed anew 2 times']);
  assert.equal(deaf.down.size, 0);
});

test('an empty gun with a full trunk: the bout ends at once and says what lies there', async () => {
  for (const [trunk, more] of [[[{ name: 'piercing-rounds-magazine', count: 100 }], ': 100 piercing-rounds-magazine lie in the trunk'], [undefined, '']] as const) {
    const w = gunWorld({ rounds: 0, trunk: trunk as never }), r = await shootFrom(w.h, { ...MG, maxMs: 15_000 });
    assert.deepEqual([r.ok, r.mute, r.reason], [false, true, `no ammunition in the gun${more}`]);
    assert.ok(w.g.tick < 130 && !w.presses('Space'), String(w.g.tick));
  }
});

test('a jam that never ends: pressed anew twice, then the bout ends with the reason, long before its time, every key up', async () => {
  const w = gunWorld({ tick: (g) => { g.jam = true; } }), r = await shootFrom(w.h, { ...MG, maxMs: 15_000 });
  assert.deepEqual([r.ok, r.mute, r.reason, r.rounds], [false, true, 'the machine gun does not fire, with 1000 rounds in it and big-spitter in reach: the keys were pressed anew 2 times', { cannon: 0, 'machine gun': 0 }]);
  assert.equal(w.presses('Space'), 3);
  assert.ok(w.g.tick < 340, `${w.g.tick - 100} ticks`);
  assert.equal(w.down.size, 0);
});

test('a gun that still turns to its target, or a target that is gone for a while, is no jam', async () => {
  const w = gunWorld({ tick: (g) => { g.turret = Math.min(0.25, -0.25 + (g.tick - 100) * 0.0058); g.jam = g.turret < 0.24; } });
  const r = await shootFrom(w.h, { ...MG, maxMs: 2500 });
  assert.deepEqual([r.mute, w.presses('Space')], [undefined, 1], JSON.stringify(r));
  let s: Sight = sight({ slot: 2, foes: [foe('big-spitter', 12, 0)] });
  const g = gunner(seat(() => s).h, MG), step = async (tick: number, foes = s.foes) => { s = { ...s, tick, foes }; await g.look(); return show(g.steps(v(tick))); };
  assert.equal(await step(100), 'mouse_move +Space');
  assert.equal(await step(159), 'mouse_move');
  assert.equal(await step(160), '-Space -Left Shift -C', 'at 60 ticks');
  assert.equal(await step(161), 'mouse_move +Space');
  assert.equal(await step(200), 'mouse_move');
  assert.equal(await step(210, []), '-Space');
  assert.equal(await step(900, [foe('big-spitter', 12, 0)]), 'mouse_move +Space', 'the time without a target does not count');
  assert.equal(g.mute, undefined);
});

test('a silent cannon is pressed anew at 150 ticks, not at 149; a target off the screen for 900 ticks is no jam', async () => {
  let s: Sight = sight({ slot: 1, foes: [nest(27, 0)] }), shows = true;
  const w = seat(() => s), g = gunner(w.h, {}), step = async (tick: number) => { s = { ...s, tick }; await g.look(); return show(g.steps(v(tick))); };
  w.h.onScreen = () => shows;
  assert.equal(await step(100), 'mouse_move');
  assert.equal(await step(103), 'mouse_move +Left Shift +Space');
  assert.equal(await step(249), 'mouse_move', '149 ticks');
  assert.equal(await step(250), '-Space -Left Shift -C', '150 ticks');
  assert.equal(await step(251), 'mouse_move');
  assert.equal(await step(254), 'mouse_move +Left Shift +Space');
  shows = false;
  assert.equal(await step(260), '-Space -Left Shift');
  for (let t = 300; t <= 1160; t += 20) assert.equal(await step(t), '', 'nothing pressed at a target off the screen');
  shows = true;
  assert.equal(await step(1165), 'mouse_move');
  assert.equal(await step(1168), 'mouse_move +Left Shift +Space', 'it shoots on, and nothing was pressed anew');
  assert.equal(g.mute, undefined);
});

/** shootFrom at a spawner; what the looks show after the first shot, and what the widgets show. */
async function firing(after: Partial<Sight>, cls?: string) {
  let shot = false;
  const w = seat(() => (shot ? sight({ foes: [nest(27, 0)], ...after }) : sight({ foes: [nest(27, 0)] }))), raw = w.h.bridge.raw, seq = w.h.seq;
  w.h.seq = async (steps: Step[]) => { await seq(steps); if (steps.some((s) => s.key === 'Space' && s.down)) { shot = true; w.down.add('mouse button'); } };
  w.h.bridge.raw = async (r: { op: string; code: string }) => (r.op === 'gui' ? { ok: true, widgets: [['Top', 0, 0, 1280, 720, 0, 0, -1], ...(shot && cls ? [[cls, 100, 100, 900, 500, 1, 0, 0]] : [])] } : raw(r));
  const r = await shootFrom(w.h, { at: { x: 27, y: 0 }, quietMs: 1500, maxMs: 4000 });
  assert.ok(shot, 'it did shoot');
  assert.match(show(w.sent), /\+Left Shift \+Space( mouse_move)* -Space -Left Shift$/, 'the keys are let go, and nothing after');
  assert.equal(w.down.size, 0, 'nothing held, the mouse neither');
  return r;
}

test('the target dies while the keys are held: killed, keys and mouse released', async () => {
  const r = await firing({ foes: [] });
  assert.deepEqual([r.ok, r.killed], [true, true]);
});

test('an empty look is no kill when the map is open or the place is off the screen', async () => {
  const map = await firing({ foes: [], render_mode: 'chart' });
  assert.deepEqual([map.ok, map.killed], [false, undefined]);
  assert.match(map.reason!, /the map is open/);
  const off = await firing({ foes: [], half: { x: 20, y: 11 } });
  assert.deepEqual([off.ok, off.killed], [false, undefined]);
  assert.match(off.reason!, /27,0 is not on the screen any more/);
});

test('a window that opens while it fires stops the gun and is named: one of the game\'s field, one that only the widgets show', async () => {
  const chest = await firing({ window: 'entity' });
  assert.deepEqual([chest.ok, chest.reason], [false, 'a window is open (entity): no shot']);
  const research = await firing({}, 'TechnologyGui');
  assert.deepEqual([research.ok, research.reason], [false, 'a window is open (TechnologyGui): no shot']);
});

test('a window that opens on the way: the gun is silent, the drive goes on and says so', async () => {
  const car = sim(() => false, 0, 0), h: any = car.hands(), raw = h.bridge.raw;
  Object.assign(h, { window: { w: 1280, h: 720, pxPerPt: 1 }, guiRects: async () => [], toScreen: () => ({ x: 600, y: 300 }), onScreen: () => true });
  h.self = async () => ({ scale: 1 });
  h.bridge.raw = async (r: { op: string; code: string }) => (r.op === 'gui' ? { ok: false, error: 'unknown op gui' }
    : r.code.includes('relative_turret') ? { ok: true, result: JSON.stringify(sight({ tick: car.tick, foes: [nest(27, 0)], window: 'entity' })) } : raw(r));
  const way = Array.from({ length: 20 }, (_, i) => ({ x: 0, y: -i, v: i === 19 ? 0 : 5 })) as any;
  const r = await shootWhileDriving(h, way, { maxMs: 20_000, pause: car.pause });
  assert.equal(r.covered, 'a window is open (entity): no shot');
  assert.ok(!car.sent.some((s) => s.key === 'Space'));
  assert.ok(r.ok && r.tiles > 10, JSON.stringify(r));
});

test('the gun is not changed to an empty one, nor pressed for ever', async () => {
  const state = (o: object) => ({ tick: 1, name: 'tank', position: O, seated: true, speed: 0, health: 1, maxHealth: 1, slot: 1, guns: guns(), fuel: {}, trunk: {}, ...o });
  const empty = seat(() => state({ guns: guns(50, 0).map((g) => (g.slot === 2 ? { ...g, count: 0 } : g)) }));
  assert.match((await chooseGun(empty.h, 'machine gun') as any).reason, /no ammunition/);
  assert.equal(empty.sent.length, 0);
  const deaf = seat(() => state({}));
  assert.match((await chooseGun(deaf.h, 'machine gun') as any).reason, /still shows the cannon after 3 presses/);
  assert.equal((await chooseGun(deaf.h, 'cannon') as any).presses, 0);
  assert.match((await chooseGun(seat(() => ({})).h, 'cannon') as any).reason, /do not sit/);
});

test('loading: no tank near, a window that does not open, a screen that cannot be read: nothing clicked, the window closed', async () => {
  const run = async (o: { parked?: boolean; open?: boolean }) => {
    const log: string[] = [], w = seat(() => ({}));
    w.h.bridge.raw = async (r: { op: string; code?: string }) => {
      if (r.op === 'gui') return { ok: false, error: 'unknown op gui' };
      const c = r.code!, json = (x: unknown) => ({ ok: true, result: JSON.stringify(x) });
      if (c.includes('riding_state')) return json({ on_foot: true, tick: 1, position: O });
      if (c.includes('get_passenger')) return json(o.parked === false ? [] : [{ name: 'tank', position: { x: 3, y: 0 }, dist: 3, fuel: 0 }]);
      if (c.includes('valid_for_read then o[')) return json([[1, 'cannon-shell', 50], [2, 'coal', 20]]);
      if (c.includes('get_main_inventory())')) return json(80);
      return json({ tick: 1, name: 'tank', position: { x: 3, y: 0 }, seated: false, speed: 0, health: 1, maxHealth: 1, slot: 1, guns: guns(0, 0), fuel: {}, trunk: {} });
    };
    w.h.openEntity = async () => (o.open === false ? { ok: false, reason: 'gui did not open' } : { ok: true, opened: {} });
    w.h.opened = async () => ({ name: 'tank', inventories: { ammo: { size: 3, items: [] }, fuel: { size: 2, items: [] }, contents: { size: 80, items: [] } } });
    w.h.click = async () => { log.push('click'); }; w.h.closeGui = async () => { log.push('close'); };
    return { r: await loadTank(w.h) as any, log };
  };
  assert.match((await run({ parked: false })).r.reason, /no empty tank/);
  assert.match((await run({ open: false })).r.reason, /did not open/);
  const blind = await run({});
  assert.match(blind.r.short.join('; '), /cannon-shell: cannot find its slot.*fuel: cannot find its slot/);
  assert.deepEqual(blind.log, ['close']);
});

test('loading fuel of two kinds: each goes for a slot of its own; one kind given by its number as before', async () => {
  const run = async (fuel: number | { name: string; count: number }[], lies: { slot: number; name: string; count: number }[]) => {
    const w = seat(() => ({})), clicked: number[] = [];
    w.h.bridge.raw = async (r: { op: string; code?: string }) => {
      if (r.op === 'gui') return { ok: false, error: 'unknown op gui' };
      const c = r.code!, json = (x: unknown) => ({ ok: true, result: JSON.stringify(x) });
      if (c.includes('riding_state')) return json({ on_foot: true, tick: 1, position: O });
      if (c.includes('get_passenger')) return json([{ name: 'tank', position: { x: 3, y: 0 }, dist: 3, fuel: 0 }]);
      if (c.includes('valid_for_read then o[')) return json([[2, 'coal', 60], [3, 'solid-fuel', 1]]);
      if (c.includes('get_main_inventory())')) return json(80);
      return json({ tick: 1, name: 'tank', position: { x: 3, y: 0 }, seated: false, speed: 0, health: 1, maxHealth: 1, slot: 1, guns: guns(0, 0), fuel: {}, trunk: {} });
    };
    w.h.openEntity = async () => ({ ok: true, opened: {} });
    w.h.opened = async () => ({ name: 'tank', inventories: { fuel: { size: 2, items: lies } } });
    w.h.click = async () => { clicked.push(1); };
    return ((await loadTank(w.h, { shells: 0, magazines: 0, fuel })) as any).short ?? [];
  };
  const two = [{ name: 'coal', count: 50 }, { name: 'solid-fuel', count: 1 }];
  assert.equal((await run(two, [])).length, 2, 'both were tried');
  assert.deepEqual(await run(two, [{ slot: 1, name: 'solid-fuel', count: 1 }, { slot: 2, name: 'coal', count: 50 }]), [], 'each finds its own slot full enough');
  assert.equal((await run(two, [{ slot: 1, name: 'wood', count: 5 }, { slot: 2, name: 'coal', count: 50 }])).length, 1, 'the wood makes room');
  assert.equal((await run(20, [])).length, 1);
  assert.deepEqual(await run(20, [{ slot: 1, name: 'wood', count: 5 }, { slot: 2, name: 'coal', count: 5 }]), [], 'a number changes no slot of another kind');
});

/** The reads' own Lua in a real interpreter, over spawners and own things of a made-up place. */
function luaBridge(o: { nests?: number[][]; own?: Box[]; parked?: boolean }) {
  const box = (b: Box) => `{name = '${b.name}', type = '${b.name}', position = {x = ${(b.x0 + b.x1) / 2}, y = ${(b.y0 + b.y1) / 2}}, bounding_box = {left_top = {x = ${b.x0}, y = ${b.y0}}, right_bottom = {x = ${b.x1}, y = ${b.y1}}}}`;
  const world = `local function enc(v)
  if type(v) == 'string' then return string.format('%q', v) elseif type(v) ~= 'table' then return tostring(v) end
  local o = {}
  if #v > 0 then for _, x in ipairs(v) do o[#o + 1] = enc(x) end return '[' .. table.concat(o, ',') .. ']' end
  for k, x in pairs(v) do o[#o + 1] = string.format('%q', k) .. ':' .. enc(x) end
  return '{' .. table.concat(o, ',') .. '}'
end
helpers = {table_to_json = enc}
defines = {gui_type = {none = 0, entity = 1}, render_mode = {game = 1}, inventory = {car_ammo = 1, car_trunk = 2}}
local function inv(...) local l = {...} return {get_contents = function() return l end, {valid_for_read = true, name = 'cannon-shell', count = 7, ammo = 1, prototype = {magazine_size = 1}}} end
local tank = {name = 'tank', type = 'car', valid = true, position = {x = 0, y = 0}, health = 1, max_health = 1, orientation = 0, speed = 0, selected_gun_index = 1, prototype = {indexed_guns = {{name = 'tank-cannon'}}},
  get_inventory = function(i) return i == 1 and inv() or inv({name = 'coal', count = 3}) end, get_fuel_inventory = function() return inv({name = 'solid-fuel', count = 9}) end}
local foes, own = {}, {${(o.own ?? []).map(box).join(', ')}}
for _, n in ipairs{${(o.nests ?? []).map(([x, y]) => `{${x}, ${y}}`).join(', ')}} do foes[#foes + 1] = {name = 'biter-spawner', type = 'unit-spawner', position = {x = n[1], y = n[2]}} end
local S = {find_entities_filtered = function(q) return q.force == 'enemy' and foes or q.name == 'tank' and {tank} or own end}
local P = {surface = S, zoom = 0.28, display_density_scale = 1, display_resolution = {width = 1280, height = 720}, render_mode = 1, opened_gui_type = 0, vehicle = ${o.parked ? 'nil' : 'tank'},
  force = {is_chunk_visible = function() return true end, is_chunk_charted = function() return true end}}
game = {tick = 1, get_player = function() return P end}
`;
  return { raw: async (r: { code: string }) => {
    const args = Object.entries(JSON.parse(/\[==\[(.*)\]==\]/s.exec(r.code)![1]!)).map(([k, v]) => `${k} = ${typeof v === 'object' ? `{x = ${(v as any).x}, y = ${(v as any).y}}` : JSON.stringify(v)}`);
    return { ok: true, result: execFileSync('lua', ['-'], { input: `${world}local A = {${args.join(', ')}}\nio.write((function()\n${r.code.slice(r.code.indexOf('\n') + 1)}\nend)())`, encoding: 'utf8', timeout: 10_000 }) };
  } } as any;
}

test('loading: shells and magazines lying in the trunk are taken out first, as many as the bag lacks; what the bag has is left there', async () => {
  const run = async (bag: Record<string, number>, trunk: Record<string, number>, gun = 0, gunFirst = false) => {
    const w = seat(() => ({})), took: string[] = [];
    let inGun = gun;
    w.h.bridge.raw = async (r: { op: string; code?: string }) => {
      if (r.op === 'gui') return { ok: false, error: 'unknown op gui' };
      const c = r.code!, json = (x: unknown) => ({ ok: true, result: JSON.stringify(x) });
      if (c.includes('riding_state')) return json({ on_foot: true, tick: 1, position: O });
      if (c.includes('get_passenger')) return json([{ name: 'tank', position: { x: 3, y: 0 }, dist: 3, fuel: 0 }]);
      if (c.includes('valid_for_read then o[')) return json(Object.entries(bag).map(([n, k], i) => [i + 1, n, k]));
      if (c.includes('get_main_inventory())')) return json(80);
      return json({ tick: 1, name: 'tank', position: { x: 3, y: 0 }, seated: false, speed: 0, health: 1, maxHealth: 1, slot: 1, guns: guns(inGun, 0), fuel: {}, trunk: Object.entries(trunk).map(([name, count]) => ({ name, count })) });
    };
    w.h.openEntity = async () => ({ ok: true, opened: {} });
    w.h.opened = async () => ({ name: 'tank', inventories: {} });
    w.h.takeFrom = async (_e: unknown, item: string, o: { count: number }) => {
      took.push(`${o.count} ${item}`);
      const fromGun = gunFirst ? Math.min(inGun, o.count) : 0;
      inGun -= fromGun; trunk[item]! -= o.count - fromGun; bag[item] = (bag[item] ?? 0) + o.count;
      return { ok: true, taken: { [item]: o.count } };
    };
    await loadTank(w.h, { shells: 0, magazines: 0, fuel: 0, unpack: { 'cannon-shell': 30, 'piercing-rounds-magazine': 400 } });
    return took;
  };
  assert.deepEqual(await run({ 'cannon-shell': 10 }, { 'cannon-shell': 50, 'piercing-rounds-magazine': 100 }), ['20 cannon-shell', '100 piercing-rounds-magazine']);
  assert.deepEqual(await run({ 'cannon-shell': 30, 'piercing-rounds-magazine': 400 }, { 'cannon-shell': 50 }), []);
  assert.deepEqual(await run({}, { 'cannon-shell': 50 }, 5, true), ['30 cannon-shell', '5 cannon-shell'], 'the stack of the gun came out first: the rest from the trunk');
});

test('what a parked tank holds is read by its place; without one only the seat or an open window counts', { skip: !hasLua }, async () => {
  const t = (await readTank(luaBridge({ parked: true }), 't', { x: 0, y: 0 }))!;
  assert.deepEqual([t.seated, t.guns[0]!.ammo, t.guns[0]!.count, t.fuel, t.trunk], [false, 'cannon-shell', 7, [{ name: 'solid-fuel', count: 9 }], [{ name: 'coal', count: 3 }]]);
  assert.equal(await readTank(luaBridge({ parked: true }), 't'), null);
});

const block = (x: number, y: number) => x >= -46 && x < -40 && y >= -9 && y < 9; // 12 turrets, two rows of six
const sim = (solid: World['solid'], x: number, y: number) => new SimCar({ solid, rot: 0.0035, name: 'tank' }, { x, y });

test('a way round a point: own turrets in the straight way and on the circle are kept off, a closed end is left out', async () => {
  const wall = (x: number, y: number) => block(x, y) || Math.hypot(x - 27, y) < 3;
  const read = readGround(sim(wall, -70, 0).hands().bridge, 't');
  for (const dir of [1, -1] as const) {
    const r = await planCircle(read, { x: -70, y: 0 }, O, 27, 2 * Math.PI, dir);
    assert.ok(r.ok, JSON.stringify(r));
    for (const p of r.way) {
      assert.ok(Math.hypot(p.x, p.y) >= 21.5, 'never much nearer to the point');
      for (let x = Math.floor(p.x) - 1; x <= p.x + 1; x++) for (let y = Math.floor(p.y) - 1; y <= p.y + 1; y++) assert.ok(!wall(x, y), `${p.x},${p.y}`);
    }
    assert.ok(r.sweep > 6.2);
    assert.ok(r.way.every((p) => p.v <= TANK.top) && r.way.at(-1)!.v === 0);
    const ends = r.way.at(-1)!;
    assert.ok(r.way.slice(0, -8).every((p) => Math.hypot(p.x - ends.x, p.y - ends.y) > 1.5), 'its end is not on the way: the driver would stop there');
  }
  const all = await planCircle(readGround(sim((x, y) => Math.abs(Math.hypot(x, y) - 27) < 4, -70, 0).hands().bridge, 't'), { x: -70, y: 0 }, O, 27, 1, 1);
  assert.match((all as any).reason, /closed for a tank/);
});

test('driven in the simulation by the real Player: the block is not touched, a whole turn, no key held', async () => {
  const car = sim(block, -70, 0), { p } = car.player(), h: any = p;
  h.closeMap = h.closeGui = h.clearCursor = async () => ({ ok: true });
  const r = await circle(h, O, { shoot: false, maxMs: 60_000 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.turned > 2 * Math.PI - 0.4, String(r.turned));
  assert.deepEqual([car.hits, car.down.size, r.crashes], [0, 0, 0]);
  const s = await shuttle(h, { x: -60, y: 0 }, { shoot: false });
  assert.ok(s.ok && s.from_target < 4, JSON.stringify(s));
  assert.deepEqual([car.hits, car.down.size], [0, 0]);
});

test('repair: refused on foot, without packs, and with an enemy near, all without a key', async () => {
  const run = async (o: { foot?: boolean; packs?: number; close?: number }) => {
    const w = seat(() => ({ close: o.close ?? 0 })), raw = w.h.bridge.raw;
    w.h.bridge.raw = async (r: { code: string }) => (r.code.includes('riding_state') ? { ok: true, result: JSON.stringify(o.foot ? { on_foot: true } : { tick: 1, name: 'tank', position: O, orientation: 0, speed: 0, health: 900, max: 2000, fuel: 1, gas: 0, wheel: 1 }) } : raw(r));
    w.h.self = async () => ({ inventory: o.packs === 0 ? [] : [{ name: 'repair-pack', count: 5 }], position: O });
    const r = await repairTank(w.h);
    assert.equal(w.sent.length, 0);
    return r.reason;
  };
  assert.match((await run({ foot: true }))!, /do not sit/);
  assert.match((await run({ packs: 0 }))!, /no repair-pack/);
  assert.match((await run({ close: 2 }))!, /2 enemies within 25 tiles: you stay/);
});

/** A tank of 900 of 2000 health beside which the player works; every look at the damage mends 200. Its input stops as the Player's does. */
function yard(o: { close?: (outside: number) => number; packsOut?: boolean; slowWalk?: boolean } = {}) {
  let seated = true, outAt = 0, health = 900, button = false, crafts = 0, mended = 0;
  const w = seat(() => ({})), json = (x: unknown) => ({ ok: true, result: JSON.stringify(x) }), may = () => { const c = inputStop(); if (c) throw c; };
  const packs = () => (o.packsOut && !seated ? [] : [{ name: 'repair-pack', count: 5 }]);
  Object.assign(w.h, {
    tap: async (k: string) => { may(); if (k === 'toggle-driving') { seated = !seated; outAt = Date.now(); } },
    call: async (s: { op: string; down: boolean }) => { if (s.down) may(); if (s.op === 'mouse_button') button = s.down; },
    releaseAll: async () => { button = false; },
    self: async () => ({ scale: 1, position: { x: 2, y: 0 }, opened: 'none', cursor: null, reach: { build: 10, reach: 10, resource: 3 }, inventory: packs() }),
    nearby: async () => [{}], pickItem: async () => { may(); return { ok: true, count: 5 }; }, closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }),
    craft: async () => { crafts++; return { ok: false, reason: 'no parts' }; }, walkTo: async () => ({ ok: true }),
    standForClick: async () => { for (const end = Date.now() + 3000; o.slowWalk && Date.now() < end;) { may(); await new Promise((r) => setTimeout(r, 20)); } return { ok: true, moved: false }; },
    select: async () => ({ ok: true, at: O, screen: O }), aim: async () => ({ ok: true, screen: O }), moveMouse: async () => { may(); },
  });
  w.h.bridge.raw = async (r: { code: string }) => {
    const c = r.code;
    if (c.includes('riding_state')) return json(seated ? { tick: 1, name: 'tank', position: O, orientation: 0, speed: 0, health, max: 2000, fuel: 1, gas: 0, wheel: 1 } : { on_foot: true });
    if (c.includes('get_passenger')) return json([{ name: 'tank', position: O, dist: 2, fuel: 1 }]);
    if (c.includes('close = n')) return json({ close: seated ? 0 : o.close?.(Date.now() - outAt) ?? 0 });
    if (c.includes('e.health < e.max_health')) { if (button) { health = Math.min(2000, health + 100); mended++; } return json(health < 2000 ? [{ name: 'tank', type: 'car', position: O, health, max: 2000 }] : []); }
    if (c.includes('get_main_inventory')) return json(true);
    return json({ tick: 1, enemies: [], alerts: [], turrets: [], friends: [] }); // the screen shows no enemy
  };
  return { h: w.h, at: () => ({ seated, button, crafts, mended }) };
}

test('repair: mends and gets in again', async () => {
  const y = yard(), r = await repairTank(y.h);
  assert.deepEqual([r.ok, r.seated, r.health], [true, true, 2000], JSON.stringify(r));
});

test('repair: an enemy within 25 tiles that the screen does not show sends it back in from the middle of the work', async () => {
  const y = yard({ close: (ms) => (ms > 300 ? 2 : 0) }), r = await repairTank(y.h);
  assert.deepEqual([r.ok, r.seated], [false, true], JSON.stringify(r));
  assert.equal(r.reason, '2 enemies within 25 tiles: back in the tank');
  assert.ok(y.at().mended > 0 && r.health < 2000, 'it was at work');
  assert.equal(y.at().button, false);
});

test('repair: enemies are looked for while it walks too, and a look that fails sends it back in', async () => {
  for (const [close, why] of [[(ms: number) => (ms > 100 ? 1 : 0), /1 enemies within 25/], [(ms: number) => { if (ms > 100) throw new Error('no answer'); return 0; }, /could not be read \(no answer\)/]] as const) {
    const t0 = Date.now(), y = yard({ close, slowWalk: true }), r = await repairTank(y.h);
    assert.match(r.reason!, why);
    assert.ok(r.seated && Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
    assert.equal(y.at().mended, 0);
  }
});

test('repair: without a pack left nothing is crafted, it gets in again', async () => {
  const y = yard({ packsOut: true }), r = await repairTank(y.h);
  assert.deepEqual([r.ok, r.seated, r.reason, y.at().crafts], [false, true, 'no repair-pack left in your bag', 0]);
});

test('a tank that does not move: another thing each second (back, a turn, a shell, the other turn), from the first again after all; nothing own is shot at, no key held', async () => {
  const run = async (own: boolean, open: boolean) => {
    const keys: string[] = [], down = new Set<string>();
    const raw = async (r: { code: string }) => {
      const json = (v: unknown) => ({ ok: true, result: JSON.stringify(v) });
      if (r.code.includes('riding_state')) return json({ tick: 9, name: 'tank', position: { x: 20.5, y: 20.5 }, orientation: 0.25, speed: 0, health: 900, max: 2000, fuel: 9, gas: 0, wheel: 1 });
      if (r.code.includes('table.concat(cell)')) return json({ cells: (open ? '0' : '1').repeat(64 * 64) });
      if (r.code.includes('A.tiles, collision_mask')) return json([{ x: 23, y: 20, name: 'tree-01', along: 3, side: 0, own: false }, ...(own ? [{ x: 30, y: 20, name: 'gun-turret', along: 10, side: 0, own: true }] : [])]);
      if (r.code.includes('opened_gui_type == defines.gui_type.entity')) return json({ tick: 9, name: 'tank', position: O, seated: true, speed: 0, health: 900, maxHealth: 2000, slot: 1, guns: guns(), fuel: [], trunk: [] });
      return json([]);
    };
    const key = async (k: string, d: boolean) => { if (d) { keys.push(k); down.add(k); } else down.delete(k); };
    const h = { bridge: { raw }, name: 't', key, seq: async (l: Step[]) => { for (const s of l) if (s.op === 'key') await key(s.key as string, s.down as boolean); }, releaseAll: async () => down.clear(), view: async () => ({}), toScreen: () => ({ x: 1, y: 1 }), onScreen: () => true, moveMouse: async () => {}, closeMap: async () => {}, closeGui: async () => {} } as never;
    const v = { position: { x: 20.5, y: 20.5 }, heading: Math.PI / 2, name: 'tank' } as never;
    const half = await unstick(h, v, { at: { x: 20, y: 20 }, done: ['back', 'right'] });
    assert.equal(down.size, 0);
    return { keys, done: half.done };
  };
  const [free, blocked] = [await run(false, true), await run(true, false)];
  assert.ok(free.keys.includes('Left Shift') && free.keys.includes('Space') && !free.keys.includes('S'), free.keys.join());
  assert.deepEqual(free.done, [], 'all were tried: from the first again');
  assert.ok(!blocked.keys.includes('Left Shift') && !blocked.keys.includes('S'), 'an own turret behind the tree: no shell; no room: no push');
});

test('wideView: a wheel without effect at first is turned again, and the way back is counted from the zoom that is there', async () => {
  let zoom = 1.5, dead = 1;
  const h = {
    window: { w: 1280, h: 720 }, view: async () => ({ position: { x: 0, y: 0 }, zoom, density: 1, render_mode: 'game' }), ptsPerTile: (v: { zoom: number }) => 32 * v.zoom,
    moveMouse: async () => {}, closeMap: async () => {}, closeGui: async () => {}, wheel: async (n: number) => { if (dead-- > 0) return; zoom = Math.min(3, zoom * 1.105 ** n); },
    until: async (read: () => Promise<unknown>, pred: (v: unknown) => boolean) => { let value = await read(); for (let i = 0; i < 3 && !pred(value); i++) value = await read(); return { held: true, value }; },
  };
  const back = await wideView(h as unknown as Parameters<typeof wideView>[0]);
  assert.ok(32 * zoom <= 9, String(zoom));
  await back();
  assert.ok(Math.abs(zoom - 1.5) < 0.1, String(zoom));
  await back();
  assert.ok(Math.abs(zoom - 1.5) < 0.1, 'once only');
});
