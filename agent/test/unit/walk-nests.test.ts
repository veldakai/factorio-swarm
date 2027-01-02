// Every walk of an agent keeps clear of what its team knows (walk-nests.ts, player.ts travel), with the places of the session of
// 2026-12-23: mira died at -348, 49 and at -345, 47 on the way from -296, 88 to -392, -8, past a nest she had seen.
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { planPath, Player } from '../../../rig/src/player.ts';
import { covered, followed, keptLegs, KEEP_TILES, LEG_TILES, nestReach, planRoute, SPAWNER_TILES } from '../../../rig/src/safe-route.ts';
import { forgetNests, knownTo, readThreats, standing, useKnown } from '../../../rig/src/threats.ts';
import { noteWorms } from '../../../rig/src/refuge.ts';
import { Board, type LossBook } from '../../src/board.ts';
import { DEATH_KIND, FOES_KIND } from '../../src/death.ts';
import { DEATH_FULL_MS, DEATH_MS, DEATH_TILES, deathTiles, knownNests, nestNear, TeamNests, useNests, type Nest } from '../../src/losses-nests.ts';
import { rememberBody } from '../../src/bodies.ts';
import { mine, walkingFirst, walkTo, type Hands, type Tool } from '../../src/tools.ts';
import { allowed, HELD_TILES, HELD_TURRETS, LOOK_AGAIN_TICKS, useWalkNests } from '../../src/walk-nests.ts';
import { raftPlan } from '../../../rig/src/routines/clear-nest.ts';

type P = { x: number; y: number };
/** The nests round -300, 0 and -335, -105 as the team's list had them. */
const REAL: Nest[] = [{"x":-300.8,"y":1,"worm":true},{"x":-286.4,"y":0.3,"worm":true},{"x":-292.6,"y":-10.2,"worm":true},{"x":-302.3,"y":-7.9,"worm":true},{"x":-290,"y":-7.1,"worm":true},{"x":-286.8,"y":-7.8,"worm":true},{"x":-299.3,"y":-4.2,"worm":true},{"x":-283.1,"y":-3.7,"worm":true},{"x":-290.5,"y":1.5,"worm":false},{"x":-284.5,"y":4.5,"worm":false},{"x":-308.5,"y":6.5,"worm":false},{"x":-290.5,"y":7.5,"worm":false},{"x":-298.5,"y":8.5,"worm":false},{"x":-347.6,"y":-108.3,"worm":true},{"x":-341,"y":-111.5,"worm":true},{"x":-339.6,"y":-106.5,"worm":true},{"x":-341,"y":-98,"worm":true},{"x":-336.7,"y":-106.4,"worm":true},{"x":-332.4,"y":-104.7,"worm":true},{"x":-324.7,"y":-97.7,"worm":true},{"x":-322.9,"y":-107.3,"worm":true},{"x":-344.5,"y":-102.5,"worm":false},{"x":-336.5,"y":-111.5,"worm":false},{"x":-334.5,"y":-100.5,"worm":false},{"x":-330.5,"y":-114.5,"worm":false},{"x":-327.5,"y":-102.5,"worm":false}];
const FROM = { x: -296, y: 88 }, TO = { x: -392, y: -8 }, DEATHS = [{ x: -348.3, y: 48.9 }, { x: -344.8, y: 46.6 }];
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
/** The least distance of the way to any of the places. */
const least = (from: P, points: P[], places: P[]) => {
  let best = Infinity, a = from;
  for (const b of points) { for (let k = 0; k <= 100; k++) for (const n of places) best = Math.min(best, dist(n, { x: a.x + (b.x - a.x) * k / 100, y: a.y + (b.y - a.y) * k / 100 })); a = b; }
  return best;
};
const spawners = (nests: Nest[]) => nests.filter((n) => !n.worm);

