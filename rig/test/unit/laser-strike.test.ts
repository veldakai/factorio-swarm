// laser_strike against a small fake map: what it says when there is no nest, no roboport or the nest is too strong, that a read that fails or
// a body in danger ends it with the map closed, and that a dry run sends no key or click that builds.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled } from '../../src/cancel.ts';
import { MOUSE } from '../../src/keys.ts';
import { GUARD_SPOTS, outranged, reachOf, shotAt } from '../../src/routines/strike-plan.ts';
import { laserStrike, OUTPOST, STRIKE_SITE, type StrikeHands, type StrikeOptions, type StrikePlace } from '../../src/routines/laser-strike.ts';

type Site = Record<string, unknown>;
const worm = (x: number, y: number) => ({ name: 'medium-worm-turret', x, y, worm: true, range: 30 });
const SITE = { platform: false, seen: true, units: 0, speed: 3.6, strength: 1, rate: 1, ports: [], nets: [], poles: [], foes: [worm(0, 0), worm(5, 5)], ghosts: [], lasers: [], bare: [] };
type Op = { op: string; key?: string; button?: number; down?: boolean; x?: number; y?: number };
function fake(site: Site, o: { fails?: string; health?: number | null; power?: object; reply?: (code: string) => unknown; dim?: (n: number) => number[]; now?: (s: { sent: string[] }) => object; hand?: string; seq?: (ops: Op[]) => void } = {}) {
  const state = { mode: 1, sent: [] as string[] };
  const reply = (code: string): unknown => {
    if (o.fails && code.includes(o.fails)) throw new Error('lost');
    const own = o.reply?.(code);
    if (own !== undefined) return own;
    if (code.includes('physical_position')) return { health: 'health' in o ? o.health : 300, now: 0, alerts: [] };
    if (code.includes('cursor_ghost')) return { surface: 'nauvis', mode: state.mode, zoom: 1, opened: 0, ghost: null, tick: 1 };
    if (code.includes('A.parts')) return { ...SITE, ...site };
    if (code.includes('flow_last_tick')) return { satisfaction: 1, output: 0, max: 400e6, demand: 0, steady: 400e6, solar: 0, stored: 0, ...o.power };
    if (code.includes('A.chunks')) return (o.dim ?? (() => []))((JSON.parse(code.match(/\[==\[(.*)\]==\]/)![1]!) as { chunks: unknown[] }).chunks.length);
    if (code.includes('cursor_stack') && !code.includes('cursor_ghost')) return { name: o.hand ?? false };
    if (code.includes('damage_dealt') && o.now) return o.now(state);
    if (code.includes('collision_box') && code.includes('fluidbox_prototypes')) return Object.fromEntries([['medium-electric-pole', 3.5, 9], ['substation', 9, 18], ['roboport']].map(([n, supply, wire]) => [n, { item: n, supports_direction: false, box: { left_top: { x: -0.4, y: -0.4 }, right_bottom: { x: 0.4, y: 0.4 } }, tile_width: 1, tile_height: 1, fluidboxes: [], supply_area: supply, wire }]));
    if (code.includes('can_place_entity')) return Array.from({ length: 400 }, () => [true, false]);
    return [];
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (r: { op: string; code?: string }) => (r.op === 'gui' ? { ok: false, error: 'no' } : { ok: true, result: JSON.stringify(reply(r.code ?? '')) }) },
    openMap: async () => { state.mode = 3; return { ok: true }; }, closeMap: async () => { state.mode = 1; return { ok: true }; }, releaseAll: async () => {},
    looks: { map: async () => { state.mode = 3; return { ok: true }; } },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: state.mode === 1 ? 'game' : 'chart_zoomed_in', density: 2 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + p.x * 4, y: 340 + p.y * 4 }),
    moveMouse: async () => {}, seq: async (ops: Op[]) => { state.sent.push('seq'); o.seq?.(ops); }, type: async () => {}, tap: async (k: string) => { state.sent.push(k); }, click: async () => { state.sent.push('click'); },
  };
  return { h: h as unknown as StrikeHands, state };
}
const strike = async (site: Site, o: Parameters<typeof fake>[1] = {}) => {
  const f = fake(site, o), r = await laserStrike(f.h, { x: 0, y: 0, action: 'strike' });
  assert.deepEqual([f.state.mode, f.state.sent], [1, []], 'the map is closed and nothing was sent');
  assert.equal(r.ok, false);
  return r;
};

