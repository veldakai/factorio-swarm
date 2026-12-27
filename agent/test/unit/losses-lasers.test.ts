// Once laser turrets are researched, a lost gun turret is written off where lasers cover it, comes back as a laser where one is to be had
// and has power, and else comes back as a gun turret: never less than without lasers. Fake hands over a real board.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LossRead, Lost } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { Chest, RobotView } from '../../../rig/src/robots.ts';
import { Board, STANDS_MS } from '../../src/board.ts';
import { CHEST_TICKS } from '../../src/chests.ts';
import { chestsFor, dropGunGhosts, GHOST_TRIES, LASER_CHESTS, laserStock, planLasers } from '../../src/losses-lasers.ts';
import { KEEP_MS, lossTracker, PAUSES_MS, QUIET_MS, type Loss } from '../../src/losses.ts';
import { sortOut } from '../../src/losses-nests.ts';
import { rebuildTool } from '../../src/rebuild.ts';

type Pos = { x: number; y: number };
type Thing = Pos & { name: string };
const LASER = 'laser-turret', GUN: Lost = { name: 'gun-turret', x: 10, y: 10, kind: 'ammo-turret', tick: 500 };
const COVER = [{ x: 20, y: 10, power: true }, { x: 10, y: 28, power: true }];
/** Seen with power near enough to prove that the poles have it, too far to cover the place. */
const PROOF = [{ x: 10, y: 29.5, power: true }];
const POLE = [{ name: 'small-electric-pole', x: 11.5, y: 10.5 }];
const researched = (): Memory => {
  const m = new Memory();
  m.remember('technologies', 'me', { researched: [LASER] }, { tick: 0, wall: 0 });
  return m;
};
/** A chest of the robot network, in sight. */
const chest = (name: string, x: number, y: number, items: Record<string, number>, mode = name.replace('-chest', '')): Chest =>
  ({ name, position: { x, y }, mode, network: 1, items: Object.entries(items).map(([n, count]) => ({ name: n, count })) });