function world(o: { nests?: Nest[]; own?: Nest[]; from?: P; order?: string; armed?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walk-nests-')), board = new Board(dir), memory = new Memory();
  if (o.nests?.length) { const mate = new Memory(); mate.remember('threats', 'me', { lines: [], radius: 320, nests: o.nests }, { tick: 50, wall: 0 }); new TeamNests(dir).add(mate, 100); }
  if (o.own?.length) memory.remember('threats', 'me', { lines: [], radius: 320, nests: o.own }, { tick: 50, wall: 0 });
  useNests(memory, board, 'mira');
  let at = o.from ?? FROM, reads = 0, clock = 1000;
  // the map shows nothing by itself: all is under fog, so only what is told comes back (as the Lua of threats.ts does)
  let told: Nest[] = [];
  const bridge = { raw: async (q: { code: string }) => { if (/return tostring\(game\.tick\)$/.test(q.code)) return { ok: true, result: String(clock) }; reads++; return { ok: true, result: JSON.stringify({ nests: told, ...(o.armed ? { armour: 'heavy-armor', loadedSlot: 1 } : {}) }) }; } };
  const p = new Player(bridge as never, 'mira') as any;
  const legs: P[] = [];
  p.view = async () => ({ position: at, render_mode: 'game' });
  p.self = async () => ({ position: at, tick: 1000 });
  p.steer = async (to: P) => { legs.push(to); at = to; return { ok: true, position: to }; };
  p.looks = { p, memory };
  useWalkNests(bridge, memory);
  const known = knownTo(bridge)!;
  return { dir, board, memory, p, legs, known, reads: () => reads, tickTo: (t: number) => { clock = t; }, sees: async () => { told = (await known.dangers()).filter((n) => !n.died) as Nest[]; }, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the two deaths: 45 tiles from every nest was a straight way past it, the one rule leads round, and by no place where she died', () => {
  assert.equal(planRoute(FROM, TO, REAL.map(({ x, y }) => ({ x, y })), 0).kind, 'straight', 'as it was: 45 tiles from everything');
  assert.ok(least(FROM, [TO], spawners(REAL)) > KEEP_TILES && least(FROM, [TO], spawners(REAL)) < SPAWNER_TILES);
  for (const d of DEATHS) assert.ok(spawners(REAL).some((n) => dist(n, d) < SPAWNER_TILES));
  const r = planRoute(FROM, TO, REAL, 0);
  assert.equal(r.kind, 'round');
  if (r.kind !== 'round') return;
  assert.ok(least(FROM, r.points, spawners(REAL)) >= SPAWNER_TILES - 1, String(least(FROM, r.points, spawners(REAL))));
  for (const n of REAL.filter((x) => x.worm)) assert.ok(least(FROM, r.points, [n]) >= Math.max(KEEP_TILES, nestReach(n)) - 1);
});

test('walk_to goes round a nest that only a teammate has seen, and says so', async () => {
  const w = world({ nests: REAL });
  await w.sees();
  const r = await walkTo.run(w.p as Hands, { ...TO }) as any;
  assert.equal(r.ok, true, r.reason);
  assert.match(r.note, /^went round the nest at -(29|30)\d,\d+ to keep clear$/);
  assert.ok(least(FROM, w.legs, spawners(REAL)) >= SPAWNER_TILES - 1);
  w.end();
});

test('a tool that walks first goes round too and says so, a short walk without a look at the map', async () => {
  const far = world({ nests: REAL });
  await far.sees();
  const tool = walkingFirst({ name: 'take_from', description: '', input_schema: {} as never, run: async (h: any, i: any) => (dist((await h.self()).position, i) < 5 ? { ok: true } : { ok: false, reason: 'out of reach' }) } as unknown as Tool, 'out of reach');
  const r = await tool.run(far.p as Hands, { name: 'iron-chest', ...TO }) as any;
  assert.equal(r.ok, true, r.reason);
  assert.match(r.walk_note, /went round the nest/);
  far.end();
  const near = world({ nests: [{ x: 25, y: 0, worm: false }], from: { x: -40, y: -50 } });
  await near.p.walkTo({ x: -45, y: 5 });
  assert.equal(near.legs.length, 1, 'a short walk with nothing in its way is one straight walk');
  assert.equal(near.reads(), 0, 'and reads nothing');
  near.end();
});

test('under loaded turrets of ours the way stays straight; one gap in the cover, and it does not', async () => {
  const nests: Nest[] = [{ x: 0, y: -50, worm: false }], from = { x: -100, y: 0 }, to = { x: 100, y: 0 };
  const line = Array.from({ length: 9 }, (_, i) => ({ x: -80 + i * 20, y: 0 }));
  assert.equal(covered(from, to, nests, line), true);
  assert.equal(covered(from, to, nests, line.filter((t) => Math.abs(t.x) > 20)), false);
  assert.equal(covered(from, to, nests, []), false);
  for (const ammo of [20, 0]) {
    const w = world({ nests, from });
    await w.board.turretLooks('kit', line.map((t) => ({ ...t, ammo, tick: 1 })));
    await w.sees();
    const r = await w.p.walkTo(to);
    assert.equal(w.legs.length === 1 && r.note === undefined, ammo > 0, `ammo ${ammo}: ${w.legs.length} legs, ${r.note}`);
    w.end();
  }
});

test('a target in reach of a nest: refused with a place out of reach, the same on a repeat and under an order that names it', async () => {
  const inside = { x: -330, y: 45 };
  const w = world({ nests: REAL });
  await w.sees();
  const first = await walkTo.run(w.p as Hands, { ...inside }) as any;
  assert.equal(first.ok, false);
  const said = first.reason.match(/^not walked there, it lies in reach of a nest: a spawner at -3\d\d, \d+ is \d+ tiles from -330, 45\. Calling again or an order does not change that\. Next step: walk_to (-?\d+), (-?\d+), which is out of its reach; to have the nest gone, call clear_nest with x -3\d\d/);
  assert.ok(said, first.reason);
  assert.equal(nestNear({ x: Number(said[1]), y: Number(said[2]) }, REAL), undefined, 'the place named is out of every reach');
  assert.equal((await walkTo.run(w.p as Hands, { ...inside }) as any).reason, first.reason);
  assert.equal(w.legs.length, 0);
  assert.equal((await walkTo.run(w.p as Hands, { ...FROM }) as any).warning, undefined, 'the way out is not asked about');
  w.end();
  const o = world({ nests: REAL });
  assert.equal((await o.board.postHuman('human:lead', 'mira', ['NOW mira: walk to -330,45 and look at the drill there.'])).ok, true);
  await o.sees();
  const sent = await walkTo.run(o.p as Hands, { ...inside }) as any;
  assert.equal(sent.ok, false, 'an order does not open it');
  assert.equal(o.legs.length, 0);
  o.end();
});

test('no way round to a place out of every reach: refused with the nest and what to do; the same call again goes, and an order opens it', async () => {
  const ring = Array.from({ length: 36 }, (_, i): Nest => ({ x: 130 * Math.cos(i * Math.PI / 18), y: 130 * Math.sin(i * Math.PI / 18), worm: false })), to = { x: 400, y: 0 };
  const w = world({ nests: ring, from: { x: 0, y: 0 } });
  await w.sees();
  const r = await walkTo.run(w.p as Hands, { ...to }) as any;
  assert.equal(r.ok, false);
  assert.match(r.reason, /^no way round the nest at \d+,-?\d+ was found, and the walk does not pass it: .*clear_nest.*call walk_to for that place again$/);
  assert.equal(w.legs.length, 0);
  const again = await walkTo.run(w.p as Hands, { ...to }) as any;
  assert.equal(again.ok, true, again.reason);
  assert.ok(w.legs.length > 0);
  w.end();
  const o = world({ nests: ring, from: { x: 0, y: 0 } });
  assert.equal((await o.board.postHuman('human:lead', 'mira', ['NOW mira: walk to 400,0 and look there.'])).ok, true);
  await o.sees();
  const sent = await walkTo.run(o.p as Hands, { ...to }) as any;
  assert.equal(sent.ok, true, sent.reason);
  o.end();
});

/** Nests in a line across the way from 0,0 to 200,0, this far apart. */
const line = (apart: number): Nest[] => Array.from({ length: 41 }, (_, i) => ({ x: 100, y: (i - 20) * apart, worm: false }));
test('a client without an agent and no way 60 tiles off goes between the nests 45 tiles off, else 25, straight only when they stand closer, and says how near', async () => {
  const from = { x: 0, y: 0 }, to = { x: 200, y: 0 };
  for (const [apart, keeps] of [[105, 45], [70, 25], [30, 0]] as const) {
    const nests = line(apart), w = world({ nests, from });
    await w.sees();
    useKnown(w.p.bridge, undefined as never);
    const r = await w.p.walkTo(to) as any;
    assert.equal(r.ok, true, r.reason);
    const off = least(from, w.legs, nests);
    assert.ok(off >= keeps - 0.5, `${apart} apart: ${off}`); // the planner's corners are cut to half a tile
    if (keeps) {
      const said = r.note.match(/^the way passes a nest at 100,-?\d+ \((\d+) tiles off\): no way farther off was found$/);
      assert.ok(said, r.note);
      assert.ok(Math.abs(Number(said[1]) - off) <= 1, `said ${said[1]}, passed at ${off}`);
    } else {
      assert.deepEqual(w.legs, [to]);
      assert.match(r.note, /^the way passes a nest at 100,-?\d+$/);
    }
    w.end();
  }
});

test('once clear_nest refuses every nest, no refusal of a walk advises it', async () => {
  const to = { x: 200, y: 0 }, inside = { x: 70, y: 0 };
  for (const [kind, advised] of [['small-biter', true], ['medium-spitter', false]] as const) {
    const w = world({ nests: line(105), from: { x: 0, y: 0 } });
    new TeamNests(w.dir).addKinds({ [kind]: 900 }, 900);
    await w.sees();
    for (const [target, says] of [[to, /^no way round the nest .*call walk_to for that place again$/], [inside, /^not walked there, it lies in reach of a nest: .*Calling again or an order does not change that/]] as const) {
      const r = await walkTo.run(w.p as Hands, { ...target }) as any;
      assert.match(r.reason, says);
      assert.equal(/clear/.test(r.reason), advised, `${kind}: ${r.reason}`);
    }
    w.end();
  }
});

test('walk_to out of time says that the same call goes on from there, when it came at least 5 tiles nearer', async (t) => {
  const from = { x: 0, y: 0 }, to = { x: 200, y: 0 };
  for (const [x, reason, goesOn] of [[120, 'timeout', true], [5, 'timeout', true], [4.9, 'timeout', false], [120, 'stuck', false]] as const) {
    const w = world({ from });
    w.p.steer = async () => ({ ok: false, reason, position: { x, y: 0 }, distance: 200 - x });
    const r = await walkTo.run(w.p as Hands, { ...to }) as any;
    assert.equal(r.reason, goesOn ? `${reason}; the same call goes on from here` : reason);
    w.end();
  }
  const w = world({ nests: [{ x: 100, y: 0, worm: false }], from });
  await w.sees();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const steer = w.p.steer;
  w.p.steer = async (p: P) => { if (w.legs.length === 4) t.mock.timers.tick(120_000); return steer(p); }; // the time runs out on the way round
  assert.match((await walkTo.run(w.p as Hands, { ...to }) as any).reason, /^timeout; went round the nest at 100,0 to keep clear; the same call goes on from here$/);
  w.end();
});

test('a way point that cannot be reached (the cliffs at -354, 59) does not end in the straight walk past the nest', async () => {
  const w = world({ nests: REAL });
  await w.sees();
  const asked: P[] = [];
  w.p.steer = async (to: P) => { asked.push(to); return { ok: false, reason: 'enclosed at -354.5,58.9 by cliff', position: FROM, distance: 1 }; };
  w.p.walkRound = async () => ({ ok: false, reason: 'no way', position: FROM, distance: 1 });
  const r = await w.p.walkTo(TO);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^no way round the nest at/);
  assert.ok(asked.every((p) => dist(p, TO) > 1), 'never told to go straight to the target');
  w.end();
});

