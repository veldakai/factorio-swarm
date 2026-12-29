// Losses the rebuild duty leaves alone (losses-nests.ts), with the places of the session of 2026-12-23 where agents died.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LossRead, Lost } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, type LossBook } from '../../src/board.ts';
import { boardTools } from '../../src/board-tools.ts';
import { claimGroup, isHeldBack, lossTracker, noteLosses, planOf, QUIET_MS, unknownLine, type Loss } from '../../src/losses.ts';
import { AGAIN_MS, ASKED_TICKS, BEYOND_TILES, CALM_MS, clearRun, COVER_TILES, feeding, goClear, judgePlaces, keepKinds, keepOff, NEEDED_TILES, nestTeam, newlyLeft, noClearing, OTHER_GAME_TICKS, sortOut, noteFeeds, SCREEN_TICKS, SPAWNER_TILES, TeamNests, useNests, type Marked, type Nest } from '../../src/losses-nests.ts';
import { buildGhostsTool, ghostsLine } from '../../src/ghosts-tool.ts';
import { ghostSweep } from '../../src/ghost-sweep.ts';
import { lineMender } from '../../src/losses-line.ts';
import { ghostKey } from '../../src/unbuildable.ts';
import { DEATH_KIND } from '../../src/death.ts';
import type { Tool } from '../../src/tools.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { fakeHands } from './helpers.ts';
import { noteKinds, seenKinds } from '../../../rig/src/refuge.ts';
import { rebuildTool } from '../../src/rebuild.ts';

const KIND: Record<string, string> = { 'gun-turret': 'ammo-turret', 'flamethrower-turret': 'fluid-turret', 'small-electric-pole': 'electric-pole' };
const lost = (name: string, x: number, y: number, tick = 100): Lost => ({ name, kind: KIND[name] ?? name, x, y, tick });
/** What look_threats showed north of the base, and some of the turret line there. */
const NORTH: Nest[] = [{ x: 30.5, y: -119.5, worm: false }, { x: 15.5, y: -132.5, worm: false }, { x: 18.5, y: -144.5, worm: false }, { x: 17.84, y: -119.34, worm: true }];
const LINE = [[10, -78], [2, -78], [-18, -78], [-20, -85], [-14, -78], [-5, -70], [-13, -51], [31, -68]].map(([x, y]) => ({ x: x!, y: y!, ammo: 20, tick: 50, at: 1_000_000 }));
const looked = (nests: Nest[], memory = new Memory(), tick = 50) => { memory.remember('threats', 'me', { lines: [], radius: 320, nests }, { tick, wall: 0 }); return memory; };

function setup(alerts: Lost[], nests: Nest[] = NORTH, anchor = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nests-')), clock = { t: 1_000_000, tick: 1000 };
  const board = new Board(dir, { now: () => clock.t }), stands = new Set<string>(), at = { x: 0, y: 0 };
  const read = async (asked: { name: string; x: number; y: number }[]): Promise<LossRead> => ({ tick: ++clock.tick, position: { ...at }, lost: alerts, hot: [],
    places: asked.map(({ name, x, y }) => ({ name, x, y, stands: stands.has(`${x},${y}`), ...(anchor ? { anchor: { name: 'stone-furnace', x, y } } : {}), ends: [] })) });
  const agent = (name: string, memory = looked(nests)) => ({ memory, tracker: lossTracker({ board, agent: name, memory, read, now: () => clock.t }) });
  const scan = async (a: { tracker: ReturnType<typeof lossTracker> }) => { clock.t += 5000; await a.tracker.scan(); };
  const listed = async () => ((await boardTools(board, 'kit').find((t) => t.name === 'board_list')!.run({} as never, { drop: [] })) as unknown as { to_rebuild: string[] }).to_rebuild;
  const said = async () => (await board.list('lead')).messages.map((m) => m.text);
  return { dir, board, clock, at, stands, agent, scan, listed, said, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const book = (list: Marked[], o: Partial<LossBook> = {}): LossBook => ({ now: 10_000_000, list, hot: [], removals: [], turrets: [], assault: [], anchors: [], absent: () => false, ...o });
const loss = (name: string, x: number, y: number, o: Partial<Marked> = {}): Marked => ({ ...lost(name, x, y), at: 0, ...o });

test('1: a loss in reach of a nest is no job and is listed as lost to it; the reach counts to exactly 60 tiles, or the worm range plus 10', async () => {
  const why = (l: Marked, nests: Nest[]) => keepOff(book([l]), l, nests)?.why;
  const l = loss('gun-turret', 0, 0);
  assert.equal(why(l, [{ x: SPAWNER_TILES, y: 0, worm: false }]), 'nest');
  assert.equal(why(l, [{ x: SPAWNER_TILES + 0.1, y: 0, worm: false }]), undefined);
  for (const [name, reach] of [[undefined, 35], ['small-worm-turret', 35], ['medium-worm-turret', 40], ['big-worm-turret', 48], ['behemoth-worm-turret', 58]] as const) {
    const worm = (x: number): Nest[] => [{ x, y: 0, worm: true, ...(name ? { name } : {}) }];
    assert.equal(why(l, worm(reach)), 'nest', name);
    assert.equal(why(l, worm(reach + 0.1)), undefined, name);
  }
  // the turret at 0, -85 lay 39 tiles from a worm: in reach once the worm was seen to be a big one
  const s = setup([lost('gun-turret', 0, -85), lost('gun-turret', 100, 100)], NORTH.map((n) => (n.worm ? { ...n, name: 'big-worm-turret' } : n)));
  const mira = s.agent('mira');
  await s.scan(mira);
  s.clock.t += QUIET_MS;
  assert.match((await mira.tracker.job())!, /1 gun-turret round 100, 100/);
  assert.deepEqual(await s.listed(), ['1 gun-turret round 100, 100', 'lost to a nest (18, -119), not rebuilt while it stands unless there is a loaded gun turret or a powered laser turret of ours within 18 tiles of the place: 1 gun-turret round 0, -85']);
  s.end();
});

test('1: belts, pipes, poles and drills lost to a nest are named to the team once; they are a job again when the nest is gone, whatever a teammate still remembers', async () => {
  const alerts = [lost('pipe', 20, -100), lost('small-electric-pole', 22, -100), lost('gun-turret', 24, -100)];
  const s = setup(alerts);
  const mira = s.agent('mira'), kit = s.agent('kit');
  await s.scan(mira); await s.scan(kit);
  alerts.push(lost('pipe', 26, -100, 200));
  await s.scan(mira); await s.scan(kit);
  const said = await s.said();
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0]!, /^Lost to the nest at \d+, -1\d\d: 1 pipe, 1 small-electric-pole round 21, -100\. Nobody rebuilds it while the nest stands unless there is a loaded gun turret or a powered laser turret of ours within 18 tiles of it; or have the nest gone/);
  s.clock.t += QUIET_MS;
  assert.equal(await mira.tracker.job(), undefined);
  // kept past the hour other entries stay
  s.clock.t += 61 * 60_000;
  alerts.length = 0;
  await s.scan(mira);
  assert.equal((await s.listed()).length, 1);
  looked([], mira.memory, 900); // cleared: mira's memory has it no more, kit's has
  await s.scan(mira);
  await s.scan(kit);
  s.clock.t += QUIET_MS;
  assert.match((await kit.tracker.job())!, /gun-turret/);
  // a restarted agent with the old look does not bring it back
  await s.scan(s.agent('kit'));
  assert.deepEqual(new TeamNests(s.dir).list(), []);
  s.end();
});

test('1: a way that cannot keep clear of a nest is no job for that agent, but is for one on the other side', () => {
  const ringOf = (r: number) => Array.from({ length: 24 }, (_, i): Nest => ({ x: 200 + r * Math.cos(i * Math.PI / 12), y: r * Math.sin(i * Math.PI / 12), worm: false }));
  const nests = ringOf(65), l = loss('gun-turret', 200, 0), b = book([l]);
  judgePlaces(b, nests);
  assert.equal(claimGroup(b, 'mira', { x: 0, y: 0 }, nests), undefined);
  assert.equal(l.leave?.why, 'way');
  assert.equal(isHeldBack(l, b.now), false);
  judgePlaces(b, nests);
  assert.equal(l.leave?.why, 'way');
  assert.deepEqual(claimGroup(b, 'kit', { x: 200, y: 3 }, nests), [l]);
  assert.equal(l.leave, undefined);
  // a long walk goes round one nest; a ring of them has no way through
  assert.equal(keepOff(book([l]), l, [{ x: 100, y: 0, worm: false }], { x: 0, y: 0 }), undefined);
  // a short one too: the straight line passes 40 tiles from the nest, a bow does not
  const short = loss('gun-turret', 0, 80);
  assert.equal(keepOff(book([short]), short, [{ x: 40, y: 30, worm: false }], { x: 0, y: 0 }), undefined);
});