type World = {
  memory?: Memory; /** Seen at tick 900; without it PROOF. */ lasers?: (Pos & { power: boolean })[]; /** The tick of a power outage noted on the board. */ outage?: number; /** ms between the look at the lasers and the loss */ age?: number; lost?: Lost[]; bag?: Record<string, number>; poles?: Thing[]; inserters?: Thing[];
  chests?: Chest[]; /** What the network holds beyond the chests in sight. */ hidden?: number; robots?: number; ghosts?: Thing[]; /** The chest cannot be reached. */ barred?: boolean;
  /** Biters there, seen only from near. */ biters?: Pos; /** What is put up gets power. */ power?: boolean; unghost?: (spots: Pos[]) => boolean;
};
async function setup(t: TestContext, o: World = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasers-')), clock = { t: 1_000_000 };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = new Board(dir, { now: () => clock.t }), memory = o.memory ?? researched();
  const me = { x: 0, y: 0 }, bag: Record<string, number> = { ...o.bag }, chests = o.chests ?? [], stand: Thing[] = [];
  const did: string[] = [], dropped: Pos[] = [], unghosted: Pos[][] = [], supplied: { turrets: number; magazines: number }[] = [];
  const asked: string[] = [], seen = { tick: 1000, lost: o.lost ?? [GUN], places: [] as LossRead['places'], power: o.power ?? true };
  const view = (): RobotView => ({
    ports: chests.length || o.robots ? [{ name: 'roboport', position: { x: 0, y: 0 }, construction: 55, logistic: 25, network: 1, on: true }] : [], chests, omitted: { ports: 0, chests: 0 },
    networks: [{ id: 1, construction: { free: o.robots ?? 0, all: o.robots ?? 0 }, logistic: { free: 0, all: 0 }, items: [...chests.filter((c) => c.mode !== 'requester').flatMap((c) => c.items ?? []), { name: LASER, count: o.hidden ?? 0 }] }],
  });
  const near = (p: Pos, tiles: number) => Math.hypot(me.x - p.x, me.y - p.y) <= tiles;
  const h = {
    self: async () => ({ crafting: [], tick: seen.tick, position: { ...me } }), craft: async (name: string) => { did.push(`craft ${name}`); return { ok: false, reason: 'no parts' }; },
    openMap: async () => ({ ok: true }), closeMap: async () => ({ ok: true }),
    walkTo: async (p: Pos) => { did.push(`walk ${p.x},${p.y}`); if (o.barred && chests.some((c) => c.position.x === p.x)) return { ok: false, reason: 'no path' }; Object.assign(me, p); return { ok: true, position: p }; },
    takeFrom: async (c: { name: string; position: Pos }, item: string, q: { count: number }) => {
      const i = chests.find((e) => e.position.x === c.position.x && near(c.position, 5))?.items?.find((e) => e.name === item);
      if (!i) return { ok: false, reason: 'nothing to take' };
      const n = Math.min(q.count, i.count);
      i.count -= n; bag[item] = (bag[item] ?? 0) + n; did.push(`take ${n}`);
      return { ok: true, taken: { [item]: n } };
    },
    nearby: async (_r: number, q: { types: string[] }) => (q.types[0] === 'electric-pole' ? o.poles ?? [] : q.types[0] === 'inserter' ? o.inserters ?? [] : q.types[0] === 'entity-ghost' ? (o.ghosts ?? []).filter((g) => !dropped.some((d) => d.x === g.x && d.y === g.y)) : [])
      .map((p) => ({ name: q.types[0] === 'entity-ghost' ? 'entity-ghost' : p.name, position: { x: p.x, y: p.y }, ...(q.types[0] === 'entity-ghost' ? { ghost: p.name } : {}) })),
    looks: { memory, changed: () => {}, at: async () => ({ ok: false, reason: 'nothing' }),
      p: { bridge: { raw: async ({ code }: { code: string }) => (asked.push(code), { ok: true, result: JSON.stringify(code.includes("type = 'roboport'") ? view() : []) }) }, name: 'mira' },
      combat: async () => ({ tick: ++seen.tick, position: { ...me }, alerts: [], turrets: stand.filter((e) => e.name === LASER).map((e) => ({ x: e.x, y: e.y, laser: true, loaded: seen.power })),
        enemies: o.biters && near(o.biters, 30) ? [{ kind: 'unit', name: 'small-biter', count: 3, nearest: o.biters, distance: 5 }] : [] }),
      inventory: async () => ({ ok: true, value: Object.entries(bag).map(([name, count]) => ({ name, count })) }) },
  };
  await board.laserLooks('mira', (o.lasers ?? PROOF).map((l) => ({ ...l, tick: 900 })));
  if (o.outage) await board.powerSeen(1, true, [], o.outage, 0.2);
  clock.t += o.age ?? 0;
  const tracker = lossTracker({ board, agent: 'mira', memory, now: () => clock.t, read: async () => ({ tick: seen.tick, position: { ...me }, lost: seen.lost, hot: [], places: seen.places }),
    lasers: (guns) => planLasers(board, 'mira', h as never, guns), supply: async (n) => { supplied.push(n); bag['gun-turret'] = (bag['gun-turret'] ?? 0) + n.turrets; bag['firearm-magazine'] = (bag['firearm-magazine'] ?? 0) + n.magazines; return undefined; },
    unghost: async (s) => { unghosted.push(s); return o.unghost?.(s) ?? true; } });
  await tracker.scan();
  clock.t += QUIET_MS + 1;
  const missing: Record<string, number> = {};
  const build = async (_h: unknown, a: { entities: Thing[]; signal?: AbortSignal }) => {
    if (a.signal?.aborted) return { ok: false, reason: 'stopped', placed: [], already: [], rotated: [], missing, failed: [] };
    did.push(`build ${a.entities.map((e) => e.name).join(' ')}`);
    const already = a.entities.flatMap((e, index) => (stand.some((s) => s.name === e.name && s.x === e.x && s.y === e.y) ? [{ index }] : []));
    const placed = a.entities.flatMap((e, index) => { if (already.some((s) => s.index === index)) return []; if (!bag[e.name]) { missing[e.name] = 1; return []; } stand.push(e); bag[e.name]!--; return [{ index }]; });
    return { ok: true, placed, already, rotated: [], missing, failed: [] };
  };
  const stop = new AbortController(), at: { drop?: () => void } = {};
  const tool = rebuildTool(board, 'mira', build as never, 10_000, async (_h, spots) => { did.push('ghost'); at.drop?.(); dropped.push(...spots.map(({ x, y }) => ({ x, y }))); return true; }, 25);
  return { board, memory, clock, tracker, h, seen, bag, asked, stop, at, did, dropped, unghosted, supplied, stand,
    list: (): Promise<Loss[]> => board.losses('mira', (b) => b.list), loss: async (): Promise<Loss> => (await board.losses('mira', (b) => b.list)).find((l) => l.name === 'gun-turret')!,
    rebuild: async (p: Pos = GUN) => await tool.run(h as never, { x: p.x, y: p.y, radius: 5 }, { signal: stop.signal } as never) as Record<string, unknown> & { ok: boolean; reason?: string } };
}
const far = () => [chest('buffer-chest', 210, 10, { [LASER]: 215 })];

