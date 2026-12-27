// Turrets in the notes that are long gone. The death of 2026-12-24: the notes held gun turrets far north of the line that had been lost the day
// before, a coded round went there over open land, met a wave and fell back to one of those places. Fake hands over a land with real turrets,
// a real board, the real trips and the real ammunition duty.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inputStop } from '../../../rig/src/cancel.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { noteSeen, pickRefuge } from '../../../rig/src/refuge.ts';
import type { AttackLook } from '../../../rig/src/attack-look.ts';
import { Board, lastSeen, standsLoaded, STANDS_MS } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { DutyBook, dutyChain } from '../../src/duties.ts';
import { useNests } from '../../src/losses-nests.ts';
import { ToolRegistry, type Hands } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { BEYOND_TILES, FAR_SAY_MS, Trips } from '../../src/trips.ts';
import { freshTurrets, OUTLINE_MS, outlineTurrets, SHOWN_EVERY_MS, turretsShown } from '../../src/walk-nests.ts';

type Pos = { x: number; y: number };
type Gun = Pos & { kind: string; n: number };
const START = 1_800_000_000_000, MIN = 60_000;
const d = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const F = 'firearm-magazine', P = 'piercing-rounds-magazine';
const row = (n: number, x: number, y: number, kind: string = F, full = 10): Gun[] => Array.from({ length: n }, (_, i) => ({ x: x + i * 4, y, kind, n: full }));

/** guns: what really stands. sees: whether the map shows a place. wave: 35 that come once the body is this near, and run at it at 14.4 tiles/s until turrets have them. */
function world(o: { guns: Gun[]; at: Pos; sees?: (p: Pos) => boolean; wave?: { from: Pos; within: number }; look?: boolean }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghosts-')), st = { ms: START, pos: o.at, bag: { [P]: 300, [F]: 80 } as Record<string, number>, wave: undefined as Pos | undefined, came: false, dead: false, north: o.at.y, looked: [] as string[], walked: [] as Pos[], served: [] as Pos[] };
  const now = () => st.ms, tick = () => 10_000_000 + Math.round((st.ms - START) * 0.06), board = new Board(dir, { now }), memory = new Memory();
  useNests(memory, board, 'juno');
  const combat = async () => ({ tick: tick(), surface: 'nauvis', health: st.dead ? null : 250, maxHealth: 250, position: st.pos, half: { x: 24, y: 13 }, gun: 'submachine-gun', magazines: 20, spare: st.bag[F]! + st.bag[P]!, armour: 'heavy-armor', alerts: [],
    turrets: o.guns.filter((t) => Math.abs(t.x - st.pos.x) <= 24 && Math.abs(t.y - st.pos.y) <= 13).map((t) => ({ x: t.x, y: t.y, loaded: t.n > 0 })),
    enemies: st.wave && d(st.wave, st.pos) <= 24 ? [{ name: 'big-biter', kind: 'unit', count: 35, nearest: st.wave, distance: d(st.wave, st.pos) }] : [] }) as never;
  const step = () => {
    if (o.wave && !st.came && d(o.wave.from, st.pos) <= o.wave.within) { st.came = true; st.wave = o.wave.from; }
    if (!st.wave) return;
    if (o.guns.some((t) => t.n > 0 && d(t, st.wave!) <= 18)) { st.wave = undefined; return; } // the line has them
    const k = d(st.wave, st.pos), g = Math.min(1, 2.88 / (k || 1));
    st.wave = { x: st.wave.x + (st.pos.x - st.wave.x) * g, y: st.wave.y + (st.pos.y - st.wave.y) * g };
    if (d(st.wave, st.pos) < 1.5) st.dead = true;
  };
  const hands = {
    self: async () => ({ position: st.pos, opened: 'none', cursor: null, inventory: Object.entries(st.bag).map(([name, count]) => ({ name, count })) }),
    walkTo: async (to: Pos, short = 0) => {
      st.walked.push(to);
      for (;;) {
        const k = d(to, st.pos);
        if (st.dead) return { ok: false, reason: 'dead' };
        if (k <= short + 0.01) return { ok: true, position: st.pos };
        await new Promise((r) => setTimeout(r, 1));
        const why = inputStop();
        if (why) return { ok: false, reason: why.message };
        const g = Math.min(1, 2 / k, Math.max(0.001, (k - short) / k));
        st.pos = { x: st.pos.x + (to.x - st.pos.x) * g, y: st.pos.y + (to.y - st.pos.y) * g };
        st.north = Math.min(st.north, st.pos.y); st.ms += 200;
        step();
      }
    },
    combat, enemyAt: async (p: Pos, tiles: number) => !!st.wave && d(st.wave, p) <= tiles,
    crowd: async (tiles: number) => (st.wave && d(st.wave, st.pos) <= tiles ? { count: 35, nearest: st.wave } : { count: 0 }),
    turrets: async () => o.guns.filter((t) => Math.abs(t.x - st.pos.x) <= 24 && Math.abs(t.y - st.pos.y) <= 13).map(({ x, y }) => ({ x, y })),
    load: async (p: Pos, item: string, n: number) => {
      const t = o.guns.find((q) => d(q, p) < 0.5);
      if (!t) return { ok: false, reason: 'not found' };
      t.kind = item; t.n = n; st.bag[item]! -= n; st.ms += 1000; st.served.push({ x: t.x, y: t.y });
      return { ok: true, moved: n, turrets: [{ x: t.x, y: t.y, moved: n, holds: n }] };
    },
  };
  /** The map: the square of 24 tiles round its middle and somewhat more. It takes no time here, so that no cache runs out by itself. */
  const look = async (place: Pos): Promise<AttackLook | undefined> => {
    st.looked.push(`${place.x},${place.y}`);
    if (o.sees && !o.sees(place)) return undefined;
    const there = o.guns.filter((t) => Math.max(Math.abs(t.x - place.x), Math.abs(t.y - place.y)) <= 28).map(({ x, y, n }) => ({ x, y, n }));
    return { enemies: st.wave && d(st.wave, place) <= 40 ? 35 : 0, worth: 0, loaded: there.filter((t) => t.n > 0).map(({ x, y }) => ({ x, y })), weak: there.filter((t) => !t.n).map(({ x, y }) => ({ x, y })) };
  };
  const trips = new Trips({ agent: 'juno', tracer: createTracer({ sink: () => {} }), hands: {}, now, read: combat, nests: () => [{ x: 18, y: -300 }], turrets: () => outlineTurrets(memory), fresh: () => freshTurrets(memory) });
  trips.guard(hands);
  /** Looked into so many minutes ago. */
  const note = (list: Pos[], ago: number, more: { ammo?: number; kind?: string } = {}) => board.turretLooks('kit', list.map((t) => ({ x: t.x, y: t.y, ammo: 10, kind: F, tick: tick() - ago * 3600, at: st.ms - ago * MIN, ...more })));
  const noted = async () => (await board.turretWork('kit', MIN)).turrets;
  return { st, board, memory, trips, hands, note, noted, tick };
}