test('no nest there, no roboport, a nest too strong: each says so and the next step', async () => {
  assert.match((await strike({ foes: [worm(40.1, 0)] })).reason!, /no worm or spawner is known within 40 tiles of 0, 0\. Next: look_threats/);
  const r = await strike({ poles: [{ name: 'medium-electric-pole', x: -90, y: 0, wire: 9, grid: 1 }] });
  assert.match(r.reason!, /no working roboport reaches .* build a roboport at -36, 0, outside every worm's reach/);
  assert.deepEqual(r.roboport_at, { x: -36, y: 0 });
  assert.match((await strike({ foes: Array.from({ length: 18 }, (_, i) => worm(i, 0)) })).reason!, /too strong for one block: 32 lasers for 18 medium-worm-turret, .* making 1\.2 times together .* no reason to wait\. Next: call laser_strike with action creep/);
});

test('a read that fails and a body in danger end the call, the map is closed', async () => {
  assert.match((await strike({}, { fails: 'A.parts' })).reason!, /broke off: lost/);
  assert.ok(STRIKE_SITE.includes('A.parts'));
  assert.match((await strike({}, { health: null })).reason!, /character is dead/);
});

test('the read of the networks never asks get_supply_counts, which drops the client out of the game', () => {
  assert.doesNotMatch(STRIKE_SITE, /get_supply_counts/);
});

/** Everything a strike on two medium worms asks for, with a roboport 45 tiles west. */
const supply = { 'laser-turret': 60, 'medium-electric-pole': 200, 'repair-pack': 100 };
/** A guard round the roboport, standing and charged. */
const guard = (x: number) => GUARD_SPOTS.slice(0, 8).map((q) => ({ x: x + q.x, y: q.y, on: true }));
const READY: Site = {
  lasers: guard(-45),
  ports: [{ x: -45, y: 0, half: 55, on: true, net: 1, grid: 1 }], nets: [{ id: 1, free: 100, all: 100, supply }],
  poles: [-6, 0, 6].map((y) => ({ name: 'medium-electric-pole', x: -42.5, y: y + 0.5, wire: 9, grid: 1 })),
};
const ready = (o: Parameters<typeof fake>[1], more: Partial<StrikeOptions> = {}) => { const f = fake(READY, o); return laserStrike(f.h, { x: 0, y: 0, action: 'strike', dryRun: true, ...more }).then((r) => ({ r, f })); };

const day = (daytime: number) => ({ daytime, dusk: 0.25, evening: 0.45, morning: 0.55, dawn: 0.75, ticks_per_day: 25000 });

test('solar power counts by day, at night the call says to wait for the sun; accumulators count with what is in them', async () => {
  assert.equal((await ready({})).r.ok, true, (await ready({})).r.reason);
  assert.equal((await ready({ power: { steady: 0, solar: 400e6, day: day(0) } })).r.ok, true);
  const night = (await ready({ power: { steady: 0, solar: 0, peak: 400e6, day: day(0.5) } })).r;
  assert.match((night.missing ?? []).join(), /MW power \(the network can feed 0 MW of them, \d lasers draw [\d.]+ MW while they fire\): wait about \d+ minutes, the sun then brings 400 MW/);
  assert.doesNotMatch((night.missing ?? []).join(), /add generators/);
  assert.match((await ready({ power: { steady: 5e6, solar: 0, max: 400e6, demand: 1e6, stored: 30e6 } })).r.missing!.join(), /\(the network can feed 5 MW of them/);
  assert.equal((await ready({ power: { steady: 0, solar: 400e6, stored: 5e9, day: day(0.5) } })).r.ok, true);
});

test('chunks in reach of a worm that are not in sight: up to a quarter are named, more and nothing is drawn', async () => {
  let all = 0;
  const some = (share: number, more = 0) => ready({ dim: (n) => { all = n; return Array.from({ length: Math.floor(n * share) + more }, (_, i) => i + 1); } });
  const quarter = (await some(0.25)).r;
  assert.equal(quarter.ok, true, quarter.reason);
  assert.match(quarter.notes!.join(), new RegExp(`^${Math.floor(all / 4)} of ${all} chunks from which a worm reaches the block are not in sight, round -?\\d+, -?\\d+`));
  const more = (await some(0.25, 1)).r;
  assert.equal(more.ok, false);
  assert.match(more.missing!.join(), /^sight: .* unknown worms may stand there\. Put a radar/);
});

/** robot_build that draws all, or is stopped after some. */
const builder = (got: string[], answer: object) => (async () => { got.push('drawn'); return answer; }) as unknown as StrikeOptions['build'];
test('the block is noted before the first ghost; a note that fails draws nothing; only a strike that came to its end is clean', async () => {
  const got: string[] = [];
  let place: StrikePlace | undefined;
  const note = async (p: StrikePlace) => { got.push('noted'); place = p; };
  const no = (await ready({}, { dryRun: false, note: async () => { throw new Error('the board is locked'); }, build: builder(got, {}) })).r;
  assert.deepEqual([no.ok, no.clean, got], [false, true, []]);
  assert.match(no.reason!, /nothing was drawn: .*the board is locked/);
  const cut = (await ready({}, { dryRun: false, note, build: builder(got, { ok: false, placed: { 'laser-turret': 8 }, interrupted: 'alarm', reason: 'stopped' }), watchSeconds: 1 })).r;
  assert.deepEqual(got, ['noted', 'drawn']);
  assert.deepEqual([place!.lasers.length, place!.poles.length > 0, place!.ways.length > 0], [8, true, true]);
  assert.ok(place!.lasers.every((l) => l.x > place!.box.left_top.x && l.x < place!.box.right_bottom.x));
  assert.equal(cut.interrupted, 'alarm');
  assert.equal((await ready({}, { note })).r.clean, true, 'a dry run draws nothing');
  assert.equal((await ready({}, { dryRun: false, note, build: builder(got, { ok: false, reason: 'no room' }) })).r.clean, true, 'refused before the first ghost');
  const dead = await ready({ health: 300, now: () => { throw new Cancelled('timeout'); } }, { dryRun: false, note, build: builder(got, { ok: true, placed: { 'laser-turret': 8 } }) });
  assert.deepEqual([dead.r.ok, dead.r.clean, dead.r.interrupted], [false, undefined, 'timeout'], 'stopped while it looked on');
});

const PLACE: StrikePlace = { box: { left_top: { x: -20, y: -8 }, right_bottom: { x: -10, y: 8 } }, lasers: [{ x: -12, y: 0 }, { x: -12, y: 3 }], poles: [], ways: [] };
test('sweep: the ghosts of the noted box go with the planner, and it is clean only when none is left; a body in danger ends it', async () => {
  const ghost = { name: 'laser-turret', x: -12, y: 0 }, spots = [{ state: 'ghost' }, { state: '' }];
  const run = async (o: Parameters<typeof fake>[1]) => { const f = fake({}, { hand: 'deconstruction-planner', ...o }); return { f, r: await laserStrike(f.h, { x: 0, y: 0, action: 'sweep', place: PLACE }) }; };
  const done = await run({ now: (s) => (s.sent.length < 2 ? { spots, foes: [], ghosts: [ghost], marked: 0 } : { spots: [{ state: '' }, { state: 'up' }], foes: [], ghosts: [], marked: 0 }) });
  assert.deepEqual([done.r.ok, done.r.clean, done.f.state.mode], [true, true, 1], done.r.reason);
  assert.match(done.r.line!, /are taken away; 1 of its lasers still stand: action take_back at -15, 0/);
  const stays = await run({ now: () => ({ spots, foes: [], ghosts: [ghost], marked: 0 }) });
  assert.deepEqual([stays.r.ok, stays.r.clean], [false, false]);
  const dead = await run({ health: null });
  assert.deepEqual([dead.r.clean, dead.r.interrupted, dead.f.state.sent], [undefined, 'alarm', []]);
});

test('sweep: a ghost of somebody else in the box stays, does not count as left, and no drag of the planner goes over it', async () => {
  const wall = { name: 'stone-wall', x: -15.5, y: 0.5 }, lasers = [-18, -12].flatMap((x) => [0, 3].map((y) => ({ x, y }))), place = { ...PLACE, lasers };
  let ghosts = [wall, ...lasers.map((l) => ({ name: 'laser-turret', ...l }))], drags = 0;
  const square = (g: { x: number; y: number }, r: number) => ({ left_top: { x: g.x - r, y: g.y - r }, right_bottom: { x: g.x + r, y: g.y + r } });
  const f = fake({}, {
    hand: 'deconstruction-planner',
    now: () => ({ spots: lasers.map((l) => ({ state: ghosts.some((g) => g.name === 'laser-turret' && g.x === l.x && g.y === l.y) ? 'ghost' : '' })), foes: [], ghosts: ghosts.map((g) => ({ ...g, box: square(g, g === wall ? 0.5 : 1) })), marked: 0 }),
    seq: (ops) => { // the planner takes every ghost under its rectangle, as the game does
      const m = ops.filter((q) => q.op === 'mouse_move').map((q) => ({ x: (q.x! - 640) / 4, y: (q.y! - 340) / 4 })), a = m[0], b = m.at(-1);
      if (!a || !b || m.length < 3) return;
      drags++;
      ghosts = ghosts.filter((g) => { const r = g.name === 'stone-wall' ? 0.5 : 1; return g.x + r < a.x || g.x - r > b.x || g.y + r < a.y || g.y - r > b.y; });
    },
  });
  const r = await laserStrike(f.h, { x: 0, y: 0, action: 'sweep', place });
  assert.deepEqual([ghosts, r.ok, r.clean, drags], [[wall], true, true, 2], r.reason);
});

test('old ghosts in the network: the call named for them holds only the kinds and the area of those a worm reaches; none in reach, no area is named', async () => {
  const ghost = (name: string, x: number, y: number) => ({ name, x, y, net: 1 }), pole = ghost('medium-electric-pole', -80, 20), far = [0, 3, 6].map((x) => ghost('laser-turret', -80 + x, 30));
  const said = async (ghosts: object[]) => ((await laserStrike(fake({ ...READY, ghosts }).h, { x: 0, y: 0, action: 'strike', dryRun: true })).missing ?? []).find((m) => /old ghosts/.test(m))!;
  assert.match(await said([...far, pole, ghost('laser-turret', -20, 4.5), ghost('laser-turret', -17, 7.5)]), /^6 old ghosts of laser-turret, medium-electric-pole .*: remove_ghosts with x1 -20, y1 4, x2 -17, y2 8, names "laser-turret" takes the 2 a worm reaches; let the robots finish the others$/);
  assert.match(await said([...far, pole, ghost('laser-turret', -71, 30)]), /: let the robots finish them; those nobody needs go with remove_ghosts$/);
});

/** The lasers of the block a dry run plans, all in the state given. */
const upAll = (n: number, s: object = { state: 'up', power: true, shot: true }) => ({ spots: Array.from({ length: n }, () => s), foes: [worm(0, 0)], ghosts: [], marked: 0 });
test('a cut after enough stand sweeps nothing and says that the block holds; one short of enough does not hold', async () => {
  for (const [power, holds] of [[6, true], [5, undefined]] as const) { // 8 lasers: two thirds are 5.33
    let looks = 0;
    const o: Parameters<typeof fake>[1] = { health: 300, now: () => { if (++looks > 3) o!.health = 200; const l = upAll(60); l.spots = l.spots.map((s, i) => (i < power || i >= 8 ? s : { state: 'ghost' })); return l; } };
    const { r, f } = await ready(o, { dryRun: false, build: builder([], { ok: true, placed: { 'laser-turret': 8 } }) });
    assert.deepEqual([r.ok, r.holds, r.clean, r.interrupted], [false, holds, undefined, 'alarm'], r.reason);
    assert.ok(!f.state.sent.includes('seq'), 'no planner was drawn');
    if (holds) assert.match(r.next!, /holds and shoots on, robots mend it: leave its ghosts\..* make the same call again: it goes on from there/);
  }
});

test('sweep: a block of which enough stand with power is left alone, its ghosts too; without power it is swept', async () => {
  const lasers = [0, 3, 6].map((y) => ({ x: -12, y })), place = { ...PLACE, lasers }, spots = [{ state: 'up', power: true }, { state: 'up', power: true }, { state: 'ghost' }];
  const f = fake({}, { hand: 'deconstruction-planner', now: () => ({ spots, foes: [], ghosts: [{ name: 'laser-turret', ...lasers[2] }], marked: 0 }) });
  const r = await laserStrike(f.h, { x: 0, y: 0, action: 'sweep', place });
  assert.deepEqual([r.ok, r.clean, r.holds, f.state.sent], [true, true, true, []], r.reason);
  assert.match(r.line!, /holds: 2 of 3 lasers stand with power/);
  const dark = fake({}, { hand: 'deconstruction-planner', now: () => ({ spots: spots.map((s) => ({ ...s, power: false })), foes: [], ghosts: [], marked: 0 }) });
  assert.equal((await laserStrike(dark.h, { x: 0, y: 0, action: 'sweep', place })).holds, undefined);
});

test('the next call goes on from a block that holds and draws nothing; one that lost more than a third is no block to go on from', async () => {
  const lasers = [-1, 2, 5].map((y) => ({ x: -18, y })), from = [{ ...PLACE, lasers }], got: string[] = [];
  const go = async (stand: number) => { const f = fake({ ...READY, lasers: [...guard(-45), ...lasers.slice(0, stand).map((l) => ({ ...l, on: true }))] }, { now: () => upAll(60) }); return laserStrike(f.h, { x: 0, y: 0, action: 'strike', from, watchSeconds: 2, build: builder(got, { ok: true, placed: {} }) }); };
  const r = await go(2);
  assert.deepEqual([r.ok, r.clean, got], [true, true, []], r.reason);
  assert.match(r.plan!, /from an earlier call holds/);
  await go(1);
  assert.deepEqual(got, ['drawn', 'drawn'], 'a new block: poles, then lasers');
});

test('repair packs in the roboports of the network count, those of another network do not', async () => {
  const none = { ...supply, 'repair-pack': 0 }, port = (READY.ports as object[])[0]!, net = { id: 1, free: 100, all: 100, supply: none };
  const run = async (packs: number, id = 1) => laserStrike(fake({ ...READY, nets: [net], ports: [port, { ...port, x: -90, net: id, packs }] }).h, { x: 0, y: 0, action: 'strike', dryRun: true });
  assert.equal((await run(8)).ok, true);
  const no = await run(100, 2);
  assert.match(no.missing!.join(), /bring in one trip into .*repair-pack needed 7, there 0, missing 7 \(whole nest 8\)/);
  assert.match(no.notes!.join(), /packs in the roboports count\. .* a buffer-chest .* never take from a requester-chest/);
});

type T = { name: string; x: number; y: number };
const STRONG = [
  ...Array.from({ length: 13 }, (_, i) => ({ name: 'biter-spawner', x: 2 + (i % 5) * 7, y: -14 + Math.floor(i / 5) * 12, worm: false })),
  { name: 'big-worm-turret', x: 0, y: 0, worm: true, range: 38 }, { name: 'small-worm-turret', x: 30, y: 4, worm: true, range: 25 },
  ...[[-3, -12], [-2, 11], [16, -18], [18, 16]].map(([x, y]) => ({ name: 'medium-worm-turret', x: x!, y: y!, worm: true, range: 30 })),
];
const far = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
/** A map that lives: what is drawn stands at once and hangs on the network (unless dark), lasers kill what enough of them reach. */
function living(o: { foes?: object[]; half?: number; port?: number; dark?: boolean; stock?: object; flying?: () => number; /** Construction robots of the network. */ robots?: () => number; /** Nothing dies. */ immortal?: boolean; /** No guard stands round the roboport. */ bare?: boolean; things?: (T & { ghost?: boolean })[]; look?: (w: { things: (T & { ghost?: boolean })[]; batches: T[][]; looks: number }) => void } = {}) {
  const x0 = o.port ?? -60, w = { things: [...(o.bare ? [] : guard(o.port ?? -60).map(({ x, y }) => ({ name: 'laser-turret', x, y }))), ...(o.things ?? [])] as (T & { ghost?: boolean })[], batches: [] as T[][], looks: 0, foes: [...(o.foes ?? STRONG)] as typeof STRONG, places: [] as StrikePlace[] };
  const grid = [-6, 0, 6].map((y) => ({ name: 'medium-electric-pole', x: x0 + 2.5, y: y + 0.5, wire: 9, grid: 1 }));
  const isLaser = (t: T) => t.name === 'laser-turret', at = (l: T[], t: T) => l.find((q) => q.name === t.name && far(q, t) < 0.1);
  const f = fake({}, { hand: 'deconstruction-planner', seq: (ops) => {
    if (!ops.some((q) => q.op === 'mouse_button' && q.down)) return;
    if (ops.some((q) => q.button === MOUSE.right)) w.things = w.things.filter((t) => !(isLaser(t) && far(t, pointer) < 0.5)); // held on a laser: robots take it
    else w.things = w.things.filter((t) => !t.ghost);
  } });
  let pointer = { x: 1e6, y: 1e6 };
  f.h.moveMouse = (async (q: { x: number; y: number }) => { pointer = { x: (q.x - 640) / 4, y: (q.y - 340) / 4 }; }) as never;
  const raw = f.h.bridge.raw.bind(f.h.bridge);
  (f.h.bridge as { raw: unknown }).raw = async (r: { op: string; code?: string }) => {
    const code = r.code ?? '', a = () => JSON.parse(code.match(/\[==\[(.*)\]==\]/)![1]!), ok = (v: unknown) => ({ ok: true, result: JSON.stringify(v) });
    const up = w.things.filter((t) => !t.ghost), lasers = up.filter(isLaser);
    const under = w.things.find((t) => far(t, pointer) < 0.5);
    if (code.includes('cursor_ghost')) return ok({ surface: 'nauvis', mode: f.state.mode, zoom: 1, opened: 0, ghost: null, tick: 1, ...(under ? { selected: under.ghost ? 'entity-ghost' : under.name, at: { x: under.x, y: under.y } } : {}) });
    if (code.includes('A.parts')) return ok({ ...SITE, foes: w.foes, lasers: lasers.map((l) => ({ ...l, on: !o.dark })), ghosts: w.things.filter((t) => t.ghost).map((t) => ({ ...t, net: 1 })), poles: [...grid, ...up.filter((t) => !isLaser(t)).map((t) => ({ ...t, wire: 9, grid: 1 }))],
      ports: [{ x: x0, y: 0, half: o.half ?? 55, on: true, net: 1, grid: 1, packs: 40 }], nets: [{ id: 1, free: 200, all: o.robots?.() ?? 200, flying: o.flying?.(), supply: { 'laser-turret': 300, 'medium-electric-pole': 400, 'repair-pack': 300, ...o.stock } }] });
    if (code.includes('damage_dealt')) {
      w.looks++;
      o.look?.(w);
      const now = w.things.filter((t) => !t.ghost && isLaser(t));
      if (!o.immortal) w.foes = w.foes.filter((e) => !shotAt(now, e));
      return ok({ spots: (a().list as T[]).map((t) => { const q = at(w.things, t) as { ghost?: boolean } | undefined; return q ? { state: q.ghost ? 'ghost' : 'up', power: !q.ghost && !o.dark, shot: true } : { state: '' }; }), foes: w.foes, ghosts: w.things.filter((t) => t.ghost).map((t) => ({ ...t, box: { left_top: { x: t.x - 1, y: t.y - 1 }, right_bottom: { x: t.x + 1, y: t.y + 1 } } })), marked: 0, units: 0 });
    }
    return raw(r as never);
  };
  const build = (async (_h: unknown, b: { entities: T[] }) => { w.batches.push(b.entities); for (const e of b.entities) if (!at(w.things, e)) w.things.push({ ...e }); return { ok: true, placed: {} }; }) as unknown as StrikeOptions['build'];
  const call = (more: Partial<StrikeOptions> = {}) => laserStrike(f.h, { x: 8, y: 0, action: 'creep', build, note: async (p) => { w.places.push(p); }, ...more });
  return { w, f, call, kinds: () => w.batches.map((b) => [...new Set(b.map((t) => (isLaser(t) ? 'lasers' : 'poles')))].join('+')) };
}

test('a strike and a creep draw the poles alone, and no laser before they stand with power; with none in time no laser is drawn and the answer says why', async () => {
  const small = [worm(0, 0), worm(5, 5)];
  for (const action of ['strike', 'creep'] as const) {
    const good = living({ foes: small, port: -45 }), r = await good.call({ x: 0, action });
    assert.equal(r.ok, true, r.reason);
    assert.ok(good.kinds().length && good.kinds().every((k, i) => k === (i % 2 ? 'lasers' : 'poles')), `${action}: ${good.kinds()}`);
    const dark = living({ foes: small, port: -45, dark: true, bare: true }), no = await dark.call({ x: 0, action });
    assert.deepEqual(dark.kinds(), ['poles'], action);
    assert.deepEqual([no.ok, no.clean], [false, true]);
    assert.match(no.reason!, /no laser was drawn: 1[5-7] s after the drawing (\d+) of \1 medium-electric-pole of the block stand and 0 have power: they stand, but no wire joins them.* No construction robot is on the way, all 200 are idle/);
  }
});

test('a pole of the block that fell is mended before any laser: the waiting lasers go off the map and are drawn again once it stands', async () => {
  let hit = 0;
  const v = living({ foes: [worm(0, 0), worm(5, 5)], port: -45, look: (w) => {
    if (w.batches.length === 2 && !hit) { hit = 1; const pole = w.batches[0]![0]!, l = w.batches[1]![0]!; for (const t of w.things) if (far(t, pole) < 0.1 || far(t, l) < 0.1) t.ghost = true; }
    if (w.batches.length === 3) for (const t of w.things) if (t.name !== 'laser-turret') delete t.ghost;
  } });
  const r = await v.call({ x: 0, action: 'strike' });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([hit, v.kinds()], [1, ['poles', 'lasers', 'poles', 'lasers']]);
});

test('the nest too strong for one block falls by creep in one call or several: the first block out of every worm\'s reach, each block noted, then outpost and take_back', async () => {
  const no = await living().call({ action: 'strike' });
  assert.match(no.reason!, /too strong for one block: .* Next: call laser_strike with action creep at the same place/);
  const v = living({ half: 100 });
  const dry = await v.call({ dryRun: true });
  assert.equal(dry.ok, true, dry.reason);
  assert.match(dry.notes!.join(), /the way as far as the roboport reaches: \d+ blocks, \d+ lasers/);
  assert.match(dry.stay!, /^stay at the store by the roboport at -60, 0 or farther back, not behind the front block, and out of every worm's reach \(38 tiles\): you stand 0 tiles from the worm at 0, 0, go back now$/);
  assert.equal(v.w.batches.length, 0);
  let r = await v.call({ creepSeconds: 1 });
  assert.deepEqual([r.ok, r.steps, r.held], [true, 1, [true]], r.reason);
  assert.match(r.next!, /action creep again at the same place goes on from it/);
  for (const l of v.w.places[0]!.lasers) for (const e of STRONG) if (e.worm) assert.ok(far(l, e) > reachOf(e as never));
  assert.match((await v.call({ dryRun: true, from: v.w.places })).stay!, /^stay at the store by the roboport at -60, 0 or farther back/, 'stepping');
  r = await v.call({ creepSeconds: 3000 });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.line!, /the nest is dead/);
  assert.equal(r.dead, true);
  assert.match(r.next!, /action outpost at .*; action take_back at /);
  assert.deepEqual([v.w.foes.length, r.held, r.clean], [0, undefined, true]);
  assert.equal(v.w.places.length * 2, v.w.batches.length);
  for (let i = 1; i < v.w.places.length; i++) for (const l of v.w.places[i]!.lasers) assert.ok(v.w.places[i - 1]!.lasers.some((c) => far(c, l) <= 16), `block ${i + 1}`);
});

test('a creep tells which lasers its looks found standing, with the tick from before the look, each block once in 10 s', async () => {
  const told: { lasers: { x: number; y: number }[]; tick: number }[] = [], v = living({ half: 100 });
  const r = await v.call({ creepSeconds: 1, seen: { tick: async () => 7, tell: async (lasers, tick) => { told.push({ lasers, tick }); } } });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(told.map((x) => [x.tick, x.lasers.length]), [[7, v.w.places[0]!.lasers.length]]);
});

test('a creep whose block loses more than a third goes no step on: it waits for the mending, and goes on when it is whole; else its ghosts go', async () => {
  for (const heals of [true, false]) {
    let lost = 0;
    const v = living({ half: 100, look: (w) => {
      if (w.batches.length !== 2) return;
      const l = w.things.filter((t) => t.name === 'laser-turret' && !inGuard(t, -60));
      if (!lost && l.length) lost = w.looks + 1; // it stood once
      else if (w.looks === lost) l.slice(0, 11).forEach((t) => { t.ghost = true; }); // 30 lasers: 19 left
      else if (heals && w.looks === lost + 20) l.forEach((t) => { delete t.ghost; });
    } });
    const r = await v.call({ creepSeconds: 1 });
    assert.equal(v.w.batches.length, 2, 'no further step');
    assert.deepEqual([r.ok, r.held], [heals, [heals]], r.reason);
    if (!heals) { assert.match(r.line!, /more than a third of the block was lost and not mended in 45 s/); assert.equal(v.w.things.filter((t) => t.ghost).length, 0); }
  }
});

test('a new call finds the front block short of a third by the map alone and mends it, poles first, before any step; without lasers in the network it says how many', async () => {
  const first = living({ half: 100 });
  await first.call({ creepSeconds: 1 });
  const place = first.w.places[0]!, lasers = place.lasers.map((l, i) => ({ name: 'laser-turret', ...l, ...(i < 11 ? { ghost: true } : {}) })), things = [...lasers, ...place.poles, ...place.ways];
  const gone = [...lasers.filter((l) => !l.ghost), ...place.poles, ...place.ways];
  const none = living({ half: 100, things: gone, stock: { 'laser-turret': 3 } }), no = await none.call({ from: [place] });
  assert.equal(none.w.batches.length, 0);
  assert.match(no.reason!, /mending comes first: 19 of 30 lasers of the front block .* lacks 8 laser-turret/);
  const v = living({ half: 100, things: gone }), r = await v.call({ from: [place], creepSeconds: 1 });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(v.kinds(), ['poles', 'lasers']);
  assert.deepEqual(v.w.places, [place], 'the same block, noted anew');
  assert.match(r.stay!, /^stay at the store by the roboport at -60, 0 or farther back/, 'mending');
  assert.match(no.stay!, /^stay at the store by the roboport at -60, 0 or farther back/);
  const map = living({ half: 100, things });
  assert.match((await map.call({ dryRun: true })).plan!, /^mending first: /, 'known by its ghosts without a note');
});

test('what a creep asks for: once for the whole way, half as many lasers again, no repair pack', async () => {
  const r = await living({ half: 100, stock: { 'laser-turret': 5 } }).call({ dryRun: true }), sum = Number(r.notes!.join().match(/blocks, (\d+) lasers/)![1]);
  assert.equal(r.missing!.length, 1);
  const [, need, missing] = r.missing![0]!.match(/^bring in one trip into .*: laser-turret needed (\d+), there 5, missing (\d+) \(whole nest \d+\); medium-electric-pole needed \d+, there 400, missing 0 \(whole nest \d+\)$/)!.map(Number);
  assert.equal(missing, need! - 5);
  assert.match(r.missing![0]!, new RegExp(`\\(whole nest ${Math.ceil(sum * 1.5)}\\)`));
  assert.match(r.notes!.join(), new RegExp(`for the whole nest, as far as the roboport reaches: ${Math.ceil(sum * 1.5)} laser-turret, \\d+ medium-electric-pole(,for |$)`));
});

test('substations in the store feed one block each, the next three with 3 and no medium poles; blocks without one ask for medium poles and name the substation first', async () => {
  const first = living({ half: 100 });
  await first.call({ creepSeconds: 1 }); // the first block stands: the next ones are steps of up to 12 lasers
  const next = async (substation: number) => { const v = living({ half: 100, things: [...first.w.things], stock: { substation, 'medium-electric-pole': 0 } }); return { v, r: await v.call({ dryRun: true, from: first.w.places }) }; };
  const three = await next(3);
  assert.equal(three.r.ok, true, `${three.r.reason}`);
  await three.v.call({ from: first.w.places, creepSeconds: 1 });
  assert.deepEqual(three.v.w.batches[0]!.map((t) => t.name), ['substation']);
  assert.match((await next(0)).r.missing!.join(), /substation \(\d+\), or as substitute medium-electric-pole needed \d+, there 0/);
});

test('where the square of the roboport ends the creep names the place of the next one', async () => {
  const v = living({ half: 45 }), r = await v.call({ creepSeconds: 3000 });
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.roboport_at && v.w.foes.every((e) => far(e, r.roboport_at!) >= (e.worm ? reachOf(e as never) : 35)), JSON.stringify(r.roboport_at));
  assert.match(r.next!, /square of the roboport ends here: robot_build a roboport at /);
  assert.deepEqual(r.held, v.w.places.map(() => true));
});

/** The nest with the second block just drawn: it stands in the worms' fire and reaches nothing. Some of its lasers fall at every look. */
const bait = (falls: number, more: Parameters<typeof living>[0] = {}, then?: (w: { things: (T & { ghost?: boolean })[]; batches: T[][] }) => void) => living({ half: 100, ...more, look: (w) => {
  if (w.batches.length !== 4) return;
  const second = w.batches[3]!, own = w.things.filter((t) => second.some((q) => far(q, t) < 0.1));
  own.slice(0, falls).forEach((t) => { t.ghost = true; });
  then?.(w);
} });

test('a block that worms outrange is bait: the next wave is drawn in its cover while it is under fire and not whole, by steps of 8 to 10 tiles, and the wave that reaches the worms stands 16 to 20 tiles from them', async () => {
  let waited = 0;
  const v = bait(3, {}, () => { waited++; }), r = await v.call({ creepSeconds: 3000 }); // 9 of 12 stand: more than two thirds, never whole
  assert.equal(r.ok, true, r.reason);
  assert.match(r.line!, /the nest is dead/);
  assert.equal(r.dead, true);
  assert.ok(waited <= 2, `${waited} looks at the bait before the next wave`);
  const [, second, third] = v.w.places as [StrikePlace, StrikePlace, StrikePlace];
  assert.ok(outranged(second.lasers, STRONG as never).length > 0 && !STRONG.some((e) => shotAt(second.lasers, e)), 'only damaged where it stands');
  assert.deepEqual([second.bait, v.w.places[0]!.bait], [true, undefined]);
  const front = Math.min(...STRONG.filter((e) => e.worm).flatMap((e) => third.lasers.map((l) => far(l, e))));
  assert.ok(front >= 16 && front <= 20.5, `front ${front}`);
  const ahead = Math.min(...second.lasers.map((l) => Math.abs(l.x))) - Math.min(...third.lasers.map((l) => Math.abs(l.x)));
  assert.ok(ahead >= 8 && ahead <= 10, `${ahead} tiles ahead`);
  assert.deepEqual(v.kinds().slice(4, 6), ['poles', 'lasers'], 'power first here too');
});

test('no next wave with too little supply: said before the first block; in the middle the bait stays and is mended, and goes back only when nothing is left to mend it with', async () => {
  const early = living({ half: 100, stock: { 'laser-turret': 10 } }), no = await early.call();
  assert.equal(early.w.batches.length, 0);
  assert.match(no.notes!.join(), /This first block is drawn with \d+ lasers in the store; the next one needs \d+ more/);
  assert.match(no.missing!.join(), /laser-turret needed \d+, there 10, missing \d+/);
  for (const left of [10, 0]) {
    const stock = { 'laser-turret': 300 }, v = bait(0, { stock }, () => { stock['laser-turret'] = left; }), r = await v.call({ creepSeconds: 3000 });
    assert.equal(r.ok, false);
    assert.equal(v.w.batches.length, 4, 'no third block');
    const second = v.w.places[1]!, stand = v.w.things.filter((t) => second.lasers.some((l) => far(l, t) < 0.1)).length;
    if (left) { assert.equal(stand, 12); assert.match(r.reason!, /stays as bait for .* and is mended: leave it/); assert.deepEqual(r.held, [true, true]); }
    else { assert.equal(stand, 0); assert.match(r.reason!, /nothing left to mend them: robots take them back/); assert.deepEqual([r.held, r.taken], [[true, false], 12]); }
  }
});

test('bait that lost more than a third is no block given up: its ghosts stay, also for the next agent that looks, as long as the network has lasers', async () => {
  const v = bait(6), r = await v.call({ creepSeconds: 200 }), second = v.w.places[1]!;
  assert.doesNotMatch(r.line ?? '', /given up/);
  assert.deepEqual(r.held, [true, true], r.reason);
  assert.equal(v.w.things.filter((t) => t.ghost).length, 6);
  const sweep = async (stock: object) => laserStrike(living({ half: 100, things: v.w.things, stock }).f.h, { x: 0, y: 0, action: 'sweep', place: second });
  assert.equal((await sweep({})).holds, true);
  assert.equal((await sweep({ 'laser-turret': 0 })).holds, undefined);
});

test('a pole stage that was stopped after some poles stood draws no laser', async () => {
  const v = living({ foes: [worm(0, 0), worm(5, 5)], port: -45 }), batches: T[][] = [];
  const build = (async (_h: unknown, b: { entities: T[] }) => { batches.push(b.entities); return { ok: false, placed: { 'medium-electric-pole': 2 }, interrupted: 'alarm', reason: 'stopped by an alarm' }; }) as unknown as StrikeOptions['build'];
  for (const action of ['strike', 'creep'] as const) {
    batches.length = 0;
    const r = await v.call({ x: 0, action, build });
    assert.deepEqual([r.ok, r.clean, r.interrupted, batches.length], [false, undefined, 'alarm', 1], action);
    assert.ok(batches[0]!.every((t) => t.name !== 'laser-turret'));
  }
});

test('a creep draws the bait as soon as the store has that one block: 33 lasers with far more needed up to the reaching block; 10 are refused with the list', async () => {
  const needed = async (more: Parameters<typeof living>[0], o: Partial<StrikeOptions> = {}) => {
    const r = await living({ half: 100, ...more }).call({ dryRun: true, ...o });
    return { r, need: Number(r.missing?.join().match(/laser-turret needed (\d+)/)?.[1]) };
  };
  const { r: none, need } = await needed({ stock: { 'laser-turret': 0 } });
  assert.ok(need > 10 && need <= 30, `${need}: the first block alone`);
  const drawn = (await needed({ stock: { 'laser-turret': 33 } })).r;
  assert.equal(drawn.ok, true, drawn.missing?.join());
  const [, next, upTo] = drawn.notes!.join().match(/the next one needs (\d+) more, the blocks up to the one that reaches the worms (\d+) more/)!.map(Number);
  assert.ok(need + upTo! > 33 && next! > 0, `${need} + ${upTo}: more than the store has`);
  assert.match(drawn.notes!.join(), /for the whole nest, as far as the roboport reaches: \d+ laser-turret/);
  assert.equal((await needed({ stock: { 'laser-turret': need } })).r.ok, true);
  for (const stock of [10, need - 1]) assert.match((await needed({ stock: { 'laser-turret': stock } })).r.missing!.join(), new RegExp(`laser-turret needed ${need}, there ${stock}, missing ${need - stock} \\(whole nest \\d+\\)`));
  assert.doesNotMatch(none.missing!.join(), /repair-pack/);
  const first = living({ half: 100 });
  await first.call({ creepSeconds: 1 });
  const rest = (await needed({ things: first.w.things, stock: { 'laser-turret': 0 } }, { from: first.w.places })).need;
  assert.ok(rest > 0, `${rest}`);
});

test('lasers that robots carry are not missing: no refusal when mending, and bait is not taken back', async () => {
  const first = living({ half: 100 });
  await first.call({ creepSeconds: 1 });
  const place = first.w.places[0]!, things = [...place.lasers.slice(11).map((l) => ({ name: 'laser-turret', ...l })), ...place.poles, ...place.ways];
  const mend = await living({ half: 100, things, stock: { 'laser-turret': 0 }, flying: () => 11 }).call({ from: [place], dryRun: true });
  assert.match(mend.plan ?? mend.reason!, /^mending first: /);
  let flying = 0;
  const stock = { 'laser-turret': 300 }, v = bait(0, { stock, flying: () => flying }, () => { stock['laser-turret'] = 0; flying = 300; }), r = await v.call({ creepSeconds: 3000 });
  assert.doesNotMatch(r.reason ?? '', /take them back|bring in one trip/);
  assert.equal(r.taken, undefined);
});

test('a held block with one laser that reaches the nest is not gone on with: a new one is planned', async () => {
  const lasers = [{ x: -23, y: 0 }, { x: -30, y: 0 }, { x: -30, y: 3 }, { x: -30, y: 6 }], from = [{ ...PLACE, lasers }];
  const r = await laserStrike(fake({ ...READY, lasers: [...guard(-45), ...lasers.map((l) => ({ ...l, on: true }))] }).h, { x: 0, y: 0, action: 'strike', from, dryRun: true });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.plan!, /^\d+ laser-turret in 2 rows/);
});