test('1: without a laser or without power the job fetches the gun turret and magazines as ever and says what is missing', async (t) => {
  for (const [o, why] of [[{ poles: POLE }, /missing: lasers for 1 .*make laser turrets/], [{ bag: { [LASER]: 1 } }, /missing: power for 1 .*run a pole line/], [{ poles: POLE, hidden: 7 }, /networks hold 7, but no chest in sight/]] as const) {
    const s = await setup(t, o), text = (await s.tracker.job())!;
    assert.deepEqual(s.supplied, [{ turrets: 1, magazines: 0 }]);
    assert.match(text, /Take what it needs from a team stock first/);
    assert.match(text, /Carry no ammunition to a gun turret you build/);
    assert.doesNotMatch(text, /magazine/);
    assert.match(text, why);
    assert.doesNotMatch(text, /Take \d* ?laser/);
    const r = await s.rebuild();
    assert.deepEqual([s.stand.map((e) => e.name), s.dropped], [['gun-turret'], []]);
    assert.match(String(r.lasers_missing), /carry no ammunition to them.*robot_remove.*military science/);
  }
});

test('1: of two lost with one laser to be had, one gun turret and its magazines are fetched', async (t) => {
  const s = await setup(t, { bag: { [LASER]: 1 }, poles: [...POLE, { name: 'small-electric-pole', x: 13.5, y: 10.5 }], lost: [GUN, { ...GUN, x: 14 }] }), text = (await s.tracker.job())!;
  assert.deepEqual(s.supplied, [{ turrets: 1, magazines: 0 }]);
  assert.match(text, /You carry the 1 laser turret for it\. Take gun turrets from a team stock too/);
});

test('1: when the look for lasers fails, or before the research, the job is the one without lasers', async (t) => {
  const s = await setup(t, { memory: new Memory(), lasers: COVER, bag: { [LASER]: 1 }, poles: POLE });
  const text = (await s.tracker.job())!;
  assert.deepEqual(s.supplied, [{ turrets: 1, magazines: 10 }]);
  assert.doesNotMatch(text, /laser/);
  await s.rebuild();
  assert.deepEqual(s.stand.map((e) => e.name), ['gun-turret']);
  const w = await setup(t), again = lossTracker({ board: w.board, agent: 'mira', memory: w.memory, now: () => w.clock.t, read: async () => ({ tick: 1000, position: { x: 0, y: 0 }, lost: [], hot: [], places: [] }),
    lasers: async () => { throw new Error('no answer'); }, supply: async (n) => { w.supplied.push(n); return undefined; } });
  assert.doesNotMatch((await again.job())!, /magazine/);
  assert.deepEqual(w.supplied, [{ turrets: 1, magazines: 0 }]);
});

test('2: with the laser in the bag the ghost goes right before the build', async (t) => {
  const s = await setup(t, { bag: { [LASER]: 1 }, poles: POLE }), r = await s.rebuild();
  assert.deepEqual(s.did, ['walk 10,10', 'ghost', 'build laser-turret']);
  assert.deepEqual([r.ok, r.lasers_missing, (await s.loss()).done], [true, undefined, true]);
});

test('2: a pole within wire reach gets a small pole beside the laser, and without one in the bag the gun turret comes back', async (t) => {
  const poles = [{ name: 'small-electric-pole', x: 18.5, y: 10.5 }];
  const s = await setup(t, { bag: { [LASER]: 1, 'small-electric-pole': 1 }, poles });
  await s.rebuild();
  assert.deepEqual(s.stand.map((e) => e.name), [LASER, 'small-electric-pole']);
  const w = await setup(t, { bag: { [LASER]: 1, 'gun-turret': 1 }, poles }), r = await w.rebuild();
  assert.deepEqual([w.stand.map((e) => e.name), w.dropped], [['gun-turret'], []]);
  assert.match(String(r.lasers_missing), /small-electric-pole/);
});

test('2: a failed fetch leaves the ghost and puts up the gun turret; an attack leaves the ghost and builds nothing', async (t) => {
  const s = await setup(t, { chests: far(), poles: POLE, barred: true, bag: { 'gun-turret': 1 } }), r = await s.rebuild();
  assert.deepEqual([s.dropped, s.stand.map((e) => e.name)], [[], ['gun-turret']]);
  assert.match(String(r.lasers_missing), /no laser turrets from the buffer-chest at 210, 10: .*no path/);
  const w = await setup(t, { chests: far(), poles: POLE, biters: { x: 12, y: 12 } });
  await w.h.walkTo({ x: 150, y: 10 });
  const q = await w.rebuild();
  assert.deepEqual([q.ok, w.dropped, w.stand, w.bag[LASER]], [false, [], [], 1]);
  assert.match(q.reason!, /under attack/);
});