const LINE = [...row(8, -16, -70, P), ...row(8, -16, -74, P)], GHOSTS: Pos[] = [{ x: -36, y: -152 }, { x: -32, y: -150 }, { x: -28, y: -150 }, { x: -24, y: -150 }, { x: -20, y: -150 }, { x: -16, y: -150 }];

test('a refuge of a fight is a turret seen loaded in the last 15 minutes, from the notes of the team as from the own screens', () => {
  // the refuge of a fight, from the notes of the team as from the own screens
  const by = {}, at = (t: number) => pickRefuge({ tick: 1_000_000, position: { x: 0, y: 0 } }, { x: 30, y: 0 }, noteSeen({ ...by }, { tick: t, turrets: [{ x: -20, y: 0, loaded: true }], friends: [] })).kind;
  assert.deepEqual([at(1_000_000 - STANDS_MS * 0.06), at(1_000_000 - STANDS_MS * 0.06 - 1)], ['turrets', 'away']);
});

test('seen loaded: exactly 15 minutes count, by the look into it or by a screen since; a destroyed or an empty one never', () => {
  const now = 100 * MIN, at = now - STANDS_MS;
  assert.deepEqual([standsLoaded({ ammo: 1, at }, now), standsLoaded({ ammo: 1, at: at - 1 }, now), standsLoaded({ ammo: 1, at: 0, seen: at }, now), standsLoaded({ ammo: 0, at }, now), standsLoaded({ ammo: 1, at, dead: true }, now)], [true, false, true, false, false]);
});

const loss = (p: Pos, tick: number) => ({ type: 'entity_destroyed' as const, name: 'gun-turret', x: p.x, y: p.y, tick });
test('a turret lost before the board knew it: an old look out of a memory file does not bring it back, on another start neither; a look after the loss does', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghosts-')), st = { ms: START }, open = () => new Board(dir, { now: () => st.ms }), p = GHOSTS[0]!;
  for (const [armed, q] of [[true, p], [false, { x: 200, y: 0 }]] as const) { // with nobody who can answer the loss counts too
    await open().attackLook('mira', [{ ...loss(q, 6_000_000), ageMs: 0 }], { x: 0, y: 0, alive: true, armed });
    st.ms += 40 * MIN;
    await open().turretLooks('juno', [{ ...q, ammo: 10, tick: 5_997_498, at: START - MIN }]);
    assert.deepEqual((await open().turretLooks('kit', [])).filter((t) => d(t, q) < 1), []);
    await open().turretLooks('kit', [{ ...q, ammo: 7, tick: 6_000_001 }]);
    assert.equal((await open().turretLooks('kit', [])).filter((t) => d(t, q) < 1).length, 1, 'built again');
    st.ms += 60 * MIN;
  }
});