const inGuard = (l: { x: number; y: number }, port: number) => GUARD_SPOTS.some((q) => far(l, { x: port + q.x, y: q.y }) < 0.1);
test('a store without a guard gets one first: its poles, its lasers, then the block; 6 charged lasers within 15 tiles make it needless', async () => {
  for (const action of ['strike', 'creep'] as const) {
    const v = living({ foes: [worm(0, 0), worm(5, 5)], port: -45, bare: true }), dry = await v.call({ x: 0, action, dryRun: true });
    assert.match(dry.plan!, /before it a guard of 8 laser-turret and \d+ \S+ round the store at -45, 0$/);
    const r = await v.call({ x: 0, action });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(v.kinds().slice(0, 4), ['poles', 'lasers', 'poles', 'lasers'], action);
    const first = v.w.batches[1]!;
    assert.ok(first.length === 8 && first.every((l) => inGuard(l, -45)), JSON.stringify(first));
    assert.ok(first.every((a, i) => first.slice(i + 1).every((b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) >= 3)), 'a free tile between them');
    assert.ok(v.w.batches[3]!.every((l) => !inGuard(l, -45)));
  }
  const at = async (n: number, on = true) => (await ready({}, {})).f && laserStrike(fake({ ...READY, lasers: guard(-45).slice(0, n).map((l) => ({ ...l, on })) }).h, { x: 0, y: 0, action: 'strike', dryRun: true });
  assert.equal((await at(6)).guard, undefined);
  assert.equal((await at(5)).guard!.spots.filter((s) => s.name === 'laser-turret').length, 3);
  const dark = await at(8, false);
  assert.deepEqual([dark.ok, dark.guard], [true, undefined], 'dark lasers guard nothing and leave no place: a note, not a refusal');
  assert.match(dark.notes!.join(), /has no guard and none fits/);
});