test('3: a place two lasers cover that were seen with power since it fell is written off and its ghost taken away', async (t) => {
  const s = await setup(t, { lasers: COVER });
  assert.match((await s.loss()).closed!, /written off/);
  assert.equal(await s.tracker.job(), undefined);
  assert.deepEqual(s.unghosted, [[{ x: 10, y: 10 }]]);
});

test('3: old notes, notes from before the fall, unpowered, too far or too few lasers write nothing off', async (t) => {
  const open = async (o: World) => !(await (await setup(t, o)).loss()).done;
  assert.equal(await open({ lasers: COVER, age: 3 * 3600_000 }), true);
  assert.deepEqual([await open({ lasers: COVER, age: STANDS_MS }), await open({ lasers: COVER, age: STANDS_MS + 1 })], [false, true]);
  assert.equal(await open({ lasers: COVER, lost: [{ ...GUN, tick: 901 }] }), true);
  assert.equal(await open({ lasers: [COVER[0]!] }), true);
  assert.equal(await open({ lasers: [COVER[0]!, { x: 10, y: 28.5, power: true }] }), true);
  // a third one without power: the base may be going dark
  assert.equal(await open({ lasers: [...COVER, { x: 0, y: 10, power: false }] }), true);
});

test('3: covering lasers lost in the same read write nothing off', async (t) => {
  const s = await setup(t, { lasers: COVER, lost: [GUN, { name: LASER, x: 20, y: 10, kind: 'electric-turret', tick: 500 }] });
  assert.ok(!(await s.loss()).done);
});

test('3: when the covering lasers go dark at night or fall, the turret written off is a loss again', async (t) => {
  const s = await setup(t, { lasers: COVER }), again = async () => { s.clock.t += QUIET_MS; await s.tracker.fresh(); return s.loss(); };
  assert.ok((await again()).done);
  s.seen.lost = []; // nothing else to judge the list for
  await s.board.laserLooks('mira', [{ ...COVER[0]!, tick: 1100, power: false }]);
  const l = await again();
  assert.deepEqual([l.done, l.closed, l.ghostOff], [false, undefined, undefined]);
  s.clock.t += QUIET_MS + 1;
  assert.match((await s.tracker.job())!, /destroyed 1 gun-turret/);
  const w = await setup(t, { lasers: COVER });
  w.seen.lost = [{ name: LASER, x: 20, y: 10, kind: 'electric-turret', tick: 990 }];
  w.clock.t += QUIET_MS;
  await w.tracker.fresh();
  assert.equal((await w.loss()).done, false);
});

test('3: a turret written off has the list judged for an hour, no longer', async (t) => {
  const s = await setup(t, { lasers: COVER });
  let judged = 0;
  const tracker = lossTracker({ board: s.board, agent: 'mira', memory: s.memory, now: () => s.clock.t, judge: () => { judged++; },
    read: async () => ({ tick: 1000, position: { x: 0, y: 0 }, lost: [], hot: [], places: [] }) });
  await tracker.fresh();
  assert.equal(judged, 1);
  s.clock.t += KEEP_MS;
  await tracker.fresh();
  assert.equal(judged, 1);
});

test('4: a gun ghost with no loss of ours there is left, also between lasers', async (t) => {
  const s = await setup(t, { lasers: COVER, lost: [], ghosts: [{ name: 'gun-turret', x: 10, y: 10 }] }), r = await s.rebuild();
  assert.deepEqual(s.dropped, []);
  assert.doesNotMatch(r.reason!, /remove_ghosts/);
  assert.match(r.reason!, /1 gun-turret/);
});

test('5: robots that can build the gun turret keep it, unless a laser replaces it', async (t) => {
  const o = { robots: 5, poles: POLE, ghosts: [{ name: 'gun-turret', x: 10, y: 10 }], chests: [chest('storage-chest', 5, 5, { 'gun-turret': 3 })] };
  const s = await setup(t, o), r = await s.rebuild();
  assert.match(r.reason!, /left to your construction robots/);
  assert.deepEqual([s.stand, s.dropped], [[], []]);
  const w = await setup(t, { ...o, bag: { [LASER]: 1 } });
  await w.rebuild();
  assert.deepEqual(w.stand.map((e) => e.name), [LASER]);
});

