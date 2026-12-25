// laser_strike against a small fake map: what it says when there is no nest, no roboport or the nest is too strong, that a read that fails or
// a body in danger ends it with the map closed, and that a dry run sends no key or click that builds.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled } from '../../src/cancel.ts';
import { laserStrike, STRIKE_SITE, type StrikeHands, type StrikeOptions, type StrikePlace } from '../../src/routines/laser-strike.ts';

type Site = Record<string, unknown>;
const worm = (x: number, y: number) => ({ name: 'medium-worm-turret', x, y, worm: true, range: 30 });
const SITE = { platform: false, seen: true, units: 0, speed: 3.6, strength: 1, rate: 1, ports: [], nets: [], poles: [], foes: [worm(0, 0), worm(5, 5)], ghosts: [], lasers: [], bare: [] };
type Op = { op: string; key?: string; button?: number; down?: boolean; x?: number; y?: number };
function fake(site: Site, o: { fails?: string; health?: number | null; power?: object; dim?: (n: number) => number[]; now?: (s: { sent: string[] }) => object; hand?: string; seq?: (ops: Op[]) => void } = {}) {
  const state = { mode: 1, sent: [] as string[] };
  const reply = (code: string): unknown => {
    if (o.fails && code.includes(o.fails)) throw new Error('lost');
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
  assert.match((await strike({ foes: Array.from({ length: 18 }, (_, i) => worm(i, 0)) })).reason!, /too strong for one block: 32 lasers for 18 medium-worm-turret, .* research laser damage .* make 1\.2 times/);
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
const READY: Site = {
  ports: [{ x: -45, y: 0, half: 55, on: true, net: 1, grid: 1 }], nets: [{ id: 1, free: 100, all: 100, supply }],
  poles: [-6, 0, 6].map((y) => ({ name: 'medium-electric-pole', x: -42.5, y: y + 0.5, wire: 9, grid: 1 })),
};
const ready = (o: Parameters<typeof fake>[1], more: Partial<StrikeOptions> = {}) => { const f = fake(READY, o); return laserStrike(f.h, { x: 0, y: 0, action: 'strike', dryRun: true, ...more }).then((r) => ({ r, f })); };

test('solar power is not lasting power: enough at noon is refused, accumulators count with what is in them', async () => {
  assert.equal((await ready({})).r.ok, true, (await ready({})).r.reason);
  const noon = (await ready({ power: { steady: 0, solar: 400e6, max: 400e6 } })).r;
  assert.match((noon.missing ?? []).join(), /MW power \(0 MW to spare, \d lasers draw [\d.]+ MW while they fire\): add generators first/);
  assert.match(noon.notes!.join(), /the 400 MW of the solar panels do not count/);
  assert.match((await ready({ power: { steady: 5e6, solar: 0, max: 400e6, demand: 1e6, stored: 350e6 } })).r.missing!.join(), /\(5 MW to spare/);
  assert.equal((await ready({ power: { steady: 0, solar: 400e6, stored: 5e9 } })).r.ok, true);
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
  const go = async (stand: number) => { const f = fake({ ...READY, lasers: lasers.slice(0, stand).map((l) => ({ ...l, on: true })) }, { now: () => upAll(60) }); return laserStrike(f.h, { x: 0, y: 0, action: 'strike', from, watchSeconds: 2, build: builder(got, { ok: true, placed: {} }) }); };
  const r = await go(2);
  assert.deepEqual([r.ok, r.clean, got], [true, true, []], r.reason);
  assert.match(r.plan!, /from an earlier call holds/);
  await go(1);
  assert.deepEqual(got, ['drawn']);
});

test('repair packs in the roboports of the network count, those of another network do not', async () => {
  const none = { ...supply, 'repair-pack': 0 }, port = (READY.ports as object[])[0]!, net = { id: 1, free: 100, all: 100, supply: none };
  const run = async (packs: number, id = 1) => laserStrike(fake({ ...READY, nets: [net], ports: [port, { ...port, x: -90, net: id, packs }] }).h, { x: 0, y: 0, action: 'strike', dryRun: true });
  assert.equal((await run(8)).ok, true);
  const no = await run(100, 2);
  assert.match(no.missing!.join(), /bring in one trip into .*: 8 repair-pack \(0 of 8\)/);
  assert.match(no.notes!.join(), /packs in the roboports count\. .* a buffer-chest .* never take from a requester-chest/);
});