test('the guard counts in the supply list, and a refused dry run still says that the store has none, with the spots', async () => {
  const run = async (lasers: number) => laserStrike(fake({ ...READY, lasers: [], nets: [{ id: 1, free: 100, all: 100, supply: { ...supply, 'laser-turret': lasers } }] }).h, { x: 0, y: 0, action: 'strike', dryRun: true });
  assert.equal((await run(16)).ok, true);
  const r = await run(15);
  assert.equal(r.ok, false);
  assert.match(r.missing!.join(), /laser-turret needed 16, there 15, missing 1/);
  assert.match(r.reason!, /Also the store at -45, 0 has no guard \(0 of 6 charged lasers within 15 tiles\)$/);
  assert.match(r.next!, /^bring all of that.*The guard alone: place it now, robot_build .*laser-turret -40, 0/);
});

test('take_back leaves the guard of a roboport that stands and names it', async () => {
  const block = [0, 3, 6].map((y) => ({ x: -20, y })), all = [...guard(-45), ...block].map(({ x, y }) => ({ name: 'laser-turret', x, y, marked: false }));
  const go = async (x: number, ports: unknown) => {
    const f = fake({ ...READY, ports, lasers: all });
    const raw = f.h.bridge.raw.bind(f.h.bridge);
    (f.h.bridge as { raw: unknown }).raw = async (q: { op: string; code?: string }) => (q.code?.includes('want[n] = true') ? { ok: true, result: JSON.stringify(all.filter((t) => far(t, { x, y: 0 }) <= 16)) }
      : q.code?.includes('logistic_mode') ? { ok: true, result: JSON.stringify({ chests: [{ name: 'storage-chest', position: { x: -45, y: 3 }, mode: 'storage', network: 1, contents: {} }], networks: [], ports: [] }) } : raw(q as never));
    return laserStrike(f.h, { x, y: 0, action: 'take_back', dryRun: true });
  };
  const only = await go(-45, READY.ports);
  assert.deepEqual([only.ok, only.notes], [true, ['8 lasers round the roboport at -45, 0 are the guard of the store and stay']]);
  assert.match(only.line!, /only the guard of the store/);
  assert.doesNotMatch((await go(-45, [])).line ?? '', /guard/, 'no roboport, no guard');
  // A block beside the port is none of its guard, however near.
  all.splice(8, 3, ...[9, 12].flatMap((x) => [0, 3, 6].map((y) => ({ name: 'laser-turret', x: -45 + x, y, marked: false }))));
  assert.match((await go(-35, READY.ports)).line!, /^6 laser turrets would be taken back/);
});