test('6: a ghost that did not go is tried again after a rest, longer each time, up to a cap', async (t) => {
  const s = await setup(t, { lasers: COVER, unghost: () => false });
  await s.tracker.job();
  for (const pause of [...PAUSES_MS, PAUSES_MS.at(-1)!]) {
    const n = s.unghosted.length;
    s.clock.t += pause - 1;
    await s.tracker.job();
    assert.equal(s.unghosted.length, n);
    s.clock.t += 1;
    await s.tracker.job();
    assert.equal(s.unghosted.length, n + 1);
  }
  for (let i = 0; i < 20; i++) { s.clock.t += PAUSES_MS.at(-1)!; await s.tracker.job(); }
  assert.equal(s.unghosted.length, GHOST_TRIES);
});

test('6: ghosts far apart go in groups the map tool can take, and one that is gone already counts as gone', async (t) => {
  const lasers = [...COVER, ...COVER.map((l) => ({ ...l, x: l.x + 400 }))], memory = researched();
  for (const x of [0, 400]) memory.remember('placed', `${x}`, { name: 'assembling-machine-1', position: { x, y: 0 } }, { tick: 1, wall: 1 });
  const s = await setup(t, { memory, lasers, lost: [GUN, { ...GUN, x: 410 }] });
  await s.tracker.job();
  assert.deepEqual(s.unghosted.map((g) => g.map((p) => p.x)), [[10], [410]]);
  const calls: { x1: number; x2: number }[] = [], h = { looks: { changed: () => {} } };
  const drop = (r: object) => dropGunGhosts(h as never, [{ x: 10, y: 10 }, { x: 410, y: 10 }], (async (_: unknown, o: { x1: number; x2: number }) => { calls.push(o); return r; }) as never);
  assert.equal(await drop({ ok: false, reason: 'no ghosts in that area: they are gone or built already, or the place is another one' }), true);
  assert.ok(calls.length === 2 && calls.every((c) => c.x2 - c.x1 <= 200));
  assert.equal(await drop({ ok: true, left: ['1 gun-turret, the first at 10, 10: not taken: something lies over it, or it was put back at once'] }), false);
  assert.equal(await drop({ ok: false, reason: 'the map did not show the place' }), false);
});

test('7: 215 lasers in a buffer chest 200 tiles off: the job names it, one trip, none crafted, no gun turret fetched', async (t) => {
  const s = await setup(t, { chests: far(), poles: POLE }), text = (await s.tracker.job())!;
  assert.match(text, /Take 1 laser turret first, in one trip, from the buffer-chest at 210, 10 \(215 there\)/);
  assert.match(text, /If you cannot get there, call rebuild_losses all the same\./);
  assert.doesNotMatch(text, /gun turrets and magazines|Load 10 magazines/);
  assert.deepEqual(s.supplied, []);
  assert.equal((await s.rebuild()).ok, true);
  assert.deepEqual(s.did, ['walk 210,10', 'take 1', 'walk 10,10', 'ghost', 'build laser-turret']);
});

test('7: a chest both noted by the team and listed by its network counts once, and one chest with enough is taken over two', async (t) => {
  const s = await setup(t, { chests: far() });
  await s.board.chests('kit', () => [{ name: 'buffer-chest', x: 210, y: 10, items: { [LASER]: 215 }, tick: 990 }, { name: 'steel-chest', x: 30, y: 0, items: { [LASER]: 2 }, tick: 990 }]);
  const stock = await laserStock(s.board, 'mira', s.h as never);
  assert.deepEqual([stock.chests.map((c) => c.n), stock.unseen], [[215, 2], 0]);
  assert.deepEqual(chestsFor(stock.chests, 2, { x: 0, y: 0 }, GUN).map((c) => c.x), [30]);
  assert.deepEqual(chestsFor(stock.chests, 3, { x: 0, y: 0 }, GUN).map((c) => c.x), [210]);
});

test('8: a place a teammate has reserved is not written off, and not built by another', async (t) => {
  const s = await setup(t, { lost: [GUN], bag: { [LASER]: 1 }, poles: POLE });
  await s.board.losses('kit', (b) => { Object.assign(b.list[0]!, { by: 'kit', since: b.now, byAt: b.now }); });
  await s.board.laserLooks('mira', COVER.map((l) => ({ ...l, tick: 1000 })));
  await s.tracker.fresh();
  const l = await s.loss();
  assert.deepEqual([l.done, l.by], [undefined, 'kit']);
  const r = await s.rebuild();
  assert.deepEqual([r.ok, s.stand, s.dropped, (await s.loss()).by], [false, [], [], 'kit']);
});