test('where one of the team was killed counts for an hour and fades, is kept in the file, and nothing of ours or without biters counts', async () => {
  assert.deepEqual([0, DEATH_FULL_MS, (DEATH_FULL_MS + DEATH_MS) / 2, DEATH_MS - 1, DEATH_MS].map((t) => Math.round(deathTiles(t))), [DEATH_TILES, DEATH_TILES, Math.round(DEATH_TILES * 0.75), DEATH_TILES / 2, 0]);
  // 23:16:38, 59 minutes after the first death: the way kept from the nests now also leaves that place 15 tiles aside
  const tiles = deathTiles(59 * 60_000), r = planRoute(FROM, TO, [...REAL, { ...DEATHS[0]!, tiles, died: 'mira was killed' }], 0);
  assert.ok(r.kind === 'round' && tiles > 15 && least(FROM, r.points, [DEATHS[0]!]) >= tiles - 1 && least(FROM, r.points, spawners(REAL)) >= SPAWNER_TILES - 1);
  const book = (o: Partial<LossBook> = {}): LossBook => ({ now: 0, list: [], hot: [], removals: [], turrets: [], assault: [], anchors: [], absent: () => false, ...o });
  const died = (enemies: Record<string, number>, tick = 1000) => { const m = new Memory(); m.remember(DEATH_KIND, 'me', { tick, at: DEATHS[0]!, enemies, cause: '', corpse: null }, { tick, wall: 0 }); return m; };
  const note = (m: Memory, b: LossBook, tick = 1000) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deaths-')), n = new TeamNests(dir); assert.equal(n.news(m), true); n.add(m, tick, { agent: 'mira', book: b }); assert.equal(n.news(m), false); const out = new TeamNests(dir).deaths(); fs.rmSync(dir, { recursive: true, force: true }); return out; };
  const d = note(died({ 'medium-spitter': 12 }), book())[0]!;
  assert.deepEqual([d.x, d.y, Math.round(d.tiles!)], [-348.3, 48.9, DEATH_TILES]);
  assert.match(d.died!, /^mira was killed by biters 0 min ago$/);
  assert.equal(note(died({ 'medium-spitter': 12 }), book(), 1000 + 61 * 3600).length, 0, 'an hour later');
  assert.equal(note(died({}), book()).length, 0, 'cause unknown');
  assert.equal(note(died({ 'small-biter': 1 }), book({ turrets: [{ x: -340, y: 49, ammo: 5, tick: 1, at: 0 }] as never })).length, 0, 'under a loaded turret');
  assert.equal(note(died({ 'small-biter': 1 }), book({ works: [{ name: 'electric-mining-drill', x: -340, y: 49 }] })).length, 0, 'beside a machine of ours');
});

test('with no nest known the way still goes round the place of the death, and past it when there is nothing else', async () => {
  const w = world();
  const place = { x: -345, y: 40 }, mate = new Memory();
  mate.remember(DEATH_KIND, 'me', { tick: 1000, at: place, enemies: { 'medium-spitter': 8 }, cause: '', corpse: null }, { tick: 1000, wall: 0 });
  await w.board.losses('kit', (book) => new TeamNests(w.dir).add(mate, 1000, { agent: 'kit', book }));
  const r = await w.p.walkTo(TO);
  assert.equal(r.ok, true);
  assert.match(r.note, /^went round the place at -345,40 where kit was killed by biters 0 min ago to keep clear$/);
  assert.ok(least(FROM, w.legs, [place]) >= DEATH_TILES - 1);
  w.end();
});

test('a nest a drive has just seen is on the team\'s list at once, also where one was seen to be gone; the walks of a teammate know it', async () => {
  const w = world({ nests: [{ x: 10, y: 10, worm: true, name: 'big-worm-turret' }] }), key = path.join(w.dir, 'nests.json');
  const s = JSON.parse(fs.readFileSync(key, 'utf8'));
  fs.writeFileSync(key, JSON.stringify({ ...s, gone: ['445,-235', '1,1'] }));
  await w.known.saw!([{ x: 445, y: -235, worm: false }, { x: 10, y: 10, worm: true }], 1200);
  const now = JSON.parse(fs.readFileSync(key, 'utf8'));
  assert.deepEqual(now.nests, [{ x: 10, y: 10, worm: true, name: 'big-worm-turret', last: 0 }, { x: 445, y: -235, worm: false, last: 0, back: 1200 }]);
  assert.deepEqual(now.gone, ['1,1']);
  const other = new Memory(), bridge = {};
  useNests(other, new Board(w.dir), 'kit');
  useWalkNests(bridge, other);
  assert.ok((await knownTo(bridge)!.dangers()).some((n) => n.x === 445 && n.y === -235));
  w.end();
});