test('2: the turret at 0, -85, rebuilt twice and destroyed twice in minutes, is not built a third time; said once; a job again after 20 minutes without an attack', async () => {
  const alerts = [lost('gun-turret', 0, -85)], s = setup(alerts, []);
  const mira = s.agent('mira');
  await s.scan(mira);
  for (const tick of [2000, 3000]) {
    s.clock.t += QUIET_MS;
    assert.match((await mira.tracker.job())!, /1 gun-turret round 0, -85/);
    s.stands.add('0,-85'); await s.scan(mira); s.stands.clear(); // rebuilt
    s.clock.tick = tick; alerts[0] = lost('gun-turret', 0, -85, tick); // and destroyed
    await s.scan(mira);
  }
  s.clock.t += QUIET_MS;
  assert.equal(await mira.tracker.job(), undefined);
  await s.scan(s.agent('kit'));
  const said = await s.said();
  assert.deepEqual(said, ['Rebuilt twice and destroyed twice within 15 minutes: 1 gun-turret round 0, -85. It is left until no attack came there for 20 minutes.']);
  assert.deepEqual(await s.listed(), ['rebuilt twice and destroyed twice, left until 20 minutes without an attack there: 1 gun-turret round 0, -85']);
  s.clock.t += CALM_MS;
  await s.scan(mira);
  assert.match((await mira.tracker.job())!, /1 gun-turret round 0, -85/);
  s.end();
});

test('2: the bounds of the two times; an attack near the place starts the 20 minutes again', () => {
  const l = loss('gun-turret', 0, -85, { falls: [0, AGAIN_MS], hitAt: AGAIN_MS });
  const why = (now: number, m: Marked = l) => keepOff(book([m], { now }), m, [])?.why;
  assert.equal(why(AGAIN_MS + CALM_MS - 1), 'again');
  assert.equal(why(AGAIN_MS + CALM_MS), undefined);
  assert.equal(why(AGAIN_MS + 1, { ...l, falls: [0, AGAIN_MS + 1] }), undefined);
  assert.equal(why(1, { ...l, falls: [0] }), undefined);
  const b = book([l], { now: AGAIN_MS + CALM_MS, hot: [{ x: 10, y: -90, at: AGAIN_MS + 1000 }] });
  judgePlaces(b, []);
  assert.equal(l.leave?.why, 'again');
});

test('3: the turret at -36, -152, alone 69 tiles beyond the line, is no duty; an order, or being part of a line, makes it one', () => {
  const l = loss('gun-turret', -36, -152, { near: true }), dead = { x: -36, y: -150, ammo: 0, tick: 1, at: 1, dead: true };
  const b = (o: Partial<LossBook> = {}, m = l) => book([m], { turrets: [...LINE, { x: -36, y: -152, ammo: 0, tick: 1, at: 1 }, dead], anchors: [{ name: 'stone-furnace', x: 0, y: 100 }], ...o });
  const claim = (x: LossBook) => { judgePlaces(x, []); return claimGroup(x, 'mira', { x: -15, y: -1 })?.length; };
  assert.equal(claim(b()), undefined);
  assert.equal(l.leave?.why, 'far');
  assert.equal(claim(b({ ordered: (n) => n === 'mira' })), 1);
  assert.equal(claim(b({}, loss('pipe', -36, -152, { near: true }))), 1);
  // two together are a group, and with no turret known nothing is concluded
  assert.equal(claim(b({ list: [loss('gun-turret', -36, -152), loss('gun-turret', -34, -152)] })), 2);
  assert.equal(claim(b({ turrets: [] })), 1);
  // the bound; a part farther in than the nearest turret is not beyond it
  const near = (y: number) => { const m = loss('gun-turret', -20, y); return keepOff(b({}, m), m, [])?.why; };
  assert.equal(near(-85 - BEYOND_TILES), undefined);
  assert.equal(near(-86 - BEYOND_TILES), 'far');
  assert.equal(near(10), undefined);
});

function callable(s: ReturnType<typeof setup>) {
  const built: { x: number; y: number }[] = [], entries: unknown[] = [];
  const h = { self: async () => ({ crafting: [] }), craft: async () => ({ ok: true }), nearby: async () => [],
    walkTo: async (p: { x: number; y: number }) => ({ ok: true, position: p }), looks: { memory: new Memory(), combat: async () => ({ tick: 90_000, position: { x: 0, y: 0 }, enemies: [], alerts: [] }), inventory: async () => ({ ok: true, value: [{ name: 'gun-turret', count: 50 }] }), changed: () => {} } };
  const tool = rebuildTool(s.board, 'mira', (async (_: unknown, o: { entities: { x: number; y: number }[] }) => {
    built.push(...o.entities.map(({ x, y }) => ({ x, y })));
    entries.push(...o.entities);
    return { ok: true, placed: o.entities.map((_e, index) => ({ index })), already: [], rotated: [], missing: {}, failed: [] };
  }) as never);
  return { built, entries, call: async (x: number, y: number, radius = 2) => await tool.run(h as never, { x, y, radius }) as unknown as { ok: boolean; reason: string; rebuilt?: number; left_alone?: string } };
}

test('4: rebuild_losses there is refused with the reason and the next step, once; after that in one short line; an order does not let a second call build', async () => {
  const s = setup([lost('gun-turret', 20, -100), lost('gun-turret', 20, -60)]);
  await s.scan(s.agent('mira'));
  s.clock.t += QUIET_MS;
  const { built, call } = callable(s);
  const first = await call(20, -100);
  assert.equal(first.ok, false);
  assert.match(first.reason, /^gun-turret at 20, -100 left alone: a worm at 18, -119 is 19 tiles from it, and no loaded gun turret or powered laser turret of ours stands within 18 tiles of it\. Next step: clear_nest with x 18, y -119, dry_run true .* or move gun turrets forward .*Do not call again for it before then\.$/);
  const again = await call(20, -100);
  assert.equal(again.ok, false);
  assert.match(again.reason, /As you were told: do not call again/);
  assert.doesNotMatch(again.reason, /Next step/);
  // what else lies in the circle is built, and the rest is named
  const both = await call(20, -80, 25);
  assert.deepEqual([both.ok, both.rebuilt], [true, 1]);
  assert.match(both.left_alone!, /gun-turret at 20, -100 left alone/);
  assert.deepEqual(built, [{ x: 20, y: -60 }]);
  await s.board.addPlan('human:ann', 'NOW mira: rebuild the turret at 20, -100');
  const ordered = await call(20, -100);
  assert.deepEqual([ordered.ok, built.length], [false, 1], ordered.reason);
  s.end();
});

test('4: with an order from the start the place stays refused', async () => {
  const s = setup([lost('gun-turret', 20, -100)]);
  await s.board.addPlan('human:ann', 'NOW mira: rebuild the turret at 20, -100');
  await s.scan(s.agent('mira'));
  s.clock.t += QUIET_MS;
  const { built, call } = callable(s);
  assert.match((await call(20, -100)).reason, /Do not call again for it before then\.$/);
  assert.equal((await call(20, -100)).ok, false);
  assert.equal(built.length, 0);
  s.end();
});

test('5: only nests the looks have shown count: none known, none avoided; one seen on the screen in a fight counts for 30 minutes', async () => {
  const s = setup([lost('gun-turret', 0, -85)], []);
  const mira = s.agent('mira');
  await s.scan(mira);
  assert.deepEqual(await s.listed(), ['1 gun-turret round 0, -85']);
  mira.memory.remember('foes', 'fight', { entities: [{ name: 'big-worm-turret', position: { x: 17.84, y: -119.34 } }, { name: 'medium-biter', position: { x: 0, y: -90 } }, { name: 'acid puddle', position: { x: 0, y: -80 } }] }, { tick: 1000, wall: 0 });
  await s.scan(mira);
  assert.match((await s.listed())[0]!, /^lost to a nest \(18, -119\)/);
  assert.deepEqual(new TeamNests(s.dir).list().map(({ x, name }) => [x, name]), [[17.84, 'big-worm-turret']]);
  // the map gives its place and the screen its size
  looked(NORTH, mira.memory, 1001);
  await s.scan(mira);
  const worms = () => new TeamNests(s.dir).list().filter((n) => n.worm).map((n) => n.name);
  assert.deepEqual([new TeamNests(s.dir).list().length, worms()], [4, ['big-worm-turret']]);
  s.end();
  const t = setup([], []), kit = new Memory(), store = new TeamNests(t.dir);
  kit.remember('foes', 'fight', { entities: [{ name: 'biter-spawner', position: { x: 5, y: 5 } }] }, { tick: 1000, wall: 0 });
  store.add(kit, 1000 + SCREEN_TICKS - 1);
  assert.equal(store.list().length, 1);
  store.add(kit, 1000 + SCREEN_TICKS);
  assert.equal(store.list().length, 0);
  // another game (an earlier tick) starts with none
  store.add(looked(NORTH), 5000 + SCREEN_TICKS);
  new TeamNests(t.dir).add(new Memory(), 10);
  assert.equal(store.list().length, 0);
  t.end();
});

test('a client that lags keeps the list and the later tick; only a store more than 10 minutes ahead is another game\'s', () => {
  const t = setup([], []), store = new TeamNests(t.dir), tickOf = () => (JSON.parse(fs.readFileSync(path.join(t.dir, 'nests.json'), 'utf8')) as { tick: number }).tick;
  store.add(looked(NORTH), 50_000);
  new TeamNests(t.dir).add(new Memory(), 50_000 - OTHER_GAME_TICKS);
  assert.equal(store.list().length, NORTH.length);
  new TeamNests(t.dir).add(looked([{ x: 90, y: 90, worm: false }]), 50_000 - 10);
  assert.equal(store.list().length, NORTH.length + 1);
  assert.equal(tickOf(), 50_000);
  new TeamNests(t.dir).add(new Memory(), 50_000 - OTHER_GAME_TICKS - 1);
  assert.equal(store.list().length, 0);
  t.end();
});

