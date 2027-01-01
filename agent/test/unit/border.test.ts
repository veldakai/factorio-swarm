// The border: what the report counts, where the next gun goes, and the standing duty of the combat role (an hour simulated, orders, count 0).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { borderCount, borderOf, borderText, gunPlaces, Survey, toCloud, EDGE_TILES, PLACE_FAR, PLACE_NEAR, PLACE_REACH, type BorderRead } from '../../src/border.ts';
import { GUN_RANGE } from '../../src/artillery-cover.ts';
import { CombatLoop, CALLS_AN_HOUR, CHECK_MS, SCOUT_MS, UNSEEN_MS, type CombatDeps, type CombatJob } from '../../src/combat.ts';
import { Board, type CombatRole } from '../../src/board.ts';
import { runCharter, type DriverOptions } from '../../src/driver.ts';
import { say, ScriptedModel } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { hasArtillery, lookTargets } from '../../src/threats-tool.ts';
import { createTracer } from '../../src/trace.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { fakeHands } from './helpers.ts';

const spawner = (x: number, y = 0) => ({ x, y, worm: false });
/** The cloud over the chunks 0 to 4: its edge is at x = 160. */
const CLOUD = [0, 1, 2, 3, 4].map((cx) => ({ cx, cy: 0, p: 5 }));
const read = (o: Partial<BorderRead> = {}): BorderRead => ({ nests: [], own: [{ x: 0, y: 0, n: 3 }], polluted: CLOUD, turrets: [], from: { x: 0, y: 0 }, ports: [], guns: [], ...o });

test('counted: spawners in the cloud and up to 100 tiles from its edge, no worms, none farther', () => {
  assert.equal(toCloud({ x: 150, y: 10 }, CLOUD), 0);
  assert.equal(toCloud({ x: 160 + EDGE_TILES, y: 10 }, CLOUD), EDGE_TILES);
  const b = borderOf(read({ nests: [spawner(150), spawner(160 + EDGE_TILES), spawner(161 + EDGE_TILES), { x: 155, y: 0, worm: true }] }));
  assert.deepEqual([b.inCloud, b.near], [1, 1]);
  assert.deepEqual([borderOf(read({ polluted: [], nests: [spawner(10)] })).near, borderOf(read()).inCloud], [0, 0]);
});

test('groups: nearest to our machines first, with direction and place; covered up to 224 tiles from a gun', () => {
  const b = borderOf(read({ nests: [spawner(240), spawner(100, 5), spawner(110, 5)], guns: [{ x: 240 - GUN_RANGE, y: 0 }] }));
  assert.deepEqual(b.groups.map((g) => [g.x, g.spawners, g.direction, g.inCloud, g.covered]), [[100, 2, 'east', true, true], [240, 1, 'east', false, true]]);
  assert.deepEqual([b.covered, b.guns], [3, [{ x: 16, y: 0, spawners: 3 }]]);
  assert.equal(borderOf(read({ nests: [spawner(240)], guns: [{ x: 239 - GUN_RANGE, y: 0 }] })).covered, 0);
});

test('places: nearest nest 80 to 115 tiles off, the most uncovered spawners first, at most 3 and not beside each other', () => {
  const nests = [spawner(0), spawner(0, 30)];
  const at = (x: number) => gunPlaces([{ x, y: 0 }], nests, []).length;
  assert.deepEqual([PLACE_NEAR - 1, PLACE_NEAR, PLACE_FAR, PLACE_FAR + 1].map(at), [0, 1, 1, 0]);
  assert.equal(gunPlaces([{ x: 100, y: 0 }], [spawner(0), spawner(100 - PLACE_REACH), spawner(99 - PLACE_REACH)], [])[0]!.reaches, 2);
  // a worm keeps a gun off as a spawner does, and is not counted
  assert.equal(gunPlaces([{ x: 100, y: 0 }], [spawner(0), { x: 60, y: 0, worm: true }], []).length, 0);
  const far = [spawner(0), spawner(1000), spawner(1010), spawner(2000), spawner(3000)];
  const ports = [{ x: 100, y: 0 }, { x: 900, y: 0 }, { x: 900, y: 40 }, { x: 1900, y: 0 }, { x: 2900, y: 0 }];
  assert.deepEqual(gunPlaces(ports, far, []).map((p) => [p.x, p.reaches]), [[900, 2], [100, 1], [1900, 1]]);
  assert.deepEqual(gunPlaces(ports, far, [{ x: 1000, y: 0 }]).map((p) => p.x), [100, 1900, 2900]); // what a gun has is no reason for another
});

