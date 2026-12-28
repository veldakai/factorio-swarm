// The night of 2026-12-25: otto died twice at the laser ghosts round -400, -40 while attacks of 13 big biters and 10 spitters went on,
// sent there by rebuild_losses ("until ghosts_left is 0") and by an order that named the place. Fake hands, a real board, the real tools and
// the real stop of a running call.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { DEATH_KIND } from '../../src/death.ts';
import { buildGhostsBehind, buildGhostsTool, ghostsLine, rememberGhosts } from '../../src/ghosts-tool.ts';
import { callTool } from '../../src/loop.ts';
import { TeamNests, useNests } from '../../src/losses-nests.ts';
import type { Loss } from '../../src/losses.ts';
import { rebuildTool } from '../../src/rebuild.ts';
import { noteAttackSide } from '../../src/safe-side.ts';
import type { Tool } from '../../src/tools.ts';
import { fireNow } from '../../src/under-fire.ts';
import { ghostKey } from '../../src/unbuildable.ts';

type Pos = { x: number; y: number };
type Out = { ok: boolean; reason?: string; not_now?: string; next?: string; ghosts_left?: number; interrupted?: string; ghosts?: number };
const LASERS = [[-402, -42], [-399, -37], [-404, -39]].map(([x, y]) => ({ name: 'laser-turret', x: x!, y: y! }));
const WAVE = [{ name: 'big-biter', kind: 'unit', count: 13, nearest: { x: -410, y: -45 }, distance: 14 }, { name: 'big-spitter', kind: 'unit', count: 10, nearest: { x: -412, y: -44 }, distance: 16 }];
const MIN = 3600; // ticks