/** A robots read that keeps to the cap it is asked for, as the Lua does. */
const chestRead = (code: string, chests: object[]) => {
  const max = (JSON.parse(code.match(/\[==\[(.*)\]==\]/)![1]!) as { max_chests: number }).max_chests;
  return { chests: chests.slice(0, max), networks: [], ports: [], omitted: { ports: 0, chests: Math.max(0, chests.length - max) } };
};
const chestsOf = (n: number, mode: string) => Array.from({ length: n }, (_, i) => ({ name: `${mode}-chest`, position: { x: i, y: 40 }, mode, network: 1 }));

test('take_back finds a storage-chest that comes after hundreds of other chests, and says so when not all were read', async () => {
  const block = [0, 3, 6].map((y) => ({ name: 'laser-turret', x: -20, y, marked: false }));
  const go = async (chests: object[]) => {
    const f = fake({ ...READY, lasers: block }, { reply: (code) => (code.includes('want[n] = true') ? block : code.includes('logistic_mode') ? chestRead(code, chests) : undefined) });
    return laserStrike(f.h, { x: -20, y: 3, action: 'take_back', dryRun: true });
  };
  const found = await go([...chestsOf(400, 'requester'), ...chestsOf(1, 'storage')]);
  assert.equal(found.ok, true, found.reason);
  assert.match((await go(chestsOf(400, 'requester'))).reason!, /^the network has no storage-chest/);
  const cut = (await go([...chestsOf(2000, 'requester'), ...chestsOf(1, 'storage')])).reason!;
  assert.match(cut, /among the 2000 logistic chests that were read, and 1 more were not read: whether it has one is unknown/);
  assert.doesNotMatch(cut, /has no storage-chest/);
});