test('9: a laser without power is not done and says what is missing; it is once it has power', async (t) => {
  const s = await setup(t, { bag: { [LASER]: 1 }, poles: POLE, power: false }), r = await s.rebuild();
  assert.deepEqual([r.ok, r.rebuilt, r.still_open], [false, 0, 1]);
  assert.match(String(r.lasers_missing), /laser turret at 10, 10 has no power\. Bring power there \(a pole line from one that has it\) and call again/);
  // the laser that stands there does not close it
  s.seen.places = [{ name: 'gun-turret', x: 10, y: 10, stands: false, taken: true, ends: [] }];
  await s.tracker.fresh();
  assert.ok(!(await s.loss()).done);
  const text = (await s.tracker.job())!;
  assert.match(text, /A laser turret stands without power at 10, 10/);
  assert.deepEqual(s.supplied, [{ turrets: 1, magazines: 0 }]);
  s.seen.power = true;
  assert.equal((await s.rebuild()).ok, true);
  assert.deepEqual([(await s.loss()).done, s.did.filter((d) => d.startsWith('craft'))], [true, []]);
  const w = await setup(t, { bag: { [LASER]: 1 }, poles: POLE, power: false });
  await w.rebuild();
  await w.board.laserLooks('mira', [{ x: 10, y: 10, tick: 2000, power: true }]);
  await w.tracker.fresh();
  assert.match((await w.loss()).closed!, /replaced by laser-turret/);
});

test('a turret an inserter feeds, or one of an assault, is no case for lasers', async (t) => {
  const inserter = { name: 'inserter', x: 11.5, y: 10.5 }, lost: Lost[] = [GUN, { ...inserter, kind: 'inserter', tick: 500, direction: 12 }];
  for (const o of [{ lost, lasers: COVER }, { inserters: [inserter] }]) {
    const s = await setup(t, { ...o, bag: { [LASER]: 1, 'gun-turret': 1, inserter: 1 }, poles: POLE });
    assert.ok(!(await s.loss()).done);
    await s.rebuild();
    assert.ok(s.stand.some((e) => e.name === 'gun-turret') && !s.stand.some((e) => e.name === LASER));
  }
  const a = await setup(t, { bag: { [LASER]: 1, 'gun-turret': 1 }, poles: POLE });
  await a.board.assaultTurret('mira', { x: 10, y: 10 });
  await a.board.laserLooks('mira', COVER.map((l) => ({ ...l, tick: 1000 })));
  const r = await a.rebuild();
  assert.deepEqual([r.written_off, a.stand.map((e) => e.name)], [undefined, ['gun-turret']]);
});

test('the next step names laser turrets once researched, with the gun turret as the way out', async (t) => {
  for (const laser of [true, false]) {
    const s = await setup(t);
    const next = await s.board.losses('mira', (b) => sortOut(b, 'mira', [{ ...b.list[0]!, leave: { why: 'lost', x: 10, y: 10, what: 'w' } } as never], [], undefined, false, laser).left!);
    assert.match(next, laser ? /put a laser turret with power \(a loaded gun turret while none is to be had\)/ : /put a loaded gun turret/);
  }
});

/** One job as an agent does it: what the job says, then the call. */
const oneJob = async (s: Awaited<ReturnType<typeof setup>>) => { const text = await s.tracker.job(); return { text, r: text ? await s.rebuild() : undefined }; };
const loaded = (s: Awaited<ReturnType<typeof setup>>) => [s.stand.map((e) => e.name), s.dropped, (s.bag['firearm-magazine'] ?? 0) >= 10];
const GUN_STANDS = [['gun-turret'], [], false]; // false: no magazines fetched, lasers are researched

test('10: a chest that cannot be reached is left out for 30 min: the second job brings the gun turret, without magazines', async (t) => {
  const s = await setup(t, { chests: far(), poles: POLE, barred: true });
  assert.match((await oneJob(s)).text!, /from the buffer-chest at 210, 10/);
  assert.deepEqual([s.stand, s.dropped], [[], []]);
  const { text } = await oneJob(s);
  assert.match(text!, /none could be fetched from the buffer-chest at 210, 10 lately: left out for 30 minutes/);
  assert.deepEqual([loaded(s), s.supplied], [GUN_STANDS, [{ turrets: 1, magazines: 0 }]]);
  assert.equal(s.did.filter((d) => d === 'walk 210,10').length, 1);
  // until the 30 min are over, also after a restart of the agent
  const [failedAt] = Object.values(s.memory.snapshot().laser_chest_failed!).map((f) => f.tick), again = new Memory();
  again.restore(JSON.parse(JSON.stringify(s.memory.snapshot())));
  Object.assign(s.h.looks, { memory: again });
  const from = async (tick: number) => { s.seen.tick = tick; return (await planLasers(s.board, 'mira', s.h as never, [await s.loss()])).from.length; };
  assert.deepEqual([await from(failedAt! + CHEST_TICKS - 1), await from(failedAt! + CHEST_TICKS)], [0, 1]);
});