function world(o: { ghosts?: (Pos & { name: string })[]; from?: Pos; guns?: Pos[]; bag?: Record<string, number> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'under-fire-')), memory = new Memory(), board = new Board(dir);
  const w = { ghosts: [...(o.ghosts ?? LASERS)], me: { ...(o.from ?? { x: -396, y: -38 }) }, tick: 1_000_000, enemies: [] as unknown[], alerts: [] as unknown[], turrets: [] as unknown[], built: [] as Pos[], walked: [] as Pos[], perPieceMs: 0, broken: false };
  useNests(memory, board, 'otto');
  const plan = { name: 'build_plan', description: '', input_schema: {}, run: async (_h: unknown, i: { entities: (Pos & { name: string })[] }, ctx?: { signal: AbortSignal }) => {
    for (const [k, e] of i.entities.entries()) {
      if (ctx?.signal?.aborted) return { ok: true, interrupted: 'alarm', next: 'call build_plan again with the same list', placed: { [e.name]: k }, not_built: i.entities.length - k };
      if (w.perPieceMs) await new Promise((r) => setTimeout(r, w.perPieceMs));
      w.built.push({ x: e.x, y: e.y });
      w.ghosts = w.ghosts.filter((g) => g.x !== e.x || g.y !== e.y);
    }
    return { ok: true, placed: { x: i.entities.length } };
  } } as unknown as Tool;
  const h = {
    nearby: async (r: number, q: { center: Pos; names?: string[] }) => (q.names ? (o.guns ?? []).map((p) => ({ name: 'gun-turret', position: p }))
      : w.ghosts.map((g) => ({ name: 'entity-ghost', type: 'entity-ghost', ghost: g.name, position: { x: g.x, y: g.y }, direction: 0 }))).filter((e) => Math.hypot(e.position.x - q.center.x, e.position.y - q.center.y) <= r),
    self: async () => ({ position: { ...w.me }, tick: w.tick }), releaseAll: async () => {},
    walkTo: async (p: Pos) => { w.walked.push({ x: p.x, y: p.y }); Object.assign(w.me, { x: p.x, y: p.y }); return { ok: true, position: { ...w.me } }; },
    looks: { memory, changed: () => {}, inventory: async () => ({ ok: true, value: Object.entries(o.bag ?? { 'laser-turret': 50, 'transport-belt': 50 }).map(([name, count]) => ({ name, count })) }),
      combat: async () => { if (w.broken) throw new Error('no answer'); return { tick: w.tick, position: { ...w.me }, enemies: w.enemies, turrets: w.turrets, alerts: w.alerts }; } },
  } as never;
  const ask = (at: Pos) => ({ ...at, dry_run: false, area: '' });
  return { w, dir, board, memory, h, plan, build: async (at: Pos = LASERS[0]!) => await buildGhostsBehind(plan).run(h, ask(at)) as Out, live: async (at: Pos = LASERS[0]!) => (await callTool(buildGhostsTool(plan), h, ask(at), { limitMs: 5000 })).result as Out,
    rebuild: async () => await rebuildTool(board, 'otto').run(h, { x: -402, y: -42, radius: 15 }) as Out, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const hit = (at: Pos, tick: number, name = 'laser-turret') => ({ type: 'entity_under_attack', name, ...at, tick });

test('the night at -400, -40: neither rebuild_losses nor build_ghosts goes there while the wave is on, asked twice and under an order that names the place', async () => {
  const s = world({ guns: [{ x: -398, y: -35 }, { x: -396, y: -35 }, { x: -394, y: -35 }], from: { x: -380, y: -30 } });
  new TeamNests(s.dir).saw([{ x: -434, y: -42, worm: false }], 100);
  await s.board.addPlan('human:ann', 'NOW otto: build the lasers at -402, -42');
  s.w.enemies = WAVE;
  const lost = await s.rebuild();
  assert.equal(lost.ok, false);
  assert.match(lost.reason!, /not now: the place is still under attack: 13 big-biter at -410, -45, 10 big-spitter at -412, -44\. 3 ghosts there wait/);
  assert.doesNotMatch(lost.reason!, /Call build_ghosts|ghosts_left|Do not report|Fight them/);
  assert.match(lost.reason!, /Wait on land 40 tiles (north|south|east|west)[a-z-]* of the enemy\. Go on with other work, call again in 1 min, and report them as waiting, not as done/);
  for (let k = 0; k < 3; k++) {
    const r = await s.build();
    assert.equal(r.ok, false);
    assert.match(r.reason!, /^not now: the place is still under attack: 13 big-biter/);
    assert.ok(r.reason!.length < 420, `${r.reason!.length}`);
  }
  assert.deepEqual([s.w.built, s.w.walked], [[], []], 'not even the walk behind the turrets');
  // the wave is over but a turret there was just hit; to exactly 8 seconds
  s.w.enemies = [];
  s.w.alerts = [hit({ x: -400, y: -42 }, s.w.tick - 479)];
  assert.match((await s.build()).reason!, /laser-turret at -400, -42 was hit 8 s ago\. 3 ghosts/);
  s.w.alerts = [hit({ x: -400, y: -42 }, s.w.tick - 480)];
  const r = await s.build();
  assert.equal(r.ok, true, r.reason);
  assert.equal(s.w.built.length, 3, 'in the lull the work is done, by the rules there were before');
  s.end();
});

test('a death of one of the team there holds for ten minutes whatever was asked: the own one, and a mate whose body is on the board', async () => {
  for (const who of ['you', 'mira']) {
    const s = world(), at = { x: -399, y: -37 }, died = s.w.tick;
    await s.board.addPlan('human:ann', 'NOW otto: build the lasers at -402, -42');
    if (who === 'you') s.memory.remember(DEATH_KIND, 'me', { tick: died, at, enemies: { 'big-biter': 13 }, cause: '', corpse: null }, { tick: died, wall: 0 });
    else await s.board.bodies('mira', () => [{ ...at, surface: 'nauvis', items: {}, tick: died, died, by: 'mira', gone: true }]);
    s.w.tick = died + 4 * MIN;
    for (let k = 0; k < 2; k++) assert.match((await s.build()).reason!, who === 'you' ? /^not now: you were killed at -399, -37 4 min ago\..* call again in 6 min/ : /^not now: mira was killed at -399, -37 4 min ago/);
    assert.match((await s.rebuild()).reason!, /not now: .* killed at/);
    s.w.tick = died + 10 * MIN - 1;
    assert.equal((await s.build()).ok, false);
    s.w.tick = died + 10 * MIN;
    const r = await s.build();
    assert.equal(r.ok, true, r.reason);
    assert.equal(s.w.built.length, 3);
    s.end();
  }
});

test('a calm place: rebuild_losses sends to build_ghosts as before, and names only what may be built now', async () => {
  const s = world({ ghosts: [...LASERS, { name: 'transport-belt', x: -390, y: -42 }] });
  assert.match((await s.rebuild()).reason!, /NOT done: .* 4 ghosts still stand .*until ghosts_left is 0\. Do not report this job or order as done before that\.$/);
  s.w.alerts = [hit({ x: -405, y: -42 }, s.w.tick)]; // 15 tiles from the belt, less from the lasers
  assert.match((await s.rebuild()).reason!, /^no open loss there on the list, and not now: .*4 ghosts/, 'to exactly 15 tiles');
  s.w.alerts = [hit({ x: -405.5, y: -42 }, s.w.tick)];
  assert.match((await s.rebuild()).reason!, /1 ghosts still stand \(1 transport-belt\).*x -390, y -42.* For the others there: not now: .*3 ghosts there wait/);
  s.end();
});

test('one call builds what is calm and leaves the rest: ghosts_left counts what can be built, not_now says why the others wait', async () => {
  const s = world({ ghosts: [...LASERS, { name: 'transport-belt', x: -340, y: -40 }], from: { x: -340, y: -30 } });
  s.w.enemies = WAVE;
  const r = await s.build({ x: -340, y: -40 });
  assert.deepEqual([r.ok, s.w.built, r.ghosts_left, r.next], [true, [{ x: -340, y: -40 }], 0, undefined]);
  assert.match(r.not_now!, /3 ghosts there wait .*Stay away from there: you are safe where you stand, on NAUVIS at -340, -30/);
  s.end();
});

test('a hit while it builds ends the call through its own watch, with no word of going on at once; a hit at what stands already does not', async () => {
  const row = Array.from({ length: 30 }, (_, k) => ({ name: 'transport-belt', x: -400 + 4 * k, y: 0 })), s = world({ ghosts: row, from: { x: -404, y: 0 } });
  s.w.perPieceMs = 60;
  setTimeout(() => { s.w.alerts = [hit({ x: -290, y: 5 }, s.w.tick, 'gun-turret')]; }, 300);
  const r = await s.live({ x: -400, y: 0 });
  assert.ok(s.w.built.length > 3 && s.w.built.length < 25, `${s.w.built.length}`);
  assert.deepEqual([r.ok, r.interrupted, r.next, r.ghosts_left], [true, 'alarm', undefined, undefined]);
  assert.match(r.not_now!, /^not now: the place is still under attack: gun-turret at -290, 5 was hit/);
  s.end();
  const b = world({ ghosts: row, from: { x: -404, y: 0 } });
  b.w.perPieceMs = 60;
  setTimeout(() => { b.w.alerts = [hit({ x: -410, y: 0 }, b.w.tick, 'gun-turret')]; }, 900);
  const whole = await b.live({ x: -400, y: 0 });
  assert.deepEqual([whole.ok, whole.interrupted, b.w.built.length], [true, undefined, 26], 'all within the 100 tiles of a call');
  b.end();
});

test('behind a line that is hit the work goes on: a ghost 15 tiles from the hit waits, one 16 tiles from it is built; enemies hold both', async () => {
  const near = { name: 'transport-belt', x: 12, y: 185 }, behind = { name: 'transport-belt', x: 12, y: 184 };
  const s = world({ ghosts: [near, behind], from: { x: 12, y: 170 } });
  s.w.alerts = [hit({ x: 12, y: 200 }, s.w.tick, 'stone-wall')];
  s.w.enemies = [{ name: 'big-biter', kind: 'unit', count: 1, nearest: { x: 12, y: 214 }, distance: 44 }];
  assert.match((await s.build(behind)).reason!, /^not now: .*2 ghosts there wait/, 'an enemy counts to 30 tiles');
  s.w.enemies = [];
  const r = await s.build(behind);
  assert.deepEqual([r.ok, s.w.built], [true, [{ x: 12, y: 184 }]]);
  assert.match(r.not_now!, /stone-wall at 12, 200 was hit 0 s ago\. 1 ghost there waits \(transport-belt at 12, 185\)/);
  s.end();
});

// the ghost of a turret 2 tiles behind a wall that is hit every 3 s
const GUN = { name: 'gun-turret', x: 12, y: 198 };
const row = (y: number, loaded = true) => [8, 12, 16].map((x) => ({ x, y, loaded, ...(loaded ? {} : { empty: true }) }));
function line(turrets: unknown[]) {
  const s = world({ ghosts: [GUN], from: { x: 12, y: 192 }, bag: { 'gun-turret': 5 } });
  s.w.turrets = turrets;
  /** The next hit, 3 s after the last, and a call 1 s after it. */
  const call = async () => { s.w.tick += 180; s.w.alerts = [hit({ x: 12, y: 200 }, s.w.tick - 60, 'stone-wall')]; return await s.build(GUN); };
  return { ...s, call };
}

test('a line hit every 3 s that 3 loaded turrets within 18 tiles hold is rebuilt; with 2, with empty ones or with 3 at 18.5 tiles it waits', async () => {
  const side = (d: number) => [-1, 0, 1].map((k) => ({ x: 12 + d * Math.sin(k / 10), y: 198 - d * Math.cos(k / 10), loaded: true }));
  for (const [what, turrets] of [['3 near', row(194)], ['3 at 17.99', side(17.99)], ['one at exactly 18', [...row(194).slice(1), { x: 12, y: 180, loaded: true }]]] as const) {
    const s = line([...turrets]), r = await s.call();
    assert.deepEqual([r.ok, s.w.built, r.not_now, r.ghosts_left], [true, [{ x: 12, y: 198 }], undefined, 0], `${what}: ${r.reason}`);
    s.end();
  }
  for (const [what, turrets] of [['2', row(194).slice(1)], ['3 empty', row(194, false)], ['2 and an empty one', [...row(194).slice(1), row(194, false)[0]]], ['3 at 18.5', side(18.5)]] as const) {
    const s = line([...turrets]);
    for (let k = 0; k < 3; k++) assert.match((await s.call()).reason!, /^not now: the place is still under attack: stone-wall at 12, 200 was hit 1 s ago\. 1 ghost there waits .* A single one within reach of where you stand can be set with place$/, what);
    assert.deepEqual(s.w.built, [], what);
    s.end();
  }
});

test('turrets the board knows count too, each place once; one the screen shows empty does not', async () => {
  for (const [screen, noted, built] of [[row(194).slice(1), row(194).slice(0, 1), true], [row(194).slice(1), row(194).slice(1), false], [[...row(194).slice(1), row(194, false)[0]], row(194), false]] as const) {
    const s = line([...screen]);
    await s.board.turretLooks('mira', noted.map(({ x, y }) => ({ x, y, ammo: 10, tick: s.w.tick })));
    const r = await s.call();
    assert.deepEqual([r.ok, s.w.built.length], [built, built ? 1 : 0], r.reason);
    s.end();
  }
});

test('an enemy within 30 tiles or a death there 4 minutes ago holds whatever turrets stand there, and the hit is not named as the reason', async () => {
  const foe = line(row(194));
  foe.w.enemies = [{ name: 'big-biter', kind: 'unit', count: 1, nearest: { x: 12, y: 228 }, distance: 36 }];
  const why = (await foe.call()).reason!;
  assert.match(why, /^not now: the place is still under attack: 1 big-biter at 12, 228\. 1 ghost/);
  assert.doesNotMatch(why, /was hit/);
  foe.w.enemies = [{ name: 'big-biter', kind: 'unit', count: 1, nearest: { x: 12, y: 228.5 }, distance: 36.5 }];
  assert.equal((await foe.call()).ok, true, 'farther than 30 tiles');
  foe.end();
  for (const [turrets, says] of [[row(194), false], [row(194).slice(1), true]] as const) {
    const s = line([...turrets]), died = s.w.tick - 4 * MIN;
    await s.board.bodies('mira', () => [{ x: 12, y: 190, surface: 'nauvis', items: {}, tick: died, died, by: 'mira', gone: true }]);
    const reason = (await s.call()).reason!;
    assert.match(reason, /mira was killed at 12, 190 4 min ago/);
    assert.equal(/was hit/.test(reason), says, reason);
    assert.deepEqual(s.w.built, []);
    s.end();
  }
});

test('said names only the hit at a ghost that waits for it: not a newer one at a held ghost that waits for a death', async () => {
  const s = line(row(194)), bare = { name: 'gun-turret', x: 60, y: 198 };
  await s.board.bodies('mira', () => [{ x: 12, y: 180, surface: 'nauvis', items: {}, tick: s.w.tick, died: s.w.tick, by: 'mira', gone: true }]);
  s.w.alerts = [hit({ x: 12, y: 200 }, s.w.tick - 60, 'stone-wall'), hit({ x: 60, y: 200 }, s.w.tick - 180, 'pipe')];
  const f = await fireNow(s.h);
  assert.deepEqual(f.hot([GUN, bare]), [GUN, bare]);
  const said = f.said([GUN, bare]);
  assert.match(said, /pipe at 60, 200 was hit 3 s ago; mira was killed/);
  assert.doesNotMatch(said, /stone-wall/);
  s.end();
});

test('a hit while it builds does not end the call where 3 loaded turrets hold, and does with 2', async () => {
  for (const n of [3, 2]) {
    const s = world({ ghosts: Array.from({ length: 12 }, (_, k) => ({ name: 'transport-belt', x: 6.5 + k, y: 198.5 })), from: { x: 6, y: 192 } });
    s.w.turrets = row(194).slice(0, n);
    s.w.perPieceMs = 100;
    let during = -1;
    setTimeout(() => { during = s.w.built.length; s.w.alerts = [hit({ x: 12, y: 200 }, s.w.tick, 'stone-wall')]; }, 200);
    const r = await s.live({ x: 6.5, y: 198.5 });
    assert.ok(during >= 0 && during < 5, `${during} built at the hit`);
    if (n === 3) assert.deepEqual([r.ok, r.interrupted, r.not_now, s.w.built.length], [true, undefined, undefined, 12]);
    else { assert.equal(r.interrupted, 'alarm'); assert.match(r.not_now!, /stone-wall at 12, 200 was hit/); assert.ok(s.w.built.length < 12, `${s.w.built.length}`); }
    s.end();
  }
});

test('rebuild_losses builds no listed loss within 30 tiles of a death under 10 minutes old: a nest there, an order for it and a second call change nothing', async () => {
  const s = world({ ghosts: [], from: { x: -380, y: -30 } }), at = { x: -399, y: -37 }, died = s.w.tick, asked: number[] = [];
  const list = async (things: (Pos & { name: string })[]) => await s.board.losses('mira', (b) => { b.list.push(...things.map((g): Loss => ({ ...g, kind: 'electric-turret', tick: 1, at: Date.now() - 60_000 }))); });
  await list(LASERS);
  new TeamNests(s.dir).saw([{ x: -434, y: -42, worm: false }], 100);
  await s.board.addPlan('human:ann', 'NOW otto: build the lasers at -402, -42');
  await s.board.bodies('mira', () => [{ ...at, surface: 'nauvis', items: {}, tick: died, died, by: 'mira', gone: true }]);
  const tool = rebuildTool(s.board, 'otto', (async (_: unknown, o: { entities: unknown[] }) => {
    asked.push(o.entities.length);
    return { ok: true, placed: o.entities.map((_e, index) => ({ index })), already: [], rotated: [], failed: [], missing: {} };
  }) as never), call = async (radius = 15) => await tool.run(s.h, { x: -402, y: -42, radius }) as Out & { rebuilt?: number };
  s.w.tick = died + 4 * MIN;
  assert.match((await call()).reason!, /left alone: .*An order names this place: call again and it is built all the same/);
  for (let k = 0; k < 2; k++) assert.match((await call()).reason!, /^not now: mira was killed at -399, -37 4 min ago\. 3 ghosts there wait/);
  s.w.tick = died + 10 * MIN - 1;
  assert.match((await call()).reason!, /^not now: mira was killed/);
  assert.deepEqual([asked, s.w.walked], [[], []]);
  s.w.tick = died + 10 * MIN;
  const r = await call();
  assert.deepEqual([r.ok, r.rebuilt, asked, r.not_now], [true, 3, [3], undefined], r.reason);
  // what lies farther from a death is built, and the rest is said to wait
  await list([{ name: 'laser-turret', x: -360, y: -20 }, { name: 'laser-turret', x: -329.5, y: -20 }]); // 30.5 tiles apart
  await s.board.bodies('mira', () => [{ x: -360, y: -20, surface: 'nauvis', items: {}, tick: s.w.tick, died: s.w.tick, by: 'mira', gone: true }]);
  const part = await call(80);
  assert.deepEqual([part.ok, part.rebuilt], [true, 1], part.reason);
  assert.match(part.not_now!, /mira was killed at -360, -20 0 min ago\. 1 ghost there waits \(laser-turret at -360, -20\)/);
  s.end();
});

test('while a call builds the board is read at most every 10 s, the enemies at every look: 10 s make at most 6 writes, and a hit ends the call at the next look', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  for (const attacked of [false, true]) {
    const s = world(), looks: (string | undefined)[] = [];
    new TeamNests(s.dir).saw([{ x: 400, y: 400, worm: false }], 100);
    const uses = [t.mock.method(s.board, 'bodies'), t.mock.method(s.board, 'losses')]; // each use writes the board at most once
    const tool: Tool = buildGhostsTool({ ...s.plan, run: async (h, i, ctx) => {
      const watch = tool.watch!(h);
      for (let k = 0; k < 20; k++) { t.mock.timers.tick(500); looks.push(await watch()); }
      if (attacked) {
        s.w.alerts = [hit({ x: -400, y: -42 }, s.w.tick)];
        t.mock.timers.tick(500);
        assert.equal(await watch(), 'alarm');
        return { ok: true, interrupted: 'alarm', placed: {} } as never;
      }
      return await s.plan.run(h, i, ctx);
    } } as Tool);
    const r = await tool.run(s.h, { ...LASERS[0]!, dry_run: false, area: '' }) as Out;
    const writes = uses.reduce((n, m) => n + m.mock.callCount(), 0);
    assert.deepEqual(looks, Array(20).fill(undefined));
    assert.deepEqual([r.ok, s.w.built.length], [true, attacked ? 0 : 3], r.reason);
    if (attacked) assert.match(r.not_now!, /laser-turret at -400, -42 was hit/); else assert.equal(r.ghosts_left, 0);
    assert.ok(writes >= 1 && writes <= 6, `${writes} writes`);
    s.end();
  }
});