test('turrets seen empty or gone are no loaded turrets any more, here and on the board, until somebody loads them after that look', async () => {
  const w = world(), look = (tick: number, turrets: { x: number; y: number; loaded?: boolean }[], half: P | undefined = { x: 20, y: 11 }) => w.known.turretsSeen!({ tick, position: { x: 0, y: 0 }, turrets, ...(half ? { half } : {}) });
  const xs = async () => (await w.known.turrets()).map((t) => t.x).sort((a, b) => a - b), mate = (x: number, ammo: number, tick: number, filled = false) => w.board.turretLooks('teo', [{ x, y: 0, ammo, tick, ...(filled ? { filled } : {}) }]);
  for (const x of [2, 4, 6, 19, 19.5, 40]) await mate(x, 10, 100);
  await w.known.turretsSeen!({ tick: 200, position: { x: 0, y: 0 }, turrets: [] }); // the map is open
  assert.deepEqual(await xs(), [2, 4, 6, 19, 19.5, 40]);
  await look(200, [{ x: 2, y: 0, loaded: false }, { x: 4, y: 0, loaded: true }, { x: 8, y: 0, loaded: false }]);
  assert.deepEqual(await xs(), [4, 19.5, 40], '2 is empty, 6 and 19 are gone; at the edge and off the screen nothing is known');
  const notes = await w.board.losses('teo', (b: LossBook) => b.turrets.map((t) => [t.x, t.ammo, !!t.dead]));
  assert.deepEqual(notes.filter(([x]) => [2, 6, 8].includes(x as number)), [[2, 0, false], [6, 0, true]], 'the whole team sees it; one nobody had noted is not added');
  await mate(2, 10, 150);
  assert.deepEqual(await xs(), [4, 19.5, 40], 'a look from before');
  await mate(2, 10, 201, true); await mate(6, 10, 201, true);
  assert.deepEqual(await xs(), [2, 4, 6, 19.5, 40], 'loaded since');
  await look(200, [{ x: 4, y: 0, loaded: true }]);
  assert.deepEqual(await xs(), [2, 4, 6, 19.5, 40], 'an older look does not undo it');
  w.end();
});

test('a look that lists 24 turrets says nothing of one that is not in it; a turret loaded after the look stays loaded', async () => {
  const w = world(), xs = async () => (await w.known.turrets()).map((t) => t.x).sort((a, b) => a - b);
  const listed = (n: number) => Array.from({ length: n }, (_, i) => ({ x: -10 + (i % 12), y: 5 + Math.floor(i / 12), loaded: true })), look = (tick: number, turrets: { x: number; y: number; loaded?: boolean }[]) => w.known.turretsSeen!({ tick, position: { x: 0, y: 0 }, half: { x: 20, y: 11 }, turrets });
  await w.board.turretLooks('teo', [{ x: 2, y: 0, ammo: 10, tick: 100 }, { x: 4, y: 0, ammo: 10, tick: 300 }]);
  await look(200, listed(24));
  assert.deepEqual(await xs(), [2, 4], 'the list is full');
  await look(200, listed(23));
  assert.deepEqual(await xs(), [4], 'with 23 listed the one at 2 is gone; the one at 4 was loaded after the look');
  await look(299, [{ x: 4, y: 0, loaded: false }]);
  assert.deepEqual(await xs(), [4], 'empty in a look from before it was loaded');
  await look(300, [{ x: 4, y: 0, loaded: false }]);
  assert.deepEqual(await xs(), []);
  w.end();
});

test('the note on the board is not corrected (it fails): the agent itself still does not take the turret for loaded', async () => {
  const w = world();
  await w.board.turretLooks('teo', [{ x: 2, y: 0, ammo: 10, tick: 100 }]);
  const real = w.board.turretLooks.bind(w.board);
  w.board.turretLooks = async () => { throw new Error('locked'); };
  await assert.rejects(w.known.turretsSeen!({ tick: 200, position: { x: 0, y: 0 }, half: { x: 20, y: 11 }, turrets: [{ x: 2, y: 0, loaded: false }] }), /locked/);
  assert.deepEqual(await w.known.turrets(), []);
  w.board.turretLooks = real;
  await w.board.turretLooks('teo', [{ x: 2, y: 0, ammo: 10, tick: 200 }]);
  assert.deepEqual(await w.known.turrets(), [], 'a note of the same tick');
  w.end();
});

/** The map over a remembered spawner at the place asked for; listed: the sense still has it (it stands, or its chunk is fogged). */
function looked(listed: boolean) {
  const nest = { x: 25, y: 0, worm: false }, w = world({ nests: [nest], own: [nest], from: { x: -200, y: 0 } });
  let maps = 0;
  w.p.looks.map = async (rect: unknown) => { maps++; return { ok: true, value: { rect } }; };
  w.p.looks.combat = async () => ({ tick: 1000, position: { x: -200, y: 0 }, health: 250, maxHealth: 250, gun: null, enemies: [], turrets: [], alerts: [] });
  w.p.closeMap = async () => ({ ok: true });
  return { ...w, nest, maps: () => maps, stands: async () => { if (listed) await w.sees(); } };
}

test('a look to a nest the map no longer shows goes; it leaves the memory and the team list for good', async () => {
  const w = looked(false);
  const tool = walkingFirst({ name: 'look_at', description: '', input_schema: {} as never, run: async (h: any, i: any) => (dist((await h.self()).position, i) < 5 ? { ok: true } : { ok: false, reason: 'out of reach' }) } as unknown as Tool, 'out of reach', 500, true);
  const r = await tool.run(w.p as Hands, { x: 25, y: 0 }) as any;
  assert.equal(r.ok, true, r.reason);
  assert.equal(w.maps(), 1);
  const team = new TeamNests(w.dir);
  assert.deepEqual(team.list(), []);
  assert.deepEqual((await w.known.dangers()), []);
  const mate = new Memory();
  mate.remember('threats', 'me', { lines: [], radius: 320, nests: [w.nest] }, { tick: 50, wall: 0 });
  team.add(mate, 2000);
  assert.deepEqual(team.list(), [], 'a teammate does not bring it back');
  w.end();
});