test('no fitting roboport: the first step is one, toward the nearest nest; unread ones are said and none is called missing', () => {
  const nests = [spawner(200)];
  assert.match(borderText(borderOf(read({ nests, ports: [{ x: 40, y: 0 }] })), 0), /First step: no roboport of ours stands 80 to 115 tiles .*\(the nearest to the nest at 200, 0 is at 40, 0, 160 tiles\): build one with power about 100 tiles/);
  const blind = borderText(borderOf(read({ nests, ports: undefined, guns: undefined, unread: 'our roboports and guns could not be read: busy' })), 0);
  assert.match(blind, /How many a gun of ours reaches is not known \(our roboports and guns could not be read: busy\)/);
  assert.match(blind, /First step: look_robots/);
  assert.doesNotMatch(blind, /no roboport of ours|In range of a gun/);
  // one window read, the one beside it not: a gun may stand there, so no second one is proposed
  const half = borderOf(read({ nests, ports: [{ x: 100, y: 0 }], guns: [], unread: 'busy' }));
  assert.deepEqual([half.places, half.lacksPort], [[], undefined]);
  assert.equal(borderOf(read({ nests, ports: [{ x: 40, y: 0 }], guns: [], unread: 'busy' })).lacksPort, undefined);
});

/** What a window round aim shows of a whole map: 320 tiles to each side. */
const windowOn = (map: Partial<BorderRead>, aim: { x: number; y: number }, half = 320): BorderRead => {
  const box = { left_top: { x: aim.x - half, y: aim.y - half }, right_bottom: { x: aim.x + half, y: aim.y + half } }, m = read(map);
  const on = (p: { x: number; y: number }) => p.x >= box.left_top.x && p.x < box.right_bottom.x && p.y >= box.left_top.y && p.y < box.right_bottom.y;
  return { ...m, from: aim, box, nests: m.nests.filter(on), own: m.own.filter(on), ports: m.ports!.filter(on), guns: m.guns!.filter(on),
    polluted: m.polluted.filter((c) => (c.cx + 1) * 32 > box.left_top.x && c.cx * 32 < box.right_bottom.x && (c.cy + 1) * 32 > box.left_top.y && c.cy * 32 < box.right_bottom.y) };
};
const chunks = (x1: number, y1: number, x2: number, y2: number) => { const l = []; for (let cx = x1; cx <= x2; cx++) for (let cy = y1; cy <= y2; cy++) l.push({ cx, cy, p: 5 }); return l; };
/** Windows until nothing is unseen. */
const covered = (map: Partial<BorderRead>, most: number) => {
  const s = new Survey(), aims: { x: number; y: number }[] = [];
  for (let i = 0; i < most; i++) { const aim = s.next(i) ?? { x: 0, y: 0 }; aims.push(aim); s.add(i, windowOn(map, aim)); if (!s.all()!.unseen!.length) break; }
  return { s, aims, b: borderOf(s.all()!) };
};

test('the cloud ends at x 288, the window at 320, a nest stands at 330: the side is named, 0 is not called safe, the next window finds it', () => {
  const map = { polluted: chunks(0, 0, 8, 0), nests: [spawner(330, 10)] }, s = new Survey();
  assert.equal(s.next(0), undefined); // the middle of the base
  s.add(0, windowOn(map, { x: 0, y: 0 }));
  const b = borderOf(s.all()!);
  assert.deepEqual([b.inCloud, b.near, b.unseen], [0, 0, ['east']]);
  assert.equal(borderCount(b, 0), '0 spawners in the pollution cloud, 0 more within 100 tiles of its edge (seen 0 min ago). Not looked at yet: east; nobody knows whether it is safe there. Nests under fog that none of us saw are not counted.');
  s.add(1, windowOn(map, s.next(1)!));
  const next = borderOf(s.all()!);
  assert.deepEqual([next.inCloud, next.near, next.unseen], [0, 1, []]);
  assert.doesNotMatch(borderCount(next, 1), /Not looked at/);
});

test('a cloud cut by the window with no nest inside: the sides are named, and it is followed to its end', () => {
  const map = { polluted: chunks(0, -3, 30, 12), nests: [spawner(1050)] }, one = new Survey();
  one.add(0, windowOn(map, { x: 0, y: 0 }));
  const b = borderOf(one.all()!);
  assert.equal(b.inCloud + b.near, 0);
  assert.ok(b.unseen.includes('east') && b.unseen.includes('south') && !b.unseen.includes('north') && !b.unseen.includes('west'), b.unseen.join());
  const all = covered(map, 12);
  assert.deepEqual([all.b.near, all.b.unseen], [1, []]);
});

test('a base of 1400 by 1250 tiles with a cloud round it: every window brings something, the first ones are kept, and then the oldest comes again', (t) => {
  const own = chunks(-22, -20, 21, 19).map((c) => ({ x: c.cx * 32 + 16, y: c.cy * 32 + 16, n: 1 })), polluted = chunks(-26, -24, 25, 23);
  const { s, aims, b } = covered({ own, polluted, nests: [spawner(-900, -700), spawner(900, 700)] }, 30);
  t.diagnostic(`${aims.length} windows of 640 tiles`);
  assert.deepEqual([b.unseen, b.near, b.inCloud], [[], 2, 0]);
  assert.ok(aims.length <= 20 && new Set(aims.map((a) => `${a.x},${a.y}`)).size === aims.length, `${aims.length}`);
  assert.match(borderCount(b, 600_000), /\(seen 10 min ago\)/);
  assert.deepEqual(s.next(100), aims[0]);
  assert.deepEqual(s.next(100, aims[5]), aims[5]); // the place last given comes sooner
});