// ----- the second round: the real places of the evening, ghosts, the way -----

/** The spawners south-west of the base as the agents' map looks had them, and otto's place of 20:21 and 21:15. */
const SOUTH: Nest[] = [[-161, 344], [-170, 345], [-170, 351], [-186, 316], [-192, 321], [-188, 327], [-188, 338], [-161, 328], [-167, 332], [-173, 334]].map(([x, y]) => ({ x: x!, y: y!, worm: false }));
const DEAD = { x: -240, y: 297 };
const turret = (x: number, y: number, ammo = 10) => ({ x, y, ammo, tick: 1, at: 1 });
const MINE = { works: [{ name: 'electric-mining-drill', x: -239, y: 99 }, { name: 'electric-mining-drill', x: -236, y: 103 }], turrets: [turret(-247, 95, 5), turret(-254, 95)] };

test('second round, 1: the real places 46, 56 and 52 tiles from a spawner are left alone', () => {
  for (const [x, y] of [[-200, 272], [-232, 281], [DEAD.x, DEAD.y]] as const) {
    const l = loss('gun-turret', x, y);
    assert.equal(keepOff(book([l]), l, SOUTH)?.why, 'nest', `${x}, ${y}`);
  }
});

test('second round, 2: the iron mine at -242, 94 is built back however often it fell, and beside a nest too, while a loaded turret covers it', () => {
  const l = loss('gun-turret', -242, 94, { falls: [9_000_000, 9_500_000], hitAt: 9_900_000 }), nest: Nest[] = [{ x: -242, y: 44, worm: false }];
  const why = (o: Partial<LossBook>, nests: Nest[] = [], m = l) => keepOff(book([m], o), m, nests);
  assert.equal(why({ turrets: MINE.turrets })?.why, 'again', 'nothing works there');
  assert.equal(why(MINE), undefined);
  assert.equal(why(MINE, nest), undefined);
  // no turret, an empty or a dead one: left, and the reason says so
  for (const turrets of [[], [turret(-247, 95, 0)], [{ ...turret(-247, 95), dead: true }]]) {
    const left = why({ ...MINE, turrets }, nest)!;
    assert.deepEqual([left.why, left.needed], ['nest', true]);
    assert.match(left.what, /a spawner at -242, 44 is 50 tiles from it, and no loaded gun turret or powered laser turret of ours stands within 18 tiles of it/);
  }
  // the bounds: cover alone opens the place; a machine that is itself lost, or a radar, does not make it needed
  const m = loss('gun-turret', 0, 0), south = [{ x: 0, y: -50, worm: false }];
  const at = (d: number, t: number, more: Marked[] = [], name = 'pumpjack') => keepOff(book([m, ...more], { works: [{ name, x: d, y: 0 }], turrets: [turret(0, t)] }), m, south);
  assert.equal(at(NEEDED_TILES, COVER_TILES), undefined);
  assert.equal(at(NEEDED_TILES + 0.1, COVER_TILES), undefined);
  const off = COVER_TILES + 0.1;
  assert.equal(at(NEEDED_TILES, off)?.needed, true);
  for (const left of [at(NEEDED_TILES + 0.1, off), at(NEEDED_TILES, off, [loss('pumpjack', NEEDED_TILES, 0)]), at(1, off, [], 'radar')]) assert.deepEqual([left?.why, left?.needed], ['nest', undefined]);
});

/** An agent's look round that shows these things; the working ones say so. */
const saw = (things: { name: string; x: number; y: number; status?: string }[]) => { const m = new Memory(); m.remember('around', 'a', { entities: things.map(({ x, y, ...t }) => ({ ...t, position: { x, y } })) }, { tick: 5, wall: 0 }); return m; };
const row = (name: string, from: number, to: number, y: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ name, x: from + i, y }));

test('second round, 2: a pipe, belt or pole between two working machines feeds one; a spur to a dead place does not', () => {
  const pump = { name: 'pumpjack', x: -296, y: 298, status: 'working' }, refinery = { name: 'oil-refinery', x: -196, y: 298, status: 'working' };
  const gap = [loss('pipe', -240, 298), loss('pipe', -239, 298)], line = [...row('pipe', -293, -241, 298), ...row('pipe', -238, -199, 298)];
  const feeds = (things: Parameters<typeof saw>[0], gone = gap, o: Partial<LossBook> = {}) => feeding(gone, saw(things), book(gone, o)).size;
  assert.equal(feeds([pump, refinery, ...line]), 2);
  assert.equal(feeds([pump, ...line]), 0, 'nothing at the far end');
  assert.equal(feeds([pump, { ...refinery, status: 'no_power' }, ...line]), 0, 'not known to work');
  assert.equal(feeds([pump, ...line], gap, { works: [{ name: 'oil-refinery', x: -196, y: 298 }] }), 2, 'the team knows it works');
  assert.equal(feeds([pump, refinery, ...line.filter((p) => p.x !== -250)]), 0, 'a second break is not looked past');
  const pole = [loss('small-electric-pole', 14, 0)], poles = [-7, 0, 7, 21, 28, 35].map((x) => ({ name: 'small-electric-pole', x, y: 0 }));
  assert.equal(feeds([{ name: 'steam-engine', x: -7, y: 3, status: 'working' }, { name: 'lab', x: 35, y: 3, status: 'working' }, ...poles], pole), 1);
  assert.equal(feeds([{ name: 'steam-engine', x: -7, y: 3, status: 'working' }, ...poles], pole), 0);
  const belts = [loss('transport-belt', 10, 0)];
  assert.equal(feeds([{ name: 'electric-mining-drill', x: 0, y: 2, status: 'working' }, { name: 'stone-furnace', x: 20, y: 2, status: 'working' }, ...row('transport-belt', 0, 9, 0), ...row('transport-belt', 11, 20, 0)], belts), 1);
});

test('second round, 2: a machine only one agent saw working makes the place at 31, -68 needed (the board keeps few machines of a place)', async () => {
  const s = setup([lost('gun-turret', 31, -68)], [{ x: 31, y: -119, worm: false }]);
  await s.scan(s.agent('mira'));
  assert.match((await s.listed())[0]!, /not rebuilt while it stands/);
  await s.scan(s.agent('kit', looked([], saw([{ name: 'steam-engine', x: 31, y: -58, status: 'working' }]))));
  assert.match((await s.listed())[0]!, /not rebuilt until there is a loaded gun turret/);
  s.end();
});

test('second round, 2: the job goes on for a line that feeds something, by what one agent knows, for the whole team', async () => {
  const alerts = [lost('pipe', -240, 298)], s = setup(alerts, SOUTH);
  Object.assign(s.at, { x: -250, y: 290 });
  const kit = s.agent('kit', looked(SOUTH, saw([{ name: 'pumpjack', x: -296, y: 298, status: 'working' }, { name: 'oil-refinery', x: -196, y: 298, status: 'working' }, ...row('pipe', -293, -241, 298), ...row('pipe', -239, -199, 298)])));
  await s.scan(s.agent('mira'));
  assert.match((await s.listed())[0]!, /not rebuilt while it stands/);
  await s.scan(kit);
  assert.match((await s.listed())[0]!, /not rebuilt until there is a loaded gun turret/);
  await s.scan(s.agent('mira'));
  assert.match((await s.listed())[0]!, /until there is a loaded gun turret/, 'mira, who does not know the line, does not undo it');
  s.end();
});