test('a look to a nest that stands, or lies under fog, is still refused and nothing is forgotten', async () => {
  const w = looked(true);
  await w.stands();
  const tool = walkingFirst({ name: 'look_at', description: '', input_schema: {} as never, run: async () => ({ ok: false, reason: 'out of reach' }) } as unknown as Tool, 'out of reach', 500, true);
  const r = await tool.run(w.p as Hands, { x: 25, y: 0 }) as any;
  assert.ok(!r.ok && /not walked there: a spawner/.test(r.reason), r.reason);
  assert.equal(w.maps(), 1);
  assert.equal(new TeamNests(w.dir).list().length, 1);
  w.end();
});

const seenAt = (nest: Nest, tick: number) => { const m = new Memory(); m.remember('threats', 'me', { lines: [], radius: 320, nests: [{ ...nest, last: tick }] }, { tick, wall: 0 }); return m; };

test('a nest rebuilt where one was seen to be gone is known again, to the own list and the team; an older look that comes late is not', () => {
  const nest: Nest = { x: 25, y: 0, worm: false }, worm = { x: 90, y: 0, name: 'small-worm-turret' };
  const w = world(), team = new TeamNests(w.dir);
  team.add(seenAt(nest, 500), 600);
  team.drop([nest, worm], 1000);
  // old sightings, late: by the tick of the look, not by when it arrives
  team.add(seenAt(nest, 900), 2000);
  team.saw([nest], 1000);
  assert.deepEqual(team.list(), []);
  const old = seenAt(nest, 900), late = seenAt(worm as Nest, 1001);
  useNests(old, w.board, 'kit');
  assert.deepEqual(knownNests(old, [{ ...worm, tick: 1000 }]), []);
  useNests(late, w.board, 'kit');
  assert.equal(knownNests(late).length, 1);
  // rebuilt and looked at: own first, before anything is put into the team's file
  const own = seenAt(nest, 1500);
  useNests(own, w.board, 'kit');
  assert.equal(knownNests(own).length, 1, 'own sighting');
  assert.equal(knownNests(own, [{ ...worm, tick: 1500 }]).length, 2, 'and a worm on screen');
  team.add(own, 2000);
  assert.deepEqual(team.list(), [nest]);
  team.drop([nest], 1200); // a map read from before that sighting, late
  assert.deepEqual(team.list(), [nest]);
  team.drop([nest], 1600);
  team.saw([nest], 1700);
  assert.deepEqual(team.list(), [nest]);
  w.end();
});

test('a map look at a rebuilt nest, a screen sighting and the client that saw it gone itself', async () => {
  const nest: Nest = { x: 25, y: 0, worm: false }, w = world(), team = new TeamNests(w.dir);
  team.drop([nest], 1000);
  const screen = new Memory();
  screen.remember(FOES_KIND, 'fight', { entities: [{ name: 'biter-spawner', position: { x: 25, y: 0 } }] }, { tick: 1500, wall: 0 });
  team.add(screen, 1600);
  assert.equal(team.list().length, 1);
  forgetNests(w.p.bridge, () => true);
  noteWorms(w.p.bridge, []);
  await w.known.dangers();
  assert.equal(standing(w.p.bridge, [nest]).length, 1);
  w.end();
});

test('a map read that shows a rebuilt nest puts it back on the team list; a fogged one is not a sighting', async () => {
  const nest: Nest = { x: 25, y: 0, worm: false }, fog: Nest = { x: 40, y: 0, worm: false }, w = world(), team = new TeamNests(w.dir);
  team.drop([nest, fog], 1000);
  const bridge = { raw: async () => ({ ok: true, result: JSON.stringify({ tick: 1500, nests: [nest, { ...fog, fogged: true }] }) }) } as never;
  useWalkNests(bridge, w.memory);
  await readThreats(bridge, 'mira', { left_top: { x: 0, y: -20 }, right_bottom: { x: 60, y: 20 } }, [fog]);
  assert.deepEqual(team.list(), [nest]);
  assert.deepEqual(knownNests(w.memory), [nest]);
  w.end();
});

test('repeated refused walks: the same nest is looked at again only after 5 game minutes, 12 times in a game hour', async () => {
  const w = looked(true);
  await w.stands();
  const tool = walkingFirst({ name: 'look_at', description: '', input_schema: {} as never, run: async () => ({ ok: false, reason: 'out of reach' }) } as unknown as Tool, 'out of reach', 500, true);
  const call = () => tool.run(w.p as Hands, { x: 25, y: 0 });
  w.tickTo(1000);
  await call();
  w.tickTo(1000 + LOOK_AGAIN_TICKS - 1);
  await call();
  assert.equal(w.maps(), 1);
  w.tickTo(1000 + LOOK_AGAIN_TICKS);
  await call();
  assert.equal(w.maps(), 2);
  for (let t = 1000 + LOOK_AGAIN_TICKS + 600; t < 1000 + 216_000; t += 600) { w.tickTo(t); await call(); }
  assert.equal(w.maps(), 12);
  w.end();
});

test('the deaths on gleba: refused and refused again; after a death there the answer says so, elsewhere and after an hour it does not', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000_000 });
  const nest = { x: -280, y: 73, worm: false }, to = { x: -288, y: 38 };
  const fresh = () => { const w = world({ nests: [nest], from: { x: -200, y: 0 } }); w.memory.moveTo('gleba'); w.memory.remember('threats', 'me', { lines: [], radius: 320, nests: [nest] }, { tick: 50, wall: 0 }); return w; };
  const die = (w: ReturnType<typeof world>, surface: string, ago: number) => w.memory.remember(DEATH_KIND, 'past', [{ x: -307, y: 57, surface, at: Date.now() - ago }], { tick: 900, wall: 0 });
  const go = async (w: ReturnType<typeof world>) => await walkTo.run(w.p as Hands, { ...to }) as any;

  const w = fresh();
  assert.match((await go(w)).reason, /Calling again or an order does not change that/);
  assert.equal((await go(w)).ok, false, 'no death: the second call stays refused');
  w.end();

  const d = fresh();
  await go(d);
  die(d, 'gleba', 5 * 60_000);
  const r = await go(d);
  assert.equal(r.ok, false);
  assert.match(r.reason, /you died once near there, last 5 min ago, so calling again does not pass: place gun or laser turrets/);
  assert.equal((await go(d)).ok, false);
  assert.equal(await allowed(d.memory, to), undefined, 'the walk itself does not take it either');
  d.end();

  for (const [surface, ago] of [['nauvis', 5 * 60_000], ['gleba', 60 * 60_000]] as const) {
    const o = fresh();
    die(o, surface, ago);
    await go(o);
    assert.doesNotMatch((await go(o)).reason, /you died/, surface);
    o.end();
  }
});

const AT_NEST = { x: -280, y: 73, worm: false }, BODY = { x: -288, y: 38 };
/** kit on gleba, who knows the nest and died beside it `ago` ms before now. */
async function diedByNest(ago = 5 * 60_000) {
  const w = world({ nests: [AT_NEST], from: { x: -200, y: 0 } });
  w.memory.moveTo('gleba');
  w.memory.remember('threats', 'me', { lines: [], radius: 320, nests: [AT_NEST] }, { tick: 50, wall: 0 });
  w.memory.remember(DEATH_KIND, 'past', [{ x: -307, y: 57, surface: 'gleba', at: Date.now() - ago }], { tick: 900, wall: 0 });
  return w;
}