test('a mate killed there while a call builds ends it once the board is read again, after 10 s', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const s = world(), looks: (string | undefined)[] = [];
  const tool: Tool = buildGhostsTool({ ...s.plan, run: async (h) => {
    const watch = tool.watch!(h);
    await s.board.bodies('mira', () => [{ x: -399, y: -37, surface: 'nauvis', items: {}, tick: s.w.tick, died: s.w.tick, by: 'mira', gone: true }]);
    t.mock.timers.tick(9_999); looks.push(await watch());
    t.mock.timers.tick(1); looks.push(await watch());
    return { ok: true, interrupted: 'alarm', placed: {} } as never;
  } } as Tool);
  const r = await tool.run(s.h, { ...LASERS[0]!, dry_run: false, area: '' }) as Out;
  assert.deepEqual(looks, [undefined, 'alarm']);
  assert.match(r.not_now!, /mira was killed at -399, -37/);
  s.end();
});

test('the wait in the open names tiles and a direction from the trouble, on land, and no coordinate', async () => {
  for (const [from, side] of [[{ x: -396, y: -45 }, 'east'], [{ x: -410, y: -30 }, 'south'], [{ x: -400, y: -55 }, 'north-east']] as const) {
    const s = world({ from });
    s.w.enemies = [WAVE[0]];
    const said = /\. ([^.]*)\. Go on with other work/.exec((await s.build()).reason!)![1]!;
    assert.equal(said, `Wait on land 40 tiles ${side} of the enemy`);
    assert.doesNotMatch(said, /-?\d+, -?\d+/);
    s.end();
  }
  const s = world({ from: { x: -390, y: -42 } });
  s.w.alerts = [hit({ x: -400, y: -42 }, s.w.tick)];
  assert.match((await s.build()).reason!, /\. Wait on land 40 tiles east of that place\. Go on/, 'only a hit was seen, no enemy');
  s.end();
});