test('where two windows show the same ground the newer one counts, for nests, guns and the cloud', () => {
  const s = new Survey();
  s.add(0, windowOn({ nests: [spawner(150)], guns: [{ x: 20, y: 0 }] }, { x: 0, y: 0 }));
  s.add(1, windowOn({ polluted: [] }, { x: 100, y: 0 }));
  const r = s.all()!;
  assert.deepEqual([r.nests, r.guns, r.polluted, r.seen], [[], [], [], { oldest: 0, newest: 1 }]);
});

test('a window that cannot be looked at does not hold up the others, and comes again after them; without a machine of ours the base is looked for', () => {
  const map = { polluted: chunks(-15, 0, 15, 0) }, s = new Survey();
  s.add(0, windowOn(map, { x: 0, y: 0 }));
  const bad = s.next(1)!; s.failed(bad);
  const other = s.next(2)!; assert.notDeepEqual(other, bad); s.add(2, windowOn(map, other));
  for (let i = 3; i < 6; i++) { const a = s.next(i)!; s.add(i, windowOn(map, a)); }
  assert.deepEqual(s.all()!.unseen, []);
  const lost = new Survey();
  lost.add(0, windowOn({ own: [], polluted: [] }, { x: 5000, y: 0 }));
  assert.deepEqual([borderOf(lost.all()!).unseen, lost.next(1)], [['the base itself'], undefined]);
});

test('nests under fog that were seen earlier are said', () => {
  assert.match(borderText(borderOf(read({ nests: [{ ...spawner(150), fogged: true }] })), 0), /Under fog, seen earlier, maybe dead: 1\./);
});

/** windows: a look shows 640 tiles round its aim only, else the whole map. */
function world(first: Partial<BorderRead> = {}, o: { artillery?: boolean; windows?: boolean } = {}) {
  const role: CombatRole = { by: 'a1', phase: 'scout', since: 0, rests: [] };
  const w = { map: first as Partial<BorderRead> | undefined, looks: [] as ({ at?: { x: number; y: number } } | undefined)[], tank: 0, due: false, halted: false, ms: 0, events: [] as Record<string, unknown>[], phases: [] as string[] };
  const deps: CombatDeps = {
    agent: 'a1', role: () => role, now: () => w.ms, lasers: () => true, ...(o.artillery === false ? {} : { artillery: () => true }),
    note: async (p) => { if (p.phase) { role.phase = p.phase; w.phases.push(p.phase); } if (p.free === false) delete role.free; else if (p.free) role.free = true; },
    alone: async () => false, halted: async () => w.halted,
    look: async (border) => { w.looks.push(border); return w.map && (o.windows ? windowOn(w.map, border?.at ?? { x: 0, y: 0 }) : read(w.map)); },
    tank: async () => { w.tank++; return { ok: true }; }, chests: async () => '', say: async () => {}, event: async (kind, f) => { w.events.push({ kind, ...f }); },
  };
  const loop = new CombatLoop(deps);
  return { loop, step: () => loop.step(undefined, async () => w.due), role, w };
}
const NESTS = { nests: [spawner(150), spawner(240)], ports: [{ x: 60, y: 0 }] };
/** An hour, a step every 5 s, a turn of so many model calls that takes 2 minutes. */
async function hour(t: Pick<ReturnType<typeof world>, 'loop' | 'w'>, steps: number) {
  let turns = 0;
  while (t.w.ms < 60 * 60_000) {
    const r = await t.loop.step();
    assert.notEqual(r, 'acted');
    if (typeof r === 'object') { turns++; t.w.ms += 120_000; r.done(steps); }
    t.w.ms += 5000;
  }
  return { turns, calls: turns * steps, looks: t.w.looks.length };
}

test('an hour with a border that is never cleared: the turns come with a growing pause, the calls and the map openings are bounded', async (t) => {
  for (const steps of [3, 10, 40]) {
    const h = await hour(world(NESTS), steps);
    t.diagnostic(`${steps} calls a turn: ${h.turns} turns, ${h.calls} model calls, ${h.looks} map openings`);
    assert.ok(h.calls <= Math.max(steps, CALLS_AN_HOUR), `${h.calls}`);
    assert.ok(h.turns >= 1 && h.turns <= 3 && h.looks <= 6, `${h.turns} ${h.looks}`);
  }
});

test('the hour with a map that cannot be looked at: no turn, no more openings, and it is recorded', async () => {
  const t = world(); t.w.map = undefined;
  assert.deepEqual(await hour(t, 10), { turns: 0, calls: 0, looks: 6 });
  assert.ok(t.w.events.every((e) => e.kind === 'border' && e.failed === true) && t.w.events.length === 6);
  assert.match(t.loop.besides()!, /It was not looked at yet/);
});