type Built = { x: number; y: number };
function ghosts(all: { name: string; x: number; y: number }[], o: { from?: Built; foes?: unknown[]; /** Seen only from this near. */ sight?: number; nests?: Nest[]; list?: Marked[]; bookOf?: Partial<LossBook> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-ghosts-')), memory = new Memory(), built: Built[][] = [], walked: Built[] = [];
  new TeamNests(dir).add(looked(o.nests ?? SOUTH), 100);
  const me = { ...(o.from ?? { x: -280, y: 262 }) };
  const real = new Board(dir), clock = { tick: 200 };
  const board = { dir, message: async () => ({}) as never, orders: async () => [] as never,
    losses: async (a: string, f: (b: LossBook) => unknown) => real.losses(a, (b) => f(Object.assign(b, { list: o.list ?? [] }, o.bookOf ?? {}))) as never };
  useNests(memory, board, 'otto');
  const plan = { name: 'build_plan', description: '', input_schema: {}, run: async (_h: unknown, i: { entities: Built[] }) => { built.push(i.entities.map(({ x, y }) => ({ x, y }))); all = all.filter((g) => !i.entities.some((e) => e.x === g.x && e.y === g.y)); return { ok: true }; } } as unknown as Tool;
  const h = { nearby: async () => all.map((g) => ({ name: 'entity-ghost', type: 'entity-ghost', ghost: g.name, position: { x: g.x, y: g.y }, direction: 0 })), self: async () => ({ position: { ...me }, tick: clock.tick }),
    walkTo: async (p: Built) => { walked.push({ x: p.x, y: p.y }); Object.assign(me, p); return { ok: true, position: { ...me } }; },
    looks: { memory, combat: async () => ({ tick: 200, position: me, enemies: (o.foes ?? []).filter((f) => Math.hypot((f as { nearest: Built }).nearest.x - me.x, (f as { nearest: Built }).nearest.y - me.y) <= (o.sight ?? Infinity)), alerts: [] }), inventory: async () => ({ value: [...new Set(all.map((g) => g.name))].map((name) => ({ name, count: 50 })) }) } };
  const tool = buildGhostsTool(plan);
  const call = async (at: Built, dry_run = false) => await tool.run(h as never, { ...at, dry_run, area: '' }, undefined as never) as unknown as { ok: boolean; reason: string; left_alone?: string; ghosts_left?: number; warning?: string; ghosts?: number };
  return { dir, board, real, memory, clock, built, walked, call, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const OIL = { works: [{ name: 'pumpjack', x: -296, y: 298 }], turrets: [turret(-286, 298), turret(-300, 304)] };
const SIX = [[-240, 297], [-226, 299], [-225, 297]].map(([x, y]) => ({ name: 'gun-turret', x: x!, y: y! }));

test('second round, 3: the ghosts at -240, 297 that killed otto twice are not built: the reason once, then a short line, no open job after that; naming them again builds nothing', async () => {
  const g = ghosts(SIX, { bookOf: OIL });
  const first = await g.call(DEAD, true); // the dry run the model does first
  assert.equal(first.ok, false);
  assert.match(first.reason, /^gun-turret at -240, 297 and 2 more left alone: a spawner at -192, 321 is 54 tiles from it, and no loaded gun turret or powered laser turret of ours stands within 18 tiles of it\. Next step: clear_nest with x -192, y 321, dry_run true .*a few tiles at a time with place .*then rebuild\.$/);
  const FAR = { x: -289.5, y: 262 }; // the ghosts are in its circle, but it is another place
  assert.match((await g.call(FAR)).reason, /Next step/, 'a dry run is no warning read');
  const second = await g.call(FAR);
  assert.match(second.reason, /As you were told: go on with other work\.$/);
  assert.doesNotMatch(second.reason, /Next step/);
  assert.deepEqual(g.built, []);
  g.memory.remember('ghosts', 'me', { count: 3, at: DEAD, keys: SIX.map((x) => ghostKey(x.name, x)) }, { tick: 210, wall: 0 }); // look_around shows them again
  assert.equal(ghostsLine(g.memory, 220), undefined);
  const r = await g.call(DEAD), built = g.built as Built[][];
  assert.equal(r.ok, false);
  assert.doesNotMatch(r.reason, /all the same/);
  assert.deepEqual(built, []);
  g.end();
});

test('second round, 3: a call at the oil field builds what stands at the pumpjacks and never walks on to -240, 297 (otto, 20:40)', async () => {
  const at = { name: 'gun-turret', x: -289, y: 295 }, g = ghosts([...SIX, at], { bookOf: OIL });
  const r = await g.call({ x: -289.5, y: 262 });
  assert.deepEqual(g.built, [[{ x: -289, y: 295 }]]);
  assert.equal(r.ghosts_left, 0);
  assert.match(r.left_alone!, /gun-turret at -240, 297 and 2 more left alone/);
  g.end();
});

test('second round, 3: ghosts an order names at a nest stay refused', async () => {
  const g = ghosts(SIX);
  await g.real.addPlan('human:ann', 'NOW otto: build the turrets at -240, 297');
  for (let i = 0; i < 2; i++) assert.equal((await g.call(DEAD)).ok, false);
  assert.deepEqual(g.built, []);
  g.end();
});

test('second round, 3: at a needed place near a nest nothing is built into a crowd', async () => {
  const near = { name: 'pipe', x: -240, y: 297 }, o = { bookOf: { works: [{ name: 'pumpjack', x: -245, y: 297 }], turrets: [turret(-242, 290)] } };
  const g = ghosts([near], { ...o, sight: 30, foes: [{ name: 'medium-biter', count: 29, nearest: { x: -230, y: 300 } }] });
  assert.match((await g.call(DEAD)).reason, /still under attack: 29 medium-biter at -230, 300/);
  assert.equal(g.built.length, 0);
  assert.ok(Math.hypot(g.walked.at(-1)!.x + 240, g.walked.at(-1)!.y - 297) < 1, 'walked near first, to see it');
  g.end();
  const quiet = ghosts([near], o);
  assert.equal((await quiet.call(DEAD)).ok, true);
  assert.equal(quiet.built.length, 1);
  quiet.end();
});

test('second round, 3: the gap job never takes ghosts at a nest; rebuild_losses does not send to them', async () => {
  const poles = [{ name: 'small-electric-pole', x: -240, y: 297 }], g = ghosts(poles);
  let t = 1_000_000;
  // found at the first look, a job once the nearest has had the time to ask
  const job = async (ps: typeof poles) => { const s = sweep(ps); await s.job(); t += 30_000; return s.job(); };
  const sweep = (ps: typeof poles) => ghostSweep({ now: () => t, agent: 'otto', memory: new Memory(), board: g.board, trouble: () => false, hands: { self: async () => ({ position: { x: -280, y: 262 }, opened: 'none', cursor: null }), combat: async () => ({ tick: 200, alerts: [], enemies: [] }) as never,
    bag: async () => ({ 'small-electric-pole': 5 }), look: async () => ps.map((p) => ({ ...p, type: 'electric-pole', direction: 0, dark: ['1,1'] })) } });
  assert.equal(await job(poles), undefined);
  fs.rmSync(path.join(g.dir, 'ghost-sweep.json'), { force: true });
  assert.ok(await job([{ name: 'small-electric-pole', x: -290, y: 262 }]), 'far from the nests it is a job as before');
  const h = { nearby: async () => [{ name: 'entity-ghost', ghost: 'gun-turret', position: DEAD, direction: 0 }], looks: { memory: g.memory, combat: async () => ({ tick: 9000, position: { x: 0, y: 0 }, enemies: [], alerts: [] }) } };
  const r = await rebuildTool(g.real, 'otto').run(h as never, { ...DEAD, radius: 5 }) as { reason: string };
  assert.match(r.reason, /no open loss there, and the 1 ghosts there are left alone: a spawner at -192, 321/);
  assert.doesNotMatch(r.reason, /build_ghosts/);
  g.end();
});

const clearOf = (points: Built[], nests: Nest[], from: Built) => { // the least distance of the walked legs to a nest
  let least = Infinity, a = from;
  for (const b of points) { for (let k = 0; k <= 50; k++) for (const n of nests) least = Math.min(least, Math.hypot(a.x + (b.x - a.x) * k / 50 - n.x, a.y + (b.y - a.y) * k / 50 - n.y)); a = b; }
  return least;
};
test('second round, 4: the way to the oil field bows round the nest otto died at (-187, 282), a short one too; no way round, or a point not reached: left', async () => {
  const walk = (ok: (p: Built) => boolean = () => true) => { const to: Built[] = []; return { to, h: { walkTo: async (p: Built) => { to.push({ x: p.x, y: p.y }); return ok(p) ? { ok: true, position: p } : { ok: false, reason: 'stuck' }; } } }; };
  for (const [from, to] of [[{ x: -110, y: 290 }, { x: -289, y: 270 }], [{ x: -160, y: 270 }, { x: -215, y: 255 }]] as const) {
    const w = walk();
    assert.equal(await goClear(w.h, from, to, SOUTH), undefined);
    assert.ok(clearOf([...w.to, to], SOUTH, from) > 41, `${clearOf([...w.to, to], SOUTH, from)}`); // 45 but for the ends' own circles
  }
  const ring = Array.from({ length: 24 }, (_, i): Nest => ({ x: 65 * Math.cos(i * Math.PI / 12), y: 65 * Math.sin(i * Math.PI / 12), worm: false })), shut = walk();
  assert.match((await goClear(shut.h, { x: 200, y: 0 }, { x: 0, y: 0 }, ring))!, /no way there keeps clear of the nest/);
  assert.equal(shut.to.length, 0);
  const water = walk(() => false);
  assert.match((await goClear(water.h, { x: -110, y: 290 }, { x: -289, y: 270 }, SOUTH))!, /could not go round the nest at .*stuck/);
  // from one ghost to the next past a nest: the rest waits for the next call
  assert.deepEqual(clearRun([{ x: -110, y: 290 }, { x: -105, y: 290 }, { x: -289, y: 270 }], SOUTH).length, 2);
});

test('second round, 4: build_ghosts, rebuild_losses and the call to a broken line all lead round the nest first', async () => {
  const far = { x: -289, y: 262 }, from = { x: -110, y: 290 };
  const g = ghosts([{ name: 'gun-turret', ...far }], { from });
  assert.equal((await g.call(far)).ok, true);
  assert.ok(g.walked.length > 1 && clearOf(g.walked, SOUTH, from) > 41);
  g.end();
  const s = setup([lost('pipe', far.x, far.y)], SOUTH), walked: Built[] = [];
  Object.assign(s.at, { x: -200, y: 200 });
  await s.scan(s.agent('mira'));
  s.clock.t += QUIET_MS;
  const me = { ...from }, h = { self: async () => ({ position: { ...me }, crafting: [], tick: 90_000 }), craft: async () => ({ ok: true }), nearby: async () => [], walkTo: async (p: Built) => { walked.push({ x: p.x, y: p.y }); Object.assign(me, { x: p.x, y: p.y }); return { ok: true, position: { ...me } }; },
    looks: { memory: new Memory(), combat: async () => ({ tick: 90_000, position: from, enemies: [], alerts: [] }), inventory: async () => ({ ok: true, value: [{ name: 'pipe', count: 50 }] }), changed: () => {} } };
  const build = (async (_: unknown, o: { entities: unknown[] }) => ({ ok: true, placed: o.entities.map((_e, index) => ({ index })), already: [], rotated: [], missing: {}, failed: [] })) as never;
  assert.equal((await rebuildTool(s.board, 'mira', build).run(h as never, { ...far, radius: 2 })).ok, true, JSON.stringify(await s.board.losses('mira', (b) => b.list)));
  assert.ok(walked.length > 1 && clearOf(walked, SOUTH, from) > 41);
  // the coded call to a broken line
  await s.board.losses('mira', (b) => { b.list = [{ ...lost('pipe', far.x, far.y), at: s.clock.t - 60_000, near: true } as Loss]; });
  const start = { x: -143, y: 288 }; // within the trip leash of far, and still a bow round the nest
  await s.board.standing('mira', { ...start, alive: true });
  walked.length = 0; Object.assign(me, start);
  const mender = lineMender({ board: s.board, agent: 'mira', hands: { ...h, releaseAll: async () => {} } as never, say: async () => {}, build, now: () => s.clock.t });
  await s.board.losses('mira', (b) => mender.judge(b));
  assert.match((await mender.step())!, /have just mended it/);
  assert.ok(walked.length > 1 && clearOf(walked, SOUTH, start) > 41);
  s.end();
});

test('second round, 5: a needed place at a nest stays refused on every call, until a loaded turret covers it', async () => {
  const at = { x: -240, y: 297 }, pipe = [{ name: 'pipe', ...at }];
  const needed = ghosts(pipe, { bookOf: { works: [{ name: 'pumpjack', x: -245, y: 297 }], turrets: [] } });
  assert.match((await needed.call(at, true)).reason, /no loaded gun turret or powered laser turret of ours stands within 18 tiles of it\. Next step: something of ours works there/);
  assert.match((await needed.call(at)).reason, /then rebuild\.$/, 'a dry run is no first call');
  const second = await needed.call(at);
  assert.equal(second.ok, false);
  assert.deepEqual(needed.built, []);
  needed.end();
  const covered = ghosts(pipe, { bookOf: { works: [{ name: 'pumpjack', x: -245, y: 297 }], turrets: [turret(-242, 290)] } });
  assert.equal((await covered.call(at)).ok, true);
  assert.equal(covered.built.length, 1);
  covered.end();
  // rebuild_losses: the same (a place where nothing works stays refused: test 4 above)
  const s = setup([lost('gun-turret', 20, -100)]);
  await s.scan(s.agent('mira'));
  s.clock.t += QUIET_MS;
  const { built, call } = callable(s), losses = s.board.losses.bind(s.board);
  s.board.losses = ((a: string, f: (b: LossBook) => unknown) => losses(a, (b) => f(Object.assign(b, { works: [{ name: 'stone-furnace', x: 25, y: -100 }] })))) as never;
  for (let i = 0; i < 2; i++) assert.equal((await call(20, -100)).ok, false);
  assert.equal(built.length, 0);
  await s.board.turretLooks('mira', [{ x: 20, y: -90, ammo: 10, tick: 2000 }]);
  s.clock.t += QUIET_MS;
  assert.equal((await call(20, -100)).ok, false); // uncovered until now: it counts as just fallen
  s.clock.t += QUIET_MS;
  const now = await call(20, -100);
  assert.equal(now.ok, true, now.reason);
  assert.equal(built.length, 1);
  s.end();
});

test('second round: a team run gives its tools the nests of the team', async () => {
  const s = setup([]), memory = new Memory(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nests-run-'));
  await executeRun({ agent: 'mira', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 3, team: true }, {
    model: new ScriptedModel([say('done')]), run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), board: s.board,
    connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory }) });
  assert.equal(nestTeam(memory)?.agent, 'mira');
  fs.rmSync(dir, { recursive: true, force: true });
  s.end();
});

// ----- the third round: several gaps, the turrets of a needed line, the cost -----

const POLES = Array.from({ length: 51 }, (_, i) => ({ name: 'small-electric-pole', x: i * 6, y: 0 }));
const within = (x: number, spans: number[][]) => spans.some(([a, b]) => x >= a! && x <= b!);
const cut = (parts: { name: string; x: number; y: number }[], ...spans: number[][]) => ({ gone: parts.filter((p) => within(p.x, spans)).map((p) => loss(p.name, p.x, p.y)), line: parts.filter((p) => !within(p.x, spans)) });
const ENDS = [{ name: 'steam-engine', x: 0, y: 3, status: 'working' }, { name: 'lab', x: 300, y: 3, status: 'working' }];

test('third round, 1: a line cut in two or three places is needed whole; a spur is not, however it is cut', () => {
  for (const [kind, parts] of [['poles', POLES], ['pipes', row('pipe', 0, 300, 0)], ['belts', row('transport-belt', 0, 300, 0)]] as const) {
    for (const spans of [[[90, 110]], [[90, 110], [190, 210]], [[40, 50], [90, 110], [190, 210]], [[0, 30], [190, 210]], [[0, 30], [270, 300]]]) {
      const { gone, line } = cut([...parts], ...spans), all = feeding(gone, saw([...ENDS, ...line]), book(gone));
      assert.equal(all.size, gone.length, `${kind} ${JSON.stringify(spans)}`);
      // one call that asks for one gap only: the other one is on the list
      const some = gone.filter((g) => g.x > 189);
      assert.equal(feeding(some, saw([...ENDS, ...line]), book(gone)).size, some.length, kind);
    }
    // nothing works at the far end: only what stands beside the machine is needed
    for (const spans of [[[90, 110]], [[90, 110], [190, 210]], [[0, 60]], [[2, 60]], [[2, 60], [190, 210]]]) {
      const { gone, line } = cut([...parts], ...spans), all = feeding(gone, saw([ENDS[0]!, { name: 'steam-engine', x: 4, y: 3, status: 'working' }, ...line]), book(gone));
      assert.deepEqual([...all].filter((g) => g.x > 19), [], `${kind} ${JSON.stringify(spans)}`);
    }
  }
  // a spur off a line that is itself cut twice: the line is needed, the spur is not
  const main = cut(row('pipe', 0, 300, 0), [90, 110], [190, 210]), spur = Array.from({ length: 60 }, (_, i) => ({ name: 'pipe', x: 150, y: i + 1 }));
  const off = spur.filter((p) => p.y >= 30 && p.y < 35).map((p) => loss('pipe', p.x, p.y)), gone = [...main.gone, ...off];
  const all = feeding(gone, saw([...ENDS, ...main.line, ...spur.filter((p) => p.y < 30 || p.y >= 35)]), book(gone));
  assert.deepEqual([all.size, off.some((o) => all.has(o))], [main.gone.length, false]);
  // two ways from one machine to the other, both cut
  const two = [...row('pipe', 0, 300, 0), ...[0, 300].flatMap((x) => Array.from({ length: 30 }, (_, i) => ({ name: 'pipe', x, y: -i - 1 }))), ...row('pipe', 0, 300, -30)], ring = cut(two, [140, 150]);
  assert.equal(feeding(ring.gone, saw([...ENDS, ...ring.line]), book(ring.gone)).size, 22);
  const one = ring.gone.filter((g) => g.y === 0), whole = [...ring.line, ...ring.gone.filter((g) => g.y !== 0)];
  assert.equal(feeding(one, saw([...ENDS, ...whole]), book(one)).size, 0, 'the other way still joins them');
});

test('third round, 2: a lost turret that covers a needed line is needed, whether that part is lost or stands; to exactly 18 tiles', () => {
  const need = (at: [number, number], spans: number[][], ends = ENDS, name = 'gun-turret') => { const { gone, line } = cut(POLES, ...spans), t = loss(name, at[0], at[1]), all = [t, ...gone]; return feeding(all, saw([...ends, ...line]), book(all)).has(t); };
  assert.equal(need([153, 4], [[150, 156]]), true);
  assert.equal(need([150, COVER_TILES], [[150, 150]]), true);
  assert.equal(need([150, COVER_TILES + 0.1], [[150, 150]]), false);
  assert.equal(need([120, 4], []), true, 'the whole line stands');
  assert.equal(need([120, 4], [[200, 210]]), true, 'the part beside it stands, the gap is elsewhere');
  assert.equal(need([120, 4], [], [ENDS[0]!]), false, 'a line to nowhere');
  assert.equal(need([120, 4], [[90, 110]], [ENDS[0]!]), false);
  assert.equal(need([153, 4], [[150, 156]], ENDS, 'stone-wall'), false);
  // beside a spur that stands, 25 tiles off the line
  const spur = Array.from({ length: 10 }, (_, i) => ({ name: 'small-electric-pole', x: 150, y: 6 * (i + 1) })), t = loss('gun-turret', 152, 40);
  assert.equal(feeding([t], saw([...ENDS, ...POLES, ...spur]), book([t])).size, 0);
});

test('third round, 2: poles 150 and 156 and the turret at 153, 4 lost at a nest: the first call says why, the second builds nothing; the lone turret at -36, -152 stays refused', async () => {
  const s = setup([lost('small-electric-pole', 150, 0), lost('small-electric-pole', 156, 0), lost('gun-turret', 153, 4), lost('gun-turret', -36, -152)], [{ x: 153, y: 50, worm: false }, { x: -36, y: -190, worm: false }]);
  Object.assign(s.at, { x: 60, y: -70 }); // near enough to all of them
  await s.scan(s.agent('mira', looked([{ x: 153, y: 50, worm: false }, { x: -36, y: -190, worm: false }], saw([...ENDS, ...cut(POLES, [150, 156]).line]))));
  s.clock.t += QUIET_MS;
  const { built, call } = callable(s);
  const first = await call(153, 4);
  assert.equal(first.ok, false);
  assert.match(first.reason, /^gun-turret at 153, 4 left alone: a spawner at 153, 50 is 46 tiles from it, and no loaded gun turret or powered laser turret of ours stands within 18 tiles of it. .*Do not call again for it before then\.$/);
  assert.equal((await call(153, 4)).ok, false);
  assert.deepEqual(built, []);
  for (let i = 0; i < 4; i++) assert.equal((await call(-36, -152)).ok, false, `call ${i + 1}`);
  assert.equal(built.length, 0);
  s.end();
});

test('third round, 3: needed turrets left at a nest are said once for the nest; one that nothing needs is not, and is not called needed', async () => {
  const nests: Nest[] = [{ x: 153, y: 50, worm: false }], alerts = [lost('gun-turret', 141, 4), lost('gun-turret', 153, 4), lost('gun-turret', 165, 4), lost('gun-turret', 153, 90)], s = setup(alerts, nests);
  Object.assign(s.at, { x: 150, y: 0 });
  const mira = s.agent('mira', looked(nests, saw([...ENDS, ...POLES])));
  await s.scan(mira);
  const said = await s.said();
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0]!, /^Lost near the nest at 153, 50: 1 gun-turret round 141, 4; 1 gun-turret round 153, 4; 1 gun-turret round 165, 4\. Something of ours works there/);
  alerts.push(lost('gun-turret', 147, 6, 200));
  await s.scan(mira); await s.scan(s.agent('kit', looked(nests)));
  assert.equal((await s.said()).length, 1);
  s.end();
  // with a pipe nothing needs at the same nest: one message, each named for what it is
  const at = { why: 'nest', x: 153, y: 50, what: '' } as const, b = book([loss('gun-turret', 153, 4, { leave: { ...at, needed: true } }), loss('pipe', 153, 90, { leave: { ...at } })]);
  const both = newlyLeft(b);
  assert.equal(both.length, 1);
  assert.match(both[0]!, /1 gun-turret round 153, 4\. Something of ours works there.* Lost to the nest at 153, 50: 1 pipe round 153, 90\. Nobody rebuilds it/);
  assert.deepEqual(newlyLeft(b), []);
});