test('a strike that lacks lasers names the chest to bring them to, also when 100 other chests come first', async () => {
  const chests = [...chestsOf(100, 'requester'), { name: 'passive-provider-chest', position: { x: -45, y: 3 }, mode: 'passive-provider', network: 1 }];
  const f = fake({ ...READY, nets: [{ id: 1, free: 100, all: 100, supply: { ...supply, 'laser-turret': 0 } }] }, { reply: (code) => (code.includes('logistic_mode') ? chestRead(code, chests) : undefined) });
  const r = await laserStrike(f.h, { x: 0, y: 0, action: 'strike', dryRun: true });
  assert.match(JSON.stringify(r), /the passive-provider-chest at -45, 3/);
});

test('a strike and a creep say in the dry run that robots cannot put lasers back without a storage-chest', async () => {
  for (const action of ['strike', 'creep'] as const) {
    const go = async (chests: object[]) => (await ready({ reply: (code) => (code.includes('logistic_mode') ? chestRead(code, chests) : undefined) }, { action })).r;
    const none = await go(chestsOf(2, 'passive-provider'));
    assert.equal(none.ok, true, none.reason);
    assert.match(none.notes!.join(), /the network has no storage-chest, and without one robots cannot put lasers back: build one inside the logistic square of the roboport/);
    for (const chests of [[...chestsOf(100, 'requester'), ...chestsOf(1, 'storage')], chestsOf(2001, 'requester')]) assert.doesNotMatch((await go(chests)).notes?.join() ?? '', /storage-chest, and without/, action);
  }
});

const corners = (x: number) => [[2.5, 2.5], [-2.5, -2.5], [-2.5, 2.5], [2.5, -2.5]].map(([dx, dy]) => ({ name: 'medium-electric-pole', x: x + dx!, y: dy!, wire: 9, grid: 1 }));
const dryAt = (site: Site, x = 0) => laserStrike(fake({ ...READY, ...site }).h, { x, y: 0, action: 'strike', dryRun: true });
test('a raided guard: the poles that stand cover its spots, only the missing lasers are drawn', async () => {
  const r = await dryAt({ lasers: guard(-45).slice(0, 5), poles: [...(READY.poles as object[]), ...corners(-45)] });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.guard!.spots.map((s) => s.name), ['laser-turret', 'laser-turret', 'laser-turret']);
});

test('a guard only where the store is forward and no turrets stand round it; no room for one is no refusal', async () => {
  const boxed = { lasers: [], foes: [worm(100, 0)] };
  const rear = await dryAt(boxed, 100);
  assert.doesNotMatch(`${rear.reason} ${rear.notes}`, /guard/);
  assert.equal((await dryAt({ lasers: [] })).guard !== undefined, true);
  const armed = await dryAt({ lasers: [], turrets: GUARD_SPOTS.slice(0, 6).map((q) => ({ x: -45 + q.x, y: q.y })) });
  assert.deepEqual([armed.ok, armed.guard], [true, undefined]);
});

test('no guard spot in the reach of a known worm', async () => {
  for (const port of [-25, -35]) {
    const v = living({ foes: [worm(0, 0)], port, bare: true }), r = await v.call({ x: 0, action: 'strike', dryRun: true });
    const spots = r.guard?.spots ?? [];
    assert.ok(spots.every((s) => far(s, { x: 0, y: 0 }) > 30), JSON.stringify(spots));
    if (port === -35) assert.ok(spots.length > 0, r.reason);
  }
});

test('supply for the guard or the block but not both: the guard goes up alone and the block says what it lacks', async () => {
  const v = living({ foes: [worm(0, 0), worm(5, 5)], port: -45, bare: true, stock: { 'laser-turret': 15 } }), r = await v.call({ x: 0, action: 'strike' });
  assert.equal(r.ok, false);
  assert.deepEqual(v.kinds(), ['poles', 'lasers']);
  assert.ok(v.w.batches[1]!.every((l) => inGuard(l, -45)));
  assert.match(r.reason!, /the guard of the store at -45, 0 is up; no block is drawn/);
  assert.match(r.missing!.join(), /laser-turret needed 8, there 7, missing 1/);
});

test('a roboport 14 tiles beside the first block: no footprint of the block on one of the guard round it', async () => {
  const v = living({ foes: STRONG.map((e) => ({ ...e, y: e.y + 14 })), port: -50, bare: true, half: 100 });
  const r = await v.call({ y: 14, creepSeconds: 1 });
  assert.equal(r.ok, true, r.reason);
  const [gp, gl, bp, bl] = v.w.batches, half = (n: string) => (n === 'medium-electric-pole' ? 0.5 : 1);
  assert.ok(gl!.every((l) => inGuard(l, -50)), 'the guard goes up first');
  const hits = [...bp!, ...bl!].filter((a) => [...gp!, ...gl!].some((b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) < half(a.name) + half(b.name)));
  assert.deepEqual(hits, []);
});

test('where creep asks for a new roboport it says in the same line that its guard goes up first, and the edge names a store without one', async () => {
  const r = await living({ half: 45 }).call({ creepSeconds: 3000 });
  assert.match(r.next!, /robot_build a roboport at .*; its guard of lasers goes up first, before any goods go in: 8 laser-turret and 4 medium-electric-pole; then put construction robots/);
  const sub = await living({ half: 45, stock: { substation: 20 } }).call({ creepSeconds: 3000 });
  assert.match(sub.next!, /before any goods go in: 8 laser-turret and 1 substation;/);
  const v = living({ half: 45 });
  await v.call({ creepSeconds: 3000 });
  // The guard falls with the last block: the call ends at the edge without going back for it.
  const raided = living({ half: 45, look: (w) => { if (w.batches.length === v.w.batches.length) w.things = w.things.filter((t) => t.name !== 'laser-turret' || !inGuard(t, -60)); } });
  const edge = await raided.call({ creepSeconds: 3000 });
  assert.match(edge.next!, /square of the roboport ends here: .*\. The guard alone: place it now, robot_build .*laser-turret/);
  assert.match(edge.notes!.join(), /the store at -60, 0 has no guard \([0-5] of 6 charged lasers within 15 tiles\)/);
  assert.ok(edge.guard!.spots.length);
});

test('bait is mended while the call has lost a third of its construction robots at most; past that its ghosts go and it says so', async () => {
  for (const [left, redrawn] of [[100, true], [99, false]] as const) {
    let robots = 150;
    const v = bait(6, { robots: () => robots }, () => { robots = left; }), r = await v.call({ creepSeconds: 200 });
    assert.equal(/it is not redrawn any more/.test(r.reason ?? ''), !redrawn, r.reason ?? r.line);
    assert.equal(v.w.things.filter((t) => t.ghost).length, redrawn ? 6 : 0);
    if (!redrawn) assert.match(r.reason!, /51 of the 150 construction robots/);
  }
});

test('the lost robots are counted from the noted block, not anew at each call', async () => {
  let robots = 150;
  const v = bait(6, { robots: () => robots }, () => { robots = 120; });
  await v.call({ creepSeconds: 200 });
  assert.ok(v.w.places.length && v.w.places.every((p) => p.robots === 150), JSON.stringify(v.w.places.map((p) => p.robots)));
  robots = 99;
  const r = await v.call({ from: v.w.places, creepSeconds: 200 });
  assert.match(r.reason ?? '', /51 of the 150 construction robots/, r.line);
});

/** Live on 2026-12-25, moved so that the roboport at -658, -220 is at 0, 0: the front block at y -273 and -270, a medium worm and a spawner beyond its range. */
const LIVE = { block: [-53, -50].flatMap((y) => [-29, -26, -23, -20, -17, -14].map((x) => ({ x, y }))), worm: { ...worm(-47, -70), range: 30 }, spawner: { name: 'biter-spawner', x: -29, y: -80, worm: false } };
const liveCreep = async (foes: object[], immortal = false) => {
  const place: StrikePlace = { box: { left_top: { x: -30, y: -54 }, right_bottom: { x: -13, y: -49 } }, lasers: LIVE.block, poles: [], ways: [] };
  // a square of 31: no block fits nearer, as live, where the square ended 2 tiles beyond the block
  const v = living({ port: 0, half: 31, foes, immortal, things: LIVE.block.map((l) => ({ name: 'laser-turret', ...l })) });
  return { v, r: await v.call({ x: -37, y: -75, from: [place], creepSeconds: 3000 }) };
};
test('creep where nothing is in the front block\'s range ends at once with the place of the next roboport', async () => {
  const { v, r } = await liveCreep([LIVE.worm, LIVE.spawner]);
  assert.match(r.next!, /square of the roboport ends here: robot_build a roboport at /, r.reason ?? r.next);
  assert.ok(r.roboport_at);
  assert.deepEqual([v.w.looks, v.w.batches.length], [0, 0]);
});
test('creep waits for what the front block shoots at only while the nest gets smaller', async () => {
  const near = { name: 'biter-spawner', x: -22, y: -70, worm: false };
  const { v, r } = await liveCreep([LIVE.worm, LIVE.spawner, near], true);
  assert.match(r.next!, /square of the roboport ends here/, r.reason ?? r.next);
  assert.ok(v.w.looks > 0 && v.w.batches.length === 0);
  const dies = await liveCreep([LIVE.worm, LIVE.spawner, near]);
  assert.ok(!dies.v.w.foes.some((e) => e.x === near.x), 'it died while waited for');
  assert.match(dies.r.next!, /square of the roboport ends here/, dies.r.reason ?? dies.r.next);
});

test('repair packs never refuse or stop a creep, nor take its bait back; the answer says to keep them out', async () => {
  const none = { 'repair-pack': 0 }, keep = /for a creep keep repair packs out of the roboport and the store until the nest is dead; bait is replaced, not mended/;
  const dry = await living({ half: 100, stock: none }).call({ dryRun: true });
  assert.equal(dry.ok, true, dry.reason);
  assert.match(dry.notes!.join(), keep);
  const stock = { 'laser-turret': 300, 'repair-pack': 300 }, v = bait(0, { stock }, () => { stock['repair-pack'] = 0; }), r = await v.call({ creepSeconds: 3000 });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.taken, undefined);
  assert.match(r.line!, /the nest is dead/);
  assert.equal(r.dead, true);
});