test('a side not looked at: the next window comes after 2 minutes and round another place, 0 is not called safe; all seen: every 10 minutes', async () => {
  const map = { polluted: chunks(0, 0, 8, 0), nests: [spawner(330, 10)] }, t = world();
  const views = [windowOn(map, { x: 0, y: 0 }), windowOn(map, { x: 576, y: 0 })];
  t.w.map = views[0];
  assert.equal(await t.loop.step(), 'idle');
  assert.match(t.loop.besides()!, /0 spawners .*Not looked at yet: east; nobody knows whether it is safe there/);
  assert.deepEqual([t.w.looks, t.w.events[0]!.unseen], [[{}], 'east']);
  t.w.ms += UNSEEN_MS - CHECK_MS; assert.equal(await t.loop.step(), 'idle'); assert.equal(t.w.looks.length, 1);
  t.w.map = views[1]; t.w.ms += CHECK_MS;
  assert.equal(typeof await t.loop.step(), 'object');
  assert.deepEqual(t.w.looks[1], { at: { x: 576, y: 0 } });
  t.w.ms += SCOUT_MS - CHECK_MS; await t.loop.step(); assert.equal(t.w.looks.length, 2);
  t.w.ms += CHECK_MS; await t.loop.step(); assert.equal(t.w.looks.length, 3);
});

test('the turn: report, place, rule, one first step; the holder stays free for the team, and the phase does not change', async () => {
  const { loop, role, w } = world(NESTS);
  const job = await loop.step() as CombatJob;
  assert.match(job.text, /^Combat role, yours alone: the border/); // run.ts adds the role line to every other goal only
  assert.match(job.text, /Now: 1 spawner in the pollution cloud, 1 more within 100 tiles of its edge \(seen 0 min ago\)\. .*In range of a gun of ours: 0\. Nearest: 150, 0 \(east\)/);
  assert.match(job.text, /beside the roboport at 60, 0, 2 spawners in range that no gun has, nearest nest 90 tiles\. The ground was not checked/);
  assert.match(job.text, /before the first shell 8 working turrets with power within 30 tiles/);
  assert.equal(job.text.match(/First step/g)!.length, 1);
  assert.ok(job.text.length < 1100, `${job.text.length}`);
  assert.deepEqual([w.looks, w.tank, role.free, role.phase, loop.preparing()], [[{}], 0, true, 'scout', false]);
  job.done(5);
  assert.deepEqual([role.phase, w.phases], ['scout', ['scout']]);
  assert.match(loop.besides()!, /with it the border: no nest in the pollution cloud .* 1 spawner in the pollution cloud, 1 more within 100 tiles of its edge \(seen 0 min ago\).* laser_strike is for a nest no gun can reach/);
});

test('count 0: no turn, the map is watched on, and a nest that comes near the cloud gets its turn at the next look', async () => {
  const { loop, w } = world({ nests: [spawner(400)] });
  for (; w.ms < SCOUT_MS; w.ms += CHECK_MS) assert.equal(await loop.step(), 'idle');
  assert.equal(w.looks.length, 1);
  assert.match(loop.besides()!, /0 spawners in the pollution cloud, 0 more/);
  w.map = NESTS;
  assert.equal(typeof await loop.step(), 'object'); // exactly SCOUT_MS after the last look
  assert.equal(w.looks.length, 2);
});

test('a count that falls is gone on with; at 0 the pause is forgotten, the calls of the hour are not', async () => {
  const { loop, w } = world({ ...NESTS, nests: [spawner(150), spawner(155), spawner(240)] });
  (await loop.step() as CombatJob).done(12);
  w.ms += SCOUT_MS;
  (await loop.step() as CombatJob).done(12); // no fewer: the pause is 20 minutes now
  w.ms += SCOUT_MS;
  assert.equal(await loop.step(), 'idle');
  w.map = { ...NESTS, nests: [spawner(150)] };
  w.ms += SCOUT_MS;
  (await loop.step() as CombatJob).done(CALLS_AN_HOUR);
  w.map = { nests: [] };
  w.ms += SCOUT_MS;
  assert.equal(await loop.step(), 'idle');
  w.map = NESTS;
  w.ms += SCOUT_MS;
  assert.equal(await loop.step(), 'idle'); // the hour's calls are used up
});

test('more nests than before, then fewer: 2, 40, 10 is progress at 10 and gets its turn without the pause', async () => {
  const { step, w } = world(), some = (n: number) => ({ ...NESTS, nests: Array.from({ length: n }, (_, i) => spawner(100, i)) });
  w.map = some(2);
  (await step() as CombatJob).done(3);
  w.ms += SCOUT_MS; (await step() as CombatJob).done(3); // the pause is 20 minutes now
  w.map = some(40); w.ms += SCOUT_MS;
  assert.equal(await step(), 'idle');
  w.map = some(10); w.ms += SCOUT_MS - CHECK_MS;
  assert.equal(await step(), 'idle'); // not looked at yet
  w.ms += CHECK_MS;
  assert.equal(typeof await step(), 'object');
});