test('after a death by the nest take_from on the body does not walk there, also when called again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000_000 });
  const w = await diedByNest();
  const tool = walkingFirst({ name: 'take_from', description: '', input_schema: {} as never, run: async () => ({ ok: false, reason: 'out of reach' }) } as unknown as Tool, 'out of reach');
  for (let i = 0; i < 2; i++) {
    const r = await tool.run(w.p as Hands, { name: 'character-corpse', ...BODY }) as any;
    assert.match(r.reason, /^not walked to the body at -288, 38, it lies in reach of a nest: .*You died near there lately: it takes 4 loaded turrets within 30 tiles\.$/);
  }
  assert.equal(w.legs.length, 0);
  w.end();
});

const outOfReach = { name: 'take_from', description: '', input_schema: {} as never, run: async () => ({ ok: false, reason: 'out of reach' }) } as unknown as Tool;

test('a body inside a nest\'s reach is not walked to by take_from: the refusal says what it holds and what to do', async () => {
  const w = world({ nests: [AT_NEST], from: { x: -200, y: 0 } });
  w.memory.remember('threats', 'me', { lines: [], radius: 320, nests: [AT_NEST] }, { tick: 50, wall: 0 });
  rememberBody(w.memory, { ...BODY, surface: w.memory.surface, items: { 'laser-turret': 7 }, tick: 900 });
  const r = await walkingFirst(outOfReach, 'out of reach').run(w.p as Hands, { name: 'character-corpse', ...BODY }) as any;
  assert.equal(r.reason, 'not walked to the body at -288, 38, it lies in reach of a nest: a spawner at -280, 73 is 36 tiles from -288, 38. The body does not vanish (bodies never vanish in this game), it holds 7 laser-turret: '
    + 'it waits until loaded turrets of ours cover the place or the nest is gone. Calling again or an order does not change that. Next step: go on with your task without it; it stays in your memory of bodies.');
  w.p.looks.changed = () => {};
  const m = await mine.run(w.p as Hands, { name: 'character-corpse', ...BODY }) as any;
  assert.equal(m.reason, r.reason, 'mine walks by itself: the same guard');
  assert.equal(w.legs.length, 0);
  w.end();
});

test('a mate\'s body that is not stored: the refusal does not say it is in your memory', async () => {
  const w = world({ nests: [AT_NEST], from: { x: -200, y: 0 } });
  w.memory.remember('threats', 'me', { lines: [], radius: 320, nests: [AT_NEST] }, { tick: 50, wall: 0 });
  const r = await walkingFirst(outOfReach, 'out of reach').run(w.p as Hands, { name: 'character-corpse', ...BODY }) as any;
  assert.match(r.reason, /go on with your task without it\.$/);
  assert.doesNotMatch(r.reason, /memory of bodies/);
  w.end();
});

test('look_at without a name does not walk to a stored body inside a nest\'s reach', async () => {
  const w = world({ nests: [AT_NEST], from: { x: -200, y: 0 } });
  w.memory.remember('threats', 'me', { lines: [], radius: 320, nests: [AT_NEST] }, { tick: 50, wall: 0 });
  rememberBody(w.memory, { ...BODY, surface: w.memory.surface, items: { 'laser-turret': 7 }, tick: 900 });
  const r = await walkingFirst(outOfReach, 'out of reach', 500, true).run(w.p as Hands, { ...BODY }) as any;
  assert.match(r.reason, /^not walked to the body at -288, 38/);
  assert.equal(w.legs.length, 0);
  w.end();
});

test('a loaded turret of ours over the body opens the walk to it', async () => {
  const w = world({ nests: [AT_NEST], from: { x: -200, y: 0 } });
  w.memory.remember('threats', 'me', { lines: [], radius: 320, nests: [AT_NEST] }, { tick: 50, wall: 0 });
  await w.board.turretLooks('mira', [{ x: BODY.x, y: BODY.y - 10, ammo: 10, tick: 1 }]);
  await walkingFirst(outOfReach, 'out of reach').run(w.p as Hands, { name: 'character-corpse', ...BODY });
  assert.ok(w.legs.length > 0);
  w.end();
});

test('after a death there: 3 loaded turrets within 30 tiles leave it refused, 4 open it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000_000 });
  for (const [n, ok] of [[3, false], [4, true]] as const) {
    const w = await diedByNest();
    const board = new Board(w.dir, { surface: 'gleba' } as never);
    useNests(w.memory, board, 'mira');
    await board.turretLooks('mira', Array.from({ length: n }, (_, i) => ({ x: BODY.x - 6 + i * 4, y: BODY.y - 20, ammo: 10, tick: 1 })));
    const r = await walkTo.run(w.p as Hands, { ...BODY }) as any;
    assert.equal(r.ok, ok, `${n} turrets: ${r.reason}`);
    w.end();
  }
});

test('loaded turrets over a place open it, an order does not', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000_000 });
  const w = await diedByNest(60 * 60_000);
  const board = new Board(w.dir, { surface: 'gleba' } as never);
  useNests(w.memory, board, 'mira');
  assert.equal((await board.postHuman('human:lead', 'mira', ['NOW mira: fetch your bag at -288,38.'])).ok, true);
  assert.equal(await allowed(w.memory, BODY), undefined);
  await board.turretLooks('mira', [{ x: BODY.x, y: BODY.y - 10, ammo: 10, tick: 1 }]);
  assert.equal(await allowed(w.memory, BODY), 'loaded turrets of ours cover it');
  w.end();
});

test('no way round: out of every reach the second call goes; in reach it stays refused, after a death it says what works', async () => {
  const ring = Array.from({ length: 36 }, (_, i): Nest => ({ x: 130 * Math.cos(i * Math.PI / 18), y: 130 * Math.sin(i * Math.PI / 18), worm: false }));
  for (const [to, barred] of [[{ x: 400, y: 0 }, false], [{ x: 150, y: 0 }, true]] as const) {
    const w = world({ nests: ring, from: { x: 0, y: 0 }, armed: true });
    await w.sees();
    w.memory.remember(DEATH_KIND, 'past', [{ x: to.x, y: 30, surface: 'nauvis', at: Date.now() - 60_000 }], { tick: 900, wall: 0 });
    const go = async () => await walkTo.run(w.p as Hands, { ...to }) as any;
    const first = await go(), second = await go();
    assert.equal(first.ok, false);
    assert.equal(second.ok, !barred, second.reason);
    if (barred) assert.match(second.reason, /so calling again does not pass: place gun or laser turrets.*ask for a new set on the board/);
    w.end();
  }
});