test('between two stages a creep waits for idle robots, not for ever and not in a network of fewer than 10', async () => {
  const run = async (all: number, back: number) => {
    let reads = 0, free = 200;
    const v = living({ half: 100, robots: () => all, look: (w) => { if (w.batches.length === 2) free = 8; } });
    const raw = v.f.h.bridge.raw.bind(v.f.h.bridge);
    (v.f.h.bridge as { raw: unknown }).raw = async (q: { code?: string }) => {
      const out = await raw(q as never) as unknown as { result: string };
      if (!q.code?.includes('A.parts')) return out;
      const site = JSON.parse(out.result);
      if (free < 200 && ++reads > back) free = 200;
      site.nets[0].free = free;
      return { ...out, result: JSON.stringify(site) };
    };
    return { r: await v.call({ creepSeconds: 3000, idleSeconds: 3 }), v };
  };
  const waited = await run(200, 2);
  assert.match(waited.r.line!, /the nest is dead/, waited.r.reason);
  for (const all of [200, 9]) {
    const { r, v } = await run(all, 1000);
    assert.match(r.reason!, /idle construction robots/);
    assert.equal(v.w.batches.length, 2);
  }
});

// 2026-12-25, 20:41 to 20:47: a creep under way wanted 33 lasers for its whole wave with 32 in the store, and lasers stood unused near by.
const SPAWNERS = [-12, -4, 4, 12].flatMap((y) => [0, 6, 12, 18, 24].map((x) => ({ name: 'biter-spawner', x, y, worm: false })));
const rows = (n: number, x: number, y: number) => Array.from({ length: n }, (_, i) => ({ name: 'laser-turret', x: x - 3 * Math.floor(i / 7), y: y + 3 * (i % 7) }));
const underWay = async (stock: number, more: ReturnType<typeof rows> = [], foes = SPAWNERS) => {
  const v = living({ foes, half: 100, things: [...rows(14, -28, -9), ...more], stock: { 'laser-turret': stock } });
  return { v, r: await v.call({ x: 8, dryRun: true }) };
};

test('a creep under way that lacks a few lasers of its wave draws the next block alone and says what was left out; a block that is not whole is refused', async () => {
  const full = (await underWay(0)).r, need = Number(full.missing!.join().match(/laser-turret needed (\d+)/)![1]), n = Number(full.plan!.match(/^(\d+) laser-turret/)![1]);
  assert.ok(n >= 6 && need > n, `${n} of ${need}`);
  assert.equal((await underWay(need)).r.notes!.join().includes('drawn with what is there'), false);
  for (const stock of [need - 1, n]) {
    const { r } = await underWay(stock);
    assert.equal(r.ok, true, r.reason);
    assert.match(r.notes!.join(), new RegExp(`this block of ${n} laser-turret alone, the store holds ${stock}\\. Left out: ${need - n} laser-turret`));
    assert.equal(r.plan, full.plan);
  }
  const no = (await underWay(n - 1)).r;
  assert.equal(no.ok, false);
  assert.match(no.missing!.join(), new RegExp(`laser-turret needed ${need}, there ${n - 1}`));
});

test('lasers missing: own lasers near are named as candidates with what to keep, nearest first, three groups at most; no laser round the store, beside the front or that reaches a nest', async () => {
  // 23 lasers round the roboport at -60, 0, beside its guard: far more than the guard needs, and none of them is offered.
  const ring = Array.from({ length: 23 }, (_, i) => ({ name: 'laser-turret', x: -60 + Math.round(10 * Math.cos((i * 2 * Math.PI) / 23)), y: Math.round(10 * Math.sin((i * 2 * Math.PI) / 23)) })), old = rows(28, -45, -55), more = [...rows(2, -60, 40), ...rows(1, 50, 60), ...rows(1, 60, -60)];
  const { r } = await underWay(0, [...ring, ...old, ...more]);
  const text = r.reason!.match(/candidates to mine before any trip home \(keep any that guard the store, a roboport, the front, drills, belts, walls, a power line or an outpost\): (.*?); bring what is still missing/)![1]!;
  assert.deepEqual([...text.matchAll(/(\d+) laser-turret, the nearest at (-?\d+), (-?\d+)/g)].map((m) => Number(m[1])), [28, 2, 1]);
  assert.ok(r.notes!.join().includes(text));
  assert.doesNotMatch((await underWay(0)).r.reason!, /candidates to mine/);
});

test('a candidate stands farther than 15 tiles from every roboport and farther than 12 from the front', async () => {
  // The roboport is at -60, 0; the nearest front laser of the points by the front is at -31, 0.
  for (const [x, y, named] of [[-60, 15, false], [-60, 16, true], [-43, 0, false], [-44, 0, true]] as const) {
    const { r } = await underWay(0, rows(1, x, y));
    assert.equal(r.reason!.includes(`1 laser-turret, the nearest at ${x}, ${y}`), named, `${x}, ${y}: ${r.reason}`);
  }
});

test('a candidate stands at most 70 tiles from the point on both axes: a laser farther out may face a nest that was not read', async () => {
  // The point is 8, 0.
  for (const [x, y, named] of [[78, 0, true], [79, 0, false], [-62, 40, true], [-63, 40, false], [8, 70, true], [8, 71, false], [8, -70, true], [8, -71, false]] as const) {
    const { r } = await underWay(0, rows(1, x, y));
    assert.equal(r.reason!.includes(`1 laser-turret, the nearest at ${x}, ${y}`), named, `${x}, ${y}: ${r.reason}`);
  }
});

test('a block alone is drawn from 6 lasers on, never 5, and never one that worms outrange', async () => {
  for (const [spawners, n] of [[10, 6], [8, 5]] as const) {
    const foes = SPAWNERS.slice(0, spawners), full = (await underWay(0, [], foes)).r, need = Number(full.missing!.join().match(/laser-turret needed (\d+)/)![1]);
    assert.match(full.plan!, new RegExp(`^${n} laser-turret`));
    assert.equal((await underWay(need - 1, [], foes)).r.ok, n >= 6, `${n} lasers, ${need - 1} of ${need}`);
  }
  const first = living({ half: 100 });
  await first.call({ creepSeconds: 1 });
  const bait = async (stock: number) => living({ half: 100, things: [...first.w.things], stock: { 'laser-turret': stock } }).call({ from: first.w.places, dryRun: true });
  const need = Number((await bait(0)).missing!.join().match(/laser-turret needed (\d+)/)![1]), r = await bait(need - 1);
  assert.ok(need > 13, `${need}`);
  assert.equal(r.ok, false, r.notes?.join());
});

// 2026-12-25, 21:09 to 21:13: a creep on open ground that asked for one roboport after the other and drew nothing.
const at = (name: string, range: number | undefined, list: [number, number][]) => list.map(([x, y]) => ({ ...(range === undefined ? {} : { name, range }), x, y, worm: name.endsWith('worm-turret') }));
const OPEN = [
  ...at('medium-worm-turret', 30, [[-633, -53], [-629, -52], [-623, -44]]),
  ...at('small-worm-turret', 25, [[-635, -57], [-621, -53], [-631, -49], [-626, -49], [-616, -49], [-612, -41], [-629, -39], [-614, -30]]),
  ...at('biter-spawner', 0, [[-630, -61], [-615, -53], [-609, -48], [-623, -30], [-612, -20]]),
  ...at('spitter-spawner', 0, [[-609, -54], [-621, -49], [-627, -45], [-616, -41], [-624, -39], [-616, -26]]),
  // The answers named a reach of 38 with no big worm known: a worm the map shows under fog, without its name, counts so. Where it stood is inferred.
  { x: -700, y: -30, worm: true },
];
const OWN: [number, number][] = [[-618, -94], [-618, -100], [-618, -106], [-612, -106], [-609, -106], [-612, -109], [-609, -116], [-627, -121], [-630, -121], [-627, -127], [-630, -126]];
const PORTS: [number, number][] = [[-602, -110], [-613, -103], [-608, -97]];
// Lasers on the guard spots of the store that are far from the nest: the store needs none, the numbers are those of the block alone.
const GUARDED = [...OWN, ...[[0, -5], [5, -5], [-5, -5], [0, -6], [6, -6], [-6, -6]].map(([x, y]) => [-602 + x!, -110 + y!] as [number, number])].map(([x, y]) => ({ x, y, on: true }));
const openCreep = async (ports: number, more: Site = {}) => {
  const f = fake({
    foes: OPEN, lasers: OWN.map(([x, y]) => ({ x, y, on: true })),
    ports: PORTS.slice(0, ports).map(([x, y]) => ({ x, y, half: 55, on: true, net: 1, grid: 1 })),
    nets: [{ id: 1, free: 35, all: 35, supply: { 'laser-turret': 23, 'medium-electric-pole': 24, substation: 6 } }],
    poles: [[-616.5, -97.5], [-614.5, -105.5], [-608.5, -111.5]].map(([x, y]) => ({ name: 'medium-electric-pole', x, y, wire: 9, grid: 1 })),
    ...more,
  });
  f.h.toScreen = (p) => ({ x: 640 + (p.x + 616.5) * 4, y: 340 + (p.y + 97.5) * 4 }); // the map is wherever the call last showed it
  const r = await laserStrike(f.h, { x: -621, y: -58, action: 'creep', dryRun: true });
  assert.deepEqual(f.state.sent.filter((s) => s === 'seq'), [], 'a dry run draws nothing');
  return r;
};
test('creep on open ground with a front that cannot cover a next block draws one forward out of every reach and asks for no roboport', async () => {
  for (const ports of [1, 3]) {
    // The stores as they were, without a guard: 30 lasers are drawn for, and the guard's come on top of the four fifths.
    const bare = await openCreep(ports);
    assert.match(bare.plan!, /^30 laser/, bare.plan);
    assert.equal(bare.roboport_at, undefined, bare.next);
    const r = await openCreep(ports, { lasers: GUARDED, nets: [{ id: 1, free: 35, all: 35, supply: { 'laser-turret': 24, 'medium-electric-pole': 24, substation: 6 } }] });
    assert.equal(r.ok, true, r.reason ?? r.next);
    assert.equal(r.roboport_at, undefined, r.next);
    assert.match(r.plan!, /^30 laser/, r.plan);
    assert.ok(r.block!.y > -92 && r.block!.y < -75, JSON.stringify(r.block));
  }
});