// ----- the fourth round: needed turrets are neither far nor lone -----

test('fourth round, 1: the turret at -326, 310, 48 tiles beyond the last noted one and 9 from a working pumpjack, is a job; the one at -36, -152 stays refused', () => {
  const last = { ...turret(-278, 310) }, anchors = [{ name: 'stone-furnace', x: 0, y: 100 }], oil = saw([{ name: 'pumpjack', x: -320.5, y: 302.5, status: 'working' }]);
  const judged = (l: Marked, memory: Memory) => { const b = book([l], { turrets: [...LINE, last], anchors }); noteFeeds(b, [], memory, new Set()); judgePlaces(b, []); return claimGroup(b, 'mira', { x: -15, y: -1 })?.length; };
  const there = loss('gun-turret', -326, 310);
  assert.equal(judged(there, oil), 1);
  assert.equal(there.leave, undefined);
  assert.equal(judged(loss('gun-turret', -326, 310), new Memory()), undefined, 'nobody knows the pumpjack');
  const lonely = loss('gun-turret', -36, -152);
  assert.equal(judged(lonely, oil), undefined);
  assert.equal(lonely.leave?.why, 'far');
  // the team's own notes on what works do as well
  const b = book([there], { turrets: [...LINE, last], anchors, works: [{ name: 'pumpjack', x: -320.5, y: 302.5 }] });
  assert.equal(keepOff(b, { ...there, feeds: false }, []), undefined);
});