test('10: a chest that turns out empty is left out too, one of a stopped call is not', async (t) => {
  const s = await setup(t, { chests: far(), poles: POLE });
  s.h.takeFrom = async () => ({ ok: true, taken: {} });
  await oneJob(s);
  await oneJob(s);
  assert.deepEqual(loaded(s), GUN_STANDS);
  const w = await setup(t, { chests: far(), poles: POLE, barred: true }), walk = w.h.walkTo;
  w.h.walkTo = async (p) => { w.stop.abort(); return walk(p); };
  await w.rebuild();
  assert.deepEqual(w.memory.keys('laser_chest_failed'), []);
});

test('11: with a power outage noted only lasers seen lit since cover a place', async (t) => {
  const s = await setup(t, { lasers: COVER, age: 14 * 60_000, outage: 950 });
  assert.ok(!(await s.loss()).done);
  assert.deepEqual(s.unghosted, []);
  for (const [tick, done] of [[949, false], [950, true]] as const) {
    await s.board.laserLooks('mira', COVER.map((l) => ({ ...l, tick })));
    await s.tracker.fresh();
    assert.equal(!!(await s.loss()).done, done);
  }
});

test('11: a turret written off is a loss again when an outage begins', async (t) => {
  const s = await setup(t, { lasers: COVER });
  assert.ok((await s.loss()).done);
  s.seen.lost = []; // nothing else to judge the list for
  await s.board.powerSeen(1, true, [], 1001, 0.2);
  await s.tracker.fresh();
  assert.equal((await s.loss()).done, false);
});

test('12: a pole that nobody saw powered gets a gun turret after one job, and the job says what proves it', async (t) => {
  const s = await setup(t, { bag: { [LASER]: 1 }, poles: POLE, lasers: [] }), { text, r } = await oneJob(s);
  assert.match(text!, /missing: a sign that the pole there has power, for 1: hover a machine/);
  assert.deepEqual([loaded(s), r!.ok, s.bag[LASER]], [GUN_STANDS, true, 1]);
});

test('12: what proves power: a laser within 20 tiles lit within 15 min, since an outage, a fallen pole and a dark laser near', async (t) => {
  const at = (y: number) => [{ x: 10, y, power: true }], pole = (tick: number, x = 12): Lost => ({ name: 'small-electric-pole', x, y: 8, kind: 'electric-pole', tick });
  const goesUp = async (o: World) => { const s = await setup(t, { bag: { [LASER]: 1, 'gun-turret': 1 }, poles: POLE, ...o }); await s.rebuild(); return s.stand.some((e) => e.name === LASER) && s.dropped.length === 1; };
  assert.deepEqual([await goesUp({ lasers: at(30) }), await goesUp({ lasers: at(30.5) })], [true, false]);
  const wait = QUIET_MS + 1;
  assert.deepEqual([await goesUp({ age: STANDS_MS - wait }), await goesUp({ age: STANDS_MS - wait + 1 })], [true, false]);
  assert.deepEqual([await goesUp({ outage: 900 }), await goesUp({ outage: 901 })], [true, false]);
  assert.deepEqual([await goesUp({ lost: [GUN, pole(900)] }), await goesUp({ lost: [GUN, pole(901)] }), await goesUp({ lost: [GUN, pole(901, 32)] })], [true, false, true]);
  const s = await setup(t, { bag: { [LASER]: 1, 'gun-turret': 1 }, poles: POLE });
  await s.board.laserLooks('mira', [{ x: 20, y: 10, tick: 901, power: false }]);
  await s.rebuild();
  assert.deepEqual(s.stand.map((e) => e.name), ['gun-turret']);
});

test('12: an electric machine in the square of the pole seen at work proves it too, nothing else of a machine does', async (t) => {
  const lab = { name: 'lab', type: 'lab', position: { x: 13.5, y: 12.5 }, status: 'working', electric: { connected: true, charge: 1 } };
  for (const [v, tick, up] of [[lab, 1000, true], [{ ...lab, status: 'no_power' }, 1000, false], [{ ...lab, status: 'low_power' }, 1000, false], [{ ...lab, electric: undefined }, 1000, false],
    [{ ...lab, position: { x: 15.5, y: 12.5 } }, 1000, false], [lab, 949, false]] as const) {
    const s = await setup(t, { bag: { [LASER]: 1, 'gun-turret': 1 }, poles: POLE, lasers: [], outage: 950 });
    s.memory.remember('at', 'lab', v, { tick, wall: 0 });
    await s.rebuild();
    assert.deepEqual(s.stand.map((e) => e.name), [up ? LASER : 'gun-turret'], JSON.stringify([v, tick]));
  }
  const old = await setup(t, { bag: { [LASER]: 1, 'gun-turret': 1 }, poles: POLE, lasers: [] });
  old.memory.remember('at', 'lab', lab, { tick: 1000, wall: 0 });
  old.seen.tick = 1000 + STANDS_MS * 0.06 + 1;
  await old.rebuild();
  assert.deepEqual(old.stand.map((e) => e.name), ['gun-turret']);
});