test('a count that swings by up to 10 percent is no progress: 3 hours of 20 and 21, or 20 and 22, give at most 6 turns and 60 calls', async (t) => {
  const run = async (one: number, two: number) => {
    const { loop, w } = world(), some = (n: number) => ({ ...NESTS, nests: Array.from({ length: n }, (_, i) => spawner(100, i)) });
    let turns = 0;
    for (; w.ms < 180 * 60_000; w.ms += 5000) {
      w.map = some(Math.floor(w.ms / SCOUT_MS) % 2 ? two : one);
      const r = await loop.step();
      if (typeof r === 'object') { turns++; w.ms += 120_000; (r as CombatJob).done(10); }
    }
    t.diagnostic(`${one} and ${two}: ${turns} turns`);
    return turns;
  };
  for (const [one, two] of [[20, 21], [21, 20], [20, 22]] as const) { const n = await run(one, two); assert.ok(n >= 4 && n <= 6, `${one} ${two}: ${n}`); }
});

test('falls that are progress, one after another: the calls of the hour stay bounded', async () => {
  const { step, w } = world();
  let calls = 0;
  for (let n = 60; w.ms < 60 * 60_000; w.ms += CHECK_MS) {
    w.map = { ...NESTS, nests: Array.from({ length: n }, (_, i) => spawner(100, i)) };
    const r = await step();
    if (typeof r === 'object') { calls += 10; (r as CombatJob).done(10); n -= 10; }
  }
  assert.equal(calls, CALLS_AN_HOUR);
});

/** The cloud ends at x 256, the first window at 320: ground in gun range of the nest at 300 is not seen yet. */
const CUT = { polluted: chunks(0, 0, 7, 0), nests: [spawner(300)] };
test('a roboport beside the nest in the next window: none is called missing before that was seen, then it is the place', async () => {
  const { step, loop, w } = world({ ...CUT, ports: [{ x: 390, y: 0 }] }, { windows: true });
  assert.equal(await step(), 'idle');
  assert.match(loop.besides()!, /0 spawners in the pollution cloud, 1 more/);
  const s = new Survey(); s.add(0, windowOn(w.map!, { x: 0, y: 0 }));
  const b = borderOf(s.all()!);
  assert.deepEqual([b.near, b.covered, b.unsure, b.places, b.lacksPort], [1, 0, 1, [], undefined]);
  assert.match(borderText(b, 0), /In range of a gun of ours: 0\. Not known yet for 1: ground round them was not looked at\./);
  assert.doesNotMatch(borderText(b, 0), /no roboport of ours|build one|Next gun/);
  w.ms += UNSEEN_MS - CHECK_MS; assert.equal(await step(), 'idle');
  w.ms += CHECK_MS;
  const job = await step() as CombatJob;
  assert.equal(w.looks.length, 2);
  assert.match(job.text, /Next gun, a proposal: beside the roboport at 390, 0, 1 spawner/);
  assert.doesNotMatch(job.text, /Not known yet/);
});

test('a gun beside the nest in the next window: no second gun is proposed before that was seen, then the turn is about this gun', async () => {
  const { step, w } = world({ ...CUT, guns: [{ x: 400, y: 0 }], ports: [{ x: 210, y: 0 }] }, { windows: true });
  assert.equal(await step(), 'idle');
  w.ms += UNSEEN_MS;
  const job = await step() as CombatJob;
  assert.match(job.text, /In range of a gun of ours: 1\./);
  assert.match(job.text, /Gun: ours at 400, 0, 1 spawner in its range is on the map still\. Its range was seen 2 min ago\./);
  assert.doesNotMatch(job.text, /Next gun/);
});

test('one nest with ground round it not seen and one with all of it seen: the turn is about the second', async () => {
  const { step } = world({ ...CUT, nests: [spawner(300), spawner(50)], ports: [{ x: 150, y: 0 }] }, { windows: true });
  assert.match((await step() as CombatJob).text, /beside the roboport at 150, 0, 1 spawner in range/); // 2 with the one at 300, which is not counted for it
});

/** A base with its gun far from the middle: its window comes only now and then. */
const FAR_GUN = { polluted: chunks(-40, 0, 40, 0), nests: [spawner(1000), spawner(1010)], guns: [{ x: 1090, y: 0 }] };
async function far(minutes: number, map: (gunTurns: number) => Partial<BorderRead>) {
  const t = world(FAR_GUN, { windows: true }), texts: { ms: number; text: string }[] = [];
  for (const end = minutes * 60_000; t.w.ms < end; t.w.ms += CHECK_MS) {
    t.w.map = map(texts.length);
    const r = await t.step();
    if (typeof r === 'object') { texts.push({ ms: t.w.ms, text: (r as CombatJob).text }); (r as CombatJob).done(3); }
  }
  return { ...t, texts };
}