test('one that cannot fight is not walked where no way keeps clear, however often it asks', async () => {
  const ring = Array.from({ length: 36 }, (_, i): Nest => ({ x: 130 * Math.cos(i * Math.PI / 18), y: 130 * Math.sin(i * Math.PI / 18), worm: false }));
  const w = world({ nests: ring, from: { x: 0, y: 0 } });
  await w.sees();
  w.memory.remember(DEATH_KIND, 'past', [{ x: 400, y: 30, surface: 'nauvis', at: Date.now() - 60_000 }], { tick: 900, wall: 0 });
  for (let i = 0; i < 2; i++) {
    const r = await walkTo.run(w.p as Hands, { x: 400, y: 0 }) as any;
    assert.equal(r.ok, false);
    assert.match(r.reason, /you cannot fight and no way keeps clear.*the nest at .*look_threats.*walk_to.*gear_up/);
  }
  assert.equal(w.legs.length, 0);
  w.end();
});

test('a worm only the client remembers: the second call stays refused, with or without a death', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000_000 });
  for (const died of [false, true]) {
    const w = world({ from: { x: -200, y: 0 } });
    noteWorms(w.p.bridge, [{ x: -280, y: 73, name: 'medium-worm-turret' }]);
    if (died) w.memory.remember(DEATH_KIND, 'past', [{ x: -307, y: 57, surface: 'nauvis', at: Date.now() - 5 * 60_000 }], { tick: 900, wall: 0 });
    const go = async () => await walkTo.run(w.p as Hands, { ...BODY }) as any;
    assert.equal((await go()).ok, false, 'the first call is refused either way');
    const r = await go();
    assert.equal(r.ok, false, r.reason);
    if (died) assert.match(r.reason, /you died once near there.*so calling again does not pass/);
    w.end();
  }
});

test('every walk of the egg-raft creep plan passes the walking guard, with and without a late death', async () => {
  const raft: Nest = { x: 0, y: 0, worm: false, name: 'gleba-spawner-small' }, carried = { inventory: [{ name: 'gun-turret', count: 68 }] };
  /** The plan's steps: a line outside the nest's reach, then 14 tiles closer, the rear line mined once the next stands. */
  const creep = async (line: number, died: boolean) => {
    const w = world({ nests: [raft], from: { x: -(SPAWNER_TILES + 2), y: 0 } });
    if (died) w.memory.remember(DEATH_KIND, 'past', [{ x: -50, y: 20, surface: w.memory.surface, at: Date.now() }], { tick: 1, wall: Date.now() });
    await w.sees();
    const put = (x: number, ammo: number, tick: number) => w.board.turretLooks('mira', Array.from({ length: line }, (_, i) => ({ x, y: 2 * i - line + 1, ammo, tick, ...(ammo ? {} : { dead: true }) })));
    let x = -(SPAWNER_TILES + 1), tick = 10;
    await put(x, 20, tick);
    const refused: string[] = [];
    while (-x > 18) {
      const to = x + 14;
      const r = await walkTo.run(w.p as Hands, { x: to, y: 0 }) as any;
      if (!r.ok) refused.push(r.reason);
      await put(to, 20, ++tick);
      await put(x, 0, ++tick);
      x = to;
    }
    w.end();
    return refused;
  };
  const plan = (held?: { turrets: number; tiles: number }) => raftPlan([raft], FROM, carried, held)!;
  assert.deepEqual(plan().need, { turrets: 4, magazines: 80, magazines_at_least: 40 });
  assert.deepEqual(await creep(plan().need.turrets / 2, false), []);
  const strict = plan({ turrets: HELD_TURRETS, tiles: HELD_TILES });
  assert.deepEqual(strict.need, { turrets: 8, magazines: 160, magazines_at_least: 80 });
  assert.match(strict.plan[1]!, /place the next line of 4\.$/);
  assert.deepEqual(await creep(strict.need.turrets / 2, true), []);
  assert.match((await creep(2, true))[0]!, /you died once near there/, 'the pair sequence is refused after a death');
});

test('a long walk whose line keeps off but whose keys would not is walked along the line, under noted turrets too', async () => {
  // Diagonal first: from 0,0 to 160,260 the keys pass 100,100, some 57 tiles from the nest; the line stays over 70 off.
  const nest: Nest = { x: 155, y: 115, worm: false }, from = { x: 0, y: 0 }, to = { x: 160, y: 260 };
  assert.equal(planRoute(from, to, [nest], 0).kind, 'straight');
  assert.ok(followed(from, to, [nest]));
  const w = world({ nests: [nest], from });
  await w.sees();
  w.known.turrets = async () => [{ x: -500, y: -500 }];
  const r = await w.p.walkTo(to) as any;
  assert.equal(r.ok, true, r.reason);
  assert.match(r.note, /^kept to the straight line to keep clear of the nest at 155,115$/);
  let a = from;
  for (const b of w.legs) { assert.ok(dist(a, b) <= LEG_TILES + 0.01); assert.equal(followed(a, b, [nest]), undefined); a = b as typeof a; }
  assert.deepEqual(w.legs.at(-1), to);
  w.end();
});

test('a long walk whose keys keep off too is one walk', async () => {
  const w = world({ nests: [{ x: 250, y: 60, worm: false }], from: { x: 0, y: 0 } });
  await w.sees();
  await w.p.walkTo({ x: 160, y: 260 });
  assert.equal(w.legs.length, 1);
  w.end();
});

/** The real steer over fake hands: the keys held move the character half a tile per look. `path`: every place it stood. */
function onKeys(o: Parameters<typeof world>[0]) {
  const w = world(o), held = new Set<string>(), path: P[] = [];
  let at = o!.from!, presses = 0;
  delete w.p.steer;
  const down = (k: string) => [...held].some((h) => h.toLowerCase() === k);
  w.p.view = async () => {
    const x = +down('d') - +down('a'), y = +down('s') - +down('w'), n = Math.hypot(x, y);
    if (n) at = { x: at.x + (x * 0.5) / n, y: at.y + (y * 0.5) / n };
    path.push(at);
    return { position: at, render_mode: 'game' };
  };
  w.p.self = async () => ({ position: at, tick: 1000 });
  const stops: P[] = [], real = w.p.steer ?? (Player.prototype as any).steer;
  w.p.steer = async (...a: unknown[]) => { stops.push(a[0] as P); return real.apply(w.p, a); };
  w.p.seq = w.p.letGo = async (steps: { op: string; key: string; down: boolean }[]) => {
    for (const s of steps) if (s.op === 'key') { if (s.down) { held.add(s.key); presses++; } else held.delete(s.key); }
  };
  return { ...w, path, held, stops, at: () => at, setAt: (p: P) => { at = p; path[path.length - 1] = p; }, presses: () => presses };
}
const nearest = (path: P[], n: P) => Math.min(...path.map((p) => dist(p, n)));
const offLine = (path: P[], a: P, b: P) => Math.max(...path.map((p) => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / dist(a, b)));