test('a look kept in a memory file goes on the board with its own time, through the tools of an agent', async () => {
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'ghosts-'))), memory = new Memory(), then = Date.now() - 85 * MIN;
  const none = { type: 'object' as const, properties: {}, required: [], additionalProperties: false as const };
  const reg = new ToolRegistry().add({ name: 'look_at', description: '', input_schema: none, async run() { return { ok: true }; } });
  memory.remember('at', 'g', { name: 'gun-turret', position: GHOSTS[0], ammo: [{ name: F, count: 10 }] }, { tick: 5_997_498, wall: then });
  await withBoard(reg, board, 'juno').tools.get('look_at')!.run({ looks: { memory }, self: async () => ({ tick: 6_300_000 }) } as unknown as Hands, {});
  const [t] = await board.turretLooks('kit', []);
  assert.deepEqual([t!.at, standsLoaded(t!, Date.now())], [then, false]);
});

test('a screen that shows a noted turret loaded makes it seen now, once in 10 s; the open map and another surface say nothing', async () => {
  const w = world({ guns: [], at: { x: 0, y: 0 } }), of = async (x: number) => (await w.noted()).find((t) => t.x === x), c = (over: object = {}) => ({ tick: w.tick(), surface: 'nauvis', position: { x: 0, y: 0 }, half: { x: 20, y: 11 }, turrets: [{ x: 2, y: 0, loaded: true }], ...over });
  await w.note([{ x: 2, y: 0 }, { x: 6, y: 0 }], 60);
  assert.deepEqual(await freshTurrets(w.memory), []);
  for (const no of [{ half: undefined }, { surface: 'vulcanus' }]) await turretsShown(w.memory, c(no), w.st.ms);
  assert.deepEqual([(await of(2))!.seen, !!(await of(6))], [undefined, true]);
  await turretsShown(w.memory, c(), w.st.ms);
  assert.deepEqual([lastSeen((await of(2))!), (await of(2))!.ammo, await of(6)], [w.st.ms, 10, undefined], 'and the one that is not there is off the notes');
  assert.deepEqual((await freshTurrets(w.memory)).map(({ x, age }) => [x, age]), [[2, 0]]);
  const first = w.st.ms;
  for (const [ms, seen] of [[SHOWN_EVERY_MS - 1, first], [1, first + SHOWN_EVERY_MS]] as const) { w.st.ms += ms; await turretsShown(w.memory, c(), w.st.ms); assert.equal(lastSeen((await of(2))!), seen); }
});

test('any coded trip over open land ends at most 60 tiles from a turret seen loaded lately, whatever is carried; the farther place is named once an hour; home it always goes', async () => {
  const w = world({ guns: [], at: { x: 0, y: -60 } }), says: string[] = [], book = new DutyBook({ agent: 'juno', tracer: createTracer({ sink: () => {} }), now: () => w.st.ms });
  let to: Pos = { x: 0, y: -74 - BEYOND_TILES };
  const chain = dutyChain({ book, trip: (k, work, s) => w.trips.run(k, work, s), fuel: { step: async () => { await w.hands.walkTo(to); return undefined; } } as never, turns: [], ordered: async () => false });
  const go = async () => { w.st.pos = { x: 0, y: -60 }; w.st.walked = []; await w.note(LINE, 0, { kind: P }); const r = await chain.step({ boundary: true } as never); if (r && !r.quiet) says.push(r.line); return w.st.walked.length; };
  assert.equal(await go(), 1);
  to = { x: 0, y: -75 - BEYOND_TILES };
  assert.equal(await go(), 0);
  assert.match(says[0]!, /^Left to you, the place 0, -135: no coded trip goes there, it lies 61 tiles from the nearest gun turret seen loaded in the last 15 minutes \(60 at most\)\. Go yourself/);
  w.st.ms += FAR_SAY_MS - 1; await go();
  assert.equal(says.length, 1);
  w.st.ms += 1; await go();
  assert.equal(says.length, 2);
  // from out there home, though nobody saw a turret for long
  w.st.ms += 60 * MIN;
  w.st.pos = { x: 0, y: -200 }; w.st.walked = [];
  await w.trips.run('fuel', async () => { await w.hands.walkTo({ x: 0, y: -68 }); });
  assert.equal(w.st.walked.length, 1);
  });

test('places nobody saw for three hours are not in the line a trip starts from: ground among 14 hour old notes is open land', async () => {
  const w = world({ guns: LINE.map((t) => ({ ...t })), at: { x: 0, y: -60 } });
  await w.note(LINE, 5, { kind: P });
  await w.note(GHOSTS, 14 * 60);
  assert.equal((await outlineTurrets(w.memory)).length, LINE.length);
  const to = { x: -26, y: -150 }, r = await w.trips.run('repair', () => w.hands.walkTo(to), undefined, true);
  assert.ok(w.st.north > -90, `went to ${w.st.north}: ${JSON.stringify(r)}`);
  await w.note([GHOSTS[0]!], OUTLINE_MS / MIN);
  assert.equal((await outlineTurrets(w.memory)).length, LINE.length + 1, 'exactly three hours count');
});