test('nests a gun killed: its range is looked at before its turn, so none tells of them; living ones are told with a fresh look', async () => {
  const killed = await far(180, (n) => (n ? { ...FAR_GUN, nests: [] } : FAR_GUN));
  assert.equal(killed.texts.length, 1, killed.texts.map((x) => x.text).join('\n'));
  assert.match(killed.loop.besides()!, /0 spawners in the pollution cloud, 0 more/);
  const alive = await far(180, () => FAR_GUN);
  assert.ok(alive.texts.length >= 4, `${alive.texts.length}`);
  for (const { text } of alive.texts) assert.ok(Number(/Its range was seen (\d+) min ago/.exec(text)?.[1]) < SCOUT_MS / 60_000, text);
});

test('the range of a gun is looked at again from exactly SCOUT_MS on; a look at it that fails comes once in SCOUT_MS and gives no turn', async () => {
  const seenFor = async (ms: number) => { // an order holds the turns back until the range was seen so long ago
    const t = world(FAR_GUN, { windows: true });
    t.w.due = true;
    while (!t.w.looks.some((l) => Math.abs((l?.at?.x ?? 0) - 1090) <= 96)) { t.w.ms += CHECK_MS; await t.step(); }
    for (const end = t.w.ms + ms - CHECK_MS; t.w.ms < end;) { t.w.ms += CHECK_MS; await t.step(); }
    t.w.due = false; t.w.ms += CHECK_MS;
    return t;
  };
  const young = await seenFor(SCOUT_MS - CHECK_MS);
  assert.match((await young.step() as CombatJob).text, /Its range was seen 9 min ago/);
  assert.ok(!young.w.looks.some((l) => l?.at?.x === 1090));
  const old = await seenFor(SCOUT_MS);
  assert.match((await old.step() as CombatJob).text, /Its range was seen 0 min ago/);
  assert.deepEqual(old.w.looks.at(-1), { at: { x: 1090, y: 0 } });

  const bad = await seenFor(SCOUT_MS);
  bad.w.due = true;
  for (let n = bad.w.looks.length; bad.w.looks.length === n; bad.w.ms += CHECK_MS) await bad.step(); // a window of the round was just looked at
  bad.w.due = false; bad.w.map = undefined;
  const m = bad.w.looks.length;
  assert.equal(await bad.step(), 'idle');
  assert.deepEqual(bad.w.looks.slice(m), [{ at: { x: 1090, y: 0 } }]);
  for (let i = 1; i < SCOUT_MS / CHECK_MS; i++) { bad.w.ms += CHECK_MS; assert.equal(await bad.step(), 'idle'); }
  assert.equal(bad.w.looks.length, m + 1);
});

test('four guns whose nests all died: their ranges are looked at one a minute, not in a burst', async () => {
  const guns = [1090, 1590, 2090, 2590].map((x) => ({ x, y: 0 })), nests = guns.flatMap((g) => [spawner(g.x - 90), spawner(g.x - 80)]);
  const map = { polluted: chunks(-40, 0, 90, 0), nests, guns }, t = world(map, { windows: true });
  t.w.due = true;
  for (; t.w.ms < 60 * 60_000; t.w.ms += CHECK_MS) await t.step();
  t.w.due = false; t.w.map = { ...map, nests: [] };
  const at: number[] = [];
  for (const end = t.w.ms + 10 * 60_000; t.w.ms < end; t.w.ms += 5000) {
    const n = t.w.looks.length;
    await t.step();
    if (t.w.looks.slice(n).some((l) => guns.some((g) => g.x === l?.at?.x))) at.push(t.w.ms);
  }
  assert.ok(at.length >= 2, `${at}`);
  for (let i = 1; i < at.length; i++) assert.ok(at[i]! - at[i - 1]! >= CHECK_MS, `${at}`);
});

test('the second turn names the place of the first, to be finished first if its protection is begun; the same place again does not', async () => {
  const two = { polluted: chunks(0, 0, 40, 0), nests: [spawner(0), spawner(1000)], ports: [{ x: 90, y: 0 }, { x: 1100, y: 0 }] };
  const { step, w } = world(two), texts: string[] = [];
  for (let i = 0; i < 2; i++) { const job = await step() as CombatJob; texts.push(job.text); job.done(3); w.ms += 60 * 60_000; }
  const [first, second] = texts.map((x) => /beside the roboport at (\d+, 0)/.exec(x)![1]!);
  assert.notEqual(first, second);
  assert.doesNotMatch(texts[0]!, /place given before/);
  assert.ok(texts[1]!.includes(`The place given before: ${first}. If its protection is begun and not whole, finish it first.`), texts[1]);
  w.map = { ...two, guns: [{ x: 1080, y: 0 }], ports: [] }; // a turn about a gun names it too
  assert.ok((await step() as CombatJob).text.includes(`The place given before: ${second}.`));
  const one = world(NESTS);
  (await one.step() as CombatJob).done(3); one.w.ms += 60 * 60_000;
  assert.doesNotMatch((await one.step() as CombatJob).text, /place given before/);
});