test('fourth round, 2: a turret beside a pole line between a steam engine and a lab, with no building near, is not written off, and is built only once a loaded turret covers it', async () => {
  const nests: Nest[] = [{ x: 153, y: 50, worm: false }], s = setup([lost('gun-turret', 153, 4), lost('gun-turret', 153, 60)], nests, false);
  Object.assign(s.at, { x: 150, y: 0 });
  const open = async () => (await s.board.losses('mira', (b) => b.list as Marked[])).map((l) => [l.y, !!l.lone, !!l.anchored]);
  // an agent that knows other buildings but not the line writes both off; one that knows the line takes that back, off its screen too
  const kit = s.agent('kit', looked(nests, saw([{ name: 'stone-furnace', x: 0, y: 200 }])));
  await s.scan(kit); await s.scan(kit); // the first read lists them, the second looks at their places
  assert.deepEqual(await open(), [[4, true, false], [60, true, false]]);
  await s.scan(s.agent('mira', looked(nests, saw([...ENDS, ...POLES]))));
  assert.deepEqual(await open(), [[4, false, true], [60, true, false]]);
  await s.scan(kit);
  assert.deepEqual(await open(), [[4, false, true], [60, true, false]]);
  s.clock.t += QUIET_MS;
  const { built, call } = callable(s);
  assert.equal((await call(153, 4)).ok, false);
  assert.equal((await call(153, 4)).ok, false);
  await s.board.turretLooks('mira', [{ x: 153, y: -6, ammo: 10, tick: 2000 }]);
  s.clock.t += QUIET_MS;
  assert.equal((await call(153, 4)).ok, false); // uncovered until now: it counts as just fallen
  s.clock.t += QUIET_MS;
  const now = await call(153, 4);
  assert.equal(now.ok, true, now.reason);
  assert.deepEqual(built, [{ x: 153, y: 4 }]);
  s.end();
});

test('fourth round, 3: a lost flamethrower turret is listed, also beside one that stands, and rebuild_losses places it the way it faced', async () => {
  const alerts = [{ ...lost('flamethrower-turret', -306, 85.5), direction: 12 }], s = setup(alerts, [], false);
  Object.assign(s.at, { x: -290, y: 80 });
  // the one beside it is seen after the loss: it does not stand on the spot
  const memory = new Memory();
  memory.remember('around', 'a', { entities: [{ name: 'flamethrower-turret', position: { x: -304, y: 85.5 } }] }, { tick: 900, wall: 0 });
  const mira = s.agent('mira', looked([], memory));
  await s.scan(mira); await s.scan(mira);
  assert.deepEqual(await s.listed(), ['1 flamethrower-turret round -306, 86']);
  s.clock.t += QUIET_MS;
  assert.match((await mira.tracker.job())!, /1 flamethrower-turret/);
  const { entries, call } = callable(s);
  const r = await call(-306, 85.5);
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(entries, [{ name: 'flamethrower-turret', x: -306, y: 85.5, direction: 'west' }]);
  s.end();
  // one that faced between two straight ways keeps that; one whose facing nobody knows is not guessed
  assert.equal(planOf([loss('flamethrower-turret', 0, 0.5, { direction: 2 })]).entries[0]!.direction, 'east');
  assert.equal(planOf([loss('flamethrower-turret', 0, 0.5, { direction: 14 })]).entries[0]!.direction, 'north');
  const blind = loss('flamethrower-turret', 0, 0.5);
  assert.deepEqual(planOf([blind]), { entries: [], of: [], unknown: [blind] });
  assert.equal(unknownLine(blind), 'flamethrower-turret at 0, 0.5');
});

/** The stronghold in the west: guns and flamethrower turrets, nothing that works near. */
const FIRE = [[-306, 85.5], [-282, 85.5]].map(([x, y]) => ({ name: 'flamethrower-turret', x: x!, y: y! })), GUNS = [[-306, 90], [-285, 90]] as const;

test('fourth round, 4: guns round flamethrower turrets, standing or lost, are not written off; after two falls or beside a nest they are needed', () => {
  const far = { name: 'stone-furnace', x: 0, y: 100 }, nest: Nest[] = [{ x: -295, y: 133, worm: false }];
  const judged = (flames: 'stand' | 'lost' | 'none', o: Partial<Marked>, nests: Nest[] = []) => {
    const guns = GUNS.map(([x, y]) => loss('gun-turret', x, y, { at: 9_990_000, ...o })), down = flames === 'lost' ? FIRE.map((f) => loss(f.name, f.x, f.y, { at: 9_990_000, ...o })) : [];
    const b = book([...guns, ...down]), memory = saw([far, ...(flames === 'stand' ? FIRE : [])]);
    noteLosses(b, { tick: 1000, position: { x: -290, y: 90 }, lost: [], hot: [], places: b.list.map(({ name, x, y }) => ({ name, x, y, stands: false, ends: [] })) }, memory);
    noteFeeds(b, nests, memory, new Set());
    judgePlaces(b, nests);
    return (b.list as Marked[]).map((l) => (l.lone ? 'lone' : l.leave ? `${l.leave.why}${l.leave.needed ? ' needed' : ''}` : 'job'));
  };
  const twice = { falls: [9_500_000, 9_900_000], hitAt: 9_900_000 };
  assert.deepEqual(judged('none', {}), ['lone', 'lone']);
  assert.deepEqual(judged('stand', {}), ['job', 'job']);
  assert.deepEqual(judged('stand', twice), ['again needed', 'again needed']);
  assert.deepEqual(judged('stand', {}, nest), ['nest needed', 'nest needed']);
  assert.deepEqual(judged('lost', {}), ['job', 'job', 'job', 'job']);
  assert.deepEqual(judged('lost', twice), Array(4).fill('again needed'));
  assert.deepEqual(judged('lost', {}, nest), Array(4).fill('nest needed'));
  // to exactly 18 tiles
  const at = (d: number) => { const t = loss('gun-turret', -306, 85.5 + d); return feeding([t], saw([far, ...FIRE]), book([t])).size; };
  assert.deepEqual([at(COVER_TILES), at(COVER_TILES + 0.1)], [1, 0]);
});