test('12: an outage noted while the lasers are fetched leaves the ghost and puts up the gun turret', async (t) => {
  const s = await setup(t, { chests: far(), poles: POLE, bag: { 'gun-turret': 1 } }), take = s.h.takeFrom;
  s.h.takeFrom = async (...a) => { await s.board.powerSeen(1, true, [], 1001, 0.2); return take(...a); };
  await s.rebuild();
  assert.deepEqual([s.bag[LASER], s.stand.map((e) => e.name), s.dropped], [1, ['gun-turret'], []]);
});

test('13: a call stopped after the ghost went leaves the loss on the list past an hour, until it is built', async (t) => {
  const s = await setup(t, { bag: { [LASER]: 1 }, poles: POLE });
  s.at.drop = () => s.stop.abort();
  await s.rebuild();
  assert.deepEqual([s.stand, s.dropped.length], [[], 1]);
  s.seen.lost = []; // the alert is long gone
  s.clock.t += KEEP_MS + 60_000;
  await s.tracker.fresh();
  assert.ok(await s.loss() && !(await s.loss()).done);
  assert.match((await s.tracker.job())!, /destroyed 1 gun-turret/);
  await s.board.losses('mira', (b) => { b.list[0]!.done = true; });
  s.seen.lost = [{ name: 'transport-belt', x: 5, y: 5, kind: 'transport-belt', tick: 1000 }];
  await s.tracker.fresh();
  assert.deepEqual((await s.list()).map((l) => l.name), ['transport-belt']);
});

test('13: a turret written off, its ghost gone, that is a loss again stays past an hour; one with its ghost goes as ever', async (t) => {
  const s = await setup(t, { lasers: COVER });
  await s.tracker.job();
  await s.board.laserLooks('mira', [{ ...COVER[0]!, tick: 1100, power: false }]);
  await s.tracker.fresh();
  assert.equal((await s.loss()).done, false);
  const w = await setup(t);
  for (const v of [s, w]) { v.clock.t += KEEP_MS + 60_000; v.seen.lost = []; await v.tracker.fresh(); }
  assert.deepEqual([(await s.loss())?.done, await w.loss()], [false, undefined]);
});

test('14: the look for lasers lists more chests than the model is shown', async (t) => {
  const s = await setup(t, { chests: far() });
  await laserStock(s.board, 'mira', s.h as never);
  const looks = s.asked.filter((c) => c.includes('max_chests'));
  assert.ok(LASER_CHESTS >= 300 && looks.length === 2 && looks.every((c) => c.includes(`"max_chests":${LASER_CHESTS}`)));
});

test('15: wherever no laser goes up, one job ends as it does without the research: a gun turret, here without magazines', async (t) => {
  const inserter = { name: 'inserter', x: 11.5, y: 10.5 }, away = [{ name: 'small-electric-pole', x: 18.5, y: 10.5 }];
  const worlds: Record<string, World> = {
    'no laser': { poles: POLE }, 'no pole': { bag: { [LASER]: 1 } }, 'no small pole': { bag: { [LASER]: 1 }, poles: away }, 'an inserter feeds it': { bag: { [LASER]: 1 }, poles: POLE, inserters: [inserter] },
    'no sign of power': { bag: { [LASER]: 1 }, poles: POLE, lasers: [] }, 'dark lasers near': { bag: { [LASER]: 1 }, poles: POLE, lasers: COVER.map((l) => ({ ...l, power: false })) },
    'an outage': { bag: { [LASER]: 1 }, poles: POLE, lasers: COVER, outage: 950 }, 'one laser near': { poles: POLE, lasers: [COVER[0]!] }, 'lasers out of sight': { poles: POLE, hidden: 9 },
  };
  for (const [name, o] of Object.entries(worlds)) {
    const s = await setup(t, { ...o, bag: { ...o.bag } }), before = await setup(t, { ...o, bag: { ...o.bag }, memory: new Memory() });
    await oneJob(s); await oneJob(before);
    assert.deepEqual([loaded(s).slice(0, 2), s.supplied.map((n) => n.turrets), s.unghosted], [loaded(before).slice(0, 2), before.supplied.map((n) => n.turrets), before.unghosted], name);
    assert.deepEqual(loaded(s), GUN_STANDS, name);
  }
});