test('two guns, both with dead nests that are still shown under fog: each gets its turn, then the place, then the first again', async () => {
  const old = (x: number) => ({ ...spawner(x), fogged: true });
  const { step, w } = world({ polluted: chunks(0, 0, 40, 0), nests: [old(0), old(10), old(1000), old(1290)], guns: [{ x: 60, y: 0 }, { x: 1060, y: 0 }], ports: [{ x: 1390, y: 0 }] });
  const about: (string | undefined)[] = [];
  for (let i = 0; i < 4; i++) {
    const job = await step() as CombatJob;
    about.push(/^(?:Gun: ours|Next gun.*?) at (-?\d+)/m.exec(job.text)?.[1]);
    job.done(3); w.ms += 60 * 60_000;
  }
  assert.deepEqual(about, ['60', '1060', '1390', '60']);
});

test('an order that is due now goes first, the map is watched; one that only waits does not hold the border back; a full stop holds the look too', async () => {
  const { step, w } = world(NESTS);
  w.due = true;
  for (let i = 0; i < 3; i++) { assert.equal(await step(), 'idle'); w.ms += CHECK_MS; }
  assert.equal(w.looks.length, 1);
  w.due = false;
  assert.equal(typeof await step(), 'object');
  const s = world(NESTS); s.w.halted = true;
  assert.equal(await s.loop.step(), 'idle');
  assert.equal(s.w.looks.length, 0);
});

test('without artillery nothing changes: no look, no turn, the nests are left to laser_strike', async () => {
  const { loop, role, w } = world(NESTS, { artillery: false });
  assert.deepEqual(await hour({ loop, w }, 10), { turns: 0, calls: 0, looks: 0 });
  assert.equal(loop.besides(), 'You hold the combat role. Laser turrets and construction robots are researched, so no tank attack starts: the nests are left to laser_strike (playbook defence). Do this work meanwhile.');
  assert.deepEqual([w.events, w.tank], [[], 0]);
});

test('nests a standing gun has in range and that still stand (no shells in it): the first step is that gun, not a new one', async () => {
  const { loop } = world({ ...NESTS, guns: [{ x: 60, y: 5 }] });
  const { text } = await loop.step() as CombatJob;
  assert.match(text, /In range of a gun of ours: 2\./);
  assert.match(text, /Gun: ours at 60, 5, 2 spawners in its range are on the map still\./);
  assert.match(text, /First step: look whether its protection stands with power, then whether it has shells/);
  assert.doesNotMatch(text, /Next gun/);
});

test('the look for the border reads our roboports and guns on the open map, inside it only; other looks do not; a failed read is said', async () => {
  const box = { left_top: { x: -100, y: -100 }, right_bottom: { x: 100, y: 100 } };
  const run = async (border: boolean, fails = false) => {
    let open = false, own = 0;
    const bridge = { raw: async ({ code }: { code: string }) => {
      assert.ok(open, 'read with the map open');
      if (!code.includes('artillery-turret')) return { ok: true, result: JSON.stringify({ tick: 1, nests: [spawner(50)], own: {}, polluted: {}, turrets: {} }) };
      own++;
      if (fails) return { ok: false, error: 'busy' };
      return { ok: true, result: JSON.stringify([{ name: 'roboport', position: { x: 10, y: 0 } }, { name: 'artillery-turret', position: { x: 20, y: 0 } }, { name: 'roboport', position: { x: 120, y: 0 } }]) };
    } };
    const looks = { p: { bridge, name: 't' }, memory: new Memory(), map: async () => { open = true; return { ok: true, value: { rect: box } }; } };
    const r = await lookTargets({ looks, closeMap: async () => { open = false; return { ok: true }; } } as never, { x: 0, y: 0 }, border);
    assert.equal(open, false);
    return { r: r!, own };
  };
  const { r } = await run(true);
  assert.deepEqual([r.ports, r.guns, r.box, r.nests.length], [[{ x: 10, y: 0 }], [{ x: 20, y: 0 }], box, 1]);
  assert.deepEqual([(await run(false)).own, Object.hasOwn((await run(false)).r, 'ports')], [0, false]);
  const bad = (await run(true, true)).r;
  assert.equal(bad.ports, undefined);
  assert.match(bad.unread!, /could not be read: .*busy/);
});

test('artillery counts as researched by the last look at the research screen', () => {
  const memory = new Memory();
  assert.equal(hasArtillery(memory), false);
  memory.remember('technologies', 'me', { researched: ['laser-turret', 'artillery-shell-range-1'] }, { tick: 1, wall: 1 });
  assert.equal(hasArtillery(memory), false);
  memory.remember('technologies', 'me', { researched: ['artillery'] }, { tick: 2, wall: 2 });
  assert.equal(hasArtillery(memory), true);
});