test('fourth round, 4: crude pipes to a flamethrower turret are a needed line, from one turret to the next too; a spur beside them is not', () => {
  const pump = { name: 'pumpjack', x: -340, y: 86, status: 'working' }, a = { name: 'flamethrower-turret', x: -306, y: 85.5 }, c = { ...a, x: -290 };
  const line = [...row('pipe', -338, -308, 86), ...row('pipe', -304, -292, 86)], spur = Array.from({ length: 30 }, (_, i) => ({ name: 'pipe', x: -300, y: 87 + i }));
  const feeds = (x1: number, x2: number, things: { name: string; x: number; y: number; status?: string }[], more: Marked[] = []) => {
    const gone = [...line.filter((p) => p.x >= x1 && p.x <= x2).map((p) => loss(p.name, p.x, p.y)), ...more];
    return feeding(gone, saw([...things, ...line.filter((p) => p.x < x1 || p.x > x2)]), book(gone));
  };
  assert.equal(feeds(-320, -318, [pump, a, c]).size, 3);
  assert.equal(feeds(-299, -297, [pump, a, c]).size, 3, 'behind the first turret');
  assert.equal(feeds(-320, -318, [pump]).size, 0, 'no turret at the end');
  assert.equal(feeds(-294, -292, [pump, a], [loss(c.name, c.x, c.y)]).size, 4, 'the turret is lost with its pipes');
  const off = spur.filter((p) => p.y > 100 && p.y < 104).map((p) => loss('pipe', p.x, p.y));
  assert.equal(feeds(0, 0, [pump, a, c, ...spur.filter((p) => p.y <= 100 || p.y >= 104)], off).size, 0);
  // a gun beside such a line, far from the turrets
  const gun = loss('gun-turret', -330, 90);
  assert.equal(feeds(0, 0, [pump, a, c], [gun]).size, 1);
});

/** A long game's memory: 260,000 things seen, most of them belts, pipes and poles, and working machines among them. */
const longGame = () => {
  const m = new Memory(), names = ['transport-belt', 'pipe', 'small-electric-pole', 'transport-belt', 'inserter', 'stone-furnace', 'transport-belt', 'pipe', 'stone-wall', 'iron-chest'];
  for (let i = 0; i < 260_000; i++) { const x = (i % 520) * 2 - 700, y = Math.floor(i / 520) * 2 - 700, name = names[(i + Math.floor(i / 520)) % 10]!; m.remember('at', `${x},${y}`, { name, position: { x, y }, ...(name === 'stone-furnace' && x < 300 ? { status: 'working' } : {}) }, { tick: 5, wall: 0 }); }
  for (const p of [...POLES, ...row('pipe', 0, 300, 1001), ...row('transport-belt', 0, 300, 1003)]) m.remember('at', `line ${p.name} ${p.x}`, { name: p.name, position: { x: p.x + 0.5, y: p.y < 500 ? 1000 : p.y } }, { tick: 5, wall: 0 });
  return looked([{ x: 150, y: 1050, worm: false }], m);
};
/** How many times longer than one plain pass over as many facts, both the best of five runs in turn: a busy machine slows both. */
const passes = (f: () => void) => {
  const plain = () => { const m = new Map<string, { x: number; y: number }>(); for (let i = 0; i < 260_000; i++) m.set(`${i % 520},${i}`, { x: i % 520, y: i }); return m.size; };
  const ms = (g: () => unknown) => { const t = performance.now(); g(); return performance.now() - t; };
  let own = Infinity, one = Infinity;
  for (let i = 0; i < 5; i++) { one = Math.min(one, ms(plain)); own = Math.min(own, ms(f)); }
  return { own, one, times: own / one };
};

test('third round, 4: the notes on 60 losses in a memory of 260,000 facts take less than two plain passes over them', (t) => {
  const memory = longGame(), nests: Nest[] = [{ x: 150, y: 1050, worm: false }];
  const list = Array.from({ length: 60 }, (_, i) => loss(['pipe', 'transport-belt', 'small-electric-pole', 'gun-turret'][i % 4]!, 120 + i, 1000 + (i % 4)));
  const flames = list.map((l, i) => (i % 8 === 3 ? loss('flamethrower-turret', l.x, l.y) : l));
  for (const [what, of] of [['guns', list], ['guns and flamethrower turrets', flames]] as const) {
    const { own, one, times } = passes(() => noteFeeds(book(of.map((l) => ({ ...l }))), nests, memory, new Set()));
    t.diagnostic(`${what}: ${Math.round(own)} ms, ${times.toFixed(1)} plain passes of ${Math.round(one)} ms`);
    assert.ok(times < 2, `${what}: ${own} ms, ${times} plain passes`);
  }
});

test('third round, 4: the gap job with 700 ghosts holds the board lock for less than 100 ms', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-cost-')), memory = longGame(), real = new Board(dir);
  new TeamNests(dir).add(memory, 100);
  const ps = Array.from({ length: 700 }, (_, i) => ({ name: 'pipe', type: 'pipe', x: (i % 70) * 10 - 200, y: 1000 + Math.floor(i / 70) * 10, direction: 0 }));
  let held = 0, clock = 1_000_000;
  const board = { dir, message: async () => ({}) as never, orders: async () => [] as never, losses: (async (a: string, f: (b: LossBook) => unknown) => real.losses(a, (b) => { const t0 = performance.now(), r = f(b); held = Math.max(held, performance.now() - t0); return r; })) as never };
  const s = ghostSweep({ now: () => clock, agent: 'otto', memory, board, trouble: () => false, hands: { self: async () => ({ position: { x: 0, y: 1000 }, opened: 'none', cursor: null }), combat: async () => ({ tick: 200, alerts: [], enemies: [] }) as never, bag: async () => ({ pipe: 700 }), look: async () => ps as never } });
  await s.job(); clock += 100_000;
  const t0 = performance.now(), job = await s.job();
  t.diagnostic(`lock ${held.toFixed(1)} ms, whole step ${Math.round(performance.now() - t0)} ms`);
  assert.ok(job, 'the ones far from the nest are jobs');
  assert.ok(held < 100, `${held} ms`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a death, the kinds seen and a nest, put in one after the other: all three stay in the file', async () => {
  const s = setup([]), died = new Memory(), look = new Memory();
  died.remember(DEATH_KIND, 'me', { tick: 1000, at: { x: 500, y: 500 }, enemies: { 'medium-spitter': 3 }, cause: '', corpse: null }, { tick: 1000, wall: 0 });
  await s.board.losses('kit', (b) => new TeamNests(s.dir).add(died, 1000, { agent: 'kit', book: b }));
  new TeamNests(s.dir).addKinds({ 'medium-spitter': 1000 }, 1000);
  look.remember('threats', 'me', { lines: [], radius: 320, nests: NORTH }, { tick: 1100, wall: 0 });
  await s.board.losses('otto', (b) => new TeamNests(s.dir).add(look, 1100, { agent: 'otto', book: b }));
  const kept = new TeamNests(s.dir);
  assert.deepEqual(kept.deaths().map(({ x, y }) => ({ x, y })), [{ x: 500, y: 500 }]);
  assert.deepEqual(kept.kinds(), { 'medium-spitter': 1000 });
  assert.equal(kept.list().length, NORTH.length);
  s.end();
});

test("a kind a teammate saw later than this agent's own last sight stays; one from after now is another game's", async () => {
  const s = setup([]), memory = new Memory(), mine = {};
  useNests(memory, s.board, 'kit');
  new TeamNests(s.dir).addKinds({ 'medium-spitter': 1000 }, 1000);
  noteKinds(mine, { tick: 500, surface: 'nauvis', enemies: [{ name: 'small-biter', kind: 'unit', count: 1, nearest: { x: 9, y: 9 }, distance: 9 }] });
  await keepKinds(memory, mine, async () => 1200);
  assert.deepEqual(new TeamNests(s.dir).kinds(), { 'medium-spitter': 1000, 'small-biter': 500 });
  assert.deepEqual(seenKinds(mine, 'nauvis').sort(), ['medium-spitter', 'small-biter']);
  assert.equal(noClearing(memory, 1000), true, 'exactly at the tick it was seen');
  assert.equal(noClearing(memory, 999), false);
  s.end();
});