test('enemies that cannot be looked for: nothing is built', async () => {
  const s = world();
  s.w.broken = true;
  assert.match((await s.build()).reason!, /could not look for ghosts and enemies there: call again/);
  assert.deepEqual([s.w.built, s.w.walked], [[], []]);
  s.end();
});

test('the wait: behind loaded turrets out of the fight when some are near', async () => {
  const s = world();
  s.w.enemies = WAVE;
  await s.board.turretLooks('otto', [{ x: -370, y: -38, ammo: 10, tick: s.w.tick }]);
  const [, x] = /Wait behind the loaded turrets at (-?\d+), -?\d+, away from the enemy/.exec((await s.build()).reason!)!;
  assert.ok(Number(x) > -370, x);
  s.end();
});

test('the line for open ghosts leaves out a plan under fire, names one that is not, and comes back after the lull', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const m = new Memory(), tick = 1_000_000, far = { name: 'pipe', x: 100, y: 0 }, keys = LASERS.map((g) => ghostKey(g.name, g));
  rememberGhosts(m, 3, LASERS[0]!, { tick, wall: Date.now() }, keys);
  assert.match(ghostsLine(m, tick)!, /ghosts near -402, -42 \(3 seen\)/);
  noteAttackSide(m, { tick, enemies: [], alerts: [hit({ x: -400, y: -42 }, tick)] } as never);
  assert.equal(ghostsLine(m, tick), undefined);
  rememberGhosts(m, 4, LASERS[0]!, { tick, wall: Date.now() }, [...keys, ghostKey(far.name, far)]);
  assert.match(ghostsLine(m, tick)!, /ghosts near 100, 0 \(1 seen\)/);
  t.mock.timers.tick(60_000);
  assert.match(ghostsLine(m, tick)!, /near -402, -42 \(4 seen\)/);
  m.remember(DEATH_KIND, 'me', { tick, at: { x: -399, y: -37 }, enemies: {}, cause: '', corpse: null }, { tick, wall: 0 });
  assert.match(ghostsLine(m, tick + 10 * MIN - 1)!, /near 100, 0/);
  assert.match(ghostsLine(m, tick + 10 * MIN)!, /near -402, -42/);
});