/** The first prompt of a run of the role's holder, and the board's border events. */
async function firstPrompt(o: { order?: boolean; researched: string[]; base?: { x: number; y: number } }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'border-run-'));
  try {
    const board = new Board(path.join(dir, 'board'));
    await board.heartbeat('a2');
    await board.setCombat('a1');
    if (o.order) await board.addPlan('human:pat', 'NOW a1: build the wall');
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 200 } }] }));
    const memory = new Memory(), { hands } = fakeHands(), ctl = new AbortController(), scripted = new ScriptedModel([say('ok')]);
    memory.remember('technologies', 'me', { current: null, queue: [], researched: o.researched }, { tick: 1, wall: Date.now() });
    if (o.base) memory.remember('at', 'furnace', { name: 'steel-furnace', type: 'furnace', position: o.base }, { tick: 1, wall: Date.now() });
    const aims: { x: number; y: number }[] = [];
    const bridge = { raw: async ({ code }: { code?: string }) => (!code ? { ok: false, error: 'none' } : { ok: true, result: JSON.stringify(code.includes('artillery-turret') && code.includes('"roboport"') ? [{ name: 'roboport', position: { x: 60, y: 0 } }]
      : { tick: 1, nests: [spawner(150)], own: [{ x: 0, y: 0, n: 3 }], polluted: CLOUD, turrets: {} }) }) };
    Object.assign(hands.looks, { p: { bridge, name: 'a1' }, memory, map: async (area: { left_top: { x: number; y: number }; right_bottom: { x: number; y: number } }) => (aims.push({ x: (area.left_top.x + area.right_bottom.x) / 2, y: (area.left_top.y + area.right_bottom.y) / 2 }), { ok: true, value: { rect: { left_top: { x: -320, y: -320 }, right_bottom: { x: 320, y: 320 } } } }) });
    let text = '';
    const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => { text ||= JSON.stringify(a[0].messages); ctl.abort(); return scripted.call(...a); } } as never;
    await executeRun({ agent: 'a1', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 100, maxSteps: 5 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board, agentNames: ['a1', 'a2'],
      connect: async () => ({ hands, close: () => {}, memory, tick: async () => 100 }) });
    return { text, aims, looks: board.events().filter((e) => e.kind === 'border') };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('in a run (run.ts): with artillery researched the holder gets the border as its turn, an open order goes first, without artillery nothing is looked at', { timeout: 60_000 }, async () => {
  const all = ['laser-turret', 'construction-robotics', 'artillery'];
  const turn = await firstPrompt({ researched: all });
  assert.match(turn.text, /Combat role, yours alone: the border .*beside the roboport at 60, 0, 1 spawner in range that no gun has/);
  assert.deepEqual(turn.looks.map((e) => [e.agent, e.in_cloud, e.near, e.covered]), [['a1', 1, 0, 0]]);
  const order = await firstPrompt({ researched: all, order: true });
  assert.match(order.text, /Your task now is this order.*build the wall/);
  assert.doesNotMatch(order.text, /Combat role, yours alone/);
  const none = await firstPrompt({ researched: all.slice(0, 2) });
  assert.doesNotMatch(none.text, /Combat role, yours alone/); // the playbook in the message names the border too
  assert.deepEqual(none.looks, []);
});

test('after a restart (run.ts) the first window is round the middle of the base as the memory knows it, not round the agent', { timeout: 60_000 }, async () => {
  const r = await firstPrompt({ researched: ['laser-turret', 'construction-robotics', 'artillery'], base: { x: 1000, y: -500 } });
  assert.deepEqual(r.aims[0], { x: 1000, y: -500 });
});

test('in the driver: an order that waits after a task without effect gives the border its turn; one that goes on well does not', async (t) => {
  const play = async (did: boolean) => {
    const T0 = 1_000_000_000, clock = { ms: T0 }, ac = new AbortController(), w = world(NESTS), tasks: string[] = [];
    t.mock.method(Date, 'now', () => clock.ms);
    const pass = async (ms: number) => { clock.ms += ms; w.w.ms = clock.ms - T0; if (w.w.ms >= 10 * 60_000) ac.abort(new Error('over')); };
    const messages = did ? [{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'insert_into', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"ok":true}' }] }] : [];
    await runCharter({
      agent: 'a1', charter: { name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] },
      memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => Math.floor(clock.ms * 0.06) }, signal: ac.signal, stay: {}, sleep: pass, combat: w.loop,
      orders: async () => ['p1: NOW a1: send steel to the moon'], orderNotes: () => [], orderEnded: async () => {},
      runOne: async (prompt: string) => { tasks.push(/Your task now is this order/.test(prompt) ? 'order' : prompt.startsWith('Combat role') ? 'border' : 'other'); await pass(60_000); return { kind: 'done', steps: 3, costUsd: 0, text: '', claim: did ? { status: 'goes_on', reason: 'half of it is sent' } : { status: 'blocked', reason: 'no steel' }, messages }; },
    } as unknown as DriverOptions);
    return tasks;
  };
  assert.deepEqual((await play(false)).slice(0, 2), ['order', 'border']);
  assert.deepEqual((await play(true)).slice(0, 3), ['order', 'order', 'order']);
});