test('once clear_nest refuses every nest the next step does not name it', () => {
  const place = (noClear: boolean) => {
    const b = book([loss('gun-turret', 20, -100)]);
    return sortOut(b, 'kit', b.list as Marked[], NORTH, undefined, noClear).left!;
  };
  assert.match(place(false), /Next step: clear_nest with/);
  assert.match(place(true), /Next step: move gun turrets forward/);
  assert.doesNotMatch(place(true), /clear_nest/);
});

test('the kinds of enemies seen are kept with the nests of the surface and known again after a restart; a file without them reads as before', async () => {
  const s = setup([]), file = path.join(s.dir, 'nests.json');
  fs.writeFileSync(file, JSON.stringify({ tick: 10, nests: NORTH, gone: [] })); // as the version before wrote it
  const memory = new Memory(), first = {};
  useNests(memory, s.board, 'kit');
  noteKinds(first, { tick: 100, surface: 'nauvis', enemies: [{ name: 'medium-spitter', kind: 'unit', count: 1, nearest: { x: 9, y: 9 }, distance: 9 }] });
  await keepKinds(memory, first, async () => 100);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { tick: 10, nests: NORTH, gone: [], kinds: { 'medium-spitter': 100 } });
  const restarted = {};
  await keepKinds(memory, restarted, async () => 150);
  assert.deepEqual(seenKinds(restarted, 'nauvis'), ['medium-spitter']);
  new TeamNests(s.dir).add(looked([NORTH[0]!]), 200);
  assert.deepEqual(new TeamNests(s.dir).kinds(), { 'medium-spitter': 100 }, 'a look keeps them');
  noteKinds(restarted, { tick: 50, surface: 'nauvis', enemies: [] });
  assert.deepEqual(seenKinds(restarted, 'nauvis'), [], 'another game: its clock is behind');
  s.end();
});

// ----- build_ghosts where one of the team was killed or things of ours fell -----
const belt = (x: number, y: number) => ({ name: 'transport-belt', x, y });
const killed = (g: { dir: string; real: Board }, at: Built, agoMinutes = 15) => {
  const m = new Memory(), now = 1_000_000;
  m.remember(DEATH_KIND, 'me', { tick: now - agoMinutes * 3600, at, enemies: { 'medium-biter': 9 }, cause: '', corpse: null }, { tick: now, wall: 0 });
  return g.real.losses('mira', (b) => new TeamNests(g.dir).add(m, now, { agent: 'mira', book: b }));
};
/** A destroyed thing on the team's list, at this many minutes before now. */
const fell = (x: number, y: number, ago: number, o: Partial<Marked> = {}) => loss('stone-wall', x, y, { at: Date.now() - ago * 60_000, ...o });

test('ghosts where a teammate was killed are left out with number, place and reason, the others are built; named again they are built too', async () => {
  const HERE = { x: 60, y: 0 }, g = ghosts([belt(0, 0), belt(1, 0), belt(60, 0), belt(61, 0), belt(62, 0)], { nests: [], from: { x: 0, y: 5 } });
  await killed(g, { x: 70, y: 0 });
  const dry = await g.call(HERE, true);
  assert.match(dry.left_alone!, /and 2 more left alone/, 'a dry run says it too');
  const first = await g.call(HERE) as { ok: boolean; left_alone?: string; ghosts_left?: number };
  assert.equal(first.ok, true);
  assert.deepEqual(g.built, [[{ x: 0, y: 0 }, { x: 1, y: 0 }]]);
  assert.equal(first.ghosts_left, 0);
  assert.match(first.left_alone!, /^transport-belt at 60, 0 and 2 more left alone: mira was killed by biters 15 min ago at 70, 0, 10 tiles from it\. Next step: .* call build_ghosts again with x 60, y 0 within 10 minutes/);
  const second = await g.call(HERE);
  assert.equal(second.ok, true, second.reason);
  assert.deepEqual(g.built[1]!.map((p) => p.x).sort(), [60, 61, 62]);
  assert.match(second.warning!, /^a dangerous place: mira was killed .* Built because you called again/);
  g.end();
});

test('a second call for another place, or after 10 minutes, does not build at the place of the death; the reason comes again after that time', async () => {
  const g = ghosts([belt(60, 0)], { nests: [], from: { x: 0, y: 5 } });
  await killed(g, { x: 70, y: 0 });
  assert.match((await g.call({ x: 49, y: 0 })).reason, /Next step/);
  assert.match((await g.call({ x: 49, y: 0 })).reason, /As you were told/, '11 tiles off: another place');
  g.clock.tick += ASKED_TICKS;
  assert.match((await g.call({ x: 60, y: 0 })).reason, /Next step/, 'told too long ago');
  g.clock.tick += ASKED_TICKS - 1;
  assert.equal((await g.call({ x: 50, y: 0 })).ok, true, '10 tiles off, one tick before the time is over');
  g.end();
});

test('ghosts where the team lost buildings in the last 20 minutes are left out, unless a loaded turret covers the place or a machine of ours stands there', async () => {
  const at = { x: 60, y: 0 }, call = async (list: Marked[], bookOf: Partial<LossBook> = {}) => { const g = ghosts([belt(60, 0)], { nests: [], from: { x: 0, y: 5 }, list, bookOf }), r = await g.call(at); g.end(); return r; };
  assert.match((await call([fell(64, 0, 6), fell(70, 0, 9), fell(200, 0, 1)])).reason, /^transport-belt at 60, 0 left alone: the team lost 2 buildings round 64, 0, the last 6 min ago, and no loaded turret stands within 18 tiles of it/);
  assert.equal((await call([fell(64, 0, CALM_MS / 60_000)])).ok, true, 'quiet for 20 minutes');
  assert.equal((await call([fell(85, 0, 1)])).ok, true, '25 tiles off');
  assert.equal((await call([fell(84, 0, 1)])).ok, false, '24 tiles off');
  assert.equal((await call([fell(64, 0, 6)], { turrets: [turret(60, 10)] })).ok, true, 'a loaded turret covers it');
  assert.equal((await call([fell(64, 0, 6)], { works: [{ name: 'electric-mining-drill', x: 60, y: 10 }] })).ok, true, 'the base itself');
});

test('several dangerous places in one call: each is named with its number, and the next call for the rest does not name one of them', async () => {
  const g = ghosts([belt(0, 0), belt(30, 0), ...[60, 61].map((x) => belt(x, 0)), belt(-70, 0)], { nests: [], from: { x: 0, y: 5 }, list: [fell(-75, 0, 3)] });
  await killed(g, { x: 80, y: 0 });
  const r = await g.call({ x: 0, y: 0 });
  assert.match(r.left_alone!, /^transport-belt at 60, 0 and 1 more left alone: mira was killed .*; 1 more near -70, 0: the team lost 1 building round -75, 0/);
  assert.deepEqual(g.built[0]!.map((p) => p.x), [0, 30]);
  g.end();
});

test('a place reached only past a nest: left with the reason, also when just that place is named again', async () => {
  const ring = Array.from({ length: 24 }, (_, i): Nest => ({ x: 200 + 65 * Math.cos(i * Math.PI / 12), y: 65 * Math.sin(i * Math.PI / 12), worm: false }));
  const g = ghosts([belt(200, 0)], { nests: ring, from: { x: 0, y: 0 } });
  assert.match((await g.call({ x: 200, y: 0 })).reason, /^transport-belt at 200, 0 left alone: no way there from 0, 0 keeps clear of the nest/);
  assert.deepEqual(g.built, []);
  const r = await g.call({ x: 200, y: 0 });
  assert.equal(r.ok, false);
  assert.deepEqual(g.built, []);
  g.end();
});

test('fifth round: an unneeded substation or gun-turret ghost in reach of a nest is refused without cover, and built under a loaded gun turret or a powered laser', async () => {
  const at = { x: -240, y: 297 };
  for (const name of ['substation', 'gun-turret']) {
    for (const [what, bookOf, ok] of [
      ['no cover', { turrets: [] }, false],
      ['a machine alone', { works: [{ name: 'pumpjack', x: -245, y: 297 }], turrets: [] }, false],
      ['a laser without power', { turrets: [], lasers: [{ x: -242, y: 290, tick: 1, power: false }] }, false],
      ['a loaded gun turret', { turrets: [turret(-242, 290)] }, true],
      ['a powered laser', { turrets: [], lasers: [{ x: -242, y: 290, tick: 1, power: true }] }, true],
    ] as const) {
      const g = ghosts([{ name, ...at }], { bookOf: bookOf as never });
      const out = await g.call(at);
      assert.equal(out.ok, ok, `${name}, ${what}: ${out.reason}`);
      assert.equal(g.built.length, ok ? 1 : 0, `${name}, ${what}`);
      if (!ok && what === 'no cover') assert.match(out.reason, /no loaded gun turret or powered laser turret of ours stands within 18 tiles of it/);
      g.end();
    }
  }
});

test('a laser seen powered before the outage that is on is no cover; seen at or after it, it is', async () => {
  const at = { x: -240, y: 297 };
  for (const [tick, ok] of [[1, false], [2, true], [3, true]] as const) {
    const g = ghosts([{ name: 'substation', ...at }], { bookOf: { turrets: [], outage: 2, lasers: [{ x: -242, y: 290, tick, power: true }] } as never });
    const out = await g.call(at);
    assert.equal(out.ok, ok, `seen at ${tick}: ${out.reason}`);
    assert.equal(g.built.length, ok ? 1 : 0, `seen at ${tick}`);
    g.end();
  }
});