test('real keys: a line 61 tiles from a nest is walked out of its reach, long and short', async () => {
  // The nest lies on the side the keys stray to: off the middle of the line by 61 tiles (long), and by 62 (short).
  for (const [to, off] of [[{ x: 160, y: 260 }, 61], [{ x: 30, y: 50 }, 62]] as const) {
    const from = { x: 0, y: 0 }, d = dist(from, to);
    const nest: Nest = { x: to.x / 2 + (to.y / d) * off, y: to.y / 2 - (to.x / d) * off, worm: false };
    const w = onKeys({ nests: [nest], from });
    await w.sees();
    const r = await w.p.walkTo(to) as any;
    assert.equal(r.ok, true, r.reason);
    assert.ok(nearest(w.path, nest) >= SPAWNER_TILES, `${d} tiles: walked ${nearest(w.path, nest)} from the nest`);
    assert.equal(w.held.size, 0);
    w.end();
  }
});

test('real keys: a way under our turrets is walked along its line, not where the keys would go', async () => {
  const from = { x: 0, y: 0 }, to = { x: 160, y: 260 }, d = dist(from, to);
  const nest: Nest = { x: 80 + (260 / d) * 40, y: 130 - (160 / d) * 40, worm: false };
  const line = Array.from({ length: 20 }, (_, i) => ({ x: (160 * i) / 19, y: (260 * i) / 19 }));
  assert.equal(covered(from, to, [nest], line), true);
  const w = onKeys({ nests: [nest], from });
  await w.board.turretLooks('kit', line.map((t) => ({ ...t, ammo: 20, tick: 1 })));
  await w.sees();
  const r = await w.p.walkTo(to) as any;
  assert.equal(r.ok, true, r.reason);
  const uncovered = w.path.filter((p) => dist(p, nest) < SPAWNER_TILES && !line.some((t) => dist(t, p) <= 18));
  assert.equal(uncovered.length, 0);
  assert.ok(offLine(w.path, from, to) < 10, String(offLine(w.path, from, to)));
  w.end();
});

test('the plain walk after a failed way round is walked in legs where the keys would stray', async () => {
  const from = { x: 0, y: 0 }, to = { x: 160, y: 260 }, nest: Nest = { x: 155, y: 115, worm: false };
  const w = world({ nests: [nest], from });
  await w.sees();
  let asked = false; // every leg fails until the known map is asked
  w.p.walkRound = async () => { asked = true; return { ok: false, reason: 'no way', position: from }; };
  w.p.steer = async (p: P) => { if (!asked) return { ok: false, reason: 'stuck', position: from }; w.legs.push(p); return { ok: true, position: p }; };
  const r = await w.p.walkTo(to) as any;
  assert.equal(r.ok, true, r.reason);
  assert.match(r.note, /walked the plain way/);
  assert.ok(w.legs.length > 1);
  let a = from;
  for (const b of w.legs) { assert.equal(followed(a, b, [nest]), undefined); a = b as typeof a; }
  w.end();
});

/** A rock of half-width h on `c`: the character slides along it, the near planner sees it, the known map has no way. */
function rock(w: ReturnType<typeof onKeys>, from: P, c: P, h: number) {
  const free = (q: P) => Math.abs(q.x - c.x) >= h + 0.2 || Math.abs(q.y - c.y) >= h + 0.2;
  const view = w.p.view;
  let was = from;
  w.p.view = async () => {
    const v = await view();
    if (!free(v.position)) w.setAt([{ x: v.position.x, y: was.y }, { x: was.x, y: v.position.y }].find((q) => free(q) && dist(q, was) > 0.01) ?? was);
    was = w.at();
    return { ...v, position: was };
  };
  w.p.plan = async (a: P, b: P, tol: number) => {
    const boxes = [[c.x - h, c.y - h, c.x + h, c.y + h]], mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    w.p.lastObstacles = { boxes, water: [] };
    return planPath(a, b, tol, w.p.lastObstacles, mid, Math.min(96, Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 2 + 12));
  };
  w.p.walkRound = async (_t: P, _o: number, _l: number, _s: number, failed: unknown) => failed;
}

test('real keys: a rock on a leg point is left out of the legs, under our turrets and without them', async () => {
  const from = { x: 0, y: 0 }, to = { x: 160, y: 260 }, d = dist(from, to);
  const line = Array.from({ length: 20 }, (_, i) => ({ x: (160 * i) / 19, y: (260 * i) / 19 }));
  for (const [off, turrets] of [[40, line], [61, []]] as const) {
    const w = onKeys({ nests: [{ x: 80 + (260 / d) * off, y: 130 - (160 / d) * off, worm: false }], from });
    if (turrets.length) await w.board.turretLooks('kit', turrets.map((t) => ({ ...t, ammo: 20, tick: 1 })));
    await w.sees();
    rock(w, from, { x: 16, y: 26 }, 2);
    const r = await w.p.walkTo(to) as any;
    assert.equal(r.ok, true, r.reason);
    assert.ok(w.stops.some((s) => dist(s, { x: 16, y: 26 }) < 0.1), 'the rock is on a leg point');
    assert.equal(w.held.size, 0);
    w.end();
  }
});

test('a leg point is left out only where the longer leg keeps off too', async () => {
  const from = { x: 0, y: 0 }, to = { x: 160, y: 260 }, d = dist(from, to);
  const nest: Nest = { x: 80 + (260 / d) * 61, y: 130 - (160 / d) * 61, worm: false };
  let ended = 0;
  for (const blocked of followed(from, to, [nest])!.points.slice(0, -1)) {
    const w = world({ nests: [nest], from });
    await w.sees();
    w.p.walkRound = async (_t: P, _o: number, _l: number, _s: number, failed: unknown) => failed;
    let at = from, failed = false;
    w.p.steer = async (p: P) => {
      if (dist(p, blocked) < 0.1) { failed = true; return { ok: false, reason: 'stuck', position: at }; }
      // Every leg walked is one the keys keep off on (the plain walk after a refusal to skip aside).
      if (failed) assert.equal(followed(at, p, [nest]), undefined);
      at = p;
      return { ok: true, position: p };
    };
    const r = await w.p.walkTo(to) as any;
    if (!r.ok) ended++;
    w.end();
  }
  assert.ok(ended > 0, 'where the longer leg would stray, the walk ends');
});

test('keptLegs leaves legs far from any nest whole', () => {
  assert.equal(keptLegs({ x: 0, y: 0 }, [{ x: 32, y: 20 }], [{ x: 500, y: 500, worm: false }]).length, 1);
});