test('a creep that no block and no nearer roboport can help says so and asks for none', async () => {
  const r = await openCreep(0, { ports: [{ x: -618, y: -88, half: 8, on: true, net: 1, grid: 1 }] });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.roboport_at, undefined, r.next);
  assert.match(r.next!, /^no block fits ahead of the front at -618, -100, and another roboport would not help: .* 15 tiles nearer to the nest than the one at -618, -88/);
});

test('a block on its own goes with four fifths of its lasers in the store: 24 of 30 go, 23 do not', async () => {
  const stock = (n: number) => openCreep(1, { lasers: GUARDED, nets: [{ id: 1, free: 35, all: 35, supply: { 'laser-turret': n, 'medium-electric-pole': 24, substation: 6 } }] });
  const least = await stock(24), under = await stock(23);
  assert.equal(least.ok, true, least.reason);
  assert.match(least.notes!.join(), /a block on its own of 30 laser-turret, the store holds 24: .* bring 6 laser-turret/);
  assert.equal(under.ok, false, under.notes?.join());
});

test('the refusal of a block on its own names in its own line all to bring for the whole block, not the least to go', async () => {
  const r = await openCreep(1, { lasers: GUARDED, nets: [{ id: 1, free: 35, all: 35, supply: { 'laser-turret': 19, 'medium-electric-pole': 24, substation: 6 } }] });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /bring in one trip [^:]*: laser-turret needed 30, there 19, missing 11 \(whole nest \d+\); (substation|medium-electric-pole) needed \d+, there \d+, missing 0 /);
});

test('a plan of medium poles counts no substation for them: 3 substations and no medium pole are refused', async () => {
  const r = await openCreep(1, { lasers: GUARDED, nets: [{ id: 1, free: 35, all: 35, supply: { 'laser-turret': 40, substation: 3 } }] });
  assert.equal(r.ok, false, r.plan);
  assert.match(r.plan!, /medium-electric-pole/);
  assert.match(r.reason!, /medium-electric-pole needed \d+, there 0, missing \d+/);
  assert.doesNotMatch(r.reason!, /substation/);
});

test('the stuck creep names no strike for a nest one block cannot take, so strike and creep do not send the caller to each other', async () => {
  const stuck = { ports: [{ x: -618, y: -88, half: 8, on: true, net: 1, grid: 1 }] };
  const creep = await openCreep(0, stuck);
  assert.doesNotMatch(creep.next!, /action strike/, creep.next);
  assert.match(creep.next!, /Next: call creep from another side of the nest, or from a foothold nearer to it/);
  const f = fake({ foes: OPEN, lasers: OWN.map(([x, y]) => ({ x, y, on: true })), ...stuck, nets: [{ id: 1, free: 35, all: 35, supply: { 'laser-turret': 23 } }], poles: [] });
  const strike_ = await laserStrike(f.h, { x: -621, y: -58, action: 'strike', dryRun: true });
  assert.match(strike_.reason!, /too strong for one block.*action creep/);
});

test('a dark roboport is reported before the lack of a place for a block', async () => {
  const live_ = { x: -618, y: -88, half: 8, on: true, net: 1, grid: 1 }, dark = { x: -600, y: -100, half: 55, on: false, net: 1, grid: 1 };
  const bare = await openCreep(0, { lasers: [], ports: [live_] }), r = await openCreep(0, { lasers: [], ports: [live_, dark] });
  assert.match(bare.reason!, /reaches the nest, but no block of/);
  assert.match(r.reason!, /^the roboport at -600, -100 has no power or no construction robots\. Next: mend that/);
});

// The front block of 2026-12-26: otto's bait round -556, -242, hit all the time while he stood safe.
test('creep: alerts of its own bait block end no call while the body is whole and no enemy that moves is near; everything else does', async () => {
  const block: StrikePlace = { box: { left_top: { x: -560, y: -246 }, right_bottom: { x: -553, y: -238 } }, lasers: [{ x: -554, y: -239 }, { x: -554, y: -242 }], poles: [{ name: 'substation', x: -559, y: -242 }], ways: [], bait: true };
  const run = async (c: { health?: number; units?: number; at?: [number, number]; d?: number; from?: StrikePlace } = {}) => {
    const [x, y] = c.at ?? [-554, -239];
    const f = fake({ foes: [] }, { reply: (code) => {
      if (code.includes('physical_position') && code.includes('A.tiles')) return { health: c.health ?? 250, now: 100, alerts: [1, 2].map((i) => ({ key: `entity_under_attack ${x} ${y - 3 * (i - 1)}`, d: c.d ?? 8, fresh: true, tick: 90 })) };
      if (code.includes('A.maxAlerts')) return { maxHealth: 250, enemies: [], turrets: [], friends: [], alerts: [] };
      if (code.includes('A.foes')) return { spots: [], ports: [], nets: [], poles: [], foes: [], units: c.units ?? 0 };
      return undefined;
    } });
    return laserStrike(f.h, { x: -520, y: -250, action: 'creep', from: [c.from ?? block] });
  };
  const quiet = await run();
  assert.equal(quiet.interrupted, undefined, quiet.reason);
  assert.match(quiet.reason!, /no worm or spawner is known/);
  for (const [what, c] of [
    ['an enemy that moves near the body', { units: 1 }], ['health not full', { health: 249 }], ['a hit on the body', { d: 0 }],
    ['an alert off the block', { at: [-500, -239] as [number, number] }], ['a block that is no bait', { from: { ...block, bait: false } }],
  ] as const) assert.equal((await run(c)).interrupted, 'alarm', what);
});

/** READY with a pole far off on its grid and one of another grid next to the block; the pole windows open from the given click on.
 * foreign: the first click opens the window of something else, until an Escape. */
const poleWindows = async (opensAt: number, foreign = false) => {
  const at = (x: number, y: number, grid: number) => ({ name: 'medium-electric-pole', x, y, wire: 9, grid });
  const clicked: string[] = [], site = { ...READY, poles: [...(READY.poles as object[]), at(-42.5, 20.5, 1), at(-20.5, 0.5, 2)] };
  const sentBefore: string[][] = [];
  const f = fake(site, { reply: (code) => {
    if (foreign && code.includes('cursor_ghost') && clicked.length === 1 && !f.state.sent.length) return { surface: 'nauvis', mode: f.state.mode, zoom: 1, opened: 7, ghost: null, tick: 1 };
    return code.includes('flow_last_tick') && clicked.length < opensAt ? null : undefined;
  } });
  f.h.click = (async (p: { x: number; y: number }) => { sentBefore.push([...f.state.sent]); clicked.push(`${(p.x - 640) / 4},${(p.y - 340) / 4}`); }) as StrikeHands['click'];
  const r = await laserStrike(f.h, { x: 0, y: 0, action: 'strike', dryRun: true });
  return { r, clicked, f, sentBefore };
};

test('the window of one pole does not open: the next try is a pole of the grid away from it, and the strike goes on', async () => {
  const { r, clicked, f } = await poleWindows(2);
  assert.equal(r.ok, true, r.reason);
  assert.equal(clicked.length, 2);
  assert.equal(clicked[1], '-42.5,20.5');
  assert.deepEqual([f.state.mode, f.state.sent], [1, ['toggle-menu']], 'no Escape where no window is open, one after the window that opened');
});

test('a click that opens another window: one Escape closes it before the next pole is clicked', async () => {
  const { r, clicked, f, sentBefore } = await poleWindows(2, true);
  assert.equal(r.ok, true, r.reason);
  assert.equal(clicked.length, 2);
  assert.deepEqual(sentBefore, [[], ['toggle-menu']]);
  assert.deepEqual([f.state.mode, f.state.sent], [1, ['toggle-menu', 'toggle-menu']]);
});

test('no pole window opens: four poles of the grid are tried, none of another grid, and the refusal says so', async () => {
  const { r, clicked, f } = await poleWindows(99);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /the window of 4 poles of the network did not open .* Next: walk 20 tiles and call again, or close_gui/);
  assert.equal(new Set(clicked).size, 4);
  assert.ok(!clicked.includes('-20.5,0.5'), String(clicked));
  assert.deepEqual([f.state.mode, f.state.sent], [1, []]);
});

test('a pole line outside every construction square is refused before anything is drawn, with the place', async () => {
  const far_ = [-6, 0, 6].map((y) => ({ name: 'medium-electric-pole', x: -85.5, y: y + 0.5, wire: 9, grid: 1 }));
  const got: string[] = [];
  const r = await laserStrike(fake({ ...READY, poles: far_, ports: [{ x: -45, y: 0, half: 30, on: true, net: 1, grid: 1 }] }).h, { x: 0, y: 0, action: 'strike', build: builder(got, {}) });
  assert.deepEqual([r.ok, got], [false, []]);
  assert.match(r.reason!, /no construction square of the roboport's network covers \d+ of the \d+ medium-electric-pole of the pole line, the first at -\d/);
});
